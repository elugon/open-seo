import { useQuery } from "@tanstack/react-query";
import { getLocalScan } from "@/serverFunctions/local-seo";
import { Button } from "@/client/components/ui/button";
import { EmptyState } from "@/client/components/EmptyState";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import {
  isLocalScanActive,
  localAreaLabel,
  LocalScanStatus,
} from "@/shared/local-seo";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";
import { RankingMap } from "./LocalRankGrid";
import { LocalEvolution } from "./LocalEvolution";
import { useDistanceUnit } from "./useDistanceUnit";
import { LocalCompetitors } from "./LocalCompetitors";
import { LocalKeywordsTable, latestKeywordScan } from "./LocalKeywordsTable";
import {
  localDate,
  localStatusLabel,
  type LocalTrackerData,
  type LocalScanData,
} from "./localDisplay";

function useLocalScan(
  projectId: string,
  trackerId: string,
  scanId: string | undefined,
) {
  return useQuery({
    queryKey: ["localSeo", projectId, "scan", trackerId, scanId],
    queryFn: () =>
      getLocalScan({ data: { projectId, trackerId, scanId: scanId! } }),
    enabled: !!scanId,
    retry: false,
    refetchInterval: (state) =>
      state.state.data && isLocalScanActive(state.state.data.scan.status)
        ? 4000
        : false,
  });
}

function DatePicker({
  label,
  scans,
  value,
  external,
  onChange,
}: {
  label: string;
  scans: LocalTrackerData["scans"];
  value: string | undefined;
  external?: LocalScanData;
  onChange: (id: string) => void;
}) {
  return (
    <label className="min-w-0 space-y-1 text-xs text-muted-foreground">
      {label}
      <select
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value)}
        className="block h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
      >
        {!value && <option value="">Sin medición</option>}
        {value && !scans.some((scan) => scan.id === value) && (
          <option value={value}>
            {external ? localDate(external.scan.createdAt) : "Fecha solicitada"}
          </option>
        )}
        {scans.map((scan) => (
          <option key={scan.id} value={scan.id}>
            {localDate(scan.createdAt)}
            {scan.status === LocalScanStatus.Completed
              ? ""
              : " · " + localStatusLabel[scan.status]}
          </option>
        ))}
      </select>
    </label>
  );
}

type MapProps = {
  projectId: string;
  data: LocalTrackerData;
  search: LocalSeoSearch;
  onSearchChange: (search: LocalSeoSearch) => void;
  onManage?: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
};
function useSelection({ projectId, data, search }: MapProps) {
  const { tracker, keywords, archivedKeywords, scans } = data;

  const choices = [...keywords, ...archivedKeywords];
  const keyword = search.keyword
    ? choices.find((k) => k.id === search.keyword)
    : choices[0];
  const history = search.view === "history";
  const rivals = search.view === "competitors";
  const dates = scans.filter((scan) => scan.keywordId === keyword?.id);
  const selectedId =
    search.scan ?? (keyword && latestKeywordScan(dates, keyword.id)?.id);
  const current = useLocalScan(projectId, tracker.id, selectedId);
  const selected = current.data;
  const earlier = dates.filter(
    (scan) =>
      scan.id !== selectedId &&
      selected &&
      scan.createdAt < selected.scan.createdAt &&
      !isLocalScanActive(scan.status),
  );
  const previousId =
    search.compare ?? earlier.find((scan) => scan.summary?.completed)?.id;
  const previous = useLocalScan(
    projectId,
    tracker.id,
    history || rivals ? previousId : undefined,
  );
  const previousData = previous.data;
  const failed = [current, previous].filter((query) => query.isError);
  const invalid =
    !!(search.keyword && !keyword) ||
    failed.length > 0 ||
    (selected && selected.scan.keywordId !== keyword?.id) ||
    ((history || rivals) &&
      previousData &&
      (previousData.scan.keywordId !== keyword?.id ||
        (!selected && !current.isPending) ||
        (selected && previousData.scan.createdAt >= selected.scan.createdAt)));

  const loading =
    (selectedId && current.isPending) ||
    ((history || rivals) && previousId && previous.isPending);
  return {
    tracker,
    choices,
    keyword,
    history,
    rivals,
    dates,
    selectedId,
    selected,
    earlier,
    previousId,
    previousData,
    failed,
    canReset: !!(search.keyword || search.scan || search.compare),
    invalid,
    loading,
  };
}

function SelectionError({
  failed,
  canReset,
  onReset,
}: {
  failed: ReturnType<typeof useLocalScan>[];
  canReset: boolean;
  onReset: () => void;
}) {
  return (
    <EmptyState
      kind="error"
      title="Medición no disponible"
      description={
        failed.length
          ? "No se pudo cargar la medición seleccionada."
          : "Revisa la oficina, la palabra clave y las fechas seleccionadas."
      }
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {failed.length > 0 && (
            <Button
              pending={failed.some((query) => query.isFetching)}
              onClick={() => {
                for (const query of failed) void query.refetch();
              }}
            >
              Reintentar
            </Button>
          )}
          {canReset && (
            <Button variant="outline" onClick={onReset}>
              Volver a la última
            </Button>
          )}
        </div>
      }
    />
  );
}

