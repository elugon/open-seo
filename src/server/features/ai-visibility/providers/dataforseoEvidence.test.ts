import { describe, expect, it } from "vitest";
import { parseDataforseoAnswer } from "./dataforseoEvidence";

describe("DataForSEO answer evidence", () => {
  it("keeps safe cited pages without tracking parameters and drops citation pills from prose", () => {
    const result = parseDataforseoAnswer(
      {
        datetime: "2026-09-30 18:41:09 +00:00",
        markdown:
          "- **OpenSEO** is open source. [openseo.so](https://openseo.so/blog?utm_source=chatgpt.com) See [SerpBear on GitHub](https://github.com/towfiqi/serpbear).",
        sources: [
          {
            url: "https://openseo.so/blog?utm_source=chatgpt.com",
            title: "Blog",
          },
          { url: "javascript:alert(1)" },
        ],
        search_results: [{ url: "https://example.com/retrieved" }],
      },
      "chatgpt",
    );
    expect(result).toMatchObject({
      answerText: "OpenSEO is open source.  See SerpBear on GitHub.",
      citations: [
        {
          url: "https://openseo.so/blog",
          domain: "openseo.so",
          title: "Blog",
          position: 1,
        },
      ],
      collectedAt: "2026-09-30T18:41:09.000Z",
    });
  });

  it("removes NUL characters, which Postgres text columns reject", () => {
    const result = parseDataforseoAnswer(
      {
        markdown: "Open\0SEO",
        sources: [{ url: "https://openseo.so/", title: "Open\0SEO" }],
      },
      "chatgpt",
    );
    expect(result).toMatchObject({
      answerMarkdown: "OpenSEO",
      citations: [{ title: "OpenSEO" }],
    });
  });

  // An AI Mode answer has the AI Overview's shape.
  it.each(["google_ai_overview", "google_ai_mode"] as const)(
    "reads every %s reference as a citation",
    (engine) => {
      const result = parseDataforseoAnswer(
        {
          items: [
            {
              type: "ai_overview",
              markdown: "Use SerpBear.[[1]](https://ccbd.dev/blog)",
              references: [{ url: "https://ccbd.dev/blog" }],
              items: [
                {
                  references: [{ url: "https://matomo.org/" }],
                  links: [{ url: "https://github.com/towfiqi/serpbear" }],
                },
              ],
            },
          ],
        },
        engine,
      );
      expect(result?.answerText).toBe("Use SerpBear.");
      expect(result?.citations.map((citation) => citation.domain)).toEqual([
        "ccbd.dev",
        "matomo.org",
      ]);
    },
  );

  it("names the product and store on each Google AI Mode product card", () => {
    const result = parseDataforseoAnswer(
      {
        items: [
          {
            type: "ai_overview",
            // The answer's own markdown has the card's text without the card.
            markdown: "### Top picks\n\n\n\n---\n\n- Steams milk.",
            items: [
              {
                type: "ai_overview_shopping",
                // The card's own name is HTML-escaped.
                markdown:
                  "---\n\n[![De&#39;Longhi Dedica](https://api.dataforseo.com/cdn/i/1)](https://www.google.com/search?ibp=oshop)\n\n- Steams milk.",
                items: [{ title: "De'Longhi Dedica", seller: "Best Buy" }],
              },
            ],
          },
        ],
      },
      "google_ai_mode",
    );
    expect(result?.answerText).toBe(
      "Top picks\n\n\n\n---\n\nDe'Longhi Dedica · Best Buy\n\nSteams milk.",
    );
  });

  it.each(["google_ai_overview", "google_ai_mode"] as const)(
    "cites a page a %s answer links to in its text",
    (engine) => {
      const result = parseDataforseoAnswer(
        {
          items: [
            {
              type: "ai_overview",
              markdown:
                "Buy it via [LovelySkin](https://www.lovelyskin.com/o/spf).[[1]](https://ccbd.dev/blog) ![Tube](https://cdn.example/tube.png) [Shop](https://www.google.com/search?ibp=oshop)",
              references: [{ url: "https://ccbd.dev/blog", title: "Guide" }],
            },
          ],
        },
        engine,
      );
      expect(result?.citations).toMatchObject([
        { domain: "ccbd.dev", title: "Guide" },
        { domain: "www.lovelyskin.com", title: null },
      ]);
    },
  );

  it("treats a results page without an AI Overview as no answer", () => {
    expect(
      parseDataforseoAnswer(
        { items: [{ type: "organic", url: "https://openseo.so/" }] },
        "google_ai_overview",
      ),
    ).toMatchObject({ answerMarkdown: null, citations: [] });
  });
});

