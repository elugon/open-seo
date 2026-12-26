import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import { getIsoCountryCode } from "@/shared/keyword-locations";
import { requireOpenRouterAccess } from "@/server/lib/openrouter";
import { isGeminiApiAccess } from "../providers/geminiApiConversation";
import { followupsSupportedInstallation } from "./aiVisibilityFollowupConfig";

type Market = { locationCode: number; languageCode: string };

async function checkDiagnosticApiAccess(market: Market) {
  if (
    getIsoCountryCode(market.locationCode) !== "es" ||
    market.languageCode !== "es" ||
    !(await followupsSupportedInstallation())
  )
    return { access: null, issue: "market" } as const;

  const access = await requireOpenRouterAccess().catch(() => null);
  if (!access) return { access: null, issue: "connection" } as const;
  if (!isGeminiApiAccess(access))
    return { access: null, issue: "endpoint" } as const;
  return { access, issue: null } as const;
}

function accessIssue(
  issue: Awaited<ReturnType<typeof checkDiagnosticApiAccess>>["issue"],
  engine: DiagnosticApiEngine,
) {
  const label = engine === "openai_api" ? "OpenAI API" : "Gemini API";
  switch (issue) {
    case "market":
      return `${label} is available only for Spanish tracking in Spain on a self-hosted installation.`;
    case "connection":
      return `Configure the existing OpenRouter connection to enable ${label}.`;
    case "endpoint":
      return `${label} needs the default OpenRouter endpoint to verify the model, provider, and cost.`;
    case null:
      return null;
  }
}

export async function getGeminiApiAccess(
  market: Market,
  engine: DiagnosticApiEngine = "gemini_api",
) {
  const { access, issue } = await checkDiagnosticApiAccess(market);
  return { access, reason: accessIssue(issue, engine) };
}

export async function getDiagnosticApiAvailability(market: Market) {
  const { access, issue } = await checkDiagnosticApiAccess(market);
  return {
    geminiApiAvailability: {
      available: false,
      reason:
        "Gemini API is historical only. Saved conversations remain available.",
    },
    openaiApiAvailability: {
      available: !!access,
      reason: accessIssue(issue, "openai_api"),
    },
  };
}
