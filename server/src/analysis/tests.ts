import path from 'node:path/posix';
import type { DependencyEdge, FileRecord } from '../../../shared/types.ts';

const STRIP_TEST = [
  /\.(test|spec|e2e|cy|it)(?=\.[^.]+$)/i,
  /^test_/i,
  /_(test|spec|tests)(?=\.[^.]+$)/i,
  /(Tests?|Spec|IT)(?=\.[^.]+$)/,
];

function stem(p: string): string {
  const b = path.basename(p);
  const i = b.lastIndexOf('.');
  return (i > 0 ? b.slice(0, i) : b).toLowerCase();
}

function subjectStem(testPath: string): string | null {
  let b = path.basename(testPath);
  let changed = false;
  for (const re of STRIP_TEST) {
    const n = b.replace(re, '');
    if (n !== b) {
      b = n;
      changed = true;
    }
  }
  if (!changed) return null;
  const i = b.lastIndexOf('.');
  return (i > 0 ? b.slice(0, i) : b).toLowerCase();
}

const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'testing', 'unit', 'integration', 'src']);

/** Maps test files to the source files they exercise: direct imports first, then naming conventions. */
export function mapTests(files: FileRecord[]) {
  const sourceByStem = new Map<string, FileRecord[]>();
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const f of files) {
    if (f.category !== 'source') continue;
    const s = stem(f.path);
    const a = sourceByStem.get(s);
    if (a) a.push(f);
    else sourceByStem.set(s, [f]);
  }
  for (const t of files) {
    if (t.category !== 'test') continue;
    const targets = new Set<number>();
    for (const imp of t.imports) {
      if (imp.kind === 'symbol' && !imp.targets) continue;
      for (const id of imp.targets ?? []) if (files[id].category === 'source') targets.add(id);
    }
    const s = subjectStem(t.path);
    if (s) {
      const cands = sourceByStem.get(s) ?? [];
      if (cands.length === 1) targets.add(cands[0].id);
      else if (cands.length > 1) {
        // Prefer the candidate whose directory best matches the test's directory with test folders removed.
        const tdir = path.dirname(t.path).split('/').filter((x) => !TEST_DIRS.has(x.toLowerCase()) && x !== 'java' && x !== 'kotlin' && x !== 'test' && x !== 'main');
        let best: FileRecord | null = null;
        let bestScore = -1;
        for (const c of cands) {
          const cdir = path.dirname(c.path).split('/').filter((x) => !TEST_DIRS.has(x.toLowerCase()) && x !== 'java' && x !== 'kotlin' && x !== 'main');
          let score = 0;
          for (let i = 1; i <= Math.min(tdir.length, cdir.length); i++) {
            if (tdir[tdir.length - i] === cdir[cdir.length - i]) score++;
            else break;
          }
          if (path.dirname(c.path) === path.dirname(t.path)) score += 5;
          if (score > bestScore) {
            bestScore = score;
            best = c;
          }
        }
        if (best && bestScore > 0) targets.add(best.id);
      }
    }
    // Go: tests live in the same package directory.
    if (t.language === 'Go' && /_test\.go$/.test(t.path)) {
      const base = t.path.replace(/_test\.go$/, '.go');
      const same = byPath.get(base);
      if (same) targets.add(same.id);
    }
    t.tests = [...targets];
    for (const id of targets) files[id].testedBy.push(t.id);
  }
}

/** Marks source files reachable from test files through internal imports (up to `maxHops`). */
export function markTestReach(files: FileRecord[], edges: DependencyEdge[], maxHops = 3) {
  const out = new Map<number, number[]>();
  for (const e of edges) {
    if (e.kinds.every((k) => k === 'symbol')) continue;
    const a = out.get(e.source);
    if (a) a.push(e.target);
    else out.set(e.source, [e.target]);
  }
  for (const f of files) f.testLink = f.testedBy.length ? 'direct' : null;
  const depth = new Map<number, number>();
  const queue: number[] = [];
  for (const f of files) if (f.category === 'test') { depth.set(f.id, 0); queue.push(f.id); }
  for (let qi = 0; qi < queue.length; qi++) {
    const id = queue[qi];
    const d = depth.get(id)!;
    if (d >= maxHops) continue;
    for (const t of out.get(id) ?? []) {
      if (depth.has(t) || files[t].category === 'test') continue;
      depth.set(t, d + 1);
      queue.push(t);
      if (!files[t].testLink) files[t].testLink = 'indirect';
    }
  }
}
