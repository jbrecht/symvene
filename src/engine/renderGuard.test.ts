import { describe, expect, it } from "vitest";
import { compile } from "vega-lite";
import { parse, View } from "vega";
import {
  blockedResourceError,
  chartEmbedOptions,
  cssLoadsExternal,
  isInternalRef,
  mermaidConfig,
  mermaidSpecProblem,
  offlineLoader,
  plainTooltipHtml,
  prepareChartSpec,
  stripChartBindings,
  svgElementProblem,
} from "./renderGuard";

describe("prepareChartSpec", () => {
  it("returns an object spec", () => {
    expect(prepareChartSpec('{"mark":"bar"}')).toEqual({ mark: "bar" });
  });

  it("refuses a string spec, which vega-embed would load as a URL", () => {
    expect(() => prepareChartSpec('"https://example.invalid/spec.json"')).toThrow();
  });

  it("refuses arrays, null and numbers", () => {
    for (const text of ["[]", "null", "3"]) {
      expect(() => prepareChartSpec(text)).toThrow();
    }
  });

  it("drops usermeta, so the spec can't override the embed options", () => {
    const spec = prepareChartSpec(
      '{"mark":"bar","usermeta":{"embedOptions":{"actions":true,"tooltip":true}}}'
    );
    expect(spec.usermeta).toBeUndefined();
    expect("usermeta" in spec).toBe(false);
  });

  it("doesn't let a __proto__ key bring usermeta back in a copy of the spec", () => {
    const spec = prepareChartSpec(
      '{"mark":"bar","__proto__":{"usermeta":{"embedOptions":{"actions":true}}}}'
    );
    expect(Object.assign({}, spec).usermeta).toBeUndefined();
  });

  it.each([
    ["a fill", '{"mark":{"type":"bar","fill":"url(https://example.invalid/f.svg#p)"}}'],
    ["a cursor", '{"mark":{"type":"bar","cursor":"url(//example.invalid/c.cur), auto"}}'],
    ["a data value", '{"data":{"values":[{"c":"image-set(\\"//example.invalid/p.png\\" 1x)"}]},"mark":"bar"}'],
    ["a JSON-escaped url(", '{"mark":{"type":"bar","stroke":"\\u0075rl(//example.invalid/s.svg#p)"}}'],
    ["an upper-case URL(", '{"mark":{"type":"bar","fill":"URL(//example.invalid/f.svg#p)"}}'],
    ["an image()", '{"mark":{"type":"bar","fill":"image(\\"p.png\\")"}}'],
    ["a src()", '{"mark":{"type":"bar","fill":"src(\\"p.png\\")"}}'],
    ["an element()", '{"mark":{"type":"bar","fill":"element(#x)"}}'],
    ["a hex-escaped url(", '{"mark":{"type":"bar","fill":"\\\\75rl(//example.invalid/f.svg#p)"}}'],
    ["a letter-escaped url(", '{"mark":{"type":"bar","fill":"u\\\\rl(//example.invalid/f.svg#p)"}}'],
    ["another letter-escaped url(", '{"mark":{"type":"bar","fill":"ur\\\\l(//example.invalid/f.svg#p)"}}'],
  ])("refuses a CSS url() in %s, which Vega would write into the page unasked", (_name, text) => {
    expect(() => prepareChartSpec(text)).toThrow(/plain color values/);
  });

  it("refuses a backslash in an expression too, such as a labelExpr split on a line break", () => {
    const text = JSON.stringify({ mark: "bar", encoding: { x: { axis: { labelExpr: "split(datum.label, '\\n')" } } } });
    expect(() => prepareChartSpec(text)).toThrow(/no backslashes/);
  });

  it("allows a $schema URL, a line break, a quote and ordinary text in parentheses", () => {
    const text =
      '{"$schema":"https://vega.github.io/schema/vega-lite/v6.json","title":"Brand image (2022)\\nby \\"year\\"","mark":"bar"}';
    expect(prepareChartSpec(text)).toMatchObject({ mark: "bar" });
  });
});

