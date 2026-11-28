import type { JobPhase, JobSnapshot } from "@limbo/shared";
import { invoke } from "@tauri-apps/api/core";
import { useMemo, useState, useSyncExternalStore } from "react";
import { isJobActive, jobsStore } from "../lib/jobs-store";
import { CheckIcon, CloseIcon, DownloadIcon, FolderOpenIcon, TrashIcon } from "./Icons";

const PHASE_LABELS: Record<JobPhase, string> = {
  queued: "En file",
  fetching_meta: "Analyse…",
  downloading: "Téléchargement",
  merging: "Fusion",
  trimming: "Découpe",
  done: "Terminé",
  error: "Erreur",
};

function formatModeLabel(mode?: string): string | null {
  if (!mode) return null;
  const trimmed = mode.endsWith("_trimmed");
  const base = mode.replace(/_trimmed$/, "");
  const label =
    base === "son" ? "MP3" : base === "video" ? "Vidéo" : base === "combo" ? "Vidéo+Son" : null;
  if (!label) return null;
  return trimmed ? `${label} · Extrait` : label;
}

function JobRow({ job }: { job: JobSnapshot }) {
  const [cancelling, setCancelling] = useState(false);
  const active = isJobActive(job);
  const canCancel = active && !cancelling;
  const modeLabel = formatModeLabel(job.mode);

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await jobsStore.cancel(job.id);
    } catch {
      setCancelling(false);
    }
  };

  const handleReveal = () => {
    if (!job.outputPath) return;
    void invoke("reveal_in_explorer", { path: job.outputPath }).catch(() => {});
  };

  const progress = Math.min(100, Math.max(0, job.percent));
  const isRunning =
    job.phase === "fetching_meta" ||
    job.phase === "downloading" ||
    job.phase === "merging" ||
    job.phase === "trimming";

  const borderClass =
    job.phase === "error"
      ? "border-[#7f1d2d] bg-[#1e0b10]"
      : isRunning
      ? "border-[var(--limbo-gold)]/45 bg-[var(--limbo-surface-elevated)]"
      : "border-[var(--limbo-border)] bg-[var(--limbo-surface)]";

  const barColor =
    job.phase === "error"
      ? "bg-[#f87171]"
      : job.phase === "done"
      ? "bg-emerald-400"
      : "bg-[var(--limbo-gold)]";

  return (
    <li className={`flex flex-col gap-2 rounded-lg border p-2.5 transition-colors ${borderClass}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-xs font-medium text-[var(--limbo-ivory)]"
            title={job.title || job.url}
          >
            {job.title || job.url.replace(/^https?:\/\/(www\.)?/i, "")}
          </p>
          {modeLabel && (
            <span className="mt-1 inline-block rounded border border-[var(--limbo-border)] bg-[var(--limbo-bg)]/60 px-1.5 py-0.5 text-[10px] font-medium text-[var(--limbo-muted)]">
              {modeLabel}
            </span>
          )}
        </div>

        {active ? (
          <button
            type="button"
            onClick={() => void handleCancel()}
            disabled={!canCancel}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--limbo-border-strong)] px-2 py-1 text-[11px] font-medium text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-crimson)] hover:bg-[var(--limbo-crimson)]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <CloseIcon size={11} />
            {cancelling ? "…" : "Annuler"}
          </button>
        ) : job.phase === "done" && job.outputPath ? (
          <button
            type="button"
            onClick={handleReveal}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--limbo-gold)]/40 bg-[var(--limbo-gold-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--limbo-gold)] transition-colors hover:bg-[var(--limbo-gold)] hover:text-[var(--limbo-bg)] cursor-pointer"
            title="Afficher le fichier dans l'Explorateur"
          >
            <FolderOpenIcon size={12} />
            Ouvrir
          </button>
        ) : null}
      </div>

      {/* Progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--limbo-bg)]/90">
        <div
          className={`h-full rounded-full transition-all duration-200 ${barColor}`}
          style={{ width: `${job.phase === "done" ? 100 : progress}%` }}
        />
      </div>

      {/* Status & telemetry */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span
          className={`inline-flex items-center gap-1 font-medium ${
            job.phase === "done"
              ? "text-emerald-400"
              : job.phase === "error"
              ? "text-[#f87171]"
              : isRunning
              ? "text-[var(--limbo-gold)]"
              : "text-[var(--limbo-muted)]"
          }`}
        >
          {job.phase === "done" && <CheckIcon size={12} />}
          {PHASE_LABELS[job.phase]}
        </span>

        {job.phase !== "done" && job.phase !== "error" && (
          <span className="shrink-0 tabular-nums text-[var(--limbo-muted)]">
            {progress.toFixed(0)}%
            {job.speed ? ` · ${job.speed}` : ""}
            {job.eta ? ` · ${job.eta}` : ""}
          </span>
        )}
      </div>

      {job.error && (
        <p
          className="rounded border border-[#7f1d2d]/70 bg-[#2a0c13] px-2 py-1 text-[11px] leading-snug text-[#fca5a5] select-text"
          title={job.error}
        >
          {job.error}
        </p>
      )}
    </li>
  );
}

function JobList() {
  const jobs = useSyncExternalStore(jobsStore.subscribe, jobsStore.getSnapshot);
  const [clearing, setClearing] = useState(false);

  // Order: currently running -> queued -> newest finished/errored first.
  const orderedJobs = useMemo(() => {
    const running: JobSnapshot[] = [];
    const queued: JobSnapshot[] = [];
    const finished: JobSnapshot[] = [];
    for (const job of jobs) {
      if (job.phase === "queued") {
        queued.push(job);
      } else if (isJobActive(job)) {
        running.push(job);
      } else {
        finished.push(job);
      }
    }
    finished.reverse();
    return [...running, ...queued, ...finished];
  }, [jobs]);

  const finishedCount = useMemo(
    () => jobs.filter((j) => j.phase === "done" || j.phase === "error").length,
    [jobs],
  );

  const handleClearFinished = async () => {
    if (clearing || finishedCount === 0) return;
    setClearing(true);
    try {
      await jobsStore.clearFinished();
    } finally {
      setClearing(false);
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold tracking-wide text-[var(--limbo-ivory-soft)]">
            Téléchargements
          </h2>
          {jobs.length > 0 && (
            <span className="rounded-full bg-[var(--limbo-surface-elevated)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--limbo-muted)] border border-[var(--limbo-border)]">
              {jobs.length}
            </span>
          )}
        </div>

        {finishedCount > 0 && (
          <button
            type="button"
            disabled={clearing}
            onClick={() => void handleClearFinished()}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--limbo-muted)] transition-colors hover:bg-[var(--limbo-surface-elevated)] hover:text-[var(--limbo-ivory)] disabled:opacity-40 cursor-pointer"
            title="Retirer les téléchargements terminés et en erreur de la liste"
          >
            <TrashIcon size={12} />
            Effacer terminés
          </button>
        )}
      </div>

      {orderedJobs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--limbo-border)] bg-[var(--limbo-surface)]/45 px-6 py-8 text-center">
          <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--limbo-border-strong)] bg-[var(--limbo-surface-elevated)] text-[var(--limbo-gold)]/80">
            <DownloadIcon size={16} />
          </div>
          <p className="text-xs font-medium text-[var(--limbo-ivory-soft)]">
            Aucun téléchargement en cours
          </p>
          <p className="max-w-[260px] text-[11px] leading-relaxed text-[var(--limbo-muted)]">
            Colle un lien ci-dessus ou lance un téléchargement depuis l’extension navigateur.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {orderedJobs.map((job) => (
            <JobRow key={job.id} job={job} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default JobList;
