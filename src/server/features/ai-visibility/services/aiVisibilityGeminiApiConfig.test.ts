import { requireOpenRouterAccess } from "@/server/lib/openrouter";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: async () => "password",
  isHostedServerAuthMode: vi.fn(),
}));
vi.mock("@/server/lib/openrouter", () => ({
  requireOpenRouterAccess: vi.fn(),
}));

const spanishMarket = { locationCode: 2724, languageCode: "es" };
const directAccess = { apiKey: "test-key" };
const gatewayFetch = vi.fn<typeof fetch>();
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.mocked(isHostedServerAuthMode).mockResolvedValue(false);
  vi.mocked(requireOpenRouterAccess).mockResolvedValue(directAccess);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getGeminiApiAccess", () => {
  it.each([
    [
      "a custom base URL",
      { ...directAccess, baseURL: "https://proxy.example/api/v1" },
    ],
    ["an OpenRouter gateway", { gatewayFetch }],
  ] as const)(
    "rejects %s without contacting the provider",
    async (_, access) => {
      vi.mocked(requireOpenRouterAccess).mockResolvedValue(access);

      await expect(getGeminiApiAccess(spanishMarket)).resolves.toEqual({
        access: null,
        reason:
          "Gemini API needs the default OpenRouter endpoint to verify the model, provider, and cost.",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(gatewayFetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a hosted installation", spanishMarket, true],
    ["a different country", { ...spanishMarket, locationCode: 2840 }, false],
    ["a different language", { ...spanishMarket, languageCode: "en" }, false],
  ] as const)(
    "rejects %s before looking up credentials",
    async (_, market, hosted) => {
      vi.mocked(isHostedServerAuthMode).mockResolvedValue(hosted);

      await expect(getGeminiApiAccess(market)).resolves.toEqual({
        access: null,
        reason:
          "Gemini API is available only for Spanish tracking in Spain on a self-hosted installation.",
      });
      expect(requireOpenRouterAccess).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("allows direct OpenRouter access for Spanish tracking in Spain", async () => {
    await expect(getGeminiApiAccess(spanishMarket)).resolves.toEqual({
      access: directAccess,
      reason: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
