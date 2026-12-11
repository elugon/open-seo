import L from "leaflet";
import googleMapsLogo from "../client/features/local-seo/google-maps-logo.svg";
// Google requires its logo on the map and the copyright line for whatever is
// on screen, refreshed as the map moves.
export function addGoogleAttribution(map: L.Map, grant: string) {
  const Logo = L.Control.extend({
    onAdd: () => {
      const box = document.createElement("div");
      box.className = "osw-logo";
      const img = document.createElement("img");
      // oxlint-disable-next-line typescript-eslint/no-unsafe-assignment -- the lint program excludes this browser bundle; tsconfig.report-widgets.json types the import
      img.src = googleMapsLogo;
      img.alt = "Google Maps";
      box.appendChild(img);
      return box;
    },
  });
  new Logo({ position: "bottomleft" }).addTo(map);

  let shown = "";
  const refresh = () => {
    const bounds = map.getBounds();
    const query = new URLSearchParams({
      zoom: String(Math.round(map.getZoom())),
      north: String(Math.min(85.05, bounds.getNorth())),
      south: String(Math.max(-85.05, bounds.getSouth())),
      east: String(map.wrapLatLng(bounds.getNorthEast()).lng),
      west: String(map.wrapLatLng(bounds.getSouthWest()).lng),
    });
    void fetch(`/report-map/${grant}/copyright?${query}`)
      .then((response) => response.json())
      .catch(() => null)
      .then((data: unknown) => {
        const text =
          typeof data === "object" &&
          data !== null &&
          "copyright" in data &&
          typeof data.copyright === "string"
            ? data.copyright
            : "Map data ©Google";
        if (text === shown) return;
        if (shown) map.attributionControl.removeAttribution(shown);
        map.attributionControl.addAttribution(text);
        shown = text;
      });
  };
  map.on("moveend", refresh);
  refresh();
}
