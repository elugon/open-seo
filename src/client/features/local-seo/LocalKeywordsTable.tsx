import { useMemo, useState } from "react";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { keys, sort } from "remeda";
import { foldLocationText } from "@/shared/serp-location-search";
import { Input } from "@/client/components/ui/input";
import {
  hasSmallLocalSample,
  latestKeywordScan,
  localKeywordMetrics,
} from "@/shared/local-keyword-metrics";
import { Button } from "@/client/components/ui/button";
import { Badge } from "@/client/components/ui/badge";
import { DataTable, useDataTable } from "@/client/components/table/DataTable";
import { SortableHeader } from "@/client/components/table/SortableHeader";
import { RANK_TRACKING_HEADER_CLASS } from "@/client/features/rank-tracking/RankTrackingColumns";
import { isLocalScanActive, LocalScanStatus } from "@/shared/local-seo";
import {
  localDate,
  localDelta,
  localPercent,
  localStatusLabel,
  type LocalTrackerData as TrackerData,
} from "./localDisplay";

type KeywordRow = TrackerData["keywords"][number] & {
  metrics: ReturnType<typeof localKeywordMetrics>;
  latest: TrackerData["scans"][number] | undefined;
};

const NO_SORTING: SortingState = [];

const filters = {
  present: "Con presencia",
  absent: "Sin presencia",
  opportunity: "Oportunidades (4–10)",
  deep: "En posiciones 11–20",
  improved: "Mejoran en top 3",
  declined: "Retroceden en top 3",
} as const;

function metricColumn(
  id: string,
  label: string,
  value: (row: KeywordRow) => number | null | undefined,
  format: (value: number, row: KeywordRow) => React.ReactNode = localPercent,
): ColumnDef<KeywordRow> {
  return {
    id,
    accessorFn: (row) => value(row) ?? undefined,
    header: ({ column }) => (
      <SortableHeader
        column={column}
        label={label}
        ariaLabel={"Ordenar por " + label}
        className={RANK_TRACKING_HEADER_CLASS}
        align="right"
      />
    ),
    cell: ({ row }) => {
      const result = value(row.original);
      return result == null ? "—" : format(result, row.original);
    },
    meta: { cellClassName: "text-right tabular-nums" },
    sortUndefined: "last",
  };
}

