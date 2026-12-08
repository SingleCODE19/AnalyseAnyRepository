import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AnalysisListItem, AnalysisResult } from '../../shared/types.ts';
import { config } from './config.ts';

/**
 * Persistent storage:
 *   DATA_DIR/analyses/<id>/analysis.json   full analysis result
 *   DATA_DIR/analyses/<id>/meta.json       list item + workspace root
 *   DATA_DIR/workspaces/<id>/              checked-out / extracted source (absent for local-path sources)
 */
export interface StoredMeta extends AnalysisListItem {
  /** Absolute directory holding the analysed source. */
  root: string;
  /** Whether `root` is owned by the store (deleted with the analysis). */
  ownedWorkspace: boolean;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{5,63}$/;
export const isValidId = (id: string) => ID_RE.test(id);

export const analysesDir = () => path.join(config.dataDir, 'analyses');
export const workspacesDir = () => path.join(config.dataDir, 'workspaces');
export const tmpDir = () => path.join(config.dataDir, 'tmp');

export async function ensureDirs() {
  for (const d of [analysesDir(), workspacesDir(), tmpDir()]) await mkdir(d, { recursive: true, mode: 0o700 });
}

const cache = new Map<string, { result: AnalysisResult; at: number }>();
const CACHE_MAX = 3;

export async function saveAnalysis(result: AnalysisResult, root: string, ownedWorkspace: boolean) {
  const dir = path.join(analysesDir(), result.meta.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, 'analysis.json'), JSON.stringify(result));
  const meta: StoredMeta = {
    id: result.meta.id,
    name: result.meta.name,
    source: result.meta.source,
    analyzedAt: result.meta.analyzedAt,
    files: result.summary.files,
    codeLines: result.summary.codeLines,
    mainLanguage: result.summary.mainLanguage,
    root,
    ownedWorkspace,
  };
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
  cache.delete(result.meta.id);
}

export async function listAnalyses(): Promise<AnalysisListItem[]> {
  if (!existsSync(analysesDir())) return [];
  const out: AnalysisListItem[] = [];
  for (const id of await readdir(analysesDir())) {
    if (!isValidId(id)) continue;
    try {
      const m = JSON.parse(await readFile(path.join(analysesDir(), id, 'meta.json'), 'utf8')) as StoredMeta;
      const { root: _r, ownedWorkspace: _o, ...item } = m;
      out.push(item);
    } catch {
      /* incomplete analysis directory */
    }
  }
  return out.sort((a, b) => b.analyzedAt.localeCompare(a.analyzedAt));
}

export async function getMeta(id: string): Promise<StoredMeta | null> {
  if (!isValidId(id)) return null;
  try {
    return JSON.parse(await readFile(path.join(analysesDir(), id, 'meta.json'), 'utf8')) as StoredMeta;
  } catch {
    return null;
  }
}

export async function loadAnalysis(id: string): Promise<AnalysisResult | null> {
  if (!isValidId(id)) return null;
  const c = cache.get(id);
  if (c) {
    c.at = Date.now();
    return c.result;
  }
  try {
    const result = JSON.parse(await readFile(path.join(analysesDir(), id, 'analysis.json'), 'utf8')) as AnalysisResult;
    cache.set(id, { result, at: Date.now() });
    if (cache.size > CACHE_MAX) {
      const oldest = [...cache].sort((a, b) => a[1].at - b[1].at)[0][0];
      cache.delete(oldest);
    }
    return result;
  } catch {
    return null;
  }
}

export async function deleteAnalysis(id: string): Promise<boolean> {
  const meta = await getMeta(id);
  if (!meta) return false;
  cache.delete(id);
  await rm(path.join(analysesDir(), id), { recursive: true, force: true });
  if (meta.ownedWorkspace && meta.root.startsWith(workspacesDir() + path.sep)) await rm(path.join(workspacesDir(), id), { recursive: true, force: true });
  return true;
}

/**
 * Reads a file of an analysis' source tree. Only paths that are part of the analysis are allowed, and the
 * resolved real path must stay inside the workspace root (defends against traversal and symlinks).
 */
export async function readSourceFile(meta: StoredMeta, relPath: string, maxBytes = 2 * 1024 * 1024): Promise<string | null> {
  const abs = path.resolve(meta.root, relPath);
  if (!abs.startsWith(path.resolve(meta.root) + path.sep)) return null;
  try {
    const [real, rootReal] = await Promise.all([realpath(abs), realpath(meta.root)]);
    if (!real.startsWith(rootReal + path.sep)) return null;
    const st = await stat(real);
    if (!st.isFile() || st.size > maxBytes) return null;
    return await readFile(real, 'utf8');
  } catch {
    return null;
  }
}
