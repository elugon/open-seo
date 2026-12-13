import { generateKeyPairSync, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const accessURL = "http://localhost:3116";
// The Access worker verifies real test JWTs. Its only substitute is the issuer's
// public key, so user provisioning, assignments and authorization remain live.
if (!process.env.LOCAL_SEO_TEST_KEY) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  process.env.LOCAL_SEO_TEST_KEY = privateKey
    .export({ format: "pem", type: "pkcs8" })
    .toString();
  process.env.LOCAL_SEO_TEST_PUBLIC = JSON.stringify(
    publicKey.export({ format: "jwk" }),
  );
}

function server(mode: "password" | "cloudflare_access", port: number) {
  const url = `http://localhost:${port}`;
  return {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    command:
      'wrangler d1 migrations apply DB --local --persist-to "$OPENSEO_TEST_PERSIST_DIR" && tsx tests/seed-local-seo.ts && vite dev --config tests/vite.local-seo.config.ts --host 127.0.0.1 --strictPort',
    url,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      NODE_OPTIONS: "",
      PORT: String(port),
      OPENSEO_TEST_PERSIST_DIR: join(
        tmpdir(),
        `openseo-local-seo-${mode}-${randomBytes(8).toString("hex")}`,
      ),
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      DATABASE_PROVIDER: "d1",
      AUTH_MODE: mode,
      BETTER_AUTH_URL: url,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      TEAM_DOMAIN: "https://local-seo.example.com",
      POLICY_AUD: "local-seo",
      SELFHOST_ADMIN_EMAILS: "owner@example.com",
      LOCAL_SEO_TEST_KEY: "",
      GOOGLE_MAPS_API_KEY: "",
      // Synthetic test@example.com:test, routed only to a closed local port.
      DATAFORSEO_API_KEY: Buffer.from("test@example.com:test").toString(
        "base64",
      ),
      OPENSEO_TELEMETRY_DISABLED: "true",
      VITE_SHOW_DEVTOOLS: "false",
    },
  };
}

export default defineConfig({
  testDir: ".",
  testMatch: "local-seo*.e2e.ts",
  outputDir: "../test-results/local-seo",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: {
    actionTimeout: 15_000,
    baseURL: accessURL,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
    screenshot: "only-on-failure",
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
  },
  // Anonymous sharing is intentionally unavailable behind Cloudflare Access.
  webServer: [server("cloudflare_access", 3116), server("password", 3117)],
});
