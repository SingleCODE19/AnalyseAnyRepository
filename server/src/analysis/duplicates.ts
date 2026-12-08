import type { DuplicateBlock } from '../../../shared/types.ts';

/** Minimum number of significant (normalised, non-trivial) lines in a duplicated block. */
export const DUP_WINDOW = 6;
const MAX_BUCKET = 40;

export interface DupSignature {
  file: number;
  /** Line numbers (1-based) of significant lines. */
  lines: Int32Array;
  /** Rolling window hashes, one per window start. */
  hashes: Float64Array;
  /** Character weight of each significant line, to reject trivial blocks. */
  weights: Uint16Array;
}

const TRIVIAL = /^(?:[{}()[\];,]+|end|else|else:|try:|finally:|break;?|continue;?|return;?|pass|\*\/|\/\*\*?|<\/?\w+>|""".*|'''.*|@override|@Override|default:|\}\s*else\s*\{|\}\);?|\]\);?|\)\s*\{)$/i;
const IMPORTISH = /^(?:import\s|from\s+\S+\s+import\s|#\s*include\s|using\s+[\w.]+;|use\s+[\w:\\{}, ]+;|require(?:_relative)?\s*[('"]|package\s+[\w.]+;?$|export\s+\*\s+from|export\s*\{[^}]*\}\s*from|const\s+\w+\s*=\s*require\()/;

function fnv(s: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Builds the duplication signature of one file. `commentLines` marks comment-only lines to ignore. */
export function dupSignature(file: number, text: string, commentLines: Uint8Array | null): DupSignature | null {
  const raw = text.split('\n');
  const keepLines: number[] = [];
  const h1: number[] = [];
  const h2: number[] = [];
  const weights: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (commentLines && commentLines[i]) continue;
    const norm = raw[i].trim().replace(/\s+/g, ' ');
    if (norm.length < 3 || TRIVIAL.test(norm) || IMPORTISH.test(norm)) continue;
    keepLines.push(i + 1);
    h1.push(fnv(norm, 2166136261));
    h2.push(fnv(norm, 374761393));
    weights.push(Math.min(norm.length, 65535));
  }
  if (keepLines.length < DUP_WINDOW) return null;
  const n = keepLines.length - DUP_WINDOW + 1;
  const hashes = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = 0;
    let b = 0;
    for (let k = 0; k < DUP_WINDOW; k++) {
      a = (Math.imul(a, 31) + h1[i + k]) >>> 0;
      b = (Math.imul(b, 37) + h2[i + k]) >>> 0;
    }
    hashes[i] = a * 1048576 + (b & 0xfffff);
  }
  return { file, lines: Int32Array.from(keepLines), hashes, weights: Uint16Array.from(weights) };
}

export interface DupResult {
  blocks: DuplicateBlock[];
  /** file id -> number of duplicated physical lines */
  perFile: Map<number, number>;
  duplicatedLines: number;
}

/** Finds duplicated blocks across signatures (clone pairs extended greedily, then grouped by origin). */
export function findDuplicates(sigs: DupSignature[]): DupResult {
  const bySig = new Map<number, DupSignature>();
  for (const s of sigs) bySig.set(s.file, s);
  const buckets = new Map<number, number[]>();
  sigs.forEach((s, si) => {
    for (let i = 0; i < s.hashes.length; i++) {
      const h = s.hashes[i];
      const packed = si * 4194304 + i;
      const b = buckets.get(h);
      if (b) {
        if (b.length <= MAX_BUCKET) b.push(packed);
      } else buckets.set(h, [packed]);
    }
  });

  const consumed = new Set<string>();
  const groups = new Map<string, { origin: [number, number, number]; occ: Map<string, [number, number, number]> }>();
  for (const occ of buckets.values()) {
    if (occ.length < 2 || occ.length > MAX_BUCKET) continue;
    const a = occ[0];
    const sa = Math.floor(a / 4194304);
    const ia = a % 4194304;
    for (let k = 1; k < occ.length; k++) {
      const b = occ[k];
      const sb = Math.floor(b / 4194304);
      const ib = b % 4194304;
      const key = `${sa}:${ib - ia}:${sb}`;
      const diagKey = `${key}:${ia}`;
      if (consumed.has(diagKey)) continue;
      const A = sigs[sa];
      const B = sigs[sb];
      if (sa === sb && Math.abs(ia - ib) < DUP_WINDOW) continue; // overlapping self-match
      let len = 1;
      while (ia + len < A.hashes.length && ib + len < B.hashes.length && A.hashes[ia + len] === B.hashes[ib + len]) {
        if (sa === sb && ia + len >= ib) break;
        consumed.add(`${key}:${ia + len}`);
        len++;
      }
      consumed.add(diagKey);
      const sigLines = len + DUP_WINDOW - 1;
      let weight = 0;
      for (let j = 0; j < sigLines; j++) weight += A.weights[ia + j];
      if (weight < 150) continue;
      const gk = `${sa}:${ia}:${sigLines}`;
      let g = groups.get(gk);
      if (!g) {
        g = { origin: [sa, ia, sigLines], occ: new Map() };
        groups.set(gk, g);
      }
      g.occ.set(`${sb}:${ib}`, [sb, ib, sigLines]);
    }
  }

  const blocks: DuplicateBlock[] = [];
  const covered = new Map<number, Uint8Array>();
  const markRange = (sigIdx: number, start: number, count: number) => {
    const s = sigs[sigIdx];
    const startLine = s.lines[start];
    const endLine = s.lines[start + count - 1];
    let arr = covered.get(s.file);
    if (!arr) {
      arr = new Uint8Array(s.lines[s.lines.length - 1] + 1);
      covered.set(s.file, arr);
    }
    for (let l = startLine; l <= endLine; l++) arr[l] = 1;
    return { file: s.file, startLine, endLine };
  };
  for (const g of groups.values()) {
    const [sa, ia, n] = g.origin;
    const occurrences = [markRange(sa, ia, n), ...[...g.occ.values()].map(([sb, ib, m]) => markRange(sb, ib, m))];
    const lines = Math.max(...occurrences.map((o) => o.endLine - o.startLine + 1));
    blocks.push({ id: 0, lines, occurrences });
  }
  blocks.sort((x, y) => y.lines * y.occurrences.length - x.lines * x.occurrences.length);
  blocks.forEach((b, i) => (b.id = i));

  const perFile = new Map<number, number>();
  let duplicatedLines = 0;
  for (const [file, arr] of covered) {
    let c = 0;
    for (let i = 0; i < arr.length; i++) c += arr[i];
    perFile.set(file, c);
    duplicatedLines += c;
  }
  return { blocks, perFile, duplicatedLines };
}
