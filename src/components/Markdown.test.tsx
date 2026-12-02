import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./Markdown";

const render = (text: string, cite = false) =>
  renderToStaticMarkup(<Markdown onCitation={cite ? () => {} : undefined}>{text}</Markdown>);

describe("Markdown", () => {
  it.each([
    ["an inline image", "Look: ![the chart](https://example.invalid/p.png?d=secret)"],
    ["a reference-style image", "Look: ![the chart][ref]\n\n[ref]: https://example.invalid/p.png"],
    ["a protocol-relative image", "Look: ![the chart](//example.invalid/p.png)"],
    ["a relative image", "Look: ![the chart](p.png)"],
    ["an image inside a link", "[![the chart](https://example.invalid/p.png)](#x)"],
  ])("renders %s as a note with its alt text, with no <img>", (_name, text) => {
    for (const html of [render(text), render(text, true)]) {
      expect(html).not.toContain("<img");
      expect(html).not.toContain("src=");
      expect(html).not.toContain("p.png");
      expect(html).toContain("[Image: the chart]");
    }
  });

  it("says an image with no alt text was not shown", () => {
    const html = render("Before ![](https://example.invalid/p.png) after");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("example.invalid");
    expect(html).toContain("[Image not shown]");
  });

  it("shows raw HTML as text instead of rendering it", () => {
    const html = render(
      'An <img src="https://example.invalid/p.png"> and <video poster="https://example.invalid/v.png"></video>\n\n<iframe src="https://example.invalid/f"></iframe>'
    );
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;video");
    expect(html).toContain("&lt;iframe");
    expect(html).not.toMatch(/<(img|video|iframe)\b/);
  });

  it("still renders ordinary Markdown", () => {
    const html = render("**bold** and [a link](https://example.invalid/page)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.invalid/page">a link</a>');
  });

  it("drops a javascript: URL from a link, with and without citations", () => {
    for (const html of [render("[x](javascript:alert(1))"), render("[x](javascript:alert(1))", true)]) {
      expect(html).not.toContain("javascript:");
    }
  });

  it("turns [Source N] into a citation link only when onCitation is given", () => {
    expect(render("See [Source 2].", true)).toContain('href="#cite-2"');
    expect(render("See [Source 2].")).not.toContain("#cite-2");
  });
});
