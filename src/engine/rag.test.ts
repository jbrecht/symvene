import { beforeEach, describe, expect, it, vi } from "vitest";
import { embed, rerank } from "./voyage";
import { DEFAULT_TOP_K, LENS_MIN_SCORE, LENS_SLOTS, lensQuery, retrieve } from "./rag";
import type { RetrievalQuery } from "./rag";
import type { DocChunk } from "./retrieval";

vi.mock("./voyage", () => ({ embed: vi.fn(), rerank: vi.fn() }));

const embedMock = vi.mocked(embed);
const rerankMock = vi.mocked(rerank);

// Embedding axes: [brief, need 1, need 2, persona, spread]. The spread axis orders
// chunks within one topic, so each search's cosine order is fixed.
const QUERY_VECTORS: Record<string, number[]> = {
  BRIEF: [1, 0, 0, 0, 0],
  NEED1: [0, 1, 0, 0, 0],
  NEED2: [0, 0, 1, 0, 0],
  PERSONA: [0, 0, 0, 1, 0],
};

function chunk(id: string, docId: string, text: string, vector: number[]): DocChunk {
  return {
    id,
    docId,
    docName: `${docId}.pdf`,
    index: Number(id.replace(/\D/g, "")) || 0,
    text,
    embedding: Float32Array.from(vector),
  };
}

// Brief passages B1..B8 (cosine order B1 first), an overlap tail T1 contained in B1,
// two on-lens passages from another document, and filler near need 2.
const B = Array.from({ length: 8 }, (_, i) =>
  chunk(`B${i + 1}`, "guide", `Brief passage ${i + 1} on algebra outcomes.`, [1, 0, 0, 0, 0.1 * (i + 1)])
);
B[0] = { ...B[0], text: "Brief passage 1 on algebra outcomes, ending in a shared tail." };
const T1 = chunk("T1", "guide", "ending in a shared tail.", [1, 0, 0, 0, 0.85]);
const L1 = chunk("L1", "pisa", "Score gaps by family income and school resources.", [0, 1, 0, 0.5, 0]);
const L2 = chunk("L2", "pisa", "Students in disadvantaged schools reach algebra later.", [0, 0, 0, 1, 0]);
const F = [1, 2, 3].map((i) =>
  chunk(`F${i}`, "guide", `Filler page ${i}: contents and acknowledgements.`, [0, 0, 1, 0, 0.1 * i])
);
const CORPUS = [...B, T1, L1, L2, ...F];

const QUERY: RetrievalQuery = {
  searches: ["BRIEF", "NEED1", "NEED2", "PERSONA"],
  rerank: "BRIEF-RERANK",
  lens: "LENS",
  label: "Okafor",
};

type Scores = Record<string, number>;
let scores: Record<string, Scores>;

// The brief rerank's order differs from the brief search's cosine order (B3 before
// B2), so a test can tell which one a result came from. T1 ranks second.
function briefScores(): Scores {
  return {
    [B[0].text]: 0.95,
    [T1.text]: 0.93,
    [B[2].text]: 0.9,
    [B[1].text]: 0.85,
    [B[4].text]: 0.8,
    [B[3].text]: 0.75,
    [B[5].text]: 0.7,
    [B[6].text]: 0.65,
    [B[7].text]: 0.6,
    [L1.text]: 0.3,
    [L2.text]: 0.25,
    [F[0].text]: 0.1,
    [F[1].text]: 0.1,
    [F[2].text]: 0.1,
  };
}

function lensScores(): Scores {
  return {
    [L1.text]: 0.8,
    [L2.text]: 0.7,
    [F[0].text]: 0.35,
    [F[1].text]: 0.3,
    [F[2].text]: 0.3,
  };
}

const ids = (r: { chunk: DocChunk }[]) => r.map((x) => x.chunk.id);

interface LogRow {
  score: number;
  chunk: number;
  doc: string;
  status: string;
}
// The payload of the last debug line: what John reads to calibrate the floor.
interface Log {
  picked?: LogRow[];
  lensCandidates: LogRow[] | string;
  frontMatter?: LogRow[];
}
function lastLog(): Log {
  const calls = vi.mocked(console.debug).mock.calls;
  return calls[calls.length - 1][1] as Log;
}

