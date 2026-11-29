## Repo context
A client-side, bring-your-own-key React 19 + TypeScript 6 + Vite 8 app with no backend. The browser calls the Anthropic API (and, optionally, Voyage for embeddings) directly with the user's own keys. `src/engine/` is the framework-agnostic engine; `src/components/` and `src/App.tsx` are the UI; `src/lib/` holds localStorage and IndexedDB persistence.

## Stack cautions
- Tailwind v4 through `@tailwindcss/vite`: there is no `tailwind.config.js`, configuration lives in `src/index.css` (`@plugin`, `@theme`). Don't suggest a config file.
- `@anthropic-ai/sdk` runs in browser mode (`dangerouslyAllowBrowser: true` in `src/engine/client.ts`) on purpose; that flag is not a finding by itself.
- For Anthropic SDK or model questions (streaming, tool use, model ids), load `claude-api` rather than recalling.

## What to check
- Nothing under `src/engine/` imports React or DOM/browser storage APIs.
- `pdfjs-dist`, `mermaid` and `vega-embed` stay dynamically imported. A static import pulls them into the initial bundle; `npm run build` lists the chunks.
- Model ids change only in `MODELS` (`src/engine/types.ts`); Voyage models only in `VOYAGE_MODEL` / `VOYAGE_RERANK_MODEL`.
- Round count and framing come from the parallel `ROUND_INSTRUCTIONS` / `ROUND_TITLES` arrays in `src/engine/roundtable.ts`; a change to one must keep them aligned.

## Docs
`CLAUDE.md`'s Architecture section describes every engine module and component. A change that adds, removes or changes the role of one must update it. The open work is the GitHub roadmap (`CLAUDE.md` › Roadmap), not a doc in the repo.

## Skills to load
`claude-api`: any change to how the app calls Claude.

## Defaults
- Base branch: `origin/main`.
- Skip `dist/` and `package-lock.json`.
- Fast checks: `npm run build` (runs `tsc -b`, then `vite build`), `npm run lint` and `npm test` (Vitest unit tests for the engine's pure functions).
