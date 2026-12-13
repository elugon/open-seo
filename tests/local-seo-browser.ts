import { importPKCS8, SignJWT } from "jose";
import type { Page } from "@playwright/test";
import { projectId } from "./local-seo-fixture";
export const offices = `/p/${projectId}/local-seo`;
export const openMap = "https://tiles.openfreemap.org";

// Never attach the test Access token to requests for third-party cartography.
export async function signIn(
  page: Page,
  role: "owner" | "collaborator" | "viewer" | "unassigned",
) {
  const secret = process.env.LOCAL_SEO_TEST_KEY;
  if (!secret) throw new Error("Missing ephemeral local SEO test key");
  const token = await new SignJWT({ email: role + "@example.com" })
    .setProtectedHeader({ alg: "RS256" })
    .setSubject(role)
    .setIssuer("https://local-seo.example.com")
    .setAudience("local-seo")
    .setExpirationTime("10m")
    .sign(await importPKCS8(secret, "RS256"));
  await page.route("http://localhost:3116/**", (route) =>
    route.continue({
      headers: {
        ...route.request().headers(),
        "cf-access-jwt-assertion": token,
      },
    }),
  );
}
