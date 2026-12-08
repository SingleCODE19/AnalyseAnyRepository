import type { Cycle, DependencyEdge, FileRecord, ImportKind } from '../../../shared/types.ts';

const CYCLE_KINDS = new Set<ImportKind>(['static', 'require', 'reexport', 'use', 'include', 'mod']);

export function buildEdges(files: FileRecord[]): DependencyEdge[] {
  const map = new Map<string, DependencyEdge>();
  for (const f of files) {
    for (const imp of f.imports) {
      if (!imp.targets) continue;
      for (const t of imp.targets) {
        if (t === f.id) continue;
        const key = `${f.id}>${t}`;
        let e = map.get(key);
        if (!e) {
          e = { source: f.id, target: t, kinds: [], weight: 0, typeOnly: true, lines: [], inCycle: false };
          map.set(key, e);
        }
        if (!e.kinds.includes(imp.kind)) e.kinds.push(imp.kind);
        e.weight++;
        if (!imp.typeOnly) e.typeOnly = false;
        if (imp.line > 0 && e.lines.length < 20 && !e.lines.includes(imp.line)) e.lines.push(imp.line);
      }
    }
  }
  return [...map.values()];
}

function isCycleEdge(e: DependencyEdge): boolean {
  return !e.typeOnly && e.kinds.some((k) => CYCLE_KINDS.has(k));
}

/** Tarjan's strongly connected components over runtime import edges. */
export function findCycles(fileCount: number, edges: DependencyEdge[]): Cycle[] {
  const adj: number[][] = Array.from({ length: fileCount }, () => []);
  const edgeLine = new Map<string, number>();
  for (const e of edges) {
    if (!isCycleEdge(e)) continue;
    adj[e.source].push(e.target);
    edgeLine.set(`${e.source}>${e.target}`, e.lines[0] ?? 0);
  }
  const index = new Int32Array(fileCount).fill(-1);
  const low = new Int32Array(fileCount);
  const onStack = new Uint8Array(fileCount);
  const stack: number[] = [];
  const sccs: number[][] = [];
  let idx = 0;

  // Iterative Tarjan to avoid call-stack overflow on large graphs.
  for (let s = 0; s < fileCount; s++) {
    if (index[s] !== -1 || adj[s].length === 0) continue;
    const work: [number, number][] = [[s, 0]];
    index[s] = low[s] = idx++;
    stack.push(s);
    onStack[s] = 1;
    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;
      if (i < adj[v].length) {
        top[1]++;
        const w = adj[v][i];
        if (index[w] === -1) {
          index[w] = low[w] = idx++;
          stack.push(w);
          onStack[w] = 1;
          work.push([w, 0]);
        } else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
      } else {
        work.pop();
        if (work.length) {
          const u = work[work.length - 1][0];
          low[u] = Math.min(low[u], low[v]);
        }
        if (low[v] === index[v]) {
          const comp: number[] = [];
          let w: number;
          do {
            w = stack.pop()!;
            onStack[w] = 0;
            comp.push(w);
          } while (w !== v);
          if (comp.length > 1) sccs.push(comp);
        }
      }
    }
  }

  const cycles: Cycle[] = [];
  sccs.sort((a, b) => b.length - a.length);
  for (const comp of sccs) {
    const inComp = new Set(comp);
    // Shortest loop through the first member (BFS back to itself inside the component).
    const start = Math.min(...comp);
    const prev = new Map<number, number>();
    const queue = [start];
    let found = false;
    outer: while (queue.length) {
      const v = queue.shift()!;
      for (const w of adj[v]) {
        if (!inComp.has(w)) continue;
        if (w === start) {
          prev.set(-1, v);
          found = true;
          break outer;
        }
        if (!prev.has(w)) {
          prev.set(w, v);
          queue.push(w);
        }
      }
    }
    const loop: number[] = [];
    if (found) {
      let cur = prev.get(-1)!;
      loop.push(cur);
      while (cur !== start) {
        cur = prev.get(cur)!;
        loop.push(cur);
      }
      loop.reverse();
    }
    const pathEdges = loop.map((from, i) => {
      const to = loop[(i + 1) % loop.length];
      return { from, to, line: edgeLine.get(`${from}>${to}`) ?? 0 };
    });
    cycles.push({ id: cycles.length, files: comp.sort((a, b) => a - b), path: pathEdges });
  }
  const cyclic = new Set(sccs.flat());
  const compOf = new Map<number, number>();
  sccs.forEach((c, i) => c.forEach((f) => compOf.set(f, i)));
  for (const e of edges) if (isCycleEdge(e) && cyclic.has(e.source) && compOf.get(e.source) === compOf.get(e.target)) e.inCycle = true;
  return cycles;
}

export function computeFanInOut(files: FileRecord[], edges: DependencyEdge[]) {
  for (const f of files) {
    f.fanIn = 0;
    f.fanOut = 0;
  }
  for (const e of edges) {
    files[e.source].fanOut++;
    files[e.target].fanIn++;
  }
}
