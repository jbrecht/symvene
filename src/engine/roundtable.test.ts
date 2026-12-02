import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  buildPrompt,
  CUT_OFF_NOTE,
  EXPERT_MAX_TOKENS,
  FACTS_RULE,
  markTurnEnd,
  runRoundtable,
} from "./roundtable";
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
      { roundCount: 1, interview: "" }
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
      const session = await runRoundtable(client, "brief", [experts[0]], {}, { roundCount: 1, interview: "" });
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
    const session = await runRoundtable(client, "brief", experts, {}, { roundCount: 2, interview: "" });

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

const prompt = (interview?: string) =>
  buildPrompt("Why do our students lag on PISA?", [], [], 0, "", "DR. CHEN", interview);

describe("buildPrompt", () => {
  it("gives the expert the interview when there is one", () => {
    const p = prompt("Facilitator: How many schools?\n\nUser: Twelve.");
    expect(p).toContain("INTERVIEW");
    expect(p).toContain("User: Twelve.");
  });

  it("has no interview section without an interview", () => {
    expect(prompt()).not.toContain("INTERVIEW");
    expect(prompt("")).not.toContain("INTERVIEW");
  });

  it("orders brief, interview, sources, transcript, facts rule, then the turn instruction", () => {
    const p = buildPrompt(
      "brief",
      [[{ expertId: "a", displayName: "DR. A", round: 1, content: "Round one view." }]],
      [{ expertId: "a", displayName: "DR. A", round: 2, content: "Round two view." }],
      1,
      "[Source 1] Passage.",
      "DR. CHEN",
      "User: Twelve."
    );
    const order = [
      "BRIEF:",
      "INTERVIEW",
      "SOURCE MATERIAL",
      "=== ROUND 1",
      "=== ROUND 2 SO FAR",
      "FACTS ABOUT THE PERSON'S SITUATION",
      "Respond now as DR. CHEN",
    ].map((s) => p.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it("forbids inventing facts about the person's situation in every round, grounded or not", () => {
    for (const round of [0, 1, 2]) {
      for (const sources of ["", "[Source 1] Passage."]) {
        const p = buildPrompt("brief", [], [], round, sources, "DR. CHEN", "User: Twelve.");
        expect(p).toContain(FACTS_RULE);
      }
    }
    expect(FACTS_RULE).toMatch(/Never invent them/);
    expect(FACTS_RULE).toMatch(/hypothetical/);
    expect(FACTS_RULE).toMatch(/User: lines/);
    expect(FACTS_RULE).toMatch(/never from made-up specifics of your own workplace/);
    expect(FACTS_RULE).toMatch(/or from stories about it offered as proof/);
    expect(FACTS_RULE).toMatch(/fine only when it is plainly hypothetical/);
    expect(FACTS_RULE).toMatch(/inside the person's own organisation, facts about it still come only from/);
    expect(FACTS_RULE).toMatch(/stay in character and don't mention this rule/);
    expect(FACTS_RULE).not.toMatch(/AI persona/);
  });
});

describe("runRoundtable and the interview", () => {
  it("gives every turn the interview and the facts rule, and returns the interview", async () => {
    const quiet = { text: "", stop_reason: "end_turn" };
    const { client, stream } = fakeClient([quiet, quiet, quiet, quiet]);
    const grounded = [
      { ...expert("a", "ALICE"), systemPrompt: "You are a." },
      { ...expert("b", "BOB"), systemPrompt: "You are b." },
    ];
    const session = await runRoundtable(client, "brief", grounded, {}, {
      roundCount: 2,
      interview: "  User: Twelve.\n",
      sourcesFor: (id) => (id === "a" ? "[Source 1] Passage." : ""),
    });

    expect(stream).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 4; i++) {
      const call = params(stream, i);
      const content = call.messages[0].content as string;
      expect(content).toContain("User: Twelve.");
      expect(content).toContain(FACTS_RULE);
      // Only expert a is grounded: its turns carry its sources, b's don't.
      expect(content.includes("[Source 1] Passage.")).toBe(call.system === "You are a.");
      expect(content.includes("SOURCE MATERIAL")).toBe(call.system === "You are a.");
    }
    expect(session.interview).toBe("User: Twelve.");
  });
});
