// On-demand visualization pass: read a finished debate + synthesis and return a small,
// curated set of visualization specs (Mermaid diagrams and/or Vega-Lite data charts). The
// model emits specs, not pixels — the browser renders them. Framework-agnostic.
import type Anthropic from "@anthropic-ai/sdk";
import type { Expert, ExpertResponse } from "./types";
import { MODELS } from "./types";
import { buildTranscript } from "./synthesizer";

export type VizType = "mermaid" | "vega_lite";

export interface Visualization {
  type: VizType;
  title: string;
  caption: string;
  spec: string; // Mermaid diagram source, or a Vega-Lite spec as a JSON string
}

interface VizInput {
  brief: string;
  interview: string; // "" when there was none; required so a caller can't drop it silently
  experts: Expert[];
  rounds: ExpertResponse[][];
  synthesis: string;
}

const PROPOSE_VISUALIZATIONS_TOOL: Anthropic.Tool = {
  name: "propose_visualizations",
  description:
    "Return the visualizations that would genuinely sharpen this debate's final report. Return an empty array if none would add real clarity — do not invent visuals to fill space.",
  input_schema: {
    type: "object",
    properties: {
      visualizations: {
        type: "array",
        description: "Zero or more visualizations, ordered most-useful first.",
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: ["mermaid", "vega_lite"],
              description:
                "'mermaid' for structural/argument diagrams (an agreement/disagreement view, a recommendation quadrantChart, flows); 'vega_lite' for a data chart built ONLY from numbers actually stated in the debate.",
            },
            title: { type: "string", description: "Short heading for the visual." },
            caption: {
              type: "string",
              description:
                "One sentence on what it shows; for data charts, name where the numbers came from (which expert/round/source).",
            },
            spec: {
              type: "string",
              description:
                "For 'mermaid': the Mermaid diagram source. For 'vega_lite': a complete Vega-Lite specification as a JSON string, with the data inline in data.values.",
            },
          },
          required: ["type", "title", "caption", "spec"],
        },
      },
    },
    required: ["visualizations"],
  },
};

const SYSTEM = `You turn a finished expert-panel debate into a small set of visuals for the final report. You are a curator, not a decorator: only produce a visual when it materially clarifies the discussion, and return an empty array when nothing would.

Two kinds:
- mermaid — structural/argument diagrams. Strong defaults: a view of where the experts agree vs. disagree, and a recommendation 2x2 using Mermaid's quadrantChart. Flowcharts of how factors connect are also fine. Use valid Mermaid syntax and concise labels. A diagram shows arguments, not events: an argument in it is credited to the expert who made it. The experts are AI personas, so never draw a persona's own stories or "experience" (their workplace, career, past events) as events or fact.
- vega_lite — a data chart, ONLY when the debate contains real, comparable numbers. Use exactly the numbers stated in the transcript; never invent, estimate, or extrapolate data. Put the data inline (data.values) and name the source in the caption. If there are no real numbers, produce no data chart. A number an expert states without citing a source is that expert's claim, not real data: never chart it. Only numbers from the brief, the user's own answers in the interview (the User: lines), or source material an expert cited count as real.

Nothing in a spec may be loaded or linked: no URLs (other than a Vega-Lite $schema), images, links, click handlers, CSS url() values or HTML tags (other than <br/> in a Mermaid label), and in Mermaid no %%{ }%% directives, front matter, @{ } blocks, $$ math, backslashes (use <br/> for a line break), percent escapes or special space characters (plain spaces only), and no line where the word properties, links or details is followed by a colon, even inside a label. A chart spec has no backslash character inside any string value. A spec that has any of these is rejected.

Keep it to the few visuals that earn their place (usually 1-3). Prefer clarity over cleverness. Make every spec complete and valid.`;

export async function generateVisualizations(
  client: Anthropic,
  input: VizInput
): Promise<Visualization[]> {
  const transcript =
    buildTranscript({
      brief: input.brief,
      interview: input.interview,
      experts: input.experts,
      rounds: input.rounds,
      synthesis: input.synthesis,
    }) + `=== SYNTHESIS ===\n\n${input.synthesis}\n`;

  const stream = client.messages.stream({
    model: MODELS.synthesis,
    max_tokens: 4096,
    system: SYSTEM,
    tools: [PROPOSE_VISUALIZATIONS_TOOL],
    tool_choice: { type: "tool", name: "propose_visualizations" },
    messages: [{ role: "user", content: transcript }],
  });
  const final = await stream.finalMessage();

  const toolUse = final.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
  );
  if (!toolUse) return [];

  const raw = (toolUse.input as { visualizations?: unknown }).visualizations;
  if (!Array.isArray(raw)) return [];

  // Validate defensively — drop anything malformed rather than rendering garbage.
  const out: Visualization[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const v = item as Record<string, unknown>;
    const type: VizType | null =
      v.type === "vega_lite" ? "vega_lite" : v.type === "mermaid" ? "mermaid" : null;
    const spec = typeof v.spec === "string" ? v.spec.trim() : "";
    if (!type || !spec) continue;
    out.push({
      type,
      title: typeof v.title === "string" ? v.title : "",
      caption: typeof v.caption === "string" ? v.caption : "",
      spec,
    });
  }
  return out;
}

