import { useEffect, useMemo, useState } from 'react';
import { SEVERITY_COLOR, getEncoding } from '../lib/colors';
import { computeMatches, filtersActive } from '../lib/model';
import { compact, num } from '../lib/format';
import { useStore } from '../store';
import { MODES, type Mode } from '../types';
import { Icon, IconButton, useVirtual } from './ui';

const MODE_ICON: Record<Mode, string> = { structure: 'boxes', dependency: 'graph', complexity: 'activity', health: 'heart', security: 'shield', git: 'branch', architecture: 'layers' };

export function LeftSidebar() {
  const open = useStore((s) => s.leftOpen);
  const setPanels = useStore((s) => s.setPanels);
  const mode = useStore((s) => s.mode);
  const setMode = useStore((s) => s.setMode);
  const filters = useStore((s) => s.filters);
  const [tab, setTab] = useState<'explorer' | 'filters'>('explorer');
  const active = filtersActive(filters);

  if (!open)
    return (
      <aside className="sidebar collapsed" aria-label="Navigation (collapsed)">
        <div className="collapse-rail">
          <IconButton icon="sidebarLeft" title="Show sidebar" onClick={() => setPanels({ leftOpen: true })} />
          {MODES.map((m) => (
            <IconButton key={m.id} icon={MODE_ICON[m.id]} title={`${m.label} mode (${m.key})`} on={mode === m.id} onClick={() => setMode(m.id)} />
          ))}
        </div>
      </aside>
    );

  return (
    <aside className="sidebar" aria-label="Navigation">
      <div className="side-section">
        <div className="side-head">
          <span className="grow">View mode</span>
          <IconButton small icon="sidebarLeft" title="Hide sidebar" onClick={() => setPanels({ leftOpen: false })} />
        </div>
        <div className="mode-list" role="radiogroup" aria-label="Visualisation mode">
          {MODES.map((m) => (
            <button key={m.id} role="radio" aria-checked={mode === m.id} className={`mode-item${mode === m.id ? ' on' : ''}`} onClick={() => setMode(m.id)} title={m.hint}>
              <Icon name={MODE_ICON[m.id]} size={15} />
              {m.label}
              <span className="key">{m.key}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'explorer'} className={`tab${tab === 'explorer' ? ' on' : ''}`} onClick={() => setTab('explorer')}>
          Explorer
        </button>
        <button role="tab" aria-selected={tab === 'filters'} className={`tab${tab === 'filters' ? ' on' : ''}`} onClick={() => setTab('filters')}>
          Filters {active && <span className="count">on</span>}
        </button>
      </div>
      {tab === 'explorer' ? <ExplorerTree /> : <FiltersPanel />}
    </aside>
  );
}

interface Row {
  kind: 'folder' | 'file';
  id: number;
  depth: number;
}

function ExplorerTree() {
  const model = useStore((s) => s.model);
  const mode = useStore((s) => s.mode);
  const selection = useStore((s) => s.selection);
  const filters = useStore((s) => s.filters);
  const select = useStore((s) => s.select);
  const enterFolder = useStore((s) => s.enterFolder);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set([0]));
  const [cursor, setCursor] = useState(0);
  const enc = useMemo(() => (model ? getEncoding(model, mode) : null), [model, mode]);
  const matches = useMemo(() => (model ? computeMatches(model, filters) : null), [model, filters]);

  // Folders containing at least one matching file (for hiding non-matching folders).
  const folderHasMatch = useMemo(() => {
    if (!model || !matches) return null;
    const has = new Uint8Array(model.scene.folders.length);
    for (let i = 0; i < matches.length; i++) {
      if (!matches[i]) continue;
      let f: number | null = model.files[i].folder;
      while (f != null && !has[f]) {
        has[f] = 1;
        f = model.scene.folders[f].parent;
      }
    }
    return has;
  }, [model, matches]);

  // Initially expand the first level so the tree is useful straight away.
  useEffect(() => {
    if (!model) return;
    const s = new Set([0]);
    if (model.scene.folders[0].children.length <= 12) model.scene.folders[0].children.forEach((c) => model.scene.folders[c].totalFiles < 400 && s.add(c));
    setExpanded(s);
  }, [model]);

  const rows = useMemo(() => {
    if (!model) return [] as Row[];
    const out: Row[] = [];
    const hide = filters.hideNonMatching && matches;
    const walk = (fid: number, depth: number) => {
      const f = model.scene.folders[fid];
      const kids = [...f.children].sort((a, b) => model.scene.folders[a].name.localeCompare(model.scene.folders[b].name));
      for (const c of kids) {
        if (hide && folderHasMatch && !folderHasMatch[c]) continue;
        out.push({ kind: 'folder', id: c, depth });
        if (expanded.has(c)) walk(c, depth + 1);
      }
      const files = [...f.files].sort((a, b) => model.files[a].name.localeCompare(model.files[b].name));
      for (const id of files) {
        if (hide && !matches![id]) continue;
        out.push({ kind: 'file', id, depth });
      }
    };
    walk(0, 0);
    return out;
  }, [model, expanded, matches, folderHasMatch, filters.hideNonMatching]);

  const v = useVirtual(rows.length, 24);

  // Reveal the selection: expand its ancestors and scroll to it.
  useEffect(() => {
    if (!model || !selection || (selection.kind !== 'file' && selection.kind !== 'folder')) return;
    const folder = selection.kind === 'file' ? model.files[selection.id]?.folder : model.scene.folders[selection.id]?.parent;
    if (folder == null) return;
    const chain = model.folderChain(folder);
    if (chain.some((c) => !expanded.has(c))) setExpanded((e) => new Set([...e, ...chain]));
  }, [model, selection]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selection || (selection.kind !== 'file' && selection.kind !== 'folder')) return;
    const idx = rows.findIndex((r) => r.kind === selection.kind && r.id === selection.id);
    if (idx >= 0) {
      setCursor(idx);
      v.scrollTo(idx);
    }
  }, [selection, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!model) return null;

  const toggle = (id: number) => {
    const s = new Set(expanded);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setExpanded(s);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const r = rows[cursor];
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const n = Math.min(rows.length - 1, cursor + 1);
      setCursor(n);
      v.scrollTo(n);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const n = Math.max(0, cursor - 1);
      setCursor(n);
      v.scrollTo(n);
    } else if (r && e.key === 'ArrowRight' && r.kind === 'folder' && !expanded.has(r.id)) toggle(r.id);
    else if (r && e.key === 'ArrowLeft' && r.kind === 'folder' && expanded.has(r.id)) toggle(r.id);
    else if (r && e.key === 'Enter') select({ kind: r.kind, id: r.id }, { fly: true });
  };

  const sevOf = (id: number) => model.files[id].maxSeverity;

  return (
    <div className="tree" ref={v.ref} tabIndex={0} onKeyDown={onKey} role="tree" aria-label="Repository files">
      <div style={{ height: v.total, position: 'relative' }}>
        {rows.slice(v.start, v.end).map((r, k) => {
          const i = v.start + k;
          const isSel = selection?.kind === r.kind && (selection as { id: number }).id === r.id;
          const dim = matches && (r.kind === 'file' ? !matches[r.id] : folderHasMatch && !folderHasMatch[r.id]);
          if (r.kind === 'folder') {
            const f = model.scene.folders[r.id];
            const open = expanded.has(r.id);
            return (
              <div
                key={`d${r.id}`}
                role="treeitem"
                aria-expanded={open}
                aria-selected={isSel}
                className={`tree-row${isSel ? ' selected' : ''}${dim ? ' dim' : ''}`}
                style={{ top: i * 24, paddingLeft: 6 + r.depth * 14, outline: i === cursor ? '1px solid var(--border-strong)' : undefined }}
                onClick={() => {
                  setCursor(i);
                  select({ kind: 'folder', id: r.id }, { fly: true });
                }}
                onDoubleClick={() => enterFolder(r.id)}
                title={f.path}
              >
                <span
                  className="twisty"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(r.id);
                  }}
                >
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                </span>
                <Icon name="folder" size={14} />
                <span className="label">{f.name}</span>
                <span className="meta">{compact(f.totalFiles)}</span>
              </div>
            );
          }
          const f = model.files[r.id];
          const c = enc ? `rgb(${Math.round(enc.colors[r.id * 3] * 255)},${Math.round(enc.colors[r.id * 3 + 1] * 255)},${Math.round(enc.colors[r.id * 3 + 2] * 255)})` : 'transparent';
          const sev = sevOf(r.id);
          return (
            <div
              key={`f${r.id}`}
              role="treeitem"
              aria-selected={isSel}
              className={`tree-row${isSel ? ' selected' : ''}${dim ? ' dim' : ''}`}
              style={{ top: i * 24, paddingLeft: 6 + r.depth * 14 + 14, outline: i === cursor ? '1px solid var(--border-strong)' : undefined }}
              onClick={() => {
                setCursor(i);
                select({ kind: 'file', id: r.id }, { fly: true });
              }}
              title={`${f.path}\n${enc?.valueOf(r.id) ?? ''}`}
            >
              <span className="swatch" style={{ background: c }} />
              <span className="label">{f.name}</span>
              {sev && sev !== 'info' && <span className="sev" style={{ background: SEVERITY_COLOR[sev] }} title={`Highest finding: ${sev}`} />}
              <span className="meta">{f.binary ? 'bin' : compact(f.lines.total)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const CATEGORY_LABEL: Record<string, string> = { source: 'Source', test: 'Tests', config: 'Config', docs: 'Docs', style: 'Styles', markup: 'Markup', data: 'Data', build: 'Build', lock: 'Lockfiles', asset: 'Assets', other: 'Other' };

function FiltersPanel() {
  const model = useStore((s) => s.model);
  const filters = useStore((s) => s.filters);
  const setFilters = useStore((s) => s.setFilters);
  const reset = useStore((s) => s.resetFilters);
  const selection = useStore((s) => s.selection);
  const [allLangs, setAllLangs] = useState(false);
  const matches = useMemo(() => (model ? computeMatches(model, filters) : null), [model, filters]);
  const counts = useMemo(() => {
    const lang = new Map<string, number>();
    const cat = new Map<string, number>();
    for (const f of model?.files ?? []) {
      lang.set(f.language, (lang.get(f.language) ?? 0) + 1);
      cat.set(f.category, (cat.get(f.category) ?? 0) + 1);
    }
    return { lang, cat };
  }, [model]);
  const findingCats = useMemo(() => Object.entries(model?.overview.summary.findingsByCategory ?? {}).filter(([, n]) => n > 0), [model]);
  if (!model) return null;
  const matchCount = matches ? matches.reduce((a, b) => a + b, 0) : model.files.length;
  const toggleIn = (key: 'languages' | 'categories', v: string) => {
    const cur = new Set(filters[key]);
    if (cur.has(v)) cur.delete(v);
    else cur.add(v);
    setFilters({ [key]: [...cur] });
  };
  const numOrNull = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? null : Number(s));
  const langs = allLangs ? model.languages : model.languages.slice(0, 12);
  const folderOptions = model.scene.folders.filter((f) => f.depth <= 3 && f.id !== 0).sort((a, b) => a.path.localeCompare(b.path)).slice(0, 1500);

  return (
    <div className="filters panel-body">
      {matches ? (
        <div className="filter-summary">
          <Icon name="filter" size={14} />
          <span className="grow">
            {num(matchCount)} of {num(model.files.length)} files match
          </span>
          <button className="btn small" onClick={reset}>
            Clear
          </button>
        </div>
      ) : (
        <div className="hint">Filters dim non-matching files in the 3D view, the explorer and the findings table. The camera moves to the matches.</div>
      )}

      <div className="field">
        <span className="field-label">Language</span>
        <div className="chips">
          {langs.map((l) => (
            <button key={l} className={`chip${filters.languages.includes(l) ? ' on' : ''}`} onClick={() => toggleIn('languages', l)}>
              {l} <span className="n">{compact(counts.lang.get(l) ?? 0)}</span>
            </button>
          ))}
          {model.languages.length > 12 && (
            <button className="chip" onClick={() => setAllLangs(!allLangs)}>
              {allLangs ? 'Fewer' : `+${model.languages.length - 12} more`}
            </button>
          )}
        </div>
      </div>

      <div className="field">
        <span className="field-label">File type</span>
        <div className="chips">
          {model.categories.map((c) => (
            <button key={c} className={`chip${filters.categories.includes(c) ? ' on' : ''}`} onClick={() => toggleIn('categories', c)}>
              {CATEGORY_LABEL[c] ?? c} <span className="n">{compact(counts.cat.get(c) ?? 0)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="field-label">Folder</span>
        <select className="select small" value={filters.folder ?? ''} onChange={(e) => setFilters({ folder: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">Whole repository</option>
          {filters.folder != null && !folderOptions.some((f) => f.id === filters.folder) && <option value={filters.folder}>{model.scene.folders[filters.folder].path}</option>}
          {folderOptions.map((f) => (
            <option key={f.id} value={f.id}>
              {f.path}
            </option>
          ))}
        </select>
        {selection?.kind === 'folder' && selection.id !== 0 && filters.folder !== selection.id && (
          <button className="btn small ghost" style={{ justifySelf: 'start' }} onClick={() => setFilters({ folder: selection.id })}>
            Use selected folder ({model.scene.folders[selection.id].name})
          </button>
        )}
      </div>

      <div className="field">
        <span className="field-label">Highest function complexity (cyclomatic)</span>
        <div className="range">
          <input className="input small" type="number" min={1} placeholder="min" value={filters.complexityMin ?? ''} onChange={(e) => setFilters({ complexityMin: numOrNull(e.target.value) })} />
          <span className="faint">to</span>
          <input className="input small" type="number" min={1} placeholder="max" value={filters.complexityMax ?? ''} onChange={(e) => setFilters({ complexityMax: numOrNull(e.target.value) })} />
        </div>
        <div className="chips">
          {[
            ['> 10', 11, null],
            ['> 20', 21, null],
            ['≤ 5', null, 5],
          ].map(([l, min, max]) => (
            <button key={String(l)} className={`chip${filters.complexityMin === min && filters.complexityMax === max ? ' on' : ''}`} onClick={() => setFilters({ complexityMin: min as number | null, complexityMax: max as number | null })}>
              {l}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="field-label">Findings</span>
        <div className="range" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <select className="select small" value={filters.severity} onChange={(e) => setFilters({ severity: e.target.value as typeof filters.severity })} aria-label="Minimum severity">
            <option value="">Any severity</option>
            <option value="critical">Critical</option>
            <option value="high">High or above</option>
            <option value="medium">Medium or above</option>
            <option value="low">Low or above</option>
          </select>
          <select className="select small" value={filters.findingCategory} onChange={(e) => setFilters({ findingCategory: e.target.value })} aria-label="Finding category">
            <option value="">Any category</option>
            {findingCats.map(([c, n]) => (
              <option key={c} value={c}>
                {c} ({n})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <span className="field-label">File health score</span>
        <div className="range">
          <input className="input small" type="number" min={0} max={100} placeholder="min" value={filters.healthMin ?? ''} onChange={(e) => setFilters({ healthMin: numOrNull(e.target.value) })} />
          <span className="faint">to</span>
          <input className="input small" type="number" min={0} max={100} placeholder="max" value={filters.healthMax ?? ''} onChange={(e) => setFilters({ healthMax: numOrNull(e.target.value) })} />
        </div>
      </div>

      <div className="field">
        <span className="field-label">Git activity</span>
        {model.hasGit ? (
          <>
            <div className="row">
              <span className="faint" style={{ whiteSpace: 'nowrap' }}>
                At least
              </span>
              <input className="input small" type="number" min={1} style={{ width: 80 }} placeholder="n" value={filters.gitMinCommits ?? ''} onChange={(e) => setFilters({ gitMinCommits: numOrNull(e.target.value) })} />
              <span className="faint">commits</span>
            </div>
            <label className="check">
              <input type="checkbox" checked={filters.gitRecentOnly} onChange={(e) => setFilters({ gitRecentOnly: e.target.checked })} />
              Changed in the last 90 days of history
            </label>
          </>
        ) : (
          <div className="hint">Not available: {model.overview.git.reason ?? 'no git history for this source.'}</div>
        )}
      </div>

      <label className="check">
        <input type="checkbox" checked={filters.hideNonMatching} onChange={(e) => setFilters({ hideNonMatching: e.target.checked })} />
        Hide non-matching files instead of dimming them
      </label>
    </div>
  );
}
