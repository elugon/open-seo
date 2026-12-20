import { z } from "zod";
import { aiEngineSchema } from "@/types/schemas/ai-visibility";
import { createFileRoute } from "@tanstack/react-router";
import { PromptHistoryPage } from "@/client/features/ai-visibility/PromptHistoryPage";
import {
  aiPromptHistoryQueryOptions,
  trackingSurfaceSchema,
} from "@/client/features/ai-visibility/shared";
import { queryClient } from "@/client/tanstack-db/queryClient";

export const Route = createFileRoute(
  "/_app/p/$projectId/ai-visibility/prompts/$promptId",
)({
  validateSearch: z.object({
    runId: z.string().uuid().optional(),
    engine: aiEngineSchema.optional(),
    view: z.literal("explanation").optional(),
    origin: z.literal("explanations").optional(),
    surface: trackingSurfaceSchema.optional(),
    originRunId: z.string().uuid().optional(),
  }),
  loader: ({ params }) => {
    void queryClient.prefetchQuery(
      aiPromptHistoryQueryOptions(params.projectId, params.promptId),
    );
  },
  component: AiPromptHistoryRoute,
});

function AiPromptHistoryRoute() {
  const { projectId, promptId } = Route.useParams();
  return (
    <PromptHistoryPage
      key={`${projectId}:${promptId}`}
      projectId={projectId}
      promptId={promptId}
    />
  );
}
