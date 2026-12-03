import { describe, expect, it } from "vitest";
import { chunkText } from "./chunk";
import { chunkCounts, frontMatterKind } from "./frontMatter";
import type { DocChunk } from "./retrieval";

// Fixtures are written in the shape extraction leaves them: a PDF page is one long
// line (pdf.ts), and a long page is cut into windows that can start mid-word. Short
// pages are packed into one chunk; "after chunkText" below covers that.
const COVER =
  "EDUCATOR’S PRACTICE GUIDE A set of recommendations to address challenges in classrooms and schools WHAT WORKS CLEARINGHOUSE™ Teaching Strategies for Improving Algebra Knowledge in Middle and High School Students NCEE 2015-4010 U.S. DEPARTMENT OF EDUCATION";

const ABOUT =
  "About this practice guide The Institute of Education Sciences (IES) publishes practice guides to provide educators with the best available evidence and expertise on current challenges in education. The What Works Clearinghouse develops practice guides in conjunction with an expert panel. This report was prepared for the National Center for Education Evaluation under Contract ED-IES-13-C-0010.";

const CONTENTS_LEADERS =
  "Table of Contents Introduction to the Teaching Strategies for Improving Algebra Knowledge Practice Guide . . . . . . . . 1 Recommendation 1. Use solved problems to engage students in analyzing algebraic reasoning and strategies . . . . . . 4 Recommendation 2. Teach students to utilize the structure of algebraic representations . . . . . 16 Recommendation 3. Teach students to intentionally choose from alternative algebraic strategies when solving problems . . . . 26 Glossary . . . . . . . . 37";

// A later window of the same page: no heading, and it starts mid-word.
const CONTENTS_WINDOW =
  "aic strategies when solving problems . . . . 26 Glossary . . . . . . . . 37 Appendix A. Postscript from the Institute of Education Sciences . . . . . 39 Appendix B. About the Authors . . . . . . 41 Appendix C. Disclosure of Potential Conflicts of Interest....... 44 Appendix D. Rationale for Evidence Ratings . . . . . 45";

const CONTENTS_HEADED =
  "Contents Foreword 3 Executive summary 5 Reader's guide 17 What students know and can do 21 Equity in education 45 Trends in performance 61 Resilience 79 Annex A 101";

const CONTENTS_LINES = [
  "Contents",
  "Foreword 3",
  "Executive summary 5",
  "1. What students know 21",
  "2. Equity in education 45",
  "3. Trends in performance 61",
  "Annex A. Technical notes 101",
].join("\n");

const REFERENCES =
  "References Booth, J. L., Lange, K. E., Koedinger, K. R., & Newton, K. J. (2013). Using example problems to improve student learning in algebra. Learning and Instruction, 25, 24–34. Carroll, W. M. (1994). Using worked examples as an instructional support in the algebra classroom. Journal of Educational Psychology, 86(3), 360–367. Hutchinson, N. L. (1993). Effects of cognitive strategy instruction on algebra problem solving of adolescents with learning disabilities. Learning Disability Quarterly, 16(1), 34–63. Star, J. R., & Rittle-Johnson, B. (2008). Flexibility in problem solving: The case of equation solving. Learning and Instruction, 18(6), 565–579.";

const REFERENCES_WINDOW =
  "ton, K. J. (2013). Using example problems to improve student learning in algebra. Learning and Instruction, 25, 24–34. Carroll, W. M. (1994). Using worked examples as an instructional support. Journal of Educational Psychology, 86(3), 360–367. Hutchinson, N. L. (1993). Effects of cognitive strategy instruction. Learning Disability Quarterly, 16(1), 34–63. Star, J. R., & Rittle-Johnson, B. (2008). Flexibility in problem solving. Learning and Instruction, 18(6), 565–579. Tarr, J. E. (2008). The impact of middle-grades curricula.";

const REFERENCES_LINKED =
  "OECD (2023), PISA 2022 Results (Volume I): The State of Learning and Equity in Education, PISA, OECD Publishing, Paris, https://doi.org/10.1787/53f23881-en. OECD (2019), PISA 2018 Results (Volume II): Where All Students Can Succeed, PISA, OECD Publishing, Paris, https://doi.org/10.1787/b5fd1b8f-en. OECD (2016), Equations and Inequalities: Making Mathematics Accessible to All, PISA, OECD Publishing, Paris, https://doi.org/10.1787/9789264258495-en. OECD (2013), PISA 2012 Results: Excellence through Equity (Volume II), PISA, OECD Publishing, Paris, https://doi.org/10.1787/9789264201132-en.";

