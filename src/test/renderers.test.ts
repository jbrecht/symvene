import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Model output reaches the page through three libraries, each behind one guarded module (see
// src/engine/renderGuard.ts). A second call site would render model output unguarded, so these
// pin where each library may be imported and that no source file writes HTML into the page.
const SRC = join(import.meta.dirname, "..");

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

const files = sources(SRC).map((path) => ({
  path: relative(SRC, path),
  text: readFileSync(path, "utf8"),
}));

const importers = (pkg: string) =>
  files
    .filter((f) => new RegExp(`(?:from\\s*|import\\s*\\(?\\s*(?:/\\*[^*]*\\*/\\s*)?)["'\`]${pkg}(?:/[^"'\`]*)?["'\`]`).test(f.text))
    .map((f) => f.path);

describe("renderers of model output", () => {
  it("finds the source files", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each([
    ["vega-embed", "lib/vegaRender.ts"],
    ["mermaid", "components/MermaidDiagram.tsx"],
    ["react-markdown", "components/Markdown.tsx"],
  ])("imports %s only in %s", (pkg, only) => {
    expect(importers(pkg)).toEqual([only]);
  });

  // vega, vega-lite and vega-tooltip would render a spec without the offline loader;
  // rehype-raw would make Markdown render raw HTML.
  it.each(["vega", "vega-lite", "vega-tooltip", "rehype-raw"])("imports %s nowhere", (pkg) => {
    expect(importers(pkg)).toEqual([]);
  });

  it("refuses a diagram source before Mermaid renders it, and checks the SVG after", () => {
    const text = files.find((f) => f.path === "components/MermaidDiagram.tsx")!.text;
    const refuse = text.indexOf("mermaidSpecProblem(spec)");
    const configure = text.indexOf("mermaid.initialize(mermaidConfig()");
    const render = text.indexOf("mermaid.render(");
    const check = text.indexOf("svgExternalRef(svg)");
    expect(refuse).toBeGreaterThan(-1);
    expect(configure).toBeGreaterThan(refuse);
    expect(render).toBeGreaterThan(configure);
    expect(check).toBeGreaterThan(render);
    // ...and acts on both results.
    expect(text).toMatch(/if \(problem\) throw new Error\(problem\)/);
    expect(text).toMatch(/if \(outside\) \{\s*throw new Error\(/);
    expect(text).not.toMatch(/<svg|createElement\(["']svg/);
  });

  it("writes no HTML string into the page", () => {
    const offenders = files
      .filter((f) => /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*\+?=|insertAdjacentHTML|setHTMLUnsafe|srcdoc|createContextualFragment|document\.write/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  // Vega writes a mark's cursor into the chart container's inline style on hover, after the
  // SVG check; this rule is what keeps a url() there from applying.
  it("forces the cursor inside a chart", () => {
    const css = readFileSync(join(SRC, "index.css"), "utf8");
    expect(css).toMatch(/\.vega-embed,\s*\.vega-embed \* \{\s*cursor: default !important;\s*\}/);
  });
});