describe("Google AI Mode prose", () => {
  const read = (
    markdown: string,
    engine: "google_ai_mode" | "google_ai_overview" = "google_ai_mode",
  ) =>
    parseDataforseoAnswer(
      { items: [{ type: "ai_overview", markdown }] },
      engine,
    );
  it.each([
    ["Highlight start", "Highlight end"],
    ["Beginn der Markierung", "Ende der Markierung"],
  ])(
    "removes %s markers in prose and highlighted code spans",
    (open, close) => {
      const raw = `[${open}] Fit [${close}]`;
      expect(read(raw)).toMatchObject({
        originalMarkdown: raw,
        answerMarkdown: "Fit",
        answerText: "Fit",
      });
      const link = "[Fit](https://fit.example/)";
      expect(read("` " + raw + " `" + link)).toMatchObject({
        answerMarkdown: link,
        answerText: "Fit",
        citations: [{ url: "https://fit.example/" }],
      });
    },
  );
  it("keeps a single linked label and gets citations from the original capture", () => {
    const raw =
      "📱 **[Inicio del resaltado] Café Fit[Café Fit](https://fit.example/?utm_source=g) [Fin del resaltado]**. [[1]](https://source.example/)";
    const result = read(raw);
    expect(result).toMatchObject({
      originalMarkdown: raw,
      processingVersion: 1,
      answerMarkdown:
        "📱 **[Café Fit](https://fit.example/?utm_source=g)**. [[1]](https://source.example/)",
      answerText: "📱 Café Fit. ",
    });
    expect(result?.citations.map((c) => c.url)).toEqual([
      "https://fit.example/",
      "https://source.example/",
    ]);
    expect(read(result!.answerMarkdown!)?.answerMarkdown).toBe(
      result?.answerMarkdown,
    );
    expect(read(raw, "google_ai_overview")?.answerMarkdown).toBe(raw);
    expect(
      parseDataforseoAnswer({ markdown: raw }, "chatgpt")?.answerMarkdown,
    ).toBe(raw);
  });
  it("removes a highlight boundary next to a link before matching the label", () => {
    const link = "[Fit](https://a.com/f(o)o)";
    const result = read(
      "[Inicio del resaltado] Fit [Fin del resaltado]" + link,
    );
    expect(result).toMatchObject({ answerText: "Fit", answerMarkdown: link });
    expect(read(link)).toMatchObject({
      answerText: "Fit",
      answerMarkdown: link,
    });
  });
  it("keeps only the linked copy of a highlighted code span", () => {
    const link = "[Fit](https://fit.example/)";
    const raw = "` [Inicio del resaltado] Fit [Fin del resaltado] `" + link;
    expect(read(raw)).toMatchObject({
      originalMarkdown: raw,
      answerMarkdown: link,
      answerText: "Fit",
      citations: [{ url: "https://fit.example/" }],
    });
  });
  it("recognizes the exact highlighted span in lists and keeps literal code", () => {
    const literal =
      "\n\n```md\nFit[Fit](https://example.org) [Fin del resaltado]\n```\n\n`Fit[Fit](https://example.org)`";
    expect(
      read("- ` [Inicio del resaltado] correr [Fin del resaltado] `" + literal)
        ?.answerMarkdown,
    ).toBe("- correr" + literal);
  });
  it.each([
    "Fit [Fit](https://a.com) [Fit](https://b.com)",
    "SuperFit[Fit](https://a.com) Fit[Other](https://a.com)",
    "a.com[a.com](https://a.com) 1[1](https://a.com)",
    "https://a.com/Fit[Fit](https://b.com) hi@Fit[Fit](https://c.com)",
    "Fit![Fit](https://a.com) [![Fit](https://b.com)](https://c.com)",
    "[Inicio del resaltado](https://a.com) [Fin del resaltado](https://b.com)",
    "\\[Highlight start] Fit \\[Highlight end]",
    "` [Highlight start] Fit [Ende der Markierung] `",
    "[Beginn der Markierung](https://a.com) [Highlight end](https://b.com)",
  ])("leaves ambiguous or protected content alone: %s", (raw) => {
    expect(read(raw)?.answerMarkdown).toBe(raw);
  });
});
