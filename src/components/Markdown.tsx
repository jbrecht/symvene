import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// `[Source N]` as the experts are instructed to cite (see roundtable.ts).
const CITATION = /\[Source (\d+)\]/g;
const CITE_HREF = /^#cite-(\d+)$/;
const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;
const ADDRESS = /^[^\s@/:?#]+@[^\s@/:?#]+$/;

// Renders model output (Facilitator messages, expert turns, synthesis) as Markdown instead
// of raw text.
// Styled with Tailwind's typography plugin, tuned compact for the dark theme.
// Images render as a note carrying their alt text, so nothing the text names is loaded.
// When `onCitation` is given, `[Source N]` mentions become clickable and report the
// cited source number; without it they stay plain text.
// Any other link opens in a new tab with its destination written after the label, unless
// the label is the destination.
export function Markdown({
  children,
  onCitation,
  className = "",
}: {
  children: string;
  onCitation?: (n: number) => void;
  className?: string;
}) {
  // Markdown-level rewrite: `[Source 3]` → `[Source 3](#cite-3)` so the citation
  // becomes a link node we can intercept below. Without onCitation it renders as-is.
  const source = onCitation ? children.replace(CITATION, "[Source $1](#cite-$1)") : children;

  return (
    <div
      className={`prose prose-sm prose-invert max-w-none leading-relaxed prose-headings:font-semibold prose-headings:text-white prose-headings:mt-3 prose-headings:mb-1 prose-p:my-2 prose-ul:my-2 prose-ol:my-2 prose-li:my-0.5 prose-strong:text-white prose-hr:my-3 prose-hr:border-neutral-800 prose-a:text-violet-400 ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Never an <img>: the browser would request whatever URL the text names. A marked
          // note stands in for it, so the alt text doesn't read as the expert's own words.
          img: ({ alt }) => (
            <span className="text-neutral-400 italic">
              [{alt ? `Image: ${alt}` : "Image not shown"}]
            </span>
          ),
          a({ href, children: label, node }) {
            const cite = onCitation && href?.match(CITE_HREF);
            if (cite) {
              const n = Number(cite[1]);
              return (
                <a
                  href={href}
                  title="Show this source"
                  className="cursor-pointer no-underline decoration-dotted underline-offset-2 hover:underline"
                  onClick={(e) => {
                    e.preventDefault();
                    onCitation(n);
                  }}
                >
                  {label}
                </a>
              );
            }
            // The model chose this destination, and a document can steer the model. Only an
            // absolute URL is a link, it opens in a new tab so the session in this one
            // survives, and the destination is shown so the label can't hide it.
            if (!href || !ABSOLUTE_URL.test(href)) return <>{label}</>;
            // An autolink's label is its destination already (`www.` gets http://, an address
            // gets mailto:). Only a label of plain text counts: anything nested in it could
            // change how the URL reads.
            const only = node?.children.length === 1 ? node.children[0] : undefined;
            const text = only?.type === "text" ? only.value : undefined;
            const labelIsUrl =
              text !== undefined &&
              (text === href ||
                (text.startsWith("www.") && href === `http://${text}`) ||
                (ADDRESS.test(text) && href === `mailto:${text}`));
            const empty = !node?.children.length;
            // `dir` isolates the URL, so a direction override earlier in the text can't
            // reverse how it reads.
            return (
              <>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  dir={labelIsUrl || empty ? "ltr" : undefined}
                  className="[overflow-wrap:anywhere]"
                >
                  {empty ? href : label}
                </a>
                {!labelIsUrl && !empty && (
                  <>
                    {" "}
                    <bdi dir="ltr" className="font-normal text-neutral-400 [overflow-wrap:anywhere]">
                      ({href})
                    </bdi>
                  </>
                )}
              </>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
