import { useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Grid3x3, Pencil, Play, Settings2 } from "lucide-react";
import { getLocalTracker, startLocalCheck } from "@/serverFunctions/local-seo";
import { ConfirmDialog } from "@/client/components/ConfirmDialog";
import { Button } from "@/client/components/ui/button";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import { Progress } from "@/client/components/ui/progress";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@/client/components/ui/tabs";
import {
  isLocalScanActive,
  localAreaLabel,
  LocalScanStatus,
} from "@/shared/local-seo";
import { LocalSummary } from "./LocalSummary";
import { LocalReports } from "./LocalReports";
import { LocalAreaDialog } from "./LocalAreaDialog";
import { LocalKeywordMap } from "./LocalKeywordMap";
import { LocalKeywordsDialog } from "./LocalKeywordsDialog";
import { LocalSchedule } from "./LocalSchedule";
import { LocalActivity } from "./LocalActivity";
import { LocalProfile } from "./LocalProfile";
import { useDistanceUnit } from "./useDistanceUnit";
import type { LocalTrackerData } from "./localDisplay";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";

const tabs = [
  ["summary", "Resumen"],
  ["map", "Mapa"],
  ["keywords", "Palabras clave"],
  ["history", "Evolución"],
  ["competitors", "Competidores"],
  ["profile", "Ficha"],
  ["activity", "Actividad"],
  ["reports", "Informes"],
] as const;

