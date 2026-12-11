import { sortBy } from "remeda";
import { Line, LineChart, ReferenceLine } from "recharts";
import {
  ChartGrid,
  ChartXAxis,
  ChartYAxis,
} from "@/client/components/ChartAxes";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/client/components/ui/chart";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
import { EmptyState } from "@/client/components/EmptyState";
import { localPointLabel, LocalScanStatus } from "@/shared/local-seo";
import {
  localScheduleDate,
  localScheduleDay,
  localScheduleInstant,
} from "@/shared/local-schedule";
import {
  compareLocalScans,
  sameLocalArea,
  summarizeLocalPoints,
} from "@/shared/local-comparisons";
import { LocalRankGrid } from "./LocalRankGrid";
import { useLocalActivity } from "./LocalActivity";
import {
  localDate,
  localDelta,
  localPercent,
  type LocalScanData,
  type LocalTrackerData,
} from "./localDisplay";

const timeZone = "Europe/Madrid";

const changeLabels = {
  improved: "Mejora",
  declined: "Retroceso",
  unchanged: "Sin cambio",
  appeared: "Aparece",
  disappeared: "Deja de aparecer",
  missing: "Sin presencia",
};

export function LocalEvolution({
  projectId,
  current,
  previous,
  scans,
  pointId,
  onPoint,
}: {
  projectId: string;
  current: LocalScanData;
  previous?: LocalScanData;
  scans: LocalTrackerData["scans"];
  pointId?: string;
  onPoint: (id: string) => void;
}) {
  const comparison = previous && compareLocalScans(previous, current);
  const selected = current.points.find((p) => p.id === pointId);
  const linked = previous?.points.find(
    (p) => p.row === selected?.row && p.col === selected.col,
  );
  const activity = useLocalActivity(projectId, current.scan.trackerId);
  const timeline = sortBy(
    scans
      .filter((scan) => scan.createdAt <= current.scan.createdAt)
      .map((scan) => ({
        timestamp: Date.parse(scan.createdAt),
        coverage:
          scan.status === LocalScanStatus.Completed &&
          sameLocalArea(current.config, scan.config)
            ? (scan.summary?.top3Percent ?? null)
            : null,
      })),
    (point) => point.timestamp,
  );
  // A shared link can select either endpoint before its history page has
  // loaded. Plot it, but never draw a line across unloaded measurements.
  let hasGap = false;
  for (const endpoint of [current, previous]) {
    if (!endpoint || scans.some((scan) => scan.id === endpoint.scan.id))
      continue;
    const timestamp = Date.parse(endpoint.scan.createdAt);
    if (timeline.length) {
      hasGap = true;
      timeline.unshift({
        timestamp: (timestamp + timeline[0].timestamp) / 2,
        coverage: null,
      });
    }
    timeline.unshift({
      timestamp,
      coverage:
        endpoint.scan.status === LocalScanStatus.Completed &&
        sameLocalArea(current.config, endpoint.config)
          ? summarizeLocalPoints(endpoint.points).top3Percent
          : null,
    });
  }
  const firstDay = localScheduleDate(
    previous?.scan.createdAt ?? current.scan.createdAt,
    timeZone,
  );
  const lastDay = localScheduleDate(current.scan.createdAt, timeZone);
  const milestones =
    activity.data?.filter(
      (item) =>
        item.shared &&
        item.occurredOn >= firstDay &&
        item.occurredOn <= lastDay,
    ) ?? [];

  return (
    <>
      {!previous ? (
        <EmptyState
          title="Selecciona una fecha anterior"
          description="Se necesitan dos mediciones de la misma palabra clave para comparar."
        />
      ) : !comparison ? (
        <p role="status" className="rounded-lg border border-border p-3">
          Estas fechas no son comparables. La configuración de búsqueda cambió o
          no se guardó con la medición original.
        </p>
      ) : !comparison.pairs.length ? (
        <p role="status">No hay puntos medidos en ambas fechas.</p>
      ) : (
        <section className="space-y-3">
          <header>
            <h3 className="text-xl font-semibold tracking-tight">
              {comparison.partial ? "Comparación parcial · " : ""}Cobertura top
              3: {localPercent(comparison.first.top3Percent)} →{" "}
              {localPercent(comparison.last.top3Percent)}{" "}
              <span className="text-sm font-medium text-muted-foreground">
                ({localDelta(comparison.delta)})
              </span>
            </h3>
            <p className="text-sm text-muted-foreground">
              {comparison.pairs.length} puntos comunes de{" "}
              {current.points.length} · {comparison.improved} mejoran ·{" "}
              {comparison.declined} retroceden
            </p>
          </header>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="h-[28rem] min-w-0">
              <LocalRankGrid
                projectId={projectId}
                points={previous.points}
                label={localDate(previous.scan.createdAt)}
                selectedPointId={linked?.id}
                onSelect={(id) => {
                  const point = previous.points.find((p) => p.id === id);
                  const next = current.points.find(
                    (p) => p.row === point?.row && p.col === point.col,
                  );
                  if (next) onPoint(next.id);
                }}
                preview={false}
                syncGroup={current.scan.id}
              />
            </div>
            <div className="h-[28rem] min-w-0">
              <LocalRankGrid
                projectId={projectId}
                points={current.points}
                label={localDate(current.scan.createdAt)}
                selectedPointId={pointId}
                onSelect={onPoint}
                preview={false}
                syncGroup={current.scan.id}
              />
            </div>
          </div>
          <details className="rounded-xl border border-border bg-card p-3">
            <summary className="cursor-pointer font-medium">
              Diferencias por punto
            </summary>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fila · columna</TableHead>
                  <TableHead>Antes</TableHead>
                  <TableHead>Ahora</TableHead>
                  <TableHead>Cambio</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {comparison.pairs.map(({ before, after, change }) => (
                  <TableRow
                    key={after.id}
                    data-state={after.id === pointId ? "selected" : undefined}
                  >
                    <TableCell>
                      <button
                        type="button"
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        onClick={() => onPoint(after.id)}
                      >
                        {after.row + 1} · {after.col + 1}
                      </button>
                    </TableCell>
                    <TableCell>{localPointLabel(before)}</TableCell>
                    <TableCell>{localPointLabel(after)}</TableCell>
                    <TableCell>{changeLabels[change]}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        </section>
      )}
      {timeline.some((row) => row.coverage != null) && (
        <section className="space-y-3 rounded-xl border border-border bg-card p-4">
          <h3 className="font-semibold">Cobertura en el top 3</h3>
          <p className="text-xs text-muted-foreground">
            Solo se conectan mediciones completas con las mismas condiciones de
            búsqueda.
            {hasGap && " Carga las fechas anteriores para completar la serie."}
          </p>
          <ChartContainer
            className="h-52"
            config={{
              coverage: { label: "Cobertura top 3", color: "var(--primary)" },
            }}
          >
            <LineChart
              data={timeline}
              margin={{ top: 8, right: 18, bottom: 0, left: 0 }}
            >
              <ChartGrid />
              <ChartXAxis
                dataKey="timestamp"
                type="number"
                scale="time"
                domain={[
                  Date.parse(localScheduleInstant(firstDay, "00:00", timeZone)),
                  Date.parse(
                    localScheduleInstant(
                      localScheduleDay(lastDay, 1),
                      "00:00",
                      timeZone,
                    ),
                  ) - 1,
                ]}
                tickFormatter={(timestamp: number) =>
                  new Date(timestamp).toLocaleDateString("es-ES", {
                    month: "short",
                    day: "numeric",
                    timeZone,
                  })
                }
              />
              <ChartYAxis
                domain={[0, 100]}
                tickFormatter={(value: number) => value + " %"}
              />
              {milestones.map((item) => (
                <ReferenceLine
                  key={item.id}
                  x={Date.parse(item.occurredOn + "T12:00Z")}
                  stroke="var(--muted-foreground)"
                  strokeDasharray="3 3"
                />
              ))}
              <Line
                dataKey="coverage"
                stroke="var(--color-coverage)"
                strokeWidth={2}
                dot={{ r: 3 }}
                connectNulls={false}
                isAnimationActive={false}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(value) => localDate(Number(value))}
                    valueFormatter={(value) => localPercent(Number(value))}
                  />
                }
              />
            </LineChart>
          </ChartContainer>
          {milestones.length > 0 && (
            <div className="space-y-2 border-t pt-3">
              <h4 className="font-medium">Actividad publicada entre fechas</h4>
              {milestones.map((item) => (
                <p key={item.id} className="text-sm wrap-anywhere">
                  <span className="text-muted-foreground">
                    {new Date(item.occurredOn + "T12:00Z").toLocaleDateString(
                      "es-ES",
                      { timeZone },
                    )}{" "}
                    · {item.category}
                  </span>{" "}
                  · {item.description}
                </p>
              ))}
            </div>
          )}
          {activity.isError && (
            <p role="alert">No se pudo consultar la actividad publicada.</p>
          )}
        </section>
      )}
    </>
  );
}
