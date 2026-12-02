import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plainTooltipHtml, stripChartBindings } from "../engine/renderGuard";
import { renderChart } from "./vegaRender";

// vega-embed and the SVG walk need a DOM, so both are faked: these pin what renderChart hands
// them and what it does with the outcome.
type Options = {
  actions: boolean;
  renderer: string;
  loader: { load: (uri: string) => Promise<never> };
  patch: unknown;
  tooltip: { formatTooltip: unknown };
};
const { embed, finalize, svgExternalRef } = vi.hoisted(() => {
  const finalize = vi.fn();
  return {
    finalize,
    embed: vi.fn(async (el: unknown, spec: unknown, options: Options) => {
      void el;
      void spec;
      void options;
      return { finalize, view: {} };
    }),
    svgExternalRef: vi.fn((svg: string, pageUrl?: string): string | null => {
      void svg;
      void pageUrl;
      return null;
    }),
  };
});
vi.mock("vega-embed", () => ({ default: embed }));
vi.mock("./svgGuard", () => ({ svgExternalRef }));

const el = { innerHTML: "<svg/>" } as HTMLElement;
const inline = '{"data":{"values":[{"a":1}]},"mark":"bar","usermeta":{"embedOptions":{"actions":true}}}';

beforeEach(() => {
  embed.mockClear();
  finalize.mockClear();
  svgExternalRef.mockClear();
  vi.stubGlobal("location", { href: "http://localhost:5173/app?x=1#section" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderChart", () => {
  it("embeds the prepared spec with the guard's options", async () => {
    const result = await renderChart(el, inline, "canvas");
    expect(result.finalize).toBe(finalize);
    expect(embed).toHaveBeenCalledTimes(1);
    const [target, spec, options] = embed.mock.calls[0];
    expect(target).toBe(el);
    expect(spec).toEqual({ data: { values: [{ a: 1 }] }, mark: "bar" });
    expect(options.actions).toBe(false);
    expect(options.renderer).toBe("canvas");
    expect("load" in options.loader).toBe(true);
    expect(options.patch).toBe(stripChartBindings);
    expect(options.tooltip.formatTooltip).toBe(plainTooltipHtml);
    expect(finalize).not.toHaveBeenCalled();
  });

  it("fails, and finalizes the view, when the spec asked the loader for anything", async () => {
    embed.mockImplementationOnce(async (_el, _spec, options) => {
      await options.loader.load("https://example.invalid/data.json").catch(() => {});
      return { finalize, view: {} };
    });
    await expect(renderChart(el, inline, "canvas")).rejects.toThrow(/data\.values/);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it("refuses a string spec or a CSS url() before vega-embed sees it", async () => {
    await expect(renderChart(el, '"https://example.invalid/spec.json"', "canvas")).rejects.toThrow();
    await expect(
      renderChart(el, '{"mark":{"type":"bar","fill":"url(//example.invalid/f.svg#p)"}}', "canvas")
    ).rejects.toThrow(/plain color values/);
    expect(embed).not.toHaveBeenCalled();
  });

  it("checks the rendered SVG against the page's URL without its hash", async () => {
    await renderChart(el, inline, "svg");
    expect(svgExternalRef).toHaveBeenCalledTimes(1);
    expect(svgExternalRef).toHaveBeenCalledWith("<svg/>", "http://localhost:5173/app?x=1");
    expect(finalize).not.toHaveBeenCalled();
  });

  it("fails, and finalizes the view, when the rendered SVG points outside itself", async () => {
    svgExternalRef.mockReturnValueOnce("a fill attribute that loads a URL");
    await expect(renderChart(el, inline, "svg")).rejects.toThrow(
      /rendered chart contains a fill attribute/
    );
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it("has no markup to check on a canvas", async () => {
    await renderChart(el, inline, "canvas");
    expect(svgExternalRef).not.toHaveBeenCalled();
  });
});
