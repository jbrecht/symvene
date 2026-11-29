## Repo context
A client-side React 19 + TypeScript 6 + Vite 8 app with no backend. Source is in `src/` (`engine/`, `components/`, `lib/`). There are no tests and no test runner.

## What to check
- No tests exist, so nothing maps source to tests. Say so in the report rather than reporting tests as skipped.
- There is no CI and no deploy pipeline in the repo: the local gate is the only check before merge.

## Defaults
- Base branch: `origin/main`.
- Gate: `npm run build` (which runs `tsc -b`, the typecheck, then `vite build`) and `npm run lint`. Both must pass. That is the whole gate.
- Nothing runs after you.

## Worktrees
A fresh worktree has no `node_modules`: run `npm ci` first. There is no database or other local service. The dev server's port range is 3600–3699 (`~/dev/claude-kit/conventions/ports.md`); the main checkout still uses Vite's default 5173.