export function LocalTrackerDetail({
  projectId,
  trackerId,
  search,
  onSearchChange,
}: {
  projectId: string;
  trackerId: string;
  search: LocalSeoSearch;
  onSearchChange: (search: LocalSeoSearch) => void;
}) {
  const queryClient = useQueryClient();
  const [configure, setConfigure] = useState(false);
  const unit = useDistanceUnit();
  const [dialog, setDialog] = useState<"area" | "keywords" | null>(null);
  const [confirm, setConfirm] = useState<{
    requestId: string;
    estimate: NonNullable<LocalTrackerData["estimate"]>;
  } | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["localSeo", projectId, "tracker", trackerId],
    queryFn: ({ pageParam }) =>
      getLocalTracker({
        data: { projectId, trackerId, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as LocalTrackerData["nextCursor"],
    getNextPageParam: (page) => page.nextCursor,
    refetchOnWindowFocus: "always",
    refetchInterval: (state) =>
      state.state.data?.pages[0]?.checks.some((check) =>
        isLocalScanActive(check.status),
      )
        ? 4000
        : false,
  });
  const start = useMutation({
    meta: { errorToast: false },
    mutationFn: ({ requestId, estimate }: NonNullable<typeof confirm>) =>
      startLocalCheck({
        data: {
          projectId,
          trackerId,
          requestId,
          maxCostCredits: estimate.costCredits,
        },
      }),
    onSuccess: async () => {
      setConfirm(null);
      onSearchChange({
        keyword: query.data?.pages[0].keywords.find(
          (k) => k.id === search.keyword,
        )?.id,
      });
      await queryClient.invalidateQueries({
        queryKey: ["localSeo", projectId],
      });
    },
  });
  if (query.isPending) return <SkeletonCard />;
  if (!query.data || (query.isError && !query.isFetchNextPageError))
    return (
      <div role="alert">
        No se pudo cargar esta oficina.{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  const { pages } = query.data;
  const data = {
    ...pages[0],
    checks: pages.flatMap((page) => page.checks),
    scans: pages.flatMap((page) => page.scans),
  };
  const { tracker, keywords, checks, scans, estimate } = data;
  const editable = data.canEdit && !tracker.archivedAt;
  const active = checks.find((check) => isLocalScanActive(check.status));
  const searchesDone = scans
    .filter((scan) => scan.checkId === active?.id)
    .reduce((total, scan) => total + (scan.summary?.completed ?? 0), 0);
  const view =
    search.view ??
    (search.keyword || search.scan || search.point || search.compare
      ? "map"
      : "summary");
  const pagination = {
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            {keywords.length}{" "}
            {keywords.length === 1 ? "palabra clave" : "palabras clave"} ·{" "}
            {localAreaLabel(tracker, unit)} · Móvil
            {tracker.archivedAt ? " · Archivada" : ""}
          </p>
        </div>
        {editable && (
          <Button
            size="sm"
            variant="outline"
            aria-expanded={configure}
            onClick={() => setConfigure(!configure)}
          >
            <Settings2 />
            Configuración
          </Button>
        )}
      </div>
      {editable && configure && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
          <Button
            size="sm"
            variant="outline"
            disabled={!!active}
            onClick={() => setDialog("area")}
          >
            <Grid3x3 />
            Área
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!!active}
            onClick={() => setDialog("keywords")}
          >
            <Pencil />
            Palabras clave
          </Button>
          {data.canAdmin && estimate && (
            <LocalSchedule
              projectId={projectId}
              trackerId={trackerId}
              costCredits={estimate.costCredits}
            />
          )}
          {estimate && (
            <Button
              size="sm"
              disabled={!keywords.length || !!active}
              pending={start.isPending}
              onClick={() => {
                start.reset();
                setConfirm({ requestId: crypto.randomUUID(), estimate });
              }}
            >
              <Play />
              {active ? "Midiendo…" : "Medir posiciones"}
            </Button>
          )}
        </div>
      )}
      {active && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
        >
          Medición en curso
          {estimate && (
            <>
              {" "}
              · {searchesDone}/{estimate.searches} búsquedas completadas{" "}
              <Progress
                className="w-24"
                aria-label="Progreso de la medición"
                value={searchesDone}
                max={estimate.searches}
              />
            </>
          )}
        </div>
      )}
      {checks[0]?.status === LocalScanStatus.Failed && (
        <p role="alert" className="text-sm text-destructive">
          La última medición falló. Puedes consultar los resultados anteriores
          por fecha.
        </p>
      )}
      <Tabs
        value={view}
        onValueChange={(next) =>
          onSearchChange({
            ...(["summary", "reports"].includes(String(next))
              ? { check: search.check }
              : { ...search, check: undefined }),
            view: tabs.find(([key]) => key === next)?.[0],
          })
        }
        className="min-w-0 gap-4"
      >
        <div className="overflow-x-auto border-b border-border pb-1">
          <TabsList
            aria-label="Seguimiento de la oficina"
            variant="line"
            className="w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto *:h-8 *:flex-none sm:gap-x-3"
          >
            {tabs.map(([key, label]) => (
              <TabsTrigger key={key} value={key}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="summary" className="min-w-0">
          <LocalSummary
            projectId={projectId}
            data={data}
            checkId={search.check}
            onSearchChange={onSearchChange}
            {...pagination}
          />
        </TabsContent>
        <TabsContent value="reports" className="min-w-0">
          <LocalReports
            onSelect={(check) => onSearchChange({ view: "reports", check })}
            projectId={projectId}
            data={data}
            checkId={search.check}
            {...pagination}
          />
        </TabsContent>
        <TabsContent value="profile">
          <LocalProfile
            projectId={projectId}
            trackerId={trackerId}
            latestCheckId={checks[0]?.id}
            latestCheckStatus={checks[0]?.status}
          />
        </TabsContent>
        <TabsContent value="activity">
          <LocalActivity
            projectId={projectId}
            trackerId={trackerId}
            canEdit={editable}
          />
        </TabsContent>
        {["map", "history", "competitors", "keywords"].includes(view) && (
          <TabsContent value={view} className="min-w-0 space-y-4">
            <LocalKeywordMap
              projectId={projectId}
              data={data}
              search={search}
              onSearchChange={onSearchChange}
              onManage={
                editable && !active ? () => setDialog("keywords") : undefined
              }
              {...pagination}
            />
            {query.isFetchNextPageError && (
              <p role="alert" className="text-destructive">
                No se pudieron cargar más fechas. Vuelve a intentarlo.
              </p>
            )}
          </TabsContent>
        )}
      </Tabs>
      {editable && dialog === "keywords" && (
        <LocalKeywordsDialog
          projectId={projectId}
          trackerId={trackerId}
          keywords={keywords}
          onClose={() => setDialog(null)}
        />
      )}
      {editable && dialog === "area" && (
        <LocalAreaDialog
          projectId={projectId}
          tracker={tracker}
          onClose={() => setDialog(null)}
        />
      )}
      {editable && confirm && (
        <ConfirmDialog
          title="¿Medir posiciones en Google Maps?"
          cancelLabel="Cancelar"
          confirmLabel="Medir ahora"
          pending={start.isPending}
          onConfirm={() => start.mutate(confirm)}
          onClose={() => setConfirm(null)}
        >
          {confirm.estimate.keywords} palabras clave × {confirm.estimate.points}{" "}
          puntos = {confirm.estimate.searches} búsquedas en móvil y una consulta
          de ficha. Coste máximo de{" "}
          <strong>
            {confirm.estimate.costUsd.toLocaleString("es-ES", {
              style: "currency",
              currency: "USD",
              maximumFractionDigits: 3,
            })}
          </strong>
          .
          {start.isError && (
            <span role="alert" className="mt-2 block text-destructive">
              No se pudo iniciar la medición. Comprueba el saldo y el coste
              actualizado.
            </span>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
