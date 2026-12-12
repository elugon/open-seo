import { z } from "zod";
import { AppError } from "@/server/lib/errors";
import { readPath } from "@/server/mcp/table";

import {
  formatCoordinate,
  type ResolvedBusinessIdentifier,
} from "@/server/lib/dataforseo/business-location";

export const businessDataNearSchema = z
  .object({
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .describe("Latitude of the search center."),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .describe("Longitude of the search center."),
    radiusKm: z
      .number()
      .min(0.2)
      .max(199)
      .optional()
      .describe(
        "Search radius around the center, in kilometers (0.2-199). Defaults to 10.",
      ),
  })
  .describe(
    "Coordinate to search from. Use it when the business name is ambiguous; otherwise locationCode is enough.",
  );

export const businessIdentifierInputSchema = {
  businessName: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Business name as it appears on Google. Supply exactly one of businessName, cid, or placeId.",
    ),
  cid: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Google-defined business CID (from get_local_serp_results rows). Most precise identifier.",
    ),
  placeId: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe("Google Maps place_id (from get_local_serp_results rows)."),
} as const;

/** Validates the exactly-one-identifier rule the business_data endpoints need. */
export function resolveBusinessIdentifier(args: {
  businessName?: string;
  cid?: string;
  placeId?: string;
}): ResolvedBusinessIdentifier {
  const supplied = [args.businessName, args.cid, args.placeId].filter(
    (value) => value != null,
  );
  if (supplied.length !== 1) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Provide exactly one business identifier: businessName, cid, or placeId.",
    );
  }
  return { keyword: args.businessName, cid: args.cid, placeId: args.placeId };
}

/**
 * Allowlist projection for provider rows. Full DataForSEO rows carry image
 * URLs, xpaths, and tracking blobs that overflow MCP clients' tool-result
 * budgets; each tool declares the fields its consumers actually read.
 */
export function pickRowFields(
  row: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  const trimmed: Record<string, unknown> = {};
  for (const field of fields) {
    const value = readPath(row, field);
    if (value !== undefined) trimmed[field] = value;
  }
  return trimmed;
}

/** "lat,lng" with an optional trailing map zoom, as the Maps SERP wants. */
export function formatLocalSerpCoordinate(near: {
  latitude: number;
  longitude: number;
  zoom?: number;
}): string {
  const coordinate = `${formatCoordinate(near.latitude)},${formatCoordinate(near.longitude)}`;
  return near.zoom == null ? coordinate : `${coordinate},${near.zoom}z`;
}
