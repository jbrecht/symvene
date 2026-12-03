import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { buildSynthesisPrompt, buildTranscript, runSynthesis } from "./synthesizer";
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

  it("labels every citation with the expert whose source list it comes from", () => {
    const t = buildTranscript({
      ...session(""),
      rounds: [
        [
          { expertId: "chen", displayName: "DR. CHEN", round: 1, content: "Families [Source 1]." },
          { expertId: "okafor", displayName: "DR. OKAFOR", round: 1, content: "No citations." },
        ],
      ],
    });
    expect(t).toContain("DR. CHEN:\nFamilies [DR. CHEN's Source 1].\n\n");
    expect(t).toContain("DR. OKAFOR:\nNo citations.\n\n");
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

  it("names the labelled citation form and forbids repeating one", () => {
    const p = buildSynthesisPrompt([expert]);
    expect(p).toMatch(/labels every citation with the expert it belongs to, as \[NAME's Source N\]/);
    expect(p).toMatch(/Never repeat a citation in your summary/);
  });

  it("credits a figure only to the expert whose turn states it", () => {
    const p = buildSynthesisPrompt([expert]);
    expect(p).toMatch(/Credit a specific figure .* only to the expert whose own turn states it/);
    expect(p).toMatch(/If you aren't sure who said it, give the figure without a name, but still as an expert's estimate/);
    expect(p).toMatch(/never as established/);
  });
});

describe("runSynthesis", () => {
  // Streams `text` through the "text" event, then resolves with `stop_reason`.
  const client = (text: string, stop_reason: string | null) =>
    ({
      messages: {
        stream: () => {
          let onText: (delta: string) => void = () => {};
          return {
            on: (event: string, fn: (delta: string) => void) => {
              if (event === "text") onText = fn;
            },
            finalMessage: async () => {
              onText(text);
              return { stop_reason };
            },
          };
        },
      },
    }) as unknown as Anthropic;

  it.each([
    ["max_tokens", "length"],
    ["refusal", "refusal"],
    ["end_turn", undefined],
  ])("reports a synthesis that stopped with %s as %s", async (stop_reason, stopReason) => {
    const out = await runSynthesis(client("Do X and", stop_reason), session(""));
    expect(out).toEqual({ content: "Do X and", stopReason });
  });
});
