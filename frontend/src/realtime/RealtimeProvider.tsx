import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, token, websocketUrl } from "../api";
import type {
  ConnectionStatus,
  Device,
  Hotspot,
  LiveEvent,
  Overview,
  PageId,
  ReportJobState,
  Settings,
  ToastItem,
  WSHelloSnapshot,
  WSMessageEnvelope,
} from "../types";
import {
  MessageBatcher,
  QUERY_KEYS,
  applyBatchToQueryClient,
  applySnapshotToQueryClient,
  applySyncToQueryClient,
  computeReconnectDelay,
} from "./realtimeCache";

export type MapPulse = {
  id: string;
  latitude: number;
  longitude: number;
  severity: string;
  clusterId?: string | null;
  createdAt: number;
};

export type FocusLocation = {
  latitude: number;
  longitude: number;
  clusterId?: string;
  zoom?: number;
  ts: number;
};

type RealtimeContextValue = {
  connectionStatus: ConnectionStatus;
  lastUpdated: string | null;
  reconnectAttempt: number;
  reconnectNow: () => void;
  includeSimulated: boolean;
  setIncludeSimulated: (next: boolean) => void;
  selectedDeviceId: string;
  setSelectedDeviceId: (deviceId: string) => void;
  timeRangeDays: number;
  setTimeRangeDays: (days: number) => void;
  overview: Overview | undefined;
  hotspots: Hotspot[];
  devices: Device[];
  events: LiveEvent[];
  settings: Settings | undefined;
  isInitialLoading: boolean;
  globalError: string | null;
  clearGlobalError: () => void;
  recentEventIds: ReadonlySet<string>;
  mapPulses: MapPulse[];
  reportJob: ReportJobState;
  toasts: ToastItem[];
  addToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
  focusLocation: FocusLocation | null;
  jumpToMap: (loc: { latitude: number; longitude: number; clusterId?: string; zoom?: number }) => void;
  activePage: PageId;
  setActivePage: (page: PageId) => void;
};

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

const POLL_FALLBACK_MS = 12000;
const HEARTBEAT_INTERVAL_MS = 25000;
const HEARTBEAT_TIMEOUT_MS = 10000;
const BATCH_WINDOW_MS = 1000;