describe("stripChartBindings", () => {
  const boundSpec = {
    data: { values: [{ a: 1 }] },
    mark: "point",
    encoding: { x: { field: "a", type: "quantitative" } },
    params: [{ name: "p", value: 1, bind: { input: "range", min: 0, max: 2 } }],
    config: { events: { bind: "any", globalCursor: true } },
  } as const;

  it("is run against a spec whose bindings do reach the Vega runtime", () => {
    const vg = compile(boundSpec as never).spec;
    expect(parse(vg).bindings).toHaveLength(1);
  });

  it("leaves the compiled spec with no bindings in the runtime", () => {
    const vg = stripChartBindings(compile(boundSpec as never).spec);
    expect(parse(vg).bindings).toEqual([]);
    expect(JSON.stringify(vg)).not.toContain('"bind":{');
  });

  it("forces bindings and the global cursor off over the spec's own config", () => {
    const vg = stripChartBindings(compile(boundSpec as never).spec) as {
      config: { events: Record<string, unknown> };
    };
    expect(vg.config.events).toMatchObject({ bind: "none", globalCursor: false });
  });

  it("strips bindings from signals nested in group marks of a raw Vega spec", () => {
    const vg = stripChartBindings({
      signals: [{ name: "a", value: 1, bind: { element: "#root" } }],
      marks: [
        {
          type: "group",
          signals: [{ name: "b", value: 1, bind: { input: "text" } }],
          marks: [{ type: "group", signals: [{ name: "c", bind: { input: "text" } }] }],
        },
      ],
    });
    expect(JSON.stringify(vg)).not.toContain('"bind":{');
    expect(vg.signals[0]).toEqual({ name: "a", value: 1 });
  });

  it("keeps the rest of the spec", () => {
    const vg = stripChartBindings({ signals: [{ name: "a", value: 2 }], width: 10 });
    expect(vg).toMatchObject({ signals: [{ name: "a", value: 2 }], width: 10 });
  });
});

describe("offlineLoader", () => {
  it("rejects every way to load, and records what was asked for", async () => {
    const { loader, blocked } = offlineLoader();
    await expect(loader.load("https://example.invalid/data.csv")).rejects.toThrow();
    await expect(loader.sanitize("https://example.invalid/pixel.png")).rejects.toThrow();
    await expect(loader.http("https://example.invalid/a")).rejects.toThrow();
    await expect(loader.file("/etc/hosts")).rejects.toThrow();
    await expect(loader.sanitize("data.csv")).rejects.toThrow();
    expect(blocked).toEqual([
      "https://example.invalid/data.csv",
      "https://example.invalid/pixel.png",
      "https://example.invalid/a",
      "/etc/hosts",
      "data.csv",
    ]);
  });

  it("rejects with an error that carries no url, which vega would emit as an image href", async () => {
    const { loader } = offlineLoader();
    const error = await loader.sanitize("https://example.invalid/pixel.png").catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { url?: unknown }).url).toBeUndefined();
    expect(String(error.message)).not.toContain("example.invalid");
  });

  it("starts with nothing blocked", () => {
    expect(offlineLoader().blocked).toEqual([]);
  });
});

describe("chartEmbedOptions", () => {
  it("embeds with the offline loader, the binding strip and the image-free tooltip", () => {
    const { options, blocked } = chartEmbedOptions("svg");
    expect(options.actions).toBe(false);
    expect(options.renderer).toBe("svg");
    expect("load" in options.loader).toBe(true); // how vega-embed tells a loader from loader options
    expect(options.patch).toBe(stripChartBindings);
    expect(options.tooltip.formatTooltip).toBe(plainTooltipHtml);
    expect(blocked).toEqual([]);
  });

  it("gives each render its own blocked list, filled by its own loader", async () => {
    const first = chartEmbedOptions("svg");
    const second = chartEmbedOptions("canvas");
    await first.options.loader.load("https://example.invalid/a").catch(() => {});
    expect(first.blocked).toEqual(["https://example.invalid/a"]);
    expect(second.blocked).toEqual([]);
  });
});

