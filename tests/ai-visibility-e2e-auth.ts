import { randomUUID } from "node:crypto";
import {
  expect,
  type APIRequest,
  type APIRequestContext,
} from "@playwright/test";
import { z } from "zod";
import { createApiKey } from "./mcp-isolation/auth";
import { callTool, structured, type Credential } from "./mcp-isolation/mcp";
import { createdProjectSchema } from "./mcp-isolation/schemas";

export async function makeTenant(
  request: APIRequest,
  baseURL: string,
  label: string,
) {
  const name = `Follow-up ${label}`;
  const email = `followups-${randomUUID()}@example.com`;
  const password = randomUUID();
  const api = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Origin: baseURL },
  });
  const operator = process.env.PLAYWRIGHT_FOLLOWUP_OPERATOR;
  if (!operator)
    throw new Error("Run with tests/playwright.followups.config.ts");
  const create = await api.post("/api/standalone/admin", {
    headers: { "x-openseo-operator-secret": operator },
    data: { command: "create-user", name, email, password },
  });
  await expect(create).toBeOK();
  const login = await api.post("/api/auth/sign-in/email", {
    data: { email, password },
  });
  await expect(login).toBeOK();
  const key = await createApiKey(
    { api, baseURL, label, name, email, password },
    name,
  );
  return { api, key };
}

export async function project(
  api: APIRequestContext,
  key: Credential,
  name: string,
) {
  const result = await callTool(api, key, {
    name: "create_project",
    arguments: { name, domain: "example.com" },
  });
  return z
    .uuid()
    .parse(
      structured(result, createdProjectSchema, "create_project").project.id,
    );
}
