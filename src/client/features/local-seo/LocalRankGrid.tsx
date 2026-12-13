import { Button } from "@/client/components/ui/button";
import { EmptyState } from "@/client/components/EmptyState";
import {
  localDate,
  localPercent,
  type LocalTrackerData,
  type LocalScanData,
} from "./localDisplay";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/client/components/ui/sheet";
import { useIsMobile } from "@/client/hooks/use-mobile";
import {
  compareLocalScans,
  summarizeLocalPoints,
} from "@/shared/local-comparisons";
import { LocalPointResults } from "./LocalPointResults";
import {
  COVERAGE_BANDS,
  RANK_BANDS,
  RANK_STATES,
  VARIATION_STATES,
  rankLegendStates,
  type LocalRankChange,
  variationMarker,
  coverageMarker,
} from "@/shared/rank-map-presentation";
import { lazy, Suspense, useState, useEffect, type ReactNode } from "react";
import { ClientOnly } from "@tanstack/react-router";
import {
  LocalPointStatus,
  buildLocalGrid,
  isLocalScanActive,
  localPointLabel,
  type LocalGridPoint,
} from "@/shared/local-seo";
import { Card, CardHeader, CardTitle } from "@/client/components/ui/card";
import { Skeleton } from "@/client/components/ui/skeleton";

const MapView = lazy(() => import("./LocalRankMap"));
export type LocalGridDisplayPoint = LocalGridPoint & {
  id: string;
  status: LocalPointStatus;
  rank: number | null;
  resultsCount: number | null;
  coverage?: number | null;
  previousRank?: number | null;
  change?: LocalRankChange;
};

export function withLocalChanges(
  points: LocalGridDisplayPoint[],
  pairs: NonNullable<ReturnType<typeof compareLocalScans>>["pairs"],
): LocalGridDisplayPoint[] {
  const changes = new Map(pairs.map((pair) => [pair.after.id, pair]));
  return points.map((point) => {
    const pair = changes.get(point.id);
    return { ...point, change: pair?.change, previousRank: pair?.before.rank };
  });
}

function GridLegend({
  points,
  coverage,
  variation,
}: {
  points: LocalGridDisplayPoint[];
  coverage: boolean;
  variation: boolean;
}) {
  const states = variation
    ? Object.values(VARIATION_STATES)
    : coverage
      ? []
      : rankLegendStates(points);
  const bands = variation ? [] : coverage ? COVERAGE_BANDS : RANK_BANDS;
  const items = [
    ...bands,
    ...states.map(({ label, fill, description }) => ({
      label: label + " " + description,
      fill,
    })),
  ];
  if (coverage && points.some((p) => p.coverage == null))
    items.push({ label: "– Sin datos", fill: RANK_STATES.missing.fill });
  return (
    <div className="flex shrink-0 flex-wrap gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <span className="size-2.5 rounded-xs border border-current" />
        Centro
      </span>
      {items.map(({ label, fill }) => (
        <span key={label} className="inline-flex items-center gap-1">
          <span
            style={{ background: fill }}
            className="inline-block size-2.5 rounded-full ring-1 ring-foreground/15"
          />
          {label}
        </span>
      ))}
    </div>
  );
}

export function LocalRankGrid({
  projectId,
  points,
  selectedPointId,
  onSelect,
  preview,
  syncGroup,
  label,
  coverage = false,
  variation = false,
  expandedDetail,
}: {
  projectId: string;
  points: LocalGridDisplayPoint[];
  selectedPointId?: string;
  onSelect: (id: string) => void;
  preview: boolean;
  syncGroup?: string;
  label?: string;
  coverage?: boolean;
  variation?: boolean;
  expandedDetail?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const selected = points.find((point) => point.id === selectedPointId);
  const mode = preview
    ? "preview"
    : coverage
      ? "coverage"
      : variation
        ? "variation"
        : "position";
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      )
        setExpanded(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded]);
  return (
    <Card
      className={
        "min-h-0 min-w-0 gap-0 overflow-hidden py-0 shadow-none " +
        (expanded ? "fixed inset-0 z-40 rounded-none" : "h-full")
      }
    >
      <CardHeader className="flex flex-row shrink-0 justify-between items-center gap-2 px-4 py-3">
        <CardTitle
          className="min-w-0 line-clamp-2 wrap-anywhere text-sm"
          title={label}
        >
          {label ?? (preview ? "Vista previa" : "Posiciones en Google Maps")}
        </CardTitle>
        <button
          type="button"
          aria-expanded={expanded}
          className="min-h-8 shrink-0 text-xs font-medium text-primary hover:underline"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Salir de pantalla completa" : "Pantalla completa"}
        </button>
      </CardHeader>
      {expanded && selected && !preview && !expandedDetail && (
        <p aria-live="polite" className="px-4 pb-2 text-xs">
          Fila {selected.row + 1} · Columna {selected.col + 1} ·{" "}
          {coverage
            ? coverageMarker(selected.coverage ?? null).description
            : variation
              ? variationMarker(selected).description
              : localPointLabel(selected)}
        </p>
      )}
      <div
        role="region"
        aria-label={label ?? "Posiciones en Google Maps por ubicación"}
        className="flex min-h-0 flex-1 overflow-hidden border-t border-border"
      >
        <div className="min-w-0 flex-1">
          <ClientOnly fallback={<Skeleton className="h-full rounded-none" />}>
            <Suspense fallback={<Skeleton className="h-full rounded-none" />}>
              <MapView
                // The map fits the grid when it mounts. A preview's point ids
                // stay the same when the tracker's area moves, so key on place.
                key={points
                  .map((point) => `${point.latitude},${point.longitude}`)
                  .join("|")}
                projectId={projectId}
                points={points}
                selectedPointId={selectedPointId}
                onSelect={onSelect}
                preview={preview}
                syncGroup={syncGroup}
                mode={mode}
              />
            </Suspense>
          </ClientOnly>
        </div>
        {expanded && expandedDetail && (
          <aside className="w-1/3 max-w-md min-w-64">{expandedDetail}</aside>
        )}
      </div>
      {!preview && (
        <GridLegend points={points} coverage={coverage} variation={variation} />
      )}
    </Card>
  );
}

