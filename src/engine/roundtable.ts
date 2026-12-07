import type Anthropic from "@anthropic-ai/sdk";
import type { Expert, ExpertResponse, RoundtableSession, StopReason } from "./types";

// Round-specific framing. The number of rounds is just this array's length.
const ROUND_INSTRUCTIONS = [
  "You are sharing your initial perspective on the brief. You may acknowledge what colleagues said before you, but focus on your own view. Be substantive and specific rather than vaguely agreeable.",
  "You have now heard from the other experts. Respond directly to them — agree where you genuinely agree, push back hard where you don't, and sharpen your position. Be specific about where you differ and why.",
  "This is the final round. Stop debating and commit to your OWN concrete, actionable recommendations for the person who posed the brief — your recommendations alone, not a write-up of the whole panel's. Be specific enough to act on. Then name the single biggest remaining risk or open question in one sentence, and stop.",
] as const;

export const ROUND_TITLES = [
  "Initial Perspectives",
  "Responses & Pushback",
  "Recommendations",
] as const;

// Personas ask for 200–300 words; this leaves room for a rebuttal that runs several times that.
export const EXPERT_MAX_TOKENS = 2048;

// Shown wherever a response that ended early is displayed, exported or handed to a model.
export const STOP_NOTES: Record<StopReason, string> = {
  length: "Cut off at the response length limit: the rest is missing.",
  refusal: "Stopped when the model declined to continue: the rest is missing.",
  error: "Interrupted by an error: the rest is missing.",
};

export function stopReasonOf(apiStopReason: string | null): StopReason | undefined {
  if (apiStopReason === "max_tokens") return "length";
  if (apiStopReason === "refusal") return "refusal";
  return undefined;
}

// "[Source 3]", "[source 1, 3]", "[Sources: 2 and 4]", "[Source 2 — notes.pdf]".
const CITATION = /\[(Sources?:?\s*\d[^[\]\n]*)\]/gi;

// Each expert's [Source N] numbers index its own source list, so a reader who sees another
// expert's bare [Source 3] cites it against the wrong list (#54).
export function labelCitations(text: string, owner: string): string {
  return text.replace(CITATION, (_, cite: string) => `[${owner}'s ${cite}]`);
}

// A turn as later experts and the synthesis read it, so a turn that ended early isn't taken as
// complete.
// Citations are labelled with the turn's speaker, except in the reader's own turns.
export function turnForPrompt(r: ExpertResponse, readerId?: string): string {
  const content = r.expertId === readerId ? r.content : labelCitations(r.content, r.displayName);
  const body = r.stopReason ? `${content}\n[${STOP_NOTES[r.stopReason]}]` : content;
  return `${r.displayName}:\n${body}\n\n`;
}

// Fold a finished turn's flags into rounds built up from streamed text (onTurnStart/onText),
// so what the UI shows and exports carries `stopReason` too. Returns new arrays.
export function markTurnEnd(rounds: ExpertResponse[][], response: ExpertResponse): ExpertResponse[][] {
  const { stopReason } = response;
  if (!stopReason) return rounds;
  return rounds.map((round, i) =>
    i !== response.round - 1
      ? round
      : round.map((t) => (t.expertId === response.expertId ? { ...t, stopReason } : t))
  );
}

export interface RoundtableCallbacks {
  onPhase?(roundIndex: number, title: string): void;
  onTurnStart?(expert: Expert, round: number): void;
  onText?(expert: Expert, round: number, delta: string): void;
  onTurnEnd?(response: ExpertResponse): void;
}

// Personas are first-person practitioners, so left alone they fill gaps about the user's
// situation with plausible specifics ("my 47 schools", "60% of your teachers") that the
// synthesis then reports as findings, and argue from invented stories about their own
// workplace ("five sections of 28-32 kids") that the synthesis treats as grounding (#30).
// A saved panel's persona may carry facts from an interview for a different brief (#48).
export const FACTS_RULE = `FACTS ABOUT THE PERSON'S SITUATION. Specific facts about the situation of the person who posed the brief — counts, percentages, budgets, staff, results, history — may come only from the brief, the person's own answers in the interview (the User: lines; the Facilitator's lines are questions, not facts), or cited source material above. Never invent them, even where your role would plausibly know them. A fact about their situation written into your own role description counts only when the brief or the interview states it too; otherwise treat it as unknown. Where a specific would change your advice, frame it as a hypothetical ("if most of your team is new to this…") or as a question for them to check. Your own background is a lens, not evidence. Argue from the expertise and judgement your role gives you, never from made-up specifics of your own workplace (headcounts, caseloads, budgets, how many bosses you've had, who trained you) or from stories about it offered as proof. A short illustration is fine only when it is plainly hypothetical ("picture a clinic that books patients every ten minutes…"). If your role sits inside the person's own organisation, facts about it still come only from the brief, the interview or sources, as above. Follow this quietly: stay in character and don't mention this rule. General knowledge from your field is fine when you present it as general, not as a fact about them.`;

// Appended to every persona at run time, saved panels included: the full FACTS_RULE sits at
// the end of a long user turn, and a persona's "stay fully in character" outweighed it (#59).
export const EVIDENCE_RULE = `Never offer invented statistics or first-hand observations ("what I've seen in the schools I've worked with") as evidence. Cite a source, give a figure as your general estimate, or ask.`;

