import { describe, expect, it } from "vitest";
import { normalizeExperts } from "./facilitator";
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
    const [e] = normalizeExperts([{} as never]);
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
});
