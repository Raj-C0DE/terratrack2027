import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  BarChart3,
  Cpu,
  FileText,
  LayoutDashboard,
  LogOut,
  MapPin,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings as SettingsIcon,
  Sun,
  WifiOff,
} from "lucide-react";
import { useRealtime } from "../realtime/RealtimeProvider";
import { useTheme } from "../theme/ThemeProvider";
import type { PageId } from "../types";

const NAV_ITEMS: { id: PageId; label: string; shortLabel: string; section: "ops" | "mgmt"; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", shortLabel: "Home", section: "ops", icon: LayoutDashboard },
  { id: "live", label: "Live Events", shortLabel: "Live", section: "ops", icon: Activity },
  { id: "map", label: "Pothole Map", shortLabel: "Map", section: "ops", icon: MapPin },
  { id: "analytics", label: "Analytics", shortLabel: "Stats", section: "ops", icon: BarChart3 },
  { id: "devices", label: "Devices", shortLabel: "Fleet", section: "ops", icon: Cpu },
  { id: "reports", label: "Reports", shortLabel: "Reports", section: "mgmt", icon: FileText },
  { id: "settings", label: "Settings", shortLabel: "Settings", section: "mgmt", icon: SettingsIcon },
];

function formatRelativeTime(iso: string | null, nowTick: number): string {
  if (!iso) return "—";
  const diffSec = Math.max(0, Math.floor((nowTick - Date.parse(iso)) / 1000));
  if (diffSec < 3) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function Layout({
  onLogout,
  children,
}: {
  onLogout: () => void;
  children: ReactNode;
}) {
  const {
    activePage,
    setActivePage,
    connectionStatus,
    lastUpdated,
    reconnectNow,
    devices,
    hotspots,
    events,
    settings,
    includeSimulated,
    setIncludeSimulated,
    selectedDeviceId,
    setSelectedDeviceId,
    timeRangeDays,
    setTimeRangeDays,
    globalError,
    clearGlobalError,
  } = useRealtime();
  const { theme, toggleTheme } = useTheme();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("terratrack_sidebar_collapsed") === "true";
  });
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("terratrack_sidebar_collapsed", String(next));
      return next;
    });
  };

  const onlineDevices = devices.filter((d) => d.status === "online").length;
  const criticalHotspots = hotspots.filter((h) => h.severity === "critical" || h.severity === "high").length;

  const badgeFor = (id: PageId): { text: string; alert?: boolean } | null => {
    switch (id) {
      case "live":
        return events.length > 0 ? { text: String(events.length) } : null;
      case "map":
        return criticalHotspots > 0
          ? { text: String(criticalHotspots), alert: true }
          : hotspots.length > 0
            ? { text: String(hotspots.length) }
            : null;
      case "devices":
        return devices.length > 0 ? { text: `${onlineDevices}/${devices.length}` } : null;
      default:
        return null;
    }
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === activePage) ?? NAV_ITEMS[0];
  const simAvailable = Boolean(settings?.simulation_mode_enabled);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      <aside className={`sidebar ${collapsed ? "collapsed" : ""}`} aria-label="Primary navigation">
        <div className="sidebar-top">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">TT</div>
            <div className="brand-text">
              <strong>TerraTrack</strong>
              <small>CONTROL ROOM</small>
            </div>
          </div>
          <button
            type="button"
            className="collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>

        <nav className="nav-section" aria-label="Operations">
          <span className="nav-section-label">Operations</span>
          {NAV_ITEMS.filter((i) => i.section === "ops").map((item) => {
            const Icon = item.icon;
            const badge = badgeFor(item.id);
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${activePage === item.id ? "active" : ""}`}
                onClick={() => setActivePage(item.id)}
                aria-current={activePage === item.id ? "page" : undefined}
                title={item.label}
              >
                <Icon size={17} aria-hidden="true" />
                <span className="nav-label">{item.label}</span>
                {badge && (
                  <span className={`nav-badge ${badge.alert ? "alert" : ""}`}>{badge.text}</span>
                )}
              </button>
            );
          })}
        </nav>

        <nav className="nav-section" aria-label="Management">
          <span className="nav-section-label">Management</span>
          {NAV_ITEMS.filter((i) => i.section === "mgmt").map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${activePage === item.id ? "active" : ""}`}
                onClick={() => setActivePage(item.id)}
                aria-current={activePage === item.id ? "page" : undefined}
                title={item.label}
              >
                <Icon size={17} aria-hidden="true" />
                <span className="nav-label">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="nav-item"
            onClick={onLogout}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={17} aria-hidden="true" />
            <span className="nav-label">Sign out</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <div className="topbar-title-group">
              <span className="topbar-crumb">TerraTrack /</span>
              <h1 className="topbar-page-title">{currentNav.label}</h1>
            </div>
          </div>

          <div className="topbar-controls">
            <label className="topbar-filter" aria-label="Filter by device">
              <span>Device</span>
              <select
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
              >
                <option value="">All fleet</option>
                {devices.map((d) => (
                  <option key={d.device_id} value={d.device_id}>
                    {d.device_id}
                  </option>
                ))}
              </select>
            </label>

            <label className="topbar-filter" aria-label="Filter time range">
              <span>Window</span>
              <select
                value={timeRangeDays}
                onChange={(e) => setTimeRangeDays(Number(e.target.value))}
              >
                <option value={1}>24h</option>
                <option value={7}>7d</option>
                <option value={30}>30d</option>
                <option value={90}>90d</option>
              </select>
            </label>

            {simAvailable && (
              <button
                type="button"
                className={`sim-toggle ${includeSimulated ? "active" : ""}`}
                onClick={() => setIncludeSimulated(!includeSimulated)}
                aria-pressed={includeSimulated}
                title="Toggle simulated device telemetry"
              >
                <span>{includeSimulated ? "SIM: ON" : "SIM: OFF"}</span>
              </button>
            )}

            <div
              className={`conn-pill ${connectionStatus}`}
              role="status"
              aria-live="polite"
              title={`Stream status: ${connectionStatus}`}
            >
              <span className="conn-dot" aria-hidden="true" />
              <span>
                {connectionStatus === "live"
                  ? "Live"
                  : connectionStatus === "reconnecting"
                    ? "Reconnecting"
                    : "Offline"}
              </span>
            </div>

            <span className="last-updated" title={lastUpdated ?? undefined}>
              Updated {formatRelativeTime(lastUpdated, nowTick)}
            </span>

            <button
              type="button"
              className="icon-btn"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>

        {connectionStatus === "offline" && (
          <div className="banner offline" role="alert">
            <div className="banner-copy">
              <WifiOff size={17} aria-hidden="true" />
              <span>
                <strong>Connection offline.</strong> Falling back to REST polling every 12 seconds.
                Missed events will catch up automatically on reconnect.
              </span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={reconnectNow}>
              <RefreshCw size={13} aria-hidden="true" />
              Reconnect
            </button>
          </div>
        )}

        {connectionStatus === "reconnecting" && (
          <div className="banner reconnecting" role="status">
            <div className="banner-copy">
              <RefreshCw size={15} aria-hidden="true" />
              <span>
                Connecting to real-time telemetry stream… polling fallback active every 12s.
              </span>
            </div>
          </div>
        )}

        {globalError && (
          <div className="banner error" role="alert">
            <div className="banner-copy">
              <span>{globalError}</span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={clearGlobalError}>
              Dismiss
            </button>
          </div>
        )}

        <main id="main-content" className="page-container">
          {children}
        </main>
      </div>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={activePage === item.id ? "active" : ""}
              onClick={() => setActivePage(item.id)}
              aria-current={activePage === item.id ? "page" : undefined}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
