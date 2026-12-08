import { useMemo, useState } from 'react';
import { api } from '../api';
import { computeMatches } from '../lib/model';
import { useStore } from '../store';
import { MODES } from '../types';
import { Dialog, Icon } from './ui';

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  const setDialog = useStore((s) => s.setDialog);
  const close = () => setDialog(null);
  if (dialog === 'export') return <ExportDialog onClose={close} />;
  if (dialog === 'settings') return <SettingsDialog onClose={close} />;
  if (dialog === 'shortcuts') return <ShortcutsDialog onClose={close} />;
  return null;
}

function ExportDialog({ onClose }: { onClose: () => void }) {
  const analysisId = useStore((s) => s.analysisId);
  const model = useStore((s) => s.model);
  const filters = useStore((s) => s.filters);
  const checked = useStore((s) => s.checkedFindings);
  const log = useStore((s) => s.log);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const matches = useMemo(() => (model ? computeMatches(model, filters) : null), [model, filters]);
  if (!analysisId || !model) return null;
  const matchedFiles = matches ? model.files.filter((f) => matches[f.id]).map((f) => f.id) : null;
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      log('info', `Exported ${key}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const base = `/api/analyses/${encodeURIComponent(analysisId)}`;
  const row = (key: string, title: string, desc: string, actions: React.ReactNode) => (
    <div className="export-row" key={key}>
      <div>
        <div className="t">{title}</div>
        <div className="d">{desc}</div>
      </div>
      <div className="row">{actions}</div>
    </div>
  );
  const fmtButtons = (key: string, kind: string, ids: (string | number)[] | null, total?: number) => (
    <>
      <button className="btn small" disabled={!!busy || (ids != null && !ids.length) || total === 0} onClick={() => void run(`${key} CSV`, () => api.exportSelection(analysisId, kind, ids, 'csv'))}>
        CSV
      </button>
      <button className="btn small" disabled={!!busy || (ids != null && !ids.length) || total === 0} onClick={() => void run(`${key} JSON`, () => api.exportSelection(analysisId, kind, ids, 'json'))}>
        JSON
      </button>
    </>
  );
  return (
    <Dialog title="Export" onClose={onClose} width={680}>
      {error && <div className="callout error">{error}</div>}
      <div className="dialog-section">
        <h4>Full report</h4>
        {row(
          'pdf',
          'PDF report',
          'Summary, health, architecture, dependencies, complexity, findings, security and git history. Secret values are redacted.',
          <a className="btn small primary" href={`${base}/report.pdf`} download>
            <Icon name="download" size={12} /> PDF
          </a>,
        )}
        {row(
          'json',
          'Complete analysis (JSON)',
          'Every file, symbol, import, edge, finding and metric produced by the engine. Contains no source code and no secret values.',
          <a className="btn small" href={`${base}/report.json`} download>
            <Icon name="download" size={12} /> JSON
          </a>,
        )}
      </div>
      <div className="dialog-section">
        <h4>Selected results</h4>
        {row('findings-sel', 'Selected findings', checked.size ? `${checked.size} findings ticked in the findings table.` : 'Tick findings in the findings table to export a selection.', fmtButtons('selected findings', 'findings', [...checked]))}
        {row('findings-all', 'All findings', `${model.overview.findings.length} findings with severity, confidence, location and suggestion.`, fmtButtons('all findings', 'findings', null, model.overview.findings.length))}
        {row('files', matchedFiles ? 'Files matching the current filters' : 'All files', `${(matchedFiles ?? model.files).length.toLocaleString('en-US')} files with size, complexity, coupling, tests, git and health metrics.`, fmtButtons('files', 'files', matchedFiles))}
        {row('deps', 'External dependencies', `${model.overview.externals.length} packages with declaration, usage and vulnerability status.`, fmtButtons('dependencies', 'dependencies', null, model.overview.externals.length))}
        {row('hot', 'Git hotspots', model.overview.git.available ? `${model.overview.git.hotspots.length} hotspots.` : 'Not available: no git history.', model.overview.git.available ? fmtButtons('hotspots', 'hotspots', null, model.overview.git.hotspots.length) : null)}
        {row('eps', 'API endpoints', `${model.overview.architecture.endpoints.length} detected routes.`, fmtButtons('endpoints', 'endpoints', null, model.overview.architecture.endpoints.length))}
      </div>
    </Dialog>
  );
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const config = useStore((s) => s.config);
  const model = useStore((s) => s.model);
  return (
    <Dialog title="Settings" onClose={onClose}>
      <div className="dialog-section">
        <h4>3D view</h4>
        <label className="check">
          <input type="checkbox" checked={settings.shadows} onChange={(e) => setSettings({ shadows: e.target.checked })} />
          Shadows {model && model.files.length >= 30000 ? '(disabled automatically above 30,000 files)' : ''}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.labels} onChange={(e) => setSettings({ labels: e.target.checked })} />
          Folder and file labels
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.symbols} onChange={(e) => setSettings({ symbols: e.target.checked })} />
          Show functions and classes as floors inside the selected file
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.minimap} onChange={(e) => setSettings({ minimap: e.target.checked })} />
          Minimap
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.animate} onChange={(e) => setSettings({ animate: e.target.checked })} />
          Animated camera and layout transitions
        </label>
        <div className="field">
          <label htmlFor="set-edges">Dependency arcs</label>
          <select id="set-edges" className="select" value={settings.edges} onChange={(e) => setSettings({ edges: e.target.value as typeof settings.edges })}>
            <option value="auto">Automatic (all arcs in Dependencies and Architecture modes, selection elsewhere)</option>
            <option value="all">Always show all arcs</option>
            <option value="selection">Only for the selected file or folder</option>
            <option value="none">Hidden</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="set-op">Arc opacity: {Math.round(settings.edgeOpacity * 100)}%</label>
          <input id="set-op" type="range" min={0.05} max={1} step={0.05} value={settings.edgeOpacity} onChange={(e) => setSettings({ edgeOpacity: Number(e.target.value) })} />
        </div>
      </div>
      <div className="dialog-section">
        <h4>Assistant</h4>
        <div className="callout">
          <Icon name="info" size={15} />
          <span>
            {config?.assistant.enabled ? (
              <>
                Enabled with <b>{config.assistant.model}</b>. Answers are grounded in code retrieved from the analysed repository and cite file paths and lines.
              </>
            ) : (
              <>
                Not configured; the assistant runs in retrieval-only mode. The provider is configured on the server (environment variables <code>ASSISTANT_PROVIDER</code>, <code>ASSISTANT_MODEL</code> and credentials), so keys never reach the browser.
              </>
            )}
          </span>
        </div>
      </div>
      <div className="dialog-section">
        <h4>Analysis defaults</h4>
        <div className="hint">Exclusions, file-size limit, git history depth and vulnerability checks are set per analysis under “Analysis options” on the repository screen; your last choices are remembered in this browser.</div>
      </div>
    </Dialog>
  );
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ['/ or Ctrl K', 'Search'],
    ...MODES.map((m) => [m.key, `${m.label} mode`] as [string, string]),
    ['Esc', 'Clear selection'],
    ['F', 'Focus the selection'],
    ['Backspace', 'Up one level'],
    ['Home or R', 'Reset camera to the full view'],
    ['+ / −', 'Zoom in / out'],
    ['Arrow keys', 'Pan (when the 3D view has focus)'],
    ['L', 'Toggle labels'],
    ['E', 'Cycle dependency arcs'],
    ['M', 'Toggle minimap'],
    ['D', 'Toggle dashboard'],
    ['B', 'Toggle the bottom panel'],
    ['A', 'Open the assistant'],
    ['?', 'This list'],
  ];
  return (
    <Dialog title="Keyboard & mouse" onClose={onClose} width={520}>
      <div className="shortcut-grid">
        {rows.map(([k, d]) => (
          <div key={k} style={{ display: 'contents' }}>
            <span>
              <span className="kbd">{k}</span>
            </span>
            <span className="muted">{d}</span>
          </div>
        ))}
      </div>
      <div className="hint">Mouse: left-drag to orbit, right-drag to pan, wheel to zoom towards the cursor. Click to select, double-click a folder to enter it or a file to focus it. Hover for details.</div>
    </Dialog>
  );
}
