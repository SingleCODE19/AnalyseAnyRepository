import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { compact, relative } from '../lib/format';
import { Icon, IconButton, Logo } from './ui';
import { SearchBox } from './SearchBox';

export function TopBar() {
  const overview = useStore((s) => s.overview);
  const analysisId = useStore((s) => s.analysisId);
  const analyses = useStore((s) => s.analyses);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const job = useStore((s) => s.activeJob);
  const load = useStore((s) => s.load);
  const model = useStore((s) => s.model);
  const setDialog = useStore((s) => s.setDialog);
  const config = useStore((s) => s.config);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  const running = job && (job.status === 'running' || job.status === 'queued');
  const current = analyses.find((a) => a.id === analysisId);

  return (
    <header className="topbar">
      <button className="brand" onClick={() => useStore.getState().closeAnalysis()} title="All repositories">
        <Logo />
        <span>Repo Atlas</span>
      </button>
      <div className="divider" />
      {analysisId && (
        <div className="repo-select" ref={menuRef}>
          <button className="repo-button" onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu} title="Switch repository">
            <Icon name={overview?.meta.source.type === 'github' ? 'github' : 'folder'} size={15} />
            <span className="name">{overview?.meta.source.label ?? current?.name ?? analysisId}</span>
            {overview && <span className="meta">{overview.meta.source.branch ? overview.meta.source.branch + ' · ' : ''}{compact(overview.summary.files)} files</span>}
            <Icon name="chevronDown" size={14} />
          </button>
          {menu && (
            <div className="menu" role="menu">
              {analyses.map((a) => (
                <button key={a.id} role="menuitem" className={`menu-item${a.id === analysisId ? ' active' : ''}`} onClick={() => { setMenu(false); void useStore.getState().openAnalysis(a.id); }}>
                  <Icon name={a.source.type === 'github' ? 'github' : 'folder'} size={15} />
                  <span className="grow">
                    <div className="ellipsis">{a.source.label}</div>
                    <div className="sub">
                      {compact(a.files)} files · {a.mainLanguage ?? 'mixed'} · analysed {relative(a.analyzedAt)}
                    </div>
                  </span>
                </button>
              ))}
              <div className="menu-sep" />
              <button role="menuitem" className="menu-item" onClick={() => { setMenu(false); useStore.getState().closeAnalysis(); }}>
                <Icon name="plus" size={15} /> Analyse another repository
              </button>
            </div>
          )}
        </div>
      )}
      {analysisId && model && (
        <div className="segmented" role="tablist" aria-label="View">
          <button role="tab" aria-selected={view === 'scene'} className={view === 'scene' ? 'on' : ''} onClick={() => setView('scene')} title="3D explorer (D toggles)">
            <Icon name="cube" size={14} /> Explorer
          </button>
          <button role="tab" aria-selected={view === 'dashboard'} className={view === 'dashboard' ? 'on' : ''} onClick={() => setView('dashboard')} title="Dashboard (D toggles)">
            <Icon name="grid" size={14} /> Dashboard
          </button>
        </div>
      )}
      <div className="spacer" />
      {analysisId && model && <SearchBox />}
      <div className="spacer" />
      {running ? (
        <span className="status-pill busy" title={job.message}>
          <span className="dot" />
          Analysing {Math.round(job.percent)}%
        </span>
      ) : load.status === 'loading' ? (
        <span className="status-pill busy">
          <span className="dot" />
          Loading
        </span>
      ) : overview ? (
        <span className="status-pill" title={`Analysed ${new Date(overview.meta.analyzedAt).toLocaleString()} in ${(overview.meta.durationMs / 1000).toFixed(1)} s`}>
          <span className="dot" />
          Analysed {relative(overview.meta.analyzedAt)}
        </span>
      ) : config ? (
        <span className="status-pill" title="Connected to the analysis server">
          <span className="dot" />
          Server ready
        </span>
      ) : null}
      {analysisId && model && (
        <>
          <IconButton icon="sparkle" title="Ask the codebase assistant (A)" onClick={() => useStore.getState().setRightTab('assistant')} />
          <IconButton icon="download" title="Export report" onClick={() => setDialog('export')} />
        </>
      )}
      <IconButton icon="keyboard" title="Keyboard shortcuts (?)" onClick={() => setDialog('shortcuts')} />
      <IconButton icon="gear" title="Settings" onClick={() => setDialog('settings')} />
    </header>
  );
}
