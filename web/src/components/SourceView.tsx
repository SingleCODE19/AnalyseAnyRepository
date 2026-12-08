import { useEffect, useMemo, useState } from 'react';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import rust from 'highlight.js/lib/languages/rust';
import ruby from 'highlight.js/lib/languages/ruby';
import php from 'highlight.js/lib/languages/php';
import csharp from 'highlight.js/lib/languages/csharp';
import cpp from 'highlight.js/lib/languages/cpp';
import c from 'highlight.js/lib/languages/c';
import swift from 'highlight.js/lib/languages/swift';
import scala from 'highlight.js/lib/languages/scala';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import makefile from 'highlight.js/lib/languages/makefile';
import { api } from '../api';
import { useStore } from '../store';
import { Icon, Spinner, useVirtual } from './ui';

const LANGS: [string, Parameters<typeof hljs.registerLanguage>[1]][] = [
  ['javascript', javascript], ['typescript', typescript], ['python', python], ['go', go], ['java', java], ['kotlin', kotlin], ['rust', rust], ['ruby', ruby],
  ['php', php], ['csharp', csharp], ['cpp', cpp], ['c', c], ['swift', swift], ['scala', scala], ['xml', xml], ['css', css], ['scss', scss], ['json', json],
  ['yaml', yaml], ['markdown', markdown], ['bash', bash], ['sql', sql], ['dockerfile', dockerfile], ['ini', ini], ['makefile', makefile],
];
for (const [n, l] of LANGS) hljs.registerLanguage(n, l);

const MAP: Record<string, string> = {
  JavaScript: 'javascript', TypeScript: 'typescript', TSX: 'typescript', JSX: 'javascript', Python: 'python', Go: 'go', Java: 'java', Kotlin: 'kotlin',
  Rust: 'rust', Ruby: 'ruby', PHP: 'php', 'C#': 'csharp', 'C++': 'cpp', C: 'c', 'Objective-C': 'c', Swift: 'swift', Scala: 'scala', HTML: 'xml', XML: 'xml',
  Vue: 'xml', Svelte: 'xml', CSS: 'css', SCSS: 'scss', Sass: 'scss', Less: 'scss', JSON: 'json', YAML: 'yaml', Markdown: 'markdown', Shell: 'bash',
  SQL: 'sql', Dockerfile: 'dockerfile', TOML: 'ini', INI: 'ini', Makefile: 'makefile',
};

const MAX_HIGHLIGHT = 400_000;
const ROW = 18;

/** Highlights line by line (keeping multi-line state) so each source line can be its own table row. */
function highlightLines(text: string, language: string): string[] {
  const lang = MAP[language];
  const lines = text.split('\n');
  if (!lang || text.length > MAX_HIGHLIGHT) return lines.map(escapeHtml);
  try {
    const html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    return splitHtmlLines(html);
  } catch {
    return lines.map(escapeHtml);
  }
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Splits highlighted HTML into lines, closing and reopening spans across line breaks. */
function splitHtmlLines(html: string): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]) {
      open.push(m[1]);
      cur += m[1];
    } else if (m[2]) {
      open.pop();
      cur += m[2];
    } else if (m[3]) {
      cur += '</span>'.repeat(open.length);
      out.push(cur);
      cur = open.join('');
    } else cur += m[4];
  }
  out.push(cur + '</span>'.repeat(open.length));
  return out;
}

export function SourceView({ fileId }: { fileId: number }) {
  const analysisId = useStore((s) => s.analysisId);
  const target = useStore((s) => s.sourceTarget);
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; text?: string; language?: string; error?: string }>({ status: 'loading' });

  useEffect(() => {
    if (!analysisId) return;
    let cancelled = false;
    setState({ status: 'loading' });
    api
      .source(analysisId, fileId)
      .then((r) => !cancelled && setState({ status: 'ready', text: r.text, language: r.language }))
      .catch((e: Error) => !cancelled && setState({ status: 'error', error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [analysisId, fileId]);

  const lines = useMemo(() => (state.text != null ? highlightLines(state.text, state.language ?? '') : []), [state.text, state.language]);
  const width = useMemo(() => {
    let max = 0;
    for (const l of (state.text ?? '').split('\n')) max = Math.max(max, l.replace(/\t/g, '    ').length);
    return Math.min(40000, max * 7.3 + 90);
  }, [state.text]);
  const hl = target && target.file === fileId ? target : null;
  const v = useVirtual(lines.length, ROW, 30);
  const bodyRef = v.ref;

  useEffect(() => {
    if (!hl || state.status !== 'ready') return;
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = Math.max(0, (hl.line - 1) * ROW - body.clientHeight / 3);
    const panel = body.closest('.panel-body') as HTMLElement | null;
    const src = body.closest('.source') as HTMLElement | null;
    if (panel && src) panel.scrollTo({ top: Math.max(0, src.offsetTop - 60), behavior: 'smooth' });
  }, [hl, state.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state.status === 'loading')
    return (
      <div className="source">
        <div className="source-head">Loading source…</div>
        <div style={{ padding: 16, display: 'grid', placeItems: 'center' }}>
          <Spinner />
        </div>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="source">
        <div className="source-head">
          <Icon name="info" size={13} /> Source preview not available: {state.error}
        </div>
      </div>
    );

  const start = hl?.line ?? 0;
  const end = hl?.endLine ?? start;
  return (
    <div className="source">
      <div className="source-head">
        <span className="grow">
          {lines.length.toLocaleString('en-US')} lines · {state.language}
          {state.text && state.text.length > MAX_HIGHLIGHT ? ' · too large to highlight' : ''}
        </span>
        <span title="Values that look like secrets are replaced before the source leaves the server">secrets redacted</span>
      </div>
      <div className="source-body" ref={bodyRef} style={{ height: Math.min(520, Math.max(1, lines.length) * ROW + 2) }}>
        <div style={{ height: v.total, width, position: 'relative' }}>
          {lines.slice(v.start, v.end).map((html, k) => {
            const n = v.start + k + 1;
            const inRange = hl && n >= start && n <= end;
            return (
              <div key={n} className={`src-row${inRange ? ' hl' : ''}${n === start ? ' anchor' : ''}`} style={{ top: (n - 1) * ROW }}>
                <span className="ln">{n}</span>
                <span className="code" dangerouslySetInnerHTML={{ __html: html || ' ' }} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
