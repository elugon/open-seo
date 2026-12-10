import type { AiEngine, AiFollowupProvider } from "@/shared/ai-visibility";

const legacyFollowupProviderByEngine = {
  chatgpt: "brightdata",
  gemini: "apify",
  google_ai_mode: "serpapi",
} as const satisfies Partial<Record<AiEngine, AiFollowupProvider>>;

export const legacyFollowupBilling = {
  brightdata: { units: 1, unit: "records" },
  apify: { units: 2, unit: "answers" },
  serpapi: { units: 2, unit: "searches" },
} as const satisfies Record<
  Exclude<AiFollowupProvider, "openrouter">,
  { units: number; unit: string }
>;

export const supportsFollowup = (
  engine: AiEngine,
): engine is keyof typeof legacyFollowupProviderByEngine =>
  Object.hasOwn(legacyFollowupProviderByEngine, engine);
