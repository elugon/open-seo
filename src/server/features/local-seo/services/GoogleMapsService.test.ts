import { expect, it, vi } from "vitest";
import { GoogleMapsService } from "./GoogleMapsService";
vi.mock("@/shared/open-map-origin", () => ({ useGoogleBasemap: false }));

it("does not use a residual Google key when the map provider is OpenFreeMap", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  vi.stubEnv("GOOGLE_MAPS_API_KEY", "unused-test-key");
  try {
    await expect(
      GoogleMapsService.getTile(12, 2070, 1527),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  }
});
