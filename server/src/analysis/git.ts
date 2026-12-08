import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Cycle, FileGit, FileRecord, FolderRecord, GitAnalysis, GitCommit, GitContributor, GitDiffFile, GitDiffResult } from '../../../shared/types.ts';

/** Runs git with a fixed argument vector (never through a shell). Credentials are never passed here. */
export function runGit(cwd: string, args: string[], signal?: AbortSignal, maxBytes = 512 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      signal,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      size += d.length;
      if (size > maxBytes) {
        child.kill();
        reject(new Error('git output too large'));
        return;
      }
      chunks.push(d);
    });
    child.stderr.on('data', (d: Buffer) => (err += d.toString().slice(0, 2000)));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
      else reject(new Error(err.trim().split('\n').pop() || `git exited with ${code}`));
    });
  });
}

interface RawCommit {
  hash: string;
  author: string;
  date: string;
  ts: number;
  subject: string;
  changes: { path: string; added: number; deleted: number }[];
}

const SEP = '\x1e';
const FS = '\x1f';

function isoWeek(ts: number): string {
  const d = new Date(ts);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export async function analyzeGit(
  root: string,
  files: FileRecord[],
  folders: FolderRecord[],
  opts: { depth: number; signal?: AbortSignal; knownBranches?: string[] },
): Promise<GitAnalysis> {
  const empty = (reason: string): GitAnalysis => ({ available: false, reason, branches: [], totalCommitsAnalysed: 0, historyLimited: false, contributors: [], recentCommits: [], weekly: [], mostChanged: [], recentlyChanged: [], unusualChurn: [], hotspots: [], ownership: [], busFactor: null });
  if (!existsSync(path.join(root, '.git'))) return empty('No git metadata in this source (uploads without a .git folder have no history).');
  let top: string;
  try {
    top = (await runGit(root, ['rev-parse', '--show-toplevel'], opts.signal)).trim();
  } catch (e) {
    return empty(`git is not usable here: ${(e as Error).message}`);
  }
  // Paths in git output are relative to the repository top level; the analysed root may be a sub-directory.
  const prefix = path.relative(top, root).split(path.sep).join('/');
  const head = (await runGit(root, ['rev-parse', 'HEAD'], opts.signal).catch(() => '')).trim();
  if (!head) return empty('The repository has no commits.');
  const branch = (await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], opts.signal).catch(() => '')).trim();
  const shallow = (await runGit(root, ['rev-parse', '--is-shallow-repository'], opts.signal).catch(() => 'false')).trim() === 'true';
  let branches = opts.knownBranches ?? [];
  if (!branches.length) {
    const out = await runGit(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], opts.signal).catch(() => '');
    branches = [...new Set(out.split('\n').map((b) => b.trim().replace(/^origin\//, '')).filter((b) => b && b !== 'HEAD' && b !== 'origin'))];
  }

  const log = await runGit(root, ['log', `--max-count=${opts.depth}`, '--no-renames', '--numstat', '--date=iso-strict', `--format=${SEP}%H${FS}%aN${FS}%aI${FS}%s`, 'HEAD', ...(prefix ? ['--', '.'] : [])], opts.signal);
  const commits: RawCommit[] = [];
  for (const block of log.split(SEP)) {
    if (!block.trim()) continue;
    const nl = block.indexOf('\n');
    const header = nl < 0 ? block : block.slice(0, nl);
    const [hash, author, date, subject] = header.split(FS);
    const changes: RawCommit['changes'] = [];
    if (nl >= 0) {
      for (const line of block.slice(nl + 1).split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
        if (!m) continue;
        let p = m[3];
        if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1).replace(/\\(.)/g, '$1');
        if (prefix) {
          if (!p.startsWith(prefix + '/')) continue;
          p = p.slice(prefix.length + 1);
        }
        changes.push({ path: p, added: m[1] === '-' ? 0 : +m[1], deleted: m[2] === '-' ? 0 : +m[2] });
      }
    }
    commits.push({ hash, author, date, ts: Date.parse(date), subject: subject ?? '', changes });
  }
  if (!commits.length) return empty('No commits touch the analysed directory.');
  const limited = shallow || commits.length >= opts.depth;

  const byPath = new Map(files.map((f) => [f.path, f]));
  const newest = Math.max(...commits.map((c) => c.ts));
  const recentCut = newest - 90 * 86400000;

  interface Acc { commits: number; authors: Map<string, number>; added: number; deleted: number; first: number; last: number; firstD: string; lastD: string; recent: number }
  const perFile = new Map<number, Acc>();
  const contributors = new Map<string, GitContributor & { fileSet: Set<number> }>();
  const weekly = new Map<string, { commits: number; added: number; deleted: number }>();

  for (const c of commits) {
    let added = 0;
    let deleted = 0;
    let ct = contributors.get(c.author);
    if (!ct) {
      ct = { name: c.author, commits: 0, added: 0, deleted: 0, files: 0, first: c.date, last: c.date, fileSet: new Set() };
      contributors.set(c.author, ct);
    }
    ct.commits++;
    if (c.date < ct.first) ct.first = c.date;
    if (c.date > ct.last) ct.last = c.date;
    for (const ch of c.changes) {
      added += ch.added;
      deleted += ch.deleted;
      const f = byPath.get(ch.path);
      if (!f) continue;
      ct.fileSet.add(f.id);
      let a = perFile.get(f.id);
      if (!a) {
        a = { commits: 0, authors: new Map(), added: 0, deleted: 0, first: c.ts, last: c.ts, firstD: c.date, lastD: c.date, recent: 0 };
        perFile.set(f.id, a);
      }
      a.commits++;
      a.added += ch.added;
      a.deleted += ch.deleted;
      a.authors.set(c.author, (a.authors.get(c.author) ?? 0) + 1);
      if (c.ts < a.first) [a.first, a.firstD] = [c.ts, c.date];
      if (c.ts > a.last) [a.last, a.lastD] = [c.ts, c.date];
      if (c.ts >= recentCut) a.recent++;
    }
    ct.added += added;
    ct.deleted += deleted;
    const wk = isoWeek(c.ts);
    const w = weekly.get(wk) ?? { commits: 0, added: 0, deleted: 0 };
    w.commits++;
    w.added += added;
    w.deleted += deleted;
    weekly.set(wk, w);
  }

  for (const [id, a] of perFile) {
    let topAuthor = '';
    let topN = 0;
    for (const [name, n] of a.authors) if (n > topN) [topAuthor, topN] = [name, n];
    const g: FileGit = { commits: a.commits, authors: a.authors.size, added: a.added, deleted: a.deleted, firstCommit: a.firstD, lastCommit: a.lastD, topAuthor, topAuthorShare: Math.round((topN / a.commits) * 100) / 100, recentCommits: a.recent };
    files[id].git = g;
  }

  // Fill gaps so the activity chart has a continuous time axis.
  const weeks = [...weekly.keys()].sort();
  const weeklyArr: GitAnalysis['weekly'] = [];
  if (weeks.length) {
    for (let t = Date.parse(weeks[0]); t <= Date.parse(weeks[weeks.length - 1]); t += 7 * 86400000) {
      const k = new Date(t).toISOString().slice(0, 10);
      weeklyArr.push({ week: k, ...(weekly.get(k) ?? { commits: 0, added: 0, deleted: 0 }) });
    }
  }

  const changed = [...perFile.entries()];
  const mostChanged = changed.sort((a, b) => b[1].commits - a[1].commits || b[1].added + b[1].deleted - (a[1].added + a[1].deleted)).slice(0, 50).map(([id]) => id);
  const recentlyChanged = [...perFile.entries()].sort((a, b) => b[1].last - a[1].last).slice(0, 50).map(([id]) => id);

  // Unusual churn: statistical outliers of log(lines changed) among changed files (z > 2), with a minimum size.
  const churn = [...perFile.entries()].map(([id, a]) => [id, a.added + a.deleted] as const).filter(([, c]) => c > 0);
  const logs = churn.map(([, c]) => Math.log1p(c));
  const mean = logs.reduce((s, x) => s + x, 0) / (logs.length || 1);
  const sd = Math.sqrt(logs.reduce((s, x) => s + (x - mean) ** 2, 0) / (logs.length || 1));
  const unusualChurn = sd > 0 ? churn.filter(([, c]) => (Math.log1p(c) - mean) / sd > 2 && c >= 300).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([id]) => id) : [];

  // Hotspots: change frequency x complexity (both normalised to the repository maximum).
  const maxCommits = Math.max(1, ...[...perFile.values()].map((a) => a.commits));
  const cx = (f: FileRecord) => f.complexity?.total ?? 0;
  const maxCx = Math.max(1, ...files.map(cx));
  const hotspots = [...perFile.entries()]
    .map(([id, a]) => ({ file: id, commits: a.commits, complexity: cx(files[id]), score: Math.round((a.commits / maxCommits) * (cx(files[id]) / maxCx) * 1000) / 10 }))
    .filter((h) => h.complexity > 0 && h.commits > 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 30);

  // Ownership per folder (depth <= 2), by commits touching files in the subtree.
  const ownership: GitAnalysis['ownership'] = [];
  for (const folder of folders) {
    if (folder.depth > 2 || folder.totalFiles < 2) continue;
    const pre = folder.path ? folder.path + '/' : '';
    const authors = new Map<string, number>();
    let total = 0;
    for (const [id, a] of perFile) {
      if (pre && !files[id].path.startsWith(pre)) continue;
      for (const [name, n] of a.authors) {
        authors.set(name, (authors.get(name) ?? 0) + n);
        total += n;
      }
    }
    if (!total) continue;
    const [topAuthor, n] = [...authors].sort((x, y) => y[1] - x[1])[0];
    ownership.push({ folder: folder.id, topAuthor, share: Math.round((n / total) * 100) / 100, authors: authors.size });
  }

  // Bus factor (commit-based estimate): fewest authors that together account for > 50% of analysed commits.
  const sortedAuthors = [...contributors.values()].sort((a, b) => b.commits - a.commits);
  let acc = 0;
  let busFactor = 0;
  for (const a of sortedAuthors) {
    acc += a.commits;
    busFactor++;
    if (acc > commits.length / 2) break;
  }

  const recentCommits: GitCommit[] = commits.slice(0, 100).map((c) => ({ hash: c.hash, author: c.author, date: c.date, subject: c.subject.slice(0, 200), files: c.changes.length, added: c.changes.reduce((s, x) => s + x.added, 0), deleted: c.changes.reduce((s, x) => s + x.deleted, 0) }));

  return {
    available: true,
    head,
    branch: branch && branch !== 'HEAD' ? branch : undefined,
    branches: branches.slice(0, 500),
    totalCommitsAnalysed: commits.length,
    historyLimited: limited,
    firstCommitDate: commits[commits.length - 1].date,
    lastCommitDate: commits[0].date,
    contributors: sortedAuthors.map(({ fileSet, ...c }) => ({ ...c, files: fileSet.size })),
    recentCommits,
    weekly: weeklyArr,
    mostChanged,
    recentlyChanged,
    unusualChurn,
    hotspots,
    ownership,
    busFactor: sortedAuthors.length ? busFactor : null,
  };
}

