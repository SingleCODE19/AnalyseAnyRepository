import Anthropic from '@anthropic-ai/sdk';
import type { AnalysisResult, AssistantEvidence, Citation } from '../../shared/types.ts';
import { redactSecrets } from './analysis/security.ts';
import { config } from './config.ts';
import { bm25, getCodeIndex, stem, tokenize } from './search.ts';
import { readSourceFile, type StoredMeta } from './store.ts';

export interface AssistantRequest {
  question: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  focusFile?: number;
}

type Emit = (event: string, data: unknown) => void;

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

/** Retrieval: path/symbol matches, BM25 over code chunks, and structured facts relevant to the question. */
async function retrieve(r: AnalysisResult, meta: StoredMeta, req: AssistantRequest) {
  const q = req.question;
  const qTokens = new Set(tokenize(q));
  const boost = new Map<number, number>();
  const evidence: AssistantEvidence[] = [];
  const seen = new Set<string>();
  const addEv = (e: AssistantEvidence) => {
    const k = `${e.file}:${e.startLine}`;
    if (seen.has(k) || evidence.some((x) => x.file === e.file && x.startLine <= e.endLine && e.startLine <= x.endLine)) return;
    seen.add(k);
    evidence.push(e);
  };
  if (req.focusFile != null && r.files[req.focusFile]) boost.set(req.focusFile, 1.5);
  // Files explicitly named in the question.
  for (const f of r.files) {
    if (q.includes(f.path) || (f.name.length > 4 && new RegExp(`\\b${f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q))) boost.set(f.id, (boost.get(f.id) ?? 0) + 2);
    else {
      const parts = f.path.toLowerCase().split(/[/._-]/).filter((x) => x.length > 3);
      const n = parts.filter((p) => qTokens.has(stem(p))).length;
      if (n) boost.set(f.id, (boost.get(f.id) ?? 0) + 0.25 * n);
    }
  }
  // Identifiers in the question that name symbols exactly.
  const idents = new Set<string>();
  for (const m of q.matchAll(/`([A-Za-z_][\w.]*)`|([A-Za-z_][A-Za-z0-9_]{2,})(\()?/g)) {
    const id = m[1] ?? m[2];
    const codeShaped = !!m[1] || !!m[3] || /_|\d|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(id) || (/^[A-Z][a-z]{3,}$/.test(id) && m.index! > 0);
    if (codeShaped) for (const part of id.split('.')) if (part.length > 2) idents.add(part);
  }
  if (idents.size) {
    const defs = r.files.flatMap((f) => f.symbols.filter((s) => idents.has(s.name)).map((s) => ({ f, s })));
    defs.sort((a, b) => Number(a.f.category === 'test') - Number(b.f.category === 'test') || Number(!!a.s.parent) - Number(!!b.s.parent));
    for (const { f, s } of defs.slice(0, 6)) {
      const long = s.lines > 120;
      addEv({ file: f.id, path: f.path, startLine: s.startLine, endLine: long ? s.startLine + 79 : s.endLine, reason: `defines ${s.kind} \`${s.parent ? s.parent + '.' : ''}${s.name}\`${long ? ` (first 80 of ${s.lines} lines)` : ''}` });
    }
  }
  if (req.focusFile != null && r.files[req.focusFile]) {
    const f = r.files[req.focusFile];
    addEv({ file: f.id, path: f.path, startLine: 1, endLine: Math.min(f.lines.total, 150), reason: 'currently selected file' });
  }
  const index = await getCodeIndex(r, meta);
  for (const { chunk } of bm25(index, q, 14, boost)) {
    addEv({ file: chunk.file, path: r.files[chunk.file].path, startLine: chunk.start, endLine: chunk.end, reason: `matches terms (${chunk.label.split(' ').slice(1).join(' ') || 'code'})` });
  }
  return { evidence: evidence.slice(0, 16), facts: facts(r, q) };
}

