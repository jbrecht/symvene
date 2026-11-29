## Repo context
A client-side, bring-your-own-key app: the user pastes an Anthropic API key, a Facilitator agent interviews them and proposes a panel of 2–5 conflicting expert personas, the experts debate over several rounds, and a synthesis closes it. Optional RAG: shared and per-expert documents, embedded with a second (Voyage) key and stored in IndexedDB. Saved panels persist in IndexedDB too. There are no automated tests at any tier and no test runner.

## What to check
- Coverage is zero by construction, so judge which journeys are only covered by manual use, and name the cheapest test that would pin each risky one (pure engine functions such as `chunkText`, `scopedChunks`, `search`, `toMarkdown` and `normalizeExperts` need no browser).
- Keys: missing, invalid, revoked mid-debate, a Voyage key absent while documents exist.
- Streaming: a turn or synthesis that errors part-way, the user navigating away mid-stream, double-start of a run (`RoundtableView`'s `started` ref).
- Corpus: scanned PDFs with no text, empty or huge files, per-expert docs after the panel is regenerated, IndexedDB unavailable (private mode).
- Model output that breaks the contract: an empty or malformed `propose_panel` / `propose_visualizations` tool call, `[Source N]` citing a source that doesn't exist.

## Defaults
- Base branch: `origin/main`.
- No test or coverage command. The only automated checks are `npm run build` (typecheck + bundle) and `npm run lint`.
