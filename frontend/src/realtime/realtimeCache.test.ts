import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MessageBatcher,
  QUERY_KEYS,
  applyBatchToQueryClient,
  applyEventToOverview,
  computeReconnectDelay,
  incrementDeviceForEvent,
  mergeEvents,
  upsertDevice,
  upsertHotspot,
} from "./realtimeCache";
import type { Device, Hotspot, LiveEvent, Overview, WSMessageEnvelope } from "../types";

function makeEvent(overrides: Partial<LiveEvent> = {}): LiveEvent {
  return {
    event_id: "evt-1",
    device_id: "DEV-1",
    latitude: 12.9716,
    longitude: 77.5946,
    vibration_magnitude: 6.4,
    classification: "possible_pothole",
    severity: "high",
    confidence: 0.85,
    timestamp: new Date().toISOString(),
    received_at: new Date().toISOString(),
    is_simulated: false,
    ...overrides,
  };
}

describe("computeReconnectDelay", () => {
  it("uses exponential backoff with bounded jitter", () => {
    expect(computeReconnectDelay(0, () => 0)).toBe(1000);
    expect(computeReconnectDelay(0, () => 1)).toBe(1300);
    expect(computeReconnectDelay(2, () => 0)).toBe(4000);
    expect(computeReconnectDelay(10, () => 0)).toBe(30000);
    expect(computeReconnectDelay(10, () => 1)).toBe(39000);
  });
});

describe("mergeEvents", () => {
  it("deduplicates by event_id, sorts newest first, and enforces cap", () => {
    const older = makeEvent({ event_id: "e1", received_at: "2026-12-06T09:00:00Z" });
    const newer = makeEvent({ event_id: "e2", received_at: "2026-12-06T10:00:00Z" });
    const updatedOlder = makeEvent({
      event_id: "e1",
      received_at: "2026-12-06T11:00:00Z",
      severity: "critical",
    });

    const merged = mergeEvents([older], [newer, updatedOlder], 2);
    expect(merged).toHaveLength(2);
    expect(merged[0].event_id).toBe("e1");
    expect(merged[0].severity).toBe("critical");
    expect(merged[1].event_id).toBe("e2");
  });
});

describe("upsertHotspot and upsertDevice", () => {
  it("upserts hotspots sorted by detection_count", () => {
    const h1: Hotspot = {
      cluster_id: "c1",
      latitude: 12.9,
      longitude: 77.5,
      detection_count: 3,
      unique_device_count: 1,
      average_vibration: 5,
      maximum_vibration: 7,
      severity: "medium",
      confidence: 0.7,
      first_detected: "2026-12-06T08:00:00Z",
      last_detected: "2026-12-06T09:00:00Z",
    };
    const h2: Hotspot = { ...h1, cluster_id: "c2", detection_count: 8, severity: "high" };
    const list = upsertHotspot([h1], h2);
    expect(list.map((h) => h.cluster_id)).toEqual(["c2", "c1"]);
  });

  it("preserves total_detections on heartbeat patch and increments on event", () => {
    const initial: Device[] = [
      {
        device_id: "DEV-1",
        status: "offline",
        registered_at: "2026-12-01T00:00:00Z",
        last_communication: null,
        last_successful_upload: null,
        firmware_version: "1.0.0",
        network_registered: false,
        gps_fix: false,
        signal_strength: null,
        total_detections: 12,
        is_simulated: false,
      },
    ];
    const afterHeartbeat = upsertDevice(initial, {
      device_id: "DEV-1",
      status: "online",
      network_registered: true,
      gps_fix: true,
      signal_strength: 22,
      total_detections: undefined,
    });
    expect(afterHeartbeat[0].total_detections).toBe(12);
    expect(afterHeartbeat[0].status).toBe("online");

    const afterEvent = incrementDeviceForEvent(afterHeartbeat, makeEvent({ device_id: "DEV-1" }));
    expect(afterEvent[0].total_detections).toBe(13);
  });
});

describe("applyEventToOverview", () => {
  it("increments totals, today count, and distributions", () => {
    const today = new Date().toISOString().slice(0, 10);
    const overview: Overview = {
      total_detections: 10,
      total_clusters: 2,
      active_devices: 1,
      critical_hotspots: 0,
      today_events: 4,
      system_status: "healthy",
      daily_series: [{ date: today, count: 4 }],
      severity_distribution: [{ severity: "high", count: 2 }],
    };
    const next = applyEventToOverview(overview, makeEvent({ timestamp: `${today}T12:00:00Z` }));
    expect(next?.total_detections).toBe(11);
    expect(next?.today_events).toBe(5);
    expect(next?.daily_series[0].count).toBe(5);
    expect(next?.severity_distribution[0].count).toBe(3);
  });
});

describe("applyBatchToQueryClient", () => {
  it("filters out simulated messages when includeSimulated is false and patches all caches when true", () => {
    const qc = new QueryClient();
    const simEvent = makeEvent({ event_id: "sim-1", is_simulated: true, severity: "critical" });
    const messages: WSMessageEnvelope[] = [
      {
        version: 1,
        type: "event.processed",
        seq: 1,
        timestamp: "2026-12-06T10:00:00Z",
        payload: simEvent,
      },
    ];

    applyBatchToQueryClient(qc, messages, false);
    expect(qc.getQueryData(QUERY_KEYS.events(false))).toBeUndefined();

    applyBatchToQueryClient(qc, messages, true);
    const stored = qc.getQueryData<LiveEvent[]>(QUERY_KEYS.events(true));
    expect(stored).toHaveLength(1);
    expect(stored?.[0].event_id).toBe("sim-1");
  });
});

describe("MessageBatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches multiple messages into a single flush per window", () => {
    const flushed: number[][] = [];
    const batcher = new MessageBatcher<number>(1000, (items) => flushed.push(items));
    batcher.enqueue(1);
    batcher.enqueue(2);
    batcher.enqueue(3);
    expect(flushed).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(flushed).toEqual([[1, 2, 3]]);
    batcher.dispose();
  });
});
