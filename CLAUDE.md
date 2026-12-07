# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

symvene is a **client-side, bring-your-own-key web app**: the user pastes their own
Anthropic API key, and a panel of deliberately-conflicting AI expert personas debates
their question across multiple rounds, ending in a neutral synthesis. There is **no
backend** — the keys and all data stay in the browser. Each key goes only to its own API;
data goes to the Anthropic API directly, and to Voyage AI when the optional source-material
features are used (privacy is a deliberate selling point and removes key-storage liability).

It generalizes a pattern proven in a prior bespoke tool, "math-talk" (`~/dev/math-talk`,
the reference implementation), into a reusable product for any research/decision question.

## Commands

```bash
npm run dev      # Vite dev server
npm run build    # tsc -b (typecheck) then vite build — run this to verify a change compiles
npm run lint     # eslint .
npm test         # vitest run: unit tests, nearly all for the engine's pure functions
npm run preview  # serve the production build
```

The verification gate is `npm run build` (it typechecks via `tsc -b`, tests included,
before bundling), `npm run lint` and `npm test`. Tests are Vitest, colocated as
`src/engine/*.test.ts`, and cover only pure, browser-free functions. Six sit outside the
engine: `src/components/Markdown.test.tsx` renders `Markdown` to a string with
`react-dom/server` to check that no image is ever emitted,
`src/components/DocUploader.test.tsx` renders `DocUploader` and `PanelReview` the same way
to check that the uploader and every expert card show the Voyage and Anthropic notice, `src/lib/csp.test.ts` pins the
Content-Security-Policy and its Vite plugin, `src/lib/vegaRender.test.ts` pins what
`renderChart` hands a mocked `vega-embed`, `src/lib/svgGuard.test.ts` covers the string
helpers there, and `src/test/renderers.test.ts` reads the source
to check that `vega-embed`, `mermaid` and `react-markdown` are each imported in one file only
and that nothing writes an HTML string into the page. There are no other component tests and
no end-to-end tests: what the browser does with a chart, a diagram or the policy is checked by
hand. `src/test/setup.ts` stubs `fetch` to reject (before any test
file loads, and again before each test), so a test can never reach the Anthropic or Voyage
APIs; `src/test/setup.test.ts` checks that both clients hit the stub.

## Architecture

The codebase is split into a **framework-agnostic engine** (`src/engine/`) and a thin
**React UI** (`src/components/`, `src/App.tsx`). The engine is kept free of React on
purpose so it can be extracted as a standalone library later — do not import React or
DOM APIs into `src/engine/`.

### Engine (`src/engine/`)

- **`types.ts`** — core data shapes (`Expert`, `ExpertResponse`, `RoundtableSession`) and
  the `MODELS` map. `MODELS` is the single source of truth for which Claude model each
  role uses (facilitator/synthesis = Sonnet, expert turns = Haiku); change model ids here.
- **`client.ts`** — `makeClient(apiKey)` builds the browser Anthropic client (requires
  `dangerouslyAllowBrowser: true`); `validateKey` does a cheap ping to verify a pasted key.
