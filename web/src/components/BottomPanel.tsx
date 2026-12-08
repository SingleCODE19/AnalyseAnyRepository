import { useEffect, useMemo, useRef, useState } from 'react';
import type { Finding, GitDiffResult, Severity } from '../../../shared/types';
import { SEVERITIES } from '../../../shared/types';
import { api } from '../api';
import { SEVERITY_LABEL } from '../lib/colors';
import { computeMatches, sevRank } from '../lib/model';
import { num, plural } from '../lib/format';
import { getEngine, useStore, type BottomTab } from '../store';
import { FileLink, Icon, IconButton, SeverityBadge, useVirtual } from './ui';

const ROW = 28;

export function BottomPanel() {
  const open = useStore((s) => s.bottomOpen);
  const tab = useStore((s) => s.bottomTab);
  const setBottom = useStore((s) => s.setBottom);
  const setPanels = useStore((s) => s.setPanels);
  const model = useStore((s) => s.model);
  const consoleLen = useStore((s) => s.console.filter((c) => c.level !== 'info').length);
  const [height, setHeight] = useState(300);
  const drag = useRef<{ y: number; h: number } | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      setHeight(Math.max(140, Math.min(window.innerHeight * 0.75, drag.current.h - (e.clientY - drag.current.y))));
    };
    const up = () => (drag.current = null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, []);

  if (!model) return <div className="bottom" />;
  const o = model.overview;
  const tabs: { id: BottomTab; label: string; count?: number }[] = [
    { id: 'findings', label: 'Findings', count: o.findings.length },
    { id: 'dependencies', label: 'Dependencies', count: o.externals.length },
    { id: 'cycles', label: 'Cycles', count: model.scene.cycles.length },
    { id: 'hotspots', label: 'Hotspots', count: o.git.available ? o.git.hotspots.length : undefined },
    { id: 'diff', label: 'Git Diff' },
    { id: 'endpoints', label: 'API endpoints', count: o.architecture.endpoints.length },
    { id: 'console', label: 'Console', count: consoleLen || undefined },
  ];
  return (
    <section className="bottom" style={{ height: open ? height : 37 }} aria-label="Analysis panel">
      {open && <div className="resize" onPointerDown={(e) => (drag.current = { y: e.clientY, h: height })} title="Drag to resize" />}
      <div className="bottom-head">
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={open && tab === t.id} className={`tab${open && tab === t.id ? ' on' : ''}`} onClick={() => (open && tab === t.id ? setPanels({ bottomOpen: false }) : setBottom(t.id))}>
              {t.label}
              {t.count != null && <span className="count">{t.count.toLocaleString('en-US')}</span>}
            </button>
          ))}
        </div>
        <IconButton small icon={open ? 'chevronDown' : 'chevronUp'} title={open ? 'Collapse panel (B)' : 'Expand panel (B)'} onClick={() => setPanels({ bottomOpen: !open })} />
      </div>
      {open && (
        <>
          {tab === 'findings' && <FindingsTab />}
          {tab === 'dependencies' && <DependenciesTab />}
          {tab === 'cycles' && <CyclesTab />}
          {tab === 'hotspots' && <HotspotsTab />}
          {tab === 'diff' && <GitDiffTab />}
          {tab === 'endpoints' && <EndpointsTab />}
          {tab === 'console' && <ConsoleTab />}
        </>
      )}
    </section>
  );
}

function ExportButtons({ kind, ids, label }: { kind: string; ids: (string | number)[] | null; label?: string }) {
  const analysisId = useStore((s) => s.analysisId);
  const log = useStore((s) => s.log);
  const run = async (fmt: 'json' | 'csv') => {
    if (!analysisId) return;
    try {
      await api.exportSelection(analysisId, kind, ids, fmt);
      log('info', `Exported ${ids ? ids.length : 'all'} ${kind} as ${fmt.toUpperCase()}`);
    } catch (e) {
      log('error', (e as Error).message);
    }
  };
  return (
    <span className="row" style={{ gap: 4 }}>
      <span className="faint" style={{ fontSize: 12 }}>
        {label ?? 'Export'}
      </span>
      <button className="btn small" onClick={() => void run('csv')} disabled={ids != null && ids.length === 0}>
        CSV
      </button>
      <button className="btn small" onClick={() => void run('json')} disabled={ids != null && ids.length === 0}>
        JSON
      </button>
    </span>
  );
}

