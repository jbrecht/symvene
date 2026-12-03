import type Anthropic from "@anthropic-ai/sdk";
import type { Expert, RoundtableSession, StopReason } from "./types";
import { MODELS } from "./types";
import { ROUND_TITLES, stopReasonOf, turnForPrompt } from "./roundtable";

// ["a", "b", "c"] -> "a, b, and c"
function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function buildSynthesisPrompt(experts: Expert[]): string {
  const roster = joinList(experts.map((e) => e.displayName));
  return `You are a neutral facilitator summarising a roundtable discussion between these experts: ${roster}. Your job is to produce a clear, actionable summary for the person who posed the original brief.

Your summary should:
1. Identify 2-3 points of genuine consensus across the experts
2. Identify 1-2 meaningful points of disagreement and explain why they matter for the reader's decision
3. Propose 2-3 specific, concrete next steps or directions that emerged from the discussion — each described in enough detail to act on
4. Be honest about uncertainty: if the experts disagreed about something important, say so rather than papering over it

Refer to the experts by the names they used in the transcript. Do not invent experts who were not part of this discussion.

Credit a specific figure (a number, range, price or date) only to the expert whose own turn states it, exactly as stated there. Experts often give similar figures, so check the turn before naming anyone. If you aren't sure who said it, give the figure without a name, but still as an expert's estimate ("one expert put it at…"), never as established.

The experts may cite source material. Each expert's source numbers are private to its own list, so the transcript labels every citation with the expert it belongs to, as [NAME's Source N]. Never repeat a citation in your summary. When a grounded claim matters, attribute it instead ("the cost data DR. CHEN cited", "the survey THE SKEPTIC pointed to").

Keep what is known apart from what an expert asserted. Facts about the reader's own situation come only from the BRIEF at the top of the transcript, the reader's own answers in the INTERVIEW if there is one (the User: lines; the Facilitator's lines are questions, not facts), or source material an expert cited. A specific fact or figure an expert states without citing a source — about the reader's organisation, or about an organisation the expert claims to have run — is that expert's claim, not a finding. Never present it as established or as a fact about the reader: attribute it as that expert's estimate or assumption and, where it matters, name it as something the reader should check, or leave it out. Don't describe an expert by an invented background either ("who runs 47 schools"); the experts are AI personas.

The same goes for an expert's own stories. A persona's own workplace, career and "direct experience" are fiction, so they are never evidence (facts the brief, the interview or a source gives about the reader's organisation stay facts, whoever repeats them): never say a point is "grounded in" an expert's experience or account, never repeat the invented details (class sizes, caseloads, staffing histories), and never let a story stand in for support. Weigh the argument itself and what it cites; when a point rests only on an expert's story, say it is that expert's view.

Keep the summary to around 400 words. Write in plain language. The reader wants to know what to do next.`;
}

function buildTranscript(session: RoundtableSession): string {
  let transcript = `BRIEF: ${session.brief}\n\n`;
  if (session.interview) transcript += `INTERVIEW:\n${session.interview}\n\n`;
  session.rounds.forEach((round, i) => {
    transcript += `=== ROUND ${i + 1}: ${ROUND_TITLES[i] ?? `Round ${i + 1}`} ===\n\n`;
    for (const r of round) transcript += turnForPrompt(r);
  });
  return transcript;
}

export interface SynthesisCallbacks {
  onStart?(): void;
  onText?(delta: string): void;
}

// `stopReason` is set when the synthesis ended before the model finished it.
export async function runSynthesis(
  client: Anthropic,
  session: RoundtableSession,
  cb: SynthesisCallbacks = {}
): Promise<{ content: string; stopReason?: StopReason }> {
  cb.onStart?.();
  const stream = client.messages.stream({
    model: MODELS.synthesis,
    max_tokens: 2048,
    system: buildSynthesisPrompt(session.experts),
    messages: [{ role: "user", content: buildTranscript(session) }],
  });

  let content = "";
  stream.on("text", (delta) => {
    content += delta;
    cb.onText?.(delta);
  });
  const final = await stream.finalMessage();
  return { content, stopReason: stopReasonOf(final.stop_reason) };
}

export { buildTranscript };