const SAFE_REF_RE = /^[A-Za-z0-9._/~^-]{1,120}$/;

export function validateGitRef(ref: string): string | null {
  const clean = ref.trim();
  if (!clean || clean.startsWith('-') || clean.includes('..') || clean.includes('@{') || !SAFE_REF_RE.test(clean)) {
    return null;
  }
  return clean;
}

export function parseGitDiffNumstat(
  numstatOut: string,
  statusOut: string,
  files: FileRecord[],
  cycles: Cycle[],
  prefix = '',
): GitDiffFile[] {
  const statusMap = new Map<string, 'added' | 'modified' | 'deleted'>();
  for (const line of statusOut.split('\n')) {
    const m = /^([AMD])[0-9]*\t(.+)$/.exec(line.trim());
    if (!m) continue;
    let p = m[2];
    if (prefix) {
      if (!p.startsWith(prefix + '/')) continue;
      p = p.slice(prefix.length + 1);
    }
    statusMap.set(p, m[1] === 'A' ? 'added' : m[1] === 'D' ? 'deleted' : 'modified');
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  const cycleFiles = new Set(cycles.flatMap((c) => c.files));
  const out: GitDiffFile[] = [];

  for (const line of numstatOut.split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    let p = m[3];
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1).replace(/\\(.)/g, '$1');
    if (prefix) {
      if (!p.startsWith(prefix + '/')) continue;
      p = p.slice(prefix.length + 1);
    }
    const rec = byPath.get(p);
    out.push({
      path: p,
      file: rec ? rec.id : null,
      status: statusMap.get(p) ?? 'modified',
      added: m[1] === '-' ? 0 : +m[1],
      deleted: m[2] === '-' ? 0 : +m[2],
      inCycle: rec ? cycleFiles.has(rec.id) : false,
      complexity: rec?.complexity?.total ?? null,
    });
  }
  return out.sort((a, b) => b.added + b.deleted - (a.added + a.deleted));
}

export async function analyzeGitDiff(
  root: string,
  baseRef: string,
  headRef: string,
  files: FileRecord[],
  cycles: Cycle[],
  signal?: AbortSignal,
): Promise<GitDiffResult> {
  const base = validateGitRef(baseRef);
  const head = validateGitRef(headRef);
  if (!base || !head) throw new Error('Invalid git ref format.');
  if (!existsSync(path.join(root, '.git'))) throw new Error('No git metadata in this repository.');

  const top = (await runGit(root, ['rev-parse', '--show-toplevel'], signal)).trim();
  const prefix = path.relative(top, root).split(path.sep).join('/');
  const range = `${base}..${head}`;
  const [numstatOut, statusOut] = await Promise.all([
    runGit(root, ['diff', '--no-renames', '--numstat', range, '--', '.'], signal),
    runGit(root, ['diff', '--no-renames', '--name-status', range, '--', '.'], signal),
  ]);
  const diffFiles = parseGitDiffNumstat(numstatOut, statusOut, files, cycles, prefix);
  return {
    base,
    head,
    totalAdded: diffFiles.reduce((s, f) => s + f.added, 0),
    totalDeleted: diffFiles.reduce((s, f) => s + f.deleted, 0),
    files: diffFiles,
  };
}
