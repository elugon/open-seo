import { useState } from "react";
import { sameLocalArea } from "@/shared/local-comparisons";
import { useKeywordSelection } from "./useKeywordSelection";
import { Button } from "@/client/components/ui/button";
import { EmptyState } from "@/client/components/EmptyState";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import { localAreaLabel, LocalScanStatus } from "@/shared/local-seo";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";
import { RankingMap } from "./LocalRankGrid";
import { LocalEvolution } from "./LocalEvolution";
import { useDistanceUnit } from "./useDistanceUnit";
import { LocalCompetitors } from "./LocalCompetitors";
import { LocalKeywordsTable } from "./LocalKeywordsTable";
import {
  localDate,
  localStatusLabel,
  type LocalTrackerData,
  type LocalScanData,
} from "./localDisplay";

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
function SelectionError({
  failed,
  canReset,
  onReset,
}: {
  failed: ReturnType<typeof useKeywordSelection>["failed"];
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
    data,
    search,
    onManage,
    onSearchChange,
    hasMore,
    loadingMore,
    loadMore,
  } = props;
  const [includeArchived, setIncludeArchived] = useState(false);
  const selection = useKeywordSelection(props, includeArchived);
  const { keywords, linkedArchive, showArchived } = selection;
  const visible = { ...data, keywords };
  const keywordsView = search.view === "keywords";
  const tableOnly =
    keywordsView ||
    (!visible.keywords.length && !search.scan && !search.keyword);
  return (
    <>
      {data.archivedKeywords.length > 0 && (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => {
              setIncludeArchived(event.target.checked);
              if (!event.target.checked && linkedArchive)
                onSearchChange({ view: search.view });
            }}
          />
          Mostrar archivadas ({data.archivedKeywords.length})
        </label>
      )}
      {tableOnly ? (
        <>
          <LocalKeywordsTable
            data={visible}
            history={false}
            selectedKeywordId={selection.keyword?.id}
            onSelect={(keyword) => onSearchChange({ view: "map", keyword })}
            onManage={onManage}
          />
          {hasMore && (
            <Button variant="outline" pending={loadingMore} onClick={loadMore}>
              Cargar fechas anteriores
            </Button>
          )}
        </>
      ) : (
        <KeywordDetail {...props} data={visible} selection={selection} />
      )}
    </>
  );
}

function KeywordDetail(
  props: MapProps & { selection: ReturnType<typeof useKeywordSelection> },
) {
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
    keyword,
    history,
    rivals,
    dates,
    selectedId,
    selected,
    earlier,
    previousId,
    previousData,
    optionalError,
    failed,
    canReset,
    invalid,
    loading,
  } = props.selection;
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
      data={data}
      history={history}
      selectedKeywordId={keyword?.id}
      selectedScanId={selectedId}
      onSelect={(id, scan) =>
        onSearchChange({ view: "map", keyword: id, scan })
      }
      onManage={onManage}
    />
  );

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
              {data.keywords.map((k) => (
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
      {optionalError && !invalid && (
        <p role="status" className="text-sm text-muted-foreground">
          No se pudo cargar la medición anterior para comparar.
          <Button
            variant="link"
            pending={optionalError.isFetching}
            onClick={() => void optionalError.refetch()}
          >
            Reintentar
          </Button>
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
          keyword={keyword?.keyword}
          previous={
            previousData &&
            selected &&
            sameLocalArea(previousData.config, selected.config)
              ? previousData
              : undefined
          }
          current={selected}
          pointId={search.point}
          onPoint={onPoint}
        />
      )}
      {history && (
        <section className="min-w-0 space-y-2">
          <h3 className="font-medium">Historial de posiciones medias</h3>
          {table}
        </section>
      )}
    </>
  );
}
