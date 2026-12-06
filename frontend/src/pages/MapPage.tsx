import { memo, useEffect, useMemo, useState } from "react";
import { Flame, Layers, Navigation } from "lucide-react";
import L from "leaflet";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { EmptyState, SeverityBadge, Skeleton, severityColor } from "../components/ui/Primitives";
import { useRealtime, type MapPulse } from "../realtime/RealtimeProvider";
import type { Hotspot } from "../types";

type ClusterNode =
  | { kind: "single"; hotspot: Hotspot }
  | {
      kind: "group";
      id: string;
      latitude: number;
      longitude: number;
      items: Hotspot[];
      totalDetections: number;
      worstSeverity: string;
    };

const SEVERITY_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function maxSeverity(a: string, b: string): string {
  return (SEVERITY_RANK[a.toLowerCase()] ?? 1) >= (SEVERITY_RANK[b.toLowerCase()] ?? 1)
    ? a
    : b;
}

function MapController({
  focus,
  initialTarget,
  onZoomChange,
}: {
  focus: { latitude: number; longitude: number; zoom?: number; ts: number } | null;
  initialTarget: [number, number] | null;
  onZoomChange: (zoom: number) => void;
}) {
  const [centeredOnce, setCenteredOnce] = useState(false);
  const map = useMapEvents({
    zoomend: () => onZoomChange(map.getZoom()),
    moveend: () => onZoomChange(map.getZoom()),
  });

  useEffect(() => {
    onZoomChange(map.getZoom());
  }, [map, onZoomChange]);

  useEffect(() => {
    if (centeredOnce || focus || !initialTarget) return;
    setCenteredOnce(true);
    map.setView(initialTarget, 13, { animate: false });
  }, [centeredOnce, focus, initialTarget, map]);

  useEffect(() => {
    if (!focus) return;
    setCenteredOnce(true);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const targetZoom = focus.zoom ?? Math.max(map.getZoom(), 15);
    if (reduced) {
      map.setView([focus.latitude, focus.longitude], targetZoom, { animate: false });
    } else {
      map.flyTo([focus.latitude, focus.longitude], targetZoom, { duration: 0.85 });
    }
  }, [focus, map]);

  return null;
}

function HeatmapLayer({ hotspots, enabled }: { hotspots: Hotspot[]; enabled: boolean }) {
  const map = useMap();

  useEffect(() => {
    if (!enabled) return;
    const HeatCanvas = L.Layer.extend({
      onAdd(leafletMap: L.Map) {
        const canvas = L.DomUtil.create("canvas", "tt-heat-canvas") as HTMLCanvasElement;
        canvas.style.position = "absolute";
        canvas.style.pointerEvents = "none";
        canvas.style.zIndex = "350";
        this._canvas = canvas;
        leafletMap.getPanes().overlayPane.appendChild(canvas);
        leafletMap.on("moveend zoomend resize", this._draw, this);
        this._draw();
      },
      onRemove(leafletMap: L.Map) {
        leafletMap.off("moveend zoomend resize", this._draw, this);
        this._canvas?.remove();
      },
      _draw() {
        const canvas: HTMLCanvasElement | undefined = this._canvas;
        if (!canvas) return;
        const size = map.getSize();
        canvas.width = size.x;
        canvas.height = size.y;
        const topLeft = map.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(canvas, topLeft);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, size.x, size.y);

        for (const h of hotspots) {
          const pt = map.latLngToContainerPoint([h.latitude, h.longitude]);
          const weight = Math.min(1, 0.35 + h.maximum_vibration / 16 + h.detection_count * 0.04);
          const radius = Math.min(54, 24 + h.detection_count * 2.5);
          const grad = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, radius);
          const col = severityColor(h.severity);
          grad.addColorStop(0, `${col}cc`);
          grad.addColorStop(0.45, `${col}55`);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.globalAlpha = weight;
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      },
    });

    const layer = new HeatCanvas();
    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
    };
  }, [enabled, hotspots, map]);

  return null;
}

