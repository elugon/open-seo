import { CircleMarker, MapContainer } from "react-leaflet";
import { LocalBasemap } from "./LocalBasemap";

export default function OfficePreviewMap({
  projectId,
  latitude,
  longitude,
}: {
  projectId: string;
  latitude: number;
  longitude: number;
}) {
  return (
    <MapContainer
      center={[latitude, longitude]}
      zoom={14}
      dragging={false}
      keyboard={false}
      boxZoom={false}
      doubleClickZoom={false}
      touchZoom={false}
      scrollWheelZoom={false}
      zoomControl={false}
      attributionControl={false}
      className="z-0 h-full w-full"
      aria-label="Ubicación de la oficina"
    >
      <LocalBasemap projectId={projectId} />
      <CircleMarker
        center={[latitude, longitude]}
        interactive={false}
        radius={10}
        pathOptions={{
          color: "white",
          weight: 3,
          fillOpacity: 1,
          fillColor: "#2563eb",
        }}
      />
    </MapContainer>
  );
}
