import { useQuery } from "@tanstack/react-query";
import { summarizeLocalPoints } from "@/shared/local-comparisons";
import { localOfficeOptions } from "./localOfficeQueries";
import { localDate, localPercent, type LocalScanData } from "./localDisplay";

export function LocalBaseline({
  projectId,
  current,
}: {
  projectId: string;
  current: LocalScanData;
}) {
  const offices = useQuery(localOfficeOptions(projectId));
  const office = offices.data?.find(({ id }) => id === current.scan.trackerId);
  const summary = summarizeLocalPoints(current.points);
  if (!summary.completed)
    return (
      <p role="status">
        Aún no hay puntos medidos para establecer una referencia.
      </p>
    );
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4">
      <header>
        <h3 className="font-semibold">Punto de partida</h3>
        <p className="text-sm text-muted-foreground">
          {localDate(current.scan.createdAt)} · {summary.completed} de{" "}
          {summary.total} puntos medidos
        </p>
      </header>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          ["Cobertura top 3", localPercent(summary.top3Percent)],
          ["Presencia", summary.found + "/" + summary.completed],
          ["Puntos en el top 3", summary.top3],
          ["Puntos en el top 10", summary.top10],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-xl font-semibold whitespace-nowrap tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="border-t pt-3 text-sm text-muted-foreground">
        {office?.nextCheckAt
          ? "Próxima medición de la oficina · " + localDate(office.nextCheckAt)
          : offices.isPending
            ? "Consultando la próxima medición…"
            : office
              ? "La oficina no tiene otra medición programada."
              : "No se pudo consultar la próxima medición."}{" "}
        Para ver cambios, selecciona dos mediciones de esta palabra con la misma
        configuración.
      </p>
    </section>
  );
}