function facts(r: AnalysisResult, q: string): string {
  const s = r.summary;
  const P = (id: number) => r.files[id].path;
  const out: string[] = [];
  out.push(`Repository: ${r.meta.name} (${r.meta.source.label}). ${s.files} files, ${s.codeLines} code lines. Languages: ${s.languages.slice(0, 6).map((l) => `${l.language} ${l.percent}%`).join(', ')}.`);
  const st = r.stack;
  const names = (xs: { name: string }[]) => xs.map((x) => x.name).join(', ') || 'none detected';
  out.push(`Frameworks: ${names(st.frameworks)}. Databases/ORMs: ${names(st.databases)}. Tests: ${names(st.testFrameworks)}. Build/tooling: ${names(st.buildTools)}. Package managers: ${names(st.packageManagers)}.`);
  out.push(`Entry points: ${r.architecture.entryPoints.slice(0, 12).map((e) => `${P(e.file)} (${e.reason})`).join('; ') || 'none detected'}.`);
  out.push(`Layers: ${r.architecture.layers.map((l) => `${l.label}: ${l.files.length} files`).join('; ')}.`);
  out.push(`Largest modules: ${r.architecture.modules.slice(0, 10).map((m) => `${m.path || '(root)'} (${m.files.length} files)`).join(', ')}.`);
  out.push(`Most imported files: ${[...r.files].filter((f) => f.fanIn).sort((a, b) => b.fanIn - a.fanIn).slice(0, 8).map((f) => `${f.path} (${f.fanIn})`).join(', ')}.`);
  const ql = q.toLowerCase();
  if (/\b(api|route|endpoint|http|rest|url|handler|controller)/.test(ql)) out.push(`HTTP routes (${r.architecture.endpoints.length}): ${r.architecture.endpoints.slice(0, 80).map((e) => `${e.method} ${e.path} → ${P(e.file)}:${e.line}`).join('; ')}.`);
  if (/\b(secur|vulnerab|secret|risk|injection|unsafe|issue|problem|bug|quality|debt|smell|improve|refactor|complex)/.test(ql)) {
    out.push(`Top findings: ${r.findings.filter((f) => f.severity !== 'info').slice(0, 25).map((f) => `[${f.severity}] ${f.title}${f.file != null ? ` at ${P(f.file)}${f.line ? ':' + f.line : ''}` : ''}`).join('; ')}.`);
  }
  if (/\b(depend|package|librar|import|cycle|circular|coupl)/.test(ql)) {
    out.push(`External packages (used): ${r.externals.filter((e) => e.importedBy.length).slice(0, 40).map((e) => `${e.name} (${e.importedBy.length} files)`).join(', ')}. Possibly unused: ${r.externals.filter((e) => e.usage === 'unused-heuristic').map((e) => e.name).join(', ') || 'none'}.`);
    out.push(`Circular dependencies: ${r.cycles.slice(0, 10).map((c) => c.path.map((p) => P(p.from)).join(' → ')).join(' | ') || 'none'}.`);
  }
  if (/\b(git|commit|history|author|contributor|change|churn|hotspot|owner)/.test(ql) && r.git.available) {
    out.push(`Git: ${r.git.totalCommitsAnalysed} commits analysed, ${r.git.contributors.length} contributors (top: ${r.git.contributors.slice(0, 5).map((c) => `${c.name} ${c.commits}`).join(', ')}). Hotspots: ${r.git.hotspots.slice(0, 8).map((h) => `${P(h.file)} (${h.commits} commits, complexity ${h.complexity})`).join(', ')}.`);
  }
  if (/\b(test|coverage|spec)/.test(ql)) out.push(`Tests: ${s.testFiles} test files, ${s.testCases} test cases. ${s.coverage ? `Coverage report: ${s.coverage.linePercent}% lines.` : 'No coverage report found.'}`);
  out.push(`Architecture notes: ${r.architecture.narrative.map((n) => n.text).join(' ')}`);
  return out.join('\n');
}

