import { z } from "zod";
import { safeHttpUrl } from "@/shared/safe-url";
import type { AiEngine, AiWebEvidenceItem } from "@/shared/ai-visibility";
import type { LlmResponseResult } from "@/server/lib/dataforseoLlmSchemas";

const optionalMarkdown = z.string().max(1_000_000).nullish();
const sourceList = z.array(z.unknown()).max(2_000).nullish();
const resultSchema = z.object({
  datetime: z.string().max(100).nullish(),
  // ChatGPT and Gemini LLM Scraper fields.
  markdown: optionalMarkdown,
  sources: sourceList,
  search_results: z.unknown().optional(),
  fan_out_queries: z.unknown().optional(),
  // Google organic and AI Mode SERP field.
  items: z.array(z.unknown()).max(500).nullish(),
});
const aiOverviewElementSchema = z.object({
  type: z.string().nullish(),
  references: sourceList,
  // A shopping element's product cards, and its text with each card in place.
  markdown: optionalMarkdown,
  items: z
    .array(
      z.object({ title: z.string().nullish(), seller: z.string().nullish() }),
    )
    .max(500)
    .nullish(),
});
const aiOverviewSchema = z.object({
  type: z.literal("ai_overview"),
  markdown: optionalMarkdown,
  references: sourceList,
  items: z.array(aiOverviewElementSchema).max(500).nullish(),
});
const sourceSchema = z.object({
  url: z.string().max(16_384),
  title: z.string().max(10_000).transform(withoutNul).nullish(),
});

export interface AiCitation {
  url: string;
  domain: string;
  title: string | null;
  position: number;
}

export interface ParsedAiAnswer {
  webEvidence?: {
    search_results: AiWebEvidenceItem[] | null;
    fan_out_queries: AiWebEvidenceItem[] | null;
  };
  /** Null when the engine gave no answer (or Google showed no AI Overview). */
  answerMarkdown: string | null;
  /** Plain prose for brand matching; empty without an answer. */
  answerText: string;
  citations: AiCitation[];
  /** OpenRouter pages reported as consulted, independently of citation. */
  consultedSources?: AiCitation[];
  collectedAt: string | null;
}

/**
 * Normalize one DataForSEO task result. No URL fetches or model calls: all
 * evidence comes from the captured result. Returns null for an unreadable
 * result.
 */
export function parseDataforseoAnswer(
  raw: unknown,
  engine: AiEngine,
): ParsedAiAnswer | null {
  if (raw === null)
    return {
      answerMarkdown: null,
      answerText: "",
      citations: [],
      collectedAt: null,
      ...(engine === "chatgpt" && {
        webEvidence: { search_results: null, fan_out_queries: null },
      }),
    };
  const capture = resultSchema.safeParse(raw);
  if (!capture.success) return null;
  const result = capture.data;
  let markdown: string | null;
  let sources: unknown[];
  // An AI Mode answer comes back as an `ai_overview` item too.
  if (engine === "google_ai_overview" || engine === "google_ai_mode") {
    const overview = result.items
      ?.map((item) => aiOverviewSchema.safeParse(item))
      .find((item) => item.success)?.data;
    markdown = overview?.markdown
      ? withProductCards(overview.markdown, overview.items ?? [])
      : null;
    sources = [
      ...(overview?.references ?? []),
      ...(overview?.items ?? []).flatMap((item) => item.references ?? []),
      // A store or site the answer links to in its text is cited too, even
      // when Google lists no source for it.
      ...(markdown ? linkedPages(markdown) : []),
    ];
  } else {
    markdown = result.markdown ?? null;
    sources = result.sources ?? [];
  }
  const answer = normalizeAiAnswer(markdown, sources, result.datetime);
  if (engine === "chatgpt") {
    answer.webEvidence = {
      search_results: webEvidenceItems(result.search_results, (entry) => {
        const parsed = sourceSchema.safeParse(entry);
        if (!parsed.success) return null;
        const value = safeHttpUrl(withoutNul(parsed.data.url));
        if (!value || value.length > 4_096) return null;
        return {
          value,
          title: parsed.data.title?.slice(0, 512) ?? null,
        };
      }),
      fan_out_queries: webEvidenceItems(result.fan_out_queries, (entry) => {
        if (typeof entry !== "string" || entry.length > 2_000) return null;
        const value = withoutNul(entry);
        return value.trim() ? { value, title: null } : null;
      }),
    };
  }
  return answer;
}

function webEvidenceItems(
  input: unknown,
  normalize: (entry: unknown) => Omit<AiWebEvidenceItem, "position"> | null,
): AiWebEvidenceItem[] | null {
  if (!Array.isArray(input)) return null;
  return input.slice(0, 2_000).flatMap((entry, index) => {
    const item = normalize(entry);
    return item ? [{ ...item, position: index + 1 }] : [];
  });
}

