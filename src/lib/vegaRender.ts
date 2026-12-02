import type { EmbedOptions, Result } from "vega-embed";
import { blockedResourceError, chartEmbedOptions, prepareChartSpec } from "../engine/renderGuard";
import { svgExternalRef } from "./svgGuard";

// The one way a model-written chart spec is rendered, on screen and for export: nothing the
// spec names is loaded, and none of its bindings reach the page (see renderGuard.ts). A spec
// that asks for anything external fails here instead of drawing an empty chart, so the
// caller's repair can rewrite it with inline data. Only the first render is reported: a load
// asked for later (on hover, say) is still refused by the loader, silently.
// Browser-only; vega-embed is lazy-imported.
export async function renderChart(
  el: HTMLElement,
  spec: string,
  renderer: "svg" | "canvas"
): Promise<Result> {
  const parsed = prepareChartSpec(spec);
  const embed = (await import("vega-embed")).default;
  const { options, blocked } = chartEmbedOptions(renderer);
  const result = await embed(el, parsed, options as unknown as EmbedOptions);
  const fail = (error: Error): never => {
    result.finalize();
    throw error;
  };
  if (blocked.length > 0) fail(blockedResourceError(blocked));
  // A canvas has no markup to carry a reference; the SVG renderer writes fill, stroke and the
  // like as attributes, which the loader never sees.
  const outside =
    renderer === "svg" ? svgExternalRef(el.innerHTML, location.href.split("#")[0]) : null;
  if (outside) {
    fail(
      new Error(
        `The rendered chart contains ${outside}. Charts can't load anything: use plain color ` +
          "values and inline data only."
      )
    );
  }
  return result;
}
