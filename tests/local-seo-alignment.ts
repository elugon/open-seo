import { expect, type Page } from "@playwright/test";

// A solid blue style exposes blank regions. Independent red survey marks
// at the office and 4 km north expose both drift and incorrect zoom.
export async function verifyMapAlignment(
  page: Page,
  openMap: string,
  url: string,
) {
  await page.route(openMap + "/**", (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {
          office: {
            type: "geojson",
            data: {
              type: "MultiPoint",
              coordinates: [
                [2.012, 41.56],
                [2.012, 41.5961749],
              ],
            },
          },
        },
        layers: [
          {
            id: "background",
            type: "background",
            paint: { "background-color": "#0000ff" },
          },
          {
            id: "office",
            source: "office",
            type: "circle",
            paint: { "circle-color": "#ff0000", "circle-radius": 6 },
          },
        ],
      },
    }),
  );
  await page.goto(url);
  const map = page.locator(".local-rank-map.local-map-ready");
  await expect(map).toBeVisible();
  const verify = async () => {
    await expect(async () => {
      const image = await map.screenshot({
        scale: "css",
        style:
          ".leaflet-marker-pane,.leaflet-control-container,.local-map-actions{visibility:hidden!important}",
      });
      const measured = await map.evaluate(async (element, png) => {
        const img = await createImageBitmap(
          new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]),
        );
        const { width, height } = img;
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.canvas.width = width;
        ctx.canvas.height = height;
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, width, height);
        const markers = element.querySelectorAll(".local-rank-marker");
        const rect = element.getBoundingClientRect();
        const offsets = [2, 12].map((index) => {
          const marker = markers[index].getBoundingClientRect();
          const cx = marker.x + marker.width / 2 - rect.x;
          const cy = marker.y + marker.height / 2 - rect.y;
          let x = 0,
            y = 0,
            count = 0;
          for (let row = Math.floor(cy) - 12; row <= cy + 12; row++) {
            for (let col = Math.floor(cx) - 12; col <= cx + 12; col++) {
              const i = (row * width + col) * 4;
              if (data[i] > 240 && data[i + 1] < 10) {
                x += col + 0.5;
                y += row + 0.5;
                count++;
              }
            }
          }
          return Math.hypot(x / count - cx, y / count - cy);
        });
        let blank = 0;
        for (let i = 1; i < data.length; i += 4) if (data[i] > 50) blank++;
        return {
          blank: blank / (width * height),
          offset: Math.max(...offsets),
        };
      }, image.toString("base64"));
      expect(measured.blank).toBeLessThan(0.01);
      expect(measured.offset).toBeLessThan(2);
    }).toPass({ timeout: 6000 });
  };
  await verify();
  const hidden = await page.addStyleTag({
    content: ".local-rank-map{display:none!important}",
  });
  await expect(map).toBeHidden();
  await page.getByRole("tab", { name: "Ficha", exact: true }).click();
  await page.getByRole("tab", { name: "Mapa", exact: true }).click();
  await page.locator(".local-rank-map").waitFor({ state: "attached" });
  await expect(page.locator(".local-rank-map canvas")).toHaveCount(0);
  await hidden.evaluate((el) => el.parentNode?.removeChild(el));
  await verify();
  await page.getByText("Pantalla completa", { exact: true }).click();
  await verify();
  await page.keyboard.press("Escape");
  await verify();
  await page.setViewportSize({ width: 390, height: 844 });
  await verify();
}
