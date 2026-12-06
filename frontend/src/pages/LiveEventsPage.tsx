import { memo, useMemo, useRef, useState } from "react";
import { MapPin, Pause, Play, Search } from "lucide-react";
import { Card, EmptyState, SeverityBadge, SkeletonTable } from "../components/ui/Primitives";
import { useRealtime } from "../realtime/RealtimeProvider";
import type { LiveEvent } from "../types";

const ROW_HEIGHT = 52;
const VIEWPORT_HEIGHT = 500;
const OVERSCAN = 6;

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const EventRow = memo(function EventRow({
  event,
  isNew,
  onInspectMap,
}: {
  event: LiveEvent;
  isNew: boolean;
  onInspectMap: (ev: LiveEvent) => void;
}) {
  return (
    <div
      className={`virtual-grid-row ${isNew ? "is-new" : ""}`}
      role="row"
    >
      <div className="mono" style={{ fontSize: 12, color: "var(--accent)" }} title={event.event_id}>
        {event.event_id.slice(0, 16)}
      </div>
      <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        <strong>{event.device_id}</strong>{" "}
        {event.is_simulated && <span className="badge sim">SIM</span>}
      </div>
      <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        {event.latitude.toFixed(5)}, {event.longitude.toFixed(5)}
      </div>
      <div className="mono" style={{ fontWeight: 600 }}>
        {event.vibration_magnitude.toFixed(2)} <span className="card-meta">m/s²</span>
      </div>
      <div>
        <SeverityBadge
          severity={event.severity}
          label={event.classification.replaceAll("_", " ")}
        />
      </div>
      <div className="mono" style={{ fontSize: 12 }}>
        {(event.confidence * 100).toFixed(0)}%
      </div>
      <div className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
        {formatTimestamp(event.timestamp)}
      </div>
      <div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => onInspectMap(event)}
          aria-label={`Locate event ${event.event_id} on map`}
        >
          <MapPin size={13} aria-hidden="true" />
          Map
        </button>
      </div>
    </div>
  );
});

export function LiveEventsPage() {
  const {
    events: liveEvents,
    isInitialLoading,
    selectedDeviceId,
    setSelectedDeviceId,
    devices,
    recentEventIds,
    jumpToMap,
  } = useRealtime();

  const [paused, setPaused] = useState(false);
  const [pausedSnapshot, setPausedSnapshot] = useState<LiveEvent[]>([]);
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const togglePause = () => {
    if (!paused) {
      setPausedSnapshot(liveEvents);
      setPaused(true);
    } else {
      setPaused(false);
      setPausedSnapshot([]);
    }
  };

  const activeList = paused ? pausedSnapshot : liveEvents;
  const queuedWhilePaused = useMemo(() => {
    if (!paused || pausedSnapshot.length === 0) return 0;
    const snapIds = new Set(pausedSnapshot.map((e) => e.event_id));
    return liveEvents.filter((e) => !snapIds.has(e.event_id)).length;
  }, [paused, pausedSnapshot, liveEvents]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeList.filter((ev) => {
      if (selectedDeviceId && ev.device_id !== selectedDeviceId) return false;
      if (severityFilter && ev.severity.toLowerCase() !== severityFilter) return false;
      if (classFilter && ev.classification !== classFilter) return false;
      if (q) {
        const hay = `${ev.event_id} ${ev.device_id} ${ev.latitude.toFixed(5)} ${ev.longitude.toFixed(5)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeList, selectedDeviceId, severityFilter, classFilter, search]);

  const totalHeight = filtered.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(filtered.length, startIndex + visibleCount);
  const visibleRows = filtered.slice(startIndex, endIndex);

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Streaming Telemetry · Virtualized</p>
          <h2>Live Events</h2>
          <p className="page-subtitle">
            Every accepted sensor event streams into this table automatically without a refresh.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          {paused && queuedWhilePaused > 0 && (
            <span className="badge sev-medium" role="status">
              +{queuedWhilePaused} new queued
            </span>
          )}
          <button
            type="button"
            className={`btn btn-sm ${paused ? "btn-primary" : "btn-secondary"}`}
            onClick={togglePause}
            aria-pressed={paused}
          >
            {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            {paused ? "Resume stream" : "Pause stream"}
          </button>
        </div>
      </div>

      <Card
        title="Incoming Event Stream"
        meta={`${filtered.length} matching · ${activeList.length} loaded`}
      >
        <div className="table-toolbar">
          <div className="table-filters">
            <div style={{ position: "relative", flex: "1 1 220px", maxWidth: 300 }}>
              <Search
                size={14}
                style={{
                  position: "absolute",
                  left: 10,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--text-muted)",
                }}
                aria-hidden="true"
              />
              <input
                className="input"
                style={{ paddingLeft: 32 }}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setScrollTop(0);
                  if (scrollRef.current) scrollRef.current.scrollTop = 0;
                }}
                placeholder="Search event ID, device, coords…"
                aria-label="Search live events"
              />
            </div>

            <select
              className="select"
              style={{ width: 150 }}
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              aria-label="Filter events by device"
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
              style={{ width: 135 }}
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              aria-label="Filter events by severity"
            >
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>

            <select
              className="select"
              style={{ width: 185 }}
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              aria-label="Filter events by classification"
            >
              <option value="">All classifications</option>
              <option value="possible_pothole">Possible pothole</option>
              <option value="ordinary_vibration">Ordinary vibration</option>
              <option value="duplicate_vibration">Duplicate vibration</option>
              <option value="rejected_gps_accuracy">Rejected GPS</option>
            </select>
          </div>
        </div>

        {isInitialLoading && activeList.length === 0 ? (
          <SkeletonTable rows={8} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No matching events"
            description="Waiting for telemetry matching the active filters."
          />
        ) : (
          <div className="virtual-table-wrap" role="table" aria-label="Live sensor events">
            <div
              ref={scrollRef}
              className="virtual-table-scroll"
              style={{ height: Math.min(VIEWPORT_HEIGHT + 42, totalHeight + 44) }}
              onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            >
              <div className="virtual-grid-header" role="row">
                <div role="columnheader">Event ID</div>
                <div role="columnheader">Device</div>
                <div role="columnheader">Coordinates</div>
                <div role="columnheader">Vibration</div>
                <div role="columnheader">Classification</div>
                <div role="columnheader">Conf.</div>
                <div role="columnheader">Observed</div>
                <div role="columnheader">Action</div>
              </div>

              <div style={{ height: totalHeight, position: "relative" }} role="rowgroup">
                <div style={{ transform: `translateY(${startIndex * ROW_HEIGHT}px)` }}>
                  {visibleRows.map((ev) => (
                    <EventRow
                      key={ev.event_id}
                      event={ev}
                      isNew={!paused && recentEventIds.has(ev.event_id)}
                      onInspectMap={(item) =>
                        jumpToMap({
                          latitude: item.latitude,
                          longitude: item.longitude,
                          clusterId: item.cluster_id ?? undefined,
                          zoom: 16,
                        })
                      }
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
