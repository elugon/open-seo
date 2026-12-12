import { useEffect, useState, useRef } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Map } from "leaflet";
import { TileLayer, useMap, useMapEvents } from "react-leaflet";
import type { MapState } from "@/shared/open-map";
import { getLocalMapCopyright } from "@/serverFunctions/google-maps";
import type { GoogleMapsViewport } from "@/types/schemas/google-maps";
import googleMapsLogo from "./google-maps-logo.svg";

function readViewport(map: Map): GoogleMapsViewport {
  const bounds = map.getBounds();
  const southWest = map.wrapLatLng(bounds.getSouthWest());
  const northEast = map.wrapLatLng(bounds.getNorthEast());
  return {
    // Tiles are drawn at the nearest whole zoom, which is what the copyright covers.
    zoom: Math.round(map.getZoom()),
    north: Math.min(85.0511287798, northEast.lat),
    south: Math.max(-85.0511287798, southWest.lat),
    east: northEast.lng,
    west: southWest.lng,
  };
}

export function GoogleMapsTiles({
  projectId,
  onState,
}: {
  projectId: string;
  onState: (state: MapState) => void;
}) {
  const map = useMap();
  const tileError = useRef(false);
  const [viewport, setViewport] = useState(() => readViewport(map));
  useMapEvents({ moveend: () => setViewport(readViewport(map)) });
  const copyright = useQuery({
    queryKey: ["localSeo", projectId, "map-copyright", viewport],
    queryFn: () => getLocalMapCopyright({ data: { projectId, viewport } }),
    // Copyright is used only for the current viewport; do not retain old views,
    // but keep showing the last one so the tiles stay mounted while it loads.
    gcTime: 0,
    placeholderData: keepPreviousData,
    retry: false,
  });

  useEffect(() => {
    if (copyright.isError) onState("failed");
  }, [copyright.isError, onState]);
  if (copyright.isError || copyright.isPending) return null;

  return (
    <>
      <TileLayer
        url={`/api/local-seo/maps/${encodeURIComponent(projectId)}/{z}/{x}/{y}`}
        maxZoom={22}
        eventHandlers={{
          loading: () => {
            tileError.current = false;
            onState("loading");
          },
          tileerror: () => {
            tileError.current = true;
            onState("failed");
          },
          // Leaflet fires load once the batch settles, even if a tile failed.
          load: () => {
            if (!tileError.current) onState("ready");
          },
        }}
      />
      <div className="leaflet-bottom leaflet-left">
        <div className="leaflet-control local-google-maps-logo">
          <img src={googleMapsLogo} alt="Google Maps" />
        </div>
      </div>
      <div className="leaflet-bottom leaflet-right local-google-maps-attribution">
        <div className="leaflet-control local-google-maps-copyright">
          {copyright.data}
        </div>
      </div>
    </>
  );
}
