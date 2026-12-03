# symvene

Assemble a panel of AI experts and have them debate your question.

symvene generalizes a pattern proven in a bespoke tool ("math-talk"): instead of
asking one model a question, you convene a panel of **two to five expert personas**
who debate it across multiple rounds, then a neutral synthesis distils the discussion
into actionable recommendations. The tension between distinct, deliberately-conflicting
perspectives produces better answers than any single response.

## Design choices

- **Client-side only.** No backend. Your keys and your data stay in your browser, and
  each key goes only to its own API. Your question, the interview, the debate, the names
  of your source documents and passages from them are sent to the Anthropic API
  directly. If you add source documents, they are embedded with Voyage AI: the
  documents' text, your question, and each expert's name, evidence needs and the start
  of its persona (written from your interview answers, or by you) are sent to Voyage to
  search and rank passages.
  <!-- The in-app notice in src/components/DocUploader.tsx says the same: change both. -->
- **Bring your own credentials.** Paste an Anthropic key, and optionally a Voyage AI key
  for source documents; both are stored in `localStorage` on your machine.
- **App-first**, with the debate engine kept as framework-agnostic modules under
  `src/engine/` so it can be extracted as a library later.

## Stack

Vite + React + TypeScript + Tailwind v4, `@anthropic-ai/sdk` (browser mode).
Sonnet for the facilitator + synthesis, Haiku for expert turns.

## Run

```bash
npm install
npm run dev
```

Open the local URL, paste an Anthropic key, and convene a panel.

## Roadmap

The plan lives in GitHub: the [symvene Roadmap](https://github.com/users/jbrecht/projects/12)
Project, with goals as [milestones](https://github.com/jbrecht/symvene/milestones).

## Layout

```
src/
├── engine/           # framework-agnostic debate engine
│   ├── types.ts        # Expert, ExpertResponse, RoundtableSession, MODELS
│   ├── client.ts       # browser Anthropic client + key validation
│   ├── roundtable.ts   # multi-round orchestration with streaming callbacks
│   ├── synthesizer.ts  # roster-aware synthesis
│   └── facilitator.ts  # interviews the user, designs a conflicting panel
├── components/       # React UI
├── lib/storage.ts    # localStorage key handling
└── App.tsx           # screen flow
```
