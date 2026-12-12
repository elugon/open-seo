import { Button } from "@/client/components/ui/button";
import { EmptyState } from "@/client/components/EmptyState";
import {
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
import { summarizeLocalPoints } from "@/shared/local-comparisons";
import { LocalPointResults } from "./LocalPointResults";
import { RANK_BANDS } from "@/shared/rank-map-presentation";
import { lazy, Suspense, useState, useEffect } from "react";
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
};

export function LocalRankGrid({
  projectId,
  points,
  selectedPointId,
  onSelect,
  preview,
  syncGroup,
  label,
}: {
  projectId: string;
  points: LocalGridDisplayPoint[];
  selectedPointId?: string;
  onSelect: (id: string) => void;
  preview: boolean;
  syncGroup?: string;
  label?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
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
        <CardTitle className="text-sm">
          {label ?? (preview ? "Vista previa" : "Posiciones en Google Maps")}
        </CardTitle>
        <button
          type="button"
          className="text-xs font-medium text-primary hover:underline"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Salir de pantalla completa" : "Pantalla completa"}
        </button>
      </CardHeader>
      <div className="min-h-0 flex-1 overflow-hidden border-t border-border">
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
            />
          </Suspense>
        </ClientOnly>
      </div>
      <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-border px-4 py-3 text-xs text-muted-foreground">
        {RANK_BANDS.map(({ label: band, fill }) => (
          <span key={band}>
            <span
              style={{ background: fill }}
              className="mr-1 inline-block size-2 rounded-full"
            />
            {band}
          </span>
        ))}
        <span>– Fuera del top 20</span>
        <span>? Pocos resultados</span>
        <span>! Error</span>
      </div>
    </Card>
  );
}

export function RankingMap({
  projectId,
  tracker,
  current,
  pointId,
  onPoint,
}: {
  projectId: string;
  tracker: LocalTrackerData["tracker"];
  current?: LocalScanData;
  pointId?: string;
  onPoint: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();
  const points: LocalGridDisplayPoint[] =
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
      <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1.6fr)_minmax(15rem,1fr)]">
        <div className="h-[28rem] min-w-0 sm:h-[32rem]">
          <LocalRankGrid
            projectId={projectId}
            points={points}
            selectedPointId={point.id}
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
            <Button variant="outline" onClick={() => setOpen(true)}>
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
