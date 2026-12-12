import { defineConfig } from "vite";
import appConfig from "../vite.config.ts";

export default defineConfig(async (env) => {
  const app = await (typeof appConfig === "function"
    ? appConfig(env)
    : appConfig);
  const publicKey = process.env.LOCAL_SEO_TEST_PUBLIC;
  if (!process.env.OPENSEO_TEST_PERSIST_DIR || env.command !== "serve")
    return app;
  if (!publicKey) throw new Error("Missing ephemeral local SEO test issuer");
  return {
    ...app,
    cacheDir: `node_modules/.vite-local-seo-${process.env.PORT}`,
    plugins: [
      {
        name: "local-seo-fixture-issuer",
        enforce: "pre",
        transform(code: string, id: string) {
          if (id.endsWith("/ensure-user/cloudflareAccess.ts")) {
            return code
              .replace("createRemoteJWKSet,", "createLocalJWKSet,")
              .replace(
                /createRemoteJWKSet\(\s*new URL\(.*?\),?\s*\)/,
                `createLocalJWKSet({keys:[${publicKey}]})`,
              );
          }
          if (id.endsWith("/lib/dataforseo/core.ts")) {
            return code.replaceAll(
              "https://api.dataforseo.com",
              "http://127.0.0.1:1",
            );
          }
        },
      },
      ...(app.plugins ?? []),
    ],
  };
});
