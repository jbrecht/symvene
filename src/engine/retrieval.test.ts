import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  formatSources,
  scopedChunks,
  search,
  type DocChunk,
  type RetrievedChunk,
} from "./retrieval";

const vec = (...xs: number[]) => Float32Array.from(xs);

function chunk(id: string, embedding: Float32Array, extra: Partial<DocChunk> = {}): DocChunk {
  return { id, docId: "doc", docName: "Doc", index: 0, text: id, embedding, ...extra };
}

describe("cosineSimilarity", () => {
  it("is 1 for identical direction regardless of magnitude", () => {
    expect(cosineSimilarity(vec(1, 2, 3), vec(2, 4, 6))).toBeCloseTo(1);
  });

  it("is 0 for orthogonal and -1 for opposite vectors", () => {
    expect(cosineSimilarity(vec(1, 0), vec(0, 1))).toBeCloseTo(0);
    expect(cosineSimilarity(vec(1, 0), vec(-1, 0))).toBeCloseTo(-1);
  });

  it("returns 0 rather than NaN when either vector is all zeros", () => {
    expect(cosineSimilarity(vec(0, 0), vec(1, 1))).toBe(0);
    expect(cosineSimilarity(vec(1, 1), vec(0, 0))).toBe(0);
  });

  it("stays a finite score in [-1, 1] when lengths differ (embeddings from different models)", () => {
    const score = cosineSimilarity(vec(1, 0), vec(1, 0, 5));
    expect(Number.isFinite(score)).toBe(true);
    expect(Math.abs(score)).toBeLessThanOrEqual(1);
  });
});

describe("search", () => {
  const query = vec(1, 0);
  const best = chunk("best", vec(1, 0));
  const good = chunk("good", vec(1, 1)); // ~0.707
  const weak = chunk("weak", vec(1, 10)); // ~0.0995
  const opposite = chunk("opposite", vec(-1, 0));

  it("returns matches best-first with their scores", () => {
    const results = search(query, [good, best, opposite], 5);
    expect(results.map((r) => r.chunk.id)).toEqual(["best", "good"]);
    expect(results[0].score).toBeCloseTo(1);
    expect(results[1].score).toBeCloseTo(Math.SQRT1_2);
  });

  it("caps results at k", () => {
    expect(search(query, [good, best], 1).map((r) => r.chunk.id)).toEqual(["best"]);
  });

  it("drops matches below the default 0.2 floor", () => {
    expect(search(query, [weak, opposite], 5)).toEqual([]);
  });

  it("keeps a 0.25 match and drops a 0.15 one under the default floor", () => {
    const above = chunk("above", vec(1, Math.sqrt(15))); // cos = 0.25
    const below = chunk("below", vec(1, Math.sqrt(1 / 0.0225 - 1))); // cos = 0.15
    expect(search(query, [above, below], 5).map((r) => r.chunk.id)).toEqual(["above"]);
  });

  it("keeps a match scoring exactly minScore", () => {
    const score = cosineSimilarity(query, good.embedding);
    expect(search(query, [good], 5, score).map((r) => r.chunk.id)).toEqual(["good"]);
  });

  it("honours a custom minScore", () => {
    expect(search(query, [weak], 5, 0.05).map((r) => r.chunk.id)).toEqual(["weak"]);
    expect(search(query, [good], 5, 0.8)).toEqual([]);
  });

  it("returns nothing for an empty corpus", () => {
    expect(search(query, [], 5)).toEqual([]);
  });
});

describe("scopedChunks", () => {
  const shared = chunk("shared", vec(1));
  const mine = chunk("mine", vec(1), { expertId: "a" });
  const theirs = chunk("theirs", vec(1), { expertId: "b" });

  it("returns the expert's own chunks plus shared ones, never another expert's", () => {
    expect(scopedChunks([shared, mine, theirs], "a").map((c) => c.id)).toEqual(["shared", "mine"]);
    expect(scopedChunks([shared, mine, theirs], "b").map((c) => c.id)).toEqual(["shared", "theirs"]);
  });

  it("gives an expert with no documents only the shared chunks", () => {
    expect(scopedChunks([shared, mine, theirs], "c").map((c) => c.id)).toEqual(["shared"]);
  });
});

describe("formatSources", () => {
  it("returns an empty string when nothing was retrieved", () => {
    expect(formatSources([])).toBe("");
  });

  it("numbers sources from 1 in order, naming each document and trimming its text", () => {
    const retrieved: RetrievedChunk[] = [
      { chunk: chunk("x", vec(1), { docName: "Report.pdf", text: "  First passage.\n" }), score: 0.9 },
      { chunk: chunk("y", vec(1), { docName: "notes.md", text: "Second passage." }), score: 0.5 },
    ];
    expect(formatSources(retrieved)).toBe(
      "[Source 1 — Report.pdf]\nFirst passage.\n\n[Source 2 — notes.md]\nSecond passage."
    );
  });
});
