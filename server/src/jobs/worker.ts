/**
 * Analysis worker thread. Runs the CPU-heavy pipeline off the HTTP thread, streams progress, honours cancellation,
 * and writes the result to the store itself so large results never cross the thread boundary.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { AnalysisOptions, RepoSource } from '../../../shared/types.ts';
import { runAnalysis } from '../analysis/pipeline.ts';
import { saveAnalysis } from '../store.ts';

export interface WorkerInput {
  root: string;
  id: string;
  name: string;
  source: RepoSource;
  options: AnalysisOptions;
  knownBranches?: string[];
  maxFiles: number;
  ownedWorkspace: boolean;
}

export type WorkerMessage =
  | { type: 'progress'; stage: string; percent: number; message: string }
  | { type: 'done'; files: number; durationMs: number }
  | { type: 'error'; message: string; cancelled?: boolean };

const input = workerData as WorkerInput;
const ac = new AbortController();
parentPort!.on('message', (m: { type: string }) => {
  if (m?.type === 'cancel') ac.abort();
});
const post = (m: WorkerMessage) => parentPort!.postMessage(m);

try {
  const result = await runAnalysis({
    root: input.root,
    id: input.id,
    name: input.name,
    source: input.source,
    options: input.options,
    knownBranches: input.knownBranches,
    maxFiles: input.maxFiles,
    signal: ac.signal,
    onProgress: (stage, percent, message) => post({ type: 'progress', stage, percent, message }),
  });
  post({ type: 'progress', stage: 'saving', percent: 99.5, message: 'Saving results…' });
  await saveAnalysis(result, input.root, input.ownedWorkspace);
  post({ type: 'done', files: result.summary.files, durationMs: result.meta.durationMs });
} catch (e) {
  const err = e as Error;
  post({ type: 'error', message: err.message || String(err), cancelled: err.name === 'AbortError' || ac.signal.aborted });
}
