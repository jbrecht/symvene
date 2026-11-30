// RAG orchestration: turn a raw document into embedded chunks, and retrieve the
// most relevant chunks for a query. Framework-agnostic — the Voyage key is passed in
// by the caller; persistence and UI live elsewhere.
import { chunkText } from "./chunk";
import { embed, rerank } from "./voyage";
import { search } from "./retrieval";
import type { DocChunk, DocKind, RagDoc, RetrievedChunk } from "./retrieval";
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
// on its own) and the one text the reranker scores the merged candidates against.
export interface RetrievalQuery {
  searches: string[];
  rerank: string;
}

// How much of an expert's persona stands in for its lens when it has no information
// needs (an expert the user added by hand).
const PERSONA_LENS_CHARS = 600;

// The Facilitator asks for 1-4 needs; more would crowd the brief search out of the pool.
const MAX_LENS_SEARCHES = 4;

// The first `max` UTF-16 units of `text`, without splitting a surrogate pair.
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

// Shape an expert's retrieval by its lens. The brief is always the first search, as-is,
// so the question's core passages stay candidates (and `retrieve` falls back to it).
// Each information need (or, without any, the persona) adds a search of its own. Those
// searches carry no copy of the brief: it would dominate their embeddings and pull back
// the passages the brief search already found, rather than the evidence it misses. The
// reranker then scores every candidate against the brief read through the expert's lens,
// which keeps relevance to the question and is what makes clashing lenses keep different
// passages.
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
  const lens =
    needs.length > 0
      ? `Evidence wanted:\n${needs.map((n) => `- ${n}`).join("\n")}`
      : persona
        ? `Their perspective:\n${persona}`
        : "";
  const lensSearches = needs.length > 0 ? needs : persona ? [persona] : [];
  return {
    searches: [brief, ...lensSearches],
    rerank: lens
      ? `${brief}\n\nFind the passages that matter most to ${expert.displayName}.\n${lens}`
      : brief,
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

// Retrieve the k chunks most relevant to the query: embed each search text, over-
// retrieve candidates by cosine similarity and merge them, then rerank the pool down
// to k with Voyage's cross-encoder. A plain string is searched and reranked as-is.
// Rerank failure degrades gracefully to the first search's cosine order: the lens
// searches carry no copy of the brief, so without the reranker to tie their hits back
// to the question they could inject off-topic passages.
export async function retrieve(
  voyageKey: string,
  query: string | RetrievalQuery,
  chunks: DocChunk[],
  k: number = DEFAULT_TOP_K
): Promise<RetrievedChunk[]> {
  const q = typeof query === "string" ? { searches: [query], rerank: query } : query;
  const searches = q.searches.filter((t) => t.trim());
  if (chunks.length === 0 || searches.length === 0) return [];
  const embeddings = await embed(voyageKey, searches, "query");
  const poolSize = k * RERANK_OVERSAMPLE;
  const lists = embeddings.map((e) => search(e, chunks, poolSize));
  const candidates = interleave(lists, poolSize);

  // With k or fewer candidates the reranker can't change membership, only order —
  // not worth a second API call.
  if (candidates.length <= k) return candidates;

  try {
    const ranked = await rerank(
      voyageKey,
      q.rerank,
      candidates.map((c) => c.chunk.text),
      k
    );
    return ranked.map((r) => ({
      chunk: candidates[r.index].chunk,
      score: r.relevanceScore,
    }));
  } catch (err) {
    console.warn("Voyage rerank failed; falling back to cosine order", err);
    return lists[0].slice(0, k);
  }
}
