## Repo context
symvene is a client-side, bring-your-own-key web app for one person researching a question or decision. A Facilitator agent interviews them and designs a panel of 2–5 deliberately conflicting expert personas, who debate the question across rounds and end in a neutral synthesis.
Key user journeys:
- pasting an Anthropic key (and, optionally, a Voyage key for documents);
- the Facilitator interview, and reviewing or editing the proposed panel;
- grounding a debate in documents, shared or per-expert;
- running and reading a debate: streamed turns, clickable `[Source N]` citations, the synthesis;
- getting the result out: Visualize, the `.md` export, saving a panel to reuse on another question.

The product's value is the quality of the debate: experts who genuinely clash, claims grounded in the user's sources, a synthesis the user can act on. Weigh issues by how much they improve that, not by surface polish.

## Files to read
- `CLAUDE.md` › Architecture: what each engine module and component does.
- The prompts, which are where most product behavior lives: `src/engine/facilitator.ts`, `roundtable.ts`, `synthesizer.ts` and `visualize.ts`.
- `src/engine/types.ts` › `MODELS`: which model each role uses.

## What to check
- Settled decisions (don't re-propose):
  - No backend. Keys and data stay in the browser and go only to the Anthropic and Voyage APIs (John, 2026-06-04). An issue that needs a server is a decision for John, not a plan change.
  - Voyage for embeddings, as a second BYO key; PDF support; IndexedDB persistence (John, 2026-06-08).
  - Per-expert documents last only for the session, except inside a saved panel, whose expert ids are stable.
  - Visuals are curated by the model and never use fabricated data.
  - Later decisions are in the issues' `Decision (…)` lines.
- The Sharing goal conflicts with "no backend" until John decides how hosting works. Flag any Sharing issue that assumes a server.
- Where new issues come from: John's own live testing in the browser. There are no outside testers or a feedback channel.
- Every model call costs the user money on their own key. Note when an issue adds calls per debate or moves a call to a bigger model.

## Defaults
- Base branch: `origin/main`.
