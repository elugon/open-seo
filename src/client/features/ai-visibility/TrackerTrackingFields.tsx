import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import { useId } from "react";
import { cn } from "cn";
import { Info, TriangleAlert } from "lucide-react";
import { followupCostUsd } from "./FollowupCostDetails";
import { EngineLabel } from "./EngineLabel";
import { Checkbox } from "@/client/components/ui/checkbox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/client/components/ui/tooltip";
import { ProjectMarketFields } from "@/client/features/projects/ProjectMarketFields";
import {
  AI_UNSUPPORTED_LOCATIONS,
  aiCountryLabel,
  type AiCapability,
  type AiEngine,
  type AiTrackerState,
} from "@/shared/ai-visibility";

export type TrackerDraft = {
  locationCode: number;
  languageCode: string;
  followupsEnabled: boolean;
  geminiApiEnabled: boolean;
  openaiApiEnabled: boolean;
  renewOpenaiLimit: boolean;
  engines: AiEngine[];
  topic: { name: string; prompts: string[] };
};

export const MAX_PROMPTS_PER_ADDITION = 5;

export function TrackerTrackingFields({
  state,
  value,
  onChange,
  disabled,
}: {
  state: AiTrackerState;
  value: TrackerDraft;
  onChange: (value: TrackerDraft) => void;
  // Base UI checkboxes aren't native inputs, so a disabled <fieldset> misses them.
  disabled: boolean;
}) {
  const country = aiCountryLabel(value.locationCode);
  const followupLabelId = useId();
  const followupHelpId = useId();
  const apiId = useId();
  const apiHelpId = useId();
  const currentMarket =
    value.locationCode === state.tracker?.locationCode &&
    value.languageCode === state.tracker?.languageCode;
  const showFollowups = state.tracker?.followupsEnabled;
  const openai = state.openaiApiAvailability;
  const showExperiments =
    openai ||
    state.tracker?.openaiApiEnabled ||
    state.tracker?.geminiApiEnabled;
  const openaiUnavailable =
    (currentMarket || !state.tracker) && !openai?.available;
  const unavailableFollowups = currentMarket
    ? state.followupAvailability?.filter(
        ({ engine, available }) => value.engines.includes(engine) && !available,
      )
    : undefined;
  const engineGroup = (
    title: string,
    help: string,
    capabilities: AiCapability[],
  ) => (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`About ${title.toLowerCase()}`}
                className="text-muted-foreground"
              />
            }
          >
            <Info className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{help}</TooltipContent>
        </Tooltip>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {capabilities.map((capability) => {
          const unavailable = AI_UNSUPPORTED_LOCATIONS[
            capability.engine
          ].includes(value.locationCode);
          return (
            <Tooltip key={capability.engine} disabled={!unavailable}>
              <TooltipTrigger
                render={
                  <label
                    className={cn(
                      "flex items-center gap-3 rounded-lg border p-3 border-border",
                      unavailable
                        ? "cursor-not-allowed opacity-50"
                        : "cursor-pointer",
                    )}
                  />
                }
              >
                <Checkbox
                  checked={value.engines.includes(capability.engine)}
                  disabled={disabled || unavailable}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      engines: checked
                        ? [...value.engines, capability.engine]
                        : value.engines.filter(
                            (engine) => engine !== capability.engine,
                          ),
                    })
                  }
                />
                <span className="text-sm font-medium">
                  <EngineLabel
                    engine={capability.engine}
                    label={capability.label}
                  />
                </span>
                {unavailable && (
                  <TriangleAlert className="ml-auto size-4 text-muted-foreground" />
                )}
              </TooltipTrigger>
              <TooltipContent>
                {capability.label} can't collect answers in {country}.
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
  return (
    <section className="space-y-5">
      {engineGroup(
        "Scraped responses",
        "Answers as users see them in each AI app.",
        state.capabilities.filter(
          ({ engine, modelApi }) =>
            !aiEngineIsDiagnosticApi(engine) && !modelApi,
        ),
      )}
      {engineGroup(
        "API responses",
        "Answers from each model's API, with web search.",
        state.capabilities.filter(
          ({ engine, modelApi }) =>
            !aiEngineIsDiagnosticApi(engine) && modelApi,
        ),
      )}
      <ProjectMarketFields
        value={value}
        onChange={(market) =>
          onChange({
            ...value,
            ...market,
            // Drop engines that cannot collect in the new country.
            engines: value.engines.filter(
              (engine) =>
                !AI_UNSUPPORTED_LOCATIONS[engine].includes(market.locationCode),
            ),
          })
        }
      />
      {showExperiments && (
        <details className="space-y-3 rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            Advanced · Manual experiments
          </summary>
          <p className="text-muted-foreground">
            Scheduled checks and ordinary runs collect web answers only. Saved
            API explanations remain available in history.
          </p>
          {(openai || state.tracker?.openaiApiEnabled) && (
            <div className="space-y-2">
              <label className="flex items-start gap-3">
                <Checkbox
                  className="mt-0.5"
                  aria-labelledby={apiId}
                  aria-describedby={apiHelpId}
                  checked={value.openaiApiEnabled}
                  disabled={
                    disabled || (openaiUnavailable && !value.openaiApiEnabled)
                  }
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      openaiApiEnabled: checked,
                      renewOpenaiLimit: false,
                    })
                  }
                />
                <span>
                  <span id={apiId} className="block font-medium">
                    Allow OpenAI API experiments
                  </span>
                  <span id={apiHelpId} className="text-muted-foreground">
                    Each experiment requires your confirmation and adds a
                    separate OpenRouter conversation to a manual run.
                    {openaiUnavailable && openai?.reason && (
                      <span className="mt-1 block text-xs">
                        {openai.reason}
                      </span>
                    )}
                  </span>
                </span>
              </label>
              {value.openaiApiEnabled && state.tracker?.openaiApiEnabled && (
                <div className="space-y-2 pl-7">
                  {state.tracker.openaiApiMaxCostUsd != null && (
                    <p className="text-muted-foreground">
                      Current API limit per experiment{" "}
                      {followupCostUsd(state.tracker.openaiApiMaxCostUsd)}
                    </p>
                  )}
                  <label className="flex items-center gap-3">
                    <Checkbox
                      checked={value.renewOpenaiLimit}
                      disabled={disabled || openaiUnavailable}
                      onCheckedChange={(checked) =>
                        onChange({ ...value, renewOpenaiLimit: checked })
                      }
                    />
                    Review a new limit for all active prompts
                  </label>
                </div>
              )}
            </div>
          )}
          {state.tracker?.geminiApiEnabled && (
            <label className="flex items-start gap-3">
              <Checkbox
                className="mt-0.5"
                checked={value.geminiApiEnabled}
                disabled={disabled || !value.geminiApiEnabled}
                onCheckedChange={(checked) =>
                  onChange({ ...value, geminiApiEnabled: checked })
                }
              />
              <span>
                <span className="block font-medium">
                  Legacy Gemini API permission
                </span>
                <span className="text-muted-foreground">
                  Inactive. Uncheck to remove the saved permission. New Gemini
                  API experiments are unavailable.
                </span>
              </span>
            </label>
          )}
        </details>
      )}
      {showFollowups && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <label className="flex items-start gap-3">
            <Checkbox
              className="mt-0.5"
              aria-labelledby={followupLabelId}
              aria-describedby={followupHelpId}
              checked={value.followupsEnabled}
              disabled={disabled || !value.followupsEnabled}
              onCheckedChange={(checked) =>
                onChange({ ...value, followupsEnabled: checked })
              }
            />
            <span>
              <span id={followupLabelId} className="block text-sm font-medium">
                Legacy web follow-ups
              </span>
              <span
                id={followupHelpId}
                className="block text-sm text-muted-foreground"
              >
                New web follow-ups have been retired. Turn this setting off to
                clear it from the tracker. Saved explanations remain readable.
              </span>
            </span>
          </label>
          {value.followupsEnabled && !!unavailableFollowups?.length && (
            <ul className="space-y-1 pl-7 text-xs text-muted-foreground">
              {unavailableFollowups.map(({ engine, reason }) => (
                <li
                  key={engine}
                  className="flex flex-wrap items-center gap-x-2"
                >
                  <EngineLabel engine={engine} />
                  <span>
                    {reason ?? "Follow-ups unavailable in this market."}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
