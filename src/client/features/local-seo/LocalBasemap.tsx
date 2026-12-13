import { useGoogleBasemap } from "@/shared/open-map-origin";
import { control } from "leaflet";
import { useEffect, useState } from "react";
import { useMap } from "react-leaflet";
import { attachOpenMap, type MapState } from "@/shared/open-map";
import { GoogleMapsTiles } from "./GoogleMapsTiles";

export function LocalBasemap({
  projectId,
  onReady,
  theme = "auto",
}: {
  projectId: string;
  theme?: "auto" | "light" | "dark";
  onReady?: (ready: boolean) => void;
}) {
  const map = useMap();
  const [status, setStatus] = useState<MapState>("loading");
  const [attempt, setAttempt] = useState(0);
  const google = useGoogleBasemap;

  useEffect(() => {
    map.zoomControl?.remove();
    const zoom = map.options.zoomControl
      ? control
          .zoom({ zoomInTitle: "Acercar", zoomOutTitle: "Alejar" })
          .addTo(map)
      : undefined;
    const observer = new ResizeObserver(() =>
      map.invalidateSize({ animate: false }),
    );
    observer.observe(map.getContainer());
    return () => {
      observer.disconnect();
      zoom?.remove();
    };
  }, [map]);

  useEffect(() => {
    if (google) return;
    const root = document.documentElement;
    const attach = () =>
      attachOpenMap(
        map,
        theme === "auto"
          ? root.dataset.theme === "openseo-dark"
          : theme === "dark",
        setStatus,
      );
    let detach = attach();
    const observer = new MutationObserver(() => {
      detach();
      detach = attach();
    });
    if (theme === "auto")
      observer.observe(root, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    return () => {
      observer.disconnect();
      detach();
    };
  }, [map, attempt, google, theme]);

  useEffect(() => {
    onReady?.(status === "ready");
  }, [onReady, status]);
  return (
    <>
      {google && (
        <GoogleMapsTiles
          key={attempt}
          projectId={projectId}
          onState={setStatus}
        />
      )}
      {status !== "ready" && (
        <div
          role="status"
          className="local-map-state"
          onClick={(event) => event.stopPropagation()}
        >
          {status === "loading" ? (
            "Cargando mapa…"
          ) : (
            <>
              Mapa no disponible.{" "}
              <button
                type="button"
                onClick={() => {
                  setStatus("loading");
                  setAttempt((n) => n + 1);
                }}
              >
                Reintentar
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
