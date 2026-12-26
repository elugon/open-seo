import { countBy } from "remeda";
import {
  AnswerMarkdown,
  FollowupEvidence,
  ConsultedSources,
} from "./FollowupEvidence";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SafeExternalLink } from "@/client/components/SafeExternalLink";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/client/components/ui/accordion";
import { Badge } from "@/client/components/ui/badge";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { Button } from "@/client/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/client/components/ui/tabs";
import { getAiVisibilityAnswer } from "@/serverFunctions/ai-visibility";
import {
  aiObservationStatusLabel,
  aiEngineIsDiagnosticApi,
  aiBrandLabel,
  type AiAnswer,
} from "@/shared/ai-visibility";
import { WebEvidenceList } from "./WebEvidenceList";
import { DomainFavicon } from "./DomainFavicon";
import {
  AiLoading,
  AiMatchBadge,
  AiQueryError,
  aiVisibilityKey,
} from "./shared";

/** The selected engine's answer lives in the prompt page, beside its sources. */
export function AnswerContent({
  projectId,
  observationId,
  explanation,
}: {
  projectId: string;
  observationId: string;
  explanation: boolean;
}) {
  const query = useQuery({
    queryKey: [...aiVisibilityKey(projectId), "answer", observationId],
    queryFn: () =>
      getAiVisibilityAnswer({ data: { projectId, observationId } }),
    staleTime: 0,
    refetchInterval: (answerQuery) =>
      answerQuery.state.data?.followup?.status === "pending" ? 5_000 : false,
  });
  if (query.isPending) return <AiLoading />;
  if (query.isError)
    return (
      <AiQueryError
        error={query.error}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  return (
    <AnswerEvidence
      explanation={explanation}
      answer={query.data}
      projectId={projectId}
    />
  );
}

const labelKey = (source: AiAnswer["sources"][number]) =>
  JSON.stringify([source.domain, source.title]);

function AnswerEvidence({
  answer,
  explanation,
  projectId,
}: {
  answer: AiAnswer;
  explanation: boolean;
  projectId: string;
}) {
  const [view, setView] = useState("answer");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (explanation) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
  }, [explanation]);
  const mixedSources =
    aiEngineIsDiagnosticApi(answer.observation.engine) &&
    answer.consultedSources === undefined;
  const citations = answer.sources;
  // Providers often use the same link text for different pages on one site.
  const labelCounts = countBy(citations, labelKey);
  const followup =
    answer.followup || explanation ? (
      <section
        className="space-y-3 border-t border-border pt-5"
        aria-label="AI explanation"
      >
        <h3
          ref={heading}
          tabIndex={-1}
          className="scroll-mt-24 text-base font-semibold focus-visible:outline-offset-4"
        >
          AI explanation
        </h3>
        {answer.followup ? (
          <FollowupEvidence followup={answer.followup} />
        ) : (
          <p role="status">
            {answer.followupUnavailableReason ??
              "No explanation was collected for this answer."}
          </p>
        )}
      </section>
    ) : null;
  const answered = answer.observation.answerStatus === "answered";
  return (
    <div>
      {answer.observation.answerStatus === "no_answer" && (
        <p className="border-b px-5 py-3 text-sm text-warning border-border">
          {answer.observation.engine === "google_ai_overview"
            ? "Google showed no AI Overview for this search."
            : "No substantive answer was returned."}{" "}
          This collection is excluded from visibility rates.
        </p>
      )}
      {answer.observation.error && (
        <p
          role="alert"
          className="border-b bg-destructive/5 px-5 py-3 text-sm text-destructive border-border"
        >
          {getStandardErrorMessage(new Error(answer.observation.error))}
        </p>
      )}
      {answer.truncated && (
        <p className="border-b px-5 py-3 text-xs text-warning border-border">
          This response was truncated. The retained evidence may be incomplete.
        </p>
      )}
      <div
        className="flex gap-2 border-b px-5 py-3 lg:hidden border-border"
        role="group"
        aria-label="Answer view"
      >
        <Button
          size="sm"
          variant={view === "answer" ? "secondary" : "outline"}
          aria-pressed={view === "answer"}
          onClick={() => setView("answer")}
        >
          Answer
        </Button>
        <Button
          size="sm"
          variant={view === "citations" ? "secondary" : "outline"}
          aria-pressed={view === "citations"}
          onClick={() => setView("citations")}
        >
          Sources
        </Button>
        <Button
          size="sm"
          variant={view === "brands" ? "secondary" : "outline"}
          aria-pressed={view === "brands"}
          onClick={() => setView("brands")}
        >
          Brands
        </Button>
      </div>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_300px]">
        <article
          className={`min-w-0 space-y-5 p-4 text-sm [overflow-wrap:anywhere] sm:p-6 lg:block ${view !== "answer" ? "hidden" : ""}`}
          aria-label="AI answer"
          data-ph-mask
        >
          {explanation && (
            <h3 className="text-sm font-semibold">Original answer</h3>
          )}
          {answer.answerMarkdown ? (
            <AnswerMarkdown>{answer.answerMarkdown}</AnswerMarkdown>
          ) : answer.answerText ? (
            <div className="whitespace-pre-wrap">{answer.answerText}</div>
          ) : (
            <p className="text-muted-foreground">
              No answer was captured. Status:{" "}
              {aiObservationStatusLabel(answer.observation.status)}. This is not
              a negative brand result.
            </p>
          )}
          {followup}
          {!explanation && answer.followupUnavailableReason && (
            <p className="text-xs text-muted-foreground">
              {answer.followupUnavailableReason}
            </p>
          )}
        </article>
        <aside
          className={`min-w-0 bg-muted/20 p-4 lg:block lg:border-l border-border ${view === "answer" ? "hidden" : ""}`}
          aria-label="Answer evidence"
        >
          <Tabs
            value={view === "brands" ? "brands" : "citations"}
            onValueChange={(value: unknown) => {
              if (value === "brands" || value === "citations") setView(value);
            }}
            className="min-w-0 gap-4"
          >
            <TabsList className="hidden w-full lg:flex">
              <TabsTrigger value="citations">Sources</TabsTrigger>
              <TabsTrigger value="brands">Brands</TabsTrigger>
            </TabsList>
            <TabsContent value="citations" className="space-y-3" data-ph-mask>
              <h3 className="text-xs font-semibold text-muted-foreground">
                {mixedSources
                  ? "Original answer sources"
                  : "Original answer citations"}{" "}
                ({citations.length})
              </h3>
              {mixedSources && (
                <p className="text-sm text-muted-foreground">
                  This historical API capture did not distinguish citations from
                  consulted pages. Citation status is unknown.
                </p>
              )}
              {!mixedSources && !citations.length && (
                <p className="text-sm text-muted-foreground">
                  No citations were recorded for this answer.
                </p>
              )}
              {citations.map((source) => (
                <div
                  key={source.url}
                  className="space-y-1.5 border-b border-border pb-3 last:border-0"
                >
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <DomainFavicon domain={source.domain} />
                    <span className="truncate">{source.domain}</span>
                  </div>
                  <SafeExternalLink
                    url={source.url}
                    label={
                      source.title && labelCounts[labelKey(source)] === 1
                        ? source.title
                        : source.url
                    }
                    className="flex items-start gap-1 text-sm font-medium leading-snug [overflow-wrap:anywhere] hover:text-primary hover:underline"
                  />
                </div>
              ))}
              {answer.consultedSources && (
                <ConsultedSources
                  sources={answer.consultedSources}
                  title="Pages consulted for the original answer"
                />
              )}
              {answer.webEvidence && (
                <section
                  aria-label="ChatGPT web search evidence"
                  className="space-y-3 border-b border-border pb-3 text-sm [overflow-wrap:anywhere]"
                >
                  <WebEvidenceList
                    projectId={projectId}
                    observationId={answer.observation.id}
                    kind="search_results"
                    status={answer.webEvidence.search_results.status}
                  />
                  <WebEvidenceList
                    projectId={projectId}
                    observationId={answer.observation.id}
                    kind="fan_out_queries"
                    status={answer.webEvidence.fan_out_queries.status}
                  />
                </section>
              )}
            </TabsContent>
            <TabsContent value="brands" className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Mentions appear in the answer text.{" "}
                {mixedSources
                  ? "Citation status is unknown for this historical API capture."
                  : "Citations link to the brand’s domain."}
              </p>
              {!answer.observation.brands.length && (
                <p className="text-sm text-muted-foreground">
                  No brand evidence was captured.
                </p>
              )}
              {answer.observation.brands.map((brand) => {
                const spans =
                  answer.mentions.find(
                    (mention) => mention.domain === brand.domain,
                  )?.spans ?? [];
                return (
                  <div
                    key={brand.domain}
                    className="space-y-1.5 border-b border-border pb-3 last:border-0"
                  >
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <DomainFavicon domain={brand.domain} />
                      {aiBrandLabel(brand)}
                      {brand.own && (
                        <Badge variant="secondary" size="sm">
                          You
                        </Badge>
                      )}
                    </div>
                    {answered && (
                      <div className="flex flex-wrap gap-1.5">
                        <AiMatchBadge value={brand.mentioned} />
                        {!mixedSources && (
                          <AiMatchBadge value={brand.cited} positive="Cited" />
                        )}
                      </div>
                    )}
                    {spans.length > 0 && answer.answerText && (
                      <Accordion>
                        <AccordionItem value="mentions">
                          <AccordionTrigger className="py-1 text-xs">
                            Mention excerpts ({spans.length})
                          </AccordionTrigger>
                          <AccordionContent
                            className="space-y-2 pt-2 text-xs text-muted-foreground"
                            data-ph-mask
                          >
                            {spans.map((span, index) => (
                              <p key={`${span.start}-${span.end}-${index}`}>
                                “
                                {answer.answerText!.slice(
                                  Math.max(0, span.start - 70),
                                  span.start,
                                )}
                                <mark className="bg-primary/15 text-foreground">
                                  {answer.answerText!.slice(
                                    span.start,
                                    span.end,
                                  )}
                                </mark>
                                {answer.answerText!.slice(
                                  span.end,
                                  span.end + 70,
                                )}
                                ”
                              </p>
                            ))}
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    )}
                  </div>
                );
              })}
            </TabsContent>
          </Tabs>
        </aside>
      </div>
    </div>
  );
}
