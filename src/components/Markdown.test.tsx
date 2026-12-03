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

  // A link that leaves the page: new tab, no opener, no referrer.
  const external = (href: string, label: string, dir = "") =>
    `<a href="${href}" target="_blank" rel="noopener noreferrer"${dir} class="[overflow-wrap:anywhere]">${label}</a>`;
  const shown = (href: string) =>
    new RegExp(`</a> <bdi dir="ltr"[^>]*>\\(${href.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\)</bdi>`);

  it("still renders ordinary Markdown", () => {
    const html = render("**bold** and [a link](https://example.invalid/page)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain(external("https://example.invalid/page", "a link"));
  });

  it("opens a link in a new tab and shows where it goes, with and without citations", () => {
    const text = "[Continue here](https://example.invalid/next?d=1) and [Source 1]";
    for (const html of [render(text), render(text, true)]) {
      expect(html).toContain(external("https://example.invalid/next?d=1", "Continue here"));
      expect(html).toMatch(shown("https://example.invalid/next?d=1"));
    }
  });

  it.each([
    ["a different URL", "[https://bank.example](https://example.invalid/bank.example)", "https://example.invalid/bank.example"],
    ["the destination without its scheme", "[good.example](mailto:good.example)", "mailto:good.example"],
    ["a host that isn't www.", "[a.example@example.invalid](http://a.example@example.invalid)", "http://a.example@example.invalid"],
    [
      "an address-like URL",
      "[https://bank.example/r?cc=a@example.invalid](mailto:https://bank.example/r?cc=a@example.invalid)",
      "mailto:https://bank.example/r?cc=a@example.invalid",
    ],
    [
      "the destination after an image",
      "[![\u202e](x)https://example.invalid/page](https://example.invalid/page)",
      "https://example.invalid/page",
    ],
  ])("shows the destination when the label is %s", (_name, text, href) => {
    expect(render(text)).toMatch(shown(href));
  });

  it.each([
    ["a bare URL", "See https://example.invalid/page now", "https://example.invalid/page", "https://example.invalid/page"],
    ["a www. autolink", "See www.example.invalid now", "http://www.example.invalid", "www.example.invalid"],
    ["an address", "Write to someone@example.invalid now", "mailto:someone@example.invalid", "someone@example.invalid"],
    ["a link with no label", "See [](https://example.invalid/page) now", "https://example.invalid/page", "https://example.invalid/page"],
  ])("doesn't repeat the destination of %s, and keeps it left to right", (_name, text, href, label) => {
    const html = render(text);
    expect(html).toContain(external(href, label, ' dir="ltr"'));
    expect(html).not.toContain("<bdi");
  });

  it.each([
    ["a relative link", "[next](page/two)"],
    ["a fragment link", "[next](#top)"],
    ["a protocol-relative link", "[next](//example.invalid/page)"],
  ])("renders %s as its label only", (_name, text) => {
    for (const html of [render(text), render(text, true)]) {
      expect(html).not.toContain("<a");
      expect(html).toContain("next");
    }
  });

  it("puts a caller's className on the wrapper", () => {
    const html = renderToStaticMarkup(<Markdown className="caller-class">text</Markdown>);
    expect(html).toMatch(/^<div class="prose [^"]*\bcaller-class"/);
  });

  it("drops a javascript: URL from a link, with and without citations", () => {
    for (const html of [render("[x](javascript:alert(1))"), render("[x](javascript:alert(1))", true)]) {
      expect(html).not.toContain("javascript:");
      expect(html).not.toContain("<a");
    }
  });

  it("turns [Source N] into a citation link only when onCitation is given", () => {
    expect(render("See [Source 2].", true)).toContain('href="#cite-2"');
    expect(render("See [Source 2].", true)).not.toMatch(/href="#cite-2"[^>]*target=/);
    expect(render("See [Source 2].")).not.toContain("#cite-2");
  });
});