/* -------------------------------------------------------------------- findings -------------------------------------------------------------------- */

type SortKey = 'severity' | 'category' | 'file' | 'confidence';

function FindingsTab() {
  const model = useStore((s) => s.model);
  const filters = useStore((s) => s.filters);
  const checked = useStore((s) => s.checkedFindings);
  const toggle = useStore((s) => s.toggleFinding);
  const setChecked = useStore((s) => s.setCheckedFindings);
  const openSource = useStore((s) => s.openSource);
  const select = useStore((s) => s.select);
  const [sevs, setSevs] = useState<Set<Severity>>(new Set());
  const [cat, setCat] = useState('');
  const [conf, setConf] = useState('');
  const [text, setText] = useState('');
  const [useFilters, setUseFilters] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'severity', dir: -1 });
  const [active, setActive] = useState<string | null>(null);
  const matches = useMemo(() => (model ? computeMatches(model, filters) : null), [model, filters]);

  const rows = useMemo(() => {
    if (!model) return [] as Finding[];
    const q = text.trim().toLowerCase();
    const list = model.overview.findings.filter((f) => {
      if (sevs.size && !sevs.has(f.severity)) return false;
      if (cat && f.category !== cat) return false;
      if (conf && f.confidence !== conf) return false;
      if (useFilters && matches && f.file != null && !matches[f.file]) return false;
      if (useFilters && matches && f.file == null && f.folder == null) return false;
      if (useFilters && matches && f.folder != null && filters.folder != null && !model.folderChain(f.folder).includes(filters.folder)) return false;
      if (q) {
        const p = f.file != null ? model.files[f.file].path : f.folder != null ? model.scene.folders[f.folder].path : '';
        if (!`${f.title} ${f.message} ${f.rule} ${p}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const path = (f: Finding) => (f.file != null ? model.files[f.file].path : f.folder != null ? model.scene.folders[f.folder].path : '');
    list.sort((a, b) => {
      let d = 0;
      if (sort.key === 'severity') d = sevRank(a.severity) - sevRank(b.severity) || (a.confidence === 'confirmed' ? 1 : 0) - (b.confidence === 'confirmed' ? 1 : 0);
      else if (sort.key === 'category') d = a.category.localeCompare(b.category);
      else if (sort.key === 'confidence') d = a.confidence.localeCompare(b.confidence);
      else d = path(a).localeCompare(path(b)) || (a.line ?? 0) - (b.line ?? 0);
      return d * sort.dir || path(a).localeCompare(path(b));
    });
    return list;
  }, [model, sevs, cat, conf, text, useFilters, matches, sort, filters.folder]);

  const v = useVirtual(rows.length, ROW);
  if (!model) return null;
  const cats = Object.entries(model.overview.summary.findingsByCategory).filter(([, n]) => n > 0);
  const cols = '22px 86px minmax(200px, 2.2fr) 110px 92px minmax(180px, 2fr) minmax(120px, 1fr)';
  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.id));
  const sortBtn = (key: SortKey, label: string) => (
    <button onClick={() => setSort({ key, dir: sort.key === key ? (-sort.dir as 1 | -1) : key === 'severity' ? -1 : 1 })}>
      {label}
      {sort.key === key && <Icon name={sort.dir === 1 ? 'chevronUp' : 'chevronDown'} size={11} />}
    </button>
  );

  const open = (f: Finding) => {
    setActive(f.id);
    if (f.file != null) openSource(f.file, f.line ?? 1, f.endLine);
    else if (f.folder != null) select({ kind: 'folder', id: f.folder }, { fly: true });
  };

  return (
    <>
      <div className="bottom-tools">
        {SEVERITIES.map((s) => (
          <button
            key={s}
            className={`chip${sevs.has(s) ? ' on' : ''}`}
            onClick={() => {
              const n = new Set(sevs);
              if (n.has(s)) n.delete(s);
              else n.add(s);
              setSevs(n);
            }}
          >
            {SEVERITY_LABEL[s]} <span className="n">{model.overview.summary.findings[s]}</span>
          </button>
        ))}
        <select className="select small" style={{ width: 150 }} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {cats.map(([c, n]) => (
            <option key={c} value={c}>
              {c} ({n})
            </option>
          ))}
        </select>
        <select className="select small" style={{ width: 140 }} value={conf} onChange={(e) => setConf(e.target.value)} aria-label="Confidence">
          <option value="">Any confidence</option>
          <option value="confirmed">Confirmed</option>
          <option value="heuristic">Heuristic</option>
        </select>
        <input className="input small" style={{ width: 180 }} placeholder="Filter text…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Filter findings" />
        {matches && (
          <label className="check" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={useFilters} onChange={(e) => setUseFilters(e.target.checked)} /> Apply explorer filters
          </label>
        )}
        <span className="grow faint" style={{ fontSize: 12 }}>
          {plural(rows.length, 'finding')}
          {checked.size ? ` · ${checked.size} selected` : ''}
        </span>
        {checked.size > 0 && (
          <button className="btn small ghost" onClick={() => setChecked([])}>
            Clear selection
          </button>
        )}
        <ExportButtons kind="findings" ids={checked.size ? [...checked] : rows.map((r) => r.id)} label={checked.size ? 'Export selected' : 'Export shown'} />
      </div>
      <div className="table-wrap" ref={v.ref}>
        <div className="vhead" style={{ gridTemplateColumns: cols }}>
          <input type="checkbox" aria-label="Select all shown" checked={allChecked} onChange={(e) => setChecked(e.target.checked ? [...new Set([...checked, ...rows.map((r) => r.id)])] : [...checked].filter((id) => !rows.some((r) => r.id === id)))} />
          {sortBtn('severity', 'Severity')}
          <span>Finding</span>
          {sortBtn('category', 'Category')}
          {sortBtn('confidence', 'Confidence')}
          {sortBtn('file', 'Location')}
          <span>Rule</span>
        </div>
        {rows.length === 0 && <div className="empty">{model.overview.findings.length ? 'No findings match these filters.' : 'No findings were reported for this repository.'}</div>}
        <div style={{ height: v.total, position: 'relative' }}>
          {rows.slice(v.start, v.end).map((f, k) => {
            const i = v.start + k;
            const loc = f.file != null ? `${model.files[f.file].path}${f.line ? ':' + f.line : ''}` : f.folder != null ? model.scene.folders[f.folder].path + '/' : 'repository';
            return (
              <div key={f.id} className={`vrow${active === f.id ? ' on' : ''}`} style={{ top: i * ROW, gridTemplateColumns: cols }} onClick={() => open(f)} title={`${f.message}${f.suggestion ? '\nSuggestion: ' + f.suggestion : ''}`}>
                <input type="checkbox" checked={checked.has(f.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(f.id)} aria-label={`Select ${f.title}`} />
                <span>
                  <SeverityBadge severity={f.severity} />
                </span>
                <span>{f.title}</span>
                <span>{f.category}</span>
                <span>
                  <span className={`conf ${f.confidence}`}>{f.confidence}</span>
                </span>
                <span className="mono" style={{ fontSize: 11.5 }}>
                  {loc}
                </span>
                <span className="faint mono" style={{ fontSize: 11 }}>
                  {f.rule}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/* -------------------------------------------------------------------- dependencies -------------------------------------------------------------------- */

type DepView = 'packages' | 'imports' | 'most-imported' | 'most-deps' | 'isolated';

function DependenciesTab() {
  const model = useStore((s) => s.model);
  const select = useStore((s) => s.select);
  const [view, setView] = useState<DepView>('packages');
  const [usage, setUsage] = useState('');
  const [text, setText] = useState('');
  const selection = useStore((s) => s.selection);

  const pkgRows = useMemo(() => {
    if (!model) return [];
    const q = text.toLowerCase();
    return model.overview.externals
      .filter((e) => (!usage || e.usage === usage) && (!q || e.name.toLowerCase().includes(q)))
      .sort((a, b) => b.importedBy.length - a.importedBy.length || a.name.localeCompare(b.name));
  }, [model, usage, text]);

  const fileRows = useMemo(() => {
    if (!model) return [];
    const q = text.toLowerCase();
    const files = model.files.filter((f) => !q || f.path.toLowerCase().includes(q));
    if (view === 'most-imported') return files.filter((f) => f.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).map((f) => f.id);
    if (view === 'most-deps') return files.filter((f) => f.fanOut > 0).sort((a, b) => b.fanOut - a.fanOut).map((f) => f.id);
    if (view === 'isolated') return files.filter((f) => f.fanIn === 0 && f.fanOut === 0 && f.category === 'source' && f.parsed === 'ast').map((f) => f.id);
    return [];
  }, [model, view, text]);

  const edgeRows = useMemo(() => {
    if (!model || view !== 'imports') return [];
    const q = text.toLowerCase();
    let list = model.scene.edges.map((e, i) => i);
    if (selection?.kind === 'file') list = [...model.incoming[selection.id], ...model.outgoing[selection.id]];
    if (q) list = list.filter((i) => `${model.files[model.scene.edges[i].source].path} ${model.files[model.scene.edges[i].target].path}`.toLowerCase().includes(q));
    return list;
  }, [model, view, text, selection]);

  const count = view === 'packages' ? pkgRows.length : view === 'imports' ? edgeRows.length : fileRows.length;
  const v = useVirtual(count, ROW);
  if (!model) return null;
  const USAGE: Record<string, string> = { used: 'Used', 'unused-heuristic': 'Possibly unused', implicit: 'Tooling / implicit', undeclared: 'Undeclared' };

  return (
    <>
      <div className="bottom-tools">
        <div className="segmented">
          {(
            [
              ['packages', 'External packages'],
              ['imports', selection?.kind === 'file' ? 'Imports of selection' : 'File imports'],
              ['most-imported', 'Most imported'],
              ['most-deps', 'Most dependencies'],
              ['isolated', 'Isolated'],
            ] as [DepView, string][]
          ).map(([id, l]) => (
            <button key={id} className={view === id ? 'on' : ''} onClick={() => setView(id)}>
              {l}
            </button>
          ))}
        </div>
        {view === 'packages' && (
          <select className="select small" style={{ width: 170 }} value={usage} onChange={(e) => setUsage(e.target.value)} aria-label="Usage">
            <option value="">All usage states</option>
            {Object.entries(USAGE).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        )}
        <input className="input small" style={{ width: 180 }} placeholder="Filter…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Filter" />
        <span className="grow faint" style={{ fontSize: 12 }}>
          {num(count)} rows
          {view === 'packages' && model.overview.meta.vulnerabilityCheck.status !== 'ok' && ` · vulnerability data: ${model.overview.meta.vulnerabilityCheck.status === 'skipped' ? 'not checked (enable in analysis options)' : 'check failed'}`}
        </span>
        {view === 'packages' ? <ExportButtons kind="dependencies" ids={pkgRows.map((r) => r.name)} label="Export shown" /> : view !== 'imports' ? <ExportButtons kind="files" ids={fileRows} label="Export shown" /> : null}
      </div>
      <div className="table-wrap" ref={v.ref}>
        {view === 'packages' && (
          <>
            <div className="vhead" style={{ gridTemplateColumns: PKG_COLS }}>
              <span>Package</span>
              <span>Ecosystem</span>
              <span>Version</span>
              <span>Status</span>
              <span className="num">Files</span>
              <span className="num">Imports</span>
              <span>Declared in</span>
              <span>Vulnerabilities</span>
            </div>
            {!pkgRows.length && <div className="empty">No external packages.</div>}
            <div style={{ height: v.total, position: 'relative' }}>
              {pkgRows.slice(v.start, v.end).map((e, k) => (
                <div
                  key={e.name + e.ecosystem}
                  className="vrow"
                  style={{ top: (v.start + k) * ROW, gridTemplateColumns: PKG_COLS }}
                  onClick={() => {
                    if (e.importedBy.length === 1) select({ kind: 'file', id: e.importedBy[0] }, { fly: true });
                    else getEngine()?.flyToFiles(e.importedBy);
                  }}
                  title={e.importedBy.length ? `Imported by:\n${e.importedBy.slice(0, 15).map((f) => model.files[f].path).join('\n')}` : 'Not imported by any analysed file'}
                >
                  <span className="mono">{e.name}</span>
                  <span>{e.ecosystem}</span>
                  <span className="mono">{e.version ?? '—'}</span>
                  <span>
                    <span className={`tag${e.usage === 'undeclared' ? ' crit' : e.usage === 'unused-heuristic' ? ' warn' : ''}`}>{USAGE[e.usage]}</span>
                    {e.dev ? <span className="tag" style={{ marginLeft: 4 }}>dev</span> : null}
                  </span>
                  <span className="num">{e.importedBy.length}</span>
                  <span className="num">{e.importCount}</span>
                  <span className="mono faint">{e.declaredIn.join(', ') || '—'}</span>
                  <span>{e.vulnerabilities == null ? <span className="faint">not checked</span> : e.vulnerabilities.length ? e.vulnerabilities.map((x) => x.id).join(', ') : 'none known'}</span>
                </div>
              ))}
            </div>
          </>
        )}
        {view === 'imports' && (
          <>
            <div className="vhead" style={{ gridTemplateColumns: EDGE_COLS }}>
              <span>Importing file</span>
              <span>Imported file</span>
              <span>Kind</span>
              <span>Lines</span>
              <span>Cycle</span>
            </div>
            {!edgeRows.length && <div className="empty">No internal imports.</div>}
            <div style={{ height: v.total, position: 'relative' }}>
              {edgeRows.slice(v.start, v.end).map((ei, k) => {
                const e = model.scene.edges[ei];
                return (
                  <div key={ei} className="vrow" style={{ top: (v.start + k) * ROW, gridTemplateColumns: EDGE_COLS }} onClick={() => select({ kind: 'edge', source: e.source, target: e.target }, { fly: true })} title="Click to see why this dependency exists">
                    <span className="mono">{model.files[e.source].path}</span>
                    <span className="mono">{model.files[e.target].path}</span>
                    <span>
                      {e.kinds.join(', ')}
                      {e.typeOnly ? ' (types)' : ''}
                    </span>
                    <span className="mono">{e.lines.slice(0, 5).join(', ')}</span>
                    <span>{e.inCycle ? <span className="tag crit">cycle</span> : ''}</span>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {(view === 'most-imported' || view === 'most-deps' || view === 'isolated') && (
          <>
            <div className="vhead" style={{ gridTemplateColumns: FILE_COLS }}>
              <span>File</span>
              <span className="num">Imported by</span>
              <span className="num">Imports</span>
              <span>Layer</span>
              <span>Module</span>
            </div>
            {!fileRows.length && <div className="empty">{view === 'isolated' ? 'Every parsed source file imports or is imported by another file.' : 'No files.'}</div>}
            {view === 'isolated' && fileRows.length > 0 && <div className="empty" style={{ textAlign: 'left', padding: '6px 10px' }}>Parsed source files with no internal imports in either direction. They may be entry points, scripts, or dead code: verify before removing.</div>}
            <div style={{ height: v.total, position: 'relative' }}>
              {fileRows.slice(v.start, v.end).map((id, k) => {
                const f = model.files[id];
                return (
                  <div key={id} className="vrow" style={{ top: (v.start + k) * ROW, gridTemplateColumns: FILE_COLS }} onClick={() => select({ kind: 'file', id }, { fly: true })}>
                    <span className="mono">{f.path}</span>
                    <span className="num">{f.fanIn}</span>
                    <span className="num">{f.fanOut}</span>
                    <span>{model.layerLabel.get(f.layer) ?? f.layer}</span>
                    <span className="mono">{f.module}</span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}
const PKG_COLS = 'minmax(160px,1.4fr) 80px 110px 170px 60px 70px minmax(120px,1fr) minmax(120px,1fr)';
const EDGE_COLS = 'minmax(200px,2fr) minmax(200px,2fr) 120px 120px 70px';
const FILE_COLS = 'minmax(260px,3fr) 100px 80px 160px minmax(100px,1fr)';

/* -------------------------------------------------------------------- cycles / hotspots / endpoints / console -------------------------------------------------------------------- */

function CyclesTab() {
  const model = useStore((s) => s.model);
  const select = useStore((s) => s.select);
  const setMode = useStore((s) => s.setMode);
  if (!model) return null;
  const cycles = [...model.scene.cycles].sort((a, b) => b.files.length - a.files.length);
  return (
    <div className="table-wrap">
      {!cycles.length ? (
        <div className="empty">No circular dependencies between runtime imports were found (type-only and lazy imports are excluded).</div>
      ) : (
        <div className="list" style={{ margin: 10 }}>
          {cycles.map((c) => (
            <button
              key={c.id}
              className="list-item"
              style={{ display: 'grid', gap: 3 }}
              onClick={() => {
                setMode('dependency');
                const first = c.path[0];
                if (first) select({ kind: 'edge', source: first.from, target: first.to });
                getEngine()?.flyToFiles(c.files);
              }}
            >
              <span>
                <span className="tag crit">{c.files.length} files</span>{' '}
                <span className="mono" style={{ fontSize: 12 }}>
                  {c.path.map((p) => model.files[p.from].name).join(' → ')} → {model.files[c.path[0]?.from ?? c.files[0]].name}
                </span>
              </span>
              <span className="faint mono" style={{ fontSize: 11 }}>
                {c.files
                  .slice(0, 8)
                  .map((f) => model.files[f].path)
                  .join(' · ')}
                {c.files.length > 8 ? ' …' : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function HotspotsTab() {
  const model = useStore((s) => s.model);
  const select = useStore((s) => s.select);
  const setMode = useStore((s) => s.setMode);
  const [view, setView] = useState<'hotspots' | 'changed' | 'churn' | 'recent'>('hotspots');
  if (!model) return null;
  const g = model.overview.git;
  if (!g.available) return <div className="empty">Git history is not available: {g.reason ?? 'the source has no .git directory.'}</div>;
  const ids = view === 'changed' ? g.mostChanged : view === 'churn' ? g.unusualChurn : view === 'recent' ? g.recentlyChanged : g.hotspots.map((h) => h.file);
  const cols = 'minmax(260px,3fr) 90px 90px 110px 120px';
  return (
    <>
      <div className="bottom-tools">
        <div className="segmented">
          {(
            [
              ['hotspots', 'Hotspots'],
              ['changed', 'Most changed'],
              ['churn', 'Unusual churn'],
              ['recent', 'Recently changed'],
            ] as const
          ).map(([id, l]) => (
            <button key={id} className={view === id ? 'on' : ''} onClick={() => setView(id)}>
              {l}
            </button>
          ))}
        </div>
        <span className="grow faint" style={{ fontSize: 12 }}>
          {view === 'hotspots' ? 'Hotspot score = change frequency × complexity: complex files that change often.' : view === 'churn' ? 'Files whose added+deleted lines are far above the repository norm.' : `${num(g.totalCommitsAnalysed)} commits analysed${g.historyLimited ? ' (history depth limited)' : ''}.`}
        </span>
        {view === 'hotspots' ? <ExportButtons kind="hotspots" ids={null} /> : <ExportButtons kind="files" ids={ids} label="Export shown" />}
      </div>
      <div className="table-wrap">
        <div className="vhead" style={{ gridTemplateColumns: cols }}>
          <span>File</span>
          <span className="num">{view === 'hotspots' ? 'Score' : 'Commits'}</span>
          <span className="num">Authors</span>
          <span className="num">Complexity</span>
          <span>Last change</span>
        </div>
        {!ids.length && <div className="empty">Nothing to show.</div>}
        {ids.slice(0, 500).map((id, i) => {
          const f = model.files[id];
          const h = view === 'hotspots' ? g.hotspots[i] : null;
          return (
            <div
              key={id}
              className="vrow"
              style={{ position: 'relative', gridTemplateColumns: cols }}
              onClick={() => {
                if (view === 'hotspots') setMode('git');
                select({ kind: 'file', id }, { fly: true });
              }}
            >
              <span className="mono">{f.path}</span>
              <span className="num">{h ? h.score.toFixed(1) : f.git?.commits ?? '—'}</span>
              <span className="num">{f.git?.authors ?? '—'}</span>
              <span className="num">{f.complexity ? f.complexity.total : '—'}</span>
              <span>{f.git ? f.git.lastCommit.slice(0, 10) : '—'}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

function EndpointsTab() {
  const model = useStore((s) => s.model);
  const openSource = useStore((s) => s.openSource);
  const [text, setText] = useState('');
  if (!model) return null;
  const q = text.toLowerCase();
  const eps = model.overview.architecture.endpoints.filter((e) => !q || `${e.method} ${e.path} ${model.files[e.file].path}`.toLowerCase().includes(q));
  const cols = '80px minmax(200px,2fr) minmax(220px,2fr) 110px 100px';
  return (
    <>
      <div className="bottom-tools">
        <input className="input small" style={{ width: 200 }} placeholder="Filter…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Filter endpoints" />
        <span className="grow faint" style={{ fontSize: 12 }}>
          Routes detected from framework conventions and route declarations.
        </span>
        <ExportButtons kind="endpoints" ids={null} />
      </div>
      <div className="table-wrap">
        <div className="vhead" style={{ gridTemplateColumns: cols }}>
          <span>Method</span>
          <span>Path</span>
          <span>Handler location</span>
          <span>Framework</span>
          <span>Confidence</span>
        </div>
        {!eps.length && <div className="empty">{model.overview.architecture.endpoints.length ? 'No endpoints match.' : 'No API endpoints were detected.'}</div>}
        {eps.slice(0, 2000).map((e, i) => (
          <div key={i} className="vrow" style={{ position: 'relative', gridTemplateColumns: cols }} onClick={() => openSource(e.file, e.line)}>
            <span>
              <span className="tag accent">{e.method}</span>
            </span>
            <span className="mono">{e.path}</span>
            <span className="mono">
              {model.files[e.file].path}:{e.line}
            </span>
            <span>{e.framework}</span>
            <span>
              <span className={`conf ${e.confidence}`}>{e.confidence}</span>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function ConsoleTab() {
  const entries = useStore((s) => s.console);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [entries.length]);
  return (
    <div className="table-wrap" ref={ref} style={{ padding: '6px 0' }}>
      {!entries.length && <div className="empty">No messages yet.</div>}
      {entries.map((e, i) => (
        <div key={i} className={`console-line ${e.level}`}>
          <span className="ts">{new Date(e.t).toLocaleTimeString()}</span>
          <span>{e.level}</span>
          <span>{e.msg}</span>
        </div>
      ))}
    </div>
  );
}


function GitDiffTab() {
  const analysisId = useStore((s) => s.analysisId);
  const model = useStore((s) => s.model);
  const [base, setBase] = useState('HEAD~5');
  const [head, setHead] = useState('HEAD');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitDiffResult | null>(null);

  if (!model || !analysisId) return null;
  if (!model.overview.git.available) {
    return <div className="empty">Git history is not available for this repository source.</div>;
  }

  const runDiff = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.diff(analysisId, base, head);
      setDiff(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', overflow: 'hidden' }}>
      <div className="row" style={{ padding: '8px 12px', gap: 8, borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <span className="faint" style={{ fontSize: 12 }}>Compare refs:</span>
        <input className="input" style={{ width: 140 }} value={base} onChange={(e) => setBase(e.target.value)} placeholder="Base ref (e.g. HEAD~5)" />
        <span className="faint">→</span>
        <input className="input" style={{ width: 140 }} value={head} onChange={(e) => setHead(e.target.value)} placeholder="Head ref (e.g. HEAD)" />
        <button className="btn primary" disabled={loading} onClick={() => void runDiff()}>{loading ? 'Comparing…' : 'Compare'}</button>
        {diff && (
          <span className="faint" style={{ fontSize: 12, marginLeft: 'auto' }}>
            {diff.files.length} changed files · <span style={{ color: 'var(--ok)' }}>+{diff.totalAdded}</span> / <span style={{ color: 'var(--danger)' }}>-{diff.totalDeleted}</span>
          </span>
        )}
      </div>
      <div style={{ overflow: 'auto', padding: '6px 12px' }}>
        {error && <div className="callout error" style={{ margin: '8px 0' }}>{error}</div>}
        {!diff && !error && <div className="empty">Enter two Git refs (branch, tag, or commit) and click Compare to inspect changed files and touched cycles.</div>}
        {diff && diff.files.length === 0 && <div className="empty">No differences between {diff.base} and {diff.head}.</div>}
        {diff && diff.files.length > 0 && (
          <div className="list">
            {diff.files.map((f) => (
              <div key={f.path} className="list-item" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                  <span className="badge">{f.status}</span>
                  {f.file != null ? <FileLink file={f.file} /> : <span className="mono" style={{ fontSize: 12 }}>{f.path}</span>}
                  {f.inCycle && <span className="badge" style={{ color: 'var(--danger)' }}>cycle</span>}
                </div>
                <div className="row mono" style={{ gap: 10, fontSize: 12, flexShrink: 0 }}>
                  {f.complexity != null && <span className="faint">CC {f.complexity}</span>}
                  <span style={{ color: 'var(--ok)' }}>+{f.added}</span>
                  <span style={{ color: 'var(--danger)' }}>-{f.deleted}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
