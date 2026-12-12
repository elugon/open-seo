import { useMemo, useState } from "react";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { sort } from "remeda";
import { Button } from "@/client/components/ui/button";
import { Badge } from "@/client/components/ui/badge";
import { DataTable, useDataTable } from "@/client/components/table/DataTable";
import { SortableHeader } from "@/client/components/table/SortableHeader";
import { RANK_TRACKING_HEADER_CLASS } from "@/client/features/rank-tracking/RankTrackingColumns";
import { isLocalScanActive, LocalScanStatus } from "@/shared/local-seo";
import {
  localDate,
  localStatusLabel,
  type LocalTrackerData as TrackerData,
} from "./localDisplay";

type KeywordRow = TrackerData["keywords"][number] & {
  latest: TrackerData["scans"][number] | undefined;
};

const NO_SORTING: SortingState = [];

/** A keyword's newest scan with results, or its newest scan. */
export function latestKeywordScan(
  scans: TrackerData["scans"],
  keywordId: string,
) {
  const keywordScans = scans.filter((scan) => scan.keywordId === keywordId);
  return (
    keywordScans.find((scan) => (scan.summary?.completed ?? 0) > 0) ??
    keywordScans[0]
  );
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
  const rows = useMemo(
    () =>
      keywords.map((keyword) => ({
        ...keyword,
        latest: latestKeywordScan(scans, keyword.id),
      })),
    [keywords, scans],
  );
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
                </button>
              );
            },
          }),
        ),
      ];
    return [
      keywordColumn,
      {
        id: "averageRank",
        accessorFn: (row) => row.latest?.summary?.averageRank ?? undefined,
        header: ({ column }) => (
          <SortableHeader
            column={column}
            label="Posición media"
            className={RANK_TRACKING_HEADER_CLASS}
          />
        ),
        cell: ({ row }) =>
          row.original.latest?.summary?.averageRank?.toLocaleString("es-ES") ??
          "—",
        meta: { cellClassName: "font-mono text-xs" },
        sortUndefined: "last",
      },
      {
        id: "top3Percent",
        accessorFn: (row) => row.latest?.summary?.top3Percent ?? undefined,
        header: ({ column }) => (
          <SortableHeader
            column={column}
            label="Cobertura top 3"
            className={RANK_TRACKING_HEADER_CLASS}
          />
        ),
        cell: ({ row }) =>
          row.original.latest?.summary?.top3Percent == null
            ? "—"
            : `${row.original.latest.summary.top3Percent}%`,
        meta: { cellClassName: "font-mono text-xs" },
        sortUndefined: "last",
      },
      {
        id: "pointsFound",
        accessorFn: (row) => row.latest?.summary?.found,
        header: ({ column }) => (
          <SortableHeader
            column={column}
            label="Presencia"
            className={RANK_TRACKING_HEADER_CLASS}
          />
        ),
        cell: ({ row }) =>
          row.original.latest?.summary
            ? `${row.original.latest.summary.found}/${row.original.latest.summary.completed}`
            : "—",
        meta: { cellClassName: "font-mono text-xs" },
        sortUndefined: "last",
      },
      {
        id: "lastChecked",
        accessorFn: (row) => row.latest?.createdAt,
        header: ({ column }) => (
          <SortableHeader
            column={column}
            label="Última medición"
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
    <DataTable
      table={table}
      activeRowId={selectedKeywordId}
      onRowClick={(row) => onSelect(row.id)}
      empty={{
        title: "Sin palabras clave",
        description: "Aún no se han configurado búsquedas para esta oficina.",
        action: onManage && (
          <Button size="sm" onClick={onManage}>
            Añadir palabras clave
          </Button>
        ),
      }}
    />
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
