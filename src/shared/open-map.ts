import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import { control, type Map as LeafletMap } from "leaflet";
import { OPEN_MAP_ORIGIN } from "./open-map-origin";

const attribution =
  '<a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> · <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>';

export type MapState = "loading" | "ready" | "failed";

// Shared by the authenticated Leaflet views and the sandboxed report widget.
// Pin all style-dependent requests to one host. The report's JSON never
// supplies a URL or HTML, even for the attribution control.
export function attachOpenMap(
  map: LeafletMap,
  dark: boolean,
  onState: (state: MapState) => void,
) {
  const container = map.getContainer();
  let stopped = false;
  function show(state: MapState) {
    if (stopped) return;
    container.classList.toggle("local-map-ready", state === "ready");
    container.classList.toggle("local-map-failed", state === "failed");
    onState(state);
  }
  show("loading");
  const layer = maplibreGL({
    style: OPEN_MAP_ORIGIN + "/styles/" + (dark ? "dark" : "positron"),
    attributionControl: false,
    transformRequest(url) {
      if (new URL(url).origin !== OPEN_MAP_ORIGIN)
        throw new Error("Origen cartográfico no permitido");
      return { url, credentials: "same-origin", referrerPolicy: "no-referrer" };
    },
  });
  const credit = control.attribution({ prefix: false }).addTo(map);
  credit.addAttribution(attribution);
  const timeout = setTimeout(fail, 15000);
  function fail() {
    clearTimeout(timeout);
    show("failed");
  }
  try {
    layer.addTo(map);
    const gl = layer.getMaplibreMap();
    void gl.once("load", () => {
      clearTimeout(timeout);
      show("ready");
    });
    gl.on("error", fail);
    gl.on("webglcontextlost", fail);
  } catch {
    // Leaflet registers a layer before onAdd. The adapter's onRemove expects
    // a live WebGL map even when its constructor failed.
    if (!layer.getMaplibreMap()) {
      layer.onRemove = () => {
        layer.getContainer()?.remove();
        return layer;
      };
    }
    fail();
  }
  return () => {
    stopped = true;
    clearTimeout(timeout);
    layer.remove();
    credit.remove();
  };
}