// Real Vega, headless, with the loader the app embeds with: what the spec asks for is refused
// and recorded, nothing is fetched, and the markup doesn't carry the URL.
describe("Vega with the offline loader", () => {
  const values = [{ a: "Reading", b: 505 }, { a: "Math", b: 465 }];
  const bar = {
    mark: "bar",
    encoding: { x: { field: "a", type: "nominal" }, y: { field: "b", type: "quantitative" } },
  };
  const render = async (spec: object) => {
    const { options, blocked } = chartEmbedOptions("svg");
    const vg = stripChartBindings(compile(spec as never).spec);
    const view = new View(parse(vg), { loader: options.loader as never, renderer: "none" });
    await view.runAsync();
    const svg = await view.toSVG();
    view.finalize();
    return { blocked, svg };
  };

  it.each([
    ["data.url", { data: { url: "https://example.invalid/data.json" }, ...bar }, "https://example.invalid/data.json"],
    [
      "a lookup's data.url",
      {
        data: { values },
        transform: [{ lookup: "a", from: { data: { url: "https://example.invalid/lookup.csv" }, key: "a", fields: ["c"] } }],
        ...bar,
      },
      "https://example.invalid/lookup.csv",
    ],
    [
      "an image mark",
      {
        data: { values: [{ u: "https://example.invalid/pixel.png" }] },
        mark: { type: "image", width: 20, height: 20 },
        encoding: { url: { field: "u" } },
      },
      "https://example.invalid/pixel.png",
    ],
  ])("refuses and records %s, fetching nothing", async (_name, spec, uri) => {
    const { blocked, svg } = await render(spec);
    expect(blocked).toContain(uri);
    // An aria-label may quote the datum; no attribute that loads may carry the URL.
    expect(svg).not.toMatch(/(?:href|src)="[^"]*example\.invalid/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks the loader for nothing when the data is inline, $schema or not", async () => {
    const { blocked, svg } = await render({
      $schema: "https://vega.github.io/schema/vega-lite/v6.json",
      data: { values },
      ...bar,
    });
    expect(blocked).toEqual([]);
    expect(svg).toContain("<svg");
    expect(fetch).not.toHaveBeenCalled();
  });

  // The spec check can't see a fill an expression builds; the check on the rendered markup is
  // the layer that refuses it. Vega never asks the loader about a fill.
  it("writes an expression-built url() fill into the markup, where the SVG check flags it", async () => {
    const spec = {
      data: { values },
      transform: [{ calculate: "'ur' + 'l(https://example.invalid/f.svg#p)'", as: "c" }],
      mark: "bar",
      encoding: { ...bar.encoding, fill: { field: "c", type: "nominal", scale: null } },
    };
    expect(() => prepareChartSpec(JSON.stringify(spec))).not.toThrow();
    const { blocked, svg } = await render(spec);
    expect(blocked).toEqual([]);
    const fill = svg.match(/fill="(url\([^"]*)"/)?.[1];
    expect(fill).toBe("url(https://example.invalid/f.svg#p)");
    expect(svgElementProblem("path", [["fill", fill!]], "")).toContain("fill");
  });

  it("gives a quantitative colour scale a gradient legend that the SVG check accepts", async () => {
    const { blocked, svg } = await render({
      data: { values },
      mark: "rect",
      encoding: { x: { field: "a", type: "nominal" }, color: { field: "b", type: "quantitative" } },
    });
    expect(blocked).toEqual([]);
    const fill = svg.match(/fill="(url\([^"]*gradient[^"]*)"/)?.[1];
    expect(fill).toBeDefined();
    // The DOM renderer puts the page's own URL in front of the fragment.
    const page = "http://localhost:5173/";
    expect(svgElementProblem("rect", [["fill", fill!.replace("url(", `url(${page}`)]], "", page)).toBeNull();
  });
});

describe("blockedResourceError", () => {
  it("names the resource and tells the repair what to change", () => {
    const { message } = blockedResourceError(["https://example.invalid/data.csv"]);
    expect(message).toContain("https://example.invalid/data.csv");
    expect(message).toContain("data.values");
  });

  it("copes with an empty list", () => {
    expect(blockedResourceError([]).message).toContain("data.values");
  });

  it("shortens a long URL", () => {
    const { message } = blockedResourceError([`https://example.invalid/${"x".repeat(500)}`]);
    expect(message.length).toBeLessThan(400);
  });
});

