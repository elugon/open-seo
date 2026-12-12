// DataForSEO's Google business_data endpoints take the coordinate radius in
// meters (clamped to 200-199,999), while business_listings/search takes
// kilometers. Everything here speaks kilometers and converts at the edge.
const BUSINESS_DATA_MIN_RADIUS_M = 200;
const BUSINESS_DATA_MAX_RADIUS_M = 199999;
const BUSINESS_DATA_DEFAULT_RADIUS_KM = 10;

export function formatCoordinate(value: number): string {
  return Number(value.toFixed(7)).toString();
}

/** "lat,lng,radius" with the radius in meters, as Google business_data wants. */
export function formatBusinessDataCoordinate(near: {
  latitude: number;
  longitude: number;
  radiusKm?: number;
}): string {
  const radius = Math.min(
    BUSINESS_DATA_MAX_RADIUS_M,
    Math.max(
      BUSINESS_DATA_MIN_RADIUS_M,
      Math.round((near.radiusKm ?? BUSINESS_DATA_DEFAULT_RADIUS_KM) * 1000),
    ),
  );
  return `${formatCoordinate(near.latitude)},${formatCoordinate(near.longitude)},${radius}`;
}

export type ResolvedBusinessIdentifier = {
  keyword?: string;
  cid?: string;
  placeId?: string;
};

/**
 * my_business_info and my_business_updates accept only `keyword`, which carries
 * the other identifiers through DataForSEO's documented `cid:` / `place_id:`
 * prefixes.
 */
export function businessIdentifierKeyword(
  identifier: ResolvedBusinessIdentifier,
): string {
  if (identifier.cid != null) return `cid:${identifier.cid}`;
  if (identifier.placeId != null) return `place_id:${identifier.placeId}`;
  return identifier.keyword ?? "";
}
