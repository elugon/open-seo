import { expect, it, vi } from "vitest";
import { createDataforseoClient } from "./client";

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));
vi.mock("@/server/billing/subscription", () => ({}));
vi.mock("@/server/lib/runtime-env", () => ({
  isHostedServerAuthMode: async () => false,
}));
const request = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("@/server/lib/provider-access", () => ({
  getDataforseoFetch: async () => request,
}));

it("does not replay a potentially billed Maps grid point on HTTP 503", async () => {
  request.mockImplementation(async () => new Response(null, { status: 503 }));
  const client = createDataforseoClient({
    organizationId: "org",
    userId: "user",
    userEmail: "user@example.com",
  });
  const results = await client.serp.localBatch([
    {
      keyword: "gestoría",
      locationCoordinate: "41.55,2.01,13z",
      languageCode: "es",
      searchType: "maps",
      device: "mobile",
      depth: 20,
    },
  ]);
  expect(results).toMatchObject([
    { status: "rejected", reason: { code: "UPSTREAM_UNAVAILABLE" } },
  ]);
  expect(request).toHaveBeenCalledOnce();
});
