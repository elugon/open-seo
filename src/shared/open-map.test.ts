import { EventEmitter } from "node:events";
import { map } from "leaflet";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachOpenMap, type MapState } from "./open-map";

vi.mock("leaflet", () => ({
  map: () => ({
    invalidateSize: vi.fn(),
    getCenter: () => ({ lat: 41.56, lng: 2.012 }),
    getZoom: () => 12,
    getContainer: () => ({
      clientWidth: 600,
      clientHeight: 420,
      classList: { toggle: vi.fn() },
    }),
  }),
  control: {
    attribution: () => ({
      addTo: () => ({ addAttribution: vi.fn(), remove: vi.fn() }),
    }),
  },
}));

const getMaplibreMap = vi.hoisted(() => vi.fn());
vi.mock("@maplibre/maplibre-gl-leaflet", () => ({
  maplibreGL: () => ({
    getContainer: () => ({ clientWidth: 720, clientHeight: 504 }),
    addTo: vi.fn(),
    getMaplibreMap,
    remove: vi.fn(),
  }),
}));

const disconnect = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("document", new EventTarget());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function mount() {
  const gl = Object.assign(new EventEmitter(), {
    resize: vi.fn(),
    jumpTo: vi.fn(),
    triggerRepaint: vi.fn(),
    loaded: vi.fn(() => true),
    getStyle: vi.fn(),
    queryRenderedFeatures: vi.fn(() => [{}]),
  });
  getMaplibreMap.mockReturnValueOnce(gl);
  const states: MapState[] = [];
  const leaflet = map("map");
  const detach = attachOpenMap(leaflet, false, (state) => states.push(state));
  return { gl, leaflet, states, detach };
}

function changeVisibility(hidden: boolean) {
  Object.assign(document, { hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

it("resyncs the visible tab and releases both observers on detach", () => {
  const { gl, leaflet, detach } = mount();
  const invalidate = vi.spyOn(leaflet, "invalidateSize");
  changeVisibility(true);
  expect(invalidate).not.toHaveBeenCalled();
  expect(gl.resize).not.toHaveBeenCalled();
  changeVisibility(false);
  expect(gl.resize).toHaveBeenCalledOnce();
  expect(gl.jumpTo).toHaveBeenCalledWith({ center: [2.012, 41.56], zoom: 11 });
  expect(gl.triggerRepaint).toHaveBeenCalledOnce();
  detach();
  expect(disconnect).toHaveBeenCalledOnce();
  changeVisibility(false);
  expect(invalidate).toHaveBeenCalledOnce();
});

it("keeps a partially drawn map usable, and recovers after a blank viewport", () => {
  const { gl, states, detach } = mount();
  gl.emit("load");
  gl.emit("error", { tile: {} });
  gl.emit("idle");
  expect(states).toEqual(["loading", "ready"]);
  gl.queryRenderedFeatures.mockReturnValueOnce([]);
  gl.emit("error", { tile: {} });
  gl.emit("idle");
  expect(states.at(-1)).toBe("failed");
  gl.emit("idle");
  expect(states.at(-1)).toBe("ready");
  detach();
});

it("falls back when the map style itself cannot load", () => {
  const { gl, states, detach } = mount();
  gl.emit("error", { error: new Error("Style unavailable") });
  expect(states).toEqual(["loading", "failed"]);
  detach();
});

it("waits for the restored WebGL map to finish drawing before allowing edits", () => {
  const { gl, states, detach } = mount();
  gl.emit("load");
  gl.emit("webglcontextlost");
  gl.emit("idle");
  gl.emit("webglcontextrestored");
  gl.loaded.mockReturnValueOnce(false);
  gl.emit("idle");
  expect(states).toEqual(["loading", "ready", "failed", "loading"]);
  gl.emit("idle");
  expect(states.at(-1)).toBe("ready");
  detach();
});
