import { followupCostUsd } from "./FollowupCostDetails";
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
  return (
    <>
      {followup.provider === "openrouter" && (
        <div className="space-y-2 text-sm">
          <Badge
            variant={identity?.status === "verified" ? "success" : "secondary"}
          >
            {identity?.status === "verified"
              ? "Same model and provider verified"
              : "Model identity unverified"}
          </Badge>
          {identity && (
            <dl className="grid gap-1 break-words text-xs text-muted-foreground">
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
        </div>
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
      <blockquote className="whitespace-pre-wrap border-l-2 pl-3 font-medium border-border">
        {followup.prompt}
      </blockquote>
      {followup.answerMarkdown ? (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={ANSWER_COMPONENTS}
        >
          {followup.answerMarkdown}
        </ReactMarkdown>
      ) : (
        <p className="text-muted-foreground" role="status">
          {followup.error ?? followupStatus[followup.status]}
        </p>
      )}
      {followup.sources.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold">Follow-up citations</h4>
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
  return (
    <div className="space-y-2 text-sm">
      <h4 className="text-xs font-semibold">{title}</h4>
      {sources.length ? (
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
      ) : (
        <p className="text-muted-foreground">
          No consulted pages were returned.
        </p>
      )}
    </div>
  );
}

export const ANSWER_COMPONENTS = {
  ...MARKDOWN_COMPONENTS,
  img: ({ alt }: { alt?: string }) => (
    <span className="text-muted-foreground">
      {alt ? `[Image: ${alt}]` : "[Image]"}
    </span>
  ),
};
