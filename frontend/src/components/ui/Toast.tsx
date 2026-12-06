import { X } from "lucide-react";
import { useRealtime } from "../../realtime/RealtimeProvider";

export function ToastContainer() {
  const { toasts, dismissToast } = useRealtime();
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" aria-live="polite" aria-label="Notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.severity}`} role="status">
          <div style={{ minWidth: 0, flex: 1 }}>
            <strong style={{ display: "block", fontSize: "var(--text-sm)" }}>{toast.title}</strong>
            <p
              style={{
                margin: "3px 0 0",
                fontSize: "var(--text-xs)",
                color: "var(--text-secondary)",
                wordBreak: "break-word",
              }}
            >
              {toast.message}
            </p>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 8 }}
                onClick={() => {
                  toast.onAction?.();
                  dismissToast(toast.id);
                }}
              >
                {toast.actionLabel}
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="Dismiss notification"
            onClick={() => dismissToast(toast.id)}
            style={{ padding: 4 }}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