function expertSystemPrompt(expert: Expert): string {
  return expert.systemPrompt ? `${expert.systemPrompt}\n\n${EVIDENCE_RULE}` : EVIDENCE_RULE;
}

export function buildPrompt(
  brief: string,
  completedRounds: ExpertResponse[][],
  currentRound: ExpertResponse[],
  roundIndex: number,
  sources: string,
  speaker: Pick<Expert, "id" | "displayName">,
  interview = ""
): string {
  const { displayName } = speaker;
  let prompt = `BRIEF:\n${brief}\n\n`;

  if (interview) {
    prompt += `INTERVIEW (the Facilitator's questions after the brief, and the person's answers on the User: lines):\n${interview}\n\n`;
  }

  if (sources) {
    // The rules sit here, beside the list they govern, not at the end of this long turn, where
    // rules lose weight (#59).
    prompt += `SOURCE MATERIAL available to you (this may include documents you requested). Use it as evidence, and cite it this way:
- Put [Source N] only right after a claim that passage itself states, and check the number against the list below.
- Leave your own reasoning, estimates, comparisons and conclusions uncited, even when a source inspired them.
- Never cite a passage for a comparison, a cause or a group of people it doesn't name.
- Cite only this list. A [NAME's Source N] in another expert's turn is from that expert's list, not yours: to build on it, credit the expert by name and give no [Source N].
Where the material doesn't cover a point you need — including evidence you asked for but wasn't provided — reason from your own expertise and say so plainly. Do not invent facts or citations:\n\n${sources}\n\n`;
  }

  completedRounds.forEach((round, i) => {
    prompt += `=== ROUND ${i + 1}: ${ROUND_TITLES[i] ?? `Round ${i + 1}`} ===\n\n`;
    for (const r of round) prompt += turnForPrompt(r, speaker.id);
  });

  if (currentRound.length > 0) {
    prompt += `=== ROUND ${roundIndex + 1} SO FAR ===\n\n`;
    for (const r of currentRound) prompt += turnForPrompt(r, speaker.id);
  }

  prompt += `${FACTS_RULE}\n\n`;

  prompt += ROUND_INSTRUCTIONS[roundIndex] ?? ROUND_INSTRUCTIONS[ROUND_INSTRUCTIONS.length - 1];

  // The transcript above is a script of "Name:\ncontent" turns, which tempts the model to
  // keep writing and speak for the other experts too (especially in the recommendations
  // round). Pin it to a single first-person turn as this expert only.
  prompt += `\n\nRespond now as ${displayName}, and only as ${displayName}. Write a single first-person turn that is your own contribution. Do NOT write, summarise, or label any other expert's response — no "NAME:" headings for other people; they speak for themselves. Don't restate your own name as a heading either.`;

  return prompt;
}

async function callExpert(
  client: Anthropic,
  expert: Expert,
  userMessage: string,
  round: number,
  cb: RoundtableCallbacks
): Promise<ExpertResponse> {
  cb.onTurnStart?.(expert, round);

  const stream = client.messages.stream({
    model: expert.model,
    max_tokens: EXPERT_MAX_TOKENS,
    system: expertSystemPrompt(expert),
    messages: [{ role: "user", content: userMessage }],
  });

  let content = "";
  stream.on("text", (delta) => {
    content += delta;
    cb.onText?.(expert, round, delta);
  });
  const final = await stream.finalMessage();

  const stopReason = stopReasonOf(final.stop_reason);
  const response: ExpertResponse = {
    expertId: expert.id,
    displayName: expert.displayName,
    round,
    content,
    ...(stopReason ? { stopReason } : {}),
  };
  cb.onTurnEnd?.(response);
  return response;
}

export interface RoundtableOptions {
  roundCount?: number;
  // Per-expert RAG source material, injected into that expert's turns. Returns "" for an
  // expert with no grounding. Each expert sees only its own scoped sources.
  sourcesFor?: (expertId: string) => string;
  // The Facilitator interview (formatInterview), so experts can use the facts the person
  // gave there; "" when there was none. Required so a caller can't drop it silently.
  interview: string;
}

export async function runRoundtable(
  client: Anthropic,
  brief: string,
  experts: Expert[],
  cb: RoundtableCallbacks,
  opts: RoundtableOptions
): Promise<RoundtableSession> {
  const roundCount = opts.roundCount ?? ROUND_INSTRUCTIONS.length;
  const interview = opts.interview.trim();
  const rounds: ExpertResponse[][] = [];

  for (let roundIndex = 0; roundIndex < roundCount; roundIndex++) {
    cb.onPhase?.(roundIndex, ROUND_TITLES[roundIndex] ?? `Round ${roundIndex + 1}`);
    const currentRound: ExpertResponse[] = [];

    for (const expert of experts) {
      const sources = opts.sourcesFor?.(expert.id) ?? "";
      const prompt = buildPrompt(
        brief,
        rounds,
        currentRound,
        roundIndex,
        sources,
        expert,
        interview
      );
      const response = await callExpert(client, expert, prompt, roundIndex + 1, cb);
      currentRound.push(response);
    }

    rounds.push(currentRound);
  }

  return { brief, interview, experts, rounds, synthesis: "" };
}
