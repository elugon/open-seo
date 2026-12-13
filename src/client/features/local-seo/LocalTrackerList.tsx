import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ClientOnly, Link } from "@tanstack/react-router";
import { ArrowRight, Grid3x3, KeyRound, Plus, Star } from "lucide-react";
import { LocalGridIllustration } from "@/client/components/EmptyIllustrations";
import { EmptyState } from "@/client/components/EmptyState";
import { Badge } from "@/client/components/ui/badge";
import { Card } from "@/client/components/ui/card";
import { Button, buttonVariants } from "@/client/components/ui/button";
import { Skeleton } from "@/client/components/ui/skeleton";
import { projectAccessQueryOptions } from "@/client/features/projects/projectQueries";
import { localAreaLabel, LocalScanStatus } from "@/shared/local-seo";
import {
  localDate,
  localDelta,
  localPercent,
  localStatusLabel,
} from "./localDisplay";
import { localOfficeOptions, type LocalOffice } from "./localOfficeQueries";
import { useDistanceUnit } from "./useDistanceUnit";

const Preview = lazy(() => import("./OfficePreviewMap"));
const OFFICES_PER_PAGE = 4;

function OfficeStatus({ office }: { office: LocalOffice }) {
  if (office.archivedAt) return <Badge variant="outline">Archivada</Badge>;
  if (!office.keywordCount)
    return <Badge variant="warning">Sin palabras clave</Badge>;
  if (!office.status) return <Badge variant="secondary">Sin medir</Badge>;
  const variants = {
    [LocalScanStatus.Completed]: "success",
    [LocalScanStatus.Failed]: "destructive",
    [LocalScanStatus.Partial]: "warning",
    [LocalScanStatus.Queued]: "info",
    [LocalScanStatus.Running]: "info",
  } as const;
  return (
    <Badge variant={variants[office.status]}>
      {localStatusLabel[office.status]}
    </Badge>
  );
}

