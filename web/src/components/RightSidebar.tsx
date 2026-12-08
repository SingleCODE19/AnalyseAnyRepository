import { useStore } from '../store';
import { Assistant } from './Assistant';
import { Inspector } from './Inspector';
import { IconButton } from './ui';

export function RightSidebar() {
  const open = useStore((s) => s.rightOpen);
  const tab = useStore((s) => s.rightTab);
  const setRightTab = useStore((s) => s.setRightTab);
  const setPanels = useStore((s) => s.setPanels);
  const selection = useStore((s) => s.selection);
  const select = useStore((s) => s.select);
  if (!open)
    return (
      <aside className="sidebar right collapsed" aria-label="Details (collapsed)">
        <div className="collapse-rail">
          <IconButton icon="sidebarRight" title="Show details" onClick={() => setPanels({ rightOpen: true })} />
          <IconButton icon="info" title="Details" onClick={() => setRightTab('details')} />
          <IconButton icon="sparkle" title="Assistant" onClick={() => setRightTab('assistant')} />
        </div>
      </aside>
    );
  return (
    <aside className="sidebar right" aria-label="Details">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'details'} className={`tab${tab === 'details' ? ' on' : ''}`} onClick={() => setRightTab('details')}>
          {selection ? (selection.kind === 'file' ? 'File' : selection.kind === 'folder' ? 'Folder' : 'Dependency') : 'Repository'}
        </button>
        <button role="tab" aria-selected={tab === 'assistant'} className={`tab${tab === 'assistant' ? ' on' : ''}`} onClick={() => setRightTab('assistant')}>
          Assistant
        </button>
        <span style={{ flex: 1 }} />
        {selection && tab === 'details' && <IconButton small icon="x" title="Clear selection (Esc)" onClick={() => select(null)} />}
        <IconButton small icon="sidebarRight" title="Hide panel" onClick={() => setPanels({ rightOpen: false })} />
      </div>
      <div className="panel-body" style={{ display: tab === 'details' ? undefined : 'none' }}>
        <Inspector />
      </div>
      <div className="assistant" style={{ display: tab === 'assistant' ? undefined : 'none' }}>
        <Assistant />
      </div>
    </aside>
  );
}
