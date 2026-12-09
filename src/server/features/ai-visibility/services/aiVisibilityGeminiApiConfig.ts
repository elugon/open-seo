import { getIsoCountryCode } from "@/shared/keyword-locations";
import { requireOpenRouterAccess } from "@/server/lib/openrouter";
import { isGeminiApiAccess } from "../providers/geminiApiConversation";
import { followupsSupportedInstallation } from "./aiVisibilityFollowupConfig";

type Market = { locationCode: number; languageCode: string };

export async function getGeminiApiAccess(market: Market) {
  if (
    getIsoCountryCode(market.locationCode) !== "es" ||
    market.languageCode !== "es" ||
    !(await followupsSupportedInstallation())
  )
    return {
      access: null,
      reason:
        "Gemini API is available only for Spanish tracking in Spain on a self-hosted installation.",
    } as const;

  const access = await requireOpenRouterAccess().catch(() => null);
  if (!access) {
    return {
      access: null,
      reason:
        "Configure the existing OpenRouter connection to enable Gemini API.",
    } as const;
  }
  if (!isGeminiApiAccess(access))
    return {
      access: null,
      reason:
        "Gemini API needs the default OpenRouter endpoint to verify the model, provider, and cost.",
    } as const;
  return { access, reason: null } as const;
}
