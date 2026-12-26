import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { SafeExternalLink } from "@/client/components/SafeExternalLink";
import { Button } from "@/client/components/ui/button";
import { getAiVisibilityAnswer } from "@/serverFunctions/ai-visibility";
import type {
  AiWebEvidenceKind,
  AiWebEvidenceStatus,
} from "@/shared/ai-visibility";
import { AiLoading, AiQueryError, aiVisibilityKey } from "./shared";

export function WebEvidenceList({
  projectId,
  observationId,
  kind,
  status,
}: {
  projectId: string;
  observationId: string;
  kind: AiWebEvidenceKind;
  status: AiWebEvidenceStatus;
}) {
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: [...aiVisibilityKey(projectId), "answer", observationId, kind],
    queryFn: ({ pageParam }) =>
      getAiVisibilityAnswer({
        data: {
          projectId,
          observationId,
          evidence: kind,
          cursor: pageParam || undefined,
        },
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: open && status === "provided",
  });
  const items =
    query.data?.pages.flatMap((page) => page.webEvidence?.[kind].items ?? []) ??
    [];
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        {kind === "search_results" ? "Retrieved pages" : "Search queries"}
      </summary>
      <div className="space-y-2 py-2 text-muted-foreground">
        {status === "provided" && (
          <p className="text-xs">
            {kind === "search_results"
              ? "A retrieved page may never have been read or cited."
              : "These derived queries may only cover part of the search."}
          </p>
        )}
        {status === "not_collected" && (
          <p>No search evidence was collected for this observation.</p>
        )}
        {status === "absent" && <p>DataForSEO did not return this evidence.</p>}
        {status === "provided" && (
          <>
            {query.isPending && open && <AiLoading />}
            {query.isError && (
              <AiQueryError
                error={query.error}
                retry={() => {
                  if (query.isFetchNextPageError) void query.fetchNextPage();
                  else void query.refetch();
                }}
              />
            )}
            {query.isSuccess && !items.length && (
              <p>No entries were recorded.</p>
            )}
            <ol className="list-decimal space-y-2 pl-5 text-xs leading-relaxed [overflow-wrap:anywhere]">
              {items.map(({ position, value, title }) => (
                <li key={position} value={position}>
                  {kind === "search_results" ? (
                    <SafeExternalLink
                      url={value}
                      label={title || value}
                      className="inline-flex max-w-full items-start gap-1 [overflow-wrap:anywhere] hover:text-primary hover:underline"
                    />
                  ) : (
                    value
                  )}
                </li>
              ))}
            </ol>
            {query.hasNextPage && (
              <Button
                variant="outline"
                size="sm"
                disabled={query.isFetchingNextPage}
                onClick={() => {
                  void query.fetchNextPage();
                }}
              >
                Load more
              </Button>
            )}
          </>
        )}
      </div>
    </details>
  );
}
