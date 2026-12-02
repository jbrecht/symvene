## Repo context
A client-side, bring-your-own-key app with no backend. The user's Anthropic key (and optional Voyage key) lives in `localStorage` and must never leave the browser except in requests to the API it belongs to. That is the main risk; the second is model output and uploaded documents, both untrusted, rendered into the page.

## Files to read
- `src/lib/storage.ts` and `src/engine/client.ts`: where keys are stored and used.
- `src/engine/voyage.ts`: the only raw `fetch` calls.

## Stack cautions
- `dangerouslyAllowBrowser: true` is a deliberate product decision (no backend), not a finding by itself.
- For Anthropic SDK behavior (headers, base URL, retries), load `claude-api` rather than recalling.

## What to check
**Key exfiltration (the big one)**
- Any new network destination: a `fetch`, an SDK `baseURL`, an analytics or error-reporting script, a CDN font or script, an image or link URL built from model output. A key reaching anything but `api.anthropic.com` or Voyage's API is Critical.
- Keys in logs, error messages shown to the user, exported transcripts, saved panels, IndexedDB, or URLs.
- New dependencies that phone home or load remote code.

**Untrusted content rendered into the page**
- Model output and document text reach the DOM through `react-markdown` (`src/components/Markdown.tsx`), Mermaid (`src/components/MermaidDiagram.tsx`, rendered with `securityLevel: "strict"` and shown as a `data:` `<img>`) and Vega-Lite specs (`src/lib/vegaRender.ts`, the only `vega-embed` call), behind the guards in `src/engine/renderGuard.ts` and the Content-Security-Policy in `src/lib/csp.ts`. Flag raw HTML being enabled (`rehype-raw`, `allowDangerousHtml`), `securityLevel` loosened, Vega specs able to load remote data or run expressions that reach the page, and `javascript:` URLs in rendered links. Any XSS here can read the key from `localStorage`.
- Prompt injection from uploaded documents or retrieved chunks steering the model into emitting such payloads.

## Skills to load
`claude-api`: any change to how the app calls Claude.

## Defaults
- Base branch: `origin/main`.
- Skip `dist/` and `package-lock.json`.
