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
import { localCompetitors } from "@/shared/local-comparisons";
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
  );
  const visible = onlyPinned
    ? rivals.filter((rival) => data.pinned.includes(rival.identity))
    : rivals;
  const selected = visible.find((row) => row.identity === chosen) ?? visible[0];
  const point = selected?.points.find((p) => p.id === pointId);
  if (!rivals.length)
    return (
      <EmptyState
        title="Sin otras fichas identificables"
        description="Esta búsqueda no devolvió negocios con un identificador estable para comparar."
      />
    );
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
      {!selected ? (
        <EmptyState
          title="Sin destacadas en estas fechas"
          description="Pulsa la estrella de una ficha para seguirla en esta oficina."
        />
      ) : (
        <>
          {previous && !selected.trend && (
            <p role="status">
              Las fechas utilizan condiciones distintas o desconocidas. Se
              muestran únicamente los datos de la fecha final.
            </p>
          )}
          <Table
            className="tabular-nums"
            containerClassName="max-h-80 rounded-xl border border-border bg-card"
          >
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead className="min-w-52">Negocio</TableHead>
                <TableHead>Top 3</TableHead>
                <TableHead>Cambio</TableHead>
                <TableHead>Presencia</TableHead>
                <TableHead>Posición media</TableHead>
                <TableHead>Valoración</TableHead>
                <TableHead>Reseñas</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => {
                const { business, summary, identity, trend } = row;
                const pinned = data.pinned.includes(identity);
                return (
                  <TableRow
                    key={identity}
                    data-state={
                      selected.identity === identity ? "selected" : undefined
                    }
                  >
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {data.canEdit &&
                        !data.tracker.archivedAt &&
                        !row.own ? (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={
                              (pinned
                                ? "Quitar de destacadas: "
                                : "Destacar: ") + business.title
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
                          className="text-left font-medium underline-offset-2 hover:underline"
                          type="button"
                          aria-pressed={selected.identity === identity}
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
                    <TableCell>{localPercent(summary.top3Percent)}</TableCell>
                    <TableCell>
                      {localDelta(trend?.delta ?? null)}
                      {trend?.partial ? " (parcial)" : ""}
                    </TableCell>
                    <TableCell>
                      {summary.found}/{summary.completed}
                    </TableCell>
                    <TableCell>
                      {summary.averageRank?.toLocaleString("es-ES") ?? "—"}
                    </TableCell>
                    <TableCell>
                      {summary.found
                        ? (business.rating?.toLocaleString("es-ES") ?? "—")
                        : "—"}
                    </TableCell>
                    <TableCell>
                      {summary.found
                        ? (business.reviews?.toLocaleString("es-ES") ?? "—")
                        : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(15rem,1fr)]">
            <div className="h-[28rem] min-w-0">
              <LocalRankGrid
                projectId={projectId}
                points={selected.points}
                selectedPointId={pointId}
                preview={false}
                onSelect={onPoint}
                label={selected.business.title}
              />
            </div>
            <section
              aria-live="polite"
              className="space-y-3 rounded-xl border border-border bg-card p-4"
            >
              <h3 className="font-semibold wrap-anywhere">
                Tu oficina frente a {selected.business.title}
              </h3>
              <p>
                En los puntos donde aparecen ambas fichas, tu oficina queda por
                delante en <strong>{selected.ahead}</strong> y por detrás en{" "}
                <strong>{selected.behind}</strong>.
              </p>
              {selected.trend && selected.trend.delta != null && (
                <p>
                  Cobertura top 3 de la otra ficha en{" "}
                  {selected.trend.pairs.length} puntos comunes:{" "}
                  {localPercent(selected.trend.first.top3Percent)} →{" "}
                  {localPercent(selected.trend.last.top3Percent)}.
                </p>
              )}
              {point ? (
                <div className="space-y-2 border-t pt-3">
                  <h4 className="font-medium">Punto seleccionado</h4>
                  <p>
                    Tu oficina ·{" "}
                    {localPointLabel(
                      current.points.find((p) => p.id === point.id)!,
                    )}
                  </p>
                  <p>
                    {selected.business.title} · {localPointLabel(point)}
                  </p>
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Selecciona un punto para comparar posiciones.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}
