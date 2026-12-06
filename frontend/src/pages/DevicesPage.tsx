import { useMemo, useState } from "react";
import { Cpu, Radio, Satellite, Search } from "lucide-react";
import {
  Card,
  EmptyState,
  SkeletonCard,
  StatusBadge,
} from "../components/ui/Primitives";
import { useRealtime } from "../realtime/RealtimeProvider";

function formatLastSeen(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function SignalBars({ csq }: { csq: number | null }) {
  // SIM7600 AT+CSQ returns 0..31 (99 = unknown)
  const valid = csq !== null && csq >= 0 && csq <= 31;
  const level = !valid ? 0 : csq >= 20 ? 4 : csq >= 14 ? 3 : csq >= 8 ? 2 : 1;
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      <span className="mono">{valid ? `${csq}/31` : "—"}</span>
      <span className="signal-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((bar) => (
          <span
            key={bar}
            className={`signal-bar ${bar <= level ? "lit" : ""}`}
            style={{ height: 3 + bar * 2.5 }}
          />
        ))}
      </span>
    </span>
  );
}

export function DevicesPage() {
  const { devices, isInitialLoading, setSelectedDeviceId, setActivePage } = useRealtime();
  const [statusFilter, setStatusFilter] = useState<"" | "online" | "degraded" | "offline">("");
  const [search, setSearch] = useState("");

  const counts = useMemo(
    () => ({
      all: devices.length,
      online: devices.filter((d) => d.status === "online").length,
      degraded: devices.filter((d) => d.status === "degraded").length,
      offline: devices.filter((d) => d.status === "offline").length,
    }),
    [devices],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((d) => {
      if (statusFilter && d.status !== statusFilter) return false;
      if (q && !d.device_id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [devices, statusFilter, search]);

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Fleet Health · Live</p>
          <h2>Connected Devices</h2>
          <p className="page-subtitle">
            Live heartbeats, cellular registration, GPS fix, and upload recency.
          </p>
        </div>

        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ position: "relative" }}>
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
              style={{ paddingLeft: 32, width: 200 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search device ID…"
              aria-label="Search devices"
            />
          </div>

          <div className="segmented" role="group" aria-label="Filter devices by status">
            {(
              [
                { id: "", label: `All (${counts.all})` },
                { id: "online", label: `Online (${counts.online})` },
                { id: "degraded", label: `Degraded (${counts.degraded})` },
                { id: "offline", label: `Offline (${counts.offline})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id || "all"}
                type="button"
                className={statusFilter === opt.id ? "active" : ""}
                onClick={() => setStatusFilter(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isInitialLoading && devices.length === 0 ? (
        <div className="devices-grid">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState
            title="No devices found"
            description="Register a device in Settings or run the simulator to monitor fleet telemetry."
            action={
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setActivePage("settings")}
              >
                Register device
              </button>
            }
          />
        </Card>
      ) : (
        <div className="devices-grid">
          {visible.map((device) => (
            <article key={device.device_id} className="card device-card">
              <div className="card-header" style={{ marginBottom: 4 }}>
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Cpu size={16} color="var(--accent)" aria-hidden="true" />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {device.device_id}
                    </span>
                    {device.is_simulated && <span className="badge sim">SIM</span>}
                  </h3>
                  <span className="card-meta">FW {device.firmware_version || "unknown"}</span>
                </div>
                <StatusBadge status={device.status} />
              </div>

              <div className="device-metrics">
                <div className="device-metric">
                  <span>Last seen</span>
                  <strong>{formatLastSeen(device.last_communication)}</strong>
                </div>
                <div className="device-metric">
                  <span>Total detections</span>
                  <strong>{device.total_detections.toLocaleString()}</strong>
                </div>
                <div className="device-metric">
                  <span>
                    <Radio size={11} style={{ marginRight: 4, verticalAlign: "middle" }} />
                    Signal (CSQ)
                  </span>
                  <SignalBars csq={device.signal_strength} />
                </div>
                <div className="device-metric">
                  <span>
                    <Satellite size={11} style={{ marginRight: 4, verticalAlign: "middle" }} />
                    GPS &amp; Cellular
                  </span>
                  <strong>
                    {device.gps_fix ? "Fix" : "No fix"} ·{" "}
                    {device.network_registered ? "LTE" : "Offline"}
                  </strong>
                </div>
                <div className="device-metric">
                  <span>Uptime</span>
                  <strong>{formatUptime(device.uptime_seconds)}</strong>
                </div>
                <div className="device-metric" style={{ display: "flex", alignItems: "flex-end", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSelectedDeviceId(device.device_id);
                      setActivePage("live");
                    }}
                  >
                    Filter events
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
