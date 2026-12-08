import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Severity } from '../../../shared/types';
import { SEVERITY_COLOR, SEVERITY_LABEL } from '../lib/colors';
import { useStore } from '../store';

const PATHS: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.35-4.35',
  cube: 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 0v9m0 0 8-4.5M12 12 4 7.5M12 12v9',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-2-1.2L14.5 3h-4l-.4 2.6a7.3 7.3 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.3 7.3 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.3 7.3 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z',
  download: 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14',
  x: 'M6 6l12 12M18 6 6 18',
  chevronRight: 'm9 6 6 6-6 6',
  chevronDown: 'm6 9 6 6 6-6',
  chevronLeft: 'm15 6-6 6 6 6',
  chevronUp: 'm6 15 6-6 6 6',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11Z',
  file: 'M7 3h7l5 5v11.5A1.5 1.5 0 0 1 17.5 21h-10A1.5 1.5 0 0 1 6 19.5v-15A1.5 1.5 0 0 1 7.5 3H7Zm7 0v5h5',
  home: 'M4 11 12 4l8 7M6 9.5V20h12V9.5',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  shrink: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  up: 'M12 19V5m0 0-6 6m6-6 6 6',
  layers: 'm12 4 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5',
  graph: 'M6 6m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 7m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 18m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M8 6.5l8 .5M7 8l4 8.5M17 9l-4 7.5',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z',
  shield: 'M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6l-7-3Z',
  branch: 'M7 4v12m0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm10-9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 0c0 5-10 3-10 9',
  boxes: 'M3 14h7v7H3zM14 14h7v7h-7zM8.5 3h7v7h-7z',
  sparkle: 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18',
  github: 'M9 19c-4 1.5-4-2-6-2.5M15 21v-3.5a3 3 0 0 0-.8-2.3c2.8-.3 5.8-1.4 5.8-6.2a4.8 4.8 0 0 0-1.3-3.3 4.5 4.5 0 0 0-.1-3.3s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.1 5.4 2.4 5.4 2.4a4.5 4.5 0 0 0-.1 3.3A4.8 4.8 0 0 0 4 9c0 4.8 3 5.9 5.8 6.2a3 3 0 0 0-.8 2.3V21',
  upload: 'M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 16v3h14v-3',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  trash: 'M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  key: 'M14.5 9.5a4 4 0 1 0-3.9 3.1L4 19v1h3v-2h2v-2h2l1.5-1.5a4 4 0 0 0 2-5.1Z',
  info: 'M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  alert: 'M12 9v4m0 4h.01M10.3 4.2 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z',
  check: 'm5 12 5 5 9-10',
  play: 'M7 5v14l11-7L7 5Z',
  stop: 'M7 7h10v10H7z',
  tag: 'M3 12V4h8l9 9-8 8-9-9Zm4.5-4.5h.01',
  label: 'M4 7h16M4 12h10M4 17h7',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
  sidebarLeft: 'M4 4h16v16H4zM9 4v16',
  sidebarRight: 'M4 4h16v16H4zM15 4v16',
  panelBottom: 'M4 4h16v16H4zM4 15h16',
  filter: 'M4 5h16l-6 7.5V19l-4 1v-7.5L4 5Z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-5a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  send: 'm4 12 16-8-6 16-2.5-6.5L4 12Z',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  terminal: 'M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12 15h4',
  flame: 'M12 21c-4 0-6.5-2.7-6.5-6.3 0-4.5 4-6.2 4.5-10.7 2.6 1.6 4 4.1 4 6.5.8-.6 1.3-1.6 1.4-2.8 1.7 1.4 3.1 3.9 3.1 6.7C18.5 18.3 16 21 12 21Z',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 15V9a4 4 0 0 1 4-4h6M18 9v6a4 4 0 0 1-4 4H8',
  cycle: 'M4 12a8 8 0 0 1 13.7-5.7L20 8.6M20 4v4.6h-4.6M20 12a8 8 0 0 1-13.7 5.7L4 15.4M4 20v-4.6h4.6',
  package: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9M8 5.3l8 4.4',
};