export function LocalKeywordMap(props: MapProps) {
  const {
    projectId,
    data,
    search,
    onSearchChange,
    onManage,
    hasMore,
    loadingMore,
    loadMore,
  } = props;
  const {
    tracker,
    choices,
    keyword,
    history,
    rivals,
    dates,
    selectedId,
    selected,
    earlier,
    previousId,
    previousData,
    failed,
    canReset,
    invalid,
    loading,
  } = useSelection(props);
  const unit = useDistanceUnit();
  const onKeyword = (keywordId: string, scan?: string) =>
    onSearchChange({ view: search.view, keyword: keywordId, scan });
  const onPoint = (point: string) =>
    onSearchChange({
      ...search,
      keyword: keyword?.id,
      scan: selectedId,
      point,
    });
  const onCompare = (compare: string) =>
    onSearchChange({
      ...search,
      keyword: keyword?.id,
      scan: selectedId,
      compare,
    });
  const table = (
    <LocalKeywordsTable
      data={history ? { ...data, keywords: choices } : data}
      history={history}
      selectedKeywordId={keyword?.id}
      selectedScanId={selectedId}
      onSelect={(id, scan) => onSearchChange({ keyword: id, scan })}
      onManage={onManage}
    />
  );
  if (!choices.length && !search.scan && !search.keyword) return table;

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-0 grow gap-3 sm:grid-cols-[minmax(12rem,1fr)_minmax(13rem,auto)] xl:flex xl:flex-wrap">
          <label className="min-w-0 space-y-1 text-xs text-muted-foreground xl:w-72">
            Palabra clave
            <select
              value={keyword?.id ?? ""}
              onChange={(event) => onKeyword(event.target.value)}
              className="block h-10 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
            >
              {!keyword && <option value="">No disponible</option>}
              {choices.map((k) => (
                <option value={k.id} key={k.id}>
                  {k.keyword}
                  {k.archivedAt ? " · Archivada" : ""}
                </option>
              ))}
            </select>
          </label>
          {(dates.length > 0 || selectedId) && (
            <DatePicker
              label={history || rivals ? "Hasta" : "Fecha de medición"}
              scans={dates}
              value={selectedId}
              external={selected}
              onChange={(id) => keyword && onKeyword(keyword.id, id)}
            />
          )}
          {(history || rivals) && selected && (
            <DatePicker
              label="Comparar con"
              scans={earlier}
              value={previousId}
              external={previousData}
              onChange={onCompare}
            />
          )}
        </div>
        {hasMore && (
          <Button variant="outline" pending={loadingMore} onClick={loadMore}>
            Cargar fechas anteriores
          </Button>
        )}
        {(history || rivals) && earlier.length > 1 && !hasMore && (
          <Button
            variant="outline"
            onClick={() => onCompare(earlier[earlier.length - 1].id)}
          >
            Desde la primera
          </Button>
        )}
      </div>
      {selected && !invalid && (
        <p className="text-xs text-muted-foreground">
          Área medida ·{" "}
          {selected.config
            ? localAreaLabel(selected.config, unit)
            : `${selected.points.length} puntos · Configuración histórica no disponible`}
        </p>
      )}
      {invalid ? (
        <SelectionError
          failed={failed}
          canReset={canReset}
          onReset={() => onSearchChange({ view: search.view })}
        />
      ) : loading ? (
        <SkeletonCard />
      ) : (history || rivals) && !selected ? (
        <EmptyState
          title="Aún no hay mediciones"
          description={
            hasMore
              ? "Busca esta palabra en las fechas anteriores."
              : "La primera medición permitirá consultar los resultados."
          }
        />
      ) : history && selected ? (
        <LocalEvolution
          projectId={projectId}
          current={selected}
          previous={previousData}
          scans={dates}
          pointId={search.point}
          onPoint={onPoint}
        />
      ) : rivals && selected ? (
        <LocalCompetitors
          projectId={projectId}
          data={data}
          current={selected}
          previous={previousData}
          pointId={search.point}
          onPoint={onPoint}
        />
      ) : (
        <RankingMap
          key={selectedId ?? keyword?.id}
          projectId={projectId}
          tracker={tracker}
          current={selected}
          pointId={search.point}
          onPoint={onPoint}
        />
      )}
      {!rivals && (
        <section className="min-w-0 space-y-2">
          <h3 className="font-medium">
            {history
              ? "Historial de posiciones medias"
              : "Últimas posiciones por palabra clave"}
          </h3>
          {table}
        </section>
      )}
    </>
  );
}
