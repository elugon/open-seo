import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { EmptyState } from "@/client/components/EmptyState";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
import { setLocalRival } from "@/serverFunctions/local-seo";
import {
  compareLocalScans,
  localCompetitors,
  sameLocalBusiness,
  summarizeLocalPoints,
  top3Delta,
} from "@/shared/local-comparisons";
import { localPointLabel } from "@/shared/local-seo";
import { LocalRankGrid } from "./LocalRankGrid";
import {
  localDelta,
  localPercent,
  type LocalScanData,
  type LocalTrackerData,
} from "./localDisplay";

export function LocalCompetitors({
  projectId,
  data,
  current,
  previous,
  pointId,
  onPoint,
}: {
  projectId: string;
  data: LocalTrackerData;
  current: LocalScanData;
  previous?: LocalScanData;
  pointId?: string;
  onPoint: (id: string) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const [onlyPinned, setOnlyPinned] = useState(false);
  const queryClient = useQueryClient();
  const pin = useMutation({
    meta: { errorToast: false },
    mutationFn: ({ identity, pinned }: { identity: string; pinned: boolean }) =>
      setLocalRival({
        data: { projectId, trackerId: data.tracker.id, identity, pinned },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["localSeo", projectId, "tracker", data.tracker.id],
      }),
  });
  const rivals = localCompetitors(
    current,
    previous,
    data.tracker,
    data.offices,
    data.pinned,
  );
  const visible = onlyPinned ? rivals.filter((rival) => rival.pinned) : rivals;
  const selected = visible.find((row) => row.identity === chosen) ?? visible[0];
  const point = selected?.points.find((p) => p.id === pointId);
  const ownPoint = current.points.find((p) => p.id === pointId);
  const ownName = data.tracker.alias || data.tracker.title;
  const office = summarizeLocalPoints(current.points);
  const listing = current.results.find((entry) =>
    sameLocalBusiness(entry, data.tracker),
  );
  const history = previous && compareLocalScans(previous, current);
  const gap =
    selected && top3Delta(selected.summary.top3, office.top3, office.completed);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Cobertura de otras fichas</h3>
        <Button
          variant="outline"
          aria-pressed={onlyPinned}
          size="sm"
          onClick={() => setOnlyPinned(!onlyPinned)}
        >
          <Star />
          {onlyPinned ? "Mostrar todas" : "Solo destacadas"}
        </Button>
      </div>
      {pin.isError && (
        <p role="alert" className="text-destructive">
          No se pudo actualizar la selección.
        </p>
      )}
      {previous && !history && (
        <p role="status">
          Las fechas utilizan condiciones distintas o desconocidas. Se muestran
          únicamente los datos de la fecha final.
        </p>
      )}
      <p className="text-xs text-muted-foreground lg:hidden">
        Desliza la tabla para ver más columnas →
      </p>
      <Table
        className="tabular-nums [&_td:not(:first-child)]:text-right [&_td:not(:first-child)]:whitespace-nowrap [&_th:not(:first-child)]:text-right"
        containerClassName="max-h-80 rounded-xl border border-border bg-card"
      >
        <TableHeader className="sticky top-0 bg-card">
          <TableRow>
            <TableHead className="min-w-52">Negocio</TableHead>
            <TableHead>Top 3</TableHead>
            <TableHead>Cambio top 3</TableHead>
            <TableHead>Presencia</TableHead>
            <TableHead>Posición media</TableHead>
            <TableHead>Valoración</TableHead>
            <TableHead>Reseñas</TableHead>
          </TableRow>
          <TableRow className="bg-muted">
            <TableCell className="max-w-72 whitespace-normal text-foreground wrap-anywhere">
              {ownName}
              <span className="block text-xs text-primary">Tu oficina</span>
            </TableCell>
            <BusinessMetrics
              summary={office}
              trend={history}
              business={listing}
            />
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((row) => {
            const { business, summary, identity, trend, pinned } = row;
            return (
              <TableRow
                key={identity}
                data-state={
                  selected?.identity === identity ? "selected" : undefined
                }
              >
                <TableCell>
                  <div className="flex items-center gap-2">
                    {data.canEdit && !data.tracker.archivedAt && !row.own ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={
                          (pinned ? "Quitar de destacadas: " : "Destacar: ") +
                          business.title
                        }
                        aria-pressed={pinned}
                        disabled={pin.isPending}
                        onClick={() =>
                          pin.mutate({ identity, pinned: !pinned })
                        }
                      >
                        <Star fill={pinned ? "currentColor" : "none"} />
                      </Button>
                    ) : pinned ? (
                      <Star className="size-4" aria-label="Destacada" />
                    ) : null}
                    <button
                      className="max-w-72 text-left font-medium wrap-anywhere underline-offset-2 hover:underline"
                      type="button"
                      aria-pressed={selected?.identity === identity}
                      onClick={() => setChosen(identity)}
                    >
                      {business.title}
                      {row.own && (
                        <span className="block text-xs text-primary">
                          Otra oficina propia
                        </span>
                      )}
                    </button>
                  </div>
                </TableCell>
                <BusinessMetrics
                  summary={summary}
                  trend={trend}
                  business={business}
                />
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {!rivals.length ? (
        <EmptyState
          title="Sin otras fichas identificables"
          description="Esta búsqueda no devolvió negocios con un identificador estable para comparar."
        />
      ) : !selected ? (
        <EmptyState
          title="Sin destacadas en estas fechas"
          description={
            data.canEdit && !data.tracker.archivedAt
              ? "Pulsa la estrella de una ficha para seguirla en esta oficina."
              : "Selecciona Mostrar todas para consultar las demás fichas."
          }
        />
      ) : (
        <section className="space-y-3">
          <h3 className="font-semibold wrap-anywhere">
            Tu oficina frente a {selected.business.title}
          </h3>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm tabular-nums">
            <span>
              Diferencia en el top 3 (tu oficina menos la otra ficha) ·{" "}
              <strong className="whitespace-nowrap">{localDelta(gap)}</strong>
            </span>
            <span>
              Por delante · <strong>{selected.ahead}</strong>
            </span>
            <span>
              Por detrás · <strong>{selected.behind}</strong>
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Las posiciones se comparan donde aparecen ambas fichas. La cobertura
            incluye todos los puntos medidos.
          </p>
          {history && selected.trend && selected.trend.pairs.length > 0 && (
            <p className="text-sm tabular-nums">
              Evolución del top 3 en {selected.trend.pairs.length} puntos
              comunes · Tu oficina{" "}
              <strong className="whitespace-nowrap">
                {localPercent(history.first.top3Percent)} →{" "}
                {localPercent(history.last.top3Percent)}
              </strong>{" "}
              · Otra ficha{" "}
              <strong className="whitespace-nowrap">
                {localPercent(selected.trend.first.top3Percent)} →{" "}
                {localPercent(selected.trend.last.top3Percent)}
              </strong>
            </p>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {[
              {
                key: "office",
                label: "Tu oficina · " + ownName,
                points: current.points,
              },
              {
                key: "competitor",
                label: selected.business.title,
                points: selected.points,
              },
            ].map(({ key, label, points }) => (
              <div key={key} className="h-[28rem] min-w-0">
                <LocalRankGrid
                  projectId={projectId}
                  points={points}
                  selectedPointId={pointId}
                  preview={false}
                  onSelect={onPoint}
                  label={label}
                  syncGroup={current.scan.id}
                />
              </div>
            ))}
          </div>
          <p aria-live="polite" className="text-sm wrap-anywhere tabular-nums">
            {point && ownPoint ? (
              <>
                Fila {point.row + 1} · Columna {point.col + 1} · Tu oficina{" "}
                <strong>{localPointLabel(ownPoint)}</strong> ·{" "}
                {selected.business.title}{" "}
                <strong>{localPointLabel(point)}</strong>
              </>
            ) : (
              "Selecciona un punto en cualquiera de los mapas para comparar posiciones."
            )}
          </p>
          <section className="space-y-2 rounded-xl border bg-card p-4">
            <h4 className="font-medium">Dónde nos supera</h4>
            <p className="text-sm text-muted-foreground">
              {selected.leadingPoints.length
                ? "Puntos donde la otra ficha aparece antes o es la única de las dos que aparece. Elige una fila y columna para verla en ambos mapas."
                : "La otra ficha no supera a tu oficina en los puntos medidos."}
            </p>
            <div className="flex flex-wrap gap-2">
              {selected.leadingPoints.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant={pointId === p.id ? "default" : "outline"}
                  aria-pressed={pointId === p.id}
                  onClick={() => onPoint(p.id)}
                >
                  F{p.row + 1} · C{p.col + 1} · {localPointLabel(p)}
                </Button>
              ))}
            </div>
          </section>
        </section>
      )}
    </>
  );
}

function BusinessMetrics({
  summary,
  trend,
  business,
}: {
  summary: ReturnType<typeof summarizeLocalPoints>;
  trend?: ReturnType<typeof compareLocalScans>;
  business?: Pick<LocalScanData["results"][number], "rating" | "reviews">;
}) {
  return (
    <>
      <TableCell>{localPercent(summary.top3Percent)}</TableCell>
      <TableCell>
        {localDelta(trend?.delta ?? null)}
        {trend?.partial ? " (parcial)" : ""}
      </TableCell>
      <TableCell>
        {summary.completed ? summary.found + "/" + summary.completed : "—"}
      </TableCell>
      <TableCell>
        {summary.averageRank?.toLocaleString("es-ES") ?? "—"}
      </TableCell>
      <TableCell>
        {summary.found
          ? (business?.rating?.toLocaleString("es-ES") ?? "—")
          : "—"}
      </TableCell>
      <TableCell>
        {summary.found
          ? (business?.reviews?.toLocaleString("es-ES") ?? "—")
          : "—"}
      </TableCell>
    </>
  );
}
