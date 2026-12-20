import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const baseURL = "http://localhost:3112";
// The migration, seed and Vite worker must share the same isolated D1.
process.env.OPENSEO_TEST_PERSIST_DIR ??= join(
  tmpdir(),
  `openseo-followups-${randomBytes(8).toString("hex")}`,
);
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
  webServer: [
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      command: "node tests/ai-visibility-provider-http-fixture.ts",
      url: "http://127.0.0.1:3113/health",
      reuseExistingServer: false,
    },
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      command:
        'wrangler d1 migrations apply DB --local --persist-to "$OPENSEO_TEST_PERSIST_DIR" && vite dev --config tests/vite.followups.config.ts --host 127.0.0.1 --strictPort',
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
        DATAFORSEO_API_KEY: "fixture",
        TREG_API_TOKEN: "",
        OPENROUTER_API_KEY: "fixture",
        OPENSEO_TELEMETRY_DISABLED: "true",
        VITE_SHOW_DEVTOOLS: "false",
      },
    },
  ],
});
