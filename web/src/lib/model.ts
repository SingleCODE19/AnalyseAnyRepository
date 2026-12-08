import type { Finding, SceneData, SceneFile, Severity } from '../../../shared/types';
import { SEVERITIES } from '../../../shared/types';
import type { Filters, Overview } from '../types';

const SEV_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
export const sevRank = (s: Severity) => SEV_RANK[s];

/** Indexes derived once per analysis so panels and the 3D view never rescan the raw arrays. */
export interface Model {
  scene: SceneData;
  overview: Overview;
  files: SceneFile[];
  /** Findings per file (including findings that list the file as related). */
  findingsByFile: Map<number, Finding[]>;
  findingsByFolder: Map<number, Finding[]>;
  /** Highest security-finding severity per file (null = none). */
  securitySeverity: (Severity | null)[];
  /** Highest severity per file restricted to each category. */
  maxSeverityByCategory: Map<string, (Severity | null)[]>;
  incoming: number[][];
  outgoing: number[][];
  edgeIndex: Map<string, number>;
  /** File ids in each folder subtree. */
  subtreeFiles: (folder: number) => number[];
  folderOf: (file: number) => number;
  /** Folder ancestry from root to the folder itself. */
  folderChain: (folder: number) => number[];
  hotspotRank: Map<number, number>;
  layerLabel: Map<string, string>;
  languages: string[];
  categories: string[];
  maxComplexity: number;
  maxFanIn: number;
  maxCommits: number;
  hasGit: boolean;
  lastCommitMs: number | null;
}

export function buildModel(scene: SceneData, overview: Overview): Model {
  const n = scene.files.length;
  const findingsByFile = new Map<number, Finding[]>();
  const findingsByFolder = new Map<number, Finding[]>();
  const securitySeverity: (Severity | null)[] = new Array(n).fill(null);
  const maxSeverityByCategory = new Map<string, (Severity | null)[]>();
  const push = (m: Map<number, Finding[]>, k: number, f: Finding) => {
    const a = m.get(k);
    if (a) a.push(f);
    else m.set(k, [f]);
  };
  for (const f of overview.findings) {
    if (f.file != null) push(findingsByFile, f.file, f);
    if (f.folder != null) push(findingsByFolder, f.folder, f);
    for (const r of f.related ?? []) if (r.file !== f.file) push(findingsByFile, r.file, f);
    if (f.file == null) continue;
    let arr = maxSeverityByCategory.get(f.category);
    if (!arr) maxSeverityByCategory.set(f.category, (arr = new Array(n).fill(null)));
    if (!arr[f.file] || SEV_RANK[f.severity] > SEV_RANK[arr[f.file]!]) arr[f.file] = f.severity;
    if (f.category === 'security' && (!securitySeverity[f.file] || SEV_RANK[f.severity] > SEV_RANK[securitySeverity[f.file]!])) securitySeverity[f.file] = f.severity;
  }

  const incoming: number[][] = Array.from({ length: n }, () => []);
  const outgoing: number[][] = Array.from({ length: n }, () => []);
  const edgeIndex = new Map<string, number>();
  scene.edges.forEach((e, i) => {
    incoming[e.target].push(i);
    outgoing[e.source].push(i);
    edgeIndex.set(`${e.source}:${e.target}`, i);
  });

  const subtreeCache = new Map<number, number[]>();
  const subtreeFiles = (folder: number): number[] => {
    const hit = subtreeCache.get(folder);
    if (hit) return hit;
    const out: number[] = [];
    const stack = [folder];
    while (stack.length) {
      const d = scene.folders[stack.pop()!];
      if (!d) continue;
      out.push(...d.files);
      stack.push(...d.children);
    }
    subtreeCache.set(folder, out);
    return out;
  };
  const folderChain = (folder: number) => {
    const chain: number[] = [];
    let cur: number | null = folder;
    while (cur != null && scene.folders[cur]) {
      chain.unshift(cur);
      cur = scene.folders[cur].parent;
    }
    return chain;
  };

  const hotspotRank = new Map<number, number>();
  overview.git.hotspots?.forEach((h, i) => hotspotRank.set(h.file, i + 1));

  const langCount = new Map<string, number>();
  const catCount = new Map<string, number>();
  let maxComplexity = 0;
  let maxFanIn = 0;
  let maxCommits = 0;
  for (const f of scene.files) {
    langCount.set(f.language, (langCount.get(f.language) ?? 0) + 1);
    catCount.set(f.category, (catCount.get(f.category) ?? 0) + 1);
    if (f.complexity) maxComplexity = Math.max(maxComplexity, f.complexity.max);
    maxFanIn = Math.max(maxFanIn, f.fanIn);
    if (f.git) maxCommits = Math.max(maxCommits, f.git.commits);
  }

  return {
    scene,
    overview,
    files: scene.files,
    findingsByFile,
    findingsByFolder,
    securitySeverity,
    maxSeverityByCategory,
    incoming,
    outgoing,
    edgeIndex,
    subtreeFiles,
    folderOf: (file) => scene.files[file]?.folder ?? 0,
    folderChain,
    hotspotRank,
    layerLabel: new Map(scene.layers.map((l) => [l.id, l.label])),
    languages: [...langCount.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l),
    categories: [...catCount.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c),
    maxComplexity,
    maxFanIn,
    maxCommits,
    hasGit: overview.git.available,
    lastCommitMs: overview.git.lastCommitDate ? Date.parse(overview.git.lastCommitDate) : null,
  };
}

