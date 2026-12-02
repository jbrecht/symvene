## Repo context
A client-side, bring-your-own-key app: the user pastes an Anthropic API key, a Facilitator agent interviews them and proposes a panel of 2–5 conflicting expert personas, the experts debate over several rounds, and a synthesis closes it. Optional RAG: shared and per-expert documents, embedded with a second (Voyage) key and stored in IndexedDB. Saved panels persist in IndexedDB too. The automated tests are Vitest unit tests (`npm test`), nearly all for the engine's pure functions; the five outside the engine are `src/components/Markdown.test.tsx` (renders to a string), `src/lib/csp.test.ts`, `src/lib/vegaRender.test.ts` (mocks `vega-embed`), `src/lib/svgGuard.test.ts` and `src/test/renderers.test.ts` (reads the source). There are no other component tests and no integration or end-to-end tests.

## What to check
- Unit tests cover `chunkText`, `cosineSimilarity`, `search`, `scopedChunks`, `formatSources`, `toMarkdown`, `transcriptFilename`, `normalizeExperts`, the visualization repair policy and the render guards (`src/engine/*.test.ts`). Everything else, the UI and every model call included, is covered only by manual use: judge which journeys that leaves at risk, and name the cheapest test that would pin each risky one. A pure function goes in a colocated `src/engine/<module>.test.ts`.
- `src/test/setup.ts` stubs `fetch` to reject, so no test reaches the Anthropic or Voyage APIs. A test that needs a model or embedding response mocks it; never propose one that calls a real API.
- Keys: missing, invalid, revoked mid-debate, a Voyage key absent while documents exist.
- Streaming: a turn or synthesis that errors part-way, the user navigating away mid-stream, double-start of a run (`RoundtableView`'s `started` ref).
- Corpus: scanned PDFs with no text, empty or huge files, per-expert docs after the panel is regenerated, IndexedDB unavailable (private mode).
- Model output that breaks the contract: an empty or malformed `propose_panel` / `propose_visualizations` tool call, `[Source N]` citing a source that doesn't exist.

## Defaults
- Base branch: `origin/main`.
- Test command: `npm test` (`vitest run`); one file: `npx vitest run src/engine/chunk.test.ts`. No coverage command. The other automated checks are `npm run build` (typecheck + bundle) and `npm run lint`.
