import { defineConfig } from "vite";
import appConfig from "../vite.config.ts";

export default defineConfig(async (env) => {
  const app = await (typeof appConfig === "function"
    ? appConfig(env)
    : appConfig);
  return {
    ...app,
    cacheDir: ".wrangler/followups-vite-cache",
    plugins: [
      {
        name: "followups-http-fixtures",
        enforce: "pre",
        transform(code: string, id: string) {
          if (id.endsWith("/providers/openRouterConversationTransport.ts"))
            return code.replace(
              "https://openrouter.ai/api/v1",
              "http://127.0.0.1:3113/api/v1",
            );
          if (id.endsWith("/lib/dataforseo/core.ts"))
            return code.replace(
              "https://api.dataforseo.com",
              "http://127.0.0.1:3113",
            );
        },
      },
      ...(app.plugins ?? []),
    ],
  };
});
