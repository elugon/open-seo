import { useQuery } from "@tanstack/react-query";
import { getLocalScan } from "@/serverFunctions/local-seo";
import { latestKeywordScan } from "@/shared/local-keyword-metrics";
import { isLocalScanActive } from "@/shared/local-seo";
import type { LocalSeoSearch } from "@/types/schemas/local-seo-search";
import type { LocalTrackerData } from "./localDisplay";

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

function visibleKeywords(
  data: LocalTrackerData,
  search: LocalSeoSearch,
  selectedKeywordId: string | undefined,
  includeArchived: boolean,
) {
  const tableOnly = search.view === "keywords";
  const keywordId =
    search.keyword ??
    selectedKeywordId ??
    data.scans.find((scan) => scan.id === search.scan)?.keywordId;
  const linkedArchive = data.archivedKeywords.some((k) => k.id === keywordId);
  const showArchived = includeArchived || linkedArchive;
  const keywords = showArchived
    ? [...data.keywords, ...data.archivedKeywords]
    : data.keywords;
  const keyword = keywordId
    ? keywords.find((k) => k.id === keywordId)
    : tableOnly
      ? undefined
      : keywords[0];
  return { keyword, keywords, linkedArchive, showArchived };
}

export function useKeywordSelection(
  {
    projectId,
    data,
    search,
  }: { projectId: string; data: LocalTrackerData; search: LocalSeoSearch },
  includeArchived: boolean,
) {
  const { tracker, scans, archivedKeywords } = data;
  const tableOnly = search.view === "keywords";

  const history = search.view === "history";
  const rivals = search.view === "competitors";
  const primary =
    data.keywords[0] ?? (includeArchived ? archivedKeywords[0] : undefined);
  const target = search.keyword ?? primary?.id;
  const selectedId = tableOnly
    ? undefined
    : (search.scan ?? (target && latestKeywordScan(scans, target)?.id));
  const current = useLocalScan(projectId, tracker.id, selectedId);
  const selected = current.data;
  const { keyword, keywords, linkedArchive, showArchived } = visibleKeywords(
    data,
    search,
    selected?.scan.keywordId,
    includeArchived,
  );
  const dates = scans.filter((scan) => scan.keywordId === keyword?.id);
  const earlier = dates.filter(
    (scan) =>
      scan.id !== selectedId &&
      selected &&
      scan.createdAt < selected.scan.createdAt &&
      !isLocalScanActive(scan.status),
  );
  const previousId = tableOnly
    ? undefined
    : (search.compare ?? earlier.find((scan) => scan.summary?.completed)?.id);
  const previous = useLocalScan(projectId, tracker.id, previousId);
  const previousData = previous.data;
  const requirePrevious = history || rivals || !!search.compare;
  const failed = (requirePrevious ? [current, previous] : [current]).filter(
    (query) => query.isError,
  );
  const invalid =
    !!(search.keyword && !keyword) ||
    failed.length > 0 ||
    (selected && selected.scan.keywordId !== keyword?.id) ||
    (previousData &&
      (previousData.scan.keywordId !== keyword?.id ||
        (!selected && !current.isPending) ||
        (selected && previousData.scan.createdAt >= selected.scan.createdAt)));

  const loading =
    (selectedId && current.isPending) ||
    (requirePrevious && previousId && previous.isPending);
  return {
    tracker,
    keywords,
    linkedArchive,
    showArchived,
    keyword,
    history,
    rivals,
    dates,
    selectedId,
    selected,
    earlier,
    previousId,
    previousData,
    optionalError: !requirePrevious && previous.isError ? previous : undefined,
    failed,
    canReset: !!(search.keyword || search.scan || search.compare),
    invalid,
    loading,
  };
}
