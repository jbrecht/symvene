## Repo context
A single-page React app styled with Tailwind v4 and a dark theme. The user is one person researching a question; the screens are key entry, compose (brief, expert count, source material, saved panels), the Facilitator interview, panel review (editable expert cards, per-expert documents), and the roundtable run (streamed turns, citations, synthesis, on-demand visuals, export).

## What to check
- Streaming states: an expert turn or synthesis mid-stream, waiting for the first token, and an error part-way.
- Long model output: wide tables, long code blocks, Mermaid diagrams and Vega charts at phone width.
- Panel sizes 2 and 5, empty and many documents per expert.

## Defaults
- Base branch: `origin/main`.
- Run `npm run dev -- --port <port> --strictPort` with a port from symvene's range, 3600–3699 (`~/dev/claude-kit/conventions/ports.md`). The main checkout's `npm run dev` may already hold Vite's default 5173. In a fresh worktree run `npm ci` first. Stop the server by its PID when done.
- Reaching anything past key entry needs a real Anthropic API key, and runs cost money. Ask the person for one, or review the key-entry screen and the states you can reach without one, and say what you couldn't see.
