import type { QueryClient } from "@tanstack/react-query";
import type {
  Device,
  Hotspot,
  LiveEvent,
  LiveSyncPayload,
  Overview,
  Report,
  Settings,
  WSHelloSnapshot,
  WSMessageEnvelope,
  WSReportStatusPayload,
} from "../types";

export const QUERY_KEYS = {
  overview: (includeSimulated: boolean) => ["overview", includeSimulated] as const,
  hotspots: (includeSimulated: boolean) => ["hotspots", includeSimulated] as const,
  devices: (includeSimulated: boolean) => ["devices", includeSimulated] as const,
  events: (includeSimulated: boolean) => ["events", includeSimulated] as const,
  reports: (periodType: string) => ["reports", periodType] as const,
  trends: (period: string, days: number, includeSimulated: boolean) =>
    ["trends", period, days, includeSimulated] as const,
  settings: () => ["settings"] as const,
};

export function computeReconnectDelay(
  attempt: number,
  randomFn: () => number = Math.random,
): number {
  const baseMs = 1000;
  const maxMs = 30000;
  const clampedAttempt = Math.max(0, Math.min(attempt, 10));
  const exp = Math.min(maxMs, baseMs * 2 ** clampedAttempt);
  const jitter = exp * 0.3 * Math.max(0, Math.min(1, randomFn()));
  return Math.round(exp + jitter);
}

function eventSortTime(event: LiveEvent): number {
  return Date.parse(event.received_at || event.timestamp || "") || 0;
}

export function mergeEvents(
  existing: LiveEvent[] | undefined,
  incoming: LiveEvent[],
  maxItems = 500,
): LiveEvent[] {
  const map = new Map<string, LiveEvent>();
  for (const item of existing ?? []) {
    map.set(item.event_id, item);
  }
  for (const item of incoming) {
    map.set(item.event_id, item);
  }
  return Array.from(map.values())
    .sort((a, b) => eventSortTime(b) - eventSortTime(a))
    .slice(0, maxItems);
}

export function upsertHotspot(
  existing: Hotspot[] | undefined,
  incoming: Hotspot,
): Hotspot[] {
  const list = [...(existing ?? [])];
  const idx = list.findIndex((item) => item.cluster_id === incoming.cluster_id);
  if (idx >= 0) {
    list[idx] = incoming;
  } else {
    list.push(incoming);
  }
  return list.sort((a, b) => b.detection_count - a.detection_count);
}

export function mergeHotspots(
  existing: Hotspot[] | undefined,
  incoming: Hotspot[],
): Hotspot[] {
  const map = new Map<string, Hotspot>();
  for (const item of existing ?? []) {
    map.set(item.cluster_id, item);
  }
  for (const item of incoming) {
    map.set(item.cluster_id, item);
  }
  return Array.from(map.values()).sort((a, b) => b.detection_count - a.detection_count);
}

export type PartialDevicePatch = Partial<Device> & { device_id: string };

export function upsertDevice(
  existing: Device[] | undefined,
  patch: PartialDevicePatch,
): Device[] {
  const list = [...(existing ?? [])];
  const idx = list.findIndex((item) => item.device_id === patch.device_id);
  if (idx >= 0) {
    const prev = list[idx];
    list[idx] = {
      ...prev,
      ...patch,
      registered_at: patch.registered_at ?? prev.registered_at,
      total_detections:
        patch.total_detections !== null && patch.total_detections !== undefined
          ? patch.total_detections
          : prev.total_detections,
    };
  } else {
    list.push({
      device_id: patch.device_id,
      status: patch.status ?? "offline",
      registered_at: patch.registered_at ?? new Date().toISOString(),
      last_communication: patch.last_communication ?? null,
      last_successful_upload: patch.last_successful_upload ?? null,
      firmware_version: patch.firmware_version ?? null,
      network_registered: patch.network_registered ?? false,
      gps_fix: patch.gps_fix ?? false,
      signal_strength: patch.signal_strength ?? null,
      uptime_seconds: patch.uptime_seconds ?? null,
      latitude: patch.latitude ?? null,
      longitude: patch.longitude ?? null,
      total_detections: patch.total_detections ?? 0,
      is_simulated: patch.is_simulated ?? false,
    });
  }
  return list.sort((a, b) => a.device_id.localeCompare(b.device_id));
}

export function incrementDeviceForEvent(
  existing: Device[] | undefined,
  event: LiveEvent,
): Device[] {
  const list = [...(existing ?? [])];
  const idx = list.findIndex((item) => item.device_id === event.device_id);
  if (idx < 0) return list;
  const prev = list[idx];
  const timestamp = event.received_at || event.timestamp;
  list[idx] = {
    ...prev,
    status: "online",
    last_communication: timestamp,
    last_successful_upload: timestamp,
    latitude: event.latitude,
    longitude: event.longitude,
    total_detections: prev.total_detections + 1,
  };
  return list;
}

