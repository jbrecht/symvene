import { useRef, useState } from "react";
import { makeClient } from "../engine/client";
import { markTurnEnd, runRoundtable, ROUND_TITLES, STOP_NOTES } from "../engine/roundtable";
import { runSynthesis } from "../engine/synthesizer";
import { lensQuery, retrieve } from "../engine/rag";
import { formatSources, scopedChunks } from "../engine/retrieval";
import {
  exportVisuals,
  toMarkdown,
  transcriptFilename,
  type ExportVisual,
} from "../engine/transcript";
import {
  applyRepair,
  generateVisualizations,
  onRenderFailure,
  tryRepair,
} from "../engine/visualize";
import type { RepairableVisualization } from "../engine/visualize";
import { vegaSpecToPng } from "../lib/vegaImage";
import { Markdown } from "./Markdown";
import { Visuals } from "./Visuals";
import type { DocChunk, RetrievedChunk } from "../engine/retrieval";
import type { Expert, ExpertResponse, StopReason } from "../engine/types";

type RunState = {
  rounds: ExpertResponse[][];
  synthesis: string;
  synthesisStop?: StopReason; // set when the synthesis ended before the model finished it
  status: "idle" | "retrieving" | "running" | "synthesizing" | "done" | "error";
  error: string;
  passageCount: number; // distinct passages used across the panel (deduped)
  sourceDocCount: number; // distinct documents those passages came from
  sourcesNote: string; // non-fatal warning if retrieval failed
  // Each expert's retrieved grounding, in [Source N] order — backs the clickable citations.
  sources: Record<string, RetrievedChunk[]>;
};

const INITIAL: RunState = {
  rounds: [],
  synthesis: "",
  status: "idle",
  error: "",
  passageCount: 0,
  sourceDocCount: 0,
  sourcesNote: "",
  sources: {},
};

// One expert turn. `sources` is that expert's retrieved grounding in [Source N] order;
// clicking a citation in the text reveals the cited passage below the turn.
function TurnCard({ turn, sources }: { turn: ExpertResponse; sources: RetrievedChunk[] }) {
  const [openSource, setOpenSource] = useState<number | null>(null);
  const open = openSource != null ? sources[openSource - 1] : undefined;

  return (
    <article className="rounded-xl border border-neutral-800 bg-neutral-900/50 p-4">
      <div className="text-sm font-semibold text-white">{turn.displayName}</div>
      {(turn.content || !turn.stopReason) && (
        <div className="mt-2 text-sm text-neutral-300">
          {turn.content ? (
            <Markdown
              onCitation={
                sources.length > 0
                  ? (n) => {
                      if (n < 1 || n > sources.length) return; // hallucinated citation
                      setOpenSource((cur) => (cur === n ? null : n));
                    }
                  : undefined
              }
            >
              {turn.content}
            </Markdown>
          ) : (
            <span className="text-neutral-600">…</span>
          )}
        </div>
      )}
      {turn.stopReason && (
        <p className="mt-2 text-xs text-amber-400">{STOP_NOTES[turn.stopReason]}</p>
      )}
      {open && (
        <div className="mt-3 rounded-lg border border-violet-900/60 bg-violet-950/20 p-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs font-medium text-violet-300">
              Source {openSource} — {open.chunk.docName}
            </span>
            <button
              onClick={() => setOpenSource(null)}
              className="text-xs text-neutral-500 hover:text-neutral-300"
            >
              close
            </button>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-neutral-300">
            {open.chunk.text.trim()}
          </p>
        </div>
      )}
    </article>
  );
}

