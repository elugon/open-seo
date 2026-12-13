import { verifyMapAlignment } from "./local-seo-alignment";
import { offices, openMap, signIn } from "./local-seo-browser";
import { expect, test } from "@playwright/test";
import { reportId, shareToken, terrassa, valencia } from "./local-seo-fixture";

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
  const url = `${offices}/${terrassa}?view=map`;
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
  await expect(page.getByRole("tab", { name: "Resumen" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "Mapa", exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Resumen" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.goForward();
  await expect(page.getByRole("tab", { name: "Mapa" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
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
    await page.goto(`${offices}/${terrassa}?view=map`);
    await page.getByRole("tab", { name: "Actividad" }).click();
    await expect(
      page.getByText("Revisión de servicios de Terrassa"),
    ).toBeVisible();
    const editor = role === "collaborator" ? 1 : 0;
    await expect(page.getByText("Nota interna de Terrassa")).toHaveCount(
      editor,
    );
    if (editor)
      await page
        .getByRole("button", { name: "Configuración", exact: true })
        .click();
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
  await page.goto(`${offices}/${terrassa}?view=map`);
  await expect(page.locator(".local-rank-map.local-map-failed")).toBeVisible();
  await expect(page.locator(".local-rank-marker")).toHaveCount(25);
  await page
    .getByRole("button", { name: "Configuración", exact: true })
    .click();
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
  await expect(page.getByRole("button", { name: "Compartir" })).toBeVisible();
  const frame = page.frameLocator("iframe");
  await expect(
    frame.getByRole("heading", { name: "TaxFactory · Terrassa" }),
  ).toBeVisible();
  await expect(frame.locator(".osw-map")).toBeVisible();
  // The center is (1,1) and (2,2) respectively. Only the same geographic
  // point should contribute to the mean of the two measurements.
  const pins = frame.locator(".osw-pin");
  const center = frame.locator(".osw-pin.home");
  const legend = frame.locator(".osw-legend");
  await expect(pins).toHaveCount(25);
  await expect(center).toHaveText("6");
  await expect(pins.filter({ hasText: "–" })).toHaveCount(1);
  await expect(legend).toContainText("Sin posición media");
  const keyword = frame.getByRole("combobox", { name: "Palabras clave" });
  await keyword.selectOption("asesor fiscal terrassa");
  await expect(pins).toHaveCount(9);
  await expect(center).toHaveText("5");
  await expect(legend).not.toContainText("Sin posición media");
  await keyword.selectOption("gestoría terrassa");
  await expect(pins).toHaveCount(25);
  await expect(center).toHaveText("7");
  await expect(legend).toContainText("Sin datos suficientes");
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
    await page.goto(`${offices}/${id}?view=map`);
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
  await page.getByRole("button", { name: "Variación", exact: true }).click();
  await expect(maps).toHaveCount(1);
  await page
    .getByRole("button", { name: "Antes y después", exact: true })
    .click();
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
  await page.goto(`${offices}/${terrassa}?view=map`);
  await page
    .getByRole("button", { name: "Configuración", exact: true })
    .click();
  const open = page.getByRole("button", { name: "Programación", exact: true });
  const dialog = page.getByRole("dialog");
  for (const action of ["Activar", "Pausar", "Activar", "Pausar"]) {
    await open.click();
    await dialog.getByRole("button", { name: action, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("mobile fullscreen permits opening and closing an individual result", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, "viewer");
  await page.goto(`${offices}/${terrassa}?view=map`);
  await page
    .getByRole("button", { name: "Pantalla completa", exact: true })
    .click();
  await page.locator(".local-rank-marker").filter({ hasText: "0/11" }).click();
  const panel = page.getByRole("dialog", { name: "Resultados por ubicación" });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");
  const button = page.getByRole("button", {
    name: /Ver punto seleccionado · Ficha ausente/,
  });
  await expect(button).toBeVisible();
  expect(
    await button.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        el.getBoundingClientRect().right <= window.innerWidth,
    ),
  ).toBe(true);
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
test("summary switches thresholds and links to the selected measured point", async ({
  page,
}) => {
  await signIn(page, "viewer");
  await page.goto(`${offices}/${terrassa}`);
  await expect(
    page.getByRole("button", { name: "Top 3", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const n of [10, 20]) {
    await page.getByRole("button", { name: "Top " + n, exact: true }).click();
    await expect(
      page.getByText("Cobertura top " + n, { exact: true }),
    ).toBeVisible();
  }
  await page.locator(".local-rank-marker").first().click();
  await expect(page.getByText("Fila 1 · Columna 1")).toBeVisible();
  await page.getByRole("button", { name: /asesor fiscal terrassa/i }).click();
  await expect(page).toHaveURL(/point=/);
  await expect(page.locator(".local-rank-marker").first()).toHaveClass(
    /selected/,
  );
  const url = new URL(page.url());
  url.searchParams.delete("view");
  await page.goto(url.href);
  await expect(page.getByRole("tab", { name: "Mapa" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "Palabras clave" }).click();
  const search = page.getByRole("searchbox", { name: "Buscar palabra clave" });
  await search.fill("valencia");
  await expect(
    page.getByRole("button", { name: /asesor fiscal terrassa/i }),
  ).toHaveCount(0);
  await search.fill("asesor");
  await expect(
    page.getByRole("button", { name: /asesor fiscal terrassa/i }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Informes" }).click();
  await expect(page.getByTitle("Vista previa del informe")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Crear informe privado" }),
  ).toHaveCount(0);
});
test("private report preserves selected measurement, excludes internal activity and prints grids", async ({
  page,
}) => {
  await signIn(page, "owner");
  await page.goto(`${offices}/${terrassa}`);
  const dates = page.getByLabel("Medición del resumen");
  const [selected] = await dates.selectOption({ index: 1 });
  await expect(page).toHaveURL(new RegExp(selected));
  await page
    .getByRole("button", { name: "Crear informe", exact: true })
    .click();
  await expect(page.getByLabel("Medición del informe")).toHaveValue(selected);
  const preview = page
    .frameLocator('iframe[title="Vista previa del informe"]')
    .locator("body");
  await expect(preview).toContainText("asesor fiscal terrassa");
  await expect(preview).not.toContainText("Nota interna");
  await page.getByRole("button", { name: "Crear informe privado" }).click();
  const link = page.getByRole("link", { name: /Imprimir o guardar/ });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  if (!href) throw new Error("Missing print link");
  await page.goto(href.split("?")[0]);
  const pins = page.locator(".osw-pin");
  await expect(pins).toHaveCount(25);
  await page.getByRole("combobox", { name: "Cobertura" }).selectOption("20");
  await expect(pins.first()).toHaveText("100%");
  await page
    .getByRole("combobox", { name: "Palabras clave" })
    .selectOption("asesor fiscal terrassa");
  await expect(pins.first()).toHaveText(/^\d+$/);
  await expect(pins.filter({ hasText: "0/11" })).toHaveCount(1);
  await expect(pins.filter({ hasText: "S/R" })).toHaveCount(1);
  await page.goto(href);
  await expect(page.locator("figure svg").first()).toBeVisible();
  await expect(page.locator(".grids svg").first()).toContainText("0/11");
  await expect(page.locator(".grids svg").first()).toContainText("S/R");
  await expect(page.locator("body")).not.toContainText("Nota interna");
  if (process.env.LOCAL_SEO_VISUAL_DIR) {
    await page.pdf({
      path: `${process.env.LOCAL_SEO_VISUAL_DIR}/informe.pdf`,
      format: "A4",
      printBackground: true,
    });
  }
  await expect(page.locator("canvas")).toHaveCount(0);
});
