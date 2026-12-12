import { rankFill } from "@/shared/rank-map-presentation";
import { useEffect } from "react";
import {
  divIcon,
  type LatLngBoundsExpression,
  type Map as LeafletMap,
} from "leaflet";
import { MapContainer, Marker, useMap } from "react-leaflet";
import {
  LocalPointStatus,
  localPointLabel,
  LOCAL_RANK_DEPTH,
} from "@/shared/local-seo";
import { LocalBasemap } from "./LocalBasemap";
import type { LocalGridDisplayPoint } from "./LocalRankGrid";

const GRID_PADDING = {
  paddingTopLeft: [40, 94] as [number, number],
  paddingBottomRight: [40, 52] as [number, number],
  maxZoom: 18,
};

const groups = new Map<string, Set<LeafletMap>>();
const synchronizing = new WeakSet<LeafletMap>();

function GridControls({
  bounds,
  syncGroup,
}: {
  bounds: LatLngBoundsExpression;
  syncGroup?: string;
}) {
  const map = useMap();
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
      onClick={(event) => event.stopPropagation()}
    >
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
  syncGroup,
}: {
  projectId: string;
  points: LocalGridDisplayPoint[];
  selectedPointId?: string;
  onSelect: (id: string) => void;
  preview: boolean;
  syncGroup?: string;
}) {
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
      aria-label="Posiciones en Google Maps por ubicación"
    >
      <GridControls bounds={bounds} syncGroup={syncGroup} />
      <LocalBasemap projectId={projectId} />
      {points.map((point) => {
        const color = rankFill(
          point.status === LocalPointStatus.Completed ? point.rank : null,
        );
        const label = preview
          ? "·"
          : point.status === LocalPointStatus.Pending
            ? "…"
            : point.status === LocalPointStatus.Failed
              ? "!"
              : (point.rank ??
                ((point.resultsCount ?? 0) < LOCAL_RANK_DEPTH ? "?" : "–"));
        const title = `Punto ${point.row + 1}, ${point.col + 1} · ${preview ? "Vista previa" : localPointLabel(point)}`;
        return (
          <Marker
            key={point.id}
            position={[point.latitude, point.longitude]}
            interactive={!preview}
            keyboard={!preview}
            title={title}
            zIndexOffset={selectedPointId === point.id ? 1000 : 0}
            icon={divIcon({
              className:
                "local-rank-marker" +
                (selectedPointId === point.id ? " selected" : ""),
              iconSize: [32, 32],
              html: `<span style="background:${color}">${label}</span>`,
            })}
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
          />
        );
      })}
    </MapContainer>
  );
}
