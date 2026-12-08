import type { Severity } from '../../../shared/types';
import type { Mode } from '../types';
import type { Model } from './model';

/**
 * Colour roles (validated with the dataviz palette validator against the #17191c surface, dark mode):
 *  - categorical identity: 8 fixed slots, assigned in order, tail folded into "Other"
 *  - sequential magnitude: one blue ramp, dark (low) to light (high) on the dark surface
 *  - status: good / warning / serious / critical, always shown with a text label
 */
export const CATEGORICAL = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const OTHER = '#6b7079';
export const NO_DATA = '#3d424a';
export const NEUTRAL = '#59606a';
export const SEQ_RAMP = ['#0f4a96', '#1b64be', '#257de0', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'];
export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' };
export const SEVERITY_COLOR: Record<Severity, string> = { critical: STATUS.critical, high: STATUS.serious, medium: STATUS.warning, low: '#6aabf1', info: NEUTRAL };
export const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };
export const INCOMING = '#338ced';
export const OUTGOING = '#e76624';
export const CYCLE = STATUS.critical;

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const RAMP_RGB = SEQ_RAMP.map(hexToRgb);

/** t in [0,1] -> colour on the sequential ramp. */
export function rampRgb(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (RAMP_RGB.length - 1);
  const i = Math.min(RAMP_RGB.length - 2, Math.floor(x));
  const f = x - i;
  const a = RAMP_RGB[i];
  const b = RAMP_RGB[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
export const rampHex = (t: number) => '#' + rampRgb(t).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');

/** Layer groups for the architecture mode: at most 7 identities + Other. */
export const LAYER_GROUPS: { id: string; label: string; layers: string[] }[] = [
  { id: 'ui', label: 'UI & state', layers: ['ui', 'state'] },
  { id: 'api', label: 'API, routing & auth', layers: ['api', 'auth'] },
  { id: 'service', label: 'Services & core', layers: ['service', 'core'] },
  { id: 'data', label: 'Data & integrations', layers: ['data', 'integration'] },
  { id: 'util', label: 'Utilities', layers: ['util'] },
  { id: 'config', label: 'Config & infra', layers: ['config', 'infra'] },
  { id: 'test', label: 'Tests', layers: ['test'] },
];
const LAYER_COLOR = new Map<string, string>();
LAYER_GROUPS.forEach((g, i) => g.layers.forEach((l) => LAYER_COLOR.set(l, CATEGORICAL[i])));
export const layerColor = (layer: string) => LAYER_COLOR.get(layer) ?? OTHER;

export function healthStatus(h: number | null): { color: string; label: string } {
  if (h == null) return { color: NO_DATA, label: 'Not available' };
  if (h >= 80) return { color: STATUS.good, label: 'Healthy' };
  if (h >= 60) return { color: STATUS.warning, label: 'Fair' };
  if (h >= 40) return { color: STATUS.serious, label: 'Poor' };
  return { color: STATUS.critical, label: 'Critical' };
}

export interface LegendItem {
  color: string;
  label: string;
  count?: number;
}
export interface Legend {
  title: string;
  kind: 'categorical' | 'sequential' | 'status';
  items: LegendItem[];
  /** For sequential legends: labelled ends of the ramp. */
  range?: { min: string; max: string; note?: string };
  height: string;
  notes: string[];
}

export interface ModeEncoding {
  /** Flat RGB array (3 per file). */
  colors: Float32Array;
  /** Normalised height 0..1 per file (scaled by the scene). */
  heights: Float32Array;
  legend: Legend;
  /** Human readable value of the mode's metric for a file (tooltips). */
  valueOf: (file: number) => string;
  /** When zoomed out on large repositories, a block shows the file with the highest priority (peak value); absent = majority colour. */
  priority?: Float32Array;
}

const log1p = Math.log1p;
const norm = (v: number, max: number) => (max > 0 ? log1p(Math.max(0, v)) / log1p(max) : 0);

export function languageSlots(model: Model): Map<string, string> {
  // Identity colours follow the language, assigned in fixed slot order by code volume (from the analysis summary).
  const slots = new Map<string, string>();
  const langs = model.overview.summary.languages.filter((l) => l.language !== 'Other' && l.language !== 'Binary');
  for (const l of langs) {
    if (slots.size >= 7) break;
    slots.set(l.language, CATEGORICAL[slots.size]);
  }
  return slots;
}

export function encodeMode(model: Model, mode: Mode): ModeEncoding {
  const files = model.files;
  const n = files.length;
  const colors = new Float32Array(n * 3);
  const heights = new Float32Array(n);
  const set = (i: number, hex: string) => {
    const [r, g, b] = hexToRgb(hex);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  };
  const setRgb = (i: number, c: [number, number, number]) => {
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  };
  let maxLines = 1;
  for (const f of files) maxLines = Math.max(maxLines, f.lines.total);
  const sizeHeight = (i: number) => {
    const f = files[i];
    return f.binary ? 0.05 : norm(f.lines.total, maxLines);
  };
  const counts = new Map<string, number>();
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);

  switch (mode) {
    case 'structure': {
      const slots = languageSlots(model);
      for (let i = 0; i < n; i++) {
        const lang = files[i].language;
        const c = slots.get(lang);
        set(i, c ?? OTHER);
        bump(c ? lang : 'Other');
        heights[i] = sizeHeight(i);
      }
      const items: LegendItem[] = [...slots.entries()].filter(([l]) => counts.get(l)).map(([l, c]) => ({ color: c, label: l, count: counts.get(l) }));
      if (counts.get('Other')) items.push({ color: OTHER, label: 'Other languages & files', count: counts.get('Other') });
      return {
        colors,
        heights,
        legend: { title: 'Language', kind: 'categorical', items, height: 'Lines in file (log scale)', notes: ['Platforms are folders; nesting follows the directory tree.', 'Footprint area is proportional to file size in lines.'] },
        valueOf: (i) => `${files[i].language} · ${files[i].lines.total.toLocaleString('en-US')} lines`,
      };
    }
    case 'dependency': {
      const max = Math.max(1, model.maxFanIn);
      let isolated = 0;
      for (let i = 0; i < n; i++) {
        const f = files[i];
        const code = f.languageType === 'programming' || f.languageType === 'markup';
        if (!code || f.category === 'docs' || f.category === 'data') {
          set(i, NO_DATA);
          heights[i] = 0.04;
          continue;
        }
        if (f.fanIn === 0 && f.fanOut === 0) {
          set(i, NEUTRAL);
          isolated++;
        } else setRgb(i, rampRgb(0.08 + 0.92 * norm(f.fanIn, max)));
        heights[i] = 0.06 + 0.94 * norm(f.fanIn, max);
      }
      return {
        colors,
        heights,
        priority: Float32Array.from(files, (f) => f.fanIn),
        legend: {
          title: 'Imported by (fan-in)',
          kind: 'sequential',
          items: [
            { color: NEUTRAL, label: 'No internal imports either way', count: isolated },
            { color: NO_DATA, label: 'Not code (docs, data, assets)' },
          ],
          range: { min: '0 files', max: `${max} files` },
          height: 'Number of files importing it (log scale)',
          notes: ['Arcs run from the importing file (dim end) to the imported file (bright end).', 'Red arcs are part of a circular dependency.'],
        },
        valueOf: (i) => `imported by ${files[i].fanIn} · imports ${files[i].fanOut}`,
      };
    }
    case 'complexity': {
      const max = Math.max(1, model.maxComplexity);
      let na = 0;
      for (let i = 0; i < n; i++) {
        const c = files[i].complexity;
        if (!c) {
          set(i, NO_DATA);
          heights[i] = 0.03;
          na++;
          continue;
        }
        setRgb(i, rampRgb(norm(c.max, max)));
      }
      let maxTotal = 1;
      for (const f of files) if (f.complexity) maxTotal = Math.max(maxTotal, f.complexity.total);
      for (let i = 0; i < n; i++) if (files[i].complexity) heights[i] = 0.05 + 0.95 * norm(files[i].complexity!.total, maxTotal);
      return {
        colors,
        heights,
        priority: Float32Array.from(files, (f) => (f.complexity ? f.complexity.max : -1)),
        legend: {
          title: 'Highest function complexity',
          kind: 'sequential',
          items: [{ color: NO_DATA, label: 'Not available (not parsed)', count: na }],
          range: { min: '1', max: String(max), note: 'cyclomatic, log scale' },
          height: 'Total cyclomatic complexity of the file',
          notes: ['Complexity is measured from the syntax tree of each function.'],
        },
        valueOf: (i) => {
          const c = files[i].complexity;
          return c ? `max CC ${c.max} · total ${c.total} · MI ${c.maintainability ?? 'not available'}` : 'Complexity not available';
        },
      };
    }
    case 'health': {
      for (let i = 0; i < n; i++) {
        const s = healthStatus(files[i].health);
        set(i, s.color);
        bump(s.label);
        heights[i] = sizeHeight(i);
      }
      const order = ['Healthy', 'Fair', 'Poor', 'Critical', 'Not available'];
      const colorOf: Record<string, string> = { Healthy: STATUS.good, Fair: STATUS.warning, Poor: STATUS.serious, Critical: STATUS.critical, 'Not available': NO_DATA };
      const range: Record<string, string> = { Healthy: '80–100', Fair: '60–79', Poor: '40–59', Critical: '0–39', 'Not available': '' };
      return {
        colors,
        heights,
        priority: Float32Array.from(files, (f) => (f.health == null ? -1 : 100 - f.health)),
        legend: {
          title: 'File health',
          kind: 'status',
          items: order.filter((k) => counts.get(k)).map((k) => ({ color: colorOf[k], label: range[k] ? `${k} (${range[k]})` : k, count: counts.get(k) })),
          height: 'Lines in file (log scale)',
          notes: ['Health combines complexity, maintainability, findings, duplication and size. It is a heuristic score.'],
        },
        valueOf: (i) => (files[i].health == null ? 'Health not available' : `health ${files[i].health}/100`),
      };
    }
    case 'security': {
      for (let i = 0; i < n; i++) {
        const s = model.securitySeverity[i];
        set(i, s ? SEVERITY_COLOR[s] : NEUTRAL);
        bump(s ?? 'none');
        heights[i] = sizeHeight(i);
      }
      const items: LegendItem[] = (['critical', 'high', 'medium', 'low', 'info'] as Severity[]).filter((s) => counts.get(s)).map((s) => ({ color: SEVERITY_COLOR[s], label: SEVERITY_LABEL[s], count: counts.get(s) }));
      items.push({ color: NEUTRAL, label: 'No security findings', count: counts.get('none') ?? 0 });
      const rank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
      return {
        colors,
        heights,
        priority: Float32Array.from(model.securitySeverity, (s) => (s ? rank[s] : 0)),
        legend: {
          title: 'Highest security severity',
          kind: 'status',
          items,
          height: 'Lines in file (log scale)',
          notes: ['Basic static checks only (secrets, unsafe calls, insecure config). Not a complete security audit.', 'Secret values are always redacted.'],
        },
        valueOf: (i) => {
          const s = model.securitySeverity[i];
          return s ? `${SEVERITY_LABEL[s]} security finding` : 'No security findings';
        },
      };
    }
    case 'git': {
      const max = Math.max(1, model.maxCommits);
      let na = 0;
      for (let i = 0; i < n; i++) {
        const g = files[i].git;
        if (!g) {
          set(i, NO_DATA);
          heights[i] = 0.03;
          na++;
          continue;
        }
        setRgb(i, rampRgb(0.05 + 0.95 * norm(g.commits, max)));
        heights[i] = 0.05 + 0.95 * norm(g.commits, max);
      }
      return {
        colors,
        heights,
        priority: Float32Array.from(files, (f) => (f.git ? f.git.commits : -1)),
        legend: {
          title: 'Commits touching the file',
          kind: 'sequential',
          items: [{ color: NO_DATA, label: model.hasGit ? 'No commits in analysed history' : 'Git history not available', count: na }],
          range: { min: '1', max: String(max), note: 'log scale' },
          height: 'Commit count (log scale)',
          notes: model.hasGit ? [`Based on ${model.overview.git.totalCommitsAnalysed.toLocaleString('en-US')} analysed commits${model.overview.git.historyLimited ? ' (history depth limited)' : ''}.`, 'Hotspots (change frequency × complexity) are ringed.'] : [model.overview.git.reason ?? 'No git history was available for this source.'],
        },
        valueOf: (i) => {
          const g = files[i].git;
          return g ? `${g.commits} commits · ${g.authors} authors · last ${g.lastCommit.slice(0, 10)}` : 'No git data';
        },
      };
    }
    case 'architecture': {
      for (let i = 0; i < n; i++) {
        const l = files[i].layer;
        const c = layerColor(l);
        set(i, c);
        const g = LAYER_GROUPS.find((x) => x.layers.includes(l));
        bump(g ? g.id : 'other');
        heights[i] = sizeHeight(i);
      }
      const items: LegendItem[] = LAYER_GROUPS.map((g, idx) => ({ color: CATEGORICAL[idx], label: g.label, count: counts.get(g.id) ?? 0 })).filter((x) => x.count);
      if (counts.get('other')) items.push({ color: OTHER, label: 'Docs & assets', count: counts.get('other') });
      return {
        colors,
        heights,
        legend: {
          title: 'Inferred layer',
          kind: 'categorical',
          items,
          height: 'Lines in file (log scale)',
          notes: ['Bands are layers; discs within a band are modules.', 'Layer assignment is heuristic (paths, imports, framework usage).'],
        },
        valueOf: (i) => `${model.layerLabel.get(files[i].layer) ?? files[i].layer} · module ${files[i].module}`,
      };
    }
  }
}

const encCache = new WeakMap<Model, Map<Mode, ModeEncoding>>();
/** Memoised per (model, mode) so the 3D view, tree and minimap share one encoding. */
export function getEncoding(model: Model, mode: Mode): ModeEncoding {
  let m = encCache.get(model);
  if (!m) encCache.set(model, (m = new Map()));
  let e = m.get(mode);
  if (!e) m.set(mode, (e = encodeMode(model, mode)));
  return e;
}
