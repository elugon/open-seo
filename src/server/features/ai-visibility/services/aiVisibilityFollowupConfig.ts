import {
  getOptionalEnvValue,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import { isEveryAppAuthMode } from "@/lib/auth-mode";

export async function followupsSupportedInstallation() {
  return (
    !(await isHostedServerAuthMode()) &&
    !isEveryAppAuthMode(await getOptionalEnvValue("AUTH_MODE"))
  );
}

export {
  followupQuestion,
  followupVersion,
} from "./aiVisibilityFollowupQuestion";
