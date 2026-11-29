import { describe, expect, it } from "vitest";
import { chunkText } from "./chunk";

describe("chunkText", () => {
  it("returns no chunks for empty or whitespace-only text", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("  \n\n \r\n ")).toEqual([]);
  });

  it("keeps short text as one trimmed chunk", () => {
    expect(chunkText("  Hello world.  ")).toEqual(["Hello world."]);
  });

  it("normalises CRLF and collapses runs of blank lines into one paragraph break", () => {
    expect(chunkText("one\r\n\r\ntwo\n\n\n\nthree")).toEqual(["one\n\ntwo\n\nthree"]);
  });

  it("packs paragraphs together while they fit", () => {
    expect(chunkText("aaaa\n\nbbbb", { maxChars: 10, overlap: 0 })).toEqual(["aaaa\n\nbbbb"]);
  });

  it("starts a new chunk when the next paragraph would overflow", () => {
    expect(chunkText("aaaaaaaaaa\n\nbbbbbbbbbb", { maxChars: 20, overlap: 0 })).toEqual([
      "aaaaaaaaaa",
      "bbbbbbbbbb",
    ]);
  });

  it("carries word-aligned overlap from the previous chunk into the next", () => {
    // The last 8 chars are "ta gamma"; the partial word "ta" is dropped.
    expect(
      chunkText("alpha beta gamma\n\ndelta epsilon zeta", { maxChars: 30, overlap: 8 })
    ).toEqual(["alpha beta gamma", "gamma\n\ndelta epsilon zeta"]);
  });

  it("seeds the paragraph after an oversized one with the last window's overlap", () => {
    const chunks = chunkText(`${"x".repeat(25)}\n\nnext`, { maxChars: 10, overlap: 2 });
    expect(chunks.at(-1)).toBe("xx\n\nnext");
  });

  it("normalises a lone CR (old Mac line endings) to a newline", () => {
    expect(chunkText("a\r\rb")).toEqual(["a\n\nb"]);
  });

  it("defaults to a 1200-char target with 150 chars of overlap", () => {
    const paragraph = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" "); // 389 chars
    const chunks = chunkText(Array(6).fill(paragraph).join("\n\n"));
    // Three paragraphs fit in 1200 (1171 chars) and a fourth doesn't; the next chunk opens
    // with the word-aligned last ~150 chars of the previous one.
    expect(chunks.map((c) => c.length)).toEqual([1171, 929, 538]);
    expect(chunks[1].startsWith("w63 w64")).toBe(true);
    // An oversized paragraph pins both exactly: a 1200-char first window, a step of
    // 1200 - 150, and a 150-char tail seeding the next paragraph.
    expect(chunkText(`${"x".repeat(1300)}\n\nnext`).map((c) => c.length)).toEqual([1200, 250, 156]);
  });

  // Known bug: an oversized paragraph that ends the document, or is followed by one that
  // doesn't fit beside its overlap tail (another oversized one), gets an extra chunk that
  // is only that tail, a near-duplicate that costs an embedding and can be cited as a
  // source. Each extracted PDF page is one paragraph, so consecutive pages over 1200 chars
  // hit this. These pin today's output; update them when the bug is fixed.
  it("currently emits an overlap-only chunk after a trailing oversized paragraph", () => {
    expect(chunkText("abcdefghijklmnopqrstuvwxy", { maxChars: 10, overlap: 2 })).toEqual([
      "abcdefghij",
      "ijklmnopqr",
      "qrstuvwxy",
      "xy",
    ]);
  });

  it("currently emits an overlap-only chunk after each of consecutive oversized paragraphs", () => {
    const text = `${"a".repeat(25)}\n\n${"b".repeat(25)}`;
    expect(chunkText(text, { maxChars: 10, overlap: 2 })).toEqual([
      "aaaaaaaaaa",
      "aaaaaaaaaa",
      "aaaaaaaaa",
      "aa",
      "bbbbbbbbbb",
      "bbbbbbbbbb",
      "bbbbbbbbb",
      "bb",
    ]);
  });
});