const LONG_DOC = { index: 0, count: 60 };

describe("frontMatterKind", () => {
  it("recognises a table of contents by its dot leaders, with or without its heading", () => {
    expect(frontMatterKind(CONTENTS_LEADERS)).toBe("contents");
    expect(frontMatterKind(CONTENTS_WINDOW)).toBe("contents");
  });

  it("recognises a contents page that lost its leaders in extraction", () => {
    expect(frontMatterKind(CONTENTS_HEADED)).toBe("contents");
  });

  it("recognises line-structured contents under their heading", () => {
    expect(frontMatterKind(CONTENTS_LINES)).toBe("contents");
  });

  it("recognises a reference list by its author entries, with or without its heading", () => {
    expect(frontMatterKind(REFERENCES)).toBe("references");
    expect(frontMatterKind(REFERENCES_WINDOW)).toBe("references");
  });

  it("recognises a reference list of linked institutional entries", () => {
    expect(frontMatterKind(REFERENCES_LINKED)).toBe("references");
  });

  it("recognises a cover page only as a long document's first chunk", () => {
    expect(frontMatterKind(COVER, LONG_DOC)).toBe("cover");
    expect(frontMatterKind(COVER, { index: 5, count: 60 })).toBeNull();
    expect(frontMatterKind(COVER, { index: 0, count: 3 })).toBeNull();
    expect(frontMatterKind(COVER)).toBeNull();
  });

  it("recognises a short title-only first chunk with no publishing mark", () => {
    const title = "Algebra for All A district review of course-taking and outcomes Spring 2024";
    expect(frontMatterKind(title, LONG_DOC)).toBe("cover");
  });

  it("takes a publishing mark with one sentence break, not two", () => {
    const one = `${COVER} Revised edition. Reprinted with corrections`;
    expect(frontMatterKind(one, LONG_DOC)).toBe("cover");
    expect(frontMatterKind(`${one}. Second printing`, LONG_DOC)).toBeNull();
  });

  it("keeps a first chunk too long to be a cover, publishing mark or not", () => {
    const long = `${COVER} ${"and a long list of contributing offices ".repeat(12)}`;
    expect(long.length).toBeGreaterThan(600);
    expect(frontMatterKind(long, LONG_DOC)).toBeNull();
    const title = "A district review of course-taking and outcomes in algebra ".repeat(6);
    expect(title.length).toBeGreaterThan(300);
    expect(title.length).toBeLessThan(600);
    expect(frontMatterKind(title, LONG_DOC)).toBeNull();
  });

  it("keeps a short first chunk that says something", () => {
    const openings = [
      "# Algebra review\n\nKey findings\n- many eighth graders never take algebra\n- pass rates fell",
      "Algebra review. Pass rates fell in every school that dropped the bridge course",
      "Algebra review 38% of eighth graders take algebra, 61% pass, down 9 points since 2019 across 14 schools",
    ];
    for (const text of openings) expect(frontMatterKind(text, LONG_DOC)).toBeNull();
  });

  it("takes each publishing mark on a first chunk that is no bare title", () => {
    // Four numbers, so without a mark this is not a title.
    const plain = "Algebra outcomes in 14 schools, grades 6 to 8, cohort of 3,200, wave 2";
    expect(frontMatterKind(plain, LONG_DOC)).toBeNull();
    const marks = [
      "© District Research Office",
      "ISBN 978-92-64-00000-0",
      "ISSN 1990-8539",
      "All rights reserved",
      "Suggested citation: District Research Office",
      "U.S. Department of Education",
      "Contract No ED-IES-13-C",
      "NCEE 2015-4010",
    ];
    for (const mark of marks) {
      expect(frontMatterKind(`${plain} ${mark}`, LONG_DOC), mark).toBe("cover");
    }
  });

  it("takes a marked cover up to 600 characters and a bare title up to 300", () => {
    const marked = `${COVER} ${"with the regional offices of the department ".repeat(7)}`;
    expect(marked.length).toBeGreaterThan(400);
    expect(marked.length).toBeLessThan(600);
    expect(frontMatterKind(marked, LONG_DOC)).toBe("cover");
    const title = "A district review of course-taking and outcomes in algebra ".repeat(4);
    expect(title.trim().length).toBeGreaterThan(200);
    expect(title.trim().length).toBeLessThan(300);
    expect(frontMatterKind(title, LONG_DOC)).toBe("cover");
  });

  it("rounds the front zone up", () => {
    // 5% of 90 chunks is 4.5: chunk 4 is inside the zone, chunk 5 is not.
    expect(frontMatterKind(ABOUT, { index: 4, count: 90 })).toBe("about");
    expect(frontMatterKind(ABOUT, { index: 5, count: 90 })).toBeNull();
  });

  it("knows each boilerplate phrase in the forms it is written in", () => {
    const at = { index: 1, count: 60 };
    const forms = [
      "ABOUT THIS GUIDE",
      "About this publication",
      "About this document",
      "SUGGESTED CITATION",
      "The opinions expressed in this guide",
      "The views and positions expressed are the authors' own",
      "This guide was prepared for the Institute",
      "This paper was prepared by the panel",
      "ALL RIGHTS RESERVED",
    ];
    for (const form of forms) {
      expect(frontMatterKind(`${form}. Acknowledgments.`, at), form).toBe("about");
    }
    expect(frontMatterKind("ACKNOWLEDGMENTS. Suggested citation follows.", at)).toBe("about");
  });

  it("looks for a cover or an about page from eight chunks up", () => {
    expect(frontMatterKind(COVER, { index: 0, count: 7 })).toBeNull();
    expect(frontMatterKind(COVER, { index: 0, count: 8 })).toBe("cover");
    expect(frontMatterKind(ABOUT, { index: 1, count: 7 })).toBeNull();
    expect(frontMatterKind(ABOUT, { index: 1, count: 8 })).toBe("about");
  });

  it("needs two boilerplate phrases to call a page an about page", () => {
    const at = { index: 1, count: 60 };
    const phrases = [
      "About This Report",
      "Suggested citation: Star, J. (2015)",
      "The views expressed herein are those of the authors",
      "This report was prepared under contract",
      "All rights reserved",
      "Acknowledgments",
      "The Institute publishes practice guides",
    ];
    for (const phrase of phrases) {
      expect(frontMatterKind(`${phrase}. Nothing else of note here.`, at), phrase).toBeNull();
    }
    for (let i = 0; i < phrases.length; i++) {
      const pair = `${phrases[i]}. ${phrases[(i + 1) % phrases.length]}.`;
      expect(frontMatterKind(pair, at), pair).toBe("about");
    }
  });

  it("recognises an about page only near the front of a long document", () => {
    expect(frontMatterKind(ABOUT, { index: 1, count: 60 })).toBe("about");
    expect(frontMatterKind(ABOUT, { index: 3, count: 60 })).toBe("about");
    expect(frontMatterKind(ABOUT, { index: 4, count: 60 })).toBeNull();
    expect(frontMatterKind(ABOUT, { index: 40, count: 100 })).toBeNull();
    expect(frontMatterKind(ABOUT, { index: 1, count: 5 })).toBeNull();
    expect(frontMatterKind(ABOUT)).toBeNull();
  });

  it("widens the front zone to 5% of a very long document", () => {
    expect(frontMatterKind(ABOUT, { index: 9, count: 200 })).toBe("about");
    expect(frontMatterKind(ABOUT, { index: 10, count: 200 })).toBeNull();
  });

  describe("leaves body text alone", () => {
    const body: Record<string, string> = {
      "prose with in-text citations":
        "Solved problems help students see structure (Booth et al., 2013; Star & Rittle-Johnson, 2008). Carroll (1994) found the same in ninth-grade classrooms, and later work (Hutchinson, 1993) extended it to students with learning disabilities. The panel rated this evidence as minimal.",
      "a short numbered list":
        "The panel recommends three steps. 1. Use solved problems. 2. Teach structure. 3. Compare strategies. Each step takes about 10 minutes of a 45 minute lesson, repeated over 3 or 4 weeks.",
      "one mention of the table of contents":
        "As the table of contents shows, the guide is organised around three recommendations. Each chapter summarises the evidence, then gives steps a teacher can take in 1 or 2 lessons.",
      "a results table from a PDF":
        "Table I.2.1 Mean score in mathematics Singapore 575 Japan 536 Korea 527 Estonia 510 Switzerland 508 Canada 497 Netherlands 493 Ireland 492 United States 465 OECD average 472",
      "a results table in lines": [
        "Country Mean score",
        "Singapore 575",
        "Japan 536",
        "Korea 527",
        "Estonia 510",
        "Switzerland 508",
        "Canada 497",
      ].join("\n"),
      "a passage with two links":
        "The data are public (OECD, 2023) at https://www.oecd.org/pisa and the technical report is at https://www.oecd.org/pisa/data. Scores fell 15 points between 2018 (489) and 2022 (472).",
      "a table sorted upward, in lines": [
        "Country Mean score",
        "Mexico 395",
        "Chile 412",
        "United States 465",
        "Canada 497",
        "Japan 536",
        "Singapore 575",
      ].join("\n"),
      "a timeline in lines": [
        "Milestones",
        "Pilot in two schools 2015",
        "District adoption 2017",
        "First cohort reaches grade 9 2019",
        "Bridge course dropped 2021",
        "Bridge course restored 2023",
        "External review 2024",
      ].join("\n"),
      "a budget table with dot leaders":
        "Spending by function Instruction . . . . . 7,412 Support services . . . . . 2,150 Administration . . . . . 1,033 Transport . . . . . 4,120 Facilities . . . . . 2,996",
      "three dot leaders":
        "The form asks for Name . . . . . 1 line, School . . . . . 2 lines and District . . . . . 3 lines, and nothing else.",
      "a window that opens on the word contents":
        "Contents of the 3 courses differ: 12 units in one, 9 in another, 14 in the third, over 36, 30 and 40 weeks, with 2 or 3 tests each.",
      "a contents heading with too few numbers":
        "Contents Foreword 3 Summary 5 Findings 21 Equity 45 Trends 61 Annex 101 Notes 120",
      "a passage with three links and four dated sources":
        "See the OECD (2023) database at https://www.oecd.org/pisa, the NCES (2022) tables at https://nces.ed.gov/timss and the WWC (2015) guide at https://ies.ed.gov/ncee/wwc for the figures used here; the earlier OECD (2019) volume is out of print.",
      "a passage with four links and three dated sources":
        "See the OECD (2023) database at https://www.oecd.org/pisa, the NCES (2022) tables at https://nces.ed.gov/timss, the WWC (2015) guide at https://ies.ed.gov/ncee/wwc and the district's own page at https://example.org/algebra for the figures used here.",
      "four authors written as a bibliography would":
        "The panel was chaired by Star, J. R. and included Foegen, A., Larson, M. R. and McCallum, W. G. It met in 2012, 2013 and 2014 and reported in 2015.",
      "five authors and three years":
        "The panel was chaired by Star, J. R. and included Foegen, A., Larson, M. R., McCallum, W. G. and Porath, J. It met in 2012, 2013 and 2014.",
      "places before U.S. and D.C.":
        "Scores fell in Finland, U.S. and Canada alike in 2022. In Washington, D.C. they fell further than in 2018. Offices in Boston, U.S. and Austin, U.S. and Denver, U.S. reported the same for 2015 and 2012.",
      "one boilerplate phrase beside an abstract":
        "We studied 132 sixth graders over two weeks. Students who compared methods gained more. The gain held a month later. The views expressed herein are those of the authors.",
      "a review that says who prepared it":
        "This review was prepared by the district's research office over three years. It covers every middle school. Each lesson was prepared by the teacher, and the district was prepared for the change.",
      "a sentence that thanks someone":
        "With acknowledgements to the teachers who took part, the study was prepared over three years and the results were stable. About this, the guide says little. Students gained 0.3 standard deviations.",
    };
    for (const [name, text] of Object.entries(body)) {
      it(name, () => {
        expect(frontMatterKind(text)).toBeNull();
        expect(frontMatterKind(text, { index: 20, count: 60 })).toBeNull();
        // Inside the front zone, where the position rules look at the text.
        expect(frontMatterKind(text, { index: 1, count: 60 })).toBeNull();
      });
    }

    // Body text that could open a document: long enough, or prose enough, not to be a cover.
    for (const name of [
      "prose with in-text citations",
      "a short numbered list",
      "a results table from a PDF",
      "a table sorted upward, in lines",
      "a timeline in lines",
      "one boilerplate phrase beside an abstract",
      "a review that says who prepared it",
    ]) {
      it(`${name}, as a long document's first chunk`, () => {
        expect(frontMatterKind(body[name], LONG_DOC)).toBeNull();
      });
    }

    it("an abstract on a paper's first page, publishing mark and all", () => {
      const abstract =
        "Flexibility in problem solving: The case of equation solving. Abstract. A key learning outcome in algebra is flexibility. We studied 132 sixth graders over two weeks. Students who compared solution methods gained more than those who studied them one at a time. The gain held a month later. © 2008 Elsevier Ltd. All rights reserved.";
      expect(frontMatterKind(abstract, LONG_DOC)).toBeNull();
    });

    it("a first chunk of ordinary prose", () => {
      const intro =
        "Middle school algebra is where many students first fall behind. This review looks at three districts. It asks who takes algebra in eighth grade, and what happens to those who don't. The answers differ by school.";
      expect(frontMatterKind(intro, LONG_DOC)).toBeNull();
    });
  });
});

