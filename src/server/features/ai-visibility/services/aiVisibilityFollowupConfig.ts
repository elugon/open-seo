import {
  getOptionalEnvValue,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import { isEveryAppAuthMode } from "@/lib/auth-mode";
import type { AiEngine, AiFollowupProvider } from "@/shared/ai-visibility";

export const followupProviders = {
  chatgpt: {
    provider: "brightdata",
    key: "AI_FOLLOWUP_BRIGHTDATA_API_KEY",
    rate: "AI_FOLLOWUP_BRIGHTDATA_USD_PER_RECORD",
    units: 1,
    unit: "records",
  },
  gemini: {
    provider: "apify",
    key: "AI_FOLLOWUP_APIFY_API_TOKEN",
    rate: "AI_FOLLOWUP_APIFY_USD_PER_ANSWER",
    units: 2,
    unit: "answers",
  },
  google_ai_mode: {
    provider: "serpapi",
    key: "AI_FOLLOWUP_SERPAPI_API_KEY",
    rate: "AI_FOLLOWUP_SERPAPI_USD_PER_SEARCH",
    units: 2,
    unit: "searches",
  },
} as const satisfies Partial<
  Record<
    AiEngine,
    {
      provider: AiFollowupProvider;
      key: string;
      rate: string;
      units: number;
      unit: string;
    }
  >
>;

export type FollowupEngine = keyof typeof followupProviders;
export const supportsFollowup = (engine: AiEngine): engine is FollowupEngine =>
  Object.hasOwn(followupProviders, engine);

export async function followupsSupportedInstallation() {
  return (
    !(await isHostedServerAuthMode()) &&
    !isEveryAppAuthMode(await getOptionalEnvValue("AUTH_MODE"))
  );
}

export {
  followupQuestion,
  followupVersion,
} from "./aiVisibilityFollowupQuestion";
