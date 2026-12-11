import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CalendarDays, Camera, MessageSquare, Star } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
import { getLocalProfiles } from "@/serverFunctions/local-profile";
import { localDate } from "./localDisplay";

type History = Awaited<ReturnType<typeof getLocalProfiles>>;
type Snapshot = History["items"][number];
const weekdays = [
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
  "Domingo",
];
const statusLabel = {
  completed: "Capturada",
  not_found: "Ficha no encontrada",
  failed: "Consulta fallida",
};

function ProfileDetails({ item }: { item: Snapshot }) {
  if (item.status !== "completed")
    return (
      <p role="status" className="rounded-xl border bg-card p-5 text-sm">
        {statusLabel[item.status]}. Los resultados de posicionamiento de esta
        fecha se guardan por separado.
      </p>
    );
  const stars = [
    item.fiveStars,
    item.fourStars,
    item.threeStars,
    item.twoStars,
    item.oneStar,
  ];
  return (
    <div className="space-y-4">
      <dl className="grid gap-3 sm:grid-cols-3">
        {[
          {
            name: "Valoración",
            icon: Star,
            value:
              item.rating == null
                ? "—"
                : item.rating.toLocaleString("es-ES") + " / 5",
          },
          {
            name: "Reseñas",
            icon: MessageSquare,
            value: item.reviews?.toLocaleString("es-ES") ?? "—",
          },
          {
            name: "Fotografías",
            icon: Camera,
            value: item.photos?.toLocaleString("es-ES") ?? "—",
          },
        ].map(({ name, icon: Icon, value }) => (
          <div
            key={name}
            className="flex items-center justify-between gap-2 rounded-xl border bg-card p-4 sm:block"
          >
            <dt className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon size={16} />
              {name}
            </dt>
            <dd className="text-xl font-semibold tabular-nums sm:mt-2 sm:text-2xl">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="min-w-0 space-y-4 rounded-xl border bg-card p-5 text-sm">
          <h4 className="font-semibold">Datos de la ficha</h4>
          <dl className="space-y-3 wrap-anywhere">
            <div>
              <dt className="text-muted-foreground">Categoría principal</dt>
              <dd>{item.category ?? "—"}</dd>
            </div>
            {item.categories.length > 0 && (
              <div>
                <dt className="text-muted-foreground">Otras categorías</dt>
                <dd>{item.categories.join(", ")}</dd>
              </div>
            )}
            <div>
              <dt className="text-muted-foreground">Sitio web</dt>
              <dd>{item.website ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Teléfono</dt>
              <dd>{item.phone ?? "—"}</dd>
            </div>
          </dl>
          {stars.some((count) => count != null) && (
            <div className="space-y-2 border-t pt-4">
              <h4 className="font-semibold">Reseñas por puntuación</h4>
              {stars.map((count, i) => (
                <div
                  key={5 - i}
                  className="flex items-center gap-3 text-xs tabular-nums"
                >
                  <span>{5 - i} ★</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary"
                      style={{
                        width:
                          count != null && item.reviews
                            ? (count / item.reviews) * 100 + "%"
                            : "0%",
                      }}
                    />
                  </div>
                  <span>{count ?? "—"}</span>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="rounded-xl border bg-card p-5 text-sm">
          <h4 className="mb-3 flex items-center gap-2 font-semibold">
            <CalendarDays size={16} />
            Horario de atención
          </h4>
          <dl className="divide-y">
            {weekdays.map((day, index) => {
              const periods = item.hours.filter(
                (span) => span.weekday === index,
              );
              return (
                <div
                  className="flex flex-wrap justify-between gap-3 py-3"
                  key={day}
                >
                  <dt className="text-muted-foreground">{day}</dt>
                  <dd className="text-right tabular-nums">
                    {periods.length
                      ? periods
                          .map((span) =>
                            span.opens
                              ? `${span.opens} – ${span.closes}`
                              : "Cerrado",
                          )
                          .join(" · ")
                      : "—"}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      </div>
    </div>
  );
}

export function LocalProfile({
  projectId,
  trackerId,
  latestCheckId,
  latestCheckStatus,
}: {
  projectId: string;
  trackerId: string;
  latestCheckId?: string;
  latestCheckStatus?: string;
}) {
  const [selected, setSelected] = useState<string>();
  const query = useInfiniteQuery({
    queryKey: [
      "localSeo",
      projectId,
      "profiles",
      trackerId,
      latestCheckId,
      latestCheckStatus,
    ],
    queryFn: ({ pageParam }) =>
      getLocalProfiles({
        data: { projectId, trackerId, before: pageParam ?? undefined },
      }),
    initialPageParam: null as History["next"],
    getNextPageParam: (page) => page.next,
  });
  if (query.isPending) return <SkeletonCard />;
  if (!query.data)
    return (
      <p role="alert">
        No se pudo cargar el histórico de la ficha.{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          Reintentar
        </Button>
      </p>
    );
  const snapshots = query.data.pages.flatMap((page) => page.items);
  const current =
    snapshots.find((item) => item.checkId === selected) ?? snapshots[0];
  if (!current)
    return (
      <div className="rounded-xl border bg-card p-5 text-sm">
        <h3 className="font-semibold">Aún no hay capturas de la ficha</h3>
        <p className="mt-2 text-muted-foreground">
          Cada nueva medición guardará la valoración, las reseñas, las
          categorías y el horario disponibles en Google Maps.
        </p>
      </div>
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Ficha de Google Maps</h3>
        <select
          aria-label="Fecha de la captura"
          className="max-w-full rounded-lg border bg-card px-3 py-2 text-sm"
          value={current.checkId}
          onChange={(event) => setSelected(event.target.value)}
        >
          {snapshots.map((item) => (
            <option key={item.checkId} value={item.checkId}>
              {localDate(item.capturedAt)}
            </option>
          ))}
        </select>
      </div>
      <ProfileDetails item={current} />
      <h3 className="font-semibold">Histórico de la ficha</h3>
      <TableCard>
        <Table>
          <TableHeader>
            <TableRow>
              {[
                "Fecha",
                "Valoración",
                "Reseñas",
                "Fotos",
                "Categoría principal",
                "Estado",
              ].map((label) => (
                <TableHead key={label}>{label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {snapshots.map((item) => (
              <TableRow
                key={item.checkId}
                className={item === current ? "bg-muted" : undefined}
              >
                <TableCell>
                  <button
                    type="button"
                    className="cursor-pointer text-left whitespace-nowrap text-primary hover:underline"
                    aria-pressed={item === current}
                    onClick={() => setSelected(item.checkId)}
                  >
                    {localDate(item.capturedAt)}
                  </button>
                </TableCell>
                <TableCell>
                  {item.rating?.toLocaleString("es-ES") ?? "—"}
                </TableCell>
                <TableCell>
                  {item.reviews?.toLocaleString("es-ES") ?? "—"}
                </TableCell>
                <TableCell>
                  {item.photos?.toLocaleString("es-ES") ?? "—"}
                </TableCell>
                <TableCell>{item.category ?? "—"}</TableCell>
                <TableCell>{statusLabel[item.status]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableCard>
      {query.isError && (
        <p role="alert">No se pudo actualizar el histórico de la ficha.</p>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          pending={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Ver capturas anteriores
        </Button>
      )}
    </div>
  );
}
