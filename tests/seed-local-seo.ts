import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { drizzle } from "drizzle-orm/d1";
import {
  localProfileSnapshots,
  localActivities,
} from "../src/db/local-profile.schema";
import {
  buildLocalGrid,
  localGridZoom,
  LOCAL_RANK_DEPTH,
  LocalPointStatus,
  LocalScanStatus,
} from "../src/shared/local-seo";
import { organization, member, user } from "../src/db/better-auth-schema";
import { projects, projectAccessAssignments } from "../src/db/app.schema";
import { reports } from "../src/db/reports.schema";
import {
  localRankTrackers,
  localRankConfigs,
  localRankKeywords,
  localRankChecks,
  localRankScans,
  localRankBusinesses,
  localRankPoints,
  localRankResults,
} from "../src/db/local-seo.schema";
import {
  projectId,
  terrassa,
  valencia,
  reportId,
  shareToken,
} from "./local-seo-fixture";

const path = process.env.OPENSEO_TEST_PERSIST_DIR;
if (
  !path ||
  !/openseo-local-seo-(cloudflare_access|password)-[a-f0-9]{16}$/.test(path)
) {
  throw new Error("Seeding requires an isolated Playwright D1");
}
const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
  persist: { path: join(path, "v3") },
  remoteBindings: false,
});
const db = drizzle(env.DB);
const organizationId = "shared-workspace";
const createdAt = new Date("2026-12-11T09:00:00Z");
const center = { latitude: 41.56, longitude: 2.012 };

async function seedOffice(
  id: string,
  city: string,
  coords: typeof center,
  gridSize: number,
  checks: number,
) {
  const spacingKm = gridSize === 5 ? 2 : 1;
  const tracker = {
    id,
    projectId,
    title: "TaxFactory",
    alias: city,
    address: city + ", España",
    cid: id,
    ...coords,
    gridSize,
    spacingKm,
    languageCode: "es",
    createdAt: createdAt.toISOString(),
  };
  await db.insert(localRankTrackers).values(tracker);
  const keywordId = crypto.randomUUID();
  await db.insert(localRankKeywords).values({
    id: keywordId,
    trackerId: id,
    keyword: `asesor fiscal ${city.toLowerCase()}`,
  });
  await db.insert(localActivities).values(
    [true, false].map((shared) => ({
      id: crypto.randomUUID(),
      trackerId: id,
      category: "Servicios" as const,
      occurredOn: "2026-12-11",
      createdAt: createdAt.toISOString(),
      shared,
      description: shared
        ? "Revisión de servicios de " + city
        : "Nota interna de " + city,
    })),
  );
  for (let i = 0; i < checks; i++) {
    const date = new Date(
      createdAt.getTime() + 14 * (i - checks + 5) * 86400000,
    ).toISOString();
    const check = {
      id: crypto.randomUUID(),
      projectId,
      trackerId: id,
      status: LocalScanStatus.Completed,
      createdAt: date,
      completedAt: date,
    };
    const scan = {
      ...check,
      id: crypto.randomUUID(),
      checkId: check.id,
      keywordId,
    };
    const businesses = [
      "TaxFactory",
      "Consultoría Alba",
      "Gestoría del Centro",
      "Fiscal Norte",
      "Asesoría Vega",
      "Gestió Legal",
      "Salas y Asociados",
      "Tributaria",
      "Pérez y Soler",
      "Fiscalia",
      "Grupo Vall",
      "Asesores Sur",
    ].map((title, index) => {
      const cid = index === 0 ? id : "rival-" + index;
      return {
        id: crypto.randomUUID(),
        scanId: scan.id,
        identity: "cid:" + cid,
        cid,
        title,
        rating: 4.7,
        reviews: 52 + i,
      };
    });
    const grid = buildLocalGrid(coords, gridSize, spacingKm).map(
      (p, index) => ({
        ...p,
        id: crypto.randomUUID(),
        scanId: scan.id,
        status: LocalPointStatus.Completed,
        rank: index === 4 || index === 9 ? null : 1 + ((index * 7 + i) % 12),
        resultsCount:
          index === 4
            ? businesses.length - 1
            : index === 9
              ? 0
              : businesses.length,
        collectedAt: date,
      }),
    );
    await db.batch([
      db.insert(localRankChecks).values(check),
      db.insert(localRankConfigs).values({
        checkId: check.id,
        ...coords,
        gridSize,
        spacingKm,
        zoom: localGridZoom(spacingKm, coords.latitude),
        languageCode: "es",
        device: "mobile",
        depth: LOCAL_RANK_DEPTH,
      }),
      db.insert(localProfileSnapshots).values({
        checkId: check.id,
        capturedAt: date,
        status: "completed",
        category: "Asesor fiscal",
        rating: 4.7,
        reviews: 52 + i,
        photos: 12 + i,
        website: "https://taxfactory.example.com",
      }),
      db.insert(localRankScans).values(scan),
      db.insert(localRankBusinesses).values(businesses),
      ...grid.map((point) => db.insert(localRankPoints).values(point)),
      ...grid
        .filter((point) => point.resultsCount > 0)
        .map((point) =>
          db.insert(localRankResults).values(
            businesses
              .slice(point.rank === null ? 1 : 0)
              .map(({ id: businessId }, index) => ({
                id: crypto.randomUUID(),
                pointId: point.id,
                businessId,
                rank:
                  point.rank === null
                    ? index + 1
                    : index === 0
                      ? point.rank
                      : index >= point.rank
                        ? index + 1
                        : index,
              })),
          ),
        ),
    ]);
  }
}

