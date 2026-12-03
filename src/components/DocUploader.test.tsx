import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocUploader } from "./DocUploader";
import { PanelReview } from "./PanelReview";
import type { Expert } from "../engine/types";

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const NOTICE = [
  "Voyage AI gets the documents",
  "written from your interview answers, or by you",
  "Anthropic gets document names and passages from them",
];
const noop = () => {};

describe("DocUploader's notice of where documents go", () => {
  it("is in the uploader itself", () => {
    const page = text(
      renderToStaticMarkup(<DocUploader voyageKey="pa-test" onIngested={noop} />),
    );
    for (const line of NOTICE) expect(page).toContain(line);
  });

  it("shows on every expert card of the panel screen", () => {
    const experts: Expert[] = ["a", "b"].map((id) => ({
      id,
      displayName: `Expert ${id}`,
      model: "m",
      systemPrompt: "p",
    }));
    const page = text(
      renderToStaticMarkup(
        <PanelReview
          experts={experts}
          onExpertsChange={noop}
          voyageKey="pa-test"
          expertDocs={[]}
          onExpertDocIngested={async () => {}}
          onRemoveDoc={noop}
          onStart={noop}
        />,
      ),
    );
    for (const line of NOTICE) expect(page.split(line).length - 1).toBe(experts.length);
  });
});
