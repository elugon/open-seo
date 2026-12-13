import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { BackLink, PageHeader } from "@/client/components/PageHeader";
import { OfficeSelector } from "@/client/features/local-seo/OfficeSelector";
import { pageHead } from "@/client/lib/pageHead";
import mapLibreCss from "maplibre-gl/dist/maplibre-gl.css?url";
import leafletCss from "leaflet/dist/leaflet.css?url";
import localRankMapCss from "@/client/features/local-seo/local-rank-map.css?url";
import { distanceUnitQueryOptions } from "@/client/features/settings/distanceUnitQueries";
import { queryClient } from "@/client/tanstack-db/queryClient";

export const Route = createFileRoute("/_app/p/$projectId/local-seo")({
  head: () => ({
    ...pageHead("SEO local"),
    links: [
      { rel: "stylesheet", href: leafletCss },
      { rel: "stylesheet", href: mapLibreCss },
      { rel: "stylesheet", href: localRankMapCss },
    ],
  }),
  // Distances show in the user's unit (see useDistanceUnit).
  loader: () => queryClient.ensureQueryData(distanceUnitQueryOptions()),
  component: LocalSeoLayout,
});
function LocalSeoLayout() {
  const { projectId, trackerId } = useParams({ strict: false });
  return (
    <div
      lang="es"
      className="h-full min-w-0 overflow-auto px-4 py-4 pb-24 md:px-6 md:py-6 md:pb-8"
    >
      <div className="mx-auto max-w-7xl space-y-4">
        <PageHeader
          title="SEO local"
          description={
            trackerId
              ? undefined
              : "Posicionamiento de tus oficinas en Google Maps"
          }
          backLink={
            projectId && trackerId ? (
              <BackLink to="/p/$projectId/local-seo" params={{ projectId }}>
                Todas las oficinas
              </BackLink>
            ) : undefined
          }
        />
        {projectId && trackerId && (
          <OfficeSelector
            key={trackerId}
            projectId={projectId}
            trackerId={trackerId}
          />
        )}
        <Outlet />
      </div>
    </div>
  );
}
