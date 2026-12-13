import { expect, test } from "@playwright/test";
import { offices, signIn } from "./local-seo-browser";
import { valencia, shareToken } from "./local-seo-fixture";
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
            document.querySelector("[lang=es].overflow-auto")?.scrollTo(0, 0);
            window.scrollTo(0, 0);
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
          });
          if (label === "publico") {
            const widget = page.frameLocator("iframe").locator(".osw-map");
            await expect
              .poll(() =>
                widget.evaluate((element) => {
                  const controls = Array.from(
                    element.querySelectorAll(".osw-fit,.leaflet-control-zoom"),
                    (el) => el.getBoundingClientRect(),
                  );
                  return Array.from(element.querySelectorAll(".osw-pin")).some(
                    (el) => {
                      const pin = el.getBoundingClientRect();
                      return controls.some(
                        (c) =>
                          pin.left < c.right &&
                          pin.right > c.left &&
                          pin.top < c.bottom &&
                          pin.bottom > c.top,
                      );
                    },
                  );
                }),
              )
              .toBe(false);
          } else if (label !== "oficinas" && label !== "programacion") {
            await expect(
              page.getByRole("tab", { selected: true }),
            ).toBeInViewport({ ratio: 0.98 });
          }
          if (label === "desglose") {
            await page
              .locator("details[open]")
              .filter({ hasText: "Detalle de las búsquedas" })
              .evaluate((el) => el.scrollIntoView({ block: "center" }));
          }
          await page.screenshot({
            animations: "disabled",
            path: `${process.env.LOCAL_SEO_VISUAL_DIR}/${colorScheme}-${label}-${width}x${height}.png`,
          });
          if (
            ["resumen", "terrassa", "valencia", "evolucion"].includes(label)
          ) {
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
                const panel = document.querySelector("[lang=es].overflow-auto");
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
      await capture("resumen");
      const breakdown = page
        .locator("summary")
        .filter({ hasText: "Detalle de las búsquedas" });
      await breakdown.click();
      await capture("desglose");
      await breakdown.click();
      await page.getByRole("tab", { name: "Mapa" }).click();
      await expect(
        page.locator(".local-rank-map.local-map-ready"),
      ).toBeVisible();
      await capture("terrassa");
      await page
        .getByRole("button", { name: "Configuración", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Programación", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Activar", exact: true }),
      ).toBeVisible();
      await capture("programacion");
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "Configuración", exact: true })
        .click();
      await page.getByRole("tab", { name: "Palabras clave" }).click();
      await expect(
        page.getByRole("searchbox", { name: "Buscar palabra clave" }),
      ).toBeVisible();
      await capture("palabras");
      await page.getByRole("tab", { name: "Informes" }).click();
      await expect(page.getByTitle("Vista previa del informe")).toBeVisible();
      await capture("informes");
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
