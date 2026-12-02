import { describe, expect, it } from "vitest";
import { svgDataUri, svgViewBoxSize } from "./svgGuard";

describe("svgViewBoxSize", () => {
  it.each([
    ['<svg viewBox="0 0 277 330">', { width: 277, height: 330 }],
    ['<svg id="m" width="100%" viewBox="-8 -8 450.5,286">', { width: 450.5, height: 286 }],
    ["<svg viewBox='0,0,500,500' class=\"x\">", { width: 500, height: 500 }],
  ])("reads the size from %s", (svg, size) => {
    expect(svgViewBoxSize(svg)).toEqual(size);
  });

  it.each(['<svg width="100">', '<svg viewBox="0 0 0 100">', '<svg viewBox="0 0 x y">', "<p>no svg</p>"])(
    "returns null for %s",
    (svg) => {
      expect(svgViewBoxSize(svg)).toBeNull();
    }
  );
});

describe("svgDataUri", () => {
  const decode = (uri: string) => decodeURIComponent(uri.slice(uri.indexOf(",") + 1));

  it("is an SVG data: URI that round-trips non-ASCII labels", () => {
    const svg = '<svg viewBox="0 0 1 1"><text>Coût — 学校</text></svg>';
    const uri = svgDataUri(svg);
    expect(uri.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(uri).not.toMatch(/[<>"\s]/);
    expect(decode(uri)).toBe(svg);
  });

  it("turns &nbsp;, which XML doesn't have, into a numeric entity", () => {
    expect(decode(svgDataUri("<svg><text>a&nbsp;b&nbsp;c</text></svg>"))).toBe(
      "<svg><text>a&#160;b&#160;c</text></svg>"
    );
  });

  it("throws on a lone surrogate, so the caller must be ready for it", () => {
    expect(() => svgDataUri("<svg>\ud83d</svg>")).toThrow();
  });
});
