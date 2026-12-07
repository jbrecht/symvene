import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  buildPrompt,
  EVIDENCE_RULE,
  EXPERT_MAX_TOKENS,
  FACTS_RULE,
  labelCitations,
  markTurnEnd,
  runRoundtable,
  STOP_NOTES,
  turnForPrompt,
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
    expect(alice).toMatchObject({ content: "It's Table 1 on", stopReason: "length" });
    expect(bob.content).toBe("I disagree.");
    expect(bob.stopReason).toBeUndefined();
    expect(ended).toEqual([alice, bob]);
    expect(params(stream, 0).max_tokens).toBe(EXPERT_MAX_TOKENS);
  });

  it("gives turns more room than the 1024 tokens that cut rebuttals off", () => {
    expect(EXPERT_MAX_TOKENS).toBeGreaterThan(1024);
  });

  it("marks a turn the model stopped part-way as stopped early, not cut off at the limit", async () => {
    const { client } = fakeClient([{ text: "Half a", stop_reason: "refusal" }]);
    const session = await runRoundtable(client, "brief", [experts[0]], {}, { roundCount: 1, interview: "" });
    expect(session.rounds[0][0]).toMatchObject({ content: "Half a", stopReason: "refusal" });
  });

  it.each(["end_turn", "stop_sequence", null])(
    "doesn't mark a turn that stopped with %s as ending early",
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

    const marked = `ALICE:\nIt's Table 1 on\n[${STOP_NOTES.length}]\n\n`;
    // The same round (BOB's first turn) and a later round (ALICE's second).
    expect(params(stream, 1).messages[0].content).toContain(marked);
    expect(params(stream, 2).messages[0].content).toContain(marked);

    const transcript = buildTranscript(session);
    expect(transcript).toContain(marked);
    expect(transcript).toContain("BOB:\nI disagree.\n\n");
    expect(transcript.split(STOP_NOTES.length)).toHaveLength(2);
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
    const out = markTurnEnd(rounds, { ...turn("b", 1), stopReason: "refusal" });

    expect(out[0][0].stopReason).toBeUndefined();
    expect(out[0][1].stopReason).toBe("refusal");
    expect(rounds).toEqual(before);
  });

  it("finds the turn by round and expert, not by position", () => {
    const rounds = [
      [turn("a", 1), turn("b", 1)],
      [turn("a", 2), turn("b", 2)],
    ];
    const out = markTurnEnd(rounds, { ...turn("a", 1), stopReason: "length" });

    expect(out.flat().filter((t) => t.stopReason)).toEqual([{ ...turn("a", 1), stopReason: "length" }]);
  });

  it("leaves rounds as they are for a complete turn", () => {
    const rounds = [[turn("a", 1)]];
    expect(markTurnEnd(rounds, turn("a", 1))).toBe(rounds);
  });
});

const chen = { id: "chen", displayName: "DR. CHEN" };

const prompt = (interview?: string) =>
  buildPrompt("Why do our students lag on PISA?", [], [], 0, "", chen, interview);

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
      chen,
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
        const p = buildPrompt("brief", [], [], round, sources, chen, "User: Twelve.");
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
    expect(FACTS_RULE).toMatch(
      /written into your own role description counts only when the brief or the interview states it too/
    );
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
      const isA = (call.system as string).startsWith("You are a.");
      expect(content.includes("[Source 1] Passage.")).toBe(isA);
      expect(content.includes("SOURCE MATERIAL")).toBe(isA);
    }
    expect(session.interview).toBe("User: Twelve.");
  });
});

describe("the expert's system prompt", () => {
  it("appends the evidence rule to every persona, keeping the full facts rule in the turn", async () => {
    const quiet = { text: "", stop_reason: "end_turn" };
    const { client, stream } = fakeClient([quiet, quiet, quiet, quiet]);
    const panel = [
      { ...expert("a", "ALICE"), systemPrompt: "You are a. Stay fully in character." },
      expert("b", "BOB"),
    ];
    await runRoundtable(client, "brief", panel, {}, { roundCount: 2, interview: "" });

    const systems = [0, 1, 2, 3].map((i) => params(stream, i).system);
    expect(systems).toEqual([
      `You are a. Stay fully in character.\n\n${EVIDENCE_RULE}`,
      EVIDENCE_RULE,
      `You are a. Stay fully in character.\n\n${EVIDENCE_RULE}`,
      EVIDENCE_RULE,
    ]);
    for (let i = 0; i < 4; i++) {
      expect(params(stream, i).messages[0].content).toContain(FACTS_RULE);
    }
    expect(EVIDENCE_RULE).toMatch(/invented statistics or first-hand observations/);
    expect(EVIDENCE_RULE).toMatch(/Cite a source, give a figure as your general estimate, or ask\./);
  });
});

