// RAG orchestration: turn a raw document into embedded chunks, and retrieve the
// most relevant chunks for a query. Framework-agnostic — the Voyage key is passed in
// by the caller; persistence and UI live elsewhere.
import { chunkText } from "./chunk";
import { embed, rerank } from "./voyage";
import { search } from "./retrieval";
import { chunkCounts, frontMatterKind } from "./frontMatter";
import type { DocChunk, DocKind, RagDoc, RetrievedChunk } from "./retrieval";
import type { FrontMatterKind } from "./frontMatter";
import type { Expert } from "./types";

export interface IngestInput {
  name: string;
  kind: DocKind;
  text: string;
  expertId?: string; // omit for a shared "problem" doc; set to scope to one expert
}

export interface IngestResult {
  doc: RagDoc;
  chunks: DocChunk[];
}

// How many chunks to inject into the debate as source material.
export const DEFAULT_TOP_K = 6;

// Over-retrieval factor: cosine search casts a net this many times wider than top-k,
// and the reranker picks the best k from it.
export const RERANK_OVERSAMPLE = 4;

// Chunk a document, embed every chunk as "document", and assemble the stored shape.
// Throws if the document has no extractable text (e.g. a scanned PDF).
export async function ingestDocument(
  voyageKey: string,
  input: IngestInput
): Promise<IngestResult> {
  const texts = chunkText(input.text);
  if (texts.length === 0) {
    throw new Error("No extractable text found in this document.");
  }

  const embeddings = await embed(voyageKey, texts, "document");
  const docId = crypto.randomUUID();
  const addedAt = Date.now();

  const chunks: DocChunk[] = texts.map((text, index) => ({
    id: `${docId}#${index}`,
    docId,
    docName: input.name,
    index,
    text,
    embedding: embeddings[index],
    expertId: input.expertId,
  }));

  const doc: RagDoc = {
    id: docId,
    name: input.name,
    kind: input.kind,
    addedAt,
    charCount: input.text.length,
    chunkCount: chunks.length,
    expertId: input.expertId,
  };

  return { doc, chunks };
}

// A retrieval query: the texts to search the corpus with (each embedded and searched
// on its own), the text the reranker scores the merged candidates against, and
// optionally the lens the expert's own slots are ranked against.
export interface RetrievalQuery {
  searches: string[];
  rerank: string;
  // The expert's perspective with no copy of the brief. Blank or absent: no lens slots.
  lens?: string;
  // Who the retrieval is for. Names the debug log; never sent to Voyage.
  label?: string;
}

// How much of an expert's persona goes into its lens.
const PERSONA_LENS_CHARS = 600;

// The Facilitator asks for 1-4 needs. More would crowd the brief search out of the
// pool: with 4 needs and the persona, the brief already supplies only k - LENS_SLOTS
// of the merged candidates.
const MAX_LENS_SEARCHES = 4;

// How many of an expert's k slots go to passages ranked against its lens alone (capped
// at half of k). The rest are a brief-framed core, so the panel still argues over the
// question's main facts.
export const LENS_SLOTS = 2;

// The lowest lens-rerank score a passage needs to take a lens slot; below it the slot
// goes back to the brief's next-best passage, so a lens the corpus can't serve gets no
// filler. Voyage publishes no cut-off for rerank-2.5's scores, and their scale varies by
// lens, so this comes from one real corpus (#9): on-lens passages scored 0.49 and up and
// a lens the corpus couldn't serve topped out at 0.43, but off-lens pages (front matter,
// references) scored 0.46-0.57. So the floor only stops a lens with nothing to offer;
// the pages it can't stop are recognised by their text instead (frontMatter.ts).
export const LENS_MIN_SCORE = 0.45;

// The first `max` UTF-16 units of `text`, without splitting a surrogate pair.
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

// Shape an expert's retrieval by its lens. The brief is always the first search, as-is,
// so the question's core passages stay candidates (and `retrieve` falls back to it).
// Each information need, and the persona's opening, adds a search of its own. Those
// searches carry no copy of the brief: it would dominate their embeddings and pull back
// the passages the brief search already found, rather than the evidence it misses.
// The persona is searched even when there are needs, because the Facilitator writes
// needs for evidence the shared documents don't obviously cover, while the persona
// carries the lens itself.
// Two rankings follow: `rerank` scores every candidate against the brief read through
// the lens (the brief-framed core), and `lens` scores the lens searches' hits against the
// perspective alone (the expert's own slots).
// A blank brief retrieves nothing, as a blank plain-string query does.
export function lensQuery(
  brief: string,
  expert: Pick<Expert, "displayName" | "systemPrompt" | "informationNeeds">
): RetrievalQuery {
  brief = brief.trim();
  if (!brief) return { searches: [], rerank: "" };
  const needs = (expert.informationNeeds ?? [])
    .filter((n): n is string => typeof n === "string")
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, MAX_LENS_SEARCHES);
  const persona = clip(expert.systemPrompt.trim(), PERSONA_LENS_CHARS);
  const needList = needs.map((n) => `- ${n}`).join("\n");
  const briefLens =
    needs.length > 0
      ? `Evidence wanted:\n${needList}`
      : persona
        ? `Their perspective:\n${persona}`
        : "";
  const lensParts = [
    persona ? `Their perspective:\n${persona}` : "",
    needs.length > 0 ? `Evidence they want:\n${needList}` : "",
  ].filter(Boolean);
  return {
    searches: [brief, ...needs, ...(persona ? [persona] : [])],
    rerank: briefLens
      ? `${brief}\n\nFind the passages that matter most to ${expert.displayName}.\n${briefLens}`
      : brief,
    lens:
      lensParts.length > 0
        ? `Passages that give ${expert.displayName} evidence for their perspective.\n${lensParts.join("\n")}`
        : "",
    label: expert.displayName,
  };
}

