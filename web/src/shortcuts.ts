import { useEffect } from 'react';
import { getEngine, useStore } from './store';
import { MODES } from './types';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** Global keyboard shortcuts (listed in the Shortcuts dialog). */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (e.key === '/' && !isTyping(e.target)) {
        e.preventDefault();
        document.getElementById('global-search')?.focus();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById('global-search')?.focus();
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || st.dialog || !st.model) return;
      const mode = MODES.find((m) => m.key === e.key);
      if (mode) {
        st.setMode(mode.id);
        return;
      }
      switch (e.key) {
        case 'Escape':
          if (st.selection) st.select(null);
          break;
        case 'Home':
        case 'r':
        case 'R':
          st.enterFolder(null);
          break;
        case 'f':
        case 'F':
          if (st.selection) st.select(st.selection, { fly: true });
          break;
        case 'Backspace': {
          const sel = st.selection;
          if (sel?.kind === 'file') st.enterFolder(st.model.files[sel.id].folder);
          else if (sel?.kind === 'folder') {
            const p = st.model.scene.folders[sel.id].parent;
            if (p != null) st.enterFolder(p);
            else {
              st.select(null);
              st.enterFolder(null);
            }
          }
          break;
        }
        case 'l':
        case 'L':
          st.setSettings({ labels: !st.settings.labels });
          break;
        case 'm':
        case 'M':
          st.setSettings({ minimap: !st.settings.minimap });
          break;
        case 'e':
        case 'E':
          st.setSettings({ edges: ({ auto: 'all', all: 'selection', selection: 'none', none: 'auto' } as const)[st.settings.edges] });
          break;
        case 'd':
        case 'D':
          st.setView(st.view === 'dashboard' ? 'scene' : 'dashboard');
          break;
        case 'b':
        case 'B':
          st.setPanels({ bottomOpen: !st.bottomOpen });
          break;
        case 'a':
        case 'A':
          st.setRightTab('assistant');
          break;
        case '+':
        case '=':
          getEngine()?.zoomBy(0.7);
          break;
        case '-':
          getEngine()?.zoomBy(1.45);
          break;
        case '?':
          st.setDialog('shortcuts');
          break;
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