describe("plainTooltipHtml", () => {
  it("renders the title and the fields, and never the image", () => {
    const html = plainTooltipHtml({
      title: "Reading",
      image: "https://example.invalid/pixel.png",
      score: 505,
    });
    expect(html).toBe(
      '<h2>Reading</h2><table><tr><td class="key">score</td><td class="value">505</td></tr></table>'
    );
    expect(html).not.toContain("img");
    expect(html).not.toContain("example.invalid");
  });

  it("escapes HTML in keys and values", () => {
    const html = plainTooltipHtml({ "<b>": '<img src="x" onerror="y">' });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;img");
  });

  it("escapes a scalar and array values, and shows nested objects as JSON", () => {
    expect(plainTooltipHtml("<i>")).toBe("&lt;i&gt;");
    expect(plainTooltipHtml(["<i>", 2])).toBe("[&lt;i&gt;, 2]");
    expect(plainTooltipHtml({ a: { b: 1 } })).toContain("{&quot;b&quot;:1}");
    expect(plainTooltipHtml({})).toBe("{}");
  });

  it("doesn't throw on a circular value", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(plainTooltipHtml({ item: loop })).toContain("[Object]");
  });
});

describe("mermaidSpecProblem", () => {
  it.each([
    ["a flowchart", "graph TD\n  A[Start] --> B{Choice}\n  B -->|yes| C[Done]\n  A --- C\n  C <--> A"],
    ["a quadrant chart", "quadrantChart\n  title Options\n  x-axis Low --> High\n  y-axis Low --> High\n  Tutoring: [0.8, 0.7]"],
    ["a sequence diagram with <br/>", "sequenceDiagram\n  Alice->>Bob: Hello<br/>there<br>again\n  Bob-->>Alice: Hi"],
    ["a label starting with a statement word", "flowchart LR\n  A[Linked ideas: cost / benefit] --> B[Details matter]"],
    ["a quadrant point named like a link statement", "quadrantChart\n  Link funding to results: [0.8, 0.7]"],
    ["node ids named like statements", "graph TD\n  Details[More detail] --> B\n  Link --> B\n  Click --> Done"],
    ["mindmap nodes named like statements", "mindmap\n  root((Scores))\n    Details\n    Links between funding and outcomes"],
    ["a less-than sign in a label", "graph TD\n  A --> B{cost < a threshold?}"],
    ["a trapezoid", "graph TD\n  A[/Inputs\\] --> B"],
    ["percentages and comments", "graph TD\n  A[50% of schools] --> B[up 3%]\n  %% a comment\n  %%Data flow\n  %%Edges"],
    ["a non-breaking space in a label", "graph TD\n  A[Cost\u00a0per\u00a0pupil] --> B"],
    ["a narrow no-break space, as French typography uses", "graph TD\n  A[Coût\u202f: 5\u202f%] --> B"],
    ["plain colours in classDef, style and linkStyle", "graph TD\n  A:::agree --> B\n  classDef agree fill:#064,color:#fff\n  style B fill:#600,stroke:#f66\n  linkStyle 0 stroke:#f66"],
    ["a subgraph", "graph TD\n  subgraph Costs\n    A --> B\n  end\n  B --> C"],
    ["a label with a colon and no statement word", "graph TD\n  A[Cost: high] --> B[Outcome: better]"],
    ["a statement word directly before a colon", "graph TD\n  A[More details: cost] --> B"],
    ["a comment between ordinary lines", "graph TD\n  A[Details] --> B\n  %% note\n  B --> C"],
  ])("allows %s", (_name, spec) => {
    expect(mermaidSpecProblem(spec)).toBeNull();
  });

  // Each case trips one rule only, so deleting that rule turns its case red.
  it.each([
    ["an image shape", 'flowchart TD\n  A@{ img: "p.png" }', "@{ }"],
    ["an init directive", "%%{init: {'theme': 'forest'}}%%\ngraph TD\n  A-->B", "a %%{ }%% directive"],
    ["front matter", "---\ntitle: X\n---\ngraph TD\n  A-->B", "YAML front matter"],
    ["a CSS escape", "graph TD\n  A-->B\n  style A fill:\\75rl(x)", "backslash"],
    ["a JSON escape", 'graph TD\n  A["a\\u003cb"]-->B', "backslash"],
    ["$$ math, which renders as HTML", "sequenceDiagram\n  Alice->>Bob: $$x$$ and more", "math"],
    ["a sequence actor's properties", 'sequenceDiagram\n  participant A\n  properties A: {"icon":"p.png"}', "properties"],
    ["properties after a semicolon", 'sequenceDiagram\n  participant A; properties A: {"icon":"p.png"}', "properties"],
    ["a links statement", 'sequenceDiagram\n  participant A\n  LINKS A: {"Docs":"docs"}', "properties"],
    ["properties behind a wrap: prefix", 'sequenceDiagram\n  participant A\n  properties A: wrap: {"icon":"p.png"}', "properties"],
    ["properties behind nowrap:", 'sequenceDiagram\n  participant A\n  properties A:nowrap: {"icon":"p.png"}', "properties"],
    ["properties after a closing brace", 'sequenceDiagram\n  accDescr { x } properties A: {"icon":"p.png"}', "properties"],
    ["details behind a wrap: prefix", "sequenceDiagram\n  participant A\n  details A: wrap: root", "details"],
    ["details with a trailing comment", "sequenceDiagram\n  participant A\n  details A: root #x", "details"],
    ["a line break written as \\n, which Mermaid's URL cleaner drops", "graph TD\n  A[First line\\nsecond line] --> B", "backslash"],
    ["a zero-width space", "graph TD\n  A[x\u200by] --> B", "zero-width"],
    ["a control character", "graph TD\n  A[x\u0001y] --> B", "zero-width"],
    ["a C1 control character", "graph TD\n  A[x\u009fy] --> B", "zero-width"],
    ["a byte-order mark", "graph TD\n  A[x\ufeffy] --> B", "zero-width"],
    ["a thin space, which Mermaid's URL cleaner drops", "graph TD\n  A[5\u2009000] --> B", "zero-width"],
    ["a keyword followed by punctuation instead of a space", 'sequenceDiagram\n  properties.A: {"icon":"p.png"}', '"properties"'],
    ["details followed by punctuation", "sequenceDiagram\n  details.A: root", '"properties"'],
    ["properties split from its actor by a comment line", 'sequenceDiagram\nparticipant A\nproperties \n%% c\nA: {"icon":"p.png"}', '"properties"'],
    ["details split from its actor by a comment line", "sequenceDiagram\nparticipant A\ndetails\t\n%% c\nA: root", '"properties"'],
    ["properties split by a line separator and a comment", 'sequenceDiagram\nparticipant A\nproperties\u2028%% c\nA: {"icon":"p.png"}', '"properties"'],
    ["a percent escape hidden behind a mid-line %%", "sequenceDiagram\n  A->>A: see /%%5Cn5Cn/host", "percent escape"],
    ["a lean-left shape, whose backslash isn't before a bracket", "graph TD\n  A[\\Inputs\\] --> B", "backslash"],
    ["a label where the word is followed by a colon later on the line", "graph TD\n  A[More details here] --> B[Cost: high]", '"properties"'],
    ["a details statement, which reads an element by id", "sequenceDiagram\n  participant A\n  details A: root", "details"],
    ["a details statement on the header line", "sequenceDiagram details A: root", "details"],
    ["a label that reads like a details statement", "quadrantChart\n  Details matter: [0.3, 0.6]", "details"],
    ["properties on the header line", 'sequenceDiagram properties A: {"icon":"p.png"}', "properties"],
    ["properties after end", 'sequenceDiagram\n  loop x\n  A->>A: hi\n  end properties A: {"icon":"p.png"}', "properties"],
    ["a link statement after a lone carriage return, which Mermaid reads as a newline", "sequenceDiagram\r  participant A\r  link A: Docs @ docs", "link statement"],
    ["a percent-encoded URL", "sequenceDiagram\n  participant A\n  A->>A: see host%2Fx.png", "percent escape"],
    ["a scheme without slashes", "graph TD\n  A[ftp:example.invalid]-->B", "a URL"],
    ["a websocket URL", "graph TD\n  A[ws:example.invalid]-->B", "a URL"],
    ["a file URL", "graph TD\n  A[see file:x]-->B", "a URL"],
    ["an image() in a style", 'graph TD\n  A-->B\n  style A fill:image("p.png")', "CSS url()"],
    ["a src() in a style", 'graph TD\n  A-->B\n  style A fill:src("p.png")', "CSS url()"],
    ["a sequence link", "sequenceDiagram\n  participant A\n  link A: Docs @ docs", "link statement"],
    ["a click with a quoted target", 'graph TD\n  A-->B\n  click A "docs"', "click"],
    ["a click with href", "graph TD\n  A-->B\n  click A href docs", "click"],
    ["a click with a callback", "graph TD\n  A-->B\n  CLICK A call cb()", "click"],
    ["an HTML image label", 'graph TD\n  A["<img src=x>"]-->B', "contains an HTML tag"],
    ["a video tag", "sequenceDiagram\n  A->>B: <video poster='p.png'></video>", "contains an HTML tag"],
    ["an audio tag", "graph TD\n  A[<audio src=x>]-->B", "contains an HTML tag"],
    ["an input tag", "graph TD\n  A[<input type=image src=x>]-->B", "contains an HTML tag"],
    ["a table tag", "graph TD\n  A[<table background=x>]-->B", "contains an HTML tag"],
    ["a style tag", "graph TD\n  A[<style>]-->B", "contains an HTML tag"],
    ["a class annotation", "classDiagram\n  class Shape\n  <<interface>> Shape", "contains an HTML tag"],
    ["a URL in a label", "graph TD\n  A[see https:example.invalid]-->B", "a URL"],
    ["a protocol-relative URL", "graph TD\n  A-->B\n  style A fill:red,//example.invalid", "a URL"],
    ["a url() in a style", "graph TD\n  A-->B\n  style A fill:url(a.svg#g)", "CSS url()"],
    ["an image-set() in a classDef", 'graph TD\n  A-->B\n  classDef x background-image:image-set("p.png" 1x)', "CSS url()"],
    ["an @import", "graph TD\n  A-->B\n  classDef x @import y", "CSS url()"],
  ])("refuses %s", (_name, spec, what) => {
    const problem = mermaidSpecProblem(spec);
    expect(problem).toMatch(/can't load anything/);
    expect(problem).toContain(what);
  });
});

describe("mermaidConfig", () => {
  it("locks the settings a spec could use to load or inject", () => {
    const config = mermaidConfig();
    expect(config.securityLevel).toBe("strict");
    expect(config.htmlLabels).toBe(false);
    expect(config.startOnLoad).toBe(false);
    expect(config.suppressErrorRendering).toBe(true);
    expect(config.dompurifyConfig.FORBID_TAGS).toEqual(["style"]);
    expect([...config.dompurifyConfig.FORBID_ATTR].sort()).toEqual([
      "action",
      "background",
      "formaction",
      "href",
      "poster",
      "src",
      "srcset",
      "style",
      "xlink:href",
    ]);
    expect([...config.secure].sort()).toEqual([
      "altFontFamily",
      "dompurifyConfig",
      "fontFamily",
      "htmlLabels",
      "maxEdges",
      "maxTextSize",
      "secure",
      "securityLevel",
      "startOnLoad",
      "suppressErrorRendering",
      "themeCSS",
    ]);
  });
});

describe("isInternalRef", () => {
  it("accepts fragments, data: URIs and empty values", () => {
    for (const ref of ["#arrow", " '#arrow' ", "data:image/png;base64,AAAA", ""]) {
      expect(isInternalRef(ref)).toBe(true);
    }
  });

  it("rejects anything that names another document", () => {
    for (const ref of [
      "https://example.invalid/a.svg#g",
      "//example.invalid/a",
      "a.svg#g",
      "/a.png",
      "javascript:alert(1)",
    ]) {
      expect(isInternalRef(ref)).toBe(false);
    }
  });

  it("accepts the page's own URL with a fragment only when told the page URL", () => {
    const page = "http://localhost:5173/";
    expect(isInternalRef(`${page}#gradient_0`, page)).toBe(true);
    expect(isInternalRef(`${page}#gradient_0`)).toBe(false);
    expect(isInternalRef(`${page}other.svg#g`, page)).toBe(false);
    expect(isInternalRef("http://localhost:5173.example.invalid/#g", page)).toBe(false);
    expect(isInternalRef(page, page)).toBe(false);
  });
});

describe("cssLoadsExternal", () => {
  it("allows plain declarations and internal references", () => {
    expect(cssLoadsExternal("fill:#333;stroke-width:2px")).toBe(false);
    expect(cssLoadsExternal("marker-end:url(#arrowhead)")).toBe(false);
    expect(cssLoadsExternal('fill: url("#grad")')).toBe(false);
  });

  it("flags outside url()s, @import and escapes", () => {
    expect(cssLoadsExternal("fill:url(https://example.invalid/a.svg#g)")).toBe(true);
    expect(cssLoadsExternal("cursor: URL( '//example.invalid/c.cur' ), auto")).toBe(true);
    expect(cssLoadsExternal("@import 'x.css';")).toBe(true);
    expect(cssLoadsExternal("fill:\\75rl(x)")).toBe(true);
    expect(cssLoadsExternal('background-image:image-set("//example.invalid/p.png" 1x)')).toBe(true);
    expect(cssLoadsExternal("mask-image:cross-fade(a, b)")).toBe(true);
  });

  it("flags an outside url() that follows an internal one", () => {
    expect(cssLoadsExternal("marker-end:url(#a);fill:url(//example.invalid/f.svg#g)")).toBe(true);
  });
});

describe("svgElementProblem", () => {
  it("passes what Mermaid and Vega emit", () => {
    expect(svgElementProblem("path", [["d", "M0,0L1,1"], ["marker-end", "url(#arrow)"], ["style", "fill:#333"]], "")).toBeNull();
    expect(svgElementProblem("style", [], "#m .node rect{fill:#1f2020;stroke:#ccc}")).toBeNull();
    expect(svgElementProblem("image", [["href", "data:image/png;base64,AAAA"]], "")).toBeNull();
    expect(svgElementProblem("use", [["xlink:href", "#shape"]], "")).toBeNull();
  });

  it("accepts a gradient that names the page itself, and nothing else on that origin", () => {
    const page = "http://localhost:5173/";
    expect(svgElementProblem("rect", [["fill", `url(${page}#gradient_0)`]], "", page)).toBeNull();
    expect(svgElementProblem("g", [["clip-path", `url(${page}#clip1)`]], "", page)).toBeNull();
    expect(svgElementProblem("rect", [["fill", `url(${page}#gradient_0)`]], "")).toContain("fill");
    expect(svgElementProblem("rect", [["fill", `url(${page}x.svg#g)`]], "", page)).toContain("fill");
  });

  it("skips aria and data attributes, which quote chart data and are never fetched", () => {
    expect(svgElementProblem("path", [["aria-label", "note: url(https://example.invalid) \\ x"], ["data-id", "a\\b"]], "")).toBeNull();
  });

  it.each([
    ["an outside image", "image", [["xlink:href", "https://example.invalid/p.png"]], "", "xlink:href"],
    ["a relative image", "IMAGE", [["HREF", "p.png"]], "", "href"],
    ["a video poster", "video", [["poster", "//example.invalid/p.png"]], "", "<video>"],
    ["a fill that names another document", "rect", [["fill", "url(https://example.invalid/f.svg#p)"]], "", "fill"],
    ["a style attribute with an image-set", "rect", [["style", 'background:image-set("p.png" 1x)']], "", "style"],
    ["an event handler", "rect", [["onload", "x()"]], "", "onload"],
    ["a srcset, even one that starts with a fragment", "image", [["srcset", "#g, https://example.invalid/x 2x"]], "", "srcset"],
    ["a script", "script", [], "x()", "<script>"],
    ["a stylesheet with an @import", "style", [], "@import 'x.css';", "stylesheet"],
    ["a stylesheet with an outside url()", "style", [], ".a{fill:url(//example.invalid/f.svg#p)}", "stylesheet"],
  ] as const)("flags %s", (_name, tag, attributes, text, what) => {
    expect(svgElementProblem(tag, attributes, text)).toContain(what);
  });
});
