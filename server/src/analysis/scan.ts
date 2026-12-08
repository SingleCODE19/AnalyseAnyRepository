import fs from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

export const DEFAULT_EXCLUDES = [
  'node_modules/',
  'bower_components/',
  'jspm_packages/',
  'vendor/',
  '.git/',
  '.hg/',
  '.svn/',
  'dist/',
  'build/',
  'out/',
  'target/',
  '**/bin/Debug/',
  '**/bin/Release/',
  '**/obj/',
  '.next/',
  '.nuxt/',
  '.output/',
  '.svelte-kit/',
  '.turbo/',
  '.vercel/',
  '.cache/',
  '.parcel-cache/',
  'coverage/',
  '.nyc_output/',
  '__pycache__/',
  '.venv/',
  'venv/',
  '.tox/',
  '.eggs/',
  '*.egg-info/',
  '.mypy_cache/',
  '.pytest_cache/',
  '.ruff_cache/',
  '.gradle/',
  '.idea/',
  '.vscode/',
  '.terraform/',
  'Pods/',
  'DerivedData/',
  '.dart_tool/',
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.pyc',
  '.DS_Store',
];

export interface ScannedFile {
  path: string;
  abs: string;
  size: number;
}

export interface ScanResult {
  files: ScannedFile[];
  dirs: string[];
  excludedDirs: string[];
  excludedFiles: number;
  truncated: boolean;
}

export interface ScanOptions {
  exclude: string[];
  respectGitignore: boolean;
  maxFiles: number;
  signal?: AbortSignal;
}

/** Walks a repository checkout, honouring exclusion patterns and (optionally) nested .gitignore files. Never follows symlinks. */
export async function scanRepository(root: string, opts: ScanOptions): Promise<ScanResult> {
  const userIg = ignore().add(opts.exclude);
  const files: ScannedFile[] = [];
  const dirs: string[] = [];
  const excludedDirs: string[] = [];
  let excludedFiles = 0;
  let truncated = false;

  type Frame = { rel: string; ignores: { base: string; ig: Ignore }[] };
  const stack: Frame[] = [{ rel: '', ignores: [] }];

  while (stack.length) {
    opts.signal?.throwIfAborted();
    const { rel, ignores } = stack.pop()!;
    const absDir = rel ? path.join(root, rel) : root;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    let scoped = ignores;
    if (opts.respectGitignore && entries.some((e) => e.name === '.gitignore' && e.isFile())) {
      try {
        const content = await fs.readFile(path.join(absDir, '.gitignore'), 'utf8');
        scoped = [...ignores, { base: rel, ig: ignore().add(content) }];
      } catch {
        /* unreadable .gitignore: ignore */
      }
    }
    // Python virtualenvs are detected by their marker file regardless of folder name.
    if (rel && entries.some((e) => e.name === 'pyvenv.cfg')) {
      excludedDirs.push(rel);
      continue;
    }
    if (rel) dirs.push(rel);

    const statJobs: Promise<void>[] = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const isDir = e.isDirectory();
      if (!isDir && !e.isFile()) continue;
      if (e.name === '.git' && isDir) continue;
      const testPath = isDir ? childRel + '/' : childRel;
      let excluded = userIg.ignores(testPath);
      if (!excluded) {
        for (const { base, ig } of scoped) {
          const r = base ? testPath.slice(base.length + 1) : testPath;
          if (r && ig.ignores(r)) {
            excluded = true;
            break;
          }
        }
      }
      if (excluded) {
        if (isDir) excludedDirs.push(childRel);
        else excludedFiles++;
        continue;
      }
      if (isDir) {
        stack.push({ rel: childRel, ignores: scoped });
      } else {
        if (files.length >= opts.maxFiles) {
          truncated = true;
          continue;
        }
        const abs = path.join(root, childRel);
        const rec: ScannedFile = { path: childRel, abs, size: 0 };
        files.push(rec);
        statJobs.push(
          fs.lstat(abs).then(
            (st) => {
              rec.size = st.size;
            },
            () => undefined,
          ),
        );
      }
    }
    await Promise.all(statJobs);
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  dirs.sort();
  excludedDirs.sort();
  return { files, dirs, excludedDirs, excludedFiles, truncated };
}
