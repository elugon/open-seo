import { queryOptions } from "@tanstack/react-query";
import { listLocalTrackers } from "@/serverFunctions/local-seo";
import { isLocalScanActive } from "@/shared/local-seo";

export type LocalOffice = Awaited<ReturnType<typeof listLocalTrackers>>[number];

export function localOfficeOptions(projectId: string) {
  return queryOptions({
    queryKey: ["localSeo", projectId, "trackers"],
    queryFn: () => listLocalTrackers({ data: { projectId } }),
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) =>
      state.data?.some(
        ({ status }) => status !== null && isLocalScanActive(status),
      )
        ? 4000
        : false,
  });
}
