import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { localSummaryCoverage } from "@/shared/local-summary";
import { localPointLabel, LocalPointStatus } from "@/shared/local-seo";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";
import type { LocalSummary as Snapshot } from "@/server/features/local-seo/services/localSummary";
import { LocalRankGrid } from "./LocalRankGrid";
import { localPercent } from "./localDisplay";
type SectionProps = {
  projectId: string;
  snapshot: Snapshot;
  onSearchChange: (search: LocalSeoSearch) => void;
};
export function CoverageMap({
  projectId,
  snapshot,
  onSearchChange,
}: SectionProps) {
  const [threshold, setThreshold] = useState<3 | 10 | 20>(3);
  const [selectedId, setId] = useState<string>();
  const { points } = snapshot;
  const selected =
    points.find((p) => p.id === selectedId) ??
    points[Math.floor(points.length / 2)];
  const current = localSummaryCoverage(selected.summary, threshold);
  const markers = points.map(
    ({ id, row, col, latitude, longitude, summary }) => ({
      id,
      row,
      col,
      latitude,
      longitude,
      rank: null,
      resultsCount: null,
      status: summary.completed
        ? LocalPointStatus.Completed
        : summary.pending
          ? LocalPointStatus.Pending
          : LocalPointStatus.Failed,
      coverage: localSummaryCoverage(summary, threshold).percent,
    }),
  );
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">Visibilidad por zona</h3>
          <p className="text-xs text-muted-foreground">
            Porcentaje de palabras en el top {threshold} entre las búsquedas
            completadas de cada punto.
          </p>
        </div>
        <div className="flex gap-1">
          {([3, 10, 20] as const).map((n) => (
            <Button
              size="sm"
              key={n}
              variant={threshold === n ? "default" : "outline"}
              aria-pressed={threshold === n}
              onClick={() => setThreshold(n)}
            >
              Top {n}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="h-[28rem] min-w-0 sm:h-[32rem]">
          <LocalRankGrid
            projectId={projectId}
            points={markers}
            selectedPointId={selected.id}
            onSelect={setId}
            preview={false}
            coverage
            label={"Cobertura top " + threshold}
          />
        </div>
        <div className="flex max-h-[32rem] min-w-0 flex-col rounded-xl border border-border bg-card p-4">
          <h4 className="font-semibold">
            Fila {selected.row + 1} · Columna {selected.col + 1}
          </h4>
          <p className="my-1 text-2xl font-semibold tabular-nums">
            {localPercent(current.percent)}
          </p>
          <p className="mb-3 text-muted-foreground">
            {current.count} de {current.completed}{" "}
            {current.completed === 1 ? "palabra" : "palabras"} en el top{" "}
            {threshold}
          </p>
          <div className="min-h-0 overflow-y-auto">
            {selected.keywords.map((k) => (
              <button
                type="button"
                key={k.keywordId}
                className="block w-full border-t border-border py-2 pr-1 text-left wrap-anywhere hover:bg-muted"
                onClick={() =>
                  onSearchChange({
                    view: "map",
                    keyword: k.keywordId,
                    scan: k.scanId,
                    point: k.pointId,
                  })
                }
              >
                <span className="flex justify-between gap-1 font-medium">
                  {k.keyword}
                  <ArrowUpRight className="size-4 shrink-0" />
                </span>
                <span className="text-primary">{localPointLabel(k)}</span>
                {k.rivals.length > 0 && (
                  <span className="block text-xs text-muted-foreground">
                    {k.rivals
                      .map((r) => "#" + r.rank + " " + r.title)
                      .join(" · ")}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
