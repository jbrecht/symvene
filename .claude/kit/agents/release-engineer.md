## Repo context
A client-side React 19 + TypeScript 6 + Vite 8 app with no backend. Source is in `src/` (`engine/`, `components/`, `lib/`). Vitest unit tests (`npm test`) cover the engine's pure functions, plus `src/components/Markdown.test.tsx`, `src/lib/*.test.ts` and `src/test/renderers.test.ts`; there are no other component tests and no end-to-end tests.

## What to check
- Tests are colocated: `src/engine/<module>.test.ts` tests `src/engine/<module>.ts`. `src/test/setup.test.ts` checks that `src/engine/client.ts` and `src/engine/voyage.ts` hit the `fetch` stub in `src/test/setup.ts`, so it covers a change to either client or the stub. Apart from `src/components/Markdown.test.tsx` and `src/lib/{csp,vegaRender,svgGuard}.test.ts`, nothing under `src/components/`, `src/lib/` or `src/App.tsx` has tests; say so in the report rather than reporting them as skipped.
- There is no CI and no deploy pipeline in the repo: the local gate is the only check before merge.

## Defaults
- Base branch: `origin/main`.
- Gate: `npm run build` (which runs `tsc -b`, the typecheck, then `vite build`), `npm run lint` and `npm test` (`vitest run`, the whole suite; it takes about a second). All three must pass. That is the whole gate.
- Nothing runs after you.

## Worktrees
A fresh worktree has no `node_modules`: run `npm ci` first. There is no database or other local service. The dev server's port range is 3600–3699 (`~/dev/claude-kit/conventions/ports.md`); the main checkout still uses Vite's default 5173.
