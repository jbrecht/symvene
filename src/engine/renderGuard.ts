// Guards for rendering model-written specs. A spec is steerable by whatever the model read
// (uploaded documents included), so rendering one must never make the browser request a URL
// it names or run script it carries. These are the pure parts; the DOM-bound ones are in
// src/lib/vegaRender.ts and src/lib/svgGuard.ts.

type Json = Record<string, unknown>;

function isPlainObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// CSS functions that name a resource to load. No whitespace is allowed before the bracket in
// CSS, so a label such as "Brand image (2022)" doesn't match.
const CSS_RESOURCE_FN = /\b(?:url|image-set|image|src|cross-fade|element)\(/i;

// Parses a chart spec for vega-embed. Anything but an object is refused (vega-embed loads a
// string spec as a URL), and `usermeta` is deleted because its `embedOptions` override the
// options we embed with. Deleted in place, never copied: a copy by assignment would turn an
// own "__proto__" key into the prototype and bring an inherited `usermeta` back.
// A CSS url() anywhere in the spec is refused as well: Vega writes a mark's fill, stroke and
// cursor into the page as given, without asking the loader. The check runs on the re-serialised
// spec, so a JSON escape can't hide one; `renderChart` checks the rendered SVG for the rest.
export function prepareChartSpec(text: string): Json {
  const parsed: unknown = JSON.parse(text);
  if (!isPlainObject(parsed)) {
    throw new Error("A chart spec must be a JSON object.");
  }
  // `\\` in the serialised text is one literal backslash in a string value. In CSS a backslash
  // escapes whatever follows it, so `u\rl(` and `\75rl(` are both url(.
  const serialised = JSON.stringify(parsed);
  if (CSS_RESOURCE_FN.test(serialised) || serialised.includes("\\\\")) {
    throw new Error(
      "The spec contains a CSS url(), image function or escape. Charts can't load anything: " +
        "use plain color values for fill, stroke and cursor, and no backslashes."
    );
  }
  delete parsed.usermeta;
  delete parsed["__proto__"];
  return parsed;
}

// vega-embed `patch` function, run on the compiled Vega spec just before it is parsed, so it
// sees Vega-Lite and raw Vega specs alike. A signal's `bind` makes Vega build a form element
// from the spec's own attributes (event handlers included) or take over any element a
// selector names, so every binding goes. The compiled spec's config wins over the embed
// options, which is why the config is forced here.
export function stripChartBindings<T>(vgSpec: T): T {
  const strip = (node: unknown, inSignals: boolean): void => {
    if (Array.isArray(node)) {
      for (const item of node) strip(item, inSignals);
      return;
    }
    if (!isPlainObject(node)) return;
    if (inSignals) delete node.bind;
    for (const [key, value] of Object.entries(node)) {
      strip(value, key === "signals");
    }
  };
  strip(vgSpec, false);

  const root: unknown = vgSpec;
  if (isPlainObject(root)) {
    const config = isPlainObject(root.config) ? root.config : {};
    const events = isPlainObject(config.events) ? config.events : {};
    root.config = { ...config, events: { ...events, bind: "none", globalCursor: false } };
  }
  return vgSpec;
}

export interface OfflineLoader {
  // Shaped like vega-loader's Loader: every way to resolve or fetch a URI rejects.
  loader: {
    options: Record<string, never>;
    fileAccess: false;
    load: (uri: string) => Promise<never>;
    sanitize: (uri: string) => Promise<never>;
    http: (uri: string) => Promise<never>;
    file: (uri: string) => Promise<never>;
  };
  // Every URI the spec asked for, in order.
  blocked: string[];
}

// A Vega loader that loads nothing. `sanitize` must reject too: image marks and hrefs never
// call `load`. The rejection is a plain Error: vega's image loader reads a `url` property off
// a rejection and emits it as the image's href.
export function offlineLoader(): OfflineLoader {
  const blocked: string[] = [];
  const refuse = (uri: string): Promise<never> => {
    blocked.push(String(uri));
    return Promise.reject(new Error("Charts can't load external resources."));
  };
  return {
    loader: {
      options: {},
      fileAccess: false,
      load: refuse,
      sanitize: refuse,
      http: refuse,
      file: refuse,
    },
    blocked,
  };
}

// Everything a chart is embedded with, in one place so the on-screen and export renders can't
// drift: nothing the spec names is loaded, none of its bindings reach the page, and tooltips
// carry no image. `blocked` fills with every URI the spec asks the loader for.
export function chartEmbedOptions(renderer: "svg" | "canvas") {
  const { loader, blocked } = offlineLoader();
  return {
    options: {
      actions: false,
      renderer,
      theme: "dark",
      loader,
      patch: stripChartBindings,
      tooltip: { formatTooltip: plainTooltipHtml },
    } as const,
    blocked,
  };
}

// The error a chart render ends in when the spec asked for anything external; its message
// goes to the repair call, so it says what to change.
export function blockedResourceError(blocked: string[]): Error {
  const first = blocked[0] ?? "";
  const shown = first.length > 120 ? `${first.slice(0, 120)}…` : first;
  return new Error(
    `The spec references an external resource (${shown}). Charts can't load anything: ` +
      "put the data inline in data.values and remove image marks, URLs and links."
  );
}

const escapeHtml = (value: unknown): string =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// `formatTooltip` for vega-tooltip: its default layout (title, then a key/value table) without
// the `image` key, which the default turns into an <img src>. Returns HTML; every value is
// escaped here, so the result doesn't depend on the sanitizer the caller was configured with.
export function plainTooltipHtml(value: unknown): string {
  const cell = (v: unknown): string => {
    if (typeof v !== "object" || v === null) return escapeHtml(v);
    try {
      return escapeHtml(JSON.stringify(v));
    } catch {
      return "[Object]"; // circular, e.g. a raw Vega tooltip bound to a scenegraph item
    }
  };

  if (Array.isArray(value)) return `[${value.map(cell).join(", ")}]`;
  if (!isPlainObject(value)) return escapeHtml(value);

  let html = "";
  if (value.title) html += `<h2>${cell(value.title)}</h2>`;
  const rows = Object.entries(value).filter(
    ([key, v]) => key !== "title" && key !== "image" && v !== undefined
  );
  if (rows.length > 0) {
    html += "<table>";
    for (const [key, v] of rows) {
      html += `<tr><td class="key">${escapeHtml(key)}</td><td class="value">${cell(v)}</td></tr>`;
    }
    html += "</table>";
  }
  return html || "{}";
}

// Mermaid syntax that can name a URL, set CSS, emit HTML or override config. Mermaid renders
// in the live page, so a spec using any of it is refused before render. It is a first filter
// and can't be the guarantee: Mermaid has many diagram grammars, and anything this misses is
// requested during render, before the SVG check runs. The Content-Security-Policy is what
// stops that request.
const STATEMENT = "(?:^|[;\\n])\\s*"; // Mermaid's sequence lexer treats `;` as a newline
const MERMAID_REFUSED: [RegExp, string][] = [
  [/%%\{/, "a %%{ }%% directive"],
  [/^\s*---/, "YAML front matter"],
  [/@\{/, "an @{ } shape or edge block"],
  // `\]` closes a trapezoid; any other escape could spell a URL or a CSS function, or be
  // dropped from a URL when Mermaid cleans it.
  [/\\(?!\])/, "a backslash escape"],
  // The characters Mermaid's URL cleaner removes (control characters, U+2000 to U+200D, the
  // byte-order mark), so a URL can't be written around them. Tab and line breaks stay: the
  // source needs them, and they can't sit inside the JSON that carries a URL.
  [
    // eslint-disable-next-line no-control-regex -- control characters are what this refuses
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2000-\u200D\uFEFF]/,
    "a control, zero-width or special-width space character (use plain spaces)",
  ],
  // Mermaid decodes these in a URL before using it, so `%2F%2Fhost` is `//host`. The one
  // exemption is a `%%` that begins a line: a comment, which Mermaid deletes.
  [/(?<!^\s*%)%[0-9a-f]{2}/im, "a percent escape"],
  [/\$\$/, "$$ math"],
  // A sequence actor's properties carry an icon URL, and details reads an element of the page
  // by id. The lexer takes the keyword at any word boundary, wherever a statement can begin
  // and in several spellings (`properties.A:`, `wrap:` before the JSON), so the word with a
  // colon later on its line is refused anywhere. The cost is a label such as
  // "More details here: cost"; the message says how to reword it.
  [
    /\b(?:properties|links|details)\b\s*[^:;\n]+:/i,
    'the word "properties", "links" or "details" with a colon later on the same line, which ' +
      "Mermaid can read as a statement that loads an image (reword the label or drop the colon)",
  ],
  [new RegExp(`${STATEMENT}link\\s+[^:;\\n]+:[^;\\n]*@`, "i"), "a link statement"],
  [new RegExp(`${STATEMENT}click\\s+\\S+\\s+(?:href\\b|call\\b|["'])`, "i"), "a click statement"],
  // Every tag but <br>, which Mermaid turns into a line break. A tag can't have a space after
  // its "<", so "cost < a threshold" passes.
  [/<(?!br\s*\/?>)\/?[a-z!?]/i, "an HTML tag"],
  [/\b(?:https?|ftp|wss?|file):|\/\//i, "a URL"],
  [new RegExp(`${CSS_RESOURCE_FN.source}|@import`, "i"), "a CSS url() or @import"],
];

// Mermaid's config for model-written diagrams: no HTML labels, label HTML stripped of every
// attribute that loads, and `secure` listing Mermaid's own locked keys plus the ones a
// directive could use to inject CSS or HTML. `dompurifyConfig` replaces Mermaid's default
// (FORBID_TAGS: ["style"]), so that entry is kept.
export function mermaidConfig() {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    dompurifyConfig: {
      FORBID_TAGS: ["style"],
      FORBID_ATTR: [
        "src",
        "srcset",
        "poster",
        "background",
        "href",
        "xlink:href",
        "action",
        "formaction",
        "style",
      ],
    },
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "suppressErrorRendering",
      "maxEdges",
      "htmlLabels",
      "themeCSS",
      "fontFamily",
      "altFontFamily",
      "dompurifyConfig",
    ],
    theme: "dark",
    suppressErrorRendering: true, // else a failed render leaves its error graphic in <body>
  } as const;
}