export function filtersActive(f: Filters): boolean {
  return (
    f.languages.length > 0 ||
    f.categories.length > 0 ||
    f.folder != null ||
    f.complexityMin != null ||
    f.complexityMax != null ||
    !!f.severity ||
    f.healthMax != null ||
    f.healthMin != null ||
    f.gitMinCommits != null ||
    f.gitRecentOnly ||
    !!f.findingCategory
  );
}

/** Returns a 0/1 mask of files matching every active filter (null when no filter is active). */
export function computeMatches(model: Model, f: Filters): Uint8Array | null {
  if (!filtersActive(f)) return null;
  const n = model.files.length;
  const out = new Uint8Array(n);
  const langs = f.languages.length ? new Set(f.languages) : null;
  const cats = f.categories.length ? new Set(f.categories) : null;
  let inFolder: Uint8Array | null = null;
  if (f.folder != null) {
    inFolder = new Uint8Array(n);
    for (const id of model.subtreeFiles(f.folder)) inFolder[id] = 1;
  }
  const minSev = f.severity ? SEV_RANK[f.severity] : 0;
  const catSev = f.findingCategory ? model.maxSeverityByCategory.get(f.findingCategory) ?? null : null;
  const recentCutoff = model.lastCommitMs != null ? model.lastCommitMs - 90 * 86400000 : null;
  for (let i = 0; i < n; i++) {
    const file = model.files[i];
    if (langs && !langs.has(file.language)) continue;
    if (cats && !cats.has(file.category)) continue;
    if (inFolder && !inFolder[i]) continue;
    if (f.complexityMin != null && !(file.complexity && file.complexity.max >= f.complexityMin)) continue;
    if (f.complexityMax != null && !(file.complexity && file.complexity.max <= f.complexityMax)) continue;
    if (f.healthMin != null && !(file.health != null && file.health >= f.healthMin)) continue;
    if (f.healthMax != null && !(file.health != null && file.health <= f.healthMax)) continue;
    if (f.findingCategory) {
      const s = catSev?.[i];
      if (!s) continue;
      if (minSev && SEV_RANK[s] < minSev) continue;
    } else if (minSev) {
      const counts = file.findingCounts;
      if (!SEVERITIES.some((s) => SEV_RANK[s] >= minSev && counts[s] > 0)) continue;
    }
    if (f.gitMinCommits != null && !(file.git && file.git.commits >= f.gitMinCommits)) continue;
    if (f.gitRecentOnly && !(file.git && recentCutoff != null && Date.parse(file.git.lastCommit) >= recentCutoff)) continue;
    out[i] = 1;
  }
  return out;
}