export function LocalKeywordsTable({
  data,
  history,
  selectedKeywordId,
  selectedScanId,
  onSelect,
  onManage,
}: {
  data: TrackerData;
  history: boolean;
  selectedKeywordId?: string;
  selectedScanId?: string;
  onSelect: (keywordId: string, scanId?: string) => void;
  onManage?: () => void;
}) {
  const { keywords, scans, checks } = data;
  const [sorting, setSorting] = useState<SortingState>([
    { id: "keyword", desc: false },
  ]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters | "">("");
  const rows = useMemo(() => {
    const term = foldLocationText(query);
    return keywords
      .filter(({ keyword }) => foldLocationText(keyword).includes(term))
      .map((keyword) => {
        const latest = latestKeywordScan(scans, keyword.id);
        return {
          ...keyword,
          latest,
          metrics: localKeywordMetrics(latest, scans),
        };
      })
      .filter((row) => !filter || row.metrics[filter]);
  }, [keywords, scans, query, filter]);
  const columns = useMemo<ColumnDef<KeywordRow>[]>(() => {
    const keywordColumn: ColumnDef<KeywordRow> = {
      id: "keyword",
      accessorKey: "keyword",
      header: ({ column }) =>
        history ? (
          "Palabra clave"
        ) : (
          <SortableHeader
            column={column}
            label="Palabra clave"
            ariaLabel="Ordenar por palabra clave"
            className={RANK_TRACKING_HEADER_CLASS}
          />
        ),
      meta: { headerClassName: "w-1/3 min-w-48", cellClassName: "font-medium" },
      cell: ({ row }) => (
        <button
          type="button"
          className="text-left font-medium decoration-dotted underline-offset-2 hover:underline"
          aria-pressed={row.id === selectedKeywordId}
          title="Ver mapa de posiciones"
          onClick={(event) => {
            event.stopPropagation();
            onSelect(row.id);
          }}
        >
          {row.original.keyword}
          {row.original.archivedAt && (
            <Badge variant="secondary" className="ml-2">
              Archivada
            </Badge>
          )}
        </button>
      ),
    };
    if (history)
      return [
        keywordColumn,
        ...sort(
          checks.filter((check) => !isLocalScanActive(check.status)),
          (a, b) => a.createdAt.localeCompare(b.createdAt),
        ).map(
          (check): ColumnDef<KeywordRow> => ({
            id: check.id,
            header: () => (
              <span title={localDate(check.createdAt)}>
                {new Date(check.createdAt).toLocaleString("es-ES", {
                  timeZone: "Europe/Madrid",
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            ),
            meta: {
              headerClassName: "min-w-36 text-right",
              cellClassName: "text-right",
            },
            cell: ({ row }) => {
              const scan = scans.find(
                (candidate) =>
                  candidate.checkId === check.id &&
                  candidate.keywordId === row.id,
              );
              if (!scan)
                return <span className="text-muted-foreground">—</span>;
              return (
                <button
                  type="button"
                  className="font-mono text-xs decoration-dotted underline-offset-2 hover:underline aria-pressed:text-primary"
                  aria-pressed={scan.id === selectedScanId}
                  title={`Ver mapa de ${row.original.keyword}, ${localDate(check.createdAt)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(row.id, scan.id);
                  }}
                >
                  {scan.status === LocalScanStatus.Failed
                    ? "Fallida"
                    : (scan.summary?.averageRank?.toLocaleString("es-ES") ??
                      "—")}
                  {scan.summary && hasSmallLocalSample(scan.summary) && (
                    <SmallSample />
                  )}
                </button>
              );
            },
          }),
        ),
      ];
    return [
      keywordColumn,
      metricColumn(
        "visibility",
        "Visibilidad",
        (row) => row.latest?.summary?.visibilityPercent,
      ),
      metricColumn(
        "top3Percent",
        "Top 3",
        (row) => row.latest?.summary?.top3Percent,
      ),
      metricColumn(
        "top10Percent",
        "Top 10",
        (row) => row.latest?.summary?.top10Percent,
      ),
      metricColumn(
        "averageRank",
        "Media al aparecer",
        (row) => row.latest?.summary?.averageRank,
        (value, row) => (
          <>
            {value.toLocaleString("es-ES")}
            {row.metrics.smallSample && <SmallSample />}
          </>
        ),
      ),
      metricColumn(
        "pointsFound",
        "Presencia",
        (row) =>
          row.latest?.summary?.completed ? row.latest.summary.found : undefined,
        (value, row) => value + "/" + row.latest?.summary?.completed,
      ),
      metricColumn(
        "change",
        "Cambio top 3",
        (row) => row.metrics.delta,
        localDelta,
      ),
      {
        id: "lastChecked",
        accessorFn: (row) => row.latest?.createdAt,
        header: ({ column }) => (
          <SortableHeader
            column={column}
            label="Última medición"
            ariaLabel="Ordenar por última medición"
            className={RANK_TRACKING_HEADER_CLASS}
          />
        ),
        cell: ({ row }) => <LastChecked scan={row.original.latest} />,
        meta: { cellClassName: "text-xs text-muted-foreground" },
        sortUndefined: "last",
      },
    ];
  }, [history, checks, scans, onSelect, selectedKeywordId, selectedScanId]);
  const table = useDataTable({
    data: rows,
    columns,
    state: { sorting: history ? NO_SORTING : sorting },
    onSortingChange: setSorting,
    withSorting: true,
    enableSortingRemoval: false,
    getRowId: (row) => row.id,
  });
  return (
    <div className="min-w-0 space-y-3">
      {!!keywords.length && (
        <div className="flex flex-wrap items-center gap-3">
          <Input
            type="search"
            aria-label="Buscar palabra clave"
            placeholder="Buscar palabra clave"
            className="sm:max-w-xs"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {!history && (
            <select
              className="h-10 rounded-lg border border-input bg-background px-2 text-sm"
              aria-label="Filtrar por resultado"
              value={filter}
              onChange={(event) =>
                setFilter(
                  keys(filters).find((key) => key === event.target.value) ?? "",
                )
              }
            >
              <option value="">Todos los resultados</option>
              {Object.entries(filters).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {rows.length} de {keywords.length}
          </span>
        </div>
      )}
      {!history && !!keywords.length && (
        <p className="text-xs text-muted-foreground">
          Último resultado por palabra clave. La media solo incluye los puntos
          donde apareces. El cambio indica la diferencia en puntos porcentuales
          respecto a la medición anterior con la misma área y todos los puntos
          medidos.
        </p>
      )}
      <p className="text-xs text-muted-foreground lg:hidden">
        Desliza la tabla para ver más columnas →
      </p>
      <DataTable
        table={table}
        activeRowId={selectedKeywordId}
        onRowClick={(row) => onSelect(row.id)}
        empty={
          keywords.length
            ? {
                title: "Sin coincidencias",
                description: "Prueba con otra búsqueda o cambia el filtro.",
                action: (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setFilter("");
                    }}
                  >
                    Limpiar filtros
                  </Button>
                ),
              }
            : {
                title: "Sin palabras clave",
                description: data.archivedKeywords.length
                  ? "Activa «Mostrar archivadas» para consultar los resultados anteriores."
                  : "Aún no se han configurado búsquedas para esta oficina.",
                action: onManage && (
                  <Button size="sm" onClick={onManage}>
                    Añadir palabras clave
                  </Button>
                ),
              }
        }
      />
    </div>
  );
}

function SmallSample() {
  return (
    <Badge
      variant="secondary"
      className="ml-2"
      title="Aparece en menos del 20 % de los puntos medidos"
    >
      Muestra pequeña
    </Badge>
  );
}

function LastChecked({ scan }: { scan: KeywordRow["latest"] }) {
  if (!scan) return "Sin medir";
  return (
    <span className="flex flex-wrap items-center gap-2">
      {localDate(scan.createdAt)}
      {scan.status !== LocalScanStatus.Completed && (
        <Badge
          variant={
            scan.status === LocalScanStatus.Failed ? "destructive" : "secondary"
          }
        >
          {localStatusLabel[scan.status]}
        </Badge>
      )}
    </span>
  );
}
