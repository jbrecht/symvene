import { svgElementProblem } from "../engine/renderGuard";

// Checks rendered SVG markup for anything that points outside the document, and returns what
// it found or null. It reads the renderer's output, so it sees values after every escape in
// the source was decoded. Parsed with DOMParser, whose documents are inert: nothing in them is
// fetched or run. It can't stop a request the renderer already made while building the SVG in
// the page; it keeps such an SVG from being shown, and turns it into a render error.
// `pageUrl` (the page's URL without its hash) is for markup that was rendered into this page,
// where a reference to the page itself is internal; leave it out for a standalone SVG.
export function svgExternalRef(svg: string, pageUrl?: string): string | null {
  const doc = new DOMParser().parseFromString(svg, "text/html");
  for (const el of doc.querySelectorAll("*")) {
    const problem = svgElementProblem(
      el.tagName,
      [...el.attributes].map((a) => [a.name, a.value] as const),
      el.textContent ?? "",
      pageUrl
    );
    if (problem) return problem;
  }
  return null;
}

// The size an SVG asks for through its viewBox, for laying it out as an image.
export function svgViewBoxSize(svg: string): { width: number; height: number } | null {
  const match = svg.match(/<svg\b[^>]*\bviewBox\s*=\s*["']([^"']+)["']/i);
  if (!match) return null;
  const [, , width, height] = match[1].trim().split(/[\s,]+/).map(Number);
  return width > 0 && height > 0 ? { width, height } : null;
}

// A rendered SVG as an image source. Mermaid serialises as HTML, and an SVG shown as an image
// must be XML, which has no &nbsp;. Throws on a lone surrogate (encodeURIComponent does).
export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/&nbsp;/g, "&#160;"))}`;
}
