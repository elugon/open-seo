import {
  followupMarket,
  followupOffer,
  supportsFollowup,
  followupsSupportedInstallation,
} from "./aiVisibilityFollowupConfig";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import {
  aiEngineUsesModelApi,
  AI_ENGINE_LABELS,
  AI_UNSUPPORTED_LOCATIONS,
  type AiEngine,
  type AiTrackerState,
} from "@/shared/ai-visibility";
import { aiEngineSchema } from "@/types/schemas/ai-visibility";
import { aiPromptIsBranded } from "./aiVisibilityMatching";
import {
  aiBrands,
  aiTopics,
  trackerEngines,
} from "./aiVisibilityConfiguration";
import { aiRunView } from "./aiVisibilityResults";
import { reconcileAiRun } from "./aiVisibilityRuns";
import { hasDataforseoAccess } from "@/server/lib/provider-access";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

const CONSUMER_NOTE =
  "One consumer-site answer. Collects in any project market country except unsupportedLocationCodes.";
const LIVE_NOTE =
  "One answer from the model's live API with web search, at live API pricing. Collects in any project market country except unsupportedLocationCodes.";
const AI_ENGINE_NOTES: Record<Exclude<AiEngine, "gemini_api">, string> = {
  chatgpt: CONSUMER_NOTE,
  gemini: CONSUMER_NOTE,
  google_ai_overview:
    "The AI Overview on one Google results page. A page without an AI Overview is a no-answer result, not a missing brand.",
  google_ai_mode:
    "One answer from Google AI Mode, the AI tab of Google Search. Collects in every project market country.",
  claude: LIVE_NOTE,
  perplexity: LIVE_NOTE,
};

export async function getTracker(input: {
  projectId: string;
}): Promise<AiTrackerState> {
  const [config, competitors, recent, providerKey, project] = await Promise.all(
    [
      repo.getConfiguration(input.projectId),
      repo.listCompetitors(input.projectId),
      repo.listRuns(input.projectId, 10),
      hasDataforseoAccess(),
      repo.getProject(input.projectId),
    ],
  );
  // A run whose workflow stopped is failed here, so it never looks stuck.
  const runs = await Promise.all(recent.map((run) => reconcileAiRun(run)));
  const [observations, answered] = await Promise.all([
    repo.getObservationStatuses(runs.map((r) => r.id)),
    config
      ? repo.listAnsweredPromptIds(config.tracker.id)
      : Promise.resolve<string[]>([]),
  ]);
  const brands = project ? aiBrands(project, competitors) : [];
  const own = brands.find((b) => b.own);
  const capabilities = aiEngineSchema.options
    .filter((engine) => engine !== "gemini_api")
    .map((engine) => ({
      engine,
      label: AI_ENGINE_LABELS[engine],
      unsupportedLocationCodes: [...AI_UNSUPPORTED_LOCATIONS[engine]],
      maxPromptLength: 2000,
      note: AI_ENGINE_NOTES[engine],
      modelApi: aiEngineUsesModelApi(engine),
    }));
  const market = config?.tracker ?? project;
  const supportedInstallation = await followupsSupportedInstallation();
  const [country, geminiApiAccess] =
    market && supportedInstallation
      ? await Promise.all([followupMarket(market), getGeminiApiAccess(market)])
      : [null, null];
  const geminiApiAvailability = geminiApiAccess
    ? {
        available: geminiApiAccess.reason === null,
        reason: geminiApiAccess.reason,
      }
    : undefined;
  const followupAvailability = supportedInstallation
    ? await Promise.all(
        aiEngineSchema.options.filter(supportsFollowup).map(async (engine) => {
          const offer = country ? await followupOffer(engine, country) : null;
          const reason = offer
            ? offer.reason
            : "Explanations are not enabled for this country and language.";
          return { engine, available: reason === null, reason };
        }),
      )
    : undefined;
  const selected = config ? trackerEngines(config.tracker) : [];
  const providerConfigured = config?.tracker.followupsEnabled
    ? selected.every((engine) =>
        supportsFollowup(engine)
          ? followupAvailability?.some(
              (entry) => entry.engine === engine && entry.available,
            )
          : providerKey,
      )
    : !!providerKey;
  if (!config)
    return {
      configured: false,
      followupAvailability,
      geminiApiAvailability,
      tracker: null,
      topics: [],
      prompts: [],
      brands,
      engines: [],
      capabilities,
      recentRuns: [],
      providerConfigured,
    };
  const { tracker } = config;
  return {
    configured: true,
    followupAvailability,
    geminiApiAvailability,
    tracker: {
      id: tracker.id,
      projectId: tracker.projectId,
      enabled: tracker.enabled,
      followupsEnabled: tracker.followupsEnabled,
      geminiApiEnabled: tracker.geminiApiEnabled,
      geminiApiMaxCostUsd:
        tracker.geminiApiMaxCostMicros == null
          ? null
          : tracker.geminiApiMaxCostMicros / 1e6,
      followupsMaxCostUsd:
        tracker.followupsMaxCostMicros == null
          ? null
          : tracker.followupsMaxCostMicros / 1e6,
      locationCode: tracker.locationCode,
      languageCode: tracker.languageCode,
      scheduleInterval: tracker.scheduleInterval,
      nextCheckAt: tracker.nextCheckAt,
      lastSkipReason: tracker.lastSkipReason,
      createdAt: tracker.createdAt,
    },
    topics: aiTopics(config),
    prompts: config.prompts.map((p) => ({
      id: p.id,
      text: p.text,
      topic: p.topic,
      paused: p.paused,
      archived: p.archived,
      branded: !!own && aiPromptIsBranded(p.text, own),
      hasResults: answered.includes(p.id),
    })),
    brands,
    engines: trackerEngines(tracker),
    capabilities,
    recentRuns: runs.map((r) =>
      aiRunView(
        r,
        observations.filter((o) => o.runId === r.id),
      ),
    ),
    providerConfigured,
  };
}
