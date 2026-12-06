import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Save } from "lucide-react";
import { api } from "../api";
import {
  Card,
  ErrorState,
  Modal,
  SkeletonCard,
} from "../components/ui/Primitives";
import { QUERY_KEYS } from "../realtime/realtimeCache";
import { useRealtime } from "../realtime/RealtimeProvider";
import type { Settings } from "../types";

type ValidationErrors = Partial<Record<keyof Settings, string>>;

function validateSettingsForm(form: Settings): ValidationErrors {
  const errors: ValidationErrors = {};
  if (!Number.isFinite(form.event_threshold_mps2) || form.event_threshold_mps2 < 0) {
    errors.event_threshold_mps2 = "Threshold must be 0 or greater.";
  }
  if (!Number.isFinite(form.max_gps_accuracy_meters) || form.max_gps_accuracy_meters <= 0) {
    errors.max_gps_accuracy_meters = "GPS accuracy ceiling must be greater than 0.";
  }
  if (!Number.isFinite(form.cluster_radius_meters) || form.cluster_radius_meters <= 0) {
    errors.cluster_radius_meters = "Cluster radius must be greater than 0.";
  }
  if (
    !Number.isInteger(form.min_unique_device_confirmations) ||
    form.min_unique_device_confirmations < 1
  ) {
    errors.min_unique_device_confirmations = "Confirmations must be at least 1.";
  }
  if (!Number.isInteger(form.event_cooldown_seconds) || form.event_cooldown_seconds < 0) {
    errors.event_cooldown_seconds = "Cooldown seconds cannot be negative.";
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.report_time)) {
    errors.report_time = "Use 24-hour HH:MM format (e.g. 23:55).";
  }
  if (!Number.isInteger(form.data_retention_days) || form.data_retention_days < 1) {
    errors.data_retention_days = "Retention must be at least 1 day.";
  }
  return errors;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { settings, devices, addToast } = useRealtime();

  const [form, setForm] = useState<Settings | null>(null);
  const [errors, setErrors] = useState<ValidationErrors>({});

  const [deviceId, setDeviceId] = useState("");
  const [firmware, setFirmware] = useState("1.0.0");
  const [deviceError, setDeviceError] = useState("");
  const [issuedKey, setIssuedKey] = useState<{ device_id: string; api_key: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  const saveMutation = useMutation({
    mutationFn: (payload: Settings) => api.updateSettings(payload),
    onSuccess: (updated) => {
      queryClient.setQueryData(QUERY_KEYS.settings(), updated);
      setForm(updated);
      addToast({
        title: "Settings saved",
        message: "Detection and scheduling rules updated across all active sessions.",
        severity: "success",
      });
    },
    onError: (err) => {
      addToast({
        title: "Failed to save settings",
        message: err instanceof Error ? err.message : "Unable to update settings",
        severity: "error",
      });
    },
  });

  const registerMutation = useMutation({
    mutationFn: () =>
      api.registerDevice({
        device_id: deviceId.trim(),
        firmware_version: firmware.trim() || undefined,
        is_simulated: false,
      }),
    onSuccess: (res) => {
      setIssuedKey({ device_id: res.device_id, api_key: res.api_key });
      setDeviceId("");
      setDeviceError("");
      void queryClient.invalidateQueries({ queryKey: ["devices"] });
      addToast({
        title: "Device registered",
        message: `${res.device_id} enrolled. Store the one-time API key securely.`,
        severity: "success",
      });
    },
    onError: (err) => {
      setDeviceError(err instanceof Error ? err.message : "Unable to register device");
    },
  });

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const nextErrors = validateSettingsForm(form);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    saveMutation.mutate(form);
  };

  const handleRegister = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = deviceId.trim();
    if (!/^[A-Za-z0-9._-]{3,80}$/.test(trimmed)) {
      setDeviceError("Device ID must be 3–80 characters (letters, digits, ., _, -).");
      return;
    }
    setDeviceError("");
    registerMutation.mutate();
  };

  if (!form) {
    return (
      <div className="grid-2">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Control Plane · Synchronized</p>
          <h2>System &amp; Fleet Settings</h2>
          <p className="page-subtitle">
            Tune detection thresholds, scheduling, and device credentials in real time.
          </p>
        </div>
      </div>

      <div className="grid-2">
        <Card title="Detection &amp; Reporting Rules" meta={`Timezone: ${form.report_timezone}`}>
          <form onSubmit={handleSave} style={{ display: "grid", gap: "var(--space-3)" }} noValidate>
            <div className="grid-equal">
              <label className="field">
                <span className="field-label">
                  Vibration threshold <span className="field-unit">m/s²</span>
                </span>
                <input
                  type="number"
                  step="0.1"
                  className={`input ${errors.event_threshold_mps2 ? "invalid" : ""}`}
                  value={form.event_threshold_mps2}
                  onChange={(e) =>
                    setForm({ ...form, event_threshold_mps2: Number(e.target.value) })
                  }
                />
                {errors.event_threshold_mps2 && (
                  <span className="field-error">{errors.event_threshold_mps2}</span>
                )}
              </label>

              <label className="field">
                <span className="field-label">
                  GPS accuracy ceiling <span className="field-unit">meters</span>
                </span>
                <input
                  type="number"
                  step="1"
                  className={`input ${errors.max_gps_accuracy_meters ? "invalid" : ""}`}
                  value={form.max_gps_accuracy_meters}
                  onChange={(e) =>
                    setForm({ ...form, max_gps_accuracy_meters: Number(e.target.value) })
                  }
                />
                {errors.max_gps_accuracy_meters && (
                  <span className="field-error">{errors.max_gps_accuracy_meters}</span>
                )}
              </label>

              <label className="field">
                <span className="field-label">
                  Cluster radius <span className="field-unit">meters</span>
                </span>
                <input
                  type="number"
                  step="1"
                  className={`input ${errors.cluster_radius_meters ? "invalid" : ""}`}
                  value={form.cluster_radius_meters}
                  onChange={(e) =>
                    setForm({ ...form, cluster_radius_meters: Number(e.target.value) })
                  }
                />
                {errors.cluster_radius_meters && (
                  <span className="field-error">{errors.cluster_radius_meters}</span>
                )}
              </label>

              <label className="field">
                <span className="field-label">
                  Min device confirmations <span className="field-unit">devices</span>
                </span>
                <input
                  type="number"
                  min={1}
                  className={`input ${errors.min_unique_device_confirmations ? "invalid" : ""}`}
                  value={form.min_unique_device_confirmations}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      min_unique_device_confirmations: parseInt(e.target.value || "0", 10),
                    })
                  }
                />
                {errors.min_unique_device_confirmations && (
                  <span className="field-error">{errors.min_unique_device_confirmations}</span>
                )}
              </label>

              <label className="field">
                <span className="field-label">
                  Same-device cooldown <span className="field-unit">seconds</span>
                </span>
                <input
                  type="number"
                  min={0}
                  className={`input ${errors.event_cooldown_seconds ? "invalid" : ""}`}
                  value={form.event_cooldown_seconds}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      event_cooldown_seconds: parseInt(e.target.value || "0", 10),
                    })
                  }
                />
                {errors.event_cooldown_seconds && (
                  <span className="field-error">{errors.event_cooldown_seconds}</span>
                )}
              </label>

              <label className="field">
                <span className="field-label">
                  Daily report time <span className="field-unit">HH:MM</span>
                </span>
                <input
                  type="text"
                  className={`input mono ${errors.report_time ? "invalid" : ""}`}
                  value={form.report_time}
                  onChange={(e) => setForm({ ...form, report_time: e.target.value })}
                  placeholder="23:55"
                />
                {errors.report_time && <span className="field-error">{errors.report_time}</span>}
              </label>

              <label className="field">
                <span className="field-label">
                  Data retention <span className="field-unit">days</span>
                </span>
                <input
                  type="number"
                  min={1}
                  className={`input ${errors.data_retention_days ? "invalid" : ""}`}
                  value={form.data_retention_days}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      data_retention_days: parseInt(e.target.value || "0", 10),
                    })
                  }
                />
                {errors.data_retention_days && (
                  <span className="field-error">{errors.data_retention_days}</span>
                )}
              </label>

              <label
                className="field"
                style={{ justifyContent: "flex-end", flexDirection: "row", alignItems: "center", gap: 10 }}
              >
                <input
                  type="checkbox"
                  checked={form.simulation_mode_enabled}
                  onChange={(e) =>
                    setForm({ ...form, simulation_mode_enabled: e.target.checked })
                  }
                />
                <span className="field-label" style={{ margin: 0 }}>
                  Allow simulator telemetry
                </span>
              </label>
            </div>

            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saveMutation.isPending}
              >
                <Save size={15} aria-hidden="true" />
                {saveMutation.isPending ? "Saving…" : "Save settings"}
              </button>
            </div>
          </form>
        </Card>

        <div style={{ display: "grid", gap: "var(--space-3)", alignContent: "start" }}>
          <Card title="Register Hardware Device" meta={`${devices.length} active in view`}>
            <form onSubmit={handleRegister} style={{ display: "grid", gap: "var(--space-3)" }} noValidate>
              <label className="field">
                <span className="field-label">Device ID</span>
                <input
                  className={`input mono ${deviceError ? "invalid" : ""}`}
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                  placeholder="TT_DEVICE_001"
                />
                {deviceError && <span className="field-error">{deviceError}</span>}
              </label>

              <label className="field">
                <span className="field-label">Firmware version</span>
                <input
                  className="input mono"
                  value={firmware}
                  onChange={(e) => setFirmware(e.target.value)}
                  placeholder="1.0.0"
                />
              </label>

              <button
                type="submit"
                className="btn btn-secondary"
                disabled={registerMutation.isPending}
              >
                <KeyRound size={15} aria-hidden="true" />
                {registerMutation.isPending ? "Issuing key…" : "Register & issue API key"}
              </button>
            </form>
          </Card>

          {saveMutation.isError && (
            <Card>
              <ErrorState
                message={
                  saveMutation.error instanceof Error
                    ? saveMutation.error.message
                    : "Error saving settings"
                }
              />
            </Card>
          )}
        </div>
      </div>

      <Modal
        open={issuedKey !== null}
        title="One-Time Device API Key"
        onClose={() => {
          setIssuedKey(null);
          setCopied(false);
        }}
      >
        {issuedKey && (
          <div style={{ display: "grid", gap: "var(--space-3)" }}>
            <p className="page-subtitle" style={{ margin: 0 }}>
              Copy this key for <strong>{issuedKey.device_id}</strong> into your firmware
              configuration now. It is stored as an Argon2 hash and will not be displayed again.
            </p>
            <div
              className="card"
              style={{
                background: "var(--bg-elevated)",
                padding: "var(--space-2) var(--space-3)",
                wordBreak: "break-all",
              }}
            >
              <code style={{ fontSize: "var(--text-sm)", color: "var(--accent)" }}>
                {issuedKey.api_key}
              </code>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-2)" }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  void navigator.clipboard.writeText(issuedKey.api_key);
                  setCopied(true);
                }}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "Copied" : "Copy key"}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setIssuedKey(null);
                  setCopied(false);
                }}
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