export function RankingMap({
  projectId,
  tracker,
  current,
  previous,
  keyword,
  pointId,
  onPoint,
}: {
  projectId: string;
  tracker: LocalTrackerData["tracker"];
  current?: LocalScanData;
  previous?: LocalScanData;
  keyword?: string;
  pointId?: string;
  onPoint: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();
  const [changes, setChanges] = useState(false);
  const comparison =
    previous && current && compareLocalScans(previous, current);
  const variation = changes && !!comparison?.pairs.length;
  const rawPoints: LocalGridDisplayPoint[] =
    current?.points ??
    buildLocalGrid(tracker, tracker.gridSize, tracker.spacingKm).map(
      (point) => ({
        ...point,
        id: point.row + "-" + point.col,
        status: LocalPointStatus.Pending,
        rank: null,
        resultsCount: null,
      }),
    );
  const points = comparison?.pairs.length
    ? withLocalChanges(rawPoints, comparison.pairs)
    : rawPoints;
  if (!points.length) return <EmptyState title="Medición sin puntos" />;
  const center = points[Math.floor(points.length / 2)];
  const point = points.find((p) => p.id === pointId) ?? center;
  const summary = summarizeLocalPoints(points);
  const results = current && (
    <LocalPointResults
      point={point}
      center={center}
      cid={tracker.cid}
      placeId={tracker.placeId}
      results={current.results.filter((result) => result.pointId === point.id)}
    />
  );
  return (
    <>
      {current && (
        <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-4">
          {[
            ["Cobertura top 3", localPercent(summary.top3Percent)],
            ["Cobertura top 10", localPercent(summary.top10Percent)],
            ["Visibilidad", localPercent(summary.visibilityPercent)],
            ["Puntos medidos", summary.completed + "/" + summary.total],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {current && summary.completed < summary.total && (
        <p role="status" className="text-muted-foreground">
          Medición{" "}
          {isLocalScanActive(current.scan.status) ? "en curso" : "incompleta"}.
          Las coberturas solo cuentan puntos con respuesta.
        </p>
      )}
      {previous && !!comparison?.pairs.length && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button
            size="sm"
            variant={variation ? "default" : "outline"}
            aria-pressed={variation}
            onClick={() => setChanges(!changes)}
          >
            Mostrar variación
          </Button>
          <span>
            Respecto al {localDate(previous.scan.createdAt)} ·{" "}
            {comparison.pairs.length} puntos comparables
          </span>
        </div>
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(15rem,1fr)]">
        <div className="h-[30rem] min-w-0 sm:h-[32rem]">
          <LocalRankGrid
            projectId={projectId}
            points={points}
            selectedPointId={point.id}
            variation={variation}
            expandedDetail={!mobile && results}
            label={
              current && keyword
                ? `${keyword} · ${localDate(current.scan.createdAt)}`
                : undefined
            }
            preview={!current}
            onSelect={(id) => {
              if (current) {
                onPoint(id);
                setOpen(true);
              }
            }}
          />
        </div>
        {!current ? (
          <EmptyState
            title="Vista previa del área"
            description="Al realizar una medición verás la posición de esta oficina y las demás fichas en cada punto."
          />
        ) : mobile ? (
          <Sheet open={open} onOpenChange={setOpen}>
            <Button
              className="h-auto min-h-10 min-w-0 whitespace-normal"
              variant="outline"
              onClick={() => setOpen(true)}
            >
              Ver punto seleccionado · {localPointLabel(point)}
            </Button>
            <SheetContent
              side="bottom"
              showCloseButton={false}
              className="max-h-[80dvh] rounded-t-2xl p-3"
            >
              <SheetHeader className="flex-row items-center justify-between p-0">
                <SheetTitle>Resultados por ubicación</SheetTitle>
                <SheetClose render={<Button variant="ghost" size="sm" />}>
                  Cerrar
                </SheetClose>
              </SheetHeader>
              <div className="h-[55dvh] min-h-0">{results}</div>
            </SheetContent>
          </Sheet>
        ) : (
          <div className="h-[32rem] min-w-0">{results}</div>
        )}
      </div>
    </>
  );
}