function OfficeCard({
  projectId,
  office,
}: {
  projectId: string;
  office: LocalOffice;
}) {
  const unit = useDistanceUnit();
  const name = office.alias ?? office.title;
  const loading = <Skeleton className="h-full rounded-none" />;
  return (
    <Card className="min-w-0 gap-0 py-0 shadow-none">
      <div className="h-44 overflow-hidden border-b">
        <ClientOnly fallback={loading}>
          <Suspense fallback={loading}>
            <Preview
              key={`${office.latitude},${office.longitude}`}
              projectId={projectId}
              latitude={office.latitude}
              longitude={office.longitude}
            />
          </Suspense>
        </ClientOnly>
      </div>
      <div className="flex flex-1 flex-col gap-4 p-4 sm:p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xl font-semibold tracking-tight wrap-anywhere">
              {name}
            </h3>
            <OfficeStatus office={office} />
          </div>
          {office.address && (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {office.address}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="inline-flex items-center gap-1.5">
            <KeyRound className="size-4 text-muted-foreground" />
            {office.keywordCount}{" "}
            {office.keywordCount === 1 ? "palabra clave" : "palabras clave"}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Grid3x3 className="size-4 text-muted-foreground" />
            {localAreaLabel(office, unit)}
          </span>
        </div>
        <dl className="mt-auto grid grid-cols-2 md:grid-cols-3 gap-3 border-y py-3">
          <div>
            <dt className="text-xs text-muted-foreground">
              Visibilidad en el top 20
            </dt>
            <dd className="text-lg font-semibold tabular-nums">
              {localPercent(office.visibilityPercent)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Cobertura en el top 3
            </dt>
            <dd className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
              <span className="text-lg font-semibold">
                {localPercent(office.top3Percent)}
              </span>
              {office.top3Delta != null && (
                <span
                  className="text-xs text-muted-foreground"
                  title="Cambio desde la medición comparable anterior"
                >
                  {localDelta(office.top3Delta)}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Valoración en Google
            </dt>
            <dd className="flex flex-wrap items-center gap-x-1.5 tabular-nums">
              {office.rating != null && (
                <Star className="size-4 fill-amber-400 text-amber-500" />
              )}
              <span className="text-lg font-semibold">
                {office.rating?.toLocaleString("es-ES", {
                  minimumFractionDigits: 1,
                }) ?? "—"}
              </span>
              {office.reviews != null && (
                <span className="text-xs text-muted-foreground">
                  {office.reviews.toLocaleString("es-ES")}{" "}
                  {office.reviews === 1 ? "reseña" : "reseñas"}
                </span>
              )}
            </dd>
          </div>
        </dl>
        <dl className="grid gap-1.5 text-sm">
          <div className="flex flex-wrap justify-between gap-x-2">
            <dt className="text-muted-foreground">Última medición</dt>
            <dd>
              {office.lastCheckAt
                ? localDate(office.lastCheckAt)
                : "Sin mediciones"}
            </dd>
          </div>
          <div className="flex flex-wrap justify-between gap-x-2">
            <dt className="text-muted-foreground">Próxima medición</dt>
            <dd>
              {office.nextCheckAt
                ? localDate(office.nextCheckAt)
                : "Sin programar"}
            </dd>
          </div>
        </dl>
        <Link
          to="/p/$projectId/local-seo/$trackerId"
          params={{ projectId, trackerId: office.id }}
          search={{}}
          className={buttonVariants({ variant: "outline" })}
          aria-label={`Ver oficina ${name}`}
        >
          <span className="truncate">Ver {name}</span> <ArrowRight />
        </Link>
      </div>
    </Card>
  );
}

export function LocalTrackerList({
  projectId,
  onAdd,
}: {
  projectId: string;
  onAdd: () => void;
}) {
  const query = useQuery(localOfficeOptions(projectId));
  const access = useQuery(projectAccessQueryOptions(projectId));
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(0);
  if (query.isPending)
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    );
  if (query.isError || !query.data)
    return (
      <div role="alert" className="space-y-2">
        <p>No se pudieron cargar las oficinas del proyecto.</p>
        <Button
          variant="outline"
          pending={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Reintentar
        </Button>
      </div>
    );
  const canEdit = access.isSuccess && access.data.accessRole !== "viewer";
  const offices = query.data.filter(
    (row) => Boolean(row.archivedAt) === archived,
  );
  const hasArchived = query.data.some((row) => row.archivedAt);
  const totalPages = Math.ceil(offices.length / OFFICES_PER_PAGE);
  const currentPage = Math.max(0, Math.min(page, totalPages - 1));
  const start = currentPage * OFFICES_PER_PAGE;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {archived ? "Oficinas archivadas" : "Todas las oficinas"}{" "}
          <span className="ml-1 text-muted-foreground">{offices.length}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {(hasArchived || archived) && (
            <Button
              variant="outline"
              onClick={() => {
                setArchived(!archived);
                setPage(0);
              }}
            >
              {archived ? "Ver activas" : "Ver archivadas"}
            </Button>
          )}
          {canEdit && !archived && (
            <Button onClick={onAdd}>
              <Plus data-icon="inline-start" />
              Añadir oficina
            </Button>
          )}
        </div>
      </div>
      {offices.length === 0 ? (
        <EmptyState
          variant="plain"
          illustration={<LocalGridIllustration />}
          title={
            archived
              ? "No hay oficinas archivadas"
              : "Todavía no hay oficinas activas"
          }
          description={
            archived
              ? "Aquí podrás consultar las mediciones de las oficinas que archives."
              : canEdit
                ? "Añade una ficha de Google Maps para medir su posición desde distintos puntos de la zona."
                : "Aquí verás las oficinas cuando el equipo configure el seguimiento."
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {offices.slice(start, start + OFFICES_PER_PAGE).map((office) => (
            <OfficeCard key={office.id} projectId={projectId} office={office} />
          ))}
        </div>
      )}
      {totalPages > 1 && (
        <nav
          aria-label="Páginas de oficinas"
          className="flex flex-wrap items-center justify-center gap-3"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={!currentPage}
            onClick={() => setPage(currentPage - 1)}
          >
            Anterior
          </Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {currentPage + 1} de {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage + 1 === totalPages}
            onClick={() => setPage(currentPage + 1)}
          >
            Siguiente
          </Button>
        </nav>
      )}
    </section>
  );
}
