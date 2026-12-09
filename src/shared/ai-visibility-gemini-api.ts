export interface GeminiApiModelVerification {
  status: "verified" | "missing" | "mismatch";
  originalModel: string | null;
  originalProvider: string | null;
  followupModel: string | null;
  followupProvider: string | null;
}
export interface GeminiApiProgress {
  expected: number;
  completed: number;
  failed: number;
  pending: number;
  verifiedExplanations: number;
}
export interface GeminiApiEstimate {
  ready: boolean;
  reason: string | null;
  approvalRequired?: boolean;
  pairUsd: number | null;
  searchUsd: number | null;
  estimatedUsd: number | null;
  legacyScheduledUsd: number;
  legacyManualUsd: number;
  legacyReady: boolean;
  observations: number;
}