function ClusteredMarkers({
  hotspots,
  zoom,
  clusterEnabled,
  onSelectHotspot,
}: {
  hotspots: Hotspot[];
  zoom: number;
  clusterEnabled: boolean;
  onSelectHotspot: (h: Hotspot) => void;
}) {
  const map = useMap();

  const nodes = useMemo<ClusterNode[]>(() => {
    if (!clusterEnabled || zoom >= 16) {
      return hotspots.map((h) => ({ kind: "single", hotspot: h }));
    }
    const cellSize = 46;
    const buckets = new Map<string, Hotspot[]>();
    for (const h of hotspots) {
      const pt = map.project([h.latitude, h.longitude], zoom);
      const key = `${Math.floor(pt.x / cellSize)}:${Math.floor(pt.y / cellSize)}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(h);
      else buckets.set(key, [h]);
    }
    const result: ClusterNode[] = [];
    for (const [key, items] of buckets.entries()) {
      if (items.length === 1) {
        result.push({ kind: "single", hotspot: items[0] });
      } else {
        const lat = items.reduce((sum, i) => sum + i.latitude, 0) / items.length;
        const lng = items.reduce((sum, i) => sum + i.longitude, 0) / items.length;
        const totalDetections = items.reduce((sum, i) => sum + i.detection_count, 0);
        const worstSeverity = items.reduce(
          (worst, i) => maxSeverity(worst, i.severity),
          "low",
        );
        result.push({
          kind: "group",
          id: `${key}-${items.length}`,
          latitude: lat,
          longitude: lng,
          items,
          totalDetections,
          worstSeverity,
        });
      }
    }
    return result;
  }, [hotspots, zoom, clusterEnabled, map]);

  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "group") {
          const bg = severityColor(node.worstSeverity);
          const size = Math.min(48, 30 + Math.round(Math.log2(node.items.length + 1) * 5));
          const icon = L.divIcon({
            className: "",
            html: `<div class="tt-cluster-bubble" style="width:${size}px;height:${size}px;background:${bg};">${node.items.length}</div>`,
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2],
          });
          return (
            <Marker
              key={node.id}
              position={[node.latitude, node.longitude]}
              icon={icon}
              eventHandlers={{
                click: () => {
                  map.flyTo([node.latitude, node.longitude], Math.min(17, zoom + 2), {
                    duration: 0.65,
                  });
                },
              }}
            >
              <Popup>
                <strong>{node.items.length} nearby clusters</strong>
                <br />
                {node.totalDetections} total detections · highest severity:{" "}
                <b>{node.worstSeverity.toUpperCase()}</b>
                <br />
                Click bubble to zoom in
              </Popup>
            </Marker>
          );
        }

        const h = node.hotspot;
        const color = severityColor(h.severity);
        return (
          <CircleMarker
            key={h.cluster_id}
            center={[h.latitude, h.longitude]}
            radius={Math.min(18, 7 + Math.sqrt(h.detection_count) * 2)}
            pathOptions={{
              color,
              fillColor: color,
              fillOpacity: 0.72,
              weight: 2,
            }}
            eventHandlers={{
              click: () => onSelectHotspot(h),
            }}
          >
            <Popup>
              <div style={{ minWidth: 190, fontSize: 12 }}>
                <strong>{h.severity.toUpperCase()} hotspot</strong>
                <div style={{ marginTop: 4 }}>
                  {h.latitude.toFixed(6)}, {h.longitude.toFixed(6)}
                </div>
                <div style={{ marginTop: 4 }}>
                  {h.detection_count} detections · {h.unique_device_count} unique device
                  {h.unique_device_count === 1 ? "" : "s"}
                </div>
                <div>
                  Peak {h.maximum_vibration.toFixed(2)} m/s² · Confidence{" "}
                  {(h.confidence * 100).toFixed(0)}%
                </div>
                <div style={{ marginTop: 6 }}>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={`https://www.google.com/maps/search/?api=1&query=${h.latitude},${h.longitude}`}
                  >
                    Open in Google Maps ↗
                  </a>
                </div>
              </div>
            </Popup>
          </CircleMarker>
        );
      })}
    </>
  );
}

