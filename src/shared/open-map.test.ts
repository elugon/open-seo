import { EventEmitter } from "node:events";
import { map } from "leaflet";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attachOpenMap, type MapState } from "./open-map";

vi.mock("leaflet", () => ({
  map: () => ({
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
    getContainer: vi.fn(),
    addTo: vi.fn(),
    getMaplibreMap,
    remove: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function mount() {
  const gl = Object.assign(new EventEmitter(), {
    loaded: vi.fn(() => true),
    getStyle: vi.fn(),
    queryRenderedFeatures: vi.fn(() => [{}]),
  });
  getMaplibreMap.mockReturnValueOnce(gl);
  const states: MapState[] = [];
  const detach = attachOpenMap(map("map"), false, (state) =>
    states.push(state),
  );
  return { gl, states, detach };
}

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
