import {
  getIsoCountryCode,
  LOCATION_OPTIONS,
  SERP_LANGUAGE_OPTIONS,
} from "@/shared/keyword-locations";
import { supportsWebSearchCountry } from "@/shared/prompt-search-countries";

import type { AiEngine, AiModelApiEngine } from "./ai-visibility";

const diagnosticUnsupportedLocations = LOCATION_OPTIONS.filter(
  ({ code }) => getIsoCountryCode(code).toUpperCase() !== "ES",
).map(({ code }) => code);

/**
 * Countries from the shared market list that DataForSEO cannot collect for an
 * engine. Keep in sync with each engine's DataForSEO locations endpoint.
 */
export const AI_UNSUPPORTED_LOCATIONS: Record<AiEngine, readonly number[]> = {
  chatgpt: [
    2016, 2162, 2166, 2184, 2275, 2316, 2344, 2446, 2531, 2534, 2535, 2570,
    2574, 2580, 2612, 2772, 2831, 2832, 2833, 2862,
  ],
  gemini: [],
  gemini_api: diagnosticUnsupportedLocations,
  openai_api: diagnosticUnsupportedLocations,
  google_ai_overview: [],
  // AI Mode has no locations endpoint of its own. Every country and language
  // in the shared market list had returned an answer by 2026-11-13.
  google_ai_mode: [],
  claude: liveUnsupportedLocations("claude"),
  perplexity: liveUnsupportedLocations("perplexity"),
};

/** Countries a live engine's web search does not accept. */
function liveUnsupportedLocations(engine: AiModelApiEngine): number[] {
  return LOCATION_OPTIONS.filter(
    (option) =>
      !supportsWebSearchCountry(
        engine,
        getIsoCountryCode(option.code).toUpperCase(),
      ),
  ).map((option) => option.code);
}

/** The selected engines that cannot collect in this country. */
export function aiEnginesWithoutLocation(
  engines: readonly AiEngine[],
  locationCode: number,
): AiEngine[] {
  return engines.filter((engine) =>
    AI_UNSUPPORTED_LOCATIONS[engine].includes(locationCode),
  );
}

export function aiCountryLabel(locationCode: number): string {
  return (
    LOCATION_OPTIONS.find((option) => option.code === locationCode)?.label ??
    `Location ${locationCode}`
  );
}

/** "Bulgaria · Bulgarian" */
export function aiMarketLabel(market: {
  locationCode: number;
  languageCode: string;
}): string {
  const language =
    SERP_LANGUAGE_OPTIONS.find((option) => option.code === market.languageCode)
      ?.label ?? market.languageCode;
  return `${aiCountryLabel(market.locationCode)} · ${language}`;
}