async function seed() {
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: "TaxFactory",
    createdAt,
  });
  await db.insert(projects).values({
    id: projectId,
    organizationId,
    name: "TaxFactory",
    domain: "taxfactory.example.com",
    languageCode: "es",
    locationCode: 2724,
  });
  const config = {
    version: 1,
    center: { lat: center.latitude, lng: center.longitude },
    keywords: [3, 5].map((size) => ({
      keyword: size === 3 ? "asesor fiscal terrassa" : "gestoría terrassa",
      points: buildLocalGrid(center, size, 1).map(
        ({ row, col, latitude: lat, longitude: lng }, i) => ({
          row,
          col,
          lat,
          lng,
          rank: size === 3 ? i + 1 : i === 0 ? null : 7,
        }),
      ),
    })),
  };
  const html = `<!doctype html><html lang="es"><body><h1>TaxFactory · Terrassa</h1>
    <figure data-widget="rank-grid"><script type="application/json">${JSON.stringify(config)}</script>
    <svg viewBox="0 0 300 300"><text y="20">Resultados de Terrassa</text></svg></figure>
    <script>document.body.textContent='Unsafe script ran'</script></body></html>`;
  await db.insert(reports).values({
    id: reportId,
    projectId,
    title: "Informe local",
    summary: "Terrassa",
    html,
    sizeBytes: Buffer.byteLength(html),
    createdBy: "Playwright",
    createdByUserId: "owner",
    shareToken,
    sharedAt: createdAt.toISOString(),
  });
  if (process.env.AUTH_MODE === "password") return;
  for (const role of ["collaborator", "viewer"] as const) {
    const memberId = organizationId + ":" + role;
    await db
      .insert(user)
      .values({ id: role, name: role, email: role + "@example.com" });
    await db.insert(member).values({
      id: memberId,
      userId: role,
      organizationId,
      role: "member",
      createdAt,
    });
    await db
      .insert(projectAccessAssignments)
      .values({ projectId, memberId, role });
  }
  await seedOffice(terrassa, "Terrassa", center, 5, 26);
  await seedOffice(
    valencia,
    "Valencia",
    { latitude: 39.47, longitude: -0.376 },
    3,
    1,
  );
}
try {
  await seed();
} finally {
  await dispose();
}
