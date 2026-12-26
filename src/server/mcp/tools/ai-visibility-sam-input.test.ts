import { expect, it, vi } from "vitest";
import { z } from "zod";
import { buildSamMcpTools } from "@/server/features/sam/samChatTools";
import * as definitions from "./ai-visibility-tools";
import { makeToolContext } from "./tool-test-support";

vi.mock("cloudflare:workers", () => ({ env: {} }));
const context = makeToolContext();
const projectId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";

it.each(["get_ai_visibility_results", "get_ai_visibility_sources"])(
  "lets SAM express one run-wide %s call with null filters",
  async (name) => {
    const sam = buildSamMcpTools(context.auth, {
      id: projectId,
      domain: "example.com",
    });
    const schema = sam[name]?.inputSchema;
    if (!(schema instanceof z.ZodObject))
      throw new Error("Missing SAM object schema");
    const filters = {
      runId: null,
      topic: null,
      engines: null,
      promptId: null,
      cursor: null,
    };
    expect(schema.parse(filters)).toMatchObject(filters);
    expect(schema.shape).not.toHaveProperty("projectId");
    const jsonSchema = z.toJSONSchema(schema, { io: "input" });
    expect(JSON.stringify(jsonSchema.properties?.engines)).toContain(
      '"type":"null"',
    );
    expect(JSON.stringify(jsonSchema.properties?.topic)).toContain(
      "Omit or null for all topics",
    );
    expect(sam[name]?.description).toContain("one run-wide call");
  },
);
it("rejects a misspelled experiment instead of silently buying a regular run", () => {
  const tool = definitions.runAiVisibilityCheckTool;
  const schema = buildSamMcpTools(context.auth, {
    id: projectId,
    domain: "example.com",
  })[tool.name]?.inputSchema;
  if (!(schema instanceof z.ZodObject))
    throw new Error("Missing SAM object schema");
  const args = {
    maxCostUsd: 1,
    promptIds: [runId],
    experiments: "openai_api",
  };
  expect(
    tool.config.inputSchema.safeParse({ ...args, projectId }).success,
  ).toBe(false);
  expect(schema.safeParse(args).success).toBe(false);
});