// --- Repair -------------------------------------------------------------------------------
// A spec that fails to render gets exactly one repair attempt: the model sees the spec and the
// renderer's error and returns a corrected spec. The UI tracks each visual's attempt with
// `repair`; the transitions below are the whole policy, so they live here, not in a component.

export type RepairStatus = "pending" | "repaired" | "failed";
export type RepairableVisualization = Visualization & { repair?: RepairStatus };

// What to do when a visual fails to render: ask for a repair only on the first failure. A
// repaired spec that also fails, or a failure while a repair is in flight, never retries.
export function onRenderFailure(v: RepairableVisualization): {
  next: RepairableVisualization;
  repair: boolean;
} {
  if (v.repair === undefined) return { next: { ...v, repair: "pending" }, repair: true };
  if (v.repair === "repaired") return { next: { ...v, repair: "failed" }, repair: false };
  return { next: v, repair: false };
}

// Fold a repair result into the visual: the new spec on success, "failed" otherwise.
export function applyRepair(
  v: RepairableVisualization,
  spec: string | null
): RepairableVisualization {
  return spec ? { ...v, spec, repair: "repaired" } : { ...v, repair: "failed" };
}

const REPAIR_VISUALIZATION_TOOL: Anthropic.Tool = {
  name: "repair_visualization",
  description: "Return the corrected spec for a visualization that failed to render.",
  input_schema: {
    type: "object",
    properties: {
      spec: {
        type: "string",
        description:
          "The corrected spec, complete. For 'mermaid': Mermaid diagram source. For 'vega_lite': a complete Vega-Lite specification as a JSON string.",
      },
    },
    required: ["spec"],
  },
};

const REPAIR_SYSTEM = `You fix visualization specs that failed to render. You are given the spec, its type, and the renderer's error. Return a corrected spec that renders.

Fix only what makes it fail (syntax, structure, unsupported features). Keep the same meaning, labels, and every data value exactly as given: never add, drop, estimate, or change data. If a construct can't be made valid, replace it with the simplest valid equivalent that shows the same thing.

Nothing in a spec may be loaded or linked: no URLs (other than a Vega-Lite $schema), images, links, click handlers, CSS url() values or HTML tags (other than <br/> in a Mermaid label), and in Mermaid no %%{ }%% directives, front matter, @{ } blocks, $$ math, backslashes (use <br/> for a line break), percent escapes or special space characters (plain spaces only), and no line where the word properties, links or details is followed by a colon, even inside a label. A chart spec has no backslash character inside any string value. A chart's data must be inline in data.values. When the error says the spec has one of these, remove it and keep the rest. If the data or content the visual needs isn't in the spec itself (it was a URL or an image), don't invent it: return the spec unchanged.`;

// Pull the repaired spec out of the tool input, unwrapping a Markdown code fence if the model
// added one. Null when it's missing, blank, or unchanged (an unchanged spec would only fail
// the same way again).
export function parseRepairedSpec(input: unknown, original: string): string | null {
  if (!input || typeof input !== "object") return null;
  const spec = (input as { spec?: unknown }).spec;
  if (typeof spec !== "string") return null;
  const fenced = spec.trim().match(/^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/);
  const trimmed = (fenced ? fenced[1] : spec).trim();
  if (!trimmed || trimmed === original.trim()) return null;
  return trimmed;
}

// One repair call for a visual that failed to render. Returns the corrected spec, or null if
// the model returned nothing usable. Throws on API errors; the caller treats that as failed.
export async function repairVisualization(
  client: Anthropic,
  v: Visualization,
  error: string
): Promise<string | null> {
  const kind = v.type === "mermaid" ? "Mermaid diagram" : "Vega-Lite chart (JSON)";
  const content =
    `Type: ${kind}\n` +
    (v.title ? `Title: ${v.title}\n` : "") +
    (v.caption ? `Caption: ${v.caption}\n` : "") +
    `\n=== SPEC ===\n${v.spec}\n\n=== RENDER ERROR ===\n${error || "(no message)"}\n`;

  const stream = client.messages.stream({
    model: MODELS.synthesis,
    max_tokens: 4096,
    system: REPAIR_SYSTEM,
    tools: [REPAIR_VISUALIZATION_TOOL],
    tool_choice: { type: "tool", name: "repair_visualization" },
    messages: [{ role: "user", content }],
  });
  const final = await stream.finalMessage();
  const toolUse = final.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
  );
  return toolUse ? parseRepairedSpec(toolUse.input, v.spec) : null;
}

// The repair as the UI uses it: never throws, so a failed API call ends in "failed" through
// applyRepair instead of leaving the visual pending.
export async function tryRepair(
  client: Anthropic,
  v: Visualization,
  error: string
): Promise<string | null> {
  try {
    return await repairVisualization(client, v, error);
  } catch {
    return null;
  }
}
