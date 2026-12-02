// The Content-Security-Policy vite.config.ts puts in index.html. It backs up the render guards
// (src/engine/renderGuard.ts): model output that names a URL or carries a handler gets nowhere
// even if a renderer lets it through. A new host the app must reach has to be added here.
export const API_HOSTS = ["https://api.anthropic.com", "https://api.voyageai.com"] as const;

// What the page may load and connect to: itself, inline data: images and fonts (a Mermaid
// diagram is shown as a data: image), and the two APIs.
const LOADING = [
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'none'",
  `connect-src 'self' ${API_HOSTS.join(" ")}`,
  "object-src 'none'",
  "frame-src 'none'",
];

// The build gets the whole policy. 'unsafe-eval' is for Vega, which compiles chart
// expressions with Function(); 'unsafe-inline' styles are for Vega, Mermaid and React. There is
// no 'unsafe-inline' for scripts, so an injected handler can't run.
// The dev server gets the loading directives only: its React preamble is an inline script and
// its styles are injected, so script-src, style-src and default-src would break it.
export function contentSecurityPolicy(mode: "build" | "dev"): string {
  if (mode === "dev") return LOADING.join("; ");
  return [
    "default-src 'none'",
    "script-src 'self' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    ...LOADING,
    "worker-src 'self'",
    "manifest-src 'self'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}