export function applyEventToOverview(
  existing: Overview | undefined,
  event: LiveEvent,
): Overview | undefined {
  if (!existing) return existing;
  const todayIso = new Date().toISOString().slice(0, 10);
  const eventDay = (event.timestamp || event.received_at || "").slice(0, 10);
  const isToday = eventDay === todayIso;

  const dailySeries = [...existing.daily_series];
  if (eventDay) {
    const dayIdx = dailySeries.findIndex((item) => item.date === eventDay);
    if (dayIdx >= 0) {
      dailySeries[dayIdx] = { ...dailySeries[dayIdx], count: dailySeries[dayIdx].count + 1 };
    } else {
      dailySeries.push({ date: eventDay, count: 1 });
      dailySeries.sort((a, b) => a.date.localeCompare(b.date));
    }
  }

  const severityDistribution = [...existing.severity_distribution];
  const sevIdx = severityDistribution.findIndex((item) => item.severity === event.severity);
  if (sevIdx >= 0) {
    severityDistribution[sevIdx] = {
      ...severityDistribution[sevIdx],
      count: severityDistribution[sevIdx].count + 1,
    };
  } else {
    severityDistribution.push({ severity: event.severity, count: 1 });
  }

  return {
    ...existing,
    total_detections: existing.total_detections + 1,
    today_events: isToday ? existing.today_events + 1 : existing.today_events,
    daily_series: dailySeries,
    severity_distribution: severityDistribution,
  };
}

export function upsertReport(existing: Report[] | undefined, report: Report): Report[] {
  const list = [...(existing ?? [])];
  const idx = list.findIndex((item) => item.id === report.id);
  if (idx >= 0) {
    list[idx] = report;
  } else {
    list.unshift(report);
  }
  return list.sort((a, b) => Date.parse(b.period_start) - Date.parse(a.period_start));
}

export function applySnapshotToQueryClient(
  queryClient: QueryClient,
  snapshot: WSHelloSnapshot,
): void {
  const sim = Boolean(snapshot.include_simulated);
  queryClient.setQueryData(QUERY_KEYS.overview(sim), snapshot.overview);
  queryClient.setQueryData(QUERY_KEYS.devices(sim), snapshot.devices);
  queryClient.setQueryData(QUERY_KEYS.hotspots(sim), snapshot.hotspots);
  queryClient.setQueryData(QUERY_KEYS.events(sim), snapshot.recent_events);
  queryClient.setQueryData(QUERY_KEYS.settings(), snapshot.settings);

  for (const periodType of ["daily", "weekly", "monthly"] as const) {
    const filtered = snapshot.reports.filter((item) => item.period_type === periodType);
    if (filtered.length > 0) {
      queryClient.setQueryData(QUERY_KEYS.reports(periodType), filtered);
    }
  }
}

export function applySyncToQueryClient(
  queryClient: QueryClient,
  sync: LiveSyncPayload,
  includeSimulated: boolean,
  isIncremental: boolean,
): void {
  queryClient.setQueryData(QUERY_KEYS.overview(includeSimulated), sync.overview);
  queryClient.setQueryData(QUERY_KEYS.devices(includeSimulated), sync.devices);

  if (isIncremental) {
    if (sync.events.length > 0) {
      queryClient.setQueryData<LiveEvent[]>(QUERY_KEYS.events(includeSimulated), (prev) =>
        mergeEvents(prev, sync.events),
      );
    }
    if (sync.hotspots.length > 0) {
      queryClient.setQueryData<Hotspot[]>(QUERY_KEYS.hotspots(includeSimulated), (prev) =>
        mergeHotspots(prev, sync.hotspots),
      );
    }
  } else {
    queryClient.setQueryData(QUERY_KEYS.events(includeSimulated), sync.events);
    queryClient.setQueryData(QUERY_KEYS.hotspots(includeSimulated), sync.hotspots);
  }

  for (const periodType of ["daily", "weekly", "monthly"] as const) {
    const matching = sync.reports.filter((item) => item.period_type === periodType);
    if (matching.length > 0) {
      queryClient.setQueryData<Report[]>(QUERY_KEYS.reports(periodType), (prev) => {
        let next = prev ?? [];
        for (const report of matching) {
          next = upsertReport(next, report);
        }
        return next;
      });
    }
  }
  void queryClient.invalidateQueries({ queryKey: ["trends"] });
}

export type BatchSideEffects = {
  newEvents: LiveEvent[];
  updatedClusterIds: string[];
  reportStatuses: WSReportStatusPayload[];
};

