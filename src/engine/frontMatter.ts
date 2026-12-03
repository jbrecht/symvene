// Spots the passages of a document that say nothing about its subject: a table of
// contents, a reference list, a cover page, an "about this guide" page. A title or a
// citation restates the topic, so a reranker scores these as high as real evidence and
// no score floor separates them (#36); only the text does. Pure: no network, no DOM.
//
// PDF text arrives as one long line per page (pdf.ts), and a long page is cut into
// windows that can start mid-word (chunk.ts), so the signals count patterns across the
// whole chunk and never rely on a heading or on line breaks alone.
import type { DocChunk } from "./retrieval";

export type FrontMatterKind = "contents" | "references" | "cover" | "about";

// Where a chunk sits in its document. Without it only a table of contents or a
// reference list can be recognised: a cover or an "about" page is known by its place.
export interface ChunkPosition {
  index: number;
  count: number; // chunks in the whole document
}

// Every threshold below is a starting point, to be tuned against the debug line
// `retrieve` prints for each dropped passage.

// "Introduction . . . . . 5" or "Introduction.......5": a dot leader and a page number
// (a whole number: "7,412" after a leader is a figure in a table).
const DOT_LEADER = /(?:(?:\.\s?){4,}|…{2,}|(?:·\s?){4,})\s*\d{1,4}\b(?![.,]\d)/g;
const MIN_LEADERS = 4;
// A contents chunk ends in its entries. chunkText carries a page's last 150 characters
// into the next chunk, so a short page after the contents opens with a few leaders and
// then runs on as prose: that much text after the last leader makes it body.
const CONTENTS_MAX_TRAILING = 300;
// A contents page with no leaders (lost in extraction, or never there): its heading, in
// the case a heading is set in, then mostly page numbers. A later window of such a page
// has no heading and is missed. Lines ending in numbers are not a signal on their own: a
// table or a timeline sorted upward looks the same.
const CONTENTS_HEADING = /^\W*(?:Table of Contents|TABLE OF CONTENTS|Contents|CONTENTS)\b(?!\s+of\b)/;
const PAGE_NUMBER = /(?<![\d.,])\b\d{1,3}\b(?![.,]\d|%)/g;
const MIN_HEADED_NUMBERS = 8;