export function normalizeAiAnswer(
  markdown: string | null,
  sources: unknown[],
  datetime?: string | null,
): ParsedAiAnswer {
  const cleanMarkdown = markdown ? withoutNul(markdown) : null;
  const answerText = cleanMarkdown ? markdownToText(cleanMarkdown) : "";
  return {
    answerMarkdown: answerText.trim() ? cleanMarkdown : null,
    answerText: answerText.trim() ? answerText : "",
    citations: citationsFrom(sources),
    collectedAt: dateOrNull(datetime),
  };
}

/**
 * Pages the answer links to in its text, leaving out images and Google's own
 * links: redirects that hide where they go, and Google Shopping pages.
 */
function linkedPages(markdown: string): { url: string }[] {
  return Array.from(
    markdown.matchAll(
      /(?<!!)\[(?:[^[\]]|\[[^\]]*\])*\]\((https?:\/\/[^)\s]+)\)/g,
    ),
    ([, url]) => ({ url }),
  ).filter(({ url }) => isExternalGoogleAnswerLink(url));
}

export function isExternalGoogleAnswerLink(url: string): boolean {
  return !/^https?:\/\/([a-z0-9-]+\.)*google\.com\//i.test(url);
}

/** A product card in a shopping element: `[![name](image)](product page)`. */
const PRODUCT_CARD = /\[!\[([^\]]*)\]\([^)\s]*\)\]\([^)\s]*\)\s*/g;

/**
 * Google AI Mode shows product cards, each with a product's name and a store.
 * DataForSEO leaves the cards out of the answer's markdown and keeps them in
 * the shopping element, whose markdown is the same text with each card in
 * place. This puts each card back as its name and store, which are text the
 * answer shows.
 */
function withProductCards(
  markdown: string,
  elements: z.infer<typeof aiOverviewElementSchema>[],
): string {
  for (const element of elements) {
    const cards = element.markdown;
    if (element.type !== "ai_overview_shopping" || !cards) continue;
    markdown = markdown.replace(cards.replace(PRODUCT_CARD, ""), () => {
      let card = 0;
      // The cards and the products are in the same order. A card's own name
      // is HTML-escaped, so the product's title is used when there is one.
      return cards.replace(PRODUCT_CARD, (_, name: string) => {
        const product = element.items?.[card++];
        const store = product?.seller ? ` · ${product.seller}` : "";
        return `**${product?.title ?? name}**${store}\n\n`;
      });
    });
  }
  return markdown;
}

/**
 * Normalize one live LLM Responses answer. The message sections hold the
 * answer, and their annotations hold the cited pages.
 */
export function parseLlmResponseAnswer(
  result: LlmResponseResult,
): ParsedAiAnswer {
  const sections = (result.items ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.sections ?? []);
  return normalizeAiAnswer(
    sections
      .map((section) => section.text ?? "")
      .filter(Boolean)
      .join("\n\n"),
    sections.flatMap((section) => section.annotations ?? []),
  );
}

/** Postgres text columns reject NUL, which scraped answers and titles can carry. */
function withoutNul(text: string): string {
  return text.replaceAll("\0", "");
}

function dateOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

/**
 * Plain answer prose for brand matching. Citation pills (`[1]`, `[example.com]`)
 * are evidence of a source, not a textual mention, so they are removed.
 */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)\s]*\)/g, "")
    .replace(
      /\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/[^)\s]+)\)/g,
      (_, label: string, url: string) =>
        citationPill(label, url) ? "" : label,
    )
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*+-]\s+/gm, "$1");
}

function citationPill(label: string, url: string): boolean {
  const text = label
    .replace(/^\[|\]$/g, "")
    .trim()
    .toLowerCase();
  if (/^\d+$/.test(text)) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return text.replace(/^www\./, "") === host.replace(/^www\./, "");
  } catch {
    return false;
  }
}

/** Safe, de-duplicated source URLs with tracking parameters removed. */
export function citationsFrom(list: unknown[]): AiCitation[] {
  const citations = new Map<string, AiCitation>();
  for (const item of list) {
    const source = sourceSchema.safeParse(item);
    const safe = source.success ? safeHttpUrl(source.data.url) : null;
    if (!source.success || !safe) continue;
    const url = new URL(safe);
    url.hash = "";
    // Snapshot keys before deleting: the URLSearchParams iterator is live.
    for (const key of Array.from(url.searchParams.keys()))
      if (
        /^utm_/i.test(key) ||
        ["gclid", "fbclid", "msclkid"].includes(key.toLowerCase())
      )
        url.searchParams.delete(key);
    const normalized = url.toString();
    const existing = citations.get(normalized);
    if (existing) {
      existing.title ??= source.data.title ?? null;
      continue;
    }
    citations.set(normalized, {
      url: normalized,
      domain: url.hostname,
      title: source.data.title ?? null,
      position: citations.size + 1,
    });
  }
  return [...citations.values()];
}