export function applyBatchToQueryClient(
  queryClient: QueryClient,
  messages: WSMessageEnvelope[],
  includeSimulated: boolean,
): BatchSideEffects {
  const newEvents: LiveEvent[] = [];
  const updatedClusterIds = new Set<string>();
  const reportStatuses: WSReportStatusPayload[] = [];
  let sawAnalyticsChange = false;

  const incomingEvents: LiveEvent[] = [];
  const incomingClusters: Hotspot[] = [];
  const incomingDevices: PartialDevicePatch[] = [];
  let latestOverview: { sim: boolean; overview: Overview } | null = null;
  let latestSettings: Settings | null = null;

  for (const msg of messages) {
    const payload = msg.payload as Record<string, unknown>;
    switch (msg.type) {
      case "event.created":
      case "event.processed": {
        const event = payload as unknown as LiveEvent;
        if (!includeSimulated && event.is_simulated) break;
        incomingEvents.push(event);
        newEvents.push(event);
        sawAnalyticsChange = true;
        break;
      }
      case "cluster.created":
      case "cluster.updated": {
        const cluster = payload as unknown as Hotspot;
        if (!includeSimulated && cluster.is_simulated) break;
        incomingClusters.push(cluster);
        updatedClusterIds.add(cluster.cluster_id);
        sawAnalyticsChange = true;
        break;
      }
      case "device.updated":
      case "device.heartbeat": {
        const dev = payload as unknown as PartialDevicePatch;
        if (!includeSimulated && dev.is_simulated) break;
        incomingDevices.push(dev);
        break;
      }
      case "analytics.updated": {
        const sim = Boolean(payload.include_simulated);
        if (sim === includeSimulated && payload.overview) {
          latestOverview = { sim, overview: payload.overview as Overview };
        }
        sawAnalyticsChange = true;
        break;
      }
      case "report.status": {
        const reportStatus = payload as unknown as WSReportStatusPayload;
        reportStatuses.push(reportStatus);
        if (reportStatus.status === "completed" && reportStatus.report) {
          const report = reportStatus.report;
          queryClient.setQueryData<Report[]>(QUERY_KEYS.reports(report.period_type), (prev) =>
            upsertReport(prev, report),
          );
        }
        break;
      }
      case "settings.updated": {
        latestSettings = payload as unknown as Settings;
        break;
      }
      default:
        break;
    }
  }

  if (incomingEvents.length > 0) {
    queryClient.setQueryData<LiveEvent[]>(QUERY_KEYS.events(includeSimulated), (prev) =>
      mergeEvents(prev, incomingEvents),
    );
    queryClient.setQueryData<Device[]>(QUERY_KEYS.devices(includeSimulated), (prev) => {
      let next = prev;
      for (const ev of incomingEvents) {
        next = incrementDeviceForEvent(next, ev);
      }
      return next ?? [];
    });
    if (!latestOverview) {
      queryClient.setQueryData<Overview | undefined>(QUERY_KEYS.overview(includeSimulated), (prev) => {
        let next = prev;
        for (const ev of incomingEvents) {
          next = applyEventToOverview(next, ev);
        }
        return next;
      });
    }
  }

  if (incomingClusters.length > 0) {
    queryClient.setQueryData<Hotspot[]>(QUERY_KEYS.hotspots(includeSimulated), (prev) =>
      mergeHotspots(prev, incomingClusters),
    );
  }

  if (incomingDevices.length > 0) {
    queryClient.setQueryData<Device[]>(QUERY_KEYS.devices(includeSimulated), (prev) => {
      let next = prev ?? [];
      for (const dev of incomingDevices) {
        next = upsertDevice(next, dev);
      }
      return next;
    });
  }

  if (latestOverview) {
    queryClient.setQueryData(QUERY_KEYS.overview(latestOverview.sim), latestOverview.overview);
  }

  if (latestSettings) {
    queryClient.setQueryData(QUERY_KEYS.settings(), latestSettings);
  }

  if (sawAnalyticsChange) {
    void queryClient.invalidateQueries({ queryKey: ["trends"] });
  }

  return {
    newEvents,
    updatedClusterIds: Array.from(updatedClusterIds),
    reportStatuses,
  };
}

export class MessageBatcher<T> {
  private buffer: T[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly intervalMs: number;
  private readonly onFlush: (items: T[]) => void;

  constructor(intervalMs: number, onFlush: (items: T[]) => void) {
    this.intervalMs = intervalMs;
    this.onFlush = onFlush;
  }

  enqueue(item: T): void {
    this.buffer.push(item);
    if (this.timer === null) {
      this.timer = setTimeout(() => this.flush(), this.intervalMs);
    }
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    this.onFlush(batch);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.buffer = [];
  }
}
