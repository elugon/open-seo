import { searchBreakdown } from "@/shared/local-summary";
import { CoverageMap } from "./LocalCoverageMap";
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import { getLocalSummary } from "@/serverFunctions/local-summary";

import { isLocalScanActive } from "@/shared/local-seo";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";

import {
  localDate,
  localDelta,
  localPercent,
  localStatusLabel,
  type LocalTrackerData,
} from "./localDisplay";

type Props = {
  projectId: string;
  data: LocalTrackerData;
  checkId?: string;
  onSearchChange: (search: LocalSeoSearch) => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
};
export function LocalSummary({
  projectId,
  data,
  checkId,
  onSearchChange,
  hasMore,
  loadingMore,
  loadMore,
}: Props) {
  const trackerId = data.tracker.id;
  const latest = data.checks[0];
  const query = useQuery({
    queryKey: [
      "localSeo",
      projectId,
      "tracker",
      trackerId,
      "summary",
      checkId,
      latest?.id,
      latest?.status,
    ],
    queryFn: () => getLocalSummary({ data: { projectId, trackerId, checkId } }),
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) =>
      state.data && isLocalScanActive(state.data.check.status) ? 4000 : false,
  });
  if (query.isPending) return <SkeletonCard />;
  const snapshot = query.data;
  if (query.isError)
    return (
      <div role="alert" className="space-x-3">
        No se pudo consultar la medición.{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          Reintentar
        </Button>
        {checkId && (
          <Button variant="outline" onClick={() => onSearchChange({})}>
            Ver la última
          </Button>
        )}
      </div>
    );
  if (!snapshot)
    return (
      <div className="rounded-xl border border-border p-6">
        <h3 className="font-semibold">Todavía no hay mediciones</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {data.keywords.length
            ? "La primera medición mostrará en qué zonas aparece esta oficina."
            : "El seguimiento empieza al añadir palabras clave."}
        </p>
        <Button
          className="mt-4"
          variant="outline"
          onClick={() => onSearchChange({ view: "keywords" })}
        >
          Ver palabras clave
        </Button>
      </div>
    );
  const { check, summary, profile, comparison, provisional, nextCheckAt } =
    snapshot;
  const breakdown = searchBreakdown(summary);
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Medición del resumen"
          className="min-w-0 max-w-full rounded-lg border border-border bg-background px-2 py-1.5"
          value={check.id}
          onChange={(e) =>
            onSearchChange({
              view: "summary",
              check: e.target.value || undefined,
            })
          }
        >
          {checkId && <option value="">Volver a la última</option>}
          {!data.checks.some((c) => c.id === check.id) && (
            <option value={check.id}>{localDate(check.createdAt)}</option>
          )}
          {data.checks.map((c) => (
            <option key={c.id} value={c.id}>
              {localDate(c.createdAt)} · {localStatusLabel[c.status]}
            </option>
          ))}
        </select>
        {hasMore && (
          <Button
            variant="ghost"
            size="sm"
            pending={loadingMore}
            onClick={loadMore}
          >
            Más fechas
          </Button>
        )}
        <span className="mr-auto text-xs text-muted-foreground">
          {nextCheckAt
            ? "Próxima medición · " + localDate(nextCheckAt)
            : "Sin próxima medición programada"}
        </span>
        {!provisional && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onSearchChange({ view: "reports", check: check.id })}
          >
            <FileText />
            {data.canEdit ? "Crear informe" : "Ver informe"}
          </Button>
        )}
      </div>
      {provisional && (
        <p role="status" className="rounded-lg border border-border p-3">
          Resultados provisionales · {summary.completed} de {summary.total}{" "}
          búsquedas completadas. {summary.failed} fallidas y {summary.pending}{" "}
          pendientes.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {[
          [
            "Visibilidad en el top 20",
            localPercent(summary.visibilityPercent),
            summary.found + " de " + summary.completed + " búsquedas",
          ],
          [
            "Cobertura en el top 3",
            localPercent(summary.top3Percent),
            summary.top3 + " de " + summary.completed + " búsquedas",
          ],
          [
            "Palabras con presencia",
            snapshot.visibleKeywords + " / " + snapshot.keywords.length,
            "En al menos un punto",
          ],
          [
            "Valoración en Google",
            profile?.rating?.toLocaleString("es-ES") ?? "—",
            profile?.reviews == null
              ? "Sin datos de reseñas"
              : profile.reviews +
                (profile.reviews === 1 ? " reseña" : " reseñas"),
          ],
        ].map(([label, value, detail]) => (
          <div
            className="rounded-xl border border-border bg-card p-3 sm:p-4"
            key={label}
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
              {value}
            </dd>
            <dd className="text-xs text-muted-foreground">{detail}</dd>
          </div>
        ))}
      </dl>
      <details className="rounded-xl border border-border px-4 py-3">
        <summary className="cursor-pointer font-medium">
          Detalle de las búsquedas{" "}
          <span className="font-normal text-muted-foreground">
            {" "}
            · {summary.completed} de {summary.total} completadas · Cobertura
            técnica {localPercent(breakdown.coverage)}
          </span>
        </summary>
        <dl className="mt-3 grid gap-x-8 sm:grid-cols-2">
          {breakdown.rows.map(([label, count]) => (
            <div
              key={label}
              className="flex justify-between gap-3 border-t border-border py-2"
            >
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-semibold tabular-nums">{count}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">
          Cada búsqueda corresponde a una palabra clave en un punto. Las
          búsquedas sin resultados cuentan como completadas. Las pendientes y
          fallidas se excluyen del cálculo de visibilidad.
        </p>
      </details>
      {!!snapshot.points.length && (
        <CoverageMap
          key={check.id}
          projectId={projectId}
          snapshot={snapshot}
          onSearchChange={onSearchChange}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h3 className="font-semibold">Evolución del top 3</h3>
          {comparison ? (
            <>
              <p className="text-xl font-semibold">
                {localPercent(comparison.before.top3Percent)} →{" "}
                {localPercent(comparison.after.top3Percent)} ·{" "}
                {localDelta(comparison.delta)}
              </p>
              <p>
                Desde el {localDate(comparison.createdAt)} ·{" "}
                {comparison.commonKeywords}{" "}
                {comparison.commonKeywords === 1 ? "palabra" : "palabras"} en
                común.
              </p>
            </>
          ) : (
            <p>
              Aún no hay una medición anterior comparable para esta zona y estas
              palabras clave.
            </p>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onSearchChange({
                view: "history",
                keyword: snapshot.keywords[0]?.keywordId,
                scan: snapshot.keywords[0]?.scanId,
              })
            }
          >
            Ver evolución
          </Button>
        </section>
        <section className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h3 className="font-semibold">
            Competidores con más presencia en el top 3
          </h3>
          {!snapshot.rivals.length && <p>Sin competidores identificados.</p>}
          {snapshot.rivals.slice(0, 5).map((r, i) => (
            <div className="flex justify-between gap-2" key={i}>
              <span className="wrap-anywhere">{r.title}</span>
              <strong className="shrink-0">
                {localPercent(r.top3Percent)}
              </strong>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onSearchChange({
                view: "competitors",
                keyword: snapshot.keywords[0]?.keywordId,
                scan: snapshot.keywords[0]?.scanId,
              })
            }
          >
            Comparar por palabra
          </Button>
        </section>
        <section className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h3 className="font-semibold">Oportunidades por palabra clave</h3>
          {(
            [
              ["near", "Posiciones 4 a 10"],
              ["deep", "Posiciones 11 a 20"],
              ["absent", "Sin presencia"],
              ["declined", "Pierden cobertura en el top 3"],
            ] as const
          ).map(([key, title]) => (
            <details key={key} className="border-t border-border py-2">
              <summary className="cursor-pointer">
                {title} · {snapshot.opportunities[key].length}
              </summary>
              {snapshot.opportunities[key].map((k) => (
                <button
                  type="button"
                  className="block py-1 text-left text-primary wrap-anywhere hover:underline"
                  key={k.keywordId}
                  onClick={() =>
                    onSearchChange({
                      view: "map",
                      keyword: k.keywordId,
                      scan: k.scanId,
                    })
                  }
                >
                  {k.keyword}
                </button>
              ))}
            </details>
          ))}
        </section>
        <section className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h3 className="font-semibold">
            Actividad compartida hasta esta medición
          </h3>
          {!snapshot.activity.length && (
            <p>No hay actuaciones compartidas en este periodo.</p>
          )}
          {snapshot.activity.slice(0, 4).map((a, i) => (
            <p key={i} className="wrap-anywhere">
              <span className="text-muted-foreground">
                {a.occurredOn} · {a.category}
              </span>
              <br />
              {a.description}
            </p>
          ))}
        </section>
      </div>
    </div>
  );
}