// Merge several ranked candidate lists round-robin (each list's best, then each list's
// second, ...), dropping repeats, up to `limit`. Interleaving rather than sorting by
// score keeps one query's high similarities from crowding the others out of the pool.
function interleave(lists: RetrievedChunk[][], limit: number): RetrievedChunk[] {
  const pool: RetrievedChunk[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let rank = 0; rank < longest && pool.length < limit; rank++) {
    for (const list of lists) {
      const hit = list[rank];
      if (!hit || seen.has(hit.chunk.id)) continue;
      seen.add(hit.chunk.id);
      pool.push(hit);
      if (pool.length >= limit) break;
    }
  }
  return pool;
}

// Rerank `pool` against `query`, returning every candidate best first with the
// reranker's score.
async function rankPool(
  voyageKey: string,
  query: string,
  pool: RetrievedChunk[]
): Promise<RetrievedChunk[]> {
  const ranked = await rerank(
    voyageKey,
    query,
    pool.map((c) => c.chunk.text),
    pool.length
  );
  return ranked
    .map((r) => ({ chunk: pool[r.index].chunk, score: r.relevanceScore }))
    .sort((a, b) => b.score - a.score);
}

type Conflict = "already chosen" | "duplicate";

// Why `hit` can't join `chosen`: the same chunk, or a passage of the same document
// whose text contains it or is contained in it (an overlap tail, a repeated row).
function conflict(chosen: RetrievedChunk[], hit: RetrievedChunk): Conflict | null {
  const text = hit.chunk.text.trim();
  for (const c of chosen) {
    if (c.chunk.id === hit.chunk.id) return "already chosen";
    if (c.chunk.docId !== hit.chunk.docId) continue;
    const other = c.chunk.text.trim();
    if (other.includes(text) || text.includes(other)) return "duplicate";
  }
  return null;
}

function logRow(hit: RetrievedChunk, status: string) {
  return {
    score: Math.round(hit.score * 1000) / 1000,
    doc: hit.chunk.docName,
    chunk: hit.chunk.index,
    text: hit.chunk.text.trim().slice(0, 80),
    status,
  };
}

