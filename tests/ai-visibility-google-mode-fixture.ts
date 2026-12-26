import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";
import { callTool, structured, type Credential } from "./mcp-isolation/mcp";
import { createdProjectSchema } from "./mcp-isolation/schemas";

export async function verifyGoogleMode(
  api: APIRequestContext,
  key: Credential,
  page: Page,
) {
  const url = "https://www.freeletics.com/";
  const {
    project: { id: fitnessId },
  } = structured(
    await callTool(api, key, {
      name: "create_project",
      arguments: { name: "Freeletics", domain: "freeletics.com" },
    }),
    createdProjectSchema,
    "create_project",
  );
  const call = (name: string, args: Record<string, unknown> = {}) =>
    callTool(api, key, { name, arguments: { projectId: fitnessId, ...args } });
  const { data: config } = structured(
    await call("save_ai_visibility_tracker", {
      engines: ["google_ai_mode"],
      locationCode: 2724,
      languageCode: "es",
      prompts: [{ text: "¿Qué app ofrece planes de entrenamiento?" }],
    }),
    z.object({
      data: z.object({
        state: z.object({ prompts: z.tuple([z.object({ id: z.uuid() })]) }),
      }),
    }),
    "save_ai_visibility_tracker",
  );
  const { data: run } = structured(
    await call("run_ai_visibility_check", {
      maxCostUsd: 0.01,
    }),
    z.object({ data: z.object({ id: z.uuid() }) }),
    "run_ai_visibility_check",
  );
  const scope = { runId: run.id };
  await expect
    .poll(
      async () =>
        (await call("get_ai_visibility_run", scope)).structuredContent,
      { timeout: 65_000 },
    )
    .toMatchObject({ data: { status: "completed", completed: 1 } });
  const result = await call("get_ai_visibility_results", {
    ...scope,
    includeAnswers: true,
  });
  expect(result.structuredContent).toMatchObject({
    data: {
      answers: [
        {
          answerText: expect.stringMatching(
            /^Freeletics  \(Pro\):\s+ofrece planes de entrenamiento/,
          ),
          answerMarkdown: expect.stringContaining("**HIIT \\| Down Dog**"),
          observation: {
            brands: [
              {
                name: "Freeletics",
                mentioned: true,
                cited: true,
                firstMention: 0,
              },
            ],
          },
          mentions: [
            { domain: "freeletics.com", spans: [{ start: 0, end: 10 }] },
          ],
          sources: [{ url }],
        },
      ],
    },
  });
  await page.goto(
    `/p/${fitnessId}/ai-visibility/prompts/${config.state.prompts[0].id}?engine=google_ai_mode&runId=${run.id}`,
  );
  const answer = page.getByRole("article", { name: "AI answer" });
  await expect(
    answer.locator("p").filter({ hasText: "Freeletics" }),
  ).toHaveText("Freeletics (Pro): ofrece planes de entrenamiento");
  const row = answer.getByRole("row").filter({ hasText: "Down Dog" });
  await expect(row.getByRole("cell")).toHaveText([
    "HIIT | Down Dog",
    "Medio",
    "Esterilla",
    "Gratis",
  ]);
  await expect(row.locator("strong")).toHaveText("HIIT | Down Dog");
  await expect(
    answer.getByRole("link", { name: "Freeletics" }),
  ).toHaveAttribute("href", url);
  const evidence = page.getByLabel("Answer evidence");
  await expect(evidence.getByRole("link", { name: url })).toHaveAttribute(
    "href",
    url,
  );
  await evidence.getByRole("tab", { name: "Brands" }).click();
  await expect(evidence.getByText("Mentioned", { exact: true })).toBeVisible();
  await expect(evidence.getByText("Cited", { exact: true })).toBeVisible();
  await evidence.getByRole("button", { name: "Mention excerpts (1)" }).click();
  await expect(evidence.locator("mark")).toHaveText("Freeletics");
}
