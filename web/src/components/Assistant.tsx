import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AssistantEvidence, Citation } from '../../../shared/types';
import { api } from '../api';
import { useStore } from '../store';
import { FileLink, Icon, Spinner } from './ui';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  evidence?: AssistantEvidence[];
  citations?: Citation[];
  mode?: 'ai' | 'retrieval';
  note?: string;
  error?: string;
  streaming?: boolean;
  truncated?: boolean;
}

const SUGGESTIONS = [
  'What does this project do and how is it structured?',
  'Where are the entry points and how does a request flow through the code?',
  'Which files are the riskiest to change, and why?',
  'How is data stored and accessed?',
  'Where is authentication or authorisation handled?',
];

export function Assistant() {
  const analysisId = useStore((s) => s.analysisId);
  const config = useStore((s) => s.config);
  const model = useStore((s) => s.model);
  const selection = useStore((s) => s.selection);
  const seed = useStore((s) => s.assistantSeed);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [useFocus, setUseFocus] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const busy = messages.some((m) => m.streaming);
  const enabled = !!config?.assistant.enabled;

  useEffect(() => {
    setMessages([]);
    abortRef.current?.abort();
  }, [analysisId]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages]);

  const focusFile = selection?.kind === 'file' ? selection.id : undefined;

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || !analysisId || busy) return;
    setInput('');
    const history = messages.filter((m) => !m.error && m.content).slice(-6).map((m) => ({ role: m.role, content: m.content }));
    const next: Message[] = [...messages, { role: 'user', content: q }, { role: 'assistant', content: '', streaming: true }];
    setMessages(next);
    const ac = new AbortController();
    abortRef.current = ac;
    const update = (fn: (m: Message) => Message) =>
      setMessages((ms) => {
        const copy = [...ms];
        copy[copy.length - 1] = fn(copy[copy.length - 1]);
        return copy;
      });
    try {
      await api.ask(
        analysisId,
        { question: q, history, focusFile: useFocus ? focusFile : undefined },
        {
          evidence: (e) => update((m) => ({ ...m, evidence: e })),
          delta: (t) => update((m) => ({ ...m, content: m.content + t })),
          done: (d) => update((m) => ({ ...m, streaming: false, mode: d.mode, citations: d.citations, note: d.message, truncated: d.truncated })),
          error: (msg) => update((m) => ({ ...m, streaming: false, error: msg })),
        },
        ac.signal,
      );
      update((m) => (m.streaming ? { ...m, streaming: false } : m));
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      update((m) => ({ ...m, streaming: false, error: aborted ? undefined : (e as Error).message, note: aborted ? 'Stopped.' : m.note }));
    }
  };

  useEffect(() => {
    if (seed) void send(seed.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);

  if (!model) return null;

  return (
    <>
      <div className="chat" ref={chatRef}>
        <div className={`callout${enabled ? '' : ''}`}>
          <Icon name={enabled ? 'sparkle' : 'info'} size={15} />
          <span>
            {enabled ? (
              <>
                Answers come from <b>{config?.assistant.provider}</b> (<code>{config?.assistant.model}</code>), grounded only in code retrieved from this repository. Every claim should cite a file and line; citations are checked against the index.
              </>
            ) : (
              <>
                AI answering is not configured on this server, so the assistant shows the most relevant code locations it retrieves for your question. To enable answers, set <code>GEMINI_API_KEY</code>, <code>OPENAI_API_KEY</code>, <code>ANTHROPIC_API_KEY</code>, or <code>ASSISTANT_PROVIDER=ollama</code> (see the README).
              </>
            )}
          </span>
        </div>
        {messages.length === 0 && (
          <div className="msg">
            <div className="who">Try asking</div>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            <div className="who">{m.role === 'user' ? 'You' : m.mode === 'retrieval' ? 'Retrieved code' : 'Assistant'}</div>
            {m.role === 'user' ? (
              <div className="bubble">{m.content}</div>
            ) : (
              <>
                {m.content && (
                  <div className="answer">
                    <Markdown text={m.content} citations={m.citations} />
                  </div>
                )}
                {m.streaming && !m.content && (
                  <div className="row muted">
                    <Spinner /> {m.evidence ? `Reading ${m.evidence.length} retrieved code locations…` : 'Searching the index…'}
                  </div>
                )}
                {m.note && <div className="hint">{m.note}</div>}
                {m.truncated && <div className="hint">The answer reached the length limit and may be incomplete.</div>}
                {m.error && (
                  <div className="callout error">
                    <Icon name="alert" size={15} />
                    {m.error}
                  </div>
                )}
                {m.citations && m.citations.some((c) => !c.valid) && (
                  <div className="hint">Citations shown struck through do not match a file or line range in the index; treat those statements with caution.</div>
                )}
                {m.evidence && m.evidence.length > 0 && (
                  <details className="evidence" open={m.mode === 'retrieval'}>
                    <summary>
                      {m.evidence.length} retrieved code location{m.evidence.length === 1 ? '' : 's'}
                    </summary>
                    <div className="list" style={{ border: 0, borderRadius: 0 }}>
                      {m.evidence.map((e, k) => (
                        <div key={k} className="list-item static" style={{ display: 'grid', gap: 2 }}>
                          <FileLink file={e.file} line={e.startLine} endLine={e.endLine} />
                          <span className="faint" style={{ fontSize: 11.5 }}>
                            {e.reason}
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        ))}
      </div>
      <div className="composer">
        {focusFile != null && (
          <label className="check" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={useFocus} onChange={(e) => setUseFocus(e.target.checked)} />
            Prioritise the selected file <span className="mono ellipsis">{model.files[focusFile].path}</span>
          </label>
        )}
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about this codebase…"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
          aria-label="Question for the assistant"
        />
        <div className="row">
          <span className="hint grow">Enter to send · Shift+Enter for a new line</span>
          {messages.length > 0 && !busy && (
            <button className="btn small ghost" onClick={() => setMessages([])}>
              Clear
            </button>
          )}
          {busy ? (
            <button className="btn small" onClick={() => abortRef.current?.abort()}>
              <Icon name="stop" size={12} /> Stop
            </button>
          ) : (
            <button className="btn small primary" disabled={!input.trim()} onClick={() => void send(input)}>
              <Icon name="send" size={12} /> Ask
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/* --------------------------------------------------------------- minimal, safe markdown --------------------------------------------------------------- */

const CITE_RE = /`?((?:[\w@.-]+\/)*[\w@.-]+\.[\w]+):(\d+)(?:-(\d+))?`?/g;

function Markdown({ text, citations }: { text: string; citations?: Citation[] }) {
  const model = useStore((s) => s.model);
  const pathIndex = useMemo(() => new Map(model?.files.map((f) => [f.path, f.id]) ?? []), [model]);
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const inline = (s: string, key: string): ReactNode[] => renderInline(s, key, pathIndex, citations);
  return (
    <>
      {blocks.map((b, i) => {
        if ('items' in b) {
          const items = b.items.map((it, k) => <li key={k}>{inline(it, `l${i}-${k}`)}</li>);
          return b.type === 'ul' ? <ul key={i}>{items}</ul> : <ol key={i}>{items}</ol>;
        }
        if (b.type === 'code')
          return (
            <pre key={i}>
              <code>{b.text}</code>
            </pre>
          );
        if (b.type === 'h') return <h4 key={i}>{inline(b.text, `h${i}`)}</h4>;
        return <p key={i}>{inline(b.text, `p${i}`)}</p>;
      })}
    </>
  );
}

type Block = { type: 'p' | 'h' | 'code'; text: string } | { type: 'ul' | 'ol'; items: string[] };

function parseBlocks(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      out.push({ type: 'code', text: buf.join('\n') });
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      out.push({ type: 'h', text: line.replace(/^#+\s*/, '') });
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''));
      out.push({ type: 'ul', items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
      out.push({ type: 'ol', items });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !lines[i].startsWith('```') && !/^#{1,6}\s/.test(lines[i]) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) buf.push(lines[i++]);
    out.push({ type: 'p', text: buf.join(' ') });
  }
  return out;
}

function renderInline(s: string, key: string, pathIndex: Map<string, number>, citations?: Citation[]): ReactNode[] {
  // Citations first (path:line), then inline code and bold.
  const parts: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  CITE_RE.lastIndex = 0;
  let k = 0;
  while ((m = CITE_RE.exec(s))) {
    if (m.index > last) parts.push(...renderCodeBold(s.slice(last, m.index), `${key}-${k++}`));
    const path = m[1];
    const line = Number(m[2]);
    const end = m[3] ? Number(m[3]) : undefined;
    const fid = pathIndex.get(path) ?? [...pathIndex.entries()].find(([p]) => p.endsWith('/' + path))?.[1];
    const cite = citations?.find((c) => c.path === path && c.line === line);
    const valid = fid != null && (cite ? cite.valid : true);
    parts.push(
      valid ? (
        <FileLink key={`${key}-c${k++}`} file={fid!} line={line} endLine={end} />
      ) : (
        <span key={`${key}-c${k++}`} className="file-link invalid" title="This citation does not match the indexed repository">
          {m[0].replace(/`/g, '')}
        </span>
      ),
    );
    last = m.index + m[0].length;
  }
  if (last < s.length) parts.push(...renderCodeBold(s.slice(last), `${key}-${k++}`));
  return parts;
}

function renderCodeBold(s: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(<Fragment key={`${key}t${k++}`}>{s.slice(last, m.index)}</Fragment>);
    if (m[1]) out.push(<code key={`${key}c${k++}`}>{m[1].slice(1, -1)}</code>);
    else out.push(<strong key={`${key}b${k++}`}>{m[2].slice(2, -2)}</strong>);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(<Fragment key={`${key}t${k++}`}>{s.slice(last)}</Fragment>);
  return out;
}
