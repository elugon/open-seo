import { z } from "zod";
import {
  isExternalGoogleAnswerLink,
  normalizeAiAnswer,
} from "./dataforseoEvidence";

const text = z.string().max(1_000_000).nullish();
const referenceIndex = z.number().int().nonnegative();
const blocks = z.array(z.unknown()).max(500).nullish();
const resultTitle = z.object({ title: text });
const blockSchema = z.object({
  type: z.string().nullish(),
  title: text,
  snippet: text,
  snippet_links: z
    .array(z.object({ link: z.string().max(16_384) }))
    .max(2_000)
    .nullish(),
  code: text,
  code_block: z.object({ code: text }).nullish(),
  table: z
    .array(z.array(z.string().max(10_000)).max(100))
    .max(500)
    .nullish(),
  shopping_result: resultTitle.nullish(),
  local_result: resultTitle.nullish(),
  reference_indexes: z.array(referenceIndex).max(2_000).nullish(),
  list: blocks,
  text_blocks: blocks,
});

export const serpTokenSchema = z.string().min(1).max(16_384);
export const serpResultSchema = z.object({
  search_metadata: z.object({
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .nullish(),
    status: z.enum(["Success", "Error", "Processing", "Queued"]),
    processed_at: z.string().max(100).nullish(),
  }),
  error: z.string().nullish(),
  text_blocks: blocks,
  references: z
    .array(
      z.object({
        index: referenceIndex,
        link: z.string().max(16_384),
        title: z.string().max(10_000).nullish(),
      }),
    )
    .max(2_000)
    .nullish(),
  subsequent_request_token: serpTokenSchema.nullish(),
});

export function normalizeSerpConversationAnswer(
  result: z.infer<typeof serpResultSchema>,
) {
  // Google links these indexes to individual answer blocks. The reconstructed
  // Markdown also contains citation labels and a bibliography.
  const citedIndexes = new Set<number>();
  const linkedURLs = new Set<string>();
  const referenceByIndex = new Map(
    result.references?.map(({ index, link, title }) => [
      index,
      { url: link, title },
    ]),
  );
  function visibleBlock(value: unknown, depth: number): string {
    if (depth > 12) return "";
    const parsed = blockSchema.safeParse(value);
    if (!parsed.success) return "";
    const block = parsed.data;
    const label =
      block.title ?? block.shopping_result?.title ?? block.local_result?.title;
    const children = [...(block.list ?? []), ...(block.text_blocks ?? [])];
    const visible = [
      label,
      block.snippet,
      block.code ?? block.code_block?.code,
      block.table?.map((row) => row.join(" | ")).join("\n"),
      ...children.map((child) => visibleBlock(child, depth + 1)),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (block.snippet?.trim()) {
      for (const { link } of block.snippet_links ?? []) {
        if (isExternalGoogleAnswerLink(link)) linkedURLs.add(link);
      }
    }
    if (visible) {
      for (const index of block.reference_indexes ?? [])
        citedIndexes.add(index);
    }
    return visible;
  }
  const markdown = result.text_blocks
    ?.map((block) => visibleBlock(block, 0))
    .filter(Boolean)
    .join("\n\n");
  return normalizeAiAnswer(
    markdown ?? null,
    [
      ...[...citedIndexes]
        .map((index) => referenceByIndex.get(index))
        .filter(Boolean),
      ...[...linkedURLs].map((url) => ({ url })),
    ],
    result.search_metadata.processed_at,
  );
}