// "Surname, A. B." as a bibliography writes an author; in-text citations don't.
const AUTHOR = /\b\p{Lu}[\p{L}'’-]+,\s+(?!U\.S\.|D\.C\.)(?:\p{Lu}\.\s?){1,3}/gu;
const YEAR = /\b(?:19|20)\d{2}[a-z]?\b/g;
const PAREN_YEAR = /\((?:19|20)\d{2}[a-z]?\)/g;
const LINK = /\bhttps?:\/\/\S+|\bdoi:\s?\S+/gi;
const MIN_AUTHORS = 5;
const MIN_YEARS = 4;
const MIN_LINKS = 4;
const MIN_LINKED_YEARS = 4;

// A document shorter than this has no front matter worth guessing at by position.
const MIN_DOC_CHUNKS = 8;
// The opening chunks where an "about" page can sit.
const FRONT_ZONE_CHUNKS = 4;
const FRONT_ZONE_SHARE = 0.05;

const SENTENCE_BREAK = /[\p{Ll}\d)][.!?]["”’)]?\s+\p{Lu}/gu;
// A cover is short and has almost no running prose; an abstract on a first page has
// plenty. With a publishing mark that is enough. Without one it must look like a bare
// title: shorter still, no sentence break, no list, hardly a number.
const COVER_MAX_SENTENCE_BREAKS = 1;
const COVER_MAX_CHARS = 600;
const TITLE_MAX_CHARS = 300;
const TITLE_MAX_NUMBERS = 3;
const NUMBER = /\d+(?:[.,]\d+)*/g;
const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s/m;
const PUBLISHING_MARK =
  /©|\bISBN\b|\bISSN\b|all rights reserved|suggested citation|\bU\.S\. Department of\b|\bContract No\b|\bNCEE \d{4}/i;

// What an "about" page says of its own document. Each alone turns up in body text (an
// abstract's disclaimer, "the review was prepared by..."), so a page needs two of them.
// "Acknowledgments" counts only in the case a heading is set in, so the word in a
// sentence ("with acknowledgements to...") doesn't.
const ABOUT_PHRASES = [
  /\b[Aa]bout [Tt]his (?:[Pp]ractice )?(?:[Gg]uide|[Rr]eport|[Pp]ublication|[Dd]ocument)\b|\bABOUT THIS\b/,
  /\b[Ss]uggested [Cc]itation\b|\bSUGGESTED CITATION\b/,
  /\b(?:opinions|views)(?: and positions)? expressed (?:in|herein|here|are)\b/,
  /\b(?:report|guide|document|publication|paper) was prepared (?:for|by|under)\b/,
  /\b[Aa]ll [Rr]ights [Rr]eserved\b|\bALL RIGHTS RESERVED\b/,
  /\bAcknowledge?ments\b|\bACKNOWLEDGE?MENTS\b/,
  /\bpublishes practice guides\b/,
];
const MIN_ABOUT_PHRASES = 2;

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

function isContents(text: string): boolean {
  const leaders = [...text.matchAll(DOT_LEADER)];
  const last = leaders.at(-1);
  if (last && leaders.length >= MIN_LEADERS) {
    return text.length - (last.index + last[0].length) < CONTENTS_MAX_TRAILING;
  }
  return CONTENTS_HEADING.test(text) && count(text, PAGE_NUMBER) >= MIN_HEADED_NUMBERS;
}

function isReferences(text: string): boolean {
  if (count(text, AUTHOR) >= MIN_AUTHORS && count(text, YEAR) >= MIN_YEARS) return true;
  return count(text, LINK) >= MIN_LINKS && count(text, PAREN_YEAR) >= MIN_LINKED_YEARS;
}

function isCover(text: string, pos: ChunkPosition): boolean {
  if (pos.index !== 0 || pos.count < MIN_DOC_CHUNKS) return false;
  const length = text.trim().length;
  const breaks = count(text, SENTENCE_BREAK);
  if (length === 0 || length >= COVER_MAX_CHARS || breaks > COVER_MAX_SENTENCE_BREAKS) {
    return false;
  }
  if (PUBLISHING_MARK.test(text)) return true;
  return (
    length < TITLE_MAX_CHARS &&
    breaks === 0 &&
    count(text, NUMBER) <= TITLE_MAX_NUMBERS &&
    !LIST_LINE.test(text)
  );
}

function isAbout(text: string, pos: ChunkPosition): boolean {
  if (pos.count < MIN_DOC_CHUNKS) return false;
  const zone = Math.max(FRONT_ZONE_CHUNKS, Math.ceil(pos.count * FRONT_ZONE_SHARE));
  if (pos.index >= zone) return false;
  return ABOUT_PHRASES.filter((p) => p.test(text)).length >= MIN_ABOUT_PHRASES;
}

// The kind of front or back matter a chunk is, or null for anything that could be
// body text. Errs toward null: a wrongly kept page costs a slot, a wrongly dropped
// one costs evidence. Known to miss: a cover packed into one chunk with the body page
// after it, a later window of a leaderless contents page, and reference lists that
// don't write authors as "Surname, A." (MLA, Vancouver). Known to take too much: a
// short page packed into one chunk with a reference list or an about page goes with
// it, and so does a paragraph that lists four linked, dated sources.
export function frontMatterKind(text: string, pos?: ChunkPosition): FrontMatterKind | null {
  if (isContents(text)) return "contents";
  if (isReferences(text)) return "references";
  if (pos && isCover(text, pos)) return "cover";
  if (pos && isAbout(text, pos)) return "about";
  return null;
}

// How many chunks each document has, from the chunks themselves (highest index + 1),
// so corpora saved before this existed need no migration. Pass whole documents.
export function chunkCounts(chunks: DocChunk[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of chunks) {
    counts.set(c.docId, Math.max(counts.get(c.docId) ?? 0, c.index + 1));
  }
  return counts;
}
