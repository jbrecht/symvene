import { describe, expect, it } from "vitest";
import {
  exportVisuals,
  openFenceCloser,
  toMarkdown,
  transcriptFilename,
  type TranscriptInput,
} from "./transcript";
import { applyRepair, type RepairableVisualization } from "./visualize";
import { ROUND_TITLES, STOP_NOTES } from "./roundtable";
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
  it("marks a cut-off turn, and only that turn", () => {
    const md = toMarkdown({
      ...base,
      rounds: [[{ ...base.rounds[0][0], content: "It's Table 1 on", stopReason: "length" }, base.rounds[0][1]]],
    });
    expect(md).toContain(
      [
        "### ALICE (Economist)",
        "",
        "It's Table 1 on",
        "",
        `_[${STOP_NOTES.length}]_`,
        "",
        "### BOB (Manager)",
        "",
        "No.",
        "",
      ].join("\n")
    );
    expect(md.split(STOP_NOTES.length)).toHaveLength(2);
  });

  it("marks a turn the model stopped part-way with the refusal note, not the length one", () => {
    const md = toMarkdown({
      ...base,
      rounds: [[{ ...base.rounds[0][0], content: "Half a", stopReason: "refusal" }, base.rounds[0][1]]],
    });
    expect(md).toContain(`Half a\n\n_[${STOP_NOTES.refusal}]_\n\n### BOB`);
    expect(md).not.toContain(STOP_NOTES.length);
  });

  it("closes a code fence a turn that ended early left open, right after its text, before the note", () => {
    const md = toMarkdown({
      ...base,
      rounds: [
        [{ ...base.rounds[0][0], content: "- point\n  ~~~~\n  foo", stopReason: "refusal" }, base.rounds[0][1]],
      ],
    });
    expect(md).toContain(`- point\n  ~~~~\n  foo\n  ~~~~\n\n_[${STOP_NOTES.refusal}]_\n\n### BOB`);
  });

  it("only cut-off turns get a closer (#29's scope; a complete turn is left as written)", () => {
    const md = toMarkdown({
      ...base,
      rounds: [[{ ...base.rounds[0][0], content: "```\nfoo" }]],
    });
    expect(md).toContain("```\nfoo\n\n## Synthesis");
  });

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

  it("marks a synthesis cut off at the length limit, after its text", () => {
    const md = toMarkdown({ ...base, synthesis: "Pilot it and", synthesisStop: "length" });
    expect(md).toContain(`## Synthesis\n\nPilot it and\n\n_[${STOP_NOTES.length}]_\n\n`);
    expect(md.split(STOP_NOTES.length)).toHaveLength(2);
  });

  it("closes a code fence a synthesis that ended early left open, before the note", () => {
    const md = toMarkdown({ ...base, synthesis: "Try:\n```\nfoo", synthesisStop: "length" });
    expect(md).toContain(`## Synthesis\n\nTry:\n\`\`\`\nfoo\n\`\`\`\n\n_[${STOP_NOTES.length}]_\n\n`);
  });

  it("keeps the synthesis heading and note when the synthesis stopped before any text", () => {
    const md = toMarkdown({ ...base, synthesis: "", synthesisStop: "refusal" });
    expect(md).toContain(`## Synthesis\n\n_[${STOP_NOTES.refusal}]_\n\n`);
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

describe("openFenceCloser", () => {
  it.each([
    ["a backtick fence", "Consider:\n```ts\nfoo", "```"],
    ["a tilde fence", "~~~\nfoo", "~~~"],
    ["a four-backtick fence", "````\nfoo\n```\nbar", "````"],
    ["a tilde line inside a backtick fence", "```\n~~~\nfoo", "```"],
    ["a fence in a list item, keeping its indent", "- point\n  ```\n  foo", "  ```"],
    ["a fence after a line-start inline ```x```", "```x``` here\n```\nfoo", "```"],
    ["a fence holding a line that looks like an opener", "```\n```js\nfoo", "```"],
    ["a fence holding an over-indented fence line", "```\nfoo\n    ```\nbar", "```"],
  ])("closes %s", (_label, text, closer) => {
    expect(openFenceCloser(text)).toBe(closer);
  });

  it.each([
    ["no fence", "Plain text."],
    ["a closed fence", "```\nfoo\n```\nAnd so"],
    ["a closed tilde fence with a longer closer", "~~~\nfoo\n~~~~~\nAnd so"],
    ["inline code with three backticks", "Use ```x``` here"],
  ])("returns null for %s", (_label, text) => {
    expect(openFenceCloser(text)).toBeNull();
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

describe("exportVisuals", () => {
  const broken: RepairableVisualization = {
    type: "mermaid",
    title: "Agreement",
    caption: "Where they agree",
    spec: "graph TD\n  A-->",
    repair: "pending",
  };

  it("exports a repaired visual's repaired spec, not the original", async () => {
    const repaired = applyRepair(broken, "graph TD\n  A-->B");
    const [v] = await exportVisuals([repaired], async () => null);
    expect(v).toEqual({
      type: "mermaid",
      title: "Agreement",
      caption: "Where they agree",
      spec: "graph TD\n  A-->B",
    });
    expect(toMarkdown({ ...base, visuals: [v] })).toContain("```mermaid\ngraph TD\n  A-->B\n```");
  });

  it("renders a repaired visual's spec when given the visuals directly, as Copy does", () => {
    const md = toMarkdown({ ...base, visuals: [applyRepair(broken, "graph TD\n  A-->B")] });
    expect(md).toContain("```mermaid\ngraph TD\n  A-->B\n```");
    expect(md).not.toContain("graph TD\n  A-->\n");
  });

  it("rasterises the repaired Vega-Lite spec", async () => {
    const chart = applyRepair({ ...broken, type: "vega_lite", spec: "{" }, '{"mark":"bar"}');
    const seen: string[] = [];
    const [v] = await exportVisuals([chart], async (spec) => {
      seen.push(spec);
      return "data:image/png;base64,AAA";
    });
    expect(seen).toEqual(['{"mark":"bar"}']);
    expect(v.image).toBe("data:image/png;base64,AAA");
  });

  it("leaves Mermaid unrasterised and falls back to the spec when a chart won't rasterise", async () => {
    const seen: string[] = [];
    const items: RepairableVisualization[] = [
      { ...broken, repair: undefined },
      { type: "vega_lite", title: "", caption: "", spec: "{}" },
    ];
    const out = await exportVisuals(items, async (spec) => {
      seen.push(spec);
      return null;
    });
    expect(seen).toEqual(["{}"]);
    expect(out.map((v) => v.image)).toEqual([undefined, undefined]);
  });
});
