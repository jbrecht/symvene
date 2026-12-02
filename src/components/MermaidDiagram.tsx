import { useEffect, useId, useRef, useState } from "react";
import { mermaidConfig, mermaidSpecProblem } from "../engine/renderGuard";
import { svgDataUri, svgExternalRef, svgViewBoxSize } from "../lib/svgGuard";

// Renders a Mermaid diagram. mermaid is lazy-imported so its weight only loads when a debate
// actually produces a diagram. A bad spec degrades to an inline error, never a thrown render;
// `onError` reports the renderer's message so the caller can try a repair.
//
// The spec is model-written, and Mermaid builds the diagram in the live page, so nothing in it
// may load a URL. Before render: a spec with syntax that can name one is refused, config that
// sets CSS or HTML labels is locked, and label HTML loses every attribute that loads. Anything
// those miss is requested during render, and only the Content-Security-Policy stops it. After
// render: an SVG that points outside itself is refused, and the diagram is shown as an <img>,
// where the browser loads no external resource and runs no script.
let initialized = false;

interface Rendered {
  src: string;
  size: { width: number; height: number } | null;
}

export function MermaidDiagram({
  spec,
  title,
  caption,
  onError,
}: {
  spec: string;
  title?: string;
  caption?: string;
  onError?: (message: string) => void;
}) {
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState(false);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });
  const rawId = useId();
  const id = `mermaid-${rawId.replace(/[^a-zA-Z0-9-]/g, "")}`; // mermaid needs a valid DOM id

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const problem = mermaidSpecProblem(spec);
        if (problem) throw new Error(problem);
        const mermaid = (await import("mermaid")).default;
        if (!initialized) {
          mermaid.initialize(mermaidConfig() as unknown as Parameters<typeof mermaid.initialize>[0]);
          initialized = true;
        }
        const { svg } = await mermaid.render(id, spec);
        const outside = svgExternalRef(svg);
        if (outside) {
          throw new Error(
            `The rendered diagram contains ${outside}. Diagrams can't load anything: use ` +
              "plain nodes, edges and labels only, with no URLs, images, links or styles."
          );
        }
        const src = svgDataUri(svg); // here, not while rendering: it can throw
        if (!cancelled) {
          setRendered({ src, size: svgViewBoxSize(svg) });
          setError(false);
        }
      } catch (err) {
        if (!cancelled) {
          setRendered(null);
          setError(true);
          onErrorRef.current?.(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [spec, id]);

  if (error) {
    return <p className="text-xs text-amber-400">Couldn't render this diagram.</p>;
  }
  if (!rendered) {
    return <p className="text-xs text-neutral-600">Rendering…</p>;
  }
  // The caption says what the diagram shows; the title is already the heading above it.
  const description = caption || title;
  return (
    <div className="overflow-x-auto">
      <img
        src={rendered.src}
        alt={description ? `Diagram: ${description}` : "Diagram"}
        width={rendered.size?.width}
        height={rendered.size?.height}
        className="mx-auto h-auto max-w-full"
        onError={() => {
          // Mermaid's markup wasn't well-formed XML, which an SVG shown as an image must be.
          setRendered(null);
          setError(true);
          onErrorRef.current?.("The rendered diagram isn't valid SVG. Simplify the labels.");
        }}
      />
    </div>
  );
}
