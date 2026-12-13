import {
  coverageMarker,
  rankMarker,
  variationMarker,
  RANK_STATES,
} from "@/shared/rank-map-presentation";
import { useEffect, useState } from "react";
import {
  control,
  DivIcon,
  DomEvent,
  type LatLngBoundsExpression,
  type Map as LeafletMap,
} from "leaflet";
import { MapContainer, Marker, Tooltip, useMap } from "react-leaflet";
import { DistanceUnit } from "@/shared/distance-unit";
import { useGoogleBasemap } from "@/shared/open-map-origin";
import { useDistanceUnit } from "./useDistanceUnit";
import { searchedFrom } from "./localPointDisplay";
import { LocalBasemap } from "./LocalBasemap";
import type { LocalGridDisplayPoint } from "./LocalRankGrid";

const GRID_PADDING = {
  paddingTopLeft: [32, 76] as [number, number],
  paddingBottomRight: [32, 60] as [number, number],
  maxZoom: 18,
};

const groups = new Map<string, Set<LeafletMap>>();
const synchronizing = new WeakSet<LeafletMap>();

type Theme = "auto" | "light" | "dark";
type Mode = "preview" | "coverage" | "variation" | "position";

function pinFor(point: LocalGridDisplayPoint, mode: Mode) {
  switch (mode) {
    case "coverage":
      return coverageMarker(point.coverage ?? null);
    case "variation":
      return variationMarker(point);
    case "preview":
      return {
        ...RANK_STATES.pending,
        label: "·",
        description: "Vista previa",
      };
    case "position":
      return rankMarker(point);
  }
}

// Leaflet reuses the outer button when the metric or selection changes.
// Refresh its accessible name whenever it replaces the badge.
class PointIcon extends DivIcon {
  override createIcon(oldIcon?: HTMLElement) {
    const element = super.createIcon(oldIcon);
    if (this.options.html instanceof HTMLElement) {
      element.setAttribute("aria-label", this.options.html.dataset.label ?? "");
      element.setAttribute(
        "aria-pressed",
        String(element.classList.contains("selected")),
      );
    }
    return element;
  }
}

function GridControls({
  bounds,
  syncGroup,
  theme,
  onTheme,
  unit,
}: {
  bounds: LatLngBoundsExpression;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  unit: DistanceUnit;
  syncGroup?: string;
}) {
  const map = useMap();
  useEffect(() => {
    const scale = control
      .scale({
        imperial: unit === DistanceUnit.Mi,
        metric: unit === DistanceUnit.Km,
        maxWidth: 75,
      })
      .addTo(map);
    return () => {
      scale.remove();
    };
  }, [map, unit]);
  useEffect(() => {
    // Leaflet focuses the entire map on mousedown. In a scrolling panel that
    // moves the clicked marker before mouseup, so the click is lost.
    const pane = map.getPane("markerPane");
    const keepMarkerFocus = (event: MouseEvent) => event.stopPropagation();
    pane?.addEventListener("mousedown", keepMarkerFocus);
    return () => pane?.removeEventListener("mousedown", keepMarkerFocus);
  }, [map]);
  const fit = () => map.fitBounds(bounds, { ...GRID_PADDING, animate: false });
  useEffect(() => {
    map.on("resize", fit);
    return () => {
      map.off("resize", fit);
    };
  });
  useEffect(() => {
    if (!syncGroup) return;
    const peers = groups.get(syncGroup) ?? new Set<LeafletMap>();
    groups.set(syncGroup, peers);
    peers.add(map);
    const sync = () => {
      if (synchronizing.has(map)) return;
      for (const other of peers) {
        if (other === map) continue;
        if (
          other.getZoom() !== map.getZoom() ||
          !other.getCenter().equals(map.getCenter(), 1e-6)
        ) {
          synchronizing.add(other);
          try {
            other.setView(map.getCenter(), map.getZoom(), { animate: false });
          } finally {
            synchronizing.delete(other);
          }
        }
      }
    };
    map.on("moveend", sync);
    return () => {
      map.off("moveend", sync);
      peers.delete(map);
      if (!peers.size) groups.delete(syncGroup);
    };
  }, [map, syncGroup]);
  return (
    <div
      className="local-map-actions"
      ref={(node) => {
        if (node) DomEvent.disableClickPropagation(node);
      }}
    >
      {!useGoogleBasemap && (
        <select
          aria-label="Tema del mapa"
          value={theme}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "auto" || value === "dark" || value === "light")
              onTheme(value);
          }}
        >
          <option value="auto">Automático</option>
          <option value="light">Claro</option>
          <option value="dark">Oscuro</option>
        </select>
      )}
      <button type="button" onClick={fit}>
        Recentrar
      </button>
    </div>
  );
}

export default function LocalRankMap({
  projectId,
  points,
  selectedPointId,
  onSelect,
  preview,
  mode,
  syncGroup,
}: {
  projectId: string;
  points: LocalGridDisplayPoint[];
  selectedPointId?: string;
  onSelect: (id: string) => void;
  preview: boolean;
  mode: Mode;
  syncGroup?: string;
}) {
  const [theme, setTheme] = useState<Theme>("auto");
  const unit = useDistanceUnit();
  const center = points[Math.floor(points.length / 2)];
  const bounds: LatLngBoundsExpression = points.map((point) => [
    point.latitude,
    point.longitude,
  ]);
  return (
    <MapContainer
      bounds={bounds}
      boundsOptions={GRID_PADDING}
      zoomSnap={0}
      maxZoom={19}
      minZoom={1}
      scrollWheelZoom={false}
      attributionControl={false}
      className="z-0 h-full w-full local-rank-map"
    >
      <GridControls
        bounds={bounds}
        syncGroup={syncGroup}
        theme={theme}
        onTheme={setTheme}
        unit={unit}
      />
      <LocalBasemap projectId={projectId} theme={theme} />
      {points.map((point) => {
        const pin = pinFor(point, mode);
        const selected = selectedPointId === point.id;
        const title = `Fila ${point.row + 1}, columna ${point.col + 1} · ${searchedFrom(point, center, unit)} · ${pin.description}${selected ? " · Seleccionado" : ""}`;
        const badge = document.createElement("span");
        badge.style.backgroundColor = pin.fill;
        badge.style.color = pin.ink;
        badge.textContent = pin.label;
        badge.dataset.label = title;
        if (mode !== "position") badge.title = title;
        if (pin.label.length >= 3) badge.className = "compact";
        const size = mode === "coverage" ? 40 : 36;
        return (
          <Marker
            key={mode + point.id}
            position={[point.latitude, point.longitude]}
            interactive={!preview}
            keyboard={!preview}
            zIndexOffset={selected ? 1000 : 0}
            icon={
              new PointIcon({
                className:
                  "local-rank-marker" +
                  (selected ? " selected" : "") +
                  (point === center ? " center" : ""),
                iconSize: [size, size],
                html: badge,
              })
            }
            eventHandlers={{
              click: () => onSelect(point.id),
              keydown: ({ originalEvent }) => {
                if (
                  originalEvent.key === "Enter" ||
                  originalEvent.key === " "
                ) {
                  originalEvent.preventDefault();
                  onSelect(point.id);
                }
              },
            }}
          >
            {mode === "position" && (
              <Tooltip
                direction="auto"
                offset={[0, 0]}
                className="local-point-tip"
              >
                {pin.description}
              </Tooltip>
            )}
          </Marker>
        );
      })}
    </MapContainer>
  );
}