async function excerpt(r: AnalysisResult, meta: StoredMeta, e: AssistantEvidence): Promise<string | null> {
  const f = r.files[e.file];
  const text = await readSourceFile(meta, f.path);
  if (text == null) return null;
  const lines = redactSecrets(f.path, text).split('\n');
  const start = Math.max(1, e.startLine);
  const end = Math.min(lines.length, e.endLine, start + 159);
  const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(5)}| ${l.length > 400 ? l.slice(0, 400) + '…' : l}`).join('\n');
  return `--- ${f.path}:${start}-${end} (${f.language}; ${e.reason}) ---\n${body}`;
}

/** Validates `path:line` references in the answer against the analysed files. */
export function validateCitations(r: AnalysisResult, answer: string): Citation[] {
  const byPath = new Map(r.files.map((f) => [f.path, f]));
  const out: Citation[] = [];
  const seen = new Set<string>();
  for (const m of answer.matchAll(/(?<![\w/.-])((?:[\w@+-]+\/)*[\w@+.-]+\.[A-Za-z0-9]{1,10})(?::(\d+)(?:[-–](\d+))?)?/g)) {
    const p = m[1].replace(/^\.\//, '');
    if (!m[2] && !p.includes('/')) continue;
    const key = m[0];
    if (seen.has(key)) continue;
    seen.add(key);
    const f = byPath.get(p);
    const line = m[2] ? +m[2] : undefined;
    const endLine = m[3] ? +m[3] : undefined;
    if (!f) {
      if (/^[\w.-]+\.(com|org|io|net|dev)$/.test(p) || /^\d/.test(p)) continue;
      out.push({ path: p, file: null, line, endLine, valid: false });
      continue;
    }
    const valid = line == null || (line >= 1 && line <= Math.max(1, f.lines.total) && (endLine == null || (endLine >= line && endLine <= f.lines.total + 1)));
    out.push({ path: p, file: f.id, line, endLine, valid });
  }
  return out;
}

export async function runAssistant(r: AnalysisResult, meta: StoredMeta, req: AssistantRequest, emit: Emit, signal: AbortSignal) {
  const { evidence, facts: factText } = await retrieve(r, meta, req);
  emit('evidence', evidence);
  if (config.assistant.provider === 'none') {
    emit('done', { mode: 'retrieval', citations: [], message: 'AI answering is not configured on this server, so only the retrieved code locations are shown. Configure GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, or ASSISTANT_PROVIDER=ollama to enable answers.' });
    return;
  }
  const parts: string[] = [];
  let budget = config.assistant.maxContextChars - factText.length;
  for (const e of evidence) {
    const x = await excerpt(r, meta, e);
    if (!x) continue;
    if (x.length > budget) break;
    budget -= x.length;
    parts.push(x);
  }
  const system = `You are the code-analysis assistant of a repository explorer. You answer questions about the repository "${r.meta.name}" using ONLY the repository facts and code excerpts supplied in the latest user message (they come from a static analysis of the repository and from its source files).

