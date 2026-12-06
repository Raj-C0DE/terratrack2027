import type { ReactNode } from "react";
import { AlertTriangle, Inbox, X } from "lucide-react";

export function severityColor(severity: string): string {
  switch (severity.toLowerCase()) {
    case "critical":
      return "#dc2626";
    case "high":
      return "#ef4444";
    case "medium":
      return "#f59e0b";
    default:
      return "#22c55e";
  }
}

export function SeverityBadge({ severity, label }: { severity: string; label?: string }) {
  const norm = severity.toLowerCase();
  const cls =
    norm === "critical"
      ? "sev-critical"
      : norm === "high"
        ? "sev-high"
        : norm === "medium"
          ? "sev-medium"
          : "sev-low";
  return <span className={`badge ${cls}`}>{label ?? norm}</span>;
}

export function StatusBadge({ status }: { status: "online" | "degraded" | "offline" | string }) {
  const norm = status.toLowerCase();
  const cls =
    norm === "online" || norm === "completed" || norm === "healthy"
      ? "sev-low"
      : norm === "degraded" || norm === "generating"
        ? "sev-medium"
        : "sev-high";
  return <span className={`badge ${cls}`}>{norm}</span>;
}

export function Card({
  title,
  meta,
  action,
  className = "",
  children,
}: {
  title?: string;
  meta?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || meta || action) && (
        <div className="card-header">
          <div>
            {title && <h3 className="card-title">{title}</h3>}
            {meta && <span className="card-meta">{meta}</span>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Skeleton({
  width = "100%",
  height = 16,
  style,
}: {
  width?: string | number;
  height?: string | number;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className="skeleton"
      aria-hidden="true"
      style={{ width, height, ...style }}
    />
  );
}

export function SkeletonCard() {
  return (
    <div className="card kpi-card" aria-busy="true">
      <Skeleton width="45%" height={12} />
      <Skeleton width="60%" height={32} />
      <Skeleton width="75%" height={12} />
    </div>
  );
}

export function SkeletonTable({ rows = 6 }: { rows?: number }) {
  return (
    <div style={{ display: "grid", gap: 10 }} aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} height={38} />
      ))}
    </div>
  );
}

export function EmptyState({
  title = "Nothing here yet",
  description,
  action,
}: {
  title?: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-box" role="status">
      <Inbox size={26} strokeWidth={1.6} aria-hidden="true" />
      <strong style={{ color: "var(--text-primary)", fontSize: "var(--text-sm)" }}>{title}</strong>
      <span style={{ fontSize: "var(--text-xs)", maxWidth: 360 }}>{description}</span>
      {action}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="error-box" role="alert">
      <AlertTriangle size={24} strokeWidth={1.7} aria-hidden="true" />
      <strong style={{ fontSize: "var(--text-sm)" }}>{message}</strong>
      {onRetry && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="card-header">
          <h3 className="card-title">{title}</h3>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
