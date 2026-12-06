export type ConnectionStatus = "live" | "reconnecting" | "offline";

export type PageId =
  | "overview"
  | "live"
  | "map"
  | "analytics"
  | "devices"
  | "reports"
  | "settings";

export type Severity = "low" | "medium" | "high" | "critical";

export type Device = {
  device_id: string;
  status: "online" | "offline" | "degraded";
  registered_at: string;
  last_communication: string | null;
  last_successful_upload: string | null;
  firmware_version: string | null;
  network_registered: boolean;
  gps_fix: boolean;
  signal_strength: number | null;
  uptime_seconds?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  total_detections: number;
  is_simulated: boolean;
};

export type Hotspot = {
  cluster_id: string;
  latitude: number;
  longitude: number;
  detection_count: number;
  unique_device_count: number;
  average_vibration: number;
  maximum_vibration: number;
  severity: string;
  confidence: number;
  first_detected: string;
  last_detected: string;
  is_simulated?: boolean;
};

export type Overview = {
  total_detections: number;
  total_clusters: number;
  active_devices: number;
  critical_hotspots: number;
  today_events: number;
  system_status: "healthy" | "degraded" | "unavailable" | string;
  daily_series: { date: string; count: number }[];
  severity_distribution: { severity: string; count: number }[];
};

export type LiveEvent = {
  event_id: string;
  device_id: string;
  latitude: number;
  longitude: number;
  vibration_magnitude: number;
  classification: string;
  severity: string;
  confidence: number;
  processing_status?: string;
  cluster_id?: string | null;
  timestamp: string;
  received_at: string;
  is_simulated: boolean;
};

export type Report = {
  id: string;
  period_type: "daily" | "weekly" | "monthly" | string;
  period_start: string;
  period_end: string;
  total_events: number;
  total_valid_events: number;
  total_clusters: number;
  generated_at: string;
  metrics: {
    top_hotspots?: Hotspot[];
    comparison?: { event_change: number; event_change_percent: number | null };
    [key: string]: unknown;
  };
};

export type Settings = {
  event_threshold_mps2: number;
  max_gps_accuracy_meters: number;
  cluster_radius_meters: number;
  min_unique_device_confirmations: number;
  event_cooldown_seconds: number;
  report_time: string;
  report_timezone: string;
  data_retention_days: number;
  simulation_mode_enabled: boolean;
};

export type TrendSeries = {
  period: string;
  series: { label: string; count: number }[];
};

export type LiveSyncPayload = {
  server_time: string;
  seq: number;
  events: LiveEvent[];
  hotspots: Hotspot[];
  devices: Device[];
  overview: Overview;
  reports: Report[];
};

export type WSMessageType =
  | "system.hello"
  | "system.pong"
  | "event.created"
  | "event.processed"
  | "cluster.created"
  | "cluster.updated"
  | "device.updated"
  | "device.heartbeat"
  | "report.status"
  | "analytics.updated"
  | "settings.updated";

export type WSReportStatusPayload = {
  status: "generating" | "completed" | "failed";
  period_type: string;
  period_start?: string | null;
  period_end?: string | null;
  report?: Report | null;
  error?: string | null;
};

export type WSHelloSnapshot = {
  include_simulated: boolean;
  overview: Overview;
  devices: Device[];
  hotspots: Hotspot[];
  recent_events: LiveEvent[];
  reports: Report[];
  settings: Settings;
};

export type WSMessageEnvelope<T = Record<string, unknown>> = {
  version: number;
  type: WSMessageType;
  seq: number;
  timestamp: string;
  payload: T;
};

export type ReportJobState = {
  status: "idle" | "generating" | "completed" | "failed";
  periodType?: string;
  error?: string;
  updatedAt?: string;
};

export type ToastItem = {
  id: string;
  title: string;
  message: string;
  severity: "info" | "success" | "warning" | "error";
  actionLabel?: string;
  onAction?: () => void;
};
