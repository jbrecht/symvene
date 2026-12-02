import { describe, expect, it } from "vitest";
import { buildSynthesisPrompt, buildTranscript } from "./synthesizer";
import type { Expert, RoundtableSession } from "./types";

const expert: Expert = { id: "chen", displayName: "DR. CHEN", model: "m", systemPrompt: "" };

const session = (interview: string): RoundtableSession => ({
  brief: "Why do our students lag on PISA?",
  interview,
  experts: [expert],
  rounds: [[{ expertId: "chen", displayName: "DR. CHEN", round: 1, content: "My view." }]],
  synthesis: "",
});

describe("buildTranscript", () => {
  it("puts the interview after the brief and before the rounds", () => {
    const t = buildTranscript(session("User: We run twelve schools."));
    expect(t).toContain("INTERVIEW:\nUser: We run twelve schools.");
    expect(t.indexOf("BRIEF:")).toBeLessThan(t.indexOf("INTERVIEW:"));
    expect(t.indexOf("User: We run twelve schools.")).toBeLessThan(t.indexOf("=== ROUND 1"));
  });

  it("leaves the interview out when there was none", () => {
    expect(buildTranscript(session(""))).not.toContain("INTERVIEW");
  });
});

describe("buildSynthesisPrompt", () => {
  it("tells the synthesis not to report unsourced expert claims as findings", () => {
    const p = buildSynthesisPrompt([expert]);
    expect(p).toMatch(/is that expert's claim, not a finding/);
    expect(p).toMatch(/the INTERVIEW if there is one/);
    expect(p).toMatch(/the Facilitator's lines are questions, not facts/);
  });

  it("treats an expert's own stories as fiction, never as grounding", () => {
    const p = buildSynthesisPrompt([expert]);
    expect(p).toMatch(/"direct experience" are fiction, so they are never evidence/);
    expect(p).toMatch(/about the reader's organisation stay facts, whoever repeats them/);
    expect(p).toMatch(/never repeat the invented details/);
    expect(p).toMatch(/never say a point is "grounded in" an expert's experience/);
  });

  it("credits a figure only to the expert whose turn states it", () => {
    const p = buildSynthesisPrompt([expert]);
    expect(p).toMatch(/Credit a specific figure .* only to the expert whose own turn states it/);
    expect(p).toMatch(/If you aren't sure who said it, give the figure without a name, but still as an expert's estimate/);
    expect(p).toMatch(/never as established/);
  });
});
