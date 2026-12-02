import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { facilitatorTurn, formatInterview, normalizeExperts } from "./facilitator";
import { MODELS } from "./types";

describe("normalizeExperts", () => {
  it("assigns the expert model and trims the persona fields", () => {
    const [e] = normalizeExperts([
      {
        id: "chen",
        displayName: "  DR. CHEN (Economist) ",
        systemPrompt: "  You are Dr. Chen.\n",
        informationNeeds: [" wage data ", "", "   ", "PISA scores"],
      },
    ]);
    expect(e).toEqual({
      id: "chen",
      displayName: "DR. CHEN (Economist)",
      model: MODELS.expert,
      systemPrompt: "You are Dr. Chen.",
      informationNeeds: ["wage data", "PISA scores"],
    });
  });

  it("slugifies ids", () => {
    const [e] = normalizeExperts([{ id: "Dr. Chen_Economist!", displayName: "x", systemPrompt: "" }]);
    expect(e.id).toBe("dr-chen-economist");
  });

  it("derives the id from the display name when the id is empty", () => {
    const [e] = normalizeExperts([{ id: "", displayName: "Prof. Ada Lee", systemPrompt: "" }]);
    expect(e.id).toBe("prof-ada-lee");
  });

  it("falls back to a positional id and name when both are blank", () => {
    const experts = normalizeExperts([
      { id: "a", displayName: "A", systemPrompt: "" },
      { id: "!!!", displayName: "   ", systemPrompt: "" },
    ]);
    expect(experts[1].id).toBe("expert-2");
    expect(experts[1].displayName).toBe("Expert 2");
  });

  it("de-duplicates ids so every expert's id is unique", () => {
    const ids = normalizeExperts([
      { id: "skeptic", displayName: "A", systemPrompt: "" },
      { id: "skeptic", displayName: "B", systemPrompt: "" },
      { id: "Skeptic", displayName: "C", systemPrompt: "" },
    ]).map((e) => e.id);
    expect(ids).toEqual(["skeptic", "skeptic-2", "skeptic-3"]);
  });

  it("keeps suffixing until the id is unique, even when a suffix is already taken", () => {
    const ids = normalizeExperts([
      { id: "x-3", displayName: "A", systemPrompt: "" },
      { id: "x", displayName: "B", systemPrompt: "" },
      { id: "x", displayName: "C", systemPrompt: "" },
    ]).map((e) => e.id);
    expect(ids).toEqual(["x-3", "x", "x-3-3"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("tolerates missing optional fields from a malformed tool call", () => {
    const [e] = normalizeExperts([{}]);
    expect(e).toEqual({
      id: "expert-1",
      displayName: "Expert 1",
      model: MODELS.expert,
      systemPrompt: "",
      informationNeeds: [],
    });
  });

  it("returns an empty panel for an empty proposal", () => {
    expect(normalizeExperts([])).toEqual([]);
  });

  it("returns an empty panel when experts isn't an array", () => {
    expect(normalizeExperts(undefined)).toEqual([]);
    expect(normalizeExperts(null)).toEqual([]);
    expect(normalizeExperts("Dr. Chen")).toEqual([]);
    expect(normalizeExperts({ id: "chen" })).toEqual([]);
  });

  it("drops informationNeeds entries that aren't strings", () => {
    const [e] = normalizeExperts([
      { id: "a", displayName: "A", systemPrompt: "", informationNeeds: ["cost data", 42, null, { q: 1 }, "  "] },
    ]);
    expect(e.informationNeeds).toEqual(["cost data"]);
  });

  it("treats a non-array informationNeeds as none", () => {
    const [e] = normalizeExperts([{ id: "a", displayName: "A", systemPrompt: "", informationNeeds: "cost data" }]);
    expect(e.informationNeeds).toEqual([]);
  });

  it("gives a non-string displayName and id the positional fallback", () => {
    const [e] = normalizeExperts([{ id: 7, displayName: { first: "Ada" }, systemPrompt: "" }]);
    expect(e.id).toBe("expert-1");
    expect(e.displayName).toBe("Expert 1");
  });

  it("drops a non-string systemPrompt", () => {
    const [e] = normalizeExperts([{ id: "a", displayName: "A", systemPrompt: ["be terse"] }]);
    expect(e.systemPrompt).toBe("");
  });

  it("falls back to the display name when the id slugifies to nothing", () => {
    const [e] = normalizeExperts([{ id: "!!!", displayName: "Ada", systemPrompt: "" }]);
    expect(e.id).toBe("ada");
  });

  it("treats an expert that isn't an object as one with no fields", () => {
    const experts = normalizeExperts([null, "Dr. Chen", { id: "b", displayName: "B", systemPrompt: "" }]);
    expect(experts.map((e) => [e.id, e.displayName])).toEqual([
      ["expert-1", "Expert 1"],
      ["expert-2", "Expert 2"],
      ["b", "B"],
    ]);
  });
});

describe("formatInterview", () => {
  it("labels each turn and keeps them in order", () => {
    expect(
      formatInterview([
        { speaker: "facilitator", text: "How many schools do you run?" },
        { speaker: "you", text: "  Twelve, all middle schools.\n" },
      ])
    ).toBe("Facilitator: How many schools do you run?\n\nUser: Twelve, all middle schools.");
  });

  it("leaves out the brief and button presses, keeping answers given after a regenerate", () => {
    expect(
      formatInterview([
        { speaker: "you", text: "Why do our students lag on PISA?", kind: "brief" },
        { speaker: "facilitator", text: "Q1?" },
        { speaker: "you", text: "A1." },
        { speaker: "you", text: "(asked for a different panel)", kind: "action" },
        { speaker: "facilitator", text: "Q2?" },
        { speaker: "you", text: "A2." },
      ])
    ).toBe("Facilitator: Q1?\n\nUser: A1.\n\nFacilitator: Q2?\n\nUser: A2.");
  });

  it("is empty when the Facilitator went straight to the panel", () => {
    expect(formatInterview([{ speaker: "you", text: "The brief", kind: "brief" }])).toBe("");
    expect(formatInterview([{ speaker: "you", text: "   " }])).toBe("");
    expect(formatInterview([])).toBe("");
  });
});

describe("facilitatorTurn", () => {
  it("tells the Facilitator not to write invented facts about the user into personas", async () => {
    const stream = vi.fn(() => ({
      on: () => undefined,
      finalMessage: async () => ({ content: [{ type: "text", text: "A question?" }] }),
    }));
    const client = { messages: { stream } } as unknown as Anthropic;
    const result = await facilitatorTurn(client, [{ role: "user", content: "brief" }]);

    expect(result).toMatchObject({ type: "question", text: "A question?" });
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.system).toMatch(/only facts about it that the user actually gave you/);
    expect(params.system).toMatch(/never fill in its size, budget, staff or results yourself/);
    expect(params.system).toMatch(/never to invent facts about the user's situation/);
    expect(params.system).toMatch(/never to argue from invented stories about their own workplace/);
    expect(params.system).toMatch(/don't write such stories into the persona either/);
  });
});