describe("labelCitations", () => {
  it("labels each citation form with its owner", () => {
    expect(
      labelCitations("See [Source 3], [Source 1, 3], [Sources 2 and 4] and [Source 2 — notes.pdf].", "DR. OKAFOR")
    ).toBe(
      "See [DR. OKAFOR's Source 3], [DR. OKAFOR's Source 1, 3], [DR. OKAFOR's Sources 2 and 4] and [DR. OKAFOR's Source 2 — notes.pdf]."
    );
  });

  it("labels lower-case and colon forms too", () => {
    expect(labelCitations("[source 3] [Sources: 1, 3] [Source:2]", "LEE")).toBe(
      "[LEE's source 3] [LEE's Sources: 1, 3] [LEE's Source:2]"
    );
  });

  it("leaves text without citations, and citations already labelled, as they are", () => {
    const text = "No sources here. [Cut off] [Note 2] [OKAFOR's Source 3] (Source 4)";
    expect(labelCitations(text, "MS. CHEN")).toBe(text);
  });

  it("inserts a name with $ in it literally", () => {
    expect(labelCitations("[Source 1]", "THE $& CFO")).toBe("[THE $& CFO's Source 1]");
  });
});

describe("citations in what an expert reads", () => {
  const turn = (expertId: string, displayName: string, round: number, content: string): ExpertResponse => ({
    expertId,
    displayName,
    round,
    content,
  });
  const okafor = { id: "okafor", displayName: "DR. OKAFOR" };

  it("labels other experts' citations and keeps the reader's own plain", () => {
    const p = buildPrompt(
      "brief",
      [[turn("chen", "DR. CHEN", 1, "Families matter [Source 1]."), turn("okafor", "DR. OKAFOR", 1, "Pacing [Source 3].")]],
      [turn("rivera", "RIVERA", 2, "Spending [Source 6]."), turn("lee", "LEE", 2, "No citations.")],
      1,
      "[Source 1 — chen.pdf]\nPassage.",
      chen
    );
    expect(p).toContain("DR. CHEN:\nFamilies matter [Source 1].\n\n");
    expect(p).toContain("DR. OKAFOR:\nPacing [DR. OKAFOR's Source 3].\n\n");
    expect(p).toContain("RIVERA:\nSpending [RIVERA's Source 6].\n\n");
    expect(p).toContain("LEE:\nNo citations.\n\n");
    // The source list itself is the reader's own, unlabelled.
    expect(p).toContain("[Source 1 — chen.pdf]\nPassage.");
  });

  it("tells the expert to cite a passage only for what it states, and only from its own list", () => {
    const p = buildPrompt("brief", [], [], 0, "[Source 1 — chen.pdf]\nPassage.", chen);
    const rules = p.slice(p.indexOf("SOURCE MATERIAL"), p.indexOf("[Source 1 — chen.pdf]"));
    expect(rules).not.toMatch(/Ground your claims/);
    expect(rules).toContain("\n- Put [Source N] only right after a claim that passage itself states, and check the number against the list below.\n");
    expect(rules).toContain("\n- Leave your own reasoning, estimates, comparisons and conclusions uncited, even when a source inspired them.\n");
    expect(rules).toContain("\n- Never cite a passage for a comparison, a cause or a group of people it doesn't name.\n");
    expect(rules).toContain(
      "\n- Cite only this list. A [NAME's Source N] in another expert's turn is from that expert's list, not yours: to build on it, credit the expert by name and give no [Source N].\n"
    );
  });

  it("labels a cut-off turn's citations before the cut-off note", () => {
    const cut = { ...turn("okafor", "DR. OKAFOR", 1, "Pacing [Source 3] and"), stopReason: "length" as const };
    expect(turnForPrompt(cut, chen.id)).toBe(`DR. OKAFOR:\nPacing [DR. OKAFOR's Source 3] and\n[${STOP_NOTES.length}]\n\n`);
    expect(turnForPrompt(cut, okafor.id)).toBe(`DR. OKAFOR:\nPacing [Source 3] and\n[${STOP_NOTES.length}]\n\n`);
  });

  it.each(["length", "refusal", "error"] as const)("follows a turn that ended early (%s) with its own note", (stopReason) => {
    const r = { ...turn("okafor", "DR. OKAFOR", 1, "Pacing and"), stopReason };
    expect(turnForPrompt(r)).toBe(`DR. OKAFOR:\nPacing and\n[${STOP_NOTES[stopReason]}]\n\n`);
  });

  it("gives each stop reason a different note", () => {
    expect(new Set(Object.values(STOP_NOTES)).size).toBe(3);
  });

  it("labels every citation when there is no reader", () => {
    expect(turnForPrompt(turn("chen", "DR. CHEN", 1, "[Source 1]"))).toBe("DR. CHEN:\n[DR. CHEN's Source 1]\n\n");
  });

  it("gives each expert in a run its own turns plain and the others' labelled", async () => {
    const { client, stream } = fakeClient([
      { text: "Families [Source 1].", stop_reason: "end_turn" },
      { text: "Pacing [Source 3].", stop_reason: "end_turn" },
      { text: "", stop_reason: "end_turn" },
      { text: "", stop_reason: "end_turn" },
    ]);
    await runRoundtable(client, "brief", [expert("chen", "DR. CHEN"), expert("okafor", "DR. OKAFOR")], {}, {
      roundCount: 2,
      interview: "",
    });
    const okaforFirst = params(stream, 1).messages[0].content as string;
    const chenSecond = params(stream, 2).messages[0].content as string;
    expect(okaforFirst).toContain("[DR. CHEN's Source 1]");
    expect(chenSecond).toContain("DR. CHEN:\nFamilies [Source 1].");
    expect(chenSecond).toContain("DR. OKAFOR:\nPacing [DR. OKAFOR's Source 3].");
  });
});