// Retrieve the k chunks most relevant to the query: embed each search text, over-
// retrieve candidates by cosine similarity and merge them, then rerank the pool with
// Voyage's cross-encoder. A plain string is searched and reranked as-is, down to k.
// With a lens, k − LENS_SLOTS slots are the brief rerank's best (the core), the lens
// slots are the lens searches' hits reranked against the lens alone and scoring at
// least LENS_MIN_SCORE, and any slot left over goes to the brief rerank's next best.
// No passage repeats another from the same document.
// A passage that is front matter (frontMatter.ts) is never returned, on any path, and
// the slot it ranked into stays empty and is not refilled, so an expert the corpus
// can't serve gets fewer sources, or none, in place of the next-best filler.
// Rerank failure degrades gracefully. Without the brief rerank, the core comes from the
// first search's cosine order; without the lens rerank, there are no lens slots, since
// the lens searches carry no copy of the brief and unranked hits could be off-topic.
// Without either, the result is the first search's cosine order.
export async function retrieve(
  voyageKey: string,
  query: string | RetrievalQuery,
  chunks: DocChunk[],
  k: number = DEFAULT_TOP_K
): Promise<RetrievedChunk[]> {
  const q: RetrievalQuery =
    typeof query === "string" ? { searches: [query], rerank: query } : query;
  const searches = q.searches.filter((t) => t.trim());
  if (chunks.length === 0 || searches.length === 0) return [];
  const embeddings = await embed(voyageKey, searches, "query");
  const poolSize = k * RERANK_OVERSAMPLE;
  const lists = embeddings.map((e) => search(e, chunks, poolSize));
  const candidates = interleave(lists, poolSize);

  const counts = chunkCounts(chunks);
  const kinds = new Map<string, FrontMatterKind | null>();
  const kindOf = ({ chunk }: RetrievedChunk) => {
    if (!kinds.has(chunk.id)) {
      const pos = { index: chunk.index, count: counts.get(chunk.docId) ?? 0 };
      kinds.set(chunk.id, frontMatterKind(chunk.text, pos));
    }
    return kinds.get(chunk.id) ?? null;
  };
  const frontMatterRow = (hit: RetrievedChunk) => logRow(hit, `front matter: ${kindOf(hit)}`);
  // For the paths that take a ranking's top k whole: the front matter in it goes, and
  // nothing moves up to replace it.
  const withoutFrontMatter = (hits: RetrievedChunk[]) => {
    const dropped = hits.filter((hit) => kindOf(hit));
    if (dropped.length > 0) {
      console.debug(`[symvene] retrieval for ${q.label ?? "query"}`, {
        frontMatter: dropped.map(frontMatterRow),
      });
    }
    return hits.filter((hit) => !kindOf(hit));
  };

  // With k or fewer candidates the reranker can't change membership, only order —
  // not worth a second API call.
  if (candidates.length <= k) return withoutFrontMatter(candidates);

  const lens = q.lens?.trim() ?? "";
  const lensPool = lens ? interleave(lists.slice(1), poolSize) : [];
  const lensSlots = lensPool.length > 0 ? Math.min(LENS_SLOTS, Math.floor(k / 2)) : 0;

  if (lensSlots === 0) {
    if (q.label) {
      console.debug(`[symvene] retrieval for ${q.label}`, {
        lensCandidates: !lens
          ? "no lens"
          : lensPool.length === 0
            ? "lens searches found nothing"
            : "k too small for lens slots",
      });
    }
    try {
      const ranked = await rerank(
        voyageKey,
        q.rerank,
        candidates.map((c) => c.chunk.text),
        k
      );
      return withoutFrontMatter(
        ranked.map((r) => ({
          chunk: candidates[r.index].chunk,
          score: r.relevanceScore,
        }))
      );
    } catch (err) {
      console.warn("Voyage rerank failed; falling back to cosine order", err);
      return withoutFrontMatter(lists[0].slice(0, k));
    }
  }

  const [briefRanked, lensRanked] = await Promise.allSettled([
    rankPool(voyageKey, q.rerank, candidates),
    rankPool(voyageKey, lens, lensPool),
  ]);
  if (briefRanked.status === "rejected" && lensRanked.status === "rejected") {
    console.warn(
      "Voyage rerank failed; falling back to cosine order",
      briefRanked.reason
    );
    return withoutFrontMatter(lists[0].slice(0, k));
  }
  if (briefRanked.status === "rejected") {
    console.warn(
      "Voyage rerank of the brief failed; its core falls back to cosine order",
      briefRanked.reason
    );
  }
  if (lensRanked.status === "rejected") {
    console.warn(
      "Voyage rerank of the lens failed; no lens slots this time",
      lensRanked.reason
    );
  }
  const briefOrder =
    briefRanked.status === "fulfilled" ? briefRanked.value : lists[0];
  const lensOrder = lensRanked.status === "fulfilled" ? lensRanked.value : [];

  const chosen: RetrievedChunk[] = [];
  const slotOf = new Map<string, string>();
  // Slots spoken for: the passages chosen, plus each slot a front-matter passage
  // ranked into and gave up. One passage gives up one slot, however often it ranks.
  let used = 0;
  const forfeited: RetrievedChunk[] = [];
  const forfeit = (hit: RetrievedChunk): boolean => {
    if (forfeited.some((f) => f.chunk.id === hit.chunk.id)) return false;
    forfeited.push(hit);
    used++;
    return true;
  };
  let next = 0;
  const fillFromBrief = (until: number, slot: string) => {
    while (used < until && next < briefOrder.length) {
      const hit = briefOrder[next++];
      if (kindOf(hit)) {
        forfeit(hit);
        continue;
      }
      if (conflict(chosen, hit)) continue;
      chosen.push(hit);
      used++;
      slotOf.set(hit.chunk.id, slot);
    }
  };

  fillFromBrief(k - lensSlots, "core");
  const lensLog = [];
  let taken = 0;
  for (const hit of lensOrder) {
    let status: string;
    if (hit.score < LENS_MIN_SCORE) status = "below floor";
    else if (taken >= lensSlots) status = "slots full";
    else if (kindOf(hit)) {
      if (forfeit(hit)) taken++;
      status = `front matter: ${kindOf(hit)}`;
    } else {
      const why = conflict(chosen, hit);
      if (why) status = why;
      else {
        chosen.push(hit);
        used++;
        slotOf.set(hit.chunk.id, "lens");
        taken++;
        status = "picked";
      }
    }
    lensLog.push(logRow(hit, status));
  }
  fillFromBrief(k, "backfill");

  console.debug(`[symvene] retrieval for ${q.label ?? "query"}`, {
    picked: chosen.map((hit) => logRow(hit, slotOf.get(hit.chunk.id) ?? "")),
    lensCandidates:
      lensRanked.status === "fulfilled" ? lensLog : "lens rerank failed",
    frontMatter: forfeited.map(frontMatterRow),
  });
  return chosen;
}
