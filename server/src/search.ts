import type { AnalysisResult, SearchHit } from '../../shared/types.ts';
import { redactSecrets } from './analysis/security.ts';
import { readSourceFile, type StoredMeta } from './store.ts';

/** Scores a candidate string against the query: exact > prefix > word-prefix > substring > fuzzy subsequence. */
export function matchScore(q: string, s: string): number {
  if (!q) return 0;
  const a = s.toLowerCase();
  if (a === q) return 100;
  if (a.startsWith(q)) return 85 - Math.min(20, (a.length - q.length) / 4);
  const idx = a.indexOf(q);
  if (idx > 0 && /[^a-z0-9]/.test(a[idx - 1])) return 70 - Math.min(20, idx / 8);
  if (idx >= 0) return 55 - Math.min(20, idx / 8);
  // fuzzy subsequence
  let qi = 0;
  let gaps = 0;
  let last = -1;
  for (let i = 0; i < a.length && qi < q.length; i++) {
    if (a[i] === q[qi]) {
      if (last >= 0 && i - last > 1) gaps++;
      last = i;
      qi++;
    }
  }
  if (qi < q.length || q.length < 3) return 0;
  return Math.max(1, 30 - gaps * 4 - (a.length - q.length) / 10);
}

export function searchAnalysis(r: AnalysisResult, query: string, types: Set<string> | null, limit = 60): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const want = (t: string) => !types || types.has(t);
  if (want('file')) {
    for (const f of r.files) {
      const s = Math.max(matchScore(q, f.name) + 5, matchScore(q, f.path) * 0.9);
      if (s > 0) hits.push({ type: 'file', label: f.name, detail: f.path, file: f.id, score: s });
    }
  }
  if (want('folder')) {
    for (const fo of r.folders) {
      if (!fo.path) continue;
      const s = Math.max(matchScore(q, fo.name) + 3, matchScore(q, fo.path) * 0.85);
      if (s > 0) hits.push({ type: 'folder', label: fo.name + '/', detail: `${fo.path} · ${fo.totalFiles} files`, folder: fo.id, score: s });
    }
  }
  if (want('symbol')) {
    for (const f of r.files) {
      for (const sym of f.symbols) {
        const full = sym.parent ? `${sym.parent}.${sym.name}` : sym.name;
        const s = Math.max(matchScore(q, sym.name) + 4, matchScore(q, full));
        if (s > 0) hits.push({ type: 'symbol', label: full, detail: `${sym.kind} · ${f.path}:${sym.startLine}`, file: f.id, line: sym.startLine, score: s });
      }
    }
  }
  if (want('dependency')) {
    for (const e of r.externals) {
      const s = matchScore(q, e.name);
      if (s > 0) hits.push({ type: 'dependency', label: e.name, detail: `${e.ecosystem} · ${e.usage} · imported by ${e.importedBy.length} file${e.importedBy.length === 1 ? '' : 's'}`, file: e.importedBy[0], score: s - 2 });
    }
  }
  if (want('language')) {
    for (const l of r.summary.languages) {
      const s = matchScore(q, l.language);
      if (s > 0) hits.push({ type: 'language', label: l.language, detail: `${l.files} files · ${l.code.toLocaleString('en-US')} code lines`, score: s - 1 });
    }
  }
  if (want('finding')) {
    for (const fd of r.findings) {
      const s = Math.max(matchScore(q, fd.title), matchScore(q, fd.rule), fd.message.toLowerCase().includes(q) ? 40 : 0);
      if (s > 0) hits.push({ type: 'finding', label: fd.title, detail: `${fd.severity} · ${fd.file != null ? r.files[fd.file].path + (fd.line ? ':' + fd.line : '') : 'repository'}`, file: fd.file, line: fd.line, findingId: fd.id, score: s - 5 });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  // Keep the result list varied: cap each type so files do not crowd out symbols.
  const per = new Map<string, number>();
  const out: SearchHit[] = [];
  for (const h of hits) {
    const n = per.get(h.type) ?? 0;
    if (n >= Math.ceil(limit / 2)) continue;
    per.set(h.type, n + 1);
    out.push(h);
    if (out.length >= limit) break;
  }
  return out;
}

/** Plain-text search over file contents (redacted). */
export async function searchContent(r: AnalysisResult, meta: StoredMeta, query: string, limit = 200): Promise<SearchHit[]> {
  const q = query.toLowerCase();
  if (q.length < 2) return [];
  const hits: SearchHit[] = [];
  for (const f of r.files) {
    if (f.binary || f.size > 1024 * 1024 || f.category === 'lock' || f.generated) continue;
    const text = await readSourceFile(meta, f.path);
    if (!text || !text.toLowerCase().includes(q)) continue;
    const lines = redactSecrets(f.path, text).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(q)) continue;
      hits.push({ type: 'content', label: lines[i].trim().slice(0, 160), detail: `${f.path}:${i + 1}`, file: f.id, line: i + 1, score: 50 });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

/* ------------------------- BM25 code index (assistant retrieval) ------------------------- */

export interface Chunk {
  file: number;
  start: number;
  end: number;
  label: string;
  len: number;
}

export interface CodeIndex {
  chunks: Chunk[];
  postings: Map<string, Map<number, number>>;
  avgLen: number;
}

const STOP = new Set('the a an and or of to in is it for on with as by be this that are was from at if else return const let var function def class import export new self this true false null none undefined public private protected static void int string end do then'.split(' '));

/** Light suffix stripping (Porter step 1 style) so "parse", "parser", "parsing" and "parses" share a term. */
export function stem(t: string): string {
  if (t.length <= 3) return t;
  if (t.endsWith('sses')) t = t.slice(0, -2);
  else if (t.endsWith('ies') && t.length > 4) t = t.slice(0, -3) + 'y';
  else if (!t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is') && t.endsWith('s')) t = t.slice(0, -1);
  if (t.endsWith('ing') && t.length > 5) t = t.slice(0, -3);
  else if (t.endsWith('ed') && t.length > 4) t = t.slice(0, -2);
  else if (t.endsWith('er') && t.length > 4) t = t.slice(0, -2);
  if (t.endsWith('e') && t.length > 3) t = t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+/g) ?? []) {
    const parts = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_]+/);
    for (const p of parts) {
      const t = p.toLowerCase();
      if (t.length < 2 || STOP.has(t)) continue;
      out.push(stem(t));
    }
    const whole = raw.toLowerCase();
    if (parts.length > 1 && whole.length > 2) out.push(stem(whole));
  }
  return out;
}

