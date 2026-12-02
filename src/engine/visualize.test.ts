import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  applyRepair,
  generateVisualizations,
  onRenderFailure,
  parseRepairedSpec,
  repairVisualization,
  tryRepair,
  type RepairableVisualization,
  type Visualization,
} from "./visualize";
import { MODELS } from "./types";

const viz: Visualization = {
  type: "mermaid",
  title: "Where they agree",
  caption: "Agreement map",
  spec: "graph TD\n  A-->",
};

describe("onRenderFailure", () => {
  it("asks for a repair on the first failure and marks it pending", () => {
    const { next, repair } = onRenderFailure(viz);
    expect(repair).toBe(true);
    expect(next).toEqual({ ...viz, repair: "pending" });
  });

  it("marks a repaired visual that fails again as failed, without another repair", () => {
    const { next, repair } = onRenderFailure({ ...viz, repair: "repaired" });
    expect(repair).toBe(false);
    expect(next.repair).toBe("failed");
  });

  it.each(["pending", "failed"] as const)("never retries a %s visual", (status) => {
    const v: RepairableVisualization = { ...viz, repair: status };
    const { next, repair } = onRenderFailure(v);
    expect(repair).toBe(false);
    expect(next).toBe(v);
  });
});

describe("applyRepair", () => {
  it("swaps in the repaired spec", () => {
    const v = applyRepair({ ...viz, repair: "pending" }, "graph TD\n  A-->B");
    expect(v).toEqual({ ...viz, spec: "graph TD\n  A-->B", repair: "repaired" });
  });

  it("keeps the original spec and marks failed when there's no repair", () => {
    const v = applyRepair({ ...viz, repair: "pending" }, null);
    expect(v).toEqual({ ...viz, repair: "failed" });
  });
});

describe("parseRepairedSpec", () => {
  it("returns the trimmed spec", () => {
    expect(parseRepairedSpec({ spec: "  graph TD\n  A-->B \n" }, viz.spec)).toBe(
      "graph TD\n  A-->B"
    );
  });

  it.each([
    ["mermaid", "```mermaid\ngraph TD\n  A-->B\n```"],
    ["json", '```json\n{"mark": "bar"}\n```'],
    ["unlabelled", "```\ngraph TD\n  A-->B\n```"],
    ["vega-lite", '```vega-lite\n{"mark": "bar"}\n```'],
    ["space-after-label", "```mermaid \ngraph TD\n  A-->B\n```"],
  ])("unwraps a %s code fence", (_label, spec) => {
    const inner = spec.split("\n").slice(1, -1).join("\n");
    expect(parseRepairedSpec({ spec }, viz.spec)).toBe(inner);
  });

  it("unwraps a fence whose closing backticks follow the last line directly", () => {
    expect(parseRepairedSpec({ spec: "```mermaid\ngraph TD\n  A-->B```" }, viz.spec)).toBe(
      "graph TD\n  A-->B"
    );
  });

  it("unwraps a fence with CRLF line endings", () => {
    expect(parseRepairedSpec({ spec: "```mermaid\r\ngraph TD\r\n  A-->B\r\n```" }, viz.spec)).toBe(
      "graph TD\r\n  A-->B"
    );
  });

  it("treats a fenced copy of the original as unchanged", () => {
    expect(parseRepairedSpec({ spec: "```mermaid\n" + viz.spec + "\n```" }, viz.spec)).toBeNull();
  });

  it.each([
    ["no input", undefined],
    ["a non-object", "graph TD"],
    ["no spec", {}],
    ["a non-string spec", { spec: 3 }],
    ["a blank spec", { spec: "   " }],
    ["the unchanged spec", { spec: ` ${viz.spec} ` }],
  ])("returns null for %s", (_label, input) => {
    expect(parseRepairedSpec(input, viz.spec)).toBeNull();
  });
});

// A stand-in for the Anthropic client: records each stream() call and answers with `content`.
function fakeClient(content: unknown[]) {
  const stream = vi.fn(() => ({
    finalMessage: async () => ({ content }),
  }));
  return { client: { messages: { stream } } as unknown as Anthropic, stream };
}