export function Icon({ name, size = 16, stroke = 1.7, className }: { name: keyof typeof PATHS | string; size?: number; stroke?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.info} />
    </svg>
  );
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#1f2226" />
      <circle cx="16" cy="17" r="10" fill="none" stroke="#3a3f47" strokeWidth="2" />
      <rect x="10" y="12" width="4" height="9" rx="1" fill="#338ced" />
      <rect x="15" y="8" width="4" height="13" rx="1" fill="#e4e6e9" />
      <rect x="20" y="14" width="3" height="7" rx="1" fill="#6aabf1" />
    </svg>
  );
}

export function SeverityBadge({ severity, compact = false }: { severity: Severity; compact?: boolean }) {
  const c = SEVERITY_COLOR[severity];
  return (
    <span className="sev-badge" style={{ background: c + '22', color: severity === 'info' ? 'var(--text-2)' : c }} title={`${SEVERITY_LABEL[severity]} severity`}>
      <i style={{ background: c }} />
      {compact ? SEVERITY_LABEL[severity][0] : SEVERITY_LABEL[severity]}
    </span>
  );
}

export function IconButton({ icon, title, onClick, on, disabled, small, size }: { icon: string; title: string; onClick: () => void; on?: boolean; disabled?: boolean; small?: boolean; size?: number }) {
  return (
    <button type="button" className={`icon-btn${on ? ' on' : ''}${small ? ' small' : ''}`} title={title} aria-label={title} aria-pressed={on} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={size ?? (small ? 14 : 16)} />
    </button>
  );
}

export function Kv({ k, v, sub, onClick, title }: { k: string; v: ReactNode; sub?: ReactNode; onClick?: () => void; title?: string }) {
  return (
    <div className={`kv${onClick ? ' clickable' : ''}`} onClick={onClick} title={title} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={(e) => onClick && (e.key === 'Enter' || e.key === ' ') && onClick()}>
      <div className="k">{k}</div>
      <div className="v">
        {v}
        {sub != null && <small> {sub}</small>}
      </div>
    </div>
  );
}

export function NotAvailable({ text = 'Not available' }: { text?: string }) {
  return <span className="na">{text}</span>;
}

/** Clickable file reference that selects the file and opens it at a line. */
export function FileLink({ file, line, endLine, children, title }: { file: number; line?: number; endLine?: number; children?: ReactNode; title?: string }) {
  const model = useStore((s) => s.model);
  const openSource = useStore((s) => s.openSource);
  const select = useStore((s) => s.select);
  const path = model?.files[file]?.path ?? `#${file}`;
  return (
    <button
      type="button"
      className="file-link"
      title={title ?? path}
      onClick={(e) => {
        e.stopPropagation();
        if (line) openSource(file, line, endLine);
        else select({ kind: 'file', id: file }, { fly: true });
      }}
    >
      {children ?? `${path}${line ? `:${line}${endLine && endLine !== line ? `-${endLine}` : ''}` : ''}`}
    </button>
  );
}

/** Minimal fixed-row-height virtualisation for long lists. */
export function useVirtual(count: number, rowHeight: number, overscan = 8) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState({ top: 0, height: 600 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setState({ top: el.scrollTop, height: el.clientHeight });
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [count > 0]); // re-attach once the scroll container exists (e.g. after loading)
  const start = Math.max(0, Math.floor(state.top / rowHeight) - overscan);
  const end = Math.min(count, Math.ceil((state.top + state.height) / rowHeight) + overscan);
  const scrollTo = (index: number) => {
    const el = ref.current;
    if (!el) return;
    const y = index * rowHeight;
    if (y < el.scrollTop + rowHeight || y > el.scrollTop + el.clientHeight - rowHeight * 2) el.scrollTop = Math.max(0, y - el.clientHeight / 3);
  };
  return { ref, start, end, total: count * rowHeight, scrollTo };
}

export function Dialog({ title, onClose, children, width }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} style={width ? { width: `min(${width}px, 100%)` } : undefined}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <IconButton icon="x" title="Close" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}

export function Spinner() {
  return <div className="spinner" role="status" aria-label="Loading" />;
}