export function RealtimeProvider({
  signedIn,
  onSignedOut,
  children,
}: {
  signedIn: boolean;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();

  const [activePage, setActivePage] = useState<PageId>("overview");
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("reconnecting");
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [includeSimulated, setIncludeSimulatedState] = useState<boolean>(() => {
    return localStorage.getItem("terratrack_include_sim") === "true";
  });
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [timeRangeDays, setTimeRangeDays] = useState(30);

  const [recentEventIds, setRecentEventIds] = useState<Set<string>>(() => new Set());
  const [mapPulses, setMapPulses] = useState<MapPulse[]>([]);
  const [reportJob, setReportJob] = useState<ReportJobState>({ status: "idle" });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [focusLocation, setFocusLocation] = useState<FocusLocation | null>(null);

  const lastSeqRef = useRef<number | null>(null);
  const lastEventAtRef = useRef<string | null>(null);
  const wasDisconnectedRef = useRef(false);
  const manualTriggerRef = useRef<(() => void) | null>(null);
  const includeSimRef = useRef(includeSimulated);
  includeSimRef.current = includeSimulated;

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const addToast = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [{ ...toast, id }, ...prev].slice(0, 5));
      window.setTimeout(() => {
        dismissToast(id);
      }, 6500);
    },
    [dismissToast],
  );

  const setIncludeSimulated = useCallback((next: boolean) => {
    setIncludeSimulatedState(next);
    localStorage.setItem("terratrack_include_sim", next ? "true" : "false");
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel("terratrack-ui");
        bc.postMessage({ type: "sim-toggle", value: next });
        bc.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }
  }, []);

  const jumpToMap = useCallback(
    (loc: { latitude: number; longitude: number; clusterId?: string; zoom?: number }) => {
      setFocusLocation({ ...loc, ts: Date.now() });
      setActivePage("map");
    },
    [],
  );

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel("terratrack-ui");
    bc.onmessage = (event) => {
      if (event.data?.type === "sim-toggle") {
        setIncludeSimulatedState(Boolean(event.data.value));
      } else if (event.data?.type === "logout") {
        onSignedOut();
      }
    };
    return () => bc.close();
  }, [onSignedOut]);

  const settingsQuery = useQuery({
    queryKey: QUERY_KEYS.settings(),
    queryFn: () => api.settings(),
    enabled: signedIn,
    staleTime: 60_000,
  });

  // If simulation mode is disabled in backend settings, clamp includeSimulated off cleanly.
  useEffect(() => {
    if (
      settingsQuery.data &&
      !settingsQuery.data.simulation_mode_enabled &&
      includeSimulated
    ) {
      setIncludeSimulatedState(false);
      localStorage.setItem("terratrack_include_sim", "false");
    }
  }, [settingsQuery.data, includeSimulated]);

  const overviewQuery = useQuery({
    queryKey: QUERY_KEYS.overview(includeSimulated),
    queryFn: () => api.overview(includeSimulated),
    enabled: signedIn,
    staleTime: 30_000,
  });

  const hotspotsQuery = useQuery({
    queryKey: QUERY_KEYS.hotspots(includeSimulated),
    queryFn: () => api.hotspots(30, "", "", includeSimulated),
    enabled: signedIn,
    staleTime: 30_000,
  });

  const devicesQuery = useQuery({
    queryKey: QUERY_KEYS.devices(includeSimulated),
    queryFn: () => api.devices(includeSimulated),
    enabled: signedIn,
    staleTime: 30_000,
  });

  const eventsQuery = useQuery({
    queryKey: QUERY_KEYS.events(includeSimulated),
    queryFn: () => api.events(100, includeSimulated),
    enabled: signedIn,
    staleTime: 30_000,
  });

  useEffect(() => {
    const events = eventsQuery.data;
    if (events && events.length > 0) {
      const newest = events[0].received_at || events[0].timestamp;
      if (!lastEventAtRef.current || newest > lastEventAtRef.current) {
        lastEventAtRef.current = newest;
      }
    }
  }, [eventsQuery.data]);

  useEffect(() => {
    const err =
      overviewQuery.error ||
      hotspotsQuery.error ||
      devicesQuery.error ||
      eventsQuery.error;
    if (err instanceof Error) {
      if (err.message.toLowerCase().includes("simulation mode is disabled") && includeSimulated) {
        setIncludeSimulated(false);
        addToast({
          title: "Simulation mode disabled",
          message: "Switched back to live hardware data because simulation mode is off.",
          severity: "warning",
        });
      } else {
        setGlobalError(err.message);
      }
    }
  }, [
    overviewQuery.error,
    hotspotsQuery.error,
    devicesQuery.error,
    eventsQuery.error,
    includeSimulated,
    setIncludeSimulated,
    addToast,
  ]);

  const syncNow = useCallback(
    async (incremental: boolean) => {
      if (!signedIn || !token()) return;
      try {
        const data = await api.sync({
          since: incremental ? lastEventAtRef.current : null,
          limit: 150,
          includeSimulated: includeSimRef.current,
        });
        applySyncToQueryClient(queryClient, data, includeSimRef.current, incremental);
        lastSeqRef.current = data.seq;
        if (data.events.length > 0) {
          lastEventAtRef.current = data.events[0].received_at || data.events[0].timestamp;
        }
        setLastUpdated(new Date().toISOString());
        setGlobalError(null);
      } catch (err) {
        if (err instanceof Error) {
          setGlobalError(err.message);
        }
      }
    },
    [queryClient, signedIn],
  );

  // Clean up transient pulse markers and new-row highlights after 3.5 seconds.
  useEffect(() => {
    if (mapPulses.length === 0 && recentEventIds.size === 0) return;
    const timer = window.setTimeout(() => {
      const cutoff = Date.now() - 3500;
      setMapPulses((prev) => prev.filter((item) => item.createdAt > cutoff));
      setRecentEventIds(new Set());
    }, 3600);
    return () => window.clearTimeout(timer);
  }, [mapPulses.length, recentEventIds.size]);

  // Single app-level WebSocket connection with exponential backoff + jitter + heartbeat.
  useEffect(() => {
    if (!signedIn || !token()) return;

    let socket: WebSocket | null = null;
    let retryTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let pongTimeoutTimer: number | null = null;
    let stopped = false;
    let attempt = 0;

    const batcher = new MessageBatcher<WSMessageEnvelope>(BATCH_WINDOW_MS, (batch) => {
      const effects = applyBatchToQueryClient(queryClient, batch, includeSimRef.current);
      setLastUpdated(new Date().toISOString());

      if (effects.newEvents.length > 0) {
        const newest = effects.newEvents[0];
        const ts = newest.received_at || newest.timestamp;
        if (ts) lastEventAtRef.current = ts;

        setRecentEventIds((prev) => {
          const next = new Set(prev);
          for (const ev of effects.newEvents) next.add(ev.event_id);
          return next;
        });

        const now = Date.now();
        setMapPulses((prev) => [
          ...effects.newEvents.slice(0, 12).map((ev) => ({
            id: ev.event_id,
            latitude: ev.latitude,
            longitude: ev.longitude,
            severity: ev.severity,
            clusterId: ev.cluster_id,
            createdAt: now,
          })),
          ...prev,
        ].slice(0, 25));

        const highAlerts = effects.newEvents.filter(
          (ev) => ev.severity === "high" || ev.severity === "critical",
        );
        if (highAlerts.length > 0) {
          const top = highAlerts[0];
          addToast({
            title:
              highAlerts.length > 1
                ? `${highAlerts.length} ${top.severity.toUpperCase()} road alerts`
                : `${top.severity.toUpperCase()} road anomaly`,
            message: `${top.device_id} · ${top.vibration_magnitude.toFixed(2)} m/s² at ${top.latitude.toFixed(4)}, ${top.longitude.toFixed(4)}`,
            severity: top.severity === "critical" ? "error" : "warning",
            actionLabel: "View on map",
            onAction: () =>
              jumpToMap({
                latitude: top.latitude,
                longitude: top.longitude,
                clusterId: top.cluster_id ?? undefined,
                zoom: 16,
              }),
          });
        }
      }

      for (const reportStatus of effects.reportStatuses) {
        setReportJob({
          status: reportStatus.status,
          periodType: reportStatus.period_type,
          error: reportStatus.error ?? undefined,
          updatedAt: new Date().toISOString(),
        });
        if (reportStatus.status === "completed") {
          addToast({
            title: "Report ready",
            message: `${reportStatus.period_type} road report generated and ready to download.`,
            severity: "success",
          });
        } else if (reportStatus.status === "failed") {
          addToast({
            title: "Report generation failed",
            message: reportStatus.error || "Unable to build scheduled report.",
            severity: "error",
          });
        }
      }
    });

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (pongTimeoutTimer !== null) {
        window.clearTimeout(pongTimeoutTimer);
        pongTimeoutTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (stopped) return;
      clearHeartbeat();
      wasDisconnectedRef.current = true;
      const offline = !navigator.onLine || attempt >= 3;
      setConnectionStatus(offline ? "offline" : "reconnecting");
      const delay = computeReconnectDelay(attempt);
      attempt += 1;
      setReconnectAttempt(attempt);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(connect, delay);
    };

    const connect = () => {
      if (stopped) return;
      if (!navigator.onLine) {
        setConnectionStatus("offline");
        return;
      }
      setConnectionStatus("reconnecting");
      const url = websocketUrl({
        includeSimulated: includeSimRef.current,
        sinceSeq: lastSeqRef.current,
      });
      socket = new WebSocket(url);

      socket.onopen = () => {
        attempt = 0;
        setReconnectAttempt(0);
        setConnectionStatus("live");
        setGlobalError(null);
        setLastUpdated(new Date().toISOString());

        clearHeartbeat();
        heartbeatTimer = window.setInterval(() => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
            if (pongTimeoutTimer !== null) window.clearTimeout(pongTimeoutTimer);
            pongTimeoutTimer = window.setTimeout(() => {
              socket?.close();
            }, HEARTBEAT_TIMEOUT_MS);
          }
        }, HEARTBEAT_INTERVAL_MS);

        if (wasDisconnectedRef.current) {
          wasDisconnectedRef.current = false;
          void syncNow(true);
        }
      };

      socket.onmessage = (rawEvent) => {
        if (pongTimeoutTimer !== null) {
          window.clearTimeout(pongTimeoutTimer);
          pongTimeoutTimer = null;
        }
        let parsed: WSMessageEnvelope;
        try {
          parsed = JSON.parse(rawEvent.data) as WSMessageEnvelope;
        } catch {
          return;
        }
        if (typeof parsed.seq === "number") {
          lastSeqRef.current = Math.max(lastSeqRef.current ?? 0, parsed.seq);
        }

        if (parsed.type === "system.hello") {
          setConnectionStatus("live");
          setLastUpdated(new Date().toISOString());
          const snapshot = parsed.payload?.snapshot as WSHelloSnapshot | null | undefined;
          if (snapshot) {
            applySnapshotToQueryClient(queryClient, snapshot);
            if (snapshot.recent_events.length > 0) {
              lastEventAtRef.current =
                snapshot.recent_events[0].received_at || snapshot.recent_events[0].timestamp;
            }
          }
          return;
        }

        if (parsed.type === "system.pong") {
          setLastUpdated(new Date().toISOString());
          return;
        }

        batcher.enqueue(parsed);
      };

      socket.onerror = () => {
        socket?.close();
      };

      socket.onclose = (closeEvent) => {
        if (closeEvent.code === 4401) {
          stopped = true;
          clearHeartbeat();
          onSignedOut();
          return;
        }
        scheduleReconnect();
      };
    };

    manualTriggerRef.current = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      attempt = 0;
      setReconnectAttempt(0);
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.close();
      } else {
        connect();
      }
    };

    const handleOnline = () => {
      attempt = 0;
      setReconnectAttempt(0);
      connect();
    };
    const handleOffline = () => {
      wasDisconnectedRef.current = true;
      setConnectionStatus("offline");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    connect();

    return () => {
      stopped = true;
      manualTriggerRef.current = null;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      clearHeartbeat();
      batcher.dispose();
      socket?.close();
    };
  }, [signedIn, includeSimulated, queryClient, syncNow, addToast, jumpToMap, onSignedOut]);

  // REST polling fallback every 12s whenever WebSocket is disconnected.
  useEffect(() => {
    if (!signedIn || connectionStatus === "live") return;
    const poll = window.setInterval(() => {
      void syncNow(Boolean(lastEventAtRef.current));
    }, POLL_FALLBACK_MS);
    return () => window.clearInterval(poll);
  }, [signedIn, connectionStatus, syncNow]);

  const reconnectNow = useCallback(() => {
    manualTriggerRef.current?.();
  }, []);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      connectionStatus,
      lastUpdated,
      reconnectAttempt,
      reconnectNow,
      includeSimulated,
      setIncludeSimulated,
      selectedDeviceId,
      setSelectedDeviceId,
      timeRangeDays,
      setTimeRangeDays,
      overview: overviewQuery.data,
      hotspots: hotspotsQuery.data ?? [],
      devices: devicesQuery.data ?? [],
      events: eventsQuery.data ?? [],
      settings: settingsQuery.data,
      isInitialLoading:
        overviewQuery.isLoading &&
        hotspotsQuery.isLoading &&
        devicesQuery.isLoading &&
        eventsQuery.isLoading,
      globalError,
      clearGlobalError: () => setGlobalError(null),
      recentEventIds,
      mapPulses,
      reportJob,
      toasts,
      addToast,
      dismissToast,
      focusLocation,
      jumpToMap,
      activePage,
      setActivePage,
    }),
    [
      connectionStatus,
      lastUpdated,
      reconnectAttempt,
      reconnectNow,
      includeSimulated,
      setIncludeSimulated,
      selectedDeviceId,
      timeRangeDays,
      overviewQuery.data,
      overviewQuery.isLoading,
      hotspotsQuery.data,
      hotspotsQuery.isLoading,
      devicesQuery.data,
      devicesQuery.isLoading,
      eventsQuery.data,
      eventsQuery.isLoading,
      settingsQuery.data,
      globalError,
      recentEventIds,
      mapPulses,
      reportJob,
      toasts,
      addToast,
      dismissToast,
      focusLocation,
      jumpToMap,
      activePage,
    ],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    throw new Error("useRealtime must be used inside RealtimeProvider");
  }
  return ctx;
}