describe("repairVisualization", () => {
  it("makes one forced-tool call with the spec and the render error", async () => {
    const { client, stream } = fakeClient([
      { type: "tool_use", id: "t1", name: "repair_visualization", input: { spec: "graph TD\n  A-->B" } },
    ]);
    const spec = await repairVisualization(client, viz, "Parse error on line 2");

    expect(spec).toBe("graph TD\n  A-->B");
    expect(stream).toHaveBeenCalledTimes(1);
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.model).toBe(MODELS.synthesis);
    expect(params.tool_choice).toEqual({ type: "tool", name: "repair_visualization" });
    expect(params.tools?.map((t) => t.name)).toEqual(["repair_visualization"]);
    const prompt = params.messages[0].content as string;
    expect(prompt).toContain(viz.spec);
    expect(prompt).toContain("Parse error on line 2");
    expect(prompt).toContain("Mermaid");
    expect(prompt).toContain(`Title: ${viz.title}`);
    expect(prompt).toContain(`Caption: ${viz.caption}`);
  });

  it("names Vega-Lite for a chart", async () => {
    const { client, stream } = fakeClient([]);
    await repairVisualization(client, { ...viz, type: "vega_lite", spec: "{" }, "Unexpected end of JSON");
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.messages[0].content as string).toContain("Vega-Lite");
  });

  it("says so when the renderer gave no message", async () => {
    const { client, stream } = fakeClient([]);
    await repairVisualization(client, viz, "");
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.messages[0].content as string).toContain("(no message)");
  });

  it("rejects when the API call fails", async () => {
    const stream = vi.fn(() => ({
      finalMessage: () => Promise.reject(new Error("401 invalid x-api-key")),
    }));
    const client = { messages: { stream } } as unknown as Anthropic;
    await expect(repairVisualization(client, viz, "err")).rejects.toThrow("401");
  });

  it("returns null when the model makes no tool call", async () => {
    const { client } = fakeClient([{ type: "text", text: "Sorry" }]);
    expect(await repairVisualization(client, viz, "err")).toBeNull();
  });
});

describe("tryRepair", () => {
  it("turns a failed API call into null, so applyRepair marks the visual failed", async () => {
    const stream = vi.fn(() => ({
      finalMessage: () => Promise.reject(new Error("401 invalid x-api-key")),
    }));
    const client = { messages: { stream } } as unknown as Anthropic;
    const spec = await tryRepair(client, viz, "err");
    expect(spec).toBeNull();
    expect(applyRepair({ ...viz, repair: "pending" }, spec)).toEqual({ ...viz, repair: "failed" });
  });

  it("passes a repaired spec through", async () => {
    const { client } = fakeClient([
      { type: "tool_use", id: "t1", name: "repair_visualization", input: { spec: "graph TD\n  A-->B" } },
    ]);
    expect(await tryRepair(client, viz, "err")).toBe("graph TD\n  A-->B");
  });
});

describe("generateVisualizations", () => {
  it("sends the interview and forbids charting an expert's unsourced numbers", async () => {
    const { client, stream } = fakeClient([]);
    await generateVisualizations(client, {
      brief: "brief",
      interview: "User: Twelve schools.",
      experts: [],
      rounds: [],
      synthesis: "Summary.",
    });
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.messages[0].content as string).toContain("INTERVIEW:\nUser: Twelve schools.");
    expect(params.system as string).toMatch(/without citing a source is that expert's claim, not real data: never chart it/);
  });

  it("forbids diagramming a persona's own stories as fact", async () => {
    const { client, stream } = fakeClient([]);
    await generateVisualizations(client, {
      brief: "brief",
      interview: "",
      experts: [],
      rounds: [],
      synthesis: "Summary.",
    });
    const params = (stream.mock.calls[0] as unknown[])[0] as Anthropic.MessageCreateParams;
    expect(params.system as string).toMatch(/A diagram shows arguments, not events: an argument in it is credited to the expert who made it/);
    expect(params.system as string).toMatch(/never draw a persona's own stories or "experience" .* as events or fact/);
  });
});
