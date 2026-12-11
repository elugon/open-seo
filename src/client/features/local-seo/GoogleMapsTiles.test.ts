import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { GoogleMapsTiles } from "./GoogleMapsTiles";

vi.mock("@/serverFunctions/google-maps", () => ({
  getLocalMapCopyright: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: vi.fn(),
  useQuery: () => ({ data: "Google" }),
}));

type TileEvents = Record<"loading" | "tileerror" | "load", () => void>;
const tiles = vi.hoisted(() =>
  vi.fn<(props: { eventHandlers: TileEvents }) => null>(() => null),
);
vi.mock("react-leaflet", () => ({
  TileLayer: tiles,
  useMapEvents: vi.fn(),
  useMap: () => ({
    getBounds: () => ({ getSouthWest: vi.fn(), getNorthEast: vi.fn() }),
    wrapLatLng: () => ({ lat: 41, lng: 2 }),
    getZoom: () => 13,
  }),
}));

it("keeps a failed tile batch disabled until a new viewport finishes successfully", () => {
  const onState = vi.fn();
  renderToStaticMarkup(
    createElement(GoogleMapsTiles, { projectId: "a", onState }),
  );
  const events = tiles.mock.calls[0][0].eventHandlers;
  events.loading();
  events.tileerror();
  events.load();
  expect(onState).toHaveBeenLastCalledWith("failed");
  events.loading();
  events.load();
  expect(onState).toHaveBeenLastCalledWith("ready");
});
