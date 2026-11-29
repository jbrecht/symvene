import { describe, expect, it } from "vitest";
import { toMarkdown, transcriptFilename, type TranscriptInput } from "./transcript";
import { ROUND_TITLES } from "./roundtable";
import type { DocChunk } from "./retrieval";
import type { Expert } from "./types";

const expert = (id: string, displayName: string): Expert => ({
  id,
  displayName,
  model: "m",
  systemPrompt: "",
});

const sourceChunk = (docName: string, text: string): DocChunk => ({
  id: `${docName}#0`,
  docId: docName,
  docName,
  index: 0,
  text,
  embedding: new Float32Array(1),
});

const base: TranscriptInput = {
  brief: "  Should we adopt four-day weeks?  ",
  experts: [expert("a", "ALICE (Economist)"), expert("b", "BOB (Manager)")],
  rounds: [
    [
      { expertId: "a", displayName: "ALICE (Economist)", round: 1, content: " Yes. \n" },
      { expertId: "b", displayName: "BOB (Manager)", round: 1, content: "No." },
    ],
  ],
  synthesis: "Pilot it.",
};

describe("toMarkdown", () => {
  it("renders the brief, panel, rounds, synthesis and footer in order", () => {
    expect(toMarkdown(base)).toBe(
      [
        "# symvene debate",
        "",
        "## Brief",
        "",
        "Should we adopt four-day weeks?",
        "",
        "## Panel",
        "",
        "- ALICE (Economist)",
        "- BOB (Manager)",
        "",
        `## Round 1 — ${ROUND_TITLES[0]}`,
        "",
        "### ALICE (Economist)",
        "",
        "Yes.",
        "",
        "### BOB (Manager)",
        "",
        "No.",
        "",
        "## Synthesis",
        "",
        "Pilot it.",
        "",
        "---",
        "",
        "_Generated with symvene_",
      ].join("\n")
    );
  });

  it("adds the grounding note under the brief", () => {
    const md = toMarkdown({ ...base, grounding: "Grounded in 3 passages." });
    expect(md).toContain("Should we adopt four-day weeks?\n\n_Grounded in 3 passages._\n\n## Panel");
  });

  it("omits the panel and synthesis sections when they are empty", () => {
    const md = toMarkdown({ ...base, experts: [], synthesis: "  " });
    expect(md).not.toContain("## Panel");
    expect(md).not.toContain("## Synthesis");
  });

  it("titles rounds beyond ROUND_TITLES by number", () => {
    const rounds = Array.from({ length: ROUND_TITLES.length + 1 }, () => []);
    const n = ROUND_TITLES.length + 1;
    expect(toMarkdown({ ...base, rounds })).toContain(`## Round ${n} — Round ${n}`);
  });

  it("embeds Mermaid as a mermaid fence and Vega-Lite as an image or a json fence", () => {
    const md = toMarkdown({
      ...base,
      visuals: [
        { type: "mermaid", title: "Flow", caption: "How it works", spec: " graph TD; A-->B \n" },
        { type: "vega_lite", title: "Chart", caption: "", spec: "{}", image: "data:image/png;base64,AAA" },
        { type: "vega_lite", title: "", caption: "Raw", spec: '{"mark":"bar"}' },
      ],
    });
    expect(md).toContain("## Visuals\n\n### Flow\n\n```mermaid\ngraph TD; A-->B\n```\n\n_How it works_\n");
    expect(md).toContain("### Chart\n\n![Chart](data:image/png;base64,AAA)\n");
    expect(md).toContain('```json\n{"mark":"bar"}\n```\n\n_Raw_\n');
  });

  it("falls back to the caption, then 'chart', for a Vega-Lite image's alt text", () => {
    const md = toMarkdown({
      ...base,
      visuals: [
        { type: "vega_lite", title: "", caption: "Wages", spec: "{}", image: "data:a" },
        { type: "vega_lite", title: "", caption: "", spec: "{}", image: "data:b" },
      ],
    });
    expect(md).toContain("![Wages](data:a)");
    expect(md).toContain("![chart](data:b)");
  });

  it("appends each grounded expert's numbered sources, quoting every line", () => {
    const md = toMarkdown({
      ...base,
      sources: {
        a: [
          { chunk: sourceChunk("report.pdf", "Line one\nLine two"), score: 0.9 },
          { chunk: sourceChunk("notes.md", "Other"), score: 0.8 },
        ],
        b: [],
      },
    });
    const appendix = md.slice(md.indexOf("## Source material"));
    expect(appendix).toContain(
      "### ALICE (Economist)\n\n<details>\n<summary>Source 1 — report.pdf</summary>\n\n> Line one\n> Line two\n\n</details>\n"
    );
    expect(appendix).toContain("<summary>Source 2 — notes.md</summary>");
    expect(appendix).not.toContain("### BOB (Manager)");
  });

  it("leaves out the source appendix when no expert was grounded", () => {
    expect(toMarkdown({ ...base, sources: { a: [], b: [] } })).not.toContain("## Source material");
  });
});

describe("transcriptFilename", () => {
  it("slugifies the brief", () => {
    expect(transcriptFilename("  Should we adopt 4-day weeks? ")).toBe(
      "symvene-should-we-adopt-4-day-weeks.md"
    );
  });

  it("falls back to 'debate' when the brief has no usable characters", () => {
    expect(transcriptFilename("")).toBe("symvene-debate.md");
    expect(transcriptFilename("?!…")).toBe("symvene-debate.md");
  });

  it("truncates a long brief at a word boundary, at most 50 characters", () => {
    const name = transcriptFilename(
      "Why do American students lag behind peers in mathematics and science"
    );
    const slug = name.slice("symvene-".length, -".md".length);
    expect(slug.length).toBeLessThanOrEqual(50);
    expect(slug).toBe("why-do-american-students-lag-behind-peers-in");
  });

  it("keeps a slug of exactly 50 characters whole", () => {
    const brief = `${"a".repeat(24)} ${"b".repeat(25)}`;
    expect(transcriptFilename(brief)).toBe(`symvene-${"a".repeat(24)}-${"b".repeat(25)}.md`);
  });

  it("hard-cuts a single word longer than 50 characters", () => {
    expect(transcriptFilename("a".repeat(60))).toBe(`symvene-${"a".repeat(50)}.md`);
  });
});
