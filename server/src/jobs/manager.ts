import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { AnalysisOptions, JobProgress, RepoSource } from '../../../shared/types.ts';
import { config } from '../config.ts';
import type { WorkerInput, WorkerMessage } from './worker.ts';

export interface PreparedSource {
  root: string;
  ownedWorkspace: boolean;
  knownBranches?: string[];
  source?: Partial<RepoSource>;
  name?: string;
}

export interface JobSpec {
  name: string;
  source: RepoSource;
  options: AnalysisOptions;
  /** Acquires the source tree (clone / extract / validate). Receives the analysis id and an abort signal. */
  prepare: (ctx: { id: string; signal: AbortSignal; log: (msg: string) => void; progress: (pct: number, msg: string) => void }) => Promise<PreparedSource>;
  /** Called when the job fails or is cancelled, to remove partial workspaces. */
  cleanup?: (id: string) => Promise<void>;
}

interface Job {
  progress: JobProgress;
  spec: JobSpec;
  ac: AbortController;
  worker?: Worker;
  listeners: Set<(p: JobProgress) => void>;
}

export function newAnalysisId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'repo';
  return `${/^[a-z0-9]/.test(slug) ? slug : 'r' + slug}-${randomBytes(5).toString('hex')}`;
}

class JobManager {
  private jobs = new Map<string, Job>();
  private queue: Job[] = [];
  private running = 0;

  create(spec: JobSpec): JobProgress {
    const id = newAnalysisId(spec.name);
    const progress: JobProgress = { id, status: 'queued', stage: 'queued', percent: 0, message: 'Waiting for a free analysis slot…', log: [], startedAt: Date.now() };
    const job: Job = { progress, spec, ac: new AbortController(), listeners: new Set() };
    this.jobs.set(id, job);
    this.queue.push(job);
    this.pump();
    this.gc();
    return progress;
  }

  get(id: string): JobProgress | undefined {
    return this.jobs.get(id)?.progress;
  }

  list(): JobProgress[] {
    return [...this.jobs.values()].map((j) => j.progress).filter((p) => p.status === 'queued' || p.status === 'running');
  }

  subscribe(id: string, fn: (p: JobProgress) => void): () => void {
    const job = this.jobs.get(id);
    if (!job) return () => {};
    job.listeners.add(fn);
    fn(job.progress);
    return () => job.listeners.delete(fn);
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || (job.progress.status !== 'queued' && job.progress.status !== 'running')) return false;
    job.ac.abort();
    job.worker?.postMessage({ type: 'cancel' });
    // If the worker does not stop promptly (e.g. inside a long parse), terminate it.
    setTimeout(() => job.worker?.terminate(), 3000).unref();
    if (job.progress.status === 'queued') {
      this.queue = this.queue.filter((j) => j !== job);
      this.finish(job, 'cancelled', 'Cancelled before it started');
    }
    return true;
  }

  private emit(job: Job) {
    for (const fn of job.listeners) fn(job.progress);
  }

  private log(job: Job, msg: string) {
    const p = job.progress;
    if (p.log.length && p.log[p.log.length - 1].msg === msg) return;
    p.log.push({ t: Date.now(), msg });
    if (p.log.length > 300) p.log.splice(0, p.log.length - 300);
  }

  private update(job: Job, stage: string, percent: number, message: string) {
    const p = job.progress;
    const stageChanged = p.stage !== stage;
    p.stage = stage;
    p.percent = Math.max(p.percent, percent);
    p.message = message;
    if (stageChanged) this.log(job, message);
    this.emit(job);
  }

  private finish(job: Job, status: JobProgress['status'], message: string, error?: string) {
    const p = job.progress;
    p.status = status;
    p.message = message;
    if (error) p.error = error;
    if (status === 'done') {
      p.percent = 100;
      p.analysisId = p.id;
    }
    this.log(job, message);
    this.emit(job);
    job.listeners.clear();
  }

  private pump() {
    while (this.running < config.maxConcurrentJobs && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      this.run(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async run(job: Job) {
    const p = job.progress;
    p.status = 'running';
    this.update(job, 'source', 1, 'Preparing source…');
    let prepared: PreparedSource;
    try {
      prepared = await job.spec.prepare({
        id: p.id,
        signal: job.ac.signal,
        log: (m) => {
          this.log(job, m);
          this.emit(job);
        },
        progress: (pct, m) => this.update(job, 'source', pct, m),
      });
    } catch (e) {
      await job.spec.cleanup?.(p.id).catch(() => {});
      const err = e as Error;
      if (job.ac.signal.aborted || err.name === 'AbortError') this.finish(job, 'cancelled', 'Cancelled');
      else this.finish(job, 'failed', 'Could not prepare the source', err.message);
      return;
    }
    if (job.ac.signal.aborted) {
      await job.spec.cleanup?.(p.id).catch(() => {});
      this.finish(job, 'cancelled', 'Cancelled');
      return;
    }
    const isTs = import.meta.url.endsWith('.ts');
    const workerUrl = isTs ? new URL('./worker.ts', import.meta.url) : new URL('./jobs/worker.js', import.meta.url);
    const input: WorkerInput = {
      root: prepared.root,
      id: p.id,
      name: prepared.name ?? job.spec.name,
      source: { ...job.spec.source, ...prepared.source },
      options: job.spec.options,
      knownBranches: prepared.knownBranches,
      maxFiles: config.maxFiles,
      ownedWorkspace: prepared.ownedWorkspace,
    };
    await new Promise<void>((resolve) => {
      const worker = new Worker(workerUrl, { workerData: input, execArgv: isTs ? ['--import', 'tsx'] : [], resourceLimits: { maxOldGenerationSizeMb: 6144 } });
      job.worker = worker;
      let settled = false;
      const settle = async (status: JobProgress['status'], msg: string, error?: string) => {
        if (settled) return;
        settled = true;
        if (status !== 'done' && prepared.ownedWorkspace) await job.spec.cleanup?.(p.id).catch(() => {});
        this.finish(job, status, msg, error);
        resolve();
      };
      worker.on('message', (m: WorkerMessage) => {
        if (m.type === 'progress') this.update(job, m.stage, m.percent, m.message);
        else if (m.type === 'done') settle('done', `Analysis complete: ${m.files.toLocaleString('en-US')} files in ${(m.durationMs / 1000).toFixed(1)} s`);
        else if (m.type === 'error') settle(m.cancelled ? 'cancelled' : 'failed', m.cancelled ? 'Cancelled' : 'Analysis failed', m.cancelled ? undefined : m.message);
      });
      worker.on('error', (e) => settle('failed', 'Analysis failed', e.message));
      worker.on('exit', (code) => {
        if (!settled) settle(job.ac.signal.aborted ? 'cancelled' : 'failed', job.ac.signal.aborted ? 'Cancelled' : 'Analysis worker stopped unexpectedly', job.ac.signal.aborted ? undefined : `Worker exited with code ${code} (possibly out of memory).`);
      });
    });
    job.worker = undefined;
  }

  /** Forget finished jobs after an hour. */
  private gc() {
    const cutoff = Date.now() - 3600_000;
    for (const [id, j] of this.jobs) if (j.progress.status !== 'running' && j.progress.status !== 'queued' && j.progress.startedAt < cutoff) this.jobs.delete(id);
  }
}

export const jobs = new JobManager();

export async function removeDir(dir: string) {
  await rm(dir, { recursive: true, force: true });
}
