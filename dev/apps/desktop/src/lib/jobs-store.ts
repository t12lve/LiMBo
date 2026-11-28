import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { JobPhase, JobSnapshot } from "@limbo/shared";

/// Mirrors `job_runner::JOB_UPDATED_EVENT` on the Rust side.
const JOB_UPDATED_EVENT = "job-updated";

export const ACTIVE_PHASES: readonly JobPhase[] = [
  "queued",
  "fetching_meta",
  "downloading",
  "merging",
  "trimming",
];

export function isJobActive(job: JobSnapshot): boolean {
  return ACTIVE_PHASES.includes(job.phase);
}

type Listener = () => void;

/**
 * Client-side mirror of the Rust `JobRunner`'s job list, kept in sync via the `job-updated`
 * Tauri event and seeded from `get_jobs_snapshot` on startup.
 */
class JobsStore {
  private jobs: JobSnapshot[] = [];
  private listeners = new Set<Listener>();
  private unlisten: UnlistenFn | null = null;
  private initPromise: Promise<void> | null = null;

  /** Idempotent: safe to call from every mounting consumer. */
  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.doInit();
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    this.unlisten = await listen<JobSnapshot>(JOB_UPDATED_EVENT, (event) => {
      this.upsert(event.payload);
    });

    const snapshot = await invoke<JobSnapshot[]>("get_jobs_snapshot");
    this.jobs = snapshot;
    this.emit();
  }

  dispose(): void {
    this.unlisten?.();
    this.unlisten = null;
    this.initPromise = null;
    this.jobs = [];
  }

  async cancel(id: string): Promise<void> {
    await invoke("cancel_job", { id });
  }

  async clearFinished(): Promise<void> {
    const remaining = await invoke<JobSnapshot[]>("clear_finished_jobs");
    this.jobs = remaining;
    this.emit();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): JobSnapshot[] => this.jobs;

  private upsert(job: JobSnapshot): void {
    const index = this.jobs.findIndex((existing) => existing.id === job.id);
    this.jobs =
      index === -1
        ? [...this.jobs, job]
        : this.jobs.map((existing, i) => (i === index ? job : existing));
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const jobsStore = new JobsStore();
