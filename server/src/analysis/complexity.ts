import type { FileComplexity, SymbolInfo } from '../../../shared/types.ts';

/** Accumulates Halstead operator/operand occurrences. */
export class Halstead {
  private ops = new Map<string, number>();
  private opnds = new Map<string, number>();
  N1 = 0;
  N2 = 0;
  op(key: string) {
    this.N1++;
    this.ops.set(key, (this.ops.get(key) ?? 0) + 1);
  }
  operand(key: string) {
    this.N2++;
    if (this.opnds.size < 50000) this.opnds.set(key, (this.opnds.get(key) ?? 0) + 1);
  }
  /** Adds another accumulator's counts (used when a tiny callback is folded into its enclosing function). */
  merge(o: Halstead) {
    this.N1 += o.N1;
    this.N2 += o.N2;
    for (const [k, v] of o.ops) this.ops.set(k, (this.ops.get(k) ?? 0) + v);
    for (const [k, v] of o.opnds) if (this.opnds.size < 50000 || this.opnds.has(k)) this.opnds.set(k, (this.opnds.get(k) ?? 0) + v);
  }
  volume(): number | null {
    const n = this.ops.size + this.opnds.size;
    const N = this.N1 + this.N2;
    if (n < 2 || N === 0) return null;
    return N * Math.log2(n);
  }
}

/**
 * Maintainability index (SEI / Visual Studio variant), normalised to 0-100:
 * MI = max(0, (171 - 5.2 ln(V) - 0.23 CC - 16.2 ln(LOC)) * 100 / 171)
 */
export function maintainabilityIndex(volume: number | null, cc: number, loc: number): number | null {
  if (volume == null || volume <= 0 || loc <= 0) return null;
  const mi = ((171 - 5.2 * Math.log(volume) - 0.23 * cc - 16.2 * Math.log(loc)) * 100) / 171;
  return Math.round(Math.max(0, Math.min(100, mi)) * 10) / 10;
}

/**
 * File-level maintainability. As in Visual Studio, the index is computed per function and aggregated
 * (here: weighted by function length); applying the formula to a whole large file drives it to 0 through
 * the log(LOC) term. Files without measured functions (scripts, configs) use the whole-file formula.
 */
function fileMaintainability(fns: SymbolInfo[], volume: number | null, total: number, codeLines: number): number | null {
  let w = 0;
  let acc = 0;
  for (const f of fns) {
    if (f.maintainability == null) continue;
    acc += f.maintainability * f.lines;
    w += f.lines;
  }
  if (w > 0) return Math.round((acc / w) * 10) / 10;
  return maintainabilityIndex(volume, Math.max(1, total), codeLines);
}

export function summarizeComplexity(
  symbols: SymbolInfo[],
  topLevelDecisions: number,
  topLevelNesting: number,
  volume: number | null,
  codeLines: number,
): FileComplexity {
  const fns = symbols.filter((s) => s.complexity != null);
  const sum = fns.reduce((a, s) => a + (s.complexity ?? 0), 0);
  const max = fns.reduce((a, s) => Math.max(a, s.complexity ?? 0), 0);
  const maxNesting = Math.max(topLevelNesting, ...fns.map((s) => s.maxNesting ?? 0), 0);
  const total = sum + topLevelDecisions;
  return {
    total,
    max: Math.max(max, topLevelDecisions > 0 ? topLevelDecisions + 1 : 0),
    avg: fns.length ? Math.round((sum / fns.length) * 100) / 100 : 0,
    functions: fns.length,
    maxNesting,
    maintainability: fileMaintainability(fns, volume, total, codeLines),
    halsteadVolume: volume == null ? null : Math.round(volume),
  };
}
