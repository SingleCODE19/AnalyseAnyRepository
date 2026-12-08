import { create } from 'zustand';
import type { AnalysisListItem, JobProgress, SceneData } from '../../shared/types';
import { api } from './api';
import { buildModel, type Model } from './lib/model';
import type { Engine } from './three/engine';
import type { LayoutInput, LayoutOutput } from './three/layout.worker';
import { DEFAULT_VIEW, EMPTY_FILTERS, type AppConfig, type Filters, type Mode, type Overview, type Selection, type ViewSettings } from './types';

export type BottomTab = 'findings' | 'dependencies' | 'cycles' | 'hotspots' | 'diff' | 'endpoints' | 'console';
export type RightTab = 'details' | 'assistant';

export interface ConsoleEntry {
  t: number;
  level: 'info' | 'warn' | 'error';
  msg: string;
}

interface LoadState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  message?: string;
}

interface State {
  config: AppConfig | null;
  configError: string | null;
  analyses: AnalysisListItem[];
  analysisId: string | null;
  overview: Overview | null;
  model: Model | null;
  layout: LayoutOutput | null;
  load: LoadState;
  activeJob: JobProgress | null;

  view: 'scene' | 'dashboard';
  mode: Mode;
  selection: Selection;
  /** Folder the user "entered" (double-click); drives the breadcrumb. */
  focusFolder: number | null;
  filters: Filters;
  settings: ViewSettings;
  rightTab: RightTab;
  rightOpen: boolean;
  leftOpen: boolean;
  bottomTab: BottomTab;
  bottomOpen: boolean;
  /** Request for the inspector to show a line range (nonce forces re-scroll). */
  sourceTarget: { file: number; line: number; endLine?: number; nonce: number } | null;
  checkedFindings: Set<string>;
  console: ConsoleEntry[];
  dialog: null | 'export' | 'settings' | 'shortcuts';
  lod: boolean;
  assistantSeed: { text: string; nonce: number } | null;
}

interface Actions {
  init: () => Promise<void>;
  refreshAnalyses: () => Promise<void>;
  openAnalysis: (id: string, restore?: Selection) => Promise<void>;
  closeAnalysis: () => void;
  setActiveJob: (j: JobProgress | null) => void;
  setView: (v: State['view']) => void;
  setMode: (m: Mode) => void;
  select: (sel: Selection, opts?: { fly?: boolean; reveal?: boolean }) => void;
  enterFolder: (folder: number | null) => void;
  setFilters: (f: Partial<Filters>) => void;
  resetFilters: () => void;
  setSettings: (s: Partial<ViewSettings>) => void;
  openSource: (file: number, line: number, endLine?: number) => void;
  setRightTab: (t: RightTab) => void;
  setBottom: (t: BottomTab | null) => void;
  toggleFinding: (id: string, on?: boolean) => void;
  setCheckedFindings: (ids: string[]) => void;
  log: (level: ConsoleEntry['level'], msg: string) => void;
  setDialog: (d: State['dialog']) => void;
  setPanels: (p: Partial<Pick<State, 'leftOpen' | 'rightOpen' | 'bottomOpen'>>) => void;
  setLod: (on: boolean) => void;
  askAssistant: (text: string) => void;
}

let engineRef: Engine | null = null;
export const setEngine = (e: Engine | null) => {
  engineRef = e;
};
export const getEngine = () => engineRef;

const SETTINGS_KEY = 'repo-atlas:view-settings';
function loadSettings(): ViewSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_VIEW, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return DEFAULT_VIEW;
}

export function runLayout(scene: SceneData): Promise<LayoutOutput> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./three/layout.worker.ts', import.meta.url), { type: 'module' });
    const input: LayoutInput = {
      folders: scene.folders.map((f) => ({ id: f.id, parent: f.parent, children: f.children, files: f.files, name: f.name })),
      files: scene.files.map((f) => ({
        id: f.id,
        name: f.name,
        layer: f.layer,
        module: f.module,
        value: f.binary ? Math.max(1, Math.min(200, f.size / 2000)) : Math.max(1, f.lines.total),
      })),
      layerOrder: ['ui', 'state', 'api', 'auth', 'service', 'integration', 'core', 'data', 'util', 'config', 'infra', 'test', 'docs', 'assets'],
      layerLabels: Object.fromEntries(scene.layers.map((l) => [l.id, l.label])),
    };
    worker.onmessage = (e: MessageEvent<LayoutOutput>) => {
      resolve(e.data);
      worker.terminate();
    };
    worker.onerror = (e) => {
      reject(new Error(e.message || 'Layout worker failed'));
      worker.terminate();
    };
    worker.postMessage(input);
  });
}

