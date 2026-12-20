import { expect, it } from "vitest";
import { readGeminiApiResponse } from "./geminiApiEvidence";

function readSources(sources: unknown[], annotations?: unknown) {
  const result = readGeminiApiResponse(
    {
      status: "completed",
      output: [
        {
          type: "openrouter:web_search",
          status: "completed",
          action: { type: "search", sources },
        },
        {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: "Consulta https://example.com",
              annotations,
            },
          ],
        },
      ],
      usage: { server_tool_use_details: { web_search_requests: 1 } },
    },
    "gemini_api",
    1,
    "responses",
  );
  if (!result) throw new Error("Missing answer");
  return result.reply;
}

it("separates consulted pages from cited pages and keeps both roles for overlapping URLs", () => {
  const guide = { type: "url_citation", url: "https://example.com/guide" };
  const consulted = {
    type: "url_citation",
    url: "https://brand.test/",
    uncited: true,
  };
  const { answer } = readSources(
    [
      { url: "https://brand.test/?utm_source=test" },
      { url: guide.url },
      { url: "javascript:alert(1)" },
      { url: "https://source.test/" },
    ],
    [
      guide,
      consulted,
      guide,
      { ...guide, url: "https://unknown.test/", uncited: "true" },
    ],
  );
  expect(answer.citations.map(({ url }) => url)).toEqual([guide.url]);
  expect(answer.consultedSources?.map(({ url }) => url)).toEqual([
    consulted.url,
    guide.url,
    "https://source.test/",
  ]);
});

it("keeps a native search with no annotations distinct from a citation", () => {
  const source = { url: "https://source.test/" };
  expect(readSources([source])).toMatchObject({
    searchRequests: 1,
    answer: { citations: [], consultedSources: [source] },
  });
});

it("keeps assistant text when the annotation list is malformed", () => {
  const { answer } = readSources([], { malformed: true });
  expect(answer.answerMarkdown).toBe("Consulta https://example.com");
  expect(answer.citations).toEqual([]);
});
