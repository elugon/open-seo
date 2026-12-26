import { followupCostUsd, followupProviderLabel } from "./FollowupCostDetails";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MARKDOWN_COMPONENTS } from "@/client/components/Markdown";
import { SafeExternalLink } from "@/client/components/SafeExternalLink";
import { Badge } from "@/client/components/ui/badge";
import type { AiFollowup, AiWebEvidenceItem } from "@/shared/ai-visibility";

const followupStatus: Record<AiFollowup["status"], string> = {
  pending: "Collecting the follow-up answer.",
  completed: "No substantive follow-up answer was returned.",
  unavailable: "The follow-up was unavailable for this collection.",
  failed: "The follow-up collection failed.",
  reconciliation_required:
    "The provider has not confirmed the follow-up outcome.",
};

export function FollowupEvidence({ followup }: { followup: AiFollowup }) {
  const identity = followup.modelVerification;
  const original = [identity?.originalModel, identity?.originalProvider]
    .filter(Boolean)
    .join(" · ");
  const second = [identity?.followupModel, identity?.followupProvider]
    .filter(Boolean)
    .join(" · ");
  const verified = identity?.status === "verified";
  return (
    <>
      {followup.provider === "openrouter" ? (
        <>
          <p className="text-sm text-muted-foreground">
            This is the model’s later interpretation of its API answer. Identity
            verification cannot confirm why a brand was included or left out.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={verified ? "success" : "secondary"}>
              {verified
                ? "Same model and provider verified"
                : "Model identity unverified"}
            </Badge>
            {verified && original && original === second && (
              <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {original}
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Legacy web follow-up · {followupProviderLabel(followup.provider)}
        </p>
      )}
      <details className="rounded-md border border-border bg-muted/25 px-3 text-sm">
        <summary className="cursor-pointer py-2 font-medium">
          {followup.turns?.length
            ? "Follow-up question and usage"
            : "Follow-up question"}
        </summary>
        <div className="space-y-3 pb-3">
          <blockquote className="whitespace-pre-wrap border-l-2 border-border pl-3 leading-relaxed">
            {followup.prompt}
          </blockquote>
          {identity && (!verified || !original || original !== second) && (
            <dl className="grid gap-1 text-xs text-muted-foreground">
              <div>
                <dt className="inline font-medium">Original model</dt>{" "}
                <dd className="inline">{original || "Unavailable"}</dd>
              </div>
              <div>
                <dt className="inline font-medium">Follow-up model</dt>{" "}
                <dd className="inline">{second || "Unavailable"}</dd>
              </div>
            </dl>
          )}
          {!!followup.turns?.length && (
            <dl className="grid gap-1 text-xs text-muted-foreground">
              {followup.turns.map((turn) => (
                <div key={turn.step}>
                  <dt className="inline font-medium">
                    {turn.step === 1 ? "Initial turn" : "Follow-up turn"}
                  </dt>{" "}
                  <dd className="inline">
                    {turn.chargeUsd == null
                      ? `Charge ${turn.status === "pending" ? "pending" : "unconfirmed"}`
                      : followupCostUsd(turn.chargeUsd)}
                    {turn.nativeSearchUsed === true
                      ? " · Native search used"
                      : turn.nativeSearchUsed === false
                        ? " · Native search not confirmed"
                        : " · Search status unknown"}
                    {turn.observedSearchCountry &&
                      ` · Search location: ${turn.observedSearchCountry}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </details>
      {followup.answerMarkdown ? (
        <AnswerMarkdown>{followup.answerMarkdown}</AnswerMarkdown>
      ) : (
        <p className="text-muted-foreground" role="status">
          {followup.error ?? followupStatus[followup.status]}
        </p>
      )}
      {followup.sources.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold">
            {followup.provider === "openrouter" &&
            followup.consultedSources === undefined
              ? "Follow-up sources · citation status unknown"
              : "Follow-up citations"}
          </h4>
          <ol className="list-decimal space-y-2 pl-5">
            {followup.sources.map((source) => (
              <li key={source.url}>
                <SafeExternalLink
                  url={source.url}
                  label={source.title || source.url}
                  className="inline-flex max-w-full items-start gap-1 break-words hover:text-primary hover:underline"
                />
              </li>
            ))}
          </ol>
        </div>
      )}
      {followup.consultedSources && (
        <ConsultedSources
          sources={followup.consultedSources}
          title="Pages consulted for the follow-up"
        />
      )}
    </>
  );
}

export function ConsultedSources({
  sources,
  title,
}: {
  sources: AiWebEvidenceItem[];
  title: string;
}) {
  if (!sources.length) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        {title} ({sources.length})
      </summary>
      <ol className="list-decimal space-y-2 pl-5">
        {sources.map((source) => (
          <li key={source.position}>
            <SafeExternalLink
              url={source.value}
              label={source.title || source.value}
              className="break-words hover:text-primary hover:underline"
            />
          </li>
        ))}
      </ol>
    </details>
  );
}

export function AnswerMarkdown({ children }: { children: string }) {
  return (
    <div className="min-w-0 [overflow-wrap:anywhere] [&_th]:min-w-28 [&_th]:bg-muted/50 [&_td]:min-w-28">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={ANSWER_COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

const ANSWER_COMPONENTS = {
  ...MARKDOWN_COMPONENTS,
  img: ({ alt }: { alt?: string }) => (
    <span className="text-muted-foreground">{alt?.trim() || "Image"}</span>
  ),
};
