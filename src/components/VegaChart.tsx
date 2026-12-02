import { useEffect, useRef, useState } from "react";
import { renderChart } from "../lib/vegaRender";

// Renders a Vega-Lite chart from a JSON spec string, through `renderChart` (which lazy-imports
// vega-embed and loads nothing the spec names). Parse or embed failures, and a spec that asks
// for an external resource, degrade to an inline error; `onError` reports the message so the caller can
// try a repair.
export function VegaChart({
  spec,
  onError,
}: {
  spec: string;
  onError?: (message: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  useEffect(() => {
    let cancelled = false;
    let result: { finalize: () => void } | null = null;
    (async () => {
      try {
        if (!ref.current) return;
        const rendered = await renderChart(ref.current, spec, "svg");
        if (cancelled) {
          rendered.finalize();
          return;
        }
        result = rendered;
        setError(false);
      } catch (err) {
        if (!cancelled) {
          setError(true);
          onErrorRef.current?.(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
      result?.finalize();
    };
  }, [spec]);

  if (error) {
    return <p className="text-xs text-amber-400">Couldn't render this chart.</p>;
  }
  return <div ref={ref} className="overflow-x-auto" />;
}