// Returns what's wrong with a Mermaid source, worded for the repair call, or null when it
// may be rendered.
export function mermaidSpecProblem(text: string): string | null {
  const source = text.replace(/\r\n?/g, "\n"); // as Mermaid reads it
  // ...and as it lexes it: comment lines are deleted first, which can join a keyword to an
  // actor written two lines below it. Both forms are tested, since the directive and percent
  // rules are written against the source as given.
  const lexed = source.replace(/^\s*%%(?!\{)[^\n]+\n?/gm, "");
  for (const [pattern, what] of MERMAID_REFUSED) {
    if (pattern.test(source) || pattern.test(lexed)) {
      return (
        `The diagram source contains ${what}. Diagrams can't load anything or change ` +
        "configuration: use plain nodes, edges and labels only, with no URLs, images, links, " +
        "HTML tags other than <br/>, directives or front matter."
      );
    }
  }
  return null;
}

// True for a reference that stays inside the document: a fragment or an inline data: URI.
// `pageUrl` is the page's own URL without its hash: Vega's SVG renderer writes a gradient as
// url(<page URL>#gradient_0), which is that same document and nothing else.
export function isInternalRef(ref: string, pageUrl?: string): boolean {
  const value = ref.trim().replace(/^["']|["']$/g, "").trim();
  if (value === "" || value.startsWith("#") || /^data:/i.test(value)) return true;
  return !!pageUrl && value.startsWith(`${pageUrl}#`);
}

// True when CSS text (a style attribute, a <style> body, a presentation attribute) could make
// a request: an @import, a url() that isn't internal, or any other function that names a
// resource. Backslashes are refused outright, since a CSS escape can spell `url(` without
// those characters.
export function cssLoadsExternal(css: string, pageUrl?: string): boolean {
  if (/@import/i.test(css) || css.includes("\\")) return true;
  for (const match of css.matchAll(/\burl\(([^)]*)\)/gi)) {
    if (!isInternalRef(match[1], pageUrl)) return true;
  }
  return CSS_RESOURCE_FN.test(css.replace(/\burl\(/gi, "("));
}

const REF_ATTRIBUTES = new Set(["href", "xlink:href", "src", "poster", "background", "data", "action", "formaction"]);
const LOADING_TAGS = new Set(["script", "iframe", "object", "embed", "link", "video", "audio", "source", "base", "meta"]);

// What one element of a rendered SVG has that points outside the document or could run, or
// null. The DOM walk that feeds it is in src/lib/svgGuard.ts. `aria-*` and `data-*` values are
// text for people and scripts, never fetched, and may quote anything from the chart's data.
export function svgElementProblem(
  tag: string,
  attributes: readonly (readonly [name: string, value: string])[],
  text: string,
  pageUrl?: string
): string | null {
  const name = tag.toLowerCase();
  if (LOADING_TAGS.has(name)) return `a <${name}> element`;
  if (name === "style" && cssLoadsExternal(text, pageUrl)) return "a stylesheet that loads a URL";
  for (const [rawName, value] of attributes) {
    const attr = rawName.toLowerCase();
    if (attr.startsWith("on")) return `an ${attr} handler`;
    if (attr.startsWith("aria-") || attr.startsWith("data-")) continue;
    // A list of URLs, so its first entry says nothing about the rest; nothing here needs one.
    if (attr === "srcset" && value.trim()) return "a srcset attribute";
    if (REF_ATTRIBUTES.has(attr)) {
      if (!isInternalRef(value, pageUrl)) return `a ${attr} pointing outside the document`;
    } else if (cssLoadsExternal(value, pageUrl)) {
      return `a ${attr} attribute that loads a URL`;
    }
  }
  return null;
}
