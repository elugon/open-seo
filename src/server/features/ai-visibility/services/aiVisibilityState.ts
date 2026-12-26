import { AiVisibilityError } from "./aiVisibilityErrors";
import { supportsFollowup } from "./aiVisibilityLegacyBilling";
import { followupsSupportedInstallation } from "./aiVisibilityFollowupConfig";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import {
  aiEngineUsesModelApi,
  aiEngineIsDiagnosticApi,
  type DiagnosticApiEngine,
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
import { publicFollowupStatus } from "./aiVisibilityConversationReads";
import { aiRunView } from "./aiVisibilityResultSet";
import { reconcileAiRun } from "./aiVisibilityRuns";
import { hasDataforseoAccess } from "@/server/lib/provider-access";
import { getDiagnosticApiAvailability } from "./aiVisibilityGeminiApiConfig";

const CONSUMER_NOTE =
  "One consumer-site answer. Collects in any project market country except unsupportedLocationCodes.";
const LIVE_NOTE =
  "One answer from the model's live API with web search, at live API pricing. Collects in any project market country except unsupportedLocationCodes.";
const AI_ENGINE_NOTES: Record<
  Exclude<AiEngine, DiagnosticApiEngine>,
  string
> = {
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
  beforeRunId?: string | null;
}): Promise<AiTrackerState> {
  const before = input.beforeRunId
    ? await repo.getRun(input.projectId, input.beforeRunId)
    : undefined;
  if (input.beforeRunId && !before)
    throw new AiVisibilityError(
      "RUN_NOT_FOUND",
      "This run is not available in the selected project.",
    );
  const pageSize = 10;
  const [config, competitors, recent, providerKey, project] = await Promise.all(
    [
      repo.getConfiguration(input.projectId),
      repo.listCompetitors(input.projectId),
      repo.listRuns(input.projectId, pageSize + 1, before ?? undefined),
      hasDataforseoAccess(),
      repo.getProject(input.projectId),
    ],
  );
  // A run whose workflow stopped is failed here, so it never looks stuck.
  const runs = await Promise.all(
    recent.slice(0, pageSize).map((run) => reconcileAiRun(run)),
  );
  const runIds = runs.map((r) => r.id);
  const [observations, followups, answered] = await Promise.all([
    repo.getObservationStatuses(runIds),
    repo.listCompletedFollowups(runIds),
    config
      ? repo.listAnsweredPromptIds(config.tracker.id)
      : Promise.resolve<string[]>([]),
  ]);
  const brands = project ? aiBrands(project, competitors) : [];
  const own = brands.find((b) => b.own);
  const capabilities = aiEngineSchema.options
    .filter((engine) => !aiEngineIsDiagnosticApi(engine))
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
  const availability =
    market && supportedInstallation
      ? await getDiagnosticApiAvailability(market)
      : undefined;
  const followupAvailability = supportedInstallation
    ? aiEngineSchema.options.filter(supportsFollowup).map((engine) => ({
        engine,
        available: false,
        reason:
          "Web conversation providers were retired. Web tracking uses DataForSEO.",
      }))
    : undefined;
  const providerConfigured = !!providerKey;
  if (!config)
    return {
      configured: false,
      followupAvailability,
      ...availability,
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
    ...availability,
    tracker: {
      id: tracker.id,
      projectId: tracker.projectId,
      enabled: tracker.enabled,
      followupsEnabled: tracker.followupsEnabled,
      geminiApiEnabled: tracker.geminiApiEnabled,
      openaiApiEnabled: tracker.openaiApiEnabled,
      openaiApiMaxCostUsd:
        tracker.openaiApiMaxCostMicros == null
          ? null
          : tracker.openaiApiMaxCostMicros / 1e6,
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
    nextBeforeRunId: recent.length > pageSize ? runs[pageSize - 1].id : null,
    recentRuns: runs.map((run) => {
      const rows = observations.filter((o) => o.runId === run.id);
      const engines = new Set<AiEngine>();
      for (const {
        runId,
        engine,
        methodology,
        modelVerification,
      } of followups) {
        if (
          runId === run.id &&
          methodology &&
          publicFollowupStatus(
            "completed",
            methodology === "openrouter",
            modelVerification,
          ) === "completed"
        )
          engines.add(engine);
      }
      return { ...aiRunView(run, rows), explanationEngines: [...engines] };
    }),
    providerConfigured,
  };
}