- **`roundtable.ts`** — `runRoundtable()` orchestrates the debate. Experts respond
  **sequentially within a round** (each sees the prior speakers' turns this round), and
  the loop runs N rounds. **The number of rounds is just the length of the
  `ROUND_INSTRUCTIONS` array** — round count, per-round framing, and `ROUND_TITLES` are all
  driven by these parallel arrays. Each turn is streamed; progress is reported via the
  `RoundtableCallbacks` (`onPhase`/`onTurnStart`/`onText`/`onTurnEnd`). The optional
  `opts.sourcesFor(expertId)` returns a **per-expert** RAG block, injected into that expert's
  turns ahead of the transcript, with citing rules: `[Source N]` only from its own list and
  only right after a claim that passage states, its own reasoning left uncited.
  In what an expert reads, other experts' citations are labelled `[NAME's Source N]`
  (`labelCitations`, via `turnForPrompt`); its own turns keep plain `[Source N]`, and the
  synthesis and visualize transcript labels every citation. The on-screen turns and the
  export keep the plain form. A turn that ends early gets a `stopReason` (`stopReasonOf`:
  `"length"` for `stop_reason: "max_tokens"` at `EXPERT_MAX_TOKENS`, `"refusal"` when the
  model stops itself, `"error"` when `RoundtableView` sees its stream fail; `markTurnEnd`
  carries it into the UI's streamed rounds), and its note from `STOP_NOTES` follows it in the
  turn card, in the export, and in the transcript that later turns, the synthesis and the
  visualize pass read (`turnForPrompt`). `opts.interview` (the Facilitator interview, from
  `formatInterview()`; `""` when there was none) goes into every turn too, and every turn
  carries `FACTS_RULE`: facts about the user's own situation come only from the brief, the
  user's interview answers or a cited source, and gaps become hypotheticals or questions,
  never invented specifics; a fact about the user written into an expert's own persona counts
  only when the brief or the interview states it (a saved panel's persona may carry an old
  interview's facts). Experts also argue from their role's expertise, never from
  invented stories about their own workplace (only plainly hypothetical illustrations).
  `callExpert` appends `EVIDENCE_RULE` (no invented statistics or first-hand observations
  as evidence) to every persona's system prompt at run time, saved panels included.
- **`synthesizer.ts`** — `runSynthesis()` takes a completed session, builds a
  roster-aware prompt (it names the actual experts so it won't invent ones), and streams a
  ~400-word actionable summary, returned with a `stopReason` when it ended early (its
  `STOP_NOTES` note shows under it, in the export and in what the visualize pass reads). The
  transcript carries the brief and the interview, and the prompt treats an expert's unsourced
  specifics as that expert's claim, never as a finding, and a persona's own workplace stories
  as fiction, never as grounding.
- **`facilitator.ts`** — the Facilitator: a Sonnet agent that interviews the user, then
  calls a forced `propose_panel` tool to generate the `Expert[]` panel. `facilitatorTurn()`
  runs one streamed turn against the message history and returns **either** a clarifying
  `question` (stream it via `onText`) **or** the proposed `panel`. The conversation is a
  standard tool-use loop driven by the UI: the returned `assistant` message is appended to
  the history before the next turn. Panel size is bounded by `MIN_EXPERTS`/`MAX_EXPERTS`
  (2–5, default 3). `normalizeExperts()` assigns the expert model and de-dupes ids. The
  `propose_panel` tool also returns per-expert `informationNeeds` (descriptions of evidence
  each expert wants — *not* fabricated citations), surfaced on the review cards. An optional
  `corpusContext` (shared-doc names + brief-relevant passages, built by `FacilitatorView`) is
  injected into the system prompt so the panel design reflects the user's actual source
  material and `informationNeeds` don't re-request what's already provided. Personas get
  experience, not invented specifics, and are told never to invent facts about the user or
  argue from invented stories about their own workplace.
  `formatInterview(log)` renders the interview after the brief (skipping the brief and
  button-press lines) for the experts, the synthesis and the visuals pass.

#### RAG (client-side, optional — Phase 2)

The corpus is a flat list of embedded chunks; retrieval is brute-force cosine in-browser.
**Scope:** each chunk/doc carries an optional `expertId` — `undefined` ⇒ a shared "problem"
document every expert sees; a value ⇒ a document private to that one expert. `scopedChunks()`
returns an expert's view (its own ∪ shared). Shared docs persist in IndexedDB; **per-expert
docs are session-scoped (in-memory only)** because expert ids aren't stable across panels.
- **`voyage.ts`** — Voyage embeddings + reranker client (`embed(key, texts, "document"|"query")`,
  batched; `rerank(key, query, documents, topK)`; `validateVoyageKey`). Called directly from
  the browser — **Voyage returns permissive CORS**, so no backend is needed. `VOYAGE_MODEL` /
  `VOYAGE_RERANK_MODEL` are the single places to change the models. Needs a **second** BYO key
  (separate from the Anthropic key).
- **`chunk.ts`** — `chunkText()`: paragraph-boundary-aware packing toward ~1200 chars with
  ~150-char overlap; oversized paragraphs are hard-windowed.
- **`pdf.ts`** — `extractPdfText()` via `pdfjs-dist`. **Dynamically imported** from
  `SourcePanel` so pdfjs + its worker stay out of the initial bundle (separate `pdf-*.js`
  chunk). Worker URL comes from a Vite `?url` import. No OCR — scanned PDFs yield no text.
- **`retrieval.ts`** — `DocChunk`/`RagDoc` types (with `expertId` scope), `cosineSimilarity`,
  `search()` (top-k with a `minScore` floor), `scopedChunks()` (an expert's own ∪ shared),
  `formatSources()` (renders chunks into the prompt block).
- **`rag.ts`** — orchestration: `ingestDocument()` (chunk → embed → assemble, scoped by
  optional `expertId`), `lensQuery(brief, expert)` and `retrieve()`. `lensQuery` builds an
  expert's `RetrievalQuery`: the brief, plus one search per `informationNeeds` entry (up to 4)
  and one for the persona's opening, a rerank query framing the brief through that expert's
  lens, and a `lens` text (persona + needs, no brief). `retrieve()` takes a `RetrievalQuery` or
  a plain string: one batched embed of the searches → over-retrieve by cosine per search →
  round-robin merge into a `RERANK_OVERSAMPLE`×k pool. A plain string is reranked down to k.
  With lens slots, two reranks run in parallel: k − `LENS_SLOTS` slots are the brief rerank's
  best (a brief-framed core), the lens slots are the lens searches' hits reranked against the
  lens alone and scoring at least `LENS_MIN_SCORE` (set from one real corpus; unfilled slots go back to
  the brief rerank), and no passage contains, or is contained in, another from the same
  document (the partial overlap `chunkText` carries between neighbouring chunks remains).
  Rerank failure degrades: without the brief rerank the core uses the first search's cosine
  order; without the lens rerank there are no lens slots. A `console.debug` line per reranked
  expert shows the lens scores and picks, for calibrating the floor. `DEFAULT_TOP_K`.
  A passage `frontMatterKind()` flags is never returned, on any path (plain string, lens,
  every rerank fallback, too few candidates to rerank), and the slot it ranked into stays
  empty, so an expert the corpus can't serve gets fewer sources or none. One passage gives up
  one slot. The debug line lists each dropped passage with its kind (`frontMatter`).
- **`frontMatter.ts`** — `frontMatterKind(text, pos?)`: a heuristic over chunk text that names
  a table of contents, a reference list, a cover page or an "about this guide" page, else
  `null`. Rerank scores can't tell these from evidence (#36). A cover or an about page also
  needs the chunk's position (`chunkCounts()` derives each document's length from its chunks'
  indexes, so saved corpora need no migration) and a document of at least 8 chunks; an
  about page needs two boilerplate phrases. It errs toward `null` (its comment lists what it
  is known to miss); the thresholds are named constants, set from hand-written fixtures and
  still to be tuned on real documents.
- **`transcript.ts`** — `toMarkdown()` / `transcriptFilename()`: render a finished debate as a
  Markdown document (pure; the component does the file/clipboard side). `toMarkdown` optionally
  embeds generated visuals as ` ```mermaid `/` ```json ` blocks. `exportVisuals(items, toPng)`
  prepares them from their current (possibly repaired) specs, with the DOM-bound rasteriser
  passed in.
- **`visualize.ts`** — on-demand visualization pass: `generateVisualizations()` makes a Sonnet
  call with a **forced** `propose_visualizations` tool (same pattern as `facilitator.ts`) and
  returns `Visualization[]` (`type: "mermaid" | "vega_lite"`, `title`, `caption`, `spec` string).
  The model curates (empty array = nothing worth showing); slop guards forbid fabricated data,
  including an expert's unsourced numbers. Its transcript carries the interview.
  `repairVisualization()` is the one-shot repair for a spec that fails to render: a forced
  `repair_visualization` call with the spec + renderer error, returning a corrected spec or
  null; `tryRepair()` wraps it for the UI so an API error ends in `failed` instead of leaving
  the visual pending. `onRenderFailure()`/`applyRepair()` are the whole retry policy (repair
  on the first failure only; a repaired spec that fails again shows the inline error, no
  further retries).

- **`renderGuard.ts`** — the pure half of "rendering model output loads nothing and runs
  nothing". Specs and turn text are steerable by uploaded documents, so every renderer of
  model output must go through these: `prepareChartSpec()` (object specs only, `usermeta`
  deleted, no CSS `url()` anywhere), `chartEmbedOptions()` (everything a chart is embedded
  with: `offlineLoader()`, a Vega loader whose `load` and `sanitize` reject and record what
  was asked for; `stripChartBindings()` as the vega-embed `patch`, so no signal `bind` and
  bindings and the global cursor forced off in config; `plainTooltipHtml()`, vega-tooltip's
  layout without its `image` key), `mermaidSpecProblem()` (refuses Mermaid syntax that can
  name a URL, set CSS, emit HTML or override config; a first filter, not the guarantee),
  `mermaidConfig()` (what Mermaid is initialised with) and
  `svgElementProblem()`/`cssLoadsExternal()`/`isInternalRef()` (used on rendered SVG).

### UI (`src/`)

- **`App.tsx`** — top-level screen flow as a `Stage` union: no key → `KeyEntry`; key present
  → `compose` (brief + expert-count selector + saved-panels list) → `facilitate`
  (`FacilitatorView`) → `roundtable` (`RoundtableView`). Loading a saved panel jumps to the
  `review` stage (renders `<PanelReview>` directly) → `roundtable`. `App` owns the corpus,
  Voyage key, and saved panels, and handles save/use/delete.
- **`components/KeyEntry.tsx`** — key paste + live validation gate.
- **`components/FacilitatorView.tsx`** — drives the intake conversation (holds the
  `Anthropic.MessageParam[]` history in a ref, streams facilitator questions, collects user
  answers). Facilitator messages, streaming or finished, render through `Markdown`; the user's
  answers stay plain text. On a panel it calls `onResetExpertDocs` (drop prior per-expert
  docs) and renders `<PanelReview>` for the editable cards; starting the debate hands
  `onPanelReady` the panel and the interview (`formatInterview(log)`).
- **`components/PanelReview.tsx`** — the editable panel screen (presentational/controlled):
  per-expert displayName/persona edit, `informationNeeds`, a per-expert `DocUploader` + doc
  list, add/remove, `canStart` validation, and **Save panel**. Reused by both the Facilitator
  path (with `onRegenerate`) and the saved-panel load path (the `review` stage).
- **`components/SavedPanelsList.tsx`** — compact list of saved panels on the compose screen
  (Use / Delete; Use disabled until a brief is typed).
- **`components/RoundtableView.tsx`** — drives a run: **per-expert** retrieval (each expert
  retrieves from `scopedChunks` with `lensQuery(brief, expert)`), then calls `runRoundtable`
  (with `sourcesFor`) and `runSynthesis`, translating streaming callbacks into React state.
  Per-expert retrieval failure is non-fatal — only that expert runs ungrounded. `started` ref
  guards double-start. The `streaming` ref holds the turn whose stream hasn't ended, so a
  failed run marks that turn, or a partly streamed synthesis, `stopReason: "error"`.
- **`components/DocUploader.tsx`** — reusable file(.txt/.md/.pdf, lazy pdfjs) + paste
  ingestion, parameterised by an optional `expertId` scope; hands `(doc, chunks)` to its
  caller. It carries the one notice of what goes to Voyage and Anthropic (worded as the
  README's "Client-side only" bullet), so every place a document can be added shows it.
  Used by `SourcePanel` (shared) and `PanelReview` (per-expert).
- **`components/Markdown.tsx`** — renders model output (Facilitator messages, expert turns +
  synthesis) as Markdown via `react-markdown`/`remark-gfm`, styled with the Tailwind
  typography plugin. The model emits Markdown, so display goes through this rather than raw
  `whitespace-pre-wrap`. An image
  renders as a muted `[Image: <alt>]` note, never an `<img>` (the browser would request the
  URL). With the
  optional `onCitation` prop it linkifies `[Source N]` mentions into clickable citations;
  `RoundtableView`'s `TurnCard` uses this to reveal the cited chunk under the turn. Any
  other link is model-chosen: only an absolute URL stays a link, it opens in a new tab
  (`noopener noreferrer`) and its destination is written after the label, unless the label
  is the destination.
- **`components/Visuals.tsx` + `MermaidDiagram.tsx` + `VegaChart.tsx`** — render the on-demand
  visuals. `mermaid` (in `MermaidDiagram`) and `vega-embed` (in `lib/vegaRender.ts`) are
  **lazy-imported** (heavy; kept out of the initial bundle, like pdfjs). Neither may load
  anything a spec names (see `renderGuard.ts`). Charts render only through
  `lib/vegaRender.ts`. A diagram is refused
  before render if `mermaidSpecProblem()` objects, rendered with CSS, HTML-label and DOMPurify
  config locked, checked with `lib/svgGuard.ts`, and shown as an `<img>` with a `data:` SVG
  source, where the browser loads no external resource (so its labels aren't selectable
  text). Mermaid builds the diagram in the live page, so a URL the pre-render filter misses is
  requested during render; only the Content-Security-Policy stops that. A spec that asks for
  anything external fails like any bad spec, so the repair rewrites it. A bad spec reports
  its error via `onError`;
  `RoundtableView` repairs it once in place (so the export uses the repaired spec), and if that
  fails too it degrades to an inline error per item.
  `RoundtableView`'s done state has a **Visualize** button that runs `generateVisualizations`.
- **`components/SourcePanel.tsx`** — collapsible "source material" section on the compose
  screen: Voyage key gate, a shared-scope `DocUploader`, and the **shared** doc list.
- **`lib/vegaRender.ts`** — `renderChart()`, the only call to `vega-embed`: used by `VegaChart`
  (SVG, on screen) and `lib/vegaImage.ts` (canvas, PNG for export) with the same
  `chartEmbedOptions()`. Throws when the spec asked the loader for anything on its first
  render, or when the rendered SVG points outside itself.
- **`lib/svgGuard.ts`** — `svgExternalRef()` walks rendered SVG markup (in an inert `DOMParser`
  document) with `svgElementProblem()`; `svgViewBoxSize()` and `svgDataUri()` size a diagram
  and encode it as an image source.
- **`lib/csp.ts`** — `contentSecurityPolicy("build" | "dev")`, the policy string, and
  `API_HOSTS`, the only hosts in it.
- **`lib/storage.ts`** — `localStorage` keys (try/catch for private mode): the Anthropic key
  (`symvene.anthropic_key`) and the optional Voyage key (`symvene.voyage_key`).
- **`lib/ragStore.ts`** — IndexedDB persistence (`symvene-rag` DB, `docs` + `chunks` stores)
  so the corpus + its `Float32Array` embeddings survive reloads. `App` loads it on mount and
  holds the corpus in memory; the engine never touches storage.
- **`lib/panelStore.ts`** — IndexedDB persistence (separate `symvene-panels` DB) for saved
  panels. A `SavedPanel` is a frozen unit — `experts` + their per-expert `docs`/`chunks` — so
  its expert ids are stable, which is what makes per-expert corpus persistence safe here.

### Data flow

`KeyEntry` → key in `localStorage` → `App` collects a brief (and optionally **shared** source
docs via `SourcePanel`) → `FacilitatorView` interviews the user, proposes a panel with
per-expert `informationNeeds`, and lets the user attach **per-expert** docs → `RoundtableView`
retrieves grounding *per expert* (own ∪ shared chunks, with a lens-shaped query) and calls
`runRoundtable(client, brief, experts, callbacks, { sourcesFor, interview })` → streamed
`ExpertResponse[][]` → `runSynthesis(client, session)` → streamed synthesis string. `App` owns
the corpus + Voyage key; the engine never touches storage.

## Stack notes

- **Tailwind v4** via `@tailwindcss/vite` (no `tailwind.config.js`; configured in CSS).
- React 19, TypeScript ~6, Vite 8. ESM throughout (`"type": "module"`).
- `@anthropic-ai/sdk` in browser mode — all model calls use `client.messages.stream(...)`
  and consume the `"text"` event for incremental UI.
- **RAG deps:** `pdfjs-dist` (PDF text, lazy-loaded) and `idb` (IndexedDB wrapper). Voyage
  embeddings are called over raw `fetch` (no SDK).
- **Content-Security-Policy:** a plugin in `vite.config.ts` prepends a `<meta>` policy
  (`lib/csp.ts`) to `index.html`. Both modes allow images and fonts only from the app itself
  or `data:`, and connections only to itself, `api.anthropic.com` and `api.voyageai.com`. The
  build also denies everything else by default and runs no inline script (`'unsafe-eval'`
  stays, for Vega's expression compiler). The dev server gets the loading directives only,
  because Vite needs an inline script and injected styles there. A new host the app must reach
  goes in `API_HOSTS`; check script or style changes against the full policy with
  `npm run preview`, not `npm run dev`.
- **Markdown rendering:** `react-markdown` + `remark-gfm`, with `@tailwindcss/typography`
  (registered via `@plugin` in `index.css`) supplying the `prose` styles.

## Roadmap

The roadmap is GitHub issues, managed with the `kit:roadmap` skill. Each kind of decision lives in
exactly one place:
- **Labels** say what kind of work: `bug`/`enhancement` plus areas `facilitator`, `roundtable`,
  `rag`, `panels`, `visuals`, `export`, and a bug's severity (`severity: breaks`/`wrong`/`minor`):
  how bad, never when. Never priority.
- **Milestones** are goals worked through in order: Lens-shaped grounding → Dependable visuals →
  Sharing. No milestone means backlog.
- **Owner:** John, who sets Priority and milestones and approves new issues.
- **The "symvene Roadmap" Project** (https://github.com/users/jbrecht/projects/12) holds
  **Priority** (Now/Next/Later) and **Status** (Todo/In Progress/Done). Card order within a
  column is the sequence.
- **Blocked-by links** record real dependencies. Big issues split into sub-issues.
- **Why** a decision was made goes in the issue, as a "Decision (John, date)" line or a comment.

New work becomes an issue first (labels, milestone, Status Todo); John sets Priority.
Starting work on an issue: claim it (`roadmap.sh claim N` sets Status to In Progress), and
put `Fixes #N` in the PR (`Part of #N` while a criterion is deferred or can only be checked
after merge; `kit:do-issue` step 7 has the rule).
Change Priority or milestones only with John's approval.
