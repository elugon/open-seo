import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const baseURL = "http://localhost:3112";
// The runner and its workers share a throwaway operator credential. End-user
// sessions and MCP requests never receive it.
const operatorSecret = (process.env.PLAYWRIGHT_FOLLOWUP_OPERATOR ??=
  randomBytes(32).toString("hex"));

export default defineConfig({
  testDir: ".",
  testMatch: "ai-visibility-followups.e2e.ts",
  outputDir: "../test-results/ai-followups",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
    screenshot: "only-on-failure",
  },
  webServer: {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    command:
      "pnpm db:migrate:local && pnpm exec vite dev --host 127.0.0.1 --strictPort",
    url: baseURL,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      NODE_OPTIONS: "",
      PORT: "3112",
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      AUTH_MODE: "password",
      BETTER_AUTH_URL: baseURL,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      OPENSEO_OPERATOR_SECRET: operatorSecret,
      DATABASE_PROVIDER: "d1",
      DATAFORSEO_API_KEY: "",
      TREG_API_TOKEN: "",
      OPENROUTER_API_KEY: "",
      OPENSEO_TELEMETRY_DISABLED: "true",
      VITE_SHOW_DEVTOOLS: "false",
      AI_FOLLOWUP_MARKETS: "US:en",
      AI_FOLLOWUP_BRIGHTDATA_API_KEY: "fixture",
      AI_FOLLOWUP_BRIGHTDATA_USD_PER_RECORD: "0.01",
      AI_FOLLOWUP_APIFY_API_TOKEN: "fixture",
      AI_FOLLOWUP_APIFY_USD_PER_ANSWER: "0.02",
      AI_FOLLOWUP_SERPAPI_API_KEY: "fixture",
      AI_FOLLOWUP_SERPAPI_USD_PER_SEARCH: "0.03",
    },
  },
});
