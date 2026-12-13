import { verifyMapAlignment } from "./local-seo-alignment";
import { importPKCS8, SignJWT } from "jose";
import { expect, test, type Page } from "@playwright/test";
import {
  projectId,
  reportId,
  shareToken,
  terrassa,
  valencia,
} from "./local-seo-fixture";

const offices = `/p/${projectId}/local-seo`;
const openMap = "https://tiles.openfreemap.org";

// Never attach the test Access token to requests for third-party cartography.
async function signIn(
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

test("the implicit latest scan can be retried without changing the selected office or date", async ({
  page,
}) => {
  await signIn(page, "viewer");
  let interrupted = false;
  await page.route("**/_serverFn/**", async (route) => {
    if (!interrupted && route.request().postData()?.includes('"scanId"')) {
      interrupted = true;
      return route.abort("failed");
    }
    return route.fallback();
  });
  const url = `${offices}/${terrassa}`;
  await page.goto(url);
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(page.locator(".local-rank-marker")).toHaveCount(25);
  await expect(page).toHaveURL(url);
});

test("an owner can inspect both grids without leaking point or keyword selections", async ({
  page,
}) => {
  await signIn(page, "owner");
  await page.goto(offices);
  await page.getByRole("link", { name: "Ver oficina Terrassa" }).click();
  const markers = page.locator(".local-rank-marker");
  await expect(markers).toHaveCount(25);
  await markers.first().click();
  await expect(page).toHaveURL(/point=/);
  await expect(markers.first()).toHaveClass(/selected/);
  await markers.nth(1).press("Enter");
  await expect(markers.nth(1)).toHaveClass(/selected/);
  await markers.nth(2).press("Space");
  await expect(markers.nth(2)).toHaveClass(/selected/);
  await page
    .getByRole("button", { name: "Pantalla completa", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Pantalla completa", exact: true }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Oficina", exact: true }).click();
  await page.getByRole("option", { name: /Valencia/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${valencia}$`));
  await expect(markers).toHaveCount(9);
  await expect(
    page.getByText("asesor fiscal terrassa", { exact: true }),
  ).toHaveCount(0);
});

for (const role of ["collaborator", "viewer"] as const) {
  test(`${role} only sees authorized actions and activity`, async ({
    page,
  }) => {
    await signIn(page, role);
    await page.goto(`${offices}/${terrassa}`);
    await page.getByRole("tab", { name: "Actividad" }).click();
    await expect(
      page.getByText("Revisión de servicios de Terrassa"),
    ).toBeVisible();
    const editor = role === "collaborator" ? 1 : 0;
    await expect(page.getByText("Nota interna de Terrassa")).toHaveCount(
      editor,
    );
    await expect(
      page.getByRole("button", { name: "Medir posiciones" }),
    ).toHaveCount(editor);
    await expect(
      page.getByRole("button", { name: "Gestionar oficina" }),
    ).toHaveCount(editor);
  });
}

test("failed cartography preserves rankings without permitting blind relocation", async ({
  page,
}) => {
  await signIn(page, "owner");
  await page.route(openMap + "/**", (route) => route.abort());
  await page.goto(`${offices}/${terrassa}`);
  await expect(page.locator(".local-rank-map.local-map-failed")).toBeVisible();
  await expect(page.locator(".local-rank-marker")).toHaveCount(25);
  await page.getByRole("button", { name: "Área", exact: true }).click();
  await expect(
    page.getByRole("dialog").locator(".local-map-failed"),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog").locator(".leaflet-marker-draggable"),
  ).toHaveCount(0);
});

test("report access, no anonymous sharing on Access, print uses SVG", async ({
  page,
}) => {
  await signIn(page, "unassigned");
  expect((await page.goto(`/r/${reportId}`))?.status()).toBe(404);
  expect((await page.goto(`/s/${shareToken}/raw`))?.status()).toBe(404);
  await signIn(page, "viewer");
  await page.goto(`/r/${reportId}?print=1`);
  await expect(page.locator("figure > svg")).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("public sharing checks the token and untrusted report scripts stay blocked", async ({
  page,
  request,
}) => {
  const publicURL = `http://localhost:3117/s/${shareToken}`;
  expect(
    (
      await request.get(publicURL.replace(shareToken, "0".repeat(32)) + "/raw")
    ).status(),
  ).toBe(404);
  await page.goto(publicURL);
  const frame = page.frameLocator("iframe");
  await expect(
    frame.getByRole("heading", { name: "TaxFactory · Terrassa" }),
  ).toBeVisible();
  await expect(frame.locator(".osw-map")).toBeVisible();
  // The center is (1,1) and (2,2) respectively. Only the same geographic
  // point should contribute to the mean of the two measurements.
  const pins = frame.locator(".osw-pin");
  const center = frame.locator(".osw-pin.home");
  await expect(pins).toHaveCount(25);
  await expect(center).toHaveText("6");
  const keyword = frame.getByRole("combobox", { name: "Palabras clave" });
  await keyword.selectOption("asesor fiscal terrassa");
  await expect(pins).toHaveCount(9);
  await expect(center).toHaveText("5");
  await keyword.selectOption("gestoría terrassa");
  await expect(pins).toHaveCount(25);
  await expect(center).toHaveText("7");
  await expect(page.locator("iframe")).not.toHaveAttribute(
    "sandbox",
    /allow-same-origin/,
  );
});

test("live OpenFreeMap loads in the application and both report sandboxes", async ({
  page,
}) => {
  test.skip(
    process.env.LOCAL_SEO_LIVE_MAPS !== "1",
    "Requires network and WebGL",
  );
  await signIn(page, "owner");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().startsWith(openMap))
      expect(request.headers()["cf-access-jwt-assertion"]).toBeUndefined();
    expect(request.url()).not.toContain("tile.googleapis.com");
  });
  for (const id of [terrassa, valencia]) {
    await page.goto(`${offices}/${id}`);
    await expect(
      page.locator(".local-rank-map.local-map-ready canvas"),
    ).toBeVisible();
  }
  await page.goto(`/r/${reportId}`);
  await expect(page.locator(".osw-map.local-map-ready canvas")).toBeVisible();
  await page.goto(`http://localhost:3117/s/${shareToken}`);
  await expect(
    page.frameLocator("iframe").locator(".osw-map.local-map-ready canvas"),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("activity remains on the chart when the final scan was taken before noon", async ({
  page,
}) => {
  await signIn(page, "viewer");
  await page.goto(`${offices}/${terrassa}?view=history`);
  const end = page.getByRole("combobox", { name: "Hasta", exact: true });
  await end.selectOption({ index: 4 });
  await expect(end.locator("option:checked")).toHaveText(/11 dic 2026/);
  await expect(
    page.getByText(/Revisión de servicios de Terrassa/),
  ).toBeVisible();
  await expect(page.locator("line.recharts-reference-line-line")).toHaveCount(
    1,
  );
});

test("history pagination preserves the initial measurement and linked points", async ({
  page,
}) => {
  await signIn(page, "owner");
  await page.goto(`${offices}/${terrassa}?view=history`);
  await page.getByRole("button", { name: "Cargar fechas anteriores" }).click();
  await page.getByRole("button", { name: "Desde la primera" }).click();
  const dates = page.getByLabel("Comparar con");
  await expect(dates.locator("option")).toHaveCount(25);
  await expect(dates.locator("option:checked")).toHaveText(/20 feb 2026/);
  const maps = page.locator(".local-rank-map");
  await expect(maps).toHaveCount(2);
  await maps.first().locator(".local-rank-marker").nth(7).click();
  for (const map of await maps.all()) {
    await expect(map.locator(".local-rank-marker").nth(7)).toHaveClass(
      /selected/,
    );
  }
});

test("an owner can enable, pause and resume a future schedule", async ({
  page,
}) => {
  await signIn(page, "owner");
  await page.goto(`${offices}/${terrassa}`);
  const open = page.getByRole("button", { name: "Programación", exact: true });
  const dialog = page.getByRole("dialog");
  for (const action of ["Activar", "Pausar", "Activar", "Pausar"]) {
    await open.click();
    await dialog.getByRole("button", { name: action, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

// Opt in locally when reviewing cartography, contrast and marker spacing.
// Resize a single view instead of re-requesting tiles on every device.
if (process.env.LOCAL_SEO_VISUAL_DIR) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`visual review of local SEO in ${colorScheme} mode`, async ({
      page,
    }) => {
      test.setTimeout(300_000);
      const capture = async (label: string) => {
        for (const [width, height] of [
          [1280, 659],
          [1280, 715],
          [1440, 900],
          [1920, 1080],
          [1366, 768],
          [768, 1024],
          [390, 844],
          [375, 812],
        ]) {
          await page.setViewportSize({ width, height });
          await page.evaluate(async () => {
            await document.fonts.ready;
            document.querySelector("main .overflow-auto")?.scrollTo(0, 0);
            window.scrollTo(0, 0);
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
          });
          await page.screenshot({
            animations: "disabled",
            path: `${process.env.LOCAL_SEO_VISUAL_DIR}/${colorScheme}-${label}-${width}x${height}.png`,
          });
          if (["terrassa", "valencia", "evolucion"].includes(label)) {
            const map = page.locator(".local-rank-map").first();
            await map.evaluate((element) =>
              element.scrollIntoView({ block: "center" }),
            );
            await page.screenshot({
              animations: "disabled",
              path: `${process.env.LOCAL_SEO_VISUAL_DIR}/${colorScheme}-mapa-${label}-${width}x${height}.png`,
            });
            expect
              .soft(
                await map.locator(".local-rank-marker").evaluateAll((markers) =>
                  markers
                    .filter((marker) => {
                      const box = marker.getBoundingClientRect();
                      return !marker.contains(
                        document.elementFromPoint(
                          box.x + box.width / 2,
                          box.y + box.height / 2,
                        ),
                      );
                    })
                    .map((marker) => marker.getAttribute("title")),
                ),
                `${label} ${width}px`,
              )
              .toEqual([]);
          }
          expect
            .soft(
              await page.evaluate(() => {
                const panel = document.querySelector("main .overflow-auto");
                return Math.max(
                  document.documentElement.scrollWidth,
                  innerWidth +
                    (panel ? panel.scrollWidth - panel.clientWidth : 0),
                );
              }),
              label,
            )
            .toBeLessThanOrEqual(width);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
      };
      await page.emulateMedia({ colorScheme });
      await signIn(page, "owner");
      await page.goto(offices);
      await expect(
        page.getByRole("link", { name: "Ver oficina Terrassa" }),
      ).toBeVisible();
      await expect(page.locator(".local-map-ready")).toHaveCount(2);
      await capture("oficinas");
      await page.getByRole("link", { name: "Ver oficina Terrassa" }).click();
      await expect(
        page.locator(".local-rank-map.local-map-ready"),
      ).toBeVisible();
      await capture("terrassa");
      await page
        .getByRole("button", { name: "Programación", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Activar", exact: true }),
      ).toBeVisible();
      await capture("programacion");
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: "Evolución" }).click();
      await expect(page.locator(".local-rank-map.local-map-ready")).toHaveCount(
        2,
      );
      await capture("evolucion");
      await page.getByRole("tab", { name: "Competidores" }).click();
      await expect(page.getByText("Cobertura de otras fichas")).toBeVisible();
      await capture("competidores");
      await page.getByRole("tab", { name: "Ficha", exact: true }).click();
      await expect(page.getByText("Datos de la ficha")).toBeVisible();
      await capture("ficha");
      await page.getByRole("tab", { name: "Actividad" }).click();
      await expect(
        page.getByText("Revisión de servicios de Terrassa"),
      ).toBeVisible();
      await capture("actividad");
      await page.goto(`${offices}/${valencia}`);
      await expect(
        page.locator(".local-rank-map.local-map-ready"),
      ).toBeVisible();
      await capture("valencia");
      await page.goto(`http://localhost:3117/s/${shareToken}`);
      await expect(
        page.frameLocator("iframe").locator(".osw-map.local-map-ready canvas"),
      ).toBeVisible();
      await capture("publico");
    });
  }
}

test("mobile fullscreen permits opening and closing an individual result", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, "viewer");
  await page.goto(`${offices}/${terrassa}`);
  await page
    .getByRole("button", { name: "Pantalla completa", exact: true })
    .click();
  await page.locator(".local-rank-marker").nth(7).click();
  const panel = page.getByRole("dialog", { name: "Resultados por ubicación" });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(panel).toBeHidden();
});

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`geographic alignment at ${deviceScaleFactor}x`, () => {
    test.use({ deviceScaleFactor, viewport: { width: 1280, height: 659 } });
    test("the basemap covers the grid and stays aligned after resizing", async ({
      page,
    }) => {
      await signIn(page, "viewer");
      await verifyMapAlignment(
        page,
        openMap,
        `${offices}/${terrassa}?view=map`,
      );
    });
  });
}
