import { expect, test } from "@playwright/test";
import { offices, signIn } from "./local-seo-browser";

test("a completed short search is distinct from an empty search", async ({
  page,
}) => {
  await signIn(page, "viewer");
  await page.goto(offices);
  await page.getByRole("link", { name: "Ver oficina Terrassa" }).click();
  await page
    .locator("summary")
    .filter({ hasText: "Detalle de las búsquedas" })
    .click();
  await expect(
    page.getByText("Ficha ausente en listas de 1 a 19 resultados"),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Mapa", exact: true }).click();
  const short = page
    .getByRole("button", {
      name: /columna 5 .*Ficha ausente entre 11 resultados/i,
    })
    .first();
  await expect(short).toHaveText("0/11");
  await short.focus();
  await expect(page.locator(".local-point-tip")).toContainText("11 resultados");
  await short.press("Enter");
  await expect(page.getByText(/Búsqueda completada/).first()).toBeVisible();
  const empty = page.locator(".local-rank-marker").filter({ hasText: "S/R" });
  await empty.click();
  await expect(
    page.getByText("Google Maps no devolvió negocios para esta ubicación."),
  ).toBeVisible();
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.getByRole("button", { name: "Mostrar variación" }).click();
  await page.locator(".local-rank-marker").first().focus();
  await expect(page.locator(".local-rank-marker").first()).toBeFocused();
  expect(errors).toEqual([]);
});
