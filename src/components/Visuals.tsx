import { MermaidDiagram } from "./MermaidDiagram";
import { VegaChart } from "./VegaChart";
import type { RepairableVisualization } from "../engine/visualize";

// Renders a list of model-proposed visualizations, dispatching each to the right renderer.
// A render failure goes to `onRenderError`; while that visual's repair is in flight it shows
// a placeholder, then the renderer remounts with the repaired spec, or, if the repair failed,
// the inline error shows without rendering the known-bad spec again.
export function Visuals({
  items,
  onRenderError,
}: {
  items: RepairableVisualization[];
  onRenderError?: (index: number, message: string) => void;
}) {
  return (
    <div className="space-y-4">
      {items.map((v, i) => {
        const noun = v.type === "mermaid" ? "diagram" : "chart";
        const status =
          v.repair === "pending"
            ? `Fixing this ${noun}…`
            : v.repair === "failed"
              ? `Couldn't render this ${noun}.`
              : "";
        return (
          <figure
            key={i}
            className="rounded-xl border border-neutral-800 bg-neutral-900/50 p-4"
          >
            {v.title && (
              <figcaption className="text-sm font-semibold text-white">{v.title}</figcaption>
            )}
            <div className="mt-3">
              {/* Stays mounted for the whole repair, so screen readers hear it start and fail. */}
              <span role="status" className="sr-only">
                {status}
              </span>
              {v.repair === "pending" ? (
                <p aria-hidden="true" className="text-xs text-violet-400">
                  {status}
                </p>
              ) : v.repair === "failed" ? (
                <p aria-hidden="true" className="text-xs text-amber-400">
                  {status}
                </p>
              ) : v.type === "mermaid" ? (
                <MermaidDiagram
                  spec={v.spec}
                  title={v.title}
                  caption={v.caption}
                  onError={(m) => onRenderError?.(i, m)}
                />
              ) : (
                <VegaChart spec={v.spec} onError={(m) => onRenderError?.(i, m)} />
              )}
            </div>
            {v.caption && (
              <figcaption className="mt-2 text-xs text-neutral-500">{v.caption}</figcaption>
            )}
          </figure>
        );
      })}
    </div>
  );
}
