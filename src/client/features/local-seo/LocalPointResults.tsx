import { sameLocalBusiness } from "@/shared/local-comparisons";
import type { getLocalScan } from "@/serverFunctions/local-seo";
import { EmptyState } from "@/client/components/EmptyState";
import { Card, CardHeader, CardTitle } from "@/client/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
import { searchedFrom } from "./localPointDisplay";
import { variationMarker } from "@/shared/rank-map-presentation";
import { LocalPointStatus, localPointLabel } from "@/shared/local-seo";
import type { LocalGridDisplayPoint } from "./LocalRankGrid";
import { useDistanceUnit } from "./useDistanceUnit";

type PointResult = Awaited<ReturnType<typeof getLocalScan>>["results"][number];

export function LocalPointResults({
  point,
  results,
  cid,
  placeId,
  center,
}: {
  point: LocalGridDisplayPoint;
  results: PointResult[];
  cid: string | null;
  placeId: string | null;
  /** The center of this check's grid. The tracker's center can move later. */
  center: { latitude: number; longitude: number };
}) {
  const unit = useDistanceUnit();
  return (
    <Card className="h-full min-h-0 min-w-0 gap-0 overflow-hidden py-0 shadow-none">
      <CardHeader className="shrink-0 items-center gap-2 px-4 py-3">
        <CardTitle aria-live="polite" className="text-sm">
          Fila {point.row + 1} · Columna {point.col + 1} ·{" "}
          {localPointLabel(point)}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {searchedFrom(point, center, unit)}
          {point.status === LocalPointStatus.Completed &&
            " · Búsqueda completada"}
          {point.resultsCount != null &&
            results.length > 0 &&
            results.length < point.resultsCount &&
            (results.length === 1
              ? " · 1 negocio único"
              : ` · ${results.length} negocios únicos`)}
        </p>
        {point.change && (
          <p className="text-xs">
            {variationMarker(point).description} respecto a la medición
            comparada
          </p>
        )}
      </CardHeader>
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
        {point.status !== LocalPointStatus.Completed ? (
          <EmptyState
            variant="plain"
            title={
              point.status === LocalPointStatus.Pending
                ? "Búsqueda pendiente"
                : "Búsqueda fallida"
            }
            description={
              point.status === LocalPointStatus.Pending
                ? "La medición se actualizará al recibir los resultados."
                : "Este punto se excluye del cálculo de visibilidad. Los demás siguen disponibles."
            }
          />
        ) : results.length === 0 ? (
          <EmptyState
            variant="plain"
            title={
              point.resultsCount === 0 ? "Sin fichas" : "Detalle no disponible"
            }
            description={
              point.resultsCount === 0
                ? "Google Maps no devolvió negocios para esta ubicación."
                : "No se conserva la lista de negocios para este punto."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Pos.</TableHead>
                <TableHead>Negocio</TableHead>
                <TableHead>Reseñas</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {results.map((result) => (
                <TableRow
                  key={result.id}
                  data-state={
                    sameLocalBusiness(result, { cid, placeId })
                      ? "selected"
                      : undefined
                  }
                >
                  <TableCell className="font-mono">{result.rank}</TableCell>
                  <TableCell>
                    <p className="font-medium wrap-anywhere">
                      {result.title}
                      {sameLocalBusiness(result, { cid, placeId }) && (
                        <span className="block text-xs text-primary">
                          Tu oficina
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {result.address}
                    </p>
                  </TableCell>
                  <TableCell className="text-xs">
                    <p>
                      {result.rating == null
                        ? "—"
                        : `${result.rating.toLocaleString("es-ES")} ★`}
                    </p>
                    <p className="text-muted-foreground">
                      {result.reviews?.toLocaleString("es-ES") ?? "—"}
                    </p>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}
