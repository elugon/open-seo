import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FilePlus2, LockKeyhole, Printer } from "lucide-react";
import { Button, buttonVariants } from "@/client/components/ui/button";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import { reportsQueryKey } from "@/client/features/reports/shared";
import {
  createLocalSeoReport,
  previewLocalSeoReport,
} from "@/serverFunctions/local-reports";
import { LocalScanStatus } from "@/shared/local-seo";
import { sameLocalArea } from "@/shared/local-comparisons";
import { localDate, type LocalTrackerData } from "./localDisplay";

type Props = {
  projectId: string;
  data: LocalTrackerData;
  checkId?: string;
  onSelect: (id: string) => void;
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
};

export function LocalReports(props: Props) {
  return (
    <ReportSelection
      key={props.data.tracker.id + ":" + (props.checkId ?? "")}
      {...props}
    />
  );
}

function ReportSelection({
  projectId,
  data,
  checkId,
  onSelect,
  hasMore,
  loadMore,
  loadingMore,
}: Props) {
  const { tracker, checks, scans } = data;
  const completed = checks.filter(
    (check) => check.status === LocalScanStatus.Completed,
  );

  const [compare, setCompare] = useState("");
  const current = checkId ?? completed[0]?.id;
  const check = completed.find((c) => c.id === current);
  const config = scans.find((scan) => scan.checkId === current)?.config ?? null;
  const previous = completed.filter(
    (c) =>
      check &&
      c.createdAt < check.createdAt &&
      sameLocalArea(
        config,
        scans.find((s) => s.checkId === c.id)?.config ?? null,
      ),
  );
  const selectClass =
    "mt-1 block h-10 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground";
  return (
    <section className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4">
      <header>
        <h3 className="font-semibold">Informe de SEO local</h3>
        <p className="text-sm text-muted-foreground">
          Revisa la medición de {tracker.alias || tracker.title}. El informe
          incluye las últimas diez actuaciones compartidas hasta esa fecha.
        </p>
      </header>
      {current ? (
        <div className="grid gap-3 md:grid-cols-2">
          <label className="min-w-0 text-sm">
            Medición del informe
            <select
              value={current}
              onChange={(event) => {
                onSelect(event.target.value);
                setCompare("");
              }}
              className={selectClass}
            >
              {!check && <option value={current}>Medición seleccionada</option>}
              {completed.map((c) => (
                <option key={c.id} value={c.id}>
                  {localDate(c.createdAt)}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0 text-sm">
            Comparar con
            <select
              value={compare}
              disabled={!previous.length}
              onChange={(event) => setCompare(event.target.value)}
              className={selectClass}
            >
              <option value="">
                {previous.length
                  ? "Sin comparación"
                  : "Sin mediciones anteriores compatibles"}
              </option>
              {previous.map((c) => (
                <option key={c.id} value={c.id}>
                  {localDate(c.createdAt)}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <p role="status">
          Necesitas una medición completada para preparar el informe.
        </p>
      )}
      {hasMore && (
        <Button variant="outline" pending={loadingMore} onClick={loadMore}>
          Cargar mediciones anteriores
        </Button>
      )}
      {current && (
        <ReportPreview
          key={current + ":" + compare}
          canEdit={data.canEdit}
          selection={{
            projectId,
            trackerId: tracker.id,
            checkId: current,
            compareCheckId: compare || null,
          }}
        />
      )}
    </section>
  );
}

function ReportPreview({
  selection,
  canEdit,
}: {
  selection: {
    projectId: string;
    trackerId: string;
    checkId: string;
    compareCheckId: string | null;
  };
  canEdit: boolean;
}) {
  const { projectId, trackerId, checkId, compareCheckId } = selection;
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: [
      "localSeo",
      projectId,
      "reportPreview",
      trackerId,
      checkId,
      compareCheckId,
    ],
    queryFn: () => previewLocalSeoReport({ data: selection }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const create = useMutation({
    mutationFn: () => createLocalSeoReport({ data: selection }),
    meta: { errorToast: false },
    onSuccess: () =>
      void client.invalidateQueries({ queryKey: reportsQueryKey(projectId) }),
  });
  if (preview.isPending) return <SkeletonCard />;
  if (preview.isError)
    return (
      <div role="alert">
        No se pudo preparar el informe. Elige una medición completada y
        comprueba que las fechas tengan palabras clave y puntos en común.{" "}
        <Button variant="outline" onClick={() => void preview.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-medium">Vista previa del informe</h4>
          <p className="text-sm text-muted-foreground">
            El PDF conserva las cuadrículas. El mapa interactivo estará
            disponible al guardar el informe.
          </p>
        </div>
        {canEdit && !create.isSuccess && (
          <Button pending={create.isPending} onClick={() => create.mutate()}>
            <FilePlus2 />
            Crear informe privado
          </Button>
        )}
      </div>
      {create.isError && (
        <p role="alert" className="text-sm text-destructive">
          No se pudo guardar el informe. Comprueba el espacio disponible en
          Informes y vuelve a intentarlo.
        </p>
      )}
      {create.isSuccess && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <span role="status" className="flex items-center gap-2 text-sm">
            <LockKeyhole size={16} />
            Informe privado guardado
          </span>
          <Link
            to="/p/$projectId/reports/$reportId"
            params={{ projectId, reportId: create.data.reportId }}
            className={buttonVariants()}
          >
            Abrir informe interactivo
          </Link>
          <a
            href={`/r/${create.data.reportId}?print=1`}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "outline" })}
          >
            <Printer />
            Imprimir o guardar como PDF
          </a>
        </div>
      )}
      <iframe
        title="Vista previa del informe"
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={preview.data.html}
        className="h-[70vh] min-h-96 w-full rounded-xl border border-border bg-white"
      />
    </>
  );
}
