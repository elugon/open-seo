import { z } from "zod";
import { createDataforseoClient } from "@/server/lib/dataforseo";
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import { localBusinessSchema } from "@/types/schemas/local-seo";
// A Google Maps result. Ads and results without coordinates fail the parse
// and are left out.
const mapsListingSchema = z.object({
  type: z.literal("maps_search"),
  title: z.string(),
  cid: z.string().nullish(),
  place_id: z.string().nullish(),
  address: z.string().nullish(),
  latitude: z.number(),
  longitude: z.number(),
  category: z.string().nullish(),
  rating: z
    .object({
      value: z.number().nullish(),
      votes_count: z.number().nullish(),
    })
    .nullish(),
});

const LISTING_RESULTS = 20;
const STARTER_KEYWORDS = 5;

/** Up to five starter keywords: the project's top rank-tracking keywords,
 *  then the listing's primary Google category in any slots left. Additional
 *  categories are left out: owners list loosely related ones ("band",
 *  "art studio"). */
function starterKeywords(
  tracked: string[],
  category: string | null | undefined,
  languageCode: string,
) {
  const keyword = category?.trim().toLowerCase();
  const fromCategory = keyword
    ? [
        keyword,
        `${keyword} ${languageCode.startsWith("es") ? "cerca de mí" : "near me"}`,
      ]
    : [];
  return [...new Set([...tracked, ...fromCategory])].slice(0, STARTER_KEYWORDS);
}

/** The Google Maps listings matching a business name in a city, so the user
 *  can pick their branch of a chain. */
export async function lookupBusiness(
  projectId: string,
  query: string,
  locationName: string,
  languageCode: string,
  customer: BillingCustomerContext,
) {
  const [items, trackedKeywords] = await Promise.all([
    createDataforseoClient(customer).serp.local({
      keyword: query,
      locationName,
      languageCode,
      searchType: "maps",
      device: "desktop",
      depth: LISTING_RESULTS,
    }),
    RankTrackingRepository.getTopKeywordsForProject(
      projectId,
      STARTER_KEYWORDS,
    ),
  ]);
  return items.flatMap((item) => {
    const parsed = mapsListingSchema.safeParse(item);
    if (!parsed.success) return [];
    const row = parsed.data;
    return [
      {
        business: localBusinessSchema.parse({
          title: row.title,
          cid: row.cid ?? null,
          placeId: row.place_id ?? null,
          address: row.address ?? null,
          latitude: row.latitude,
          longitude: row.longitude,
        }),
        category: row.category ?? null,
        rating: row.rating?.value ?? null,
        reviews: row.rating?.votes_count ?? null,
        suggestedKeywords: starterKeywords(
          trackedKeywords,
          row.category,
          languageCode,
        ),
      },
    ];
  });
}