export function RoundtableView({
  apiKey,
  experts,
  brief,
  interview,
  voyageKey,
  chunks,
}: {
  apiKey: string;
  experts: Expert[];
  brief: string;
  interview: string; // the Facilitator interview; "" when there was none
  voyageKey: string | null;
  chunks: DocChunk[];
}) {
  const [state, setState] = useState<RunState>(INITIAL);
  const [copied, setCopied] = useState(false);
  const [viz, setViz] = useState<{
    status: "idle" | "generating" | "done" | "error";
    items: RepairableVisualization[];
    error: string;
  }>({ status: "idle", items: [], error: "" });
  // Bumped on each Visualize run, so a repair that finishes after Regenerate is dropped.
  const vizRun = useRef(0);
  const started = useRef(false);
  // The turn whose stream hasn't ended yet, so a failed run can mark it interrupted.
  const streaming = useRef<ExpertResponse | null>(null);

  const hasCorpus = !!voyageKey && chunks.length > 0;

  function transcriptMarkdown(visuals: ExportVisual[] = viz.items) {
    const grounding =
      state.passageCount > 0
        ? `Grounded in ${state.passageCount} passage${state.passageCount === 1 ? "" : "s"} from ${state.sourceDocCount} document${state.sourceDocCount === 1 ? "" : "s"}.`
        : undefined;
    return toMarkdown({
      brief,
      experts,
      rounds: state.rounds,
      synthesis: state.synthesis,
      synthesisStop: state.synthesisStop,
      grounding,
      visuals,
      sources: state.sources,
    });
  }

  async function visualize() {
    vizRun.current += 1;
    setViz({ status: "generating", items: [], error: "" });
    try {
      const items = await generateVisualizations(makeClient(apiKey), {
        brief,
        interview,
        experts,
        rounds: state.rounds,
        synthesis: state.synthesisStop
          ? `${state.synthesis}\n[${STOP_NOTES[state.synthesisStop]}]`
          : state.synthesis,
      });
      setViz({ status: "done", items, error: "" });
    } catch (err) {
      setViz({
        status: "error",
        items: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A visual failed to render: repair it once (see onRenderFailure), then show the result.
  async function handleRenderError(index: number, message: string) {
    const item = viz.items[index];
    if (!item) return;
    const run = vizRun.current;
    const update = (fn: (v: RepairableVisualization) => RepairableVisualization) =>
      setViz((s) =>
        vizRun.current !== run
          ? s
          : { ...s, items: s.items.map((it, i) => (i === index ? fn(it) : it)) }
      );
    const { next, repair } = onRenderFailure(item);
    if (next !== item) update((it) => onRenderFailure(it).next);
    if (!repair) return;
    const spec = await tryRepair(makeClient(apiKey), item, message);
    update((it) => applyRepair(it, spec));
  }

  async function downloadTranscript() {
    // Rasterise Vega-Lite charts to embedded PNGs so the .md renders anywhere.
    const visuals = await exportVisuals(viz.items, vegaSpecToPng);
    const blob = new Blob([transcriptMarkdown(visuals)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = transcriptFilename(brief);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function copyTranscript() {
    try {
      await navigator.clipboard.writeText(transcriptMarkdown());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard may be unavailable (e.g. insecure context) — ignore
    }
  }

  async function run() {
    if (started.current) return;
    started.current = true;
    setState({ ...INITIAL, status: "running" });

    try {
      const client = makeClient(apiKey);

      // Retrieve grounding material per expert: each draws from its own private docs plus
      // the shared corpus, with a query shaped by its lens. One expert's retrieval failing
      // leaves only that expert ungrounded.
      const sourcesByExpert: Record<string, string> = {};
      if (hasCorpus) {
        setState((s) => ({ ...s, status: "retrieving" }));
        // Dedupe across experts: a shared passage retrieved by several experts counts once.
        const usedPassages = new Set<string>();
        const usedDocs = new Set<string>();
        const retrievedByExpert: Record<string, RetrievedChunk[]> = {};
        let note = "";
        for (const expert of experts) {
          const scoped = scopedChunks(chunks, expert.id);
          if (scoped.length === 0) continue;
          try {
            const retrieved = await retrieve(voyageKey!, lensQuery(brief, expert), scoped);
            sourcesByExpert[expert.id] = formatSources(retrieved);
            retrievedByExpert[expert.id] = retrieved;
            for (const r of retrieved) {
              usedPassages.add(r.chunk.id);
              usedDocs.add(r.chunk.docId);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            note = `Some source retrieval failed (${msg}). Affected experts run without it.`;
          }
        }
        setState((s) => ({
          ...s,
          status: "running",
          passageCount: usedPassages.size,
          sourceDocCount: usedDocs.size,
          sourcesNote: note,
          sources: retrievedByExpert,
        }));
      }

      const session = await runRoundtable(
        client,
        brief,
        experts,
        {
          onTurnStart: (expert, round) => {
            streaming.current = {
              expertId: expert.id,
              displayName: expert.displayName,
              round,
              content: "",
            };
            setState((s) => {
              const rounds = s.rounds.map((r) => [...r]);
              while (rounds.length < round) rounds.push([]);
              rounds[round - 1].push({
                expertId: expert.id,
                displayName: expert.displayName,
                round,
                content: "",
              });
              return { ...s, rounds };
            });
          },
          onText: (_expert, round, delta) => {
            setState((s) => {
              const rounds = s.rounds.map((r) => [...r]);
              const turn = rounds[round - 1][rounds[round - 1].length - 1];
              rounds[round - 1][rounds[round - 1].length - 1] = {
                ...turn,
                content: turn.content + delta,
              };
              return { ...s, rounds };
            });
          },
          onTurnEnd: (response) => {
            streaming.current = null;
            setState((s) => ({ ...s, rounds: markTurnEnd(s.rounds, response) }));
          },
        },
        { sourcesFor: (id) => sourcesByExpert[id] ?? "", interview }
      );

      setState((s) => ({ ...s, status: "synthesizing" }));
      const { stopReason } = await runSynthesis(client, session, {
        onText: (delta) => setState((s) => ({ ...s, synthesis: s.synthesis + delta })),
      });

      setState((s) => ({ ...s, status: "done", synthesisStop: stopReason }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const interrupted = streaming.current;
      streaming.current = null;
      setState((s) => ({
        ...s,
        status: "error",
        error: message,
        rounds: interrupted ? markTurnEnd(s.rounds, { ...interrupted, stopReason: "error" }) : s.rounds,
        synthesisStop: s.status === "synthesizing" && s.synthesis ? "error" : s.synthesisStop,
      }));
      started.current = false;
    }
  }

  if (state.status === "idle") {
    return (
      <div className="space-y-2">
        <button
          onClick={run}
          className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
        >
          Start roundtable
        </button>
        {hasCorpus && (
          <p className="text-xs text-neutral-500">
            Experts will be grounded in your {chunks.length} source chunk
            {chunks.length === 1 ? "" : "s"}.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {state.status === "retrieving" && (
        <p className="text-xs text-violet-400">Retrieving source material…</p>
      )}
      {state.passageCount > 0 && (
        <p className="text-xs text-emerald-400">
          Grounded the panel in {state.passageCount} passage
          {state.passageCount === 1 ? "" : "s"} from {state.sourceDocCount} document
          {state.sourceDocCount === 1 ? "" : "s"}.
        </p>
      )}
      {state.sourcesNote && (
        <p className="rounded-lg border border-amber-900 bg-amber-950/30 p-2 text-xs text-amber-300">
          {state.sourcesNote}
        </p>
      )}

      {state.rounds.map((round, i) => (
        <section key={i}>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-violet-400">
            Round {i + 1} — {ROUND_TITLES[i] ?? ""}
          </h2>
          <div className="space-y-4">
            {round.map((turn, j) => (
              <TurnCard key={j} turn={turn} sources={state.sources[turn.expertId] ?? []} />
            ))}
          </div>
        </section>
      ))}

      {(state.status === "synthesizing" || state.synthesis || state.synthesisStop) && (
        <section>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-emerald-400">
            Synthesis
          </h2>
          <div className="rounded-xl border border-emerald-900/50 bg-emerald-950/20 p-4 text-sm text-neutral-200">
            {state.synthesis ? (
              <Markdown>{state.synthesis}</Markdown>
            ) : state.synthesisStop ? null : (
              <span className="text-neutral-600">…</span>
            )}
            {state.synthesisStop && (
              <p className={`${state.synthesis ? "mt-2 " : ""}text-xs text-amber-400`}>
                {STOP_NOTES[state.synthesisStop]}
              </p>
            )}
          </div>
        </section>
      )}

      {state.status === "done" && (
        <section>
          <div className="mb-3 flex items-center gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-widest text-sky-400">
              Visuals
            </h2>
            {viz.status === "generating" ? (
              <span className="text-xs text-violet-400">Generating…</span>
            ) : (
              <button
                onClick={visualize}
                className="rounded-lg border border-neutral-700 px-3 py-1 text-xs text-neutral-300 hover:border-neutral-500"
              >
                {viz.status === "idle" ? "Visualize debate" : "Regenerate"}
              </button>
            )}
          </div>
          {viz.status === "error" && (
            <p className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-xs text-red-300">
              {viz.error}
            </p>
          )}
          {viz.status === "done" && viz.items.length === 0 && (
            <p className="text-xs text-neutral-500">
              The model didn't find a visual that would add much clarity here.
            </p>
          )}
          {viz.items.length > 0 && (
            <Visuals items={viz.items} onRenderError={handleRenderError} />
          )}
        </section>
      )}

      {state.status === "error" && (
        <p className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">
          {state.error}
        </p>
      )}

      {state.status === "done" && (
        <div className="flex items-center gap-3">
          <span className="text-xs text-neutral-500">Done.</span>
          <button
            onClick={downloadTranscript}
            className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:border-neutral-500"
          >
            Download .md
          </button>
          <button
            onClick={copyTranscript}
            className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:border-neutral-500"
          >
            {copied ? "Copied ✓" : "Copy"}
          </button>
        </div>
      )}
    </div>
  );
}