beforeEach(() => {
  embedMock.mockReset();
  rerankMock.mockReset();
  scores = { "BRIEF-RERANK": briefScores(), BRIEF: briefScores(), LENS: lensScores() };
  embedMock.mockImplementation(async (_key, texts) =>
    texts.map((t) => Float32Array.from(QUERY_VECTORS[t] ?? [0, 0, 0, 0, 1]))
  );
  // Like Voyage: score each document against the query, best first, top_k of them.
  rerankMock.mockImplementation(async (_key, query, documents, topK) => {
    const table = scores[query];
    if (!table) throw new Error(`unexpected rerank query: ${query}`);
    return documents
      .map((d, index) => ({ index, relevanceScore: table[d] ?? 0 }))
      .sort((a, b) => b.relevanceScore - a.relevanceScore)
      .slice(0, topK);
  });
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("retrieve with a lens", () => {
  it("gives the expert its lens passages beside a deduplicated brief core", async () => {
    // Precondition: ranked against the brief alone, neither lens passage makes the top k.
    const briefTop = Object.entries(briefScores())
      .sort((a, b) => b[1] - a[1])
      .slice(0, DEFAULT_TOP_K)
      .map(([text]) => text);
    expect(briefTop).not.toContain(L1.text);
    expect(briefTop).not.toContain(L2.text);

    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
  });

  it("ranks the lens slots against the lens alone, over the lens searches' hits only", async () => {
    await retrieve("key", QUERY, CORPUS);
    expect(rerankMock).toHaveBeenCalledTimes(2);
    const lensCall = rerankMock.mock.calls.find((c) => c[1] === "LENS");
    expect(lensCall).toBeDefined();
    expect(lensCall![2]).toEqual([L1.text, F[0].text, L2.text, F[1].text, F[2].text]);
  });

  it("gives lens slots back to the brief when no lens hit reaches the floor", async () => {
    scores.LENS = { ...lensScores(), [L1.text]: LENS_MIN_SCORE - 0.01, [L2.text]: LENS_MIN_SCORE - 0.05 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "B4", "B6"]);
  });

  it("takes a lens hit scoring exactly the floor", async () => {
    scores.LENS = { ...lensScores(), [L1.text]: LENS_MIN_SCORE, [L2.text]: LENS_MIN_SCORE - 0.01 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "B4"]);
  });

  it("takes an on-lens score from the real corpus and refuses an unservable lens's best", async () => {
    // Scores from the #9 re-run: an equity expert's on-lens PISA passage (0.493) and the
    // best lens score for an expert the corpus had nothing for (0.43).
    scores.LENS = { ...lensScores(), [L1.text]: 0.493, [L2.text]: 0.43 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "B4"]);
  });

  it("skips a lens hit the core already holds and takes the next one above the floor", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [L1.text]: 0.92 };
    scores.LENS = { ...lensScores(), [F[0].text]: 0.6 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "L1", "B3", "B2", "L2", "F1"]);
    expect(new Set(ids(result)).size).toBe(result.length);
  });

  it("drops a passage contained in one already chosen from the same document", async () => {
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).not.toContain("T1");
  });

  it("drops the containing passage when the contained one ranks first", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [T1.text]: 0.99 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["T1", "B3", "B2", "B5", "L1", "L2"]);
  });

  it("keeps passages with the same text from different documents", async () => {
    const twin = chunk("X1", "other", B[0].text, [1, 0, 0, 0, 0.05]);
    const result = await retrieve("key", QUERY, [...CORPUS, twin]);
    // Same text, so the mock scores it like B1; it's from another document, so it stays.
    expect(ids(result)).toContain("X1");
    expect(ids(result)).toContain("B1");
  });

  it("falls back to the brief rerank's best when the lens rerank fails", async () => {
    delete scores.LENS;
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "B4", "B6"]);
  });

  it("builds the core from the brief's cosine order when only the brief rerank fails", async () => {
    delete scores["BRIEF-RERANK"];
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B2", "B3", "B4", "L1", "L2"]);
  });

  it("falls back to the brief's cosine order when both reranks fail", async () => {
    delete scores["BRIEF-RERANK"];
    delete scores.LENS;
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B2", "B3", "B4", "B5", "B6"]);
  });

  it("makes one embed call however many searches there are", async () => {
    await retrieve("key", QUERY, CORPUS);
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(embedMock.mock.calls[0][1]).toEqual(QUERY.searches);
  });

  it("rejects when embedding fails, so the caller can run that expert ungrounded", async () => {
    embedMock.mockRejectedValueOnce(new Error("Voyage API error (500): down"));
    await expect(retrieve("key", QUERY, CORPUS)).rejects.toThrow("down");
  });

  it("has no lens slots with a blank lens", async () => {
    const result = await retrieve("key", { ...QUERY, lens: "   " }, CORPUS);
    expect(rerankMock).toHaveBeenCalledTimes(1);
    expect(lastLog().lensCandidates).toBe("no lens");
    expect(rerankMock.mock.calls[0][1]).toBe("BRIEF-RERANK");
    expect(result).toHaveLength(DEFAULT_TOP_K);
  });

  it("never logs the Voyage key", async () => {
    const key = "pa-SENTINEL-KEY";
    const logged = () =>
      [...vi.mocked(console.debug).mock.calls, ...vi.mocked(console.warn).mock.calls]
        .flat()
        .map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg)))
        .join("\n");

    await retrieve(key, QUERY, CORPUS);
    delete scores.LENS;
    await retrieve(key, QUERY, CORPUS);
    delete scores["BRIEF-RERANK"];
    await retrieve(key, QUERY, CORPUS);

    expect(vi.mocked(console.debug)).toHaveBeenCalled();
    expect(vi.mocked(console.warn)).toHaveBeenCalled();
    expect(logged()).not.toContain(key);
  });

  it("caps the lens slots when more lens hits clear the floor", async () => {
    scores.LENS = { ...lensScores(), [F[0].text]: 0.6 };
    const result = await retrieve("key", QUERY, CORPUS);
    expect(result).toHaveLength(DEFAULT_TOP_K);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
    const lens = lastLog().lensCandidates as LogRow[];
    expect(lens.find((r) => r.doc === "guide.pdf" && r.chunk === 1)?.status).toBe("slots full");
  });

  it("logs each lens candidate's score and fate, and each pick's slot", async () => {
    await retrieve("key", QUERY, CORPUS);
    const log = lastLog();
    expect(log.picked!.map((r) => r.status)).toEqual([
      "core", "core", "core", "core", "lens", "lens",
    ]);
    expect((log.lensCandidates as LogRow[]).map((r) => [r.score, r.status])).toEqual([
      [0.8, "picked"],
      [0.7, "picked"],
      [0.35, "below floor"],
      [0.3, "below floor"],
      [0.3, "below floor"],
    ]);
  });

  it("logs backfilled slots when the lens slots go back to the brief", async () => {
    scores.LENS = {
      ...lensScores(),
      [L1.text]: LENS_MIN_SCORE - 0.05,
      [L2.text]: LENS_MIN_SCORE - 0.05,
    };
    await retrieve("key", QUERY, CORPUS);
    expect(lastLog().picked!.map((r) => r.status)).toEqual([
      "core", "core", "core", "core", "backfill", "backfill",
    ]);
  });

  it("keeps lens slots to at most half of a small k", async () => {
    const two = await retrieve("key", QUERY, CORPUS, 2);
    expect(ids(two)).toEqual(["B1", "L1"]);

    rerankMock.mockClear();
    const one = await retrieve("key", QUERY, CORPUS, 1);
    expect(rerankMock).toHaveBeenCalledTimes(1);
    expect(lastLog().lensCandidates).toBe("k too small for lens slots");
    expect(ids(one)).toEqual(["B1"]);
  });

  it("skips a lens hit contained in a core passage from the same document", async () => {
    const D1 = chunk("D1", "guide", "passage 3 on algebra", [0, 0, 0, 1, 0.1]);
    scores.LENS = { ...lensScores(), [D1.text]: 0.9 };
    const result = await retrieve("key", QUERY, [...CORPUS, D1]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
    const lens = lastLog().lensCandidates as LogRow[];
    expect(lens[0]).toMatchObject({ score: 0.9, status: "duplicate" });
  });

  it("makes one rerank when the lens searches find nothing", async () => {
    const result = await retrieve("key", QUERY, [...B, T1]);
    expect(rerankMock).toHaveBeenCalledTimes(1);
    expect(rerankMock.mock.calls[0][1]).toBe("BRIEF-RERANK");
    expect(result).toHaveLength(DEFAULT_TOP_K);
    expect(lastLog().lensCandidates).toBe("lens searches found nothing");
  });

  it("treats a malformed lens rerank as a failed one", async () => {
    const real = rerankMock.getMockImplementation()!;
    rerankMock.mockImplementation(async (key, query, documents, topK) =>
      query === "LENS" ? [{ index: 99, relevanceScore: 0.9 }] : real(key, query, documents, topK)
    );
    const result = await retrieve("key", QUERY, CORPUS);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "B4", "B6"]);
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining("lens failed"),
      expect.anything()
    );
  });

  it("grounds an expert from lensQuery end to end", async () => {
    const expert = {
      displayName: "Dr. Okafor",
      systemPrompt: "PERSONA TEXT",
      informationNeeds: ["NEED ONE"],
    };
    const q = lensQuery("BRIEF TEXT", expert);
    const vectors: Record<string, number[]> = {
      "BRIEF TEXT": QUERY_VECTORS.BRIEF,
      "NEED ONE": QUERY_VECTORS.NEED1,
      "PERSONA TEXT": QUERY_VECTORS.PERSONA,
    };
    embedMock.mockImplementation(async (_key, texts) =>
      texts.map((t) => Float32Array.from(vectors[t]))
    );
    scores = { [q.rerank]: briefScores(), [q.lens!]: lensScores() };
    const result = await retrieve("key", q, CORPUS);
    expect(rerankMock.mock.calls.map((c) => c[1])).toContain(q.lens);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
  });
});

