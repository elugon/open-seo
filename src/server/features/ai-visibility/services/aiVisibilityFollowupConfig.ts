import {
  getOptionalEnvValue,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import { isEveryAppAuthMode } from "@/lib/auth-mode";
import {
  getIsoCountryCode,
  LOCATION_OPTIONS,
} from "@/shared/keyword-locations";
import {
  usdMicros,
  type AiEngine,
  type AiFollowupProvider,
} from "@/shared/ai-visibility";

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

const supportedMarkets = new Set([
  "ES:es",
  "DE:de",
  "CH:de",
  "GB:en",
  "AU:en",
  "US:en",
]);
export const followupVersion = 1;

export async function followupsSupportedInstallation() {
  return (
    !(await isHostedServerAuthMode()) &&
    !isEveryAppAuthMode(await getOptionalEnvValue("AUTH_MODE"))
  );
}

export async function followupMarket(market: {
  locationCode: number;
  languageCode: string;
}) {
  if (
    !(await followupsSupportedInstallation()) ||
    !LOCATION_OPTIONS.some(({ code }) => code === market.locationCode)
  )
    return null;
  const country = getIsoCountryCode(market.locationCode)?.toUpperCase();
  const id = `${country}:${market.languageCode}`;
  if (!country || !supportedMarkets.has(id)) return null;
  const enabled = await getOptionalEnvValue("AI_FOLLOWUP_MARKETS");
  return enabled?.split(",").some((item) => item.trim() === id)
    ? country
    : null;
}

function readRate(value: string | undefined) {
  return value && /^\d{1,2}(\.\d{1,6})?$/.test(value)
    ? usdMicros(Number(value))
    : null;
}

export async function followupOffer(engine: FollowupEngine, country: string) {
  const spec = followupProviders[engine];
  const [key, configRate, residentialRate] = await Promise.all([
    getOptionalEnvValue(spec.key),
    getOptionalEnvValue(spec.rate),
    engine === "gemini" && country !== "US"
      ? getOptionalEnvValue("AI_FOLLOWUP_APIFY_RESIDENTIAL_USD_PER_ANSWER")
      : Promise.resolve("0"),
  ]);
  if (!key?.trim())
    return { reason: "Provider credentials are missing." } as const;
  const rate = readRate(configRate);
  const residential = readRate(residentialRate);
  if (rate === null || rate === 0 || residential === null)
    return {
      reason: "The operator has not configured the provider's unit price.",
    } as const;
  return { ...spec, priceMicros: rate + residential, reason: null } as const;
}

export function followupQuestion(
  language: string,
  brand: { name: string; domain: string },
) {
  const target = JSON.stringify({ brand: brand.name, website: brand.domain });
  if (language === "es")
    return `La marca y su web son ${target}. Revisa tu respuesta anterior. ¿Mencionaste la marca y citaste su web? ¿Qué criterios y evidencia explican su presencia o ausencia? Si no sabes el motivo, dilo. Compara hasta dos alternativas de tu respuesta: qué dato verificable y qué página respaldaron cada elección, y qué evidencia equivalente te serviría sobre la marca. ¿Qué información faltaría en su web y en qué página? ¿Ayudaría una comparativa propia, con quién y con qué criterios? ¿Qué fuente de terceros respaldaría qué afirmación, o bastaría una fuente oficial? Separa las URLs que utilizaste antes, las consultadas ahora y las solo sugeridas. Si no revisaste una página, dilo. Prioriza hasta tres cambios concretos con su evidencia y cómo comprobarlos.`;
  if (language === "de")
    return `Marke und Website: ${target}. Prüfe deine vorige Antwort. Hast du die Marke erwähnt und ihre Website zitiert? Welche Kriterien und Belege erklären ihre Aufnahme oder Auslassung? Sage, wenn du den Grund nicht kennst. Vergleiche bis zu zwei deiner Empfehlungen: Welche überprüfbare Angabe und Seite stützten die Auswahl und welche gleichwertigen Belege wären für diese Marke hilfreich? Welche Information fehlt auf welcher Seite der Website? Wäre eine eigene Vergleichsseite hilfreich, mit wem und nach welchen Kriterien? Welche Drittquelle würde welche Aussage stützen, oder reicht eine offizielle Quelle? Trenne zuvor genutzte, neu aufgerufene und nur vorgeschlagene URLs. Sage, wenn du eine Seite nicht geprüft hast. Priorisiere bis zu drei konkrete Änderungen mit Belegen und einer Prüfmöglichkeit.`;
  return `The brand and its website are ${target}. Review your previous answer. Did you mention the brand and cite its site? What criteria and evidence explain its inclusion or omission? Say if you cannot determine why. Compare up to two alternatives you recommended: what verifiable fact and page supported each choice, and what equivalent evidence would help for this brand? What information would you need on its website and on which page? Would a comparison page help, against whom and by what criteria? Which third-party source would support which claim, or would an official source suffice? Separate URLs used before, checked now, and merely suggested. Say if you did not check a page. Prioritize up to three concrete changes, the evidence for each, and how to verify it.`;
}
