import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { CUT_OFF_NOTE, EXPERT_MAX_TOKENS, markTurnEnd, runRoundtable } from "./roundtable";
import { buildTranscript } from "./synthesizer";
import type { Expert, ExpertResponse } from "./types";

const expert = (id: string, displayName: string): Expert => ({
  id,
  displayName,
  model: "m",
  systemPrompt: "",
});

// A stand-in for the Anthropic client: each stream() call emits the next turn's text through
// its "text" event, then resolves with that turn's stop_reason.
function fakeClient(turns: { text: string; stop_reason: string | null }[]) {
  let call = 0;
  const stream = vi.fn(() => {
    const turn = turns[call++];
    let onText: (delta: string) => void = () => {};
    return {
      on: (event: string, fn: (delta: string) => void) => {
        if (event === "text") onText = fn;
      },
      finalMessage: async () => {
        onText(turn.text);
        return { stop_reason: turn.stop_reason };
      },
    };
  });
  return { client: { messages: { stream } } as unknown as Anthropic, stream };
}

const params = (stream: ReturnType<typeof fakeClient>["stream"], call: number) =>
  (stream.mock.calls[call] as unknown[])[0] as Anthropic.MessageCreateParams;

describe("runRoundtable", () => {
  const experts = [expert("a", "ALICE"), expert("b", "BOB")];

  it("flags a turn that hit the token limit, and only that turn", async () => {
    const { client, stream } = fakeClient([
      { text: "It's Table 1 on", stop_reason: "max_tokens" },
      { text: "I disagree.", stop_reason: "end_turn" },
    ]);
    const ended: ExpertResponse[] = [];
    const session = await runRoundtable(
      client,
      "brief",
      experts,
      { onTurnEnd: (r) => ended.push(r) },
      { roundCount: 1 }
    );

    const [alice, bob] = session.rounds[0];
    expect(alice).toMatchObject({ content: "It's Table 1 on", truncated: true });
    expect(bob.content).toBe("I disagree.");
    expect(bob.truncated).toBeUndefined();
    expect(ended).toEqual([alice, bob]);
    expect(params(stream, 0).max_tokens).toBe(EXPERT_MAX_TOKENS);
  });

  it("gives turns more room than the 1024 tokens that cut rebuttals off", () => {
    expect(EXPERT_MAX_TOKENS).toBeGreaterThan(1024);
  });

  it.each(["end_turn", "stop_sequence", "refusal", null])(
    "doesn't mark a turn that stopped with %s as cut off at the length limit",
    async (stop_reason) => {
      const { client } = fakeClient([{ text: "Done.", stop_reason }]);
      const session = await runRoundtable(client, "brief", [experts[0]], {}, { roundCount: 1 });
      expect(session.rounds[0][0]).toEqual({
        expertId: "a",
        displayName: "ALICE",
        round: 1,
        content: "Done.",
      });
    }
  );

  it("tells later experts and the synthesis that a turn was cut off", async () => {
    const { client, stream } = fakeClient([
      { text: "It's Table 1 on", stop_reason: "max_tokens" },
      { text: "I disagree.", stop_reason: "end_turn" },
      { text: "Do X.", stop_reason: "end_turn" },
      { text: "Do Y.", stop_reason: "end_turn" },
    ]);
    const session = await runRoundtable(client, "brief", experts, {}, { roundCount: 2 });

    const marked = `ALICE:\nIt's Table 1 on\n[${CUT_OFF_NOTE}]\n\n`;
    // The same round (BOB's first turn) and a later round (ALICE's second).
    expect(params(stream, 1).messages[0].content).toContain(marked);
    expect(params(stream, 2).messages[0].content).toContain(marked);

    const transcript = buildTranscript(session);
    expect(transcript).toContain(marked);
    expect(transcript).toContain("BOB:\nI disagree.\n\n");
    expect(transcript.split(CUT_OFF_NOTE)).toHaveLength(2);
  });
});

describe("markTurnEnd", () => {
  const turn = (expertId: string, round: number, content = "…"): ExpertResponse => ({
    expertId,
    displayName: expertId.toUpperCase(),
    round,
    content,
  });

  it("flags only the matching turn, without mutating its input", () => {
    const rounds = [[turn("a", 1), turn("b", 1)]];
    const before = structuredClone(rounds);
    const out = markTurnEnd(rounds, { ...turn("b", 1), truncated: true });

    expect(out[0][0].truncated).toBeUndefined();
    expect(out[0][1].truncated).toBe(true);
    expect(rounds).toEqual(before);
  });

  it("finds the turn by round and expert, not by position", () => {
    const rounds = [
      [turn("a", 1), turn("b", 1)],
      [turn("a", 2), turn("b", 2)],
    ];
    const out = markTurnEnd(rounds, { ...turn("a", 1), truncated: true });

    expect(out.flat().filter((t) => t.truncated)).toEqual([{ ...turn("a", 1), truncated: true }]);
  });

  it("leaves rounds as they are for a complete turn", () => {
    const rounds = [[turn("a", 1)]];
    expect(markTurnEnd(rounds, turn("a", 1))).toBe(rounds);
  });
});
