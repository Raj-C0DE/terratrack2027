import { memo, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { api } from "../api";
import {
  Card,
  EmptyState,
  ErrorState,
  SeverityBadge,
  Skeleton,
  severityColor,
} from "../components/ui/Primitives";
import { QUERY_KEYS } from "../realtime/realtimeCache";
import { useRealtime } from "../realtime/RealtimeProvider";

type Granularity = "hourly" | "daily" | "weekly" | "monthly" | "device";

const AnalyticsCharts = memo(function AnalyticsCharts({
  period,
  series,
  severityDistribution,
}: {
  period: Granularity;
  series: { label: string; count: number }[];
  severityDistribution: { severity: string; count: number }[];
}) {
  const formattedSeries = useMemo(
    () =>
      series.map((entry) => ({
        ...entry,
        shortLabel: period === "device" ? entry.label : entry.label.slice(5, 16).replace("T", " "),
      })),
    [series, period],
  );

  return (
    <div className="grid-2">
      <Card
        title={period === "device" ? "Detections by device" : `${period[0].toUpperCase()}${period.slice(1)} trend`}
        meta="Live synchronized time series"
      >
        <div className="chart-box">
          {formattedSeries.length === 0 ? (
            <EmptyState description="No telemetry recorded in the selected window." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {period === "device" ? (
                <BarChart data={formattedSeries}>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis dataKey="shortLabel" stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} width={36} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--tooltip-bg)",
                      border: "1px solid var(--border-strong)",
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="count" name="Events" fill="var(--accent)" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                </BarChart>
              ) : (
                <AreaChart data={formattedSeries}>
                  <defs>
                    <linearGradient id="an-area" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis dataKey="shortLabel" stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} width={36} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--tooltip-bg)",
                      border: "1px solid var(--border-strong)",
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area
                    type="monotone"
                    dataKey="count"
                    name="Detections"
                    stroke="var(--accent)"
                    fill="url(#an-area)"
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              )}
            </ResponsiveContainer>
          )}
        </div>
      </Card>

      <Card title="Severity distribution" meta="All processed events">
        <div className="chart-box">
          {severityDistribution.length === 0 ? (
            <EmptyState description="No severity data available." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={severityDistribution}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="severity" stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} stroke="var(--chart-axis)" fontSize={11} tickLine={false} axisLine={false} width={36} />
                <Tooltip
                  contentStyle={{
                    background: "var(--tooltip-bg)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="count" name="Count" radius={[6, 6, 0, 0]} isAnimationActive={false}>
                  {severityDistribution.map((entry) => (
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

export function AnalyticsPage() {
  const { overview, hotspots, includeSimulated, timeRangeDays, setTimeRangeDays, jumpToMap } =
    useRealtime();
  const [period, setPeriod] = useState<Granularity>("daily");

  const trendQuery = useQuery({
    queryKey: QUERY_KEYS.trends(period, timeRangeDays, includeSimulated),
    queryFn: () => api.trends(period, timeRangeDays, includeSimulated),
    staleTime: 15_000,
  });

  const topLocations = useMemo(() => hotspots.slice(0, 10), [hotspots]);

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Pattern Recognition · Live</p>
          <h2>Analytics &amp; Trends</h2>
          <p className="page-subtitle">
            Understand how road anomalies evolve across time windows and fleet devices.
          </p>
        </div>

        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
          <div className="segmented" role="group" aria-label="Time range">
            {[
              { label: "24h", days: 1 },
              { label: "7d", days: 7 },
              { label: "30d", days: 30 },
              { label: "90d", days: 90 },
              { label: "1y", days: 365 },
            ].map((opt) => (
              <button
                key={opt.days}
                type="button"
                className={timeRangeDays === opt.days ? "active" : ""}
                onClick={() => setTimeRangeDays(opt.days)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="segmented" role="group" aria-label="Chart granularity">
            {(["hourly", "daily", "weekly", "monthly", "device"] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={period === item ? "active" : ""}
                onClick={() => setPeriod(item)}
              >
                {item === "device" ? "By device" : item[0].toUpperCase() + item.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {trendQuery.isLoading ? (
        <div className="grid-2">
          <div className="card">
            <Skeleton height={280} />
          </div>
          <div className="card">
            <Skeleton height={280} />
          </div>
        </div>
      ) : trendQuery.isError ? (
        <Card>
          <ErrorState
            message={
              trendQuery.error instanceof Error
                ? trendQuery.error.message
                : "Unable to load analytics trends"
            }
            onRetry={() => void trendQuery.refetch()}
          />
        </Card>
      ) : (
        <AnalyticsCharts
          period={period}
          series={trendQuery.data?.series ?? []}
          severityDistribution={overview?.severity_distribution ?? []}
        />
      )}

      <Card title="Most Problematic Locations" meta={`Top ${topLocations.length} clusters`}>
        {topLocations.length === 0 ? (
          <EmptyState description="No hotspot clusters have been generated yet." />
        ) : (
          <div className="data-table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Coordinates</th>
                  <th className="num">Detections</th>
                  <th className="num">Unique Devices</th>
                  <th className="num">Avg / Peak (m/s²)</th>
                  <th>Severity</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {topLocations.map((h, index) => (
                  <tr key={h.cluster_id}>
                    <td className="num">#{String(index + 1).padStart(2, "0")}</td>
                    <td className="mono">
                      {h.latitude.toFixed(5)}, {h.longitude.toFixed(5)}
                    </td>
                    <td className="num">{h.detection_count}</td>
                    <td className="num">{h.unique_device_count}</td>
                    <td className="num">
                      {h.average_vibration.toFixed(1)} / {h.maximum_vibration.toFixed(1)}
                    </td>
                    <td>
                      <SeverityBadge severity={h.severity} />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          jumpToMap({
                            latitude: h.latitude,
                            longitude: h.longitude,
                            clusterId: h.cluster_id,
                            zoom: 16,
                          })
                        }
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