const indexCache = new Map<string, Promise<CodeIndex>>();

export function getCodeIndex(r: AnalysisResult, meta: StoredMeta): Promise<CodeIndex> {
  let p = indexCache.get(r.meta.id);
  if (!p) {
    p = buildIndex(r, meta);
    indexCache.set(r.meta.id, p);
    if (indexCache.size > 3) indexCache.delete(indexCache.keys().next().value!);
  }
  return p;
}

async function buildIndex(r: AnalysisResult, meta: StoredMeta): Promise<CodeIndex> {
  const chunks: Chunk[] = [];
  const postings = new Map<string, Map<number, number>>();
  let totalLen = 0;
  const add = (file: number, start: number, end: number, label: string, text: string) => {
    const toks = tokenize(text + ' ' + label);
    if (!toks.length) return;
    const id = chunks.length;
    chunks.push({ file, start, end, label, len: toks.length });
    totalLen += toks.length;
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [t, n] of tf) {
      let m = postings.get(t);
      if (!m) postings.set(t, (m = new Map()));
      m.set(id, n);
    }
  };
  for (const f of r.files) {
    if (f.binary || f.generated || f.category === 'lock' || f.category === 'asset' || f.size > 512 * 1024) continue;
    const raw = await readSourceFile(meta, f.path);
    if (!raw) continue;
    // Index redacted text so secret values never become search terms.
    const lines = redactSecrets(f.path, raw).split('\n');
    const covered = new Uint8Array(lines.length + 2);
    // Symbol-level chunks (functions / classes) keep retrieval aligned with code structure.
    const top = f.symbols.filter((s) => s.lines <= 400 && (s.complexity != null || s.kind === 'class' || s.kind === 'interface' || s.kind === 'component'));
    for (const s of top) {
      add(f.id, s.startLine, s.endLine, `${f.path} ${s.parent ? s.parent + '.' : ''}${s.name}`, lines.slice(s.startLine - 1, s.endLine).join('\n'));
      if (!s.parent) for (let i = s.startLine; i <= s.endLine; i++) covered[i] = 1;
    }
    // Remaining lines in 60-line windows.
    for (let i = 1; i <= lines.length; i += 60) {
      const end = Math.min(lines.length, i + 59);
      let uncovered = 0;
      for (let k = i; k <= end; k++) if (!covered[k]) uncovered++;
      if (uncovered < 5) continue;
      add(f.id, i, end, f.path, lines.slice(i - 1, end).join('\n'));
    }
  }
  return { chunks, postings, avgLen: chunks.length ? totalLen / chunks.length : 1 };
}

export function bm25(index: CodeIndex, query: string, k = 12, boostFiles?: Map<number, number>): { chunk: Chunk; score: number }[] {
  const terms = [...new Set(tokenize(query))];
  const N = index.chunks.length;
  const scores = new Map<number, number>();
  for (const t of terms) {
    const p = index.postings.get(t);
    if (!p) continue;
    const idf = Math.log(1 + (N - p.size + 0.5) / (p.size + 0.5));
    for (const [id, tf] of p) {
      const len = index.chunks[id].len;
      const s = idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (len / index.avgLen))));
      scores.set(id, (scores.get(id) ?? 0) + s);
    }
  }
  if (boostFiles) for (const [id, s] of scores) scores.set(id, s * (1 + (boostFiles.get(index.chunks[id].file) ?? 0)));
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const out: { chunk: Chunk; score: number }[] = [];
  const perFile = new Map<number, number>();
  for (const [id, score] of ranked) {
    const c = index.chunks[id];
    const n = perFile.get(c.file) ?? 0;
    if (n >= 3) continue;
    // Skip chunks overlapping one already chosen.
    if (out.some((o) => o.chunk.file === c.file && o.chunk.start <= c.end && c.start <= o.chunk.end)) continue;
    perFile.set(c.file, n + 1);
    out.push({ chunk: c, score });
    if (out.length >= k) break;
  }
  return out;
}