// #36: a cover page and a reference list, which rerank as high as evidence. COVER is
// chunk 0 of "guide" (nine chunks with B8), first in the brief search's cosine order;
// REFS sits beside the lens passages.
const COVER = chunk(
  "C0",
  "guide",
  "EDUCATOR’S PRACTICE GUIDE Teaching Strategies for Improving Algebra Knowledge in Middle and High School Students NCEE 2015-4010 U.S. DEPARTMENT OF EDUCATION",
  [1, 0, 0, 0, 0.01]
);
const REFS = chunk(
  "R40",
  "pisa",
  "Booth, J. L., Lange, K. E., Koedinger, K. R., & Newton, K. J. (2013). Using example problems. Carroll, W. M. (1994). Using worked examples. Hutchinson, N. L. (1993). Effects of strategy instruction. Star, J. R., & Rittle-Johnson, B. (2008). Flexibility in problem solving.",
  [0, 1, 0, 0.9, 0]
);

describe("retrieve and front matter", () => {
  it("leaves a core slot empty when a cover page ranks into it", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [COVER.text]: 0.99 };
    const result = await retrieve("key", QUERY, [...CORPUS, COVER]);
    // Five, not six: B5 would have been the fourth core passage and doesn't move up.
    expect(ids(result)).toEqual(["B1", "B3", "B2", "L1", "L2"]);
  });

  it("leaves a lens slot empty when a reference list ranks into it", async () => {
    scores.LENS = { ...lensScores(), [REFS.text]: 0.9 };
    const result = await retrieve("key", QUERY, [...CORPUS, REFS]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1"]);
    const lens = lastLog().lensCandidates as LogRow[];
    expect(lens[0]).toMatchObject({ score: 0.9, status: "front matter: references" });
  });

  it("costs no slot when the front matter didn't rank into one", async () => {
    scores.LENS = { ...lensScores(), [REFS.text]: LENS_MIN_SCORE - 0.01 };
    const result = await retrieve("key", QUERY, [...CORPUS, REFS, COVER]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
    expect(lastLog().frontMatter).toEqual([]);
  });

  it("gives up one slot for a passage that ranks into both the core and the lens slots", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [REFS.text]: 0.99 };
    scores.LENS = { ...lensScores(), [REFS.text]: 0.9 };
    const result = await retrieve("key", QUERY, [...CORPUS, REFS]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "L1", "L2"]);
  });

  it("gives an expert nothing when front matter is all that ranks", async () => {
    const contents = chunk(
      "T2",
      "pisa",
      "Foreword . . . . . 3 Executive summary . . . . . 5 Equity in education . . . . . 45 Trends . . . . . 61 Annex A . . . . . 101",
      [1, 0, 0, 0.9, 0]
    );
    const refs = { ...REFS, embedding: Float32Array.from([1, 1, 0, 0, 0]) };
    // REFS is chunk 40, so this cover opens a document long enough to have one.
    const cover = { ...COVER, id: "X0", docId: "pisa" };
    const result = await retrieve("key", QUERY, [contents, refs, cover], 2);
    expect(rerankMock).toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it("drops it from the brief's best when the lens rerank fails", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [COVER.text]: 0.99 };
    delete scores.LENS;
    const result = await retrieve("key", QUERY, [...CORPUS, COVER]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "B4"]);
  });

  it("drops it from the cosine core when the brief rerank fails", async () => {
    delete scores["BRIEF-RERANK"];
    const result = await retrieve("key", QUERY, [...CORPUS, COVER]);
    expect(ids(result)).toEqual(["B1", "B2", "B3", "L1", "L2"]);
  });

  it("drops it from the cosine order when both reranks fail", async () => {
    delete scores["BRIEF-RERANK"];
    delete scores.LENS;
    const result = await retrieve("key", QUERY, [...CORPUS, COVER]);
    expect(ids(result)).toEqual(["B1", "B2", "B3", "B4", "B5"]);
  });

  it("drops it from a plain-string retrieval, as the Facilitator's corpus view makes", async () => {
    scores.BRIEF = { ...briefScores(), [COVER.text]: 0.99 };
    const result = await retrieve("key", "BRIEF", [...CORPUS, COVER]);
    expect(rerankMock.mock.calls[0][2]).toContain(COVER.text);
    expect(ids(result)).toEqual(["B1", "T1", "B3", "B2", "B5"]);
  });

  it("drops it from a plain-string retrieval when the rerank fails", async () => {
    delete scores.BRIEF;
    const result = await retrieve("key", "BRIEF", [...CORPUS, COVER]);
    expect(ids(result)).toEqual(["B1", "B2", "B3", "B4", "B5"]);
  });

  it("drops it when there are too few candidates to rerank", async () => {
    const result = await retrieve("key", QUERY, [COVER, B[0], B[1], B[7]]);
    expect(rerankMock).not.toHaveBeenCalled();
    expect(ids(result)).toEqual(["B1", "B2", "B8"]);
  });

  it("keeps a cover-like first chunk of a document too short to have front matter", async () => {
    const result = await retrieve("key", QUERY, [COVER, B[0], B[1]]);
    expect(ids(result)).toEqual(["C0", "B1", "B2"]);
  });

  it("leaves a slot empty when front matter ranks into one the lens gave back", async () => {
    // No lens hit clears the floor, so both lens slots go back to the brief, whose
    // next best after the core is the cover.
    scores["BRIEF-RERANK"] = { ...briefScores(), [COVER.text]: 0.78 };
    scores.LENS = { ...lensScores(), [L1.text]: LENS_MIN_SCORE - 0.01, [L2.text]: LENS_MIN_SCORE - 0.05 };
    const result = await retrieve("key", QUERY, [...CORPUS, COVER]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "B4"]);
  });

  it("sizes a document by all its chunks, not by the ones a search found", async () => {
    // Z30 matches no search, so it is never a candidate; it still makes "guide" long
    // enough to have a cover.
    const Z30 = chunk("Z30", "guide", "An unrelated appendix.", [0, 0, 0, 0, 1]);
    const result = await retrieve("key", QUERY, [COVER, B[0], B[1], Z30]);
    expect(ids(result)).toEqual(["B1", "B2"]);
  });

  it("costs no slot when front matter ranks after the lens slots are full", async () => {
    scores.LENS = { ...lensScores(), [REFS.text]: 0.6 };
    const result = await retrieve("key", QUERY, [...CORPUS, REFS]);
    expect(ids(result)).toEqual(["B1", "B3", "B2", "B5", "L1", "L2"]);
    const log = lastLog();
    expect(log.frontMatter).toEqual([]);
    expect((log.lensCandidates as LogRow[])[2]).toMatchObject({ score: 0.6, status: "slots full" });
  });

  it("logs each dropped passage with its kind", async () => {
    scores["BRIEF-RERANK"] = { ...briefScores(), [COVER.text]: 0.99 };
    await retrieve("key", QUERY, [...CORPUS, COVER]);
    expect(lastLog().frontMatter).toEqual([
      expect.objectContaining({ doc: "guide.pdf", chunk: 0, status: "front matter: cover" }),
    ]);

    await retrieve("key", "BRIEF", [COVER, B[0], B[1], B[7]]);
    expect(lastLog().frontMatter).toEqual([
      expect.objectContaining({ chunk: 0, status: "front matter: cover" }),
    ]);
  });
});