function writeHash(id: string | null, sel: Selection) {
  let h = id ? `#/a/${encodeURIComponent(id)}` : '#/';
  if (id && sel?.kind === 'file') h += `/file/${sel.id}`;
  else if (id && sel?.kind === 'folder') h += `/folder/${sel.id}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}

export function parseHash(): { id: string | null; sel: Selection } {
  const m = /^#\/a\/([^/]+)(?:\/(file|folder)\/(\d+))?/.exec(location.hash);
  if (!m) return { id: null, sel: null };
  const id = decodeURIComponent(m[1]);
  const sel: Selection = m[2] ? { kind: m[2] as 'file' | 'folder', id: Number(m[3]) } : null;
  return { id, sel };
}

let loadToken = 0;

export const useStore = create<State & Actions>((set, get) => ({
  config: null,
  configError: null,
  analyses: [],
  analysisId: null,
  overview: null,
  model: null,
  layout: null,
  load: { status: 'idle' },
  activeJob: null,
  view: 'scene',
  mode: 'structure',
  selection: null,
  focusFolder: null,
  filters: EMPTY_FILTERS,
  settings: loadSettings(),
  rightTab: 'details',
  rightOpen: true,
  leftOpen: true,
  bottomTab: 'findings',
  bottomOpen: false,
  sourceTarget: null,
  checkedFindings: new Set(),
  console: [],
  dialog: null,
  lod: false,
  assistantSeed: null,

  async init() {
    try {
      const config = await api.config();
      set({ config, configError: null });
    } catch (e) {
      set({ configError: `Cannot reach the analysis server: ${(e as Error).message}` });
      return;
    }
    await get().refreshAnalyses();
    const { id, sel } = parseHash();
    if (id) await get().openAnalysis(id, sel);
  },

  async refreshAnalyses() {
    try {
      set({ analyses: await api.analyses() });
    } catch (e) {
      get().log('error', `Could not list analyses: ${(e as Error).message}`);
    }
  },

  async openAnalysis(id, restore) {
    const token = ++loadToken;
    set({ analysisId: id, load: { status: 'loading', message: 'Loading analysis…' }, overview: null, model: null, layout: null, selection: null, focusFolder: null, filters: EMPTY_FILTERS, checkedFindings: new Set(), view: 'scene', lod: false });
    writeHash(id, null);
    try {
      const t0 = performance.now();
      const [overview, scene] = await Promise.all([api.overview(id), api.scene(id)]);
      if (token !== loadToken) return;
      set({ load: { status: 'loading', message: `Laying out ${scene.files.length.toLocaleString('en-US')} files…` } });
      const model = buildModel(scene, overview);
      const layout = await runLayout(scene);
      if (token !== loadToken) return;
      set({ overview, model, layout, load: { status: 'ready' } });
      get().log('info', `Opened ${overview.meta.name}: ${scene.files.length.toLocaleString('en-US')} files, ${scene.edges.length.toLocaleString('en-US')} dependency edges (loaded in ${Math.round(performance.now() - t0)} ms, layout ${Math.round(layout.ms)} ms)`);
      if (restore && ((restore.kind === 'file' && model.files[restore.id]) || (restore.kind === 'folder' && scene.folders[restore.id]))) {
        setTimeout(() => get().select(restore, { fly: true, reveal: true }), 50);
      }
    } catch (e) {
      if (token !== loadToken) return;
      set({ load: { status: 'error', message: (e as Error).message } });
      get().log('error', `Could not open analysis ${id}: ${(e as Error).message}`);
    }
  },

  closeAnalysis() {
    loadToken++;
    set({ analysisId: null, overview: null, model: null, layout: null, selection: null, load: { status: 'idle' }, focusFolder: null });
    writeHash(null, null);
    void get().refreshAnalyses();
  },

  setActiveJob: (j) => set({ activeJob: j }),
  setView: (v) => set({ view: v }),
  setMode: (m) => set({ mode: m }),

  select(sel, opts = {}) {
    const { model } = get();
    if (sel && model) {
      if (sel.kind === 'file' && !model.files[sel.id]) sel = null;
      if (sel && sel.kind === 'folder' && !model.scene.folders[sel.id]) sel = null;
    }
    set({ selection: sel, ...(sel && sel.kind !== 'edge' ? { rightTab: 'details' as const, rightOpen: true } : sel?.kind === 'edge' ? { rightTab: 'details' as const, rightOpen: true } : {}) });
    writeHash(get().analysisId, sel);
    if (opts.fly && sel) {
      const e = getEngine();
      if (sel.kind === 'file') e?.flyToFile(sel.id);
      else if (sel.kind === 'folder') e?.flyToFolder(sel.id);
      else if (sel.kind === 'edge') e?.flyToFiles([sel.source, sel.target]);
      if (get().view === 'dashboard') set({ view: 'scene' });
    }
  },

  enterFolder(folder) {
    set({ focusFolder: folder });
    const e = getEngine();
    if (folder == null) e?.resetCamera();
    else {
      e?.flyToFolder(folder);
      set({ selection: { kind: 'folder', id: folder } });
      writeHash(get().analysisId, { kind: 'folder', id: folder });
    }
  },

  setFilters: (f) => set({ filters: { ...get().filters, ...f } }),
  resetFilters: () => set({ filters: EMPTY_FILTERS }),

  setSettings(s) {
    const settings = { ...get().settings, ...s };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
    set({ settings });
  },

  openSource(file, line, endLine) {
    set({ sourceTarget: { file, line, endLine, nonce: Date.now() } });
    const sel = get().selection;
    if (!(sel?.kind === 'file' && sel.id === file)) get().select({ kind: 'file', id: file }, { fly: true });
    set({ rightTab: 'details', rightOpen: true });
  },

  setRightTab: (t) => set({ rightTab: t, rightOpen: true }),
  setBottom: (t) => set(t ? { bottomTab: t, bottomOpen: true } : { bottomOpen: false }),
  toggleFinding(id, on) {
    const s = new Set(get().checkedFindings);
    if (on ?? !s.has(id)) s.add(id);
    else s.delete(id);
    set({ checkedFindings: s });
  },
  setCheckedFindings: (ids) => set({ checkedFindings: new Set(ids) }),
  log: (level, msg) => set({ console: [...get().console.slice(-499), { t: Date.now(), level, msg }] }),
  setDialog: (d) => set({ dialog: d }),
  setPanels: (p) => set(p),
  setLod: (on) => set({ lod: on }),
  askAssistant: (text) => set({ assistantSeed: { text, nonce: Date.now() }, rightTab: 'assistant', rightOpen: true }),
}));
