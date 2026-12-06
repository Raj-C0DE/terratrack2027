import { memo, useMemo } from "react";
import { AlertOctagon, Cpu, MapPin, Radar, Zap } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AnimatedNumber } from "../components/ui/AnimatedNumber";
import {
  Card,
  EmptyState,
  SeverityBadge,
  Skeleton,
  SkeletonCard,
  StatusBadge,
  severityColor,
} from "../components/ui/Primitives";
import { useRealtime } from "../realtime/RealtimeProvider";

function MiniSparkline({ values, color }: { values: number[]; color: string }) {
  const points = useMemo(() => {
    const safe = values.length > 1 ? values : [0, values[0] ?? 0];
    const max = Math.max(...safe, 1);
    const min = Math.min(...safe, 0);
    const span = max - min || 1;
    return safe
      .map((v, idx) => {
        const x = (idx / (safe.length - 1)) * 80 + 2;
        const y = 26 - ((v - min) / span) * 22;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [values]);

  return (
    <svg className="kpi-sparkline" viewBox="0 0 84 30" aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

const OverviewCharts = memo(function OverviewCharts({
  dailySeries,
  severityDist,
}: {
  dailySeries: { date: string; count: number }[];
  severityDist: { severity: string; count: number }[];
}) {
  return (
    <div className="grid-2">
      <Card title="Detection rhythm" meta="Last 30 days · live updates">
        <div className="chart-box">
          {dailySeries.length === 0 ? (
            <EmptyState description="Waiting for sensor events to build the daily timeline." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dailySeries}>
                <defs>
                  <linearGradient id="ov-area" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => String(v).slice(5)}
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  width={34}
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--tooltip-bg)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="count"
                  name="Events"
                  stroke="var(--accent)"
                  fill="url(#ov-area)"
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </Card>

      <Card title="Severity breakdown" meta="Classified detections">
        <div className="chart-box">
          {severityDist.length === 0 ? (
            <EmptyState description="No classified events yet." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={severityDist}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis
                  dataKey="severity"
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  width={34}
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--tooltip-bg)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="count" name="Events" radius={[6, 6, 0, 0]} isAnimationActive={false}>
                  {severityDist.map((entry) => (
                    <Cell key={entry.severity} fill={severityColor(entry.severity)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </Card>
    </div>
  );
});

export function OverviewPage() {
  const {
    overview,
    hotspots,
    devices,
    events,
    isInitialLoading,
    selectedDeviceId,
    recentEventIds,
    jumpToMap,
    setActivePage,
  } = useRealtime();

  const dailyValues = useMemo(
    () => (overview?.daily_series ?? []).slice(-12).map((d) => d.count),
    [overview?.daily_series],
  );

  const filteredEvents = useMemo(
    () =>
      selectedDeviceId
        ? events.filter((e) => e.device_id === selectedDeviceId)
        : events,
    [events, selectedDeviceId],
  );

  const highAlerts = useMemo(
    () =>
      filteredEvents
        .filter((e) => e.severity === "high" || e.severity === "critical")
        .slice(0, 6),
    [filteredEvents],
  );

  const deviceSummary = useMemo(() => {
    const online = devices.filter((d) => d.status === "online").length;
    const degraded = devices.filter((d) => d.status === "degraded").length;
    const offline = devices.filter((d) => d.status === "offline").length;
    return { online, degraded, offline };
  }, [devices]);

  if (isInitialLoading && !overview) {
    return (
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <div className="kpi-grid">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
        <div className="grid-2">
          <div className="card">
            <Skeleton height={280} />
          </div>
          <div className="card">
            <Skeleton height={280} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Field Picture · Live</p>
          <h2>Network Operations Overview</h2>
          <p className="page-subtitle">
            Real-time telemetry across connected vehicles, clusters, and severity alerts.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setActivePage("map")}
        >
          <MapPin size={14} aria-hidden="true" />
          Open Pothole Map
        </button>
      </div>

      <section className="kpi-grid" aria-label="Key metrics">
        <article className="card kpi-card">
          <div className="kpi-card-top">
            <span>Total Detections</span>
            <Radar size={16} color="var(--accent)" aria-hidden="true" />
          </div>
          <div className="kpi-main">
            <AnimatedNumber value={overview?.total_detections} />
            <MiniSparkline values={dailyValues} color="var(--accent)" />
          </div>
          <span className="kpi-foot">All recorded sensor events</span>
        </article>

        <article className="card kpi-card">
          <div className="kpi-card-top">
            <span>Today&apos;s Events</span>
            <Zap size={16} color="var(--sev-medium)" aria-hidden="true" />
          </div>
          <div className="kpi-main">
            <AnimatedNumber value={overview?.today_events} />
            <MiniSparkline values={dailyValues.slice(-7)} color="var(--sev-medium)" />
          </div>
          <span className="kpi-foot">UTC observation window</span>
        </article>

        <article className="card kpi-card">
          <div className="kpi-card-top">
            <span>Active Clusters</span>
            <MapPin size={16} color="var(--accent)" aria-hidden="true" />
          </div>
          <div className="kpi-main">
            <AnimatedNumber value={overview?.total_clusters ?? hotspots.length} />
            <MiniSparkline
              values={hotspots.slice(0, 8).map((h) => h.detection_count)}
              color="var(--accent)"
            />
          </div>
          <span className="kpi-foot">PostGIS spatial groupings</span>
        </article>

        <article className="card kpi-card">
          <div className="kpi-card-top">
            <span>Critical Hotspots</span>
            <AlertOctagon size={16} color="var(--sev-high)" aria-hidden="true" />
          </div>
          <div className="kpi-main">
            <AnimatedNumber value={overview?.critical_hotspots} />
            <MiniSparkline
              values={hotspots.slice(0, 8).map((h) => Math.round(h.maximum_vibration))}
              color="var(--sev-high)"
            />
          </div>
          <span className="kpi-foot">High-priority field inspection</span>
        </article>
      </section>

      <OverviewCharts
        dailySeries={overview?.daily_series ?? []}
        severityDist={overview?.severity_distribution ?? []}
      />

      <div className="grid-3">
        <Card
          title="Live Activity Feed"
          meta={`${filteredEvents.length} buffered`}
          action={
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setActivePage("live")}
            >
              View all
            </button>
          }
        >
          {filteredEvents.length === 0 ? (
            <EmptyState description="Waiting for incoming sensor events." />
          ) : (
            <div className="feed-list">
              {filteredEvents.slice(0, 8).map((ev) => (
                <div
                  key={ev.event_id}
                  className={`feed-row ${recentEventIds.has(ev.event_id) ? "is-new" : ""}`}
                >
                  <div className="feed-meta">
                    <strong>
                      {ev.device_id}{" "}
                      {ev.is_simulated && <span className="badge sim">SIM</span>}
                    </strong>
                    <small>
                      {ev.vibration_magnitude.toFixed(2)} m/s² · {ev.latitude.toFixed(4)},{" "}
                      {ev.longitude.toFixed(4)}
                    </small>
                  </div>
                  <SeverityBadge severity={ev.severity} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Device Health Summary"
          meta={`${devices.length} registered`}
          action={
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setActivePage("devices")}
            >
              Fleet
            </button>
          }
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 12 }}>
            <div className="feed-row" style={{ flexDirection: "column", alignItems: "flex-start" }}>
              <span className="card-meta">Online</span>
              <strong className="mono" style={{ fontSize: "var(--text-lg)", color: "var(--sev-low)" }}>
                {deviceSummary.online}
              </strong>
            </div>
            <div className="feed-row" style={{ flexDirection: "column", alignItems: "flex-start" }}>
              <span className="card-meta">Degraded</span>
              <strong className="mono" style={{ fontSize: "var(--text-lg)", color: "var(--sev-medium)" }}>
                {deviceSummary.degraded}
              </strong>
            </div>
            <div className="feed-row" style={{ flexDirection: "column", alignItems: "flex-start" }}>
              <span className="card-meta">Offline</span>
              <strong className="mono" style={{ fontSize: "var(--text-lg)", color: "var(--sev-high)" }}>
                {deviceSummary.offline}
              </strong>
            </div>
          </div>
          {devices.length === 0 ? (
            <EmptyState description="No devices registered yet." />
          ) : (
            <div className="feed-list" style={{ maxHeight: 220 }}>
              {devices.slice(0, 6).map((d) => (
                <div key={d.device_id} className="feed-row">
                  <div className="feed-meta">
                    <strong>
                      <Cpu size={12} style={{ marginRight: 6, verticalAlign: "middle" }} />
                      {d.device_id}
                    </strong>
                    <small>
                      {d.gps_fix ? "GPS fix" : "No GPS"} · {d.total_detections} events
                    </small>
                  </div>
                  <StatusBadge status={d.status} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="High-Severity Alerts" meta="Recent high & critical">
          {highAlerts.length === 0 ? (
            <EmptyState
              title="No recent high-severity alerts"
              description="High and critical road anomalies will appear here automatically."
            />
          ) : (
            <div className="feed-list">
              {highAlerts.map((alert) => (
                <div key={alert.event_id} className="feed-row">
                  <div className="feed-meta">
                    <strong>
                      {alert.latitude.toFixed(5)}, {alert.longitude.toFixed(5)}
                    </strong>
                    <small>
                      {alert.device_id} · {alert.vibration_magnitude.toFixed(2)} m/s²
                    </small>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <SeverityBadge severity={alert.severity} />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        jumpToMap({
                          latitude: alert.latitude,
                          longitude: alert.longitude,
                          clusterId: alert.cluster_id ?? undefined,
                          zoom: 16,
                        })
                      }
                      aria-label={`Inspect alert at ${alert.latitude.toFixed(4)}, ${alert.longitude.toFixed(4)} on map`}
                    >
                      Map
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
