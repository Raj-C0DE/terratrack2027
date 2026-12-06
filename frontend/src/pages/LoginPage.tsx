import { useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import { api } from "../api";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const result = await api.login(email.trim(), password);
      localStorage.setItem("terratrack_token", result.access_token);
      onLogin();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="login-shell">
      <section className="login-panel" aria-label="Sign in">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">TT</div>
          <div className="brand-text">
            <strong>TerraTrack</strong>
            <small>ROAD INTELLIGENCE</small>
          </div>
        </div>
        <div>
          <p className="eyebrow">Control Room Console</p>
          <h1>
            See the road <em>as it changes.</em>
          </h1>
          <p className="page-subtitle">
            Sign in with your administrator credentials to monitor live fleet telemetry,
            spatial clusters, and automated road reports.
          </p>
        </div>

        <form onSubmit={submit} style={{ display: "grid", gap: "var(--space-3)" }}>
          <label className="field">
            <span className="field-label">Email address</span>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="username"
              placeholder="operator@example.com"
            />
          </label>

          <label className="field">
            <span className="field-label">Password</span>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
            />
          </label>

          {error && (
            <div className="banner error" style={{ margin: 0 }} role="alert">
              {error}
            </div>
          )}

          <button className="btn btn-primary" type="submit" disabled={submitting}>
            <span>{submitting ? "Signing in…" : "Open control room"}</span>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </form>

        <p className="card-meta" style={{ marginTop: "var(--space-3)" }}>
          Sensor-estimated locations require field verification.
        </p>
      </section>

      <aside className="login-hero" aria-hidden="true">
        <div className="login-hero-grid" />
        <div className="login-hero-copy">
          <span className="eyebrow">Real-time Fleet Telemetry</span>
          <strong>Every bump tells a story.</strong>
          <p style={{ color: "#9ec0d1", margin: 0 }}>
            PostGIS spatial clustering, live WebSocket event streaming, and multi-device
            confirmation across your road network.
          </p>
        </div>
      </aside>
    </main>
  );
}
