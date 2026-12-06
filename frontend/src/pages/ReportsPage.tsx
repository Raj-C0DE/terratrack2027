import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Download, FilePlus2, Loader2, XCircle } from "lucide-react";
import { api } from "../api";
import {
  Card,
  EmptyState,
  ErrorState,
  SkeletonTable,
} from "../components/ui/Primitives";
import { QUERY_KEYS, upsertReport } from "../realtime/realtimeCache";
import { useRealtime } from "../realtime/RealtimeProvider";
import type { Report } from "../types";

export function ReportsPage() {
  const queryClient = useQueryClient();
  const { reportJob, addToast } = useRealtime();

  const [periodType, setPeriodType] = useState<"daily" | "weekly" | "monthly">("daily");
  const [anchorDate, setAnchorDate] = useState("");
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);

  const reportsQuery = useQuery({
    queryKey: QUERY_KEYS.reports(periodType),
    queryFn: () => api.reports(periodType),
    staleTime: 30_000,
  });

  const generateMutation = useMutation({
    mutationFn: () => api.generateReport(periodType, anchorDate || undefined),
    onSuccess: (report: Report) => {
      queryClient.setQueryData<Report[]>(QUERY_KEYS.reports(report.period_type), (prev) =>
        upsertReport(prev, report),
      );
      setLastOutcome({
        kind: "success",
        message: `${report.period_type} report generated (${report.total_events} events, ${report.total_clusters} clusters).`,
      });
    },
    onError: (err) => {
      setLastOutcome({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to generate report",
      });
    },
  });

  const handleDownload = async (id: string, kind: "pdf" | "csv") => {
    const key = `${id}-${kind}`;
    setDownloadingKey(key);
    try {
      await api.downloadBlob(id, kind);
    } catch (err) {
      addToast({
        title: "Download failed",
        message: err instanceof Error ? err.message : `Unable to download ${kind.toUpperCase()}`,
        severity: "error",
      });
    } finally {
      setDownloadingKey(null);
    }
  };

  const isGenerating =
    generateMutation.isPending ||
    (reportJob.status === "generating" && reportJob.periodType === periodType);

  const reports = reportsQuery.data ?? [];

  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      <div className="page-header">
        <div>
          <p className="eyebrow">Automated Briefings · Live</p>
          <h2>Reports</h2>
          <p className="page-subtitle">
            Generate, monitor, and export PDF/CSV road summaries from stored observations.
          </p>
        </div>

        <div className="segmented" role="group" aria-label="Report period">
          {(["daily", "weekly", "monthly"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              className={periodType === tab ? "active" : ""}
              onClick={() => setPeriodType(tab)}
            >
              {tab[0].toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <Card title="Generate New Report" meta="Runs on backend storage (local or S3)">
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: "var(--space-3)",
            flexWrap: "wrap",
          }}
        >
          <label className="field" style={{ minWidth: 220 }}>
            <span className="field-label">
              Anchor date <span className="field-unit">optional (defaults to yesterday)</span>
            </span>
            <input
              type="date"
              className="input"
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
            />
          </label>

          <button
            type="button"
            className="btn btn-primary"
            disabled={isGenerating}
            onClick={() => {
              setLastOutcome(null);
              generateMutation.mutate();
            }}
          >
            {isGenerating ? (
              <Loader2 size={15} className="spin" aria-hidden="true" />
            ) : (
              <FilePlus2 size={15} aria-hidden="true" />
            )}
            {isGenerating ? `Generating ${periodType} report…` : `Generate ${periodType} report`}
          </button>
        </div>

        {isGenerating && (
          <div className="banner reconnecting" style={{ margin: "16px 0 0" }} role="status">
            <div className="banner-copy">
              <Loader2 size={15} aria-hidden="true" />
              <span>Building PDF and CSV artifacts in the background…</span>
            </div>
          </div>
        )}

        {lastOutcome?.kind === "success" && (
          <div
            className="banner"
            style={{
              margin: "16px 0 0",
              background: "var(--sev-low-bg)",
              border: "1px solid var(--sev-low-border)",
            }}
            role="status"
          >
            <div className="banner-copy">
              <CheckCircle2 size={16} color="var(--sev-low)" aria-hidden="true" />
              <span>{lastOutcome.message}</span>
            </div>
          </div>
        )}

        {lastOutcome?.kind === "error" && (
          <div className="banner error" style={{ margin: "16px 0 0" }} role="alert">
            <div className="banner-copy">
              <XCircle size={16} aria-hidden="true" />
              <span>{lastOutcome.message}</span>
            </div>
          </div>
        )}
      </Card>

      <Card title={`${periodType[0].toUpperCase()}${periodType.slice(1)} History`} meta={`${reports.length} available`}>
        {reportsQuery.isLoading ? (
          <SkeletonTable rows={4} />
        ) : reportsQuery.isError ? (
          <ErrorState
            message={
              reportsQuery.error instanceof Error
                ? reportsQuery.error.message
                : "Unable to load reports"
            }
            onRetry={() => void reportsQuery.refetch()}
          />
        ) : reports.length === 0 ? (
          <EmptyState
            title="No reports yet"
            description={`No ${periodType} reports have been generated yet. Use the button above to create one now.`}
          />
        ) : (
          <div>
            {reports.map((report) => {
              const start = new Date(report.period_start);
              return (
                <div key={report.id} className="report-card-row">
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                    <div className="report-date-box">
                      <span>{start.toLocaleDateString([], { month: "short" })}</span>
                      <strong>{start.getDate()}</strong>
                    </div>
                    <div>
                      <strong style={{ display: "block", textTransform: "capitalize" }}>
                        {report.period_type} road report
                      </strong>
                      <span className="card-meta">
                        {report.total_events} events · {report.total_valid_events} valid ·{" "}
                        {report.total_clusters} clusters · generated{" "}
                        {new Date(report.generated_at).toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "var(--space-2)" }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={downloadingKey === `${report.id}-csv`}
                      onClick={() => void handleDownload(report.id, "csv")}
                    >
                      <Download size={13} aria-hidden="true" />
                      {downloadingKey === `${report.id}-csv` ? "Downloading…" : "CSV"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={downloadingKey === `${report.id}-pdf`}
                      onClick={() => void handleDownload(report.id, "pdf")}
                    >
                      <Download size={13} aria-hidden="true" />
                      {downloadingKey === `${report.id}-pdf` ? "Downloading…" : "PDF"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