// What the heuristic really sees from a PDF: pages joined by blank lines (pdf.ts),
// packed and windowed by chunkText.
describe("frontMatterKind after chunkText", () => {
  // Every body sentence says "Solved problems", and no front matter does.
  const BODY = "Solved problems help students see the structure of an equation. ".repeat(24);
  const isBody = (text: string) => text.includes("Solved problems");
  const kinds = (pages: string[]) => {
    const chunks = chunkText(pages.join("\n\n"));
    return chunks.map((text, index) => ({
      text,
      kind: frontMatterKind(text, { index, count: chunks.length }),
    }));
  };
  const bodyPages = Array.from({ length: 8 }, () => BODY);
  const expectBodyKept = (result: ReturnType<typeof kinds>) => {
    const body = result.filter((c) => isBody(c.text));
    expect(body.length).toBeGreaterThanOrEqual(8);
    expect(body.filter((c) => c.kind !== null)).toEqual([]);
  };

  it("flags a cover that stands alone because a long page follows it", () => {
    expect(BODY.length).toBeGreaterThan(1200);
    const result = kinds([COVER, ...bodyPages]);
    expect(result[0].kind).toBe("cover");
    expect(isBody(result[0].text)).toBe(false);
    expectBodyKept(result);
  });

  it("flags short front-matter pages packed into one chunk, and every window of a long contents page", () => {
    const longContents = Array.from(
      { length: 40 },
      (_, i) => `Chapter ${i + 1}. A heading about teaching algebra . . . . . . ${i * 7 + 1}`
    ).join(" ");
    const result = kinds([COVER, ABOUT, longContents, ...bodyPages]);
    const front = result.filter((c) => !isBody(c.text));
    expect(front.length).toBeGreaterThanOrEqual(3);
    expect(front.filter((c) => c.kind === null)).toEqual([]);
    expect(front.filter((c) => c.kind === "contents").length).toBeGreaterThanOrEqual(2);
    expectBodyKept(result);
  });

  it("keeps a short page that follows the contents, though it opens with their last entries", () => {
    const contents =
      "Contents Foreword . . . . . 3 Summary . . . . . 5 Findings . . . . . 21 Annex A . . . . . 101 Annex B . . . . . 105 Annex C . . . . . 109 Annex D . . . . . 113";
    const summary = "Solved problems raised pass rates in all three districts. ".repeat(8);
    expect(summary.length).toBeLessThan(600);
    // The contents page and the summary pack into one chunk here. A contents tail
    // carried into the next chunk is decided by the same rule.
    const result = kinds([BODY, contents, summary, ...bodyPages]);
    const seam = result.find((c) => c.text.includes("Annex D") && c.text.includes("pass rates"));
    expect(seam).toBeDefined();
    expect(seam!.kind).toBeNull();
    expectBodyKept(result);
  });

  // Known limit: packed with body text, the cover rides along and is kept.
  it("keeps a chunk that packs a cover with the body page after it", () => {
    const shortBody = "Solved problems help students see structure. ".repeat(15);
    expect(shortBody.length).toBeLessThan(1000);
    const result = kinds([COVER, shortBody, ...bodyPages]);
    expect(result[0].text).toContain("NCEE");
    expect(result[0].kind).toBeNull();
  });

  it("flags every window of a long reference list", () => {
    const refs = Array.from({ length: 6 }, () => REFERENCES.replace("References ", "")).join(" ");
    const result = kinds([...bodyPages, refs]);
    const back = result.filter((c) => !isBody(c.text));
    expect(back.length).toBeGreaterThanOrEqual(2);
    expect(back.filter((c) => c.kind !== "references")).toEqual([]);
    expectBodyKept(result);
  });
});

describe("chunkCounts", () => {
  it("counts each document's chunks from the highest index it sees", () => {
    const chunk = (docId: string, index: number) =>
      ({ id: `${docId}#${index}`, docId, index }) as DocChunk;
    const counts = chunkCounts([chunk("a", 0), chunk("a", 7), chunk("a", 3), chunk("b", 0)]);
    expect(counts.get("a")).toBe(8);
    expect(counts.get("b")).toBe(1);
  });
});