describe("retrieve with a plain string", () => {
  it("searches and reranks the string once, down to k", async () => {
    const result = await retrieve("key", "BRIEF", CORPUS);
    expect(console.debug).not.toHaveBeenCalled();
    expect(rerankMock).toHaveBeenCalledTimes(1);
    expect(rerankMock.mock.calls[0][1]).toBe("BRIEF");
    expect(rerankMock.mock.calls[0][3]).toBe(DEFAULT_TOP_K);
    expect(ids(result)).toEqual(["B1", "T1", "B3", "B2", "B5", "B4"]);
  });

  it("skips the rerank when there are k or fewer candidates", async () => {
    const result = await retrieve("key", QUERY, B.slice(0, 4));
    expect(rerankMock).not.toHaveBeenCalled();
    expect(ids(result)).toEqual(["B1", "B2", "B3", "B4"]);
  });
});

describe("lensQuery", () => {
  const expert = {
    displayName: "Dr. Okafor",
    systemPrompt: "You are an equity strategist who looks at who is left behind.",
    informationNeeds: ["district tracking data", "  ", "funding by school"],
  };
  const brief = "Where are we failing our algebra students?";

  it("searches the brief, each need and the persona, and ranks the lens without the brief", () => {
    const q = lensQuery(brief, expert);
    expect(q.searches).toEqual([
      brief,
      "district tracking data",
      "funding by school",
      expert.systemPrompt,
    ]);
    expect(q.lens).toContain("Dr. Okafor");
    expect(q.lens).toContain(expert.systemPrompt);
    expect(q.lens).toContain("- district tracking data");
    expect(q.lens).not.toContain(brief);
    expect(q.rerank.startsWith(brief)).toBe(true);
    expect(q.rerank).toContain("Dr. Okafor");
    expect(q.rerank).toContain("- district tracking data");
    expect(q.label).toBe("Dr. Okafor");
  });

  it("uses the persona alone when there are no needs", () => {
    const q = lensQuery(brief, { ...expert, informationNeeds: undefined });
    expect(q.searches).toEqual([brief, expert.systemPrompt]);
    expect(q.lens).toContain(expert.systemPrompt);
    expect(q.lens).not.toContain("Evidence they want");
    expect(q.rerank).toContain(expert.systemPrompt);
  });

  it("caps the need searches at four", () => {
    const needs = ["a", "b", "c", "d", "e", "f"];
    const q = lensQuery(brief, { ...expert, informationNeeds: needs });
    expect(q.searches).toEqual([brief, "a", "b", "c", "d", expert.systemPrompt]);
  });

  it("clips the persona to 600 characters", () => {
    const q = lensQuery(brief, { ...expert, systemPrompt: "x".repeat(900) });
    expect(q.searches.at(-1)).toHaveLength(600);
  });

  it("retrieves nothing for a blank brief", () => {
    expect(lensQuery("  ", expert)).toEqual({ searches: [], rerank: "" });
  });

  it("keeps lens slots to at most half of k", () => {
    expect(LENS_SLOTS).toBeLessThanOrEqual(Math.floor(DEFAULT_TOP_K / 2));
  });
});
