import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { getEncoding, healthStatus, INCOMING, OUTGOING, CYCLE, SEQ_RAMP, SEVERITY_LABEL, type Legend as LegendT } from '../lib/colors';
import { computeMatches } from '../lib/model';
import { getEngine, setEngine, useStore } from '../store';
import { Engine, edgesAggregated, type Hit } from '../three/engine';
import { MODES, type Mode } from '../types';
import { compact, num } from '../lib/format';
import { Icon, IconButton } from './ui';
import { Minimap } from './Minimap';

interface TooltipState {
  hit: Hit;
  x: number;
  y: number;
}

export function SceneView() {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [engine, setEngineState] = useState<Engine | null>(null);
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [cameraTick, setCameraTick] = useState(0);
  const model = useStore((s) => s.model);
  const layout = useStore((s) => s.layout);
  const mode = useStore((s) => s.mode);
  const selection = useStore((s) => s.selection);
  const filters = useStore((s) => s.filters);
  const settings = useStore((s) => s.settings);
  const focusFolder = useStore((s) => s.focusFolder);
  const lod = useStore((s) => s.lod);
  const analysisId = useStore((s) => s.analysisId);

  const enc = useMemo(() => (model ? getEncoding(model, mode) : null), [model, mode]);
  const matches = useMemo(() => (model ? computeMatches(model, filters) : null), [model, filters]);

  // Create the engine once.
  useEffect(() => {
    if (!hostRef.current || !labelRef.current) return;
    let camRaf = 0;
    const e = new Engine(
      hostRef.current,
      labelRef.current,
      {
        hover: (hit, x, y) => setTip(hit && hit.kind !== 'symbol' ? { hit, x, y } : hit?.kind === 'symbol' ? { hit, x, y } : null),
        click: (hit) => {
          const st = useStore.getState();
          if (!hit) {
            st.select(null);
            return;
          }
          if (hit.kind === 'file') st.select({ kind: 'file', id: hit.id });
          else if (hit.kind === 'folder') st.select({ kind: 'folder', id: hit.id });
          else if (hit.kind === 'edge') st.select({ kind: 'edge', source: hit.source, target: hit.target });
          else if (hit.kind === 'symbol') {
            const s = e.getSymbol(hit.index);
            const sel = st.selection;
            if (s && sel?.kind === 'file') st.openSource(sel.id, s.startLine, s.endLine);
          } else if (hit.kind === 'group') {
            const g = st.layout?.architecture.groups[hit.index];
            const mod = g && st.model?.scene.modules.find((m) => m.name === g.label || m.id === g.label);
            if (mod?.folder != null) st.select({ kind: 'folder', id: mod.folder });
            e.flyToGroup(hit.index);
          }
        },
        dblclick: (hit) => {
          const st = useStore.getState();
          if (!hit) return;
          if (hit.kind === 'file') st.select({ kind: 'file', id: hit.id }, { fly: true });
          else if (hit.kind === 'folder') st.enterFolder(hit.id);
          else if (hit.kind === 'group') e.flyToGroup(hit.index);
          else if (hit.kind === 'edge') st.select({ kind: 'edge', source: hit.source, target: hit.target }, { fly: true });
          else if (hit.kind === 'symbol' && st.selection?.kind === 'file') e.flyToFile(st.selection.id);
        },
        camera: () => {
          if (!camRaf)
            camRaf = requestAnimationFrame(() => {
              camRaf = 0;
              setCameraTick((t) => t + 1);
            });
        },
        lod: (on) => useStore.getState().setLod(on),
      },
      useStore.getState().settings,
    );
    setEngine(e);
    setEngineState(e);
    return () => {
      cancelAnimationFrame(camRaf);
      setEngine(null);
      e.dispose();
    };
  }, []);

  // Data -> engine.
  const dataKey = useRef<unknown>(null);
  useEffect(() => {
    if (!engine || !model || !layout || !enc) return;
    if (dataKey.current !== layout) {
      dataKey.current = layout;
      engine.setData(model, layout, mode, enc);
      engine.setMatches(matches, filters.hideNonMatching);
      engine.setSelection(useStore.getState().selection);
    } else engine.setMode(mode, enc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, model, layout, enc]);

  useEffect(() => {
    engine?.setMatches(matches, filters.hideNonMatching);
  }, [engine, matches, filters.hideNonMatching]);

  // Auto-navigate to the files that match a filter.
  const lastFilterFly = useRef<string>('');
  useEffect(() => {
    if (!engine || !model || !matches) return;
    const key = JSON.stringify(filters);
    if (key === lastFilterFly.current) return;
    lastFilterFly.current = key;
    const ids: number[] = [];
    for (let i = 0; i < matches.length; i++) if (matches[i]) ids.push(i);
    if (ids.length && ids.length < model.files.length) {
      const t = setTimeout(() => engine.flyToFiles(ids), 250);
      return () => clearTimeout(t);
    }
  }, [engine, model, matches, filters]);

  useEffect(() => {
    engine?.setSelection(selection);
  }, [engine, selection]);

  useEffect(() => {
    engine?.setSettings(settings);
  }, [engine, settings]);

  // Load symbols of the selected file for the "floors" view.
  useEffect(() => {
    if (!engine || !analysisId || selection?.kind !== 'file' || !settings.symbols) return;
    const ac = new AbortController();
    let cancelled = false;
    api
      .file(analysisId, selection.id)
      .then((d) => {
        if (!cancelled) engine.setSymbols(selection.id, d.file.symbols);
      })
      .catch(() => {
        /* the inspector reports errors */
      });
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [engine, analysisId, selection, settings.symbols]);

  // Fullscreen tracking.
  useEffect(() => {
    const on = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };

  const chain = useMemo(() => {
    if (!model) return [];
    const sel = selection;
    const folder = sel?.kind === 'folder' ? sel.id : sel?.kind === 'file' ? model.files[sel.id]?.folder : focusFolder;
    return folder != null ? model.folderChain(folder) : [0];
  }, [model, selection, focusFolder]);

  // The first two children must stay identical in both branches: the engine owns the canvas inside hostRef and the label layer.
  if (!model)
    return (
      <div className="scene-host" ref={stageRef} style={{ background: '#141619' }}>
        <div className="scene-host" ref={hostRef} />
        <div className="label-layer" ref={labelRef} />
      </div>
    );

  const upOne = () => {
    const st = useStore.getState();
    const sel = st.selection;
    if (sel?.kind === 'file') st.enterFolder(model.files[sel.id].folder);
    else if (sel?.kind === 'folder' && model.scene.folders[sel.id].parent != null) st.enterFolder(model.scene.folders[sel.id].parent);
    else {
      st.enterFolder(null);
      st.select(null);
    }
  };

  return (
    <div className="scene-host" ref={stageRef} style={{ background: '#141619' }}>
      <div className="scene-host" ref={hostRef} />
      <div className="label-layer" ref={labelRef} />
      {model.files.length === 0 && (
        <div className="center-msg">
          <div className="box">
            <Icon name="folder" size={28} />
            <div>This analysis contains no files after exclusions.</div>
          </div>
        </div>
      )}

      <div className="overlay scene-toolbar" role="toolbar" aria-label="3D view controls">
        <IconButton icon="home" title="Full view / reset camera (Home)" onClick={() => {
          useStore.getState().enterFolder(null);
        }} />
        <IconButton icon="up" title="Up one level (Backspace)" onClick={upOne} disabled={!selection && focusFolder == null} />
        <IconButton icon="target" title="Focus selection (F)" disabled={!selection} onClick={() => useStore.getState().select(useStore.getState().selection, { fly: true })} />
        <div className="sep" />
        <IconButton icon="plus" title="Zoom in" onClick={() => getEngine()?.zoomBy(0.7)} />
        <IconButton icon="minus" title="Zoom out" onClick={() => getEngine()?.zoomBy(1.45)} />
        <div className="sep" />
        <IconButton icon="label" title={settings.labels ? 'Hide labels (L)' : 'Show labels (L)'} on={settings.labels} onClick={() => useStore.getState().setSettings({ labels: !settings.labels })} />
        <IconButton
          icon="graph"
          title={`Dependency arcs: ${settings.edges} (E to cycle)`}
          on={settings.edges !== 'none'}
          onClick={() => useStore.getState().setSettings({ edges: nextEdges(settings.edges) })}
        />
        <IconButton icon="grid" title={settings.minimap ? 'Hide minimap (M)' : 'Show minimap (M)'} on={settings.minimap} onClick={() => useStore.getState().setSettings({ minimap: !settings.minimap })} />
        <IconButton icon={fullscreen ? 'shrink' : 'expand'} title={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={toggleFullscreen} />
      </div>

      {chain.length > 0 && (
        <nav className="overlay breadcrumb" aria-label="Location">
          {chain.map((fid, i) => (
            <span key={fid} className="row" style={{ gap: 2 }}>
              {i > 0 && <span className="slash">/</span>}
              <button type="button" onClick={() => (fid === 0 ? (useStore.getState().select(null), useStore.getState().enterFolder(null)) : useStore.getState().enterFolder(fid))}>
                {fid === 0 ? model.overview.meta.name : model.scene.folders[fid].name}
              </button>
            </span>
          ))}
          {selection?.kind === 'file' && (
            <span className="row" style={{ gap: 2 }}>
              <span className="slash">/</span>
              <button type="button" onClick={() => getEngine()?.flyToFile(selection.id)}>{model.files[selection.id].name}</button>
            </span>
          )}
        </nav>
      )}

      {lod && <div className="overlay lod-note">Zoomed out: each block summarises a folder. Zoom in for individual files.</div>}

      {enc && <LegendBox legend={enc.legend} mode={mode} />}
      {settings.minimap && engine && <Minimap engine={engine} tick={cameraTick} mode={mode} enc={enc} matches={matches} />}
      {tip && <Tooltip tip={tip} valueOf={enc?.valueOf} />}
    </div>
  );
}

const nextEdges = (e: string) => (({ auto: 'all', all: 'selection', selection: 'none', none: 'auto' }) as const)[e as 'auto'] ?? 'auto';

function LegendBox({ legend, mode }: { legend: LegendT; mode: string }) {
  const [open, setOpen] = useState(true);
  const [more, setMore] = useState(false);
  const settings = useStore((s) => s.settings);
  const setFilters = useStore((s) => s.setFilters);
  const selection = useStore((s) => s.selection);
  const modeLabel = MODES.find((m) => m.id === mode)?.label;
  const showEdges = settings.edges !== 'none';
  const edgeCount = useStore((s) => s.model?.scene.edges.length ?? 0);
  const bulkEdges =
    settings.edges === 'all' || (settings.edges !== 'none' && settings.edges !== 'selection' && (mode === 'dependency' || mode === 'architecture'));
  const grouped = edgesAggregated(mode as Mode, edgeCount);
  return (
    <div className="overlay legend" aria-label="Legend">
      <h4>
        <span className="grow">
          {modeLabel} · {legend.title}
        </span>
        <IconButton small icon={open ? 'chevronDown' : 'chevronUp'} title={open ? 'Collapse legend' : 'Expand legend'} onClick={() => setOpen(!open)} />
      </h4>
      {open && (
        <>
          {legend.range && (
            <>
              <div className="ramp" style={{ background: `linear-gradient(90deg, ${SEQ_RAMP.join(',')})` }} />
              <div className="ramp-labels">
                <span>{legend.range.min}</span>
                {legend.range.note && <span>{legend.range.note}</span>}
                <span>{legend.range.max}</span>
              </div>
            </>
          )}
          {legend.items.map((it) => {
            const lang = mode === 'structure' && !it.label.startsWith('Other');
            return (
              <div
                key={it.label}
                className={`item${lang ? ' clickable' : ''}`}
                onClick={lang ? () => setFilters({ languages: [it.label] }) : undefined}
                title={lang ? `Filter to ${it.label}` : undefined}
              >
                <span className="sw" style={{ background: it.color }} />
                <span>{it.label}</span>
                {it.count != null && <span className="n">{compact(it.count)}</span>}
              </div>
            );
          })}
          {showEdges && (mode === 'dependency' || mode === 'architecture' || selection || settings.edges === 'all') && (
            <div className="encoding">
              {selection && (
                <>
                  <div className="edge-key"><i style={{ background: INCOMING }} />Imports the selection</div>
                  <div className="edge-key"><i style={{ background: OUTGOING }} />Imported by the selection</div>
                </>
              )}
              {bulkEdges && edgeCount > 0 && (
                <div className="edge-key">
                  <i style={{ background: '#9fb3cc' }} />
                  {grouped
                    ? mode === 'architecture'
                      ? 'Imports between layer groups (brighter = more)'
                      : 'Imports between modules (brighter = more)'
                    : 'Import, brighter toward the imported file'}
                </div>
              )}
              <div className="edge-key"><i style={{ background: CYCLE }} />Circular dependency</div>
              {mode === 'git' && <div className="edge-key"><i style={{ background: '#f18a59' }} />Hotspot ring</div>}
            </div>
          )}
          <div className="encoding">
            Height: {legend.height}
            {legend.notes.length > 0 && (
              <button className="link-btn" onClick={() => setMore(!more)} aria-expanded={more}>
                {more ? 'Less' : 'How to read this'}
              </button>
            )}
          </div>
          {more &&
            legend.notes.map((n) => (
              <div className="note" key={n}>
                {n}
              </div>
            ))}
        </>
      )}
    </div>
  );
}

function Tooltip({ tip, valueOf }: { tip: TooltipState; valueOf?: (i: number) => string }) {
  const model = useStore((s) => s.model);
  const layout = useStore((s) => s.layout);
  if (!model) return null;
  const { hit } = tip;
  let body: React.ReactNode = null;
  if (hit.kind === 'file') {
    const f = model.files[hit.id];
    if (!f) return null;
    const h = healthStatus(f.health);
    body = (
      <>
        <div className="t">{f.name}</div>
        <div className="p">{f.path}</div>
        {valueOf && <div className="v">{valueOf(hit.id)}</div>}
        <div className="kv">
          <b>Language</b>
          <span>{f.language}</span>
          <b>Lines</b>
          <span>
            {num(f.lines.total)} ({num(f.lines.code)} code)
          </span>
          <b>Imports</b>
          <span>
            {f.fanOut} internal · imported by {f.fanIn}
          </span>
          <b>Health</b>
          <span>{f.health == null ? 'Not available' : `${f.health}/100 · ${h.label}`}</span>
          {f.maxSeverity && (
            <>
              <b>Findings</b>
              <span>
                highest {SEVERITY_LABEL[f.maxSeverity].toLowerCase()} · {Object.values(f.findingCounts).reduce((a, b) => a + b, 0)} total
              </span>
            </>
          )}
        </div>
      </>
    );
  } else if (hit.kind === 'folder') {
    const d = model.scene.folders[hit.id];
    if (!d) return null;
    body = (
      <>
        <div className="t">{hit.id === 0 ? model.overview.meta.name : d.name + '/'}</div>
        <div className="p">{d.path || '/'}</div>
        <div className="kv">
          <b>Files</b>
          <span>{num(d.totalFiles)}</span>
          <b>Lines</b>
          <span>{num(d.totalLines)}</span>
          <b>Sub-folders</b>
          <span>{d.children.length}</span>
          <b>Main layer</b>
          <span>{model.layerLabel.get(d.layer) ?? d.layer}</span>
        </div>
        <div className="v faint">Click to select · double-click to enter</div>
      </>
    );
  } else if (hit.kind === 'group') {
    const g = layout?.architecture.groups[hit.index];
    if (!g) return null;
    body = (
      <>
        <div className="t">Module {g.label}</div>
        <div className="v">
          {model.layerLabel.get(g.layer) ?? g.layer} · {g.files} files
        </div>
      </>
    );
  } else if (hit.kind === 'edge') {
    const s = model.files[hit.source];
    const t = model.files[hit.target];
    const ei = model.edgeIndex.get(`${hit.source}:${hit.target}`);
    const e = ei != null ? model.scene.edges[ei] : null;
    body = (
      <>
        <div className="t">Dependency</div>
        <div className="p">{s.path}</div>
        <div className="v">imports</div>
        <div className="p">{t.path}</div>
        {e && (
          <div className="v">
            {e.kinds.join(', ')} import on line{e.lines.length > 1 ? 's' : ''} {e.lines.slice(0, 6).join(', ')}
            {e.inCycle ? ' · part of a cycle' : ''}
          </div>
        )}
        <div className="v faint">Click for details</div>
      </>
    );
  } else if (hit.kind === 'symbol') {
    const sym = getEngine()?.getSymbol(hit.index);
    if (!sym) return null;
    body = (
      <>
        <div className="t">
          {sym.parent ? `${sym.parent}.` : ''}
          {sym.name}
        </div>
        <div className="v">
          {sym.kind} · lines {sym.startLine}–{sym.endLine}
          {sym.complexity != null ? ` · complexity ${sym.complexity}` : ''}
          {sym.params != null ? ` · ${sym.params} params` : ''}
        </div>
        <div className="v faint">Click to open in source</div>
      </>
    );
  }
  const x = Math.min(tip.x + 14, window.innerWidth - 390);
  const y = Math.min(tip.y + 16, window.innerHeight - 180);
  return (
    <div className="tooltip" style={{ left: x, top: y }}>
      {body}
    </div>
  );
}
