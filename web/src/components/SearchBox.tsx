import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchHit } from '../../../shared/types';
import { api } from '../api';
import { getEngine, useStore } from '../store';
import { Icon } from './ui';

const TYPES: { id: SearchHit['type']; label: string }[] = [
  { id: 'file', label: 'Files' },
  { id: 'folder', label: 'Folders' },
  { id: 'symbol', label: 'Functions & classes' },
  { id: 'language', label: 'Languages' },
  { id: 'dependency', label: 'Dependencies' },
  { id: 'finding', label: 'Findings' },
  { id: 'content', label: 'Code text' },
];

/** Global search: files, folders, symbols, languages, dependencies, findings and (optionally) code text. Results fly the camera. */
export function SearchBox() {
  const analysisId = useStore((s) => s.analysisId);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [types, setTypes] = useState<Set<SearchHit['type']>>(new Set());
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!analysisId || q.trim().length < 1) {
      setHits([]);
      setError(null);
      return;
    }
    const ac = new AbortController();
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const wantContent = types.has('content');
        const structural = [...types].filter((x) => x !== 'content');
        const reqs: Promise<SearchHit[]>[] = [];
        if (!wantContent || structural.length || types.size === 0) reqs.push(api.search(analysisId, q, { types: structural, signal: ac.signal }));
        if (wantContent || (types.size === 0 && q.length >= 3)) reqs.push(api.search(analysisId, q, { content: true, signal: ac.signal }));
        const res = (await Promise.all(reqs)).flat();
        if (!ac.signal.aborted) {
          setHits(res.slice(0, 120));
          setActive(0);
          setError(null);
        }
      } catch (e) {
        if (!ac.signal.aborted) setError((e as Error).message);
      } finally {
        if (!ac.signal.aborted) setBusy(false);
      }
    }, 160);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [q, types, analysisId]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !boxRef.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const go = (h: SearchHit) => {
    const st = useStore.getState();
    setOpen(false);
    inputRef.current?.blur();
    if (h.type === 'finding' && h.findingId) {
      const f = st.overview?.findings.find((x) => x.id === h.findingId);
      st.setBottom('findings');
      if (f?.file != null) st.openSource(f.file, f.line ?? 1, f.endLine);
      else if (f?.folder != null) st.select({ kind: 'folder', id: f.folder }, { fly: true });
      return;
    }
    if (h.type === 'language') {
      st.setFilters({ languages: [h.label] });
      st.setMode('structure');
      return;
    }
    if (h.type === 'dependency') {
      const ext = st.overview?.externals.find((x) => x.name === h.label);
      st.setBottom('dependencies');
      if (ext && ext.importedBy.length) getEngine()?.flyToFiles(ext.importedBy);
      return;
    }
    if (h.file != null) {
      if (h.line) st.openSource(h.file, h.line);
      else st.select({ kind: 'file', id: h.file }, { fly: true });
    } else if (h.folder != null) st.select({ kind: 'folder', id: h.folder }, { fly: true });
  };

  const grouped = useMemo(() => hits, [hits]);

  return (
    <div className="search" ref={boxRef}>
      <span className="icon">
        <Icon name="search" size={15} />
      </span>
      <input
        id="global-search"
        ref={inputRef}
        className="input"
        placeholder="Search files, folders, functions, dependencies, findings…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(grouped.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter' && grouped[active]) go(grouped[active]);
          else if (e.key === 'Escape') {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        aria-label="Search the repository"
        autoComplete="off"
        spellCheck={false}
      />
      <span className="kbd">/</span>
      {open && (q.trim() || types.size > 0) && (
        <div className="search-results" role="listbox">
          <div className="search-types">
            {TYPES.map((t) => (
              <button
                key={t.id}
                className={`chip${types.has(t.id) ? ' on' : ''}`}
                onClick={() => {
                  const s = new Set(types);
                  if (s.has(t.id)) s.delete(t.id);
                  else s.add(t.id);
                  setTypes(s);
                  inputRef.current?.focus();
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          {error && <div className="empty">Search failed: {error}</div>}
          {!error && busy && !grouped.length && <div className="empty">Searching…</div>}
          {!error && !busy && q.trim() && !grouped.length && <div className="empty">No matches for “{q}”.</div>}
          {grouped.map((h, i) => (
            <button key={`${h.type}-${h.label}-${h.file ?? h.folder ?? ''}-${h.line ?? ''}-${i}`} className={`hit${i === active ? ' active' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => go(h)} role="option" aria-selected={i === active}>
              <span className="type">{h.type === 'content' ? 'code' : h.type}</span>
              <span className="l">{h.label}</span>
              <span className="d">{h.detail}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