Rules:
- Every statement about the code must be supported by the supplied excerpts or facts. Cite the evidence inline as \`path/to/file.ext:LINE\` or \`path/to/file.ext:START-END\`, using paths exactly as they appear in the excerpt headers and the line numbers shown in the excerpt gutter.
- Never invent files, functions, classes, dependencies or behaviour. If the supplied context is not enough to answer, say so plainly and point to the files that look most relevant.
- Secret values in the excerpts are redacted; never guess or reconstruct them.
- Be concise and structured (short paragraphs or lists, markdown).`;
  const history = (req.history ?? []).slice(-6).map((h) => ({ role: h.role, content: h.content.slice(0, 8000) }));
  const user = `Repository facts (from static analysis):\n${factText}\n\nCode excerpts (line-numbered, secrets redacted):\n${parts.join('\n\n') || '(no matching code was found)'}\n\nQuestion: ${req.question}`;

  try {
    if (config.assistant.provider === 'gemini') {
      const apiKey = config.assistant.apiKey;
      if (!apiKey) {
        emit('error', { message: 'GEMINI_API_KEY is not set on the server.' });
        return;
      }
      const model = config.assistant.model || 'gemini-flash-latest';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
      const contents = [
        ...history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
        { role: 'user', parts: [{ text: user }] },
      ];
      const payload = JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        generationConfig: { maxOutputTokens: 8192 },
      });

      let res: Response | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: payload,
          signal,
        });
        if ((res.status !== 503 && res.status !== 429) || attempt === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
      }

      if (!res || !res.ok || !res.body) {
        let detail = '';
        try {
          const errJson = (await res?.json()) as { error?: { message?: string } };
          if (errJson?.error?.message) detail = ` — ${errJson.error.message}`;
        } catch {
          /* ignore non-JSON body */
        }
        emit('error', { message: `Gemini API returned ${res?.status ?? 'error'} for model "${model}"${detail}` });
        return;
      }

      let fullText = '';
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data: ')) continue;
          const raw = line.slice(6).trim();
          if (!raw || raw === '[DONE]') continue;
          try {
            const parsed = JSON.parse(raw) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
            const chunk = parsed.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
            if (chunk) {
              fullText += chunk;
              emit('delta', chunk);
            }
          } catch {
            /* partial SSE frame */
          }
        }
      }
      emit('done', { mode: 'ai', model, citations: validateCitations(r, fullText) });
      return;
    }

    if (config.assistant.provider === 'openai' || config.assistant.provider === 'ollama') {
      const model = config.assistant.model || (config.assistant.provider === 'ollama' ? 'llama3.2' : 'gpt-4o-mini');
      const baseUrl = config.assistant.baseUrl || 'https://api.openai.com/v1';
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.assistant.apiKey && config.assistant.provider !== 'ollama') {
        headers.authorization = `Bearer ${config.assistant.apiKey}`;
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          stream: true,
          messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: user }],
        }),
        signal,
      });
      if (!res.ok || !res.body) {
        emit('error', { message: `${config.assistant.provider} API returned ${res.status}. Check base URL, key, and model "${model}".` });
        return;
      }
      let fullText = '';
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data: ')) continue;
          const raw = line.slice(6).trim();
          if (!raw || raw === '[DONE]') continue;
          try {
            const parsed = JSON.parse(raw) as { choices?: { delta?: { content?: string } }[] };
            const chunk = parsed.choices?.[0]?.delta?.content ?? '';
            if (chunk) {
              fullText += chunk;
              emit('delta', chunk);
            }
          } catch {
            /* partial SSE frame */
          }
        }
      }
      emit('done', { mode: 'ai', model, citations: validateCitations(r, fullText) });
      return;
    }

    const stream = getClient().beta.messages.stream(
      {
        model: config.assistant.model,
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system,
        messages: [...history, { role: 'user', content: user }],
      },
      { signal },
    );
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') emit('delta', ev.delta.text);
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') {
      emit('error', { message: 'The model declined to answer this request.' });
      return;
    }
    const text = final.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    emit('done', { mode: 'ai', model: final.model, citations: validateCitations(r, text), truncated: final.stop_reason === 'max_tokens' });
  } catch (e) {
    if (signal.aborted) return;
    let message = 'The assistant request failed.';
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) message = 'The assistant has no valid Anthropic credentials on the server. Run `ant auth login` on the server machine or set ANTHROPIC_API_KEY, then restart.';
    else if (e instanceof Anthropic.RateLimitError) message = 'The AI provider is rate-limiting requests. Try again shortly.';
    else if (e instanceof Anthropic.APIConnectionError) message = 'The server could not reach the AI provider.';
    else if (e instanceof Anthropic.APIError) message = `The AI provider returned an error (${e.status ?? 'unknown status'}).`;
    else if (e instanceof Error && /credential|api key|auth/i.test(e.message)) message = 'The assistant has no valid credentials on the server. Set GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY, then restart.';
    emit('error', { message });
  }
}