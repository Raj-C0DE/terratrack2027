import type {
  Device,
  Hotspot,
  LiveEvent,
  LiveSyncPayload,
  Overview,
  Report,
  Settings,
  TrendSeries,
} from "./types";

export type { Device, Hotspot, LiveEvent, Overview, Report, Settings, TrendSeries } from "./types";

const API_ROOT = import.meta.env.VITE_API_BASE_URL || "";

export function token(): string | null {
  return localStorage.getItem("terratrack_token");
}

export function logout(): void {
  localStorage.removeItem("terratrack_token");
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const auth = token();
  if (auth) headers.set("Authorization", `Bearer ${auth}`);
  const response = await fetch(`${API_ROOT}${path}`, { ...init, headers });
  if (response.status === 401) {
    logout();
    window.dispatchEvent(new Event("terratrack-logout"));
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ detail: response.statusText }));
    throw new Error(body.detail || "Request failed");
  }
  return response.json() as Promise<T>;
}

function simQuery(includeSimulated: boolean): string {
  return includeSimulated ? "include_simulated=true" : "include_simulated=false";
}

export const api = {
  login: (email: string, password: string) =>
    request<{ access_token: string; expires_in: number }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  overview: (includeSimulated = false) =>
    request<Overview>(`/api/v1/analytics/overview?${simQuery(includeSimulated)}`),
  hotspots: (days = 30, severity = "", deviceId = "", includeSimulated = false) =>
    request<Hotspot[]>(
      `/api/v1/analytics/hotspots?days=${days}&${simQuery(includeSimulated)}${
        severity ? `&severity=${encodeURIComponent(severity)}` : ""
      }${deviceId ? `&device_id=${encodeURIComponent(deviceId)}` : ""}`,
    ),
  trends: (
    period: "hourly" | "daily" | "weekly" | "monthly" | "device",
    days = 30,
    includeSimulated = false,
  ) =>
    request<TrendSeries>(
      `/api/v1/analytics/trends?period=${period}&days=${days}&${simQuery(includeSimulated)}`,
    ),
  devices: (includeSimulated = false) =>
    request<Device[]>(`/api/v1/devices?${simQuery(includeSimulated)}`),
  events: (limit = 100, includeSimulated = false) =>
    request<LiveEvent[]>(`/api/v1/live/events?limit=${limit}&${simQuery(includeSimulated)}`),
  sync: (params: { since?: string | null; limit?: number; includeSimulated?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.since) qs.set("since", params.since);
    if (params.limit) qs.set("limit", String(params.limit));
    qs.set("include_simulated", params.includeSimulated ? "true" : "false");
    return request<LiveSyncPayload>(`/api/v1/live/sync?${qs.toString()}`);
  },
  reports: (type: "daily" | "weekly" | "monthly") =>
    request<Report[]>(`/api/v1/reports/${type}`),
  generateReport: (periodType: "daily" | "weekly" | "monthly", anchor?: string) => {
    const qs = new URLSearchParams({ period_type: periodType });
    if (anchor) qs.set("anchor", anchor);
    return request<Report>(`/api/v1/admin/reports/generate?${qs.toString()}`, {
      method: "POST",
    });
  },
  settings: () => request<Settings>("/api/v1/admin/settings"),
  updateSettings: (payload: Partial<Settings>) =>
    request<Settings>("/api/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  registerDevice: (payload: { device_id: string; firmware_version?: string; is_simulated: boolean }) =>
    request<{ device_id: string; api_key: string; message: string }>("/api/v1/admin/devices/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  rotateDeviceKey: (deviceId: string) =>
    request<{ device_id: string; api_key: string; message: string }>(
      `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/rotate-key`,
      { method: "POST" },
    ),
  downloadUrl: (id: string, kind: "pdf" | "csv") => `${API_ROOT}/api/v1/reports/${id}/${kind}`,
  downloadBlob: async (id: string, kind: "pdf" | "csv"): Promise<void> => {
    const auth = token();
    const response = await fetch(`${API_ROOT}/api/v1/reports/${id}/${kind}`, {
      headers: auth ? { Authorization: `Bearer ${auth}` } : {},
    });
    if (response.status === 401) {
      logout();
      window.dispatchEvent(new Event("terratrack-logout"));
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({ detail: response.statusText }));
      throw new Error(body.detail || `Unable to download ${kind.toUpperCase()} report`);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `terratrack-${id}.${kind}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },
};

export function websocketUrl(params: { includeSimulated?: boolean; sinceSeq?: number | null } = {}): string {
  const base = API_ROOT || window.location.origin;
  const url = new URL(base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const qs = new URLSearchParams({
    token: token() || "",
    include_simulated: params.includeSimulated ? "true" : "false",
  });
  if (params.sinceSeq !== null && params.sinceSeq !== undefined) {
    qs.set("since_seq", String(params.sinceSeq));
  }
  return `${url.origin}/api/v1/live/ws?${qs.toString()}`;
}
