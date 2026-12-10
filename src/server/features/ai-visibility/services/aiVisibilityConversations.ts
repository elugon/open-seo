import { aiEngineIsDiagnosticApi, type AiBrand } from "@/shared/ai-visibility";
import { chunk } from "remeda";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { aiBrands } from "./aiVisibilityConfiguration";
import { collectGeminiApiPair } from "./aiVisibilityGeminiCollection";

async function collectOne(
  runId: string,
  id: string,
  brands: AiBrand[],
): Promise<boolean> {
  const observation = await repo.getObservation(id);
  if (!observation || observation.runId !== runId) return false;
  const { engine } = observation;
  // Older workflow steps can still contain legacy observation IDs. The expiry
  // step closes those follow-ups without discarding evidence or recorded usage.
  if (!aiEngineIsDiagnosticApi(engine)) return false;

  const [run, followup, first] = await Promise.all([
    repo.getRunInternal(runId),
    conversations.getFollowup(id),
    conversations.getOperation(id, 1),
  ]);
  if (run?.status !== "running" || followup?.status !== "pending") return false;
  return collectGeminiApiPair({
    run,
    followup,
    prompt: observation.prompt,
    competitors: brands,
    first,
    engine,
  });
}

export async function collectAiConversationBatch(runId: string, ids: string[]) {
  const run = await repo.getRunInternal(runId);
  const project = run ? await repo.getProject(run.projectId) : null;
  if (!project || project.archivedAt) return [];
  const brands = aiBrands(project, await repo.listCompetitors(project.id));
  const remaining: string[] = [];
  for (const batch of chunk(ids, 6)) {
    const outcomes = await Promise.allSettled(
      batch.map((id) => collectOne(runId, id, brands)),
    );
    remaining.push(
      ...batch.filter((_, index) => {
        const outcome = outcomes[index];
        return outcome.status === "rejected" || outcome.value;
      }),
    );
  }
  return remaining;
}

export const expireAiConversations = conversations.expireRun;