const PulseMarkers = memo(function PulseMarkers({ pulses }: { pulses: MapPulse[] }) {
  return (
    <>
      {pulses.map((p) => {
        const color = severityColor(p.severity);
        const icon = L.divIcon({
          className: "",
          html: `<div class="tt-pulse-marker" style="color:${color};background:${color}44;"></div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        return <Marker key={p.id} position={[p.latitude, p.longitude]} icon={icon} interactive={false} />;
      })}
    </>
  );
});

export function MapPage() {
  const {
    hotspots: liveHotspots,
    devices,
    includeSimulated,
    selectedDeviceId,
    setSelectedDeviceId,
    timeRangeDays,
    setTimeRangeDays,
    mapPulses,
    focusLocation,
    isInitialLoading,
  } = useRealtime();

  const [severity, setSeverity] = useState("");
  const [search, setSearch] = useState("");
  const [heatmapOn, setHeatmapOn] = useState(false);
  const [clusterOn, setClusterOn] = useState(true);
  const [zoom, setZoom] = useState(5);
  const [localFocus, setLocalFocus] = useState<{
    latitude: number;
    longitude: number;
    zoom?: number;
    ts: number;
  } | null>(null);

  const needsServerFilter = timeRangeDays !== 30 || Boolean(selectedDeviceId);

  const filteredQuery = useQuery({
    queryKey: ["hotspots", includeSimulated, timeRangeDays, severity, selectedDeviceId],
    queryFn: () =>
      api.hotspots(timeRangeDays, severity, selectedDeviceId, includeSimulated),
    enabled: needsServerFilter,
    staleTime: 15_000,
  });

  // Merge live WebSocket hotspot updates onto filtered results so Map always updates live!
  const baseHotspots = useMemo(() => {
    const source = needsServerFilter ? filteredQuery.data ?? liveHotspots : liveHotspots;
    if (!needsServerFilter) return source;
    const cutoffMs = Date.now() - timeRangeDays * 86_400_000;
    const map = new Map<string, Hotspot>();
    for (const h of source) map.set(h.cluster_id, h);
    if (!selectedDeviceId) {
      for (const h of liveHotspots) {
        if (Date.parse(h.last_detected) >= cutoffMs) {
          map.set(h.cluster_id, h);
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.detection_count - a.detection_count);
  }, [needsServerFilter, filteredQuery.data, liveHotspots, timeRangeDays, selectedDeviceId]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return baseHotspots.filter((h) => {
      if (severity && h.severity.toLowerCase() !== severity) return false;
      if (q) {
        const coords = `${h.latitude.toFixed(5)}, ${h.longitude.toFixed(5)}`.toLowerCase();
        if (!coords.includes(q) && !h.cluster_id.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [baseHotspots, severity, search]);

  const activeFocus = localFocus ?? focusLocation;
  const initialTarget: [number, number] | null =
    visible.length > 0 ? [visible[0].latitude, visible[0].longitude] : null;
  const defaultCenter: [number, number] = initialTarget ?? [20.5937, 78.9629];

  const tileUrl = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Spatial Intelligence · Live</p>
          <h2>Pothole &amp; Anomaly Map</h2>
          <p className="page-subtitle">
            Zoom-aware severity clustering, live event pulses, and vibration heatmap.
          </p>
        </div>

        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
          <input
            className="input"
            style={{ width: 190 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search lat, lng or ID"
            aria-label="Search hotspots by coordinates or ID"
          />

          <select
            className="select"
            style={{ width: 130 }}
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
            aria-label="Filter by severity"
          >
            <option value="">All severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <select
            className="select"
            style={{ width: 140 }}
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            aria-label="Filter map by device"
          >
            <option value="">All devices</option>
            {devices.map((d) => (
              <option key={d.device_id} value={d.device_id}>
                {d.device_id}
              </option>
            ))}
          </select>

          <select
            className="select"
            style={{ width: 110 }}
            value={timeRangeDays}
            onChange={(e) => setTimeRangeDays(Number(e.target.value))}
            aria-label="Filter map time window"
          >
            <option value={1}>24 hours</option>
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
          </select>

          <button
            type="button"
            className={`btn btn-sm ${clusterOn ? "btn-primary" : "btn-secondary"}`}
            onClick={() => setClusterOn((v) => !v)}
            aria-pressed={clusterOn}
          >
            <Layers size={14} aria-hidden="true" />
            Clusters
          </button>

          <button
            type="button"
            className={`btn btn-sm ${heatmapOn ? "btn-primary" : "btn-secondary"}`}
            onClick={() => setHeatmapOn((v) => !v)}
            aria-pressed={heatmapOn}
          >
            <Flame size={14} aria-hidden="true" />
            Heatmap
          </button>
        </div>
      </div>

      <div className="map-shell">
        <div className="card map-panel">
          {isInitialLoading && visible.length === 0 ? (
            <Skeleton height="100%" />
          ) : (
            <MapContainer
              center={defaultCenter}
              zoom={visible.length > 0 ? 13 : 5}
              scrollWheelZoom
              className="map-canvas"
            >
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                url={tileUrl}
              />
              <MapController focus={activeFocus} initialTarget={initialTarget} onZoomChange={setZoom} />
              <HeatmapLayer hotspots={visible} enabled={heatmapOn} />
              <ClusteredMarkers
                hotspots={visible}
                zoom={zoom}
                clusterEnabled={clusterOn}
                onSelectHotspot={(h) =>
                  setLocalFocus({
                    latitude: h.latitude,
                    longitude: h.longitude,
                    zoom: Math.max(zoom, 15),
                    ts: Date.now(),
                  })
                }
              />
              <PulseMarkers pulses={mapPulses} />
            </MapContainer>
          )}

          <div className="map-legend" aria-label="Map severity legend">
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--sev-low)" }} />
              Low
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--sev-medium)" }} />
              Medium
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--sev-high)" }} />
              High / Critical
            </span>
            {mapPulses.length > 0 && (
              <span className="legend-item" style={{ color: "var(--accent)" }}>
                ● Live pulse ({mapPulses.length})
              </span>
            )}
          </div>
        </div>

        <aside className="card map-sidebar-list" aria-label="Hotspot list">
          <div className="card-header" style={{ marginBottom: 8 }}>
            <div>
              <h3 className="card-title">Hotspot Detail</h3>
              <span className="card-meta">
                {visible.length} location{visible.length === 1 ? "" : "s"} · {timeRangeDays}d
              </span>
            </div>
          </div>

          {visible.length === 0 ? (
            <EmptyState
              title="No matching hotspots"
              description="Try widening the time window or clearing filters."
            />
          ) : (
            visible.map((h, index) => (
              <button
                key={h.cluster_id}
                type="button"
                className="hotspot-item"
                onClick={() =>
                  setLocalFocus({
                    latitude: h.latitude,
                    longitude: h.longitude,
                    zoom: 16,
                    ts: Date.now(),
                  })
                }
              >
                <div className="feed-meta">
                  <strong className="mono">
                    {index + 1}. {h.latitude.toFixed(5)}, {h.longitude.toFixed(5)}
                  </strong>
                  <small>
                    {h.detection_count} detections · {h.unique_device_count} devices ·{" "}
                    {h.maximum_vibration.toFixed(1)} m/s²
                  </small>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <SeverityBadge severity={h.severity} />
                  <Navigation size={13} color="var(--text-muted)" aria-hidden="true" />
                </div>
              </button>
            ))
          )}
        </aside>
      </div>
    </div>
  );
}
