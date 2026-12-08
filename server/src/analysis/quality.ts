import path from 'node:path/posix';
import type { Cycle, DependencyEdge, DuplicateBlock, ExternalDependency, Finding, FileRecord, FolderRecord, HealthComponent, RepoHealth, Severity } from '../../../shared/types.ts';
import type { FileSignals } from './architecture.ts';
import { OVERLAPS } from './deps.ts';

export type NewFinding = Omit<Finding, 'id'>;

const SEV_WEIGHT: Record<Severity, number> = { critical: 25, high: 12, medium: 5, low: 1.5, info: 0 };

export function complexityFindings(f: FileRecord): NewFinding[] {
  const out: NewFinding[] = [];
  if (f.generated || f.parsed !== 'ast') return out;
  const isTest = f.category === 'test';
  for (const s of f.symbols) {
    if (s.complexity == null) continue;
    const where = s.parent ? `${s.parent}.${s.name}` : s.name;
    const cc = s.complexity;
    if (cc > 10 && !(isTest && cc <= 40)) {
      const sev: Severity = cc > 40 ? 'high' : cc > 20 ? 'medium' : 'low';
      out.push({ rule: 'complexity/cyclomatic', category: 'complexity', severity: sev, confidence: 'confirmed', title: 'High cyclomatic complexity', message: `\`${where}\` has a cyclomatic complexity of ${cc} (threshold 10). Each independent path needs its own test, and the function is harder to change safely.`, file: f.id, line: s.startLine, endLine: s.endLine, symbol: where, suggestion: 'Split the function into smaller units or replace conditional chains with lookup tables / polymorphism.' });
    }
    const multi = !isTest && cc > 15 && s.lines > 100;
    if (multi) {
      out.push({ rule: 'quality/multi-responsibility', category: 'quality', severity: 'medium', confidence: 'heuristic', title: 'Function likely has too many responsibilities', message: `\`${where}\` is ${s.lines} lines long with complexity ${cc}. Size and branching together usually indicate several responsibilities in one function.`, file: f.id, line: s.startLine, endLine: s.endLine, symbol: where, suggestion: 'Extract cohesive steps into named functions.' });
    } else if (!isTest && s.lines > 80) {
      const sev: Severity = s.lines > 300 ? 'high' : s.lines > 150 ? 'medium' : 'low';
      out.push({ rule: 'quality/long-function', category: 'quality', severity: sev, confidence: 'confirmed', title: 'Long function', message: `\`${where}\` spans ${s.lines} lines (threshold 80).`, file: f.id, line: s.startLine, endLine: s.endLine, symbol: where, suggestion: 'Break it into smaller functions with descriptive names.' });
    }
    if ((s.maxNesting ?? 0) >= 5) {
      out.push({ rule: 'complexity/deep-nesting', category: 'complexity', severity: (s.maxNesting ?? 0) >= 7 ? 'medium' : 'low', confidence: 'confirmed', title: 'Deeply nested code', message: `\`${where}\` nests control structures ${s.maxNesting} levels deep.`, file: f.id, line: s.startLine, endLine: s.endLine, symbol: where, suggestion: 'Use guard clauses / early returns and extract inner blocks.' });
    }
    if ((s.params ?? 0) > 6) {
      out.push({ rule: 'quality/many-parameters', category: 'quality', severity: 'low', confidence: 'confirmed', title: 'Too many parameters', message: `\`${where}\` takes ${s.params} parameters.`, file: f.id, line: s.startLine, symbol: where, suggestion: 'Group related parameters into an object/struct.' });
    }
  }
  for (const s of f.symbols) {
    if (!['class', 'struct', 'object'].includes(s.kind)) continue;
    if ((s.methods ?? 0) > 30 || s.lines > 800) {
      out.push({ rule: 'quality/god-class', category: 'quality', severity: 'medium', confidence: 'heuristic', title: 'Very large class', message: `\`${s.name}\` has ${s.methods ?? 0} methods and spans ${s.lines} lines; it likely mixes several responsibilities.`, file: f.id, line: s.startLine, endLine: s.endLine, symbol: s.name, suggestion: 'Split it by responsibility into collaborating classes.' });
    }
  }
  if (!isTest && f.category === 'source' && f.lines.code > 600) {
    const sev: Severity = f.lines.code > 2500 ? 'high' : f.lines.code > 1200 ? 'medium' : 'low';
    out.push({ rule: 'quality/large-file', category: 'quality', severity: sev, confidence: 'confirmed', title: 'Large file', message: `${f.name} has ${f.lines.code.toLocaleString('en-US')} lines of code (threshold 600).`, file: f.id, line: 1, suggestion: 'Split the file into focused modules.' });
  }
  const mi = f.complexity?.maintainability;
  if (!isTest && mi != null && mi < 10 && f.lines.code >= 50) {
    out.push({ rule: 'complexity/low-maintainability', category: 'complexity', severity: 'medium', confidence: 'confirmed', title: 'Low maintainability index', message: `Maintainability index is ${mi.toFixed(0)}/100 (Visual Studio formula over Halstead volume, cyclomatic complexity and lines, computed per function and averaged by function length; below 10 is rated hard to maintain).`, file: f.id, line: 1, suggestion: 'Reduce function size and branching.' });
  }
  return out;
}

export function todoFindings(f: FileRecord, todos: { line: number; tag: string; text: string }[]): NewFinding[] {
  return todos.map((t) => ({
    rule: `todo/${t.tag.toLowerCase()}`,
    category: 'todo',
    severity: /FIXME|BUG|HACK|XXX/i.test(t.tag) ? 'low' : 'info',
    confidence: 'confirmed',
    title: `${t.tag.toUpperCase()} comment`,
    message: t.text ? t.text.slice(0, 240) : `${t.tag} marker without description.`,
    file: f.id,
    line: t.line,
  }));
}

interface RepoCtx {
  files: FileRecord[];
  folders: FolderRecord[];
  edges: DependencyEdge[];
  cycles: Cycle[];
  externals: ExternalDependency[];
  duplicates: DuplicateBlock[];
  signals: FileSignals[];
  byPath: Map<string, number>;
  workspaceEntries: Set<number>;
}

export function repoFindings(ctx: RepoCtx): NewFinding[] {
  const { files, edges, signals } = ctx;
  const out: NewFinding[] = [];
  const src = files.filter((f) => f.category === 'source' && f.languageType === 'programming' && !f.generated);
  const tests = files.filter((f) => f.category === 'test');

  /* ---- tests ---- */
  if (!tests.length && src.length >= 5) {
    out.push({ rule: 'testing/no-tests', category: 'testing', severity: 'medium', confidence: 'confirmed', title: 'No automated tests found', message: `No test files were detected among ${src.length} source files (looked for test/spec naming conventions and test folders).`, suggestion: 'Add a test framework and start with tests for the most depended-upon files.' });
  } else if (tests.length) {
    for (const f of src) {
      if (f.testLink || f.lines.code < 40 || /\.d\.ts$/.test(f.path) || f.layer === 'ui' && f.lines.code < 80) continue;
      if (!(f.exports.length || f.fanIn > 0 || f.symbols.some((s) => s.complexity != null))) continue;
      const cx = f.complexity?.total ?? 0;
      out.push({ rule: 'testing/untested-file', category: 'testing', severity: cx >= 30 || f.fanIn >= 10 ? 'medium' : 'low', confidence: 'heuristic', title: 'No test linked to this file', message: `No test imports ${f.name} (directly or within 3 import hops) or follows its naming (e.g. ${testNameHint(f)}).${f.fanIn ? ` It is used by ${f.fanIn} other file${f.fanIn > 1 ? 's' : ''}.` : ''}${cx ? ` Total complexity: ${cx}.` : ''} Tests may still exercise it at runtime (e.g. through HTTP or CLI calls).`, file: f.id, line: 1, suggestion: 'Add focused tests for its public behaviour.' });
    }
  }

  /* ---- dead code (JS/TS: unused exports, orphan files) ---- */
  const importersNames = new Map<number, { names: Set<string>; star: boolean }>();
  for (const f of files) {
    for (const imp of f.imports) {
      for (const t of imp.targets ?? []) {
        let rec = importersNames.get(t);
        if (!rec) {
          rec = { names: new Set(), star: false };
          importersNames.set(t, rec);
        }
        if (imp.kind === 'symbol' || imp.kind === 'require' || imp.kind === 'dynamic' || imp.names.includes('*') || imp.names.length === 0) rec.star = true;
        for (const n of imp.names) rec.names.add(n);
      }
    }
  }
  for (const f of src) {
    if (!/^(TypeScript|TSX|JavaScript|JSX)$/.test(f.language) || f.entry || ctx.workspaceEntries.has(f.id)) continue;
    const isIndex = /^index\.[cm]?[jt]sx?$/.test(f.name);
    const fileRoute = /(^|\/)(pages|app|routes|api)\//.test(f.path) || /\.(config|setup|stories|story|d)\.[cm]?[jt]sx?$/.test(f.name) || /(^|\/)(scripts?|bin|examples?|docs?|benchmarks?|fixtures?|demo)\//.test(f.path);
    const rec = importersNames.get(f.id);
    if (f.fanIn === 0) {
      if (!isIndex && !fileRoute && f.parsed === 'ast') {
        out.push({ rule: 'quality/orphan-file', category: 'quality', severity: 'low', confidence: 'heuristic', title: 'File is not imported anywhere', message: `No other analysed file imports ${f.name}, and it is not a detected entry point. It may be dead code, or be loaded by a framework convention, a build config or dynamically.`, file: f.id, line: 1, suggestion: 'Confirm it is used; delete it if not.' });
      }
      continue;
    }
    if (!rec || rec.star || isIndex) continue;
    const unused = f.exports.filter((e) => e !== 'default' ? !rec.names.has(e) : !rec.names.has('default'));
    for (const name of unused.slice(0, 20)) {
      const sym = f.symbols.find((s) => s.name === name);
      out.push({ rule: 'quality/unused-export', category: 'quality', severity: 'low', confidence: 'heuristic', title: 'Export never imported', message: `\`${name}\` is exported but none of the ${f.fanIn} importing file${f.fanIn > 1 ? 's' : ''} import it. It may be dead code or part of a public API.`, file: f.id, line: sym?.startLine ?? 1, symbol: name, suggestion: 'Remove the export (or the code) if nothing outside the repository uses it.' });
    }
  }

  /* ---- inconsistent patterns ---- */
  const byModule = new Map<string, { esm: number[]; cjs: number[] }>();
  files.forEach((f) => {
    const s = signals[f.id];
    if (!s || !/^(JavaScript|JSX|TypeScript|TSX)$/.test(f.language) || f.category !== 'source') return;
    const rec = byModule.get(f.module) ?? { esm: [], cjs: [] };
    if (s.isModule && !s.usesRequire) rec.esm.push(f.id);
    else if (s.usesRequire && !s.isModule) rec.cjs.push(f.id);
    byModule.set(f.module, rec);
  });
  for (const [mod, r] of byModule) {
    const minority = r.esm.length < r.cjs.length ? r.esm : r.cjs;
    const total = r.esm.length + r.cjs.length;
    if (minority.length >= 2 && total >= 6 && minority.length / total >= 0.1) {
      out.push({ rule: 'quality/mixed-module-systems', category: 'quality', severity: 'low', confidence: 'heuristic', title: 'Mixed module systems', message: `Module ${mod} mixes ES modules (${r.esm.length} files) and CommonJS require() (${r.cjs.length} files).`, file: minority[0], line: 1, related: minority.slice(1, 20).map((id) => ({ file: id })), suggestion: 'Standardise on one module system.' });
    }
  }
  const style = (stem: string): string | null => (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(stem) ? 'kebab-case' : /^[a-z0-9]+(_[a-z0-9]+)+$/.test(stem) ? 'snake_case' : /^[a-z]+[a-z0-9]*([A-Z][a-z0-9]*)+$/.test(stem) ? 'camelCase' : /^([A-Z][a-z0-9]+){2,}$/.test(stem) ? 'PascalCase' : null);
  for (const folder of ctx.folders) {
    const sf = folder.files.map((id) => files[id]).filter((f) => f.category === 'source' && f.languageType === 'programming');
    if (sf.length < 5) continue;
    const groups = new Map<string, number[]>();
    for (const f of sf) {
      if (signals[f.id]?.jsx || /^(Java|Kotlin|C#|Scala|Swift)$/.test(f.language)) continue;
      const st = style(f.name.replace(/\..*$/, ''));
      if (st) (groups.get(st) ?? groups.set(st, []).get(st)!).push(f.id);
    }
    const sorted = [...groups].sort((a, b) => b[1].length - a[1].length);
    if (sorted.length >= 2 && sorted[1][1].length >= 2) {
      out.push({ rule: 'quality/inconsistent-naming', category: 'quality', severity: 'info', confidence: 'heuristic', title: 'Inconsistent file naming', message: `${folder.path || '(root)'} mixes ${sorted.map(([k, v]) => `${k} (${v.length})`).join(', ')} file names.`, folder: folder.id, file: sorted[1][1][0], related: sorted[1][1].slice(1, 10).map((id) => ({ file: id })), suggestion: `Pick one convention (most files use ${sorted[0][0]}).` });
    }
  }

  /* ---- separation of concerns / layering ---- */
  for (const f of src) {
    const s = signals[f.id];
    if (!s) continue;
    if (s.jsx && (s.sql || s.dbAccess)) {
      out.push({ rule: 'architecture/ui-data-access', category: 'architecture', severity: 'medium', confidence: 'heuristic', title: 'UI code accesses the database', message: `${f.name} renders UI and also ${s.sql ? 'contains SQL' : 'imports a database client'}. Mixing presentation and persistence makes both harder to test and change. (Server components may do this intentionally.)`, file: f.id, line: 1, suggestion: 'Move data access behind a service or data layer.' });
    } else if (f.layer === 'api' && s.sql) {
      out.push({ rule: 'architecture/sql-in-handlers', category: 'architecture', severity: 'low', confidence: 'heuristic', title: 'Raw SQL inside request handlers', message: `${f.name} defines routes and also contains SQL statements.`, file: f.id, line: 1, suggestion: 'Move queries into a repository / data-access module.' });
    }
  }
  for (const e of edges) {
    const a = files[e.source];
    const b = files[e.target];
    if (a.layer === 'ui' && b.layer === 'data' && (signals[b.id]?.dbAccess || signals[b.id]?.sql) && !e.typeOnly) {
      out.push({ rule: 'architecture/layer-violation', category: 'architecture', severity: 'medium', confidence: 'heuristic', title: 'UI imports database code', message: `${a.path} imports ${b.path}, which talks to the database directly.`, file: a.id, line: e.lines[0], related: [{ file: b.id }], suggestion: 'Access data through an API or service layer.' });
    }
  }
  for (const f of src) {
    if (f.fanOut > 25) out.push({ rule: 'architecture/high-coupling', category: 'architecture', severity: 'low', confidence: 'confirmed', title: 'High efferent coupling', message: `${f.name} depends on ${f.fanOut} internal files; changes anywhere in them can affect it.`, file: f.id, line: 1, suggestion: 'Introduce a facade or split responsibilities.' });
  }

  /* ---- cycles ---- */
  for (const c of ctx.cycles) {
    const names = c.files.slice(0, 6).map((id) => files[id].name);
    out.push({ rule: 'architecture/circular-dependency', category: 'architecture', severity: c.files.length > 10 ? 'high' : 'medium', confidence: 'confirmed', title: `Circular dependency (${c.files.length} files)`, message: `Import cycle: ${c.path.map((p) => files[p.from].name).join(' → ')} → ${files[c.path[0].from].name}${c.files.length > 6 ? '' : ''}. Cycles make initialisation order fragile and prevent isolating modules. Involves ${names.join(', ')}${c.files.length > 6 ? ', …' : ''}.`, file: c.path[0].from, line: c.path[0].line || undefined, related: c.path.slice(1).map((p) => ({ file: p.from, line: p.line || undefined })), suggestion: 'Extract the shared part into a module both can import, or invert one dependency.' });
  }

  /* ---- dependencies ---- */
  for (const d of ctx.externals) {
    const manifest = d.declaredIn[0] ? ctx.byPath.get(d.declaredIn[0]) : undefined;
    if (d.usage === 'unused-heuristic') {
      out.push({ rule: 'dependency/unused', category: 'dependency', severity: 'low', confidence: 'heuristic', title: 'Declared dependency appears unused', message: `${d.name}${d.version ? `@${d.version}` : ''} is declared in ${d.declaredIn.join(', ')} but no analysed file imports it, and it is not referenced in scripts or config files.`, file: manifest, suggestion: 'Remove it if it is truly unused (check runtime plugins and CLI usage first).' });
    } else if (d.usage === 'undeclared' && d.importedBy.length && ['npm', 'pypi'].includes(d.ecosystem)) {
      // Imports from tests are often fixtures or sys.path tricks; only application/tooling code is reported.
      const importers = d.importedBy.filter((id) => files[id].category !== 'test' && !/(^|\/)(tests?|fixtures?|__tests__)\//.test(files[id].path));
      if (!importers.length) continue;
      const peripheral = importers.every((id) => /(^|\/)(docs?|examples?|samples?|demos?|scripts?|benchmarks?)\//.test(files[id].path));
      const f = files[importers[0]];
      const imp = f.imports.find((i) => i.external === d.name);
      out.push({ rule: 'dependency/undeclared', category: 'dependency', severity: peripheral ? 'low' : 'medium', confidence: 'heuristic', title: 'Import of undeclared package', message: `${d.name} is imported by ${importers.length} file${importers.length > 1 ? 's' : ''} but is not declared in any manifest. It may only work because it is installed transitively, optionally or globally.`, file: f.id, line: imp?.line, related: importers.slice(1, 10).map((id) => ({ file: id })), suggestion: 'Declare it explicitly in the manifest.' });
    }
    for (const v of d.vulnerabilities ?? []) {
      out.push({ rule: 'security/vulnerable-dependency', category: 'security', severity: v.severity, confidence: 'confirmed', title: `Known vulnerability in ${d.name}`, message: `${d.name}@${d.version} is affected by ${v.id}${v.aliases.length ? ` (${v.aliases.slice(0, 3).join(', ')})` : ''}: ${v.summary}`, file: manifest, suggestion: v.fixedIn ? `Upgrade to ${v.fixedIn} or later.` : 'Check the advisory for a fixed version.' });
    }
  }
  const declaredNames = new Map(ctx.externals.filter((d) => d.declared).map((d) => [d.name, d]));
  for (const o of OVERLAPS) {
    const present = o.names.filter((n) => declaredNames.has(n) && !declaredNames.get(n)!.dev);
    if (present.length >= 2) {
      const d = declaredNames.get(present[0])!;
      out.push({ rule: 'dependency/overlap', category: 'dependency', severity: 'low', confidence: 'heuristic', title: `Overlapping ${o.label}`, message: `${present.join(', ')} are all declared; they solve the same problem, which adds weight and inconsistency.`, file: d.declaredIn[0] ? ctx.byPath.get(d.declaredIn[0]) : undefined, suggestion: 'Standardise on one library.' });
    }
  }

  /* ---- duplication ---- */
  for (const b of ctx.duplicates.slice(0, 2000)) {
    const [first, ...rest] = b.occurrences;
    out.push({ rule: 'duplication/block', category: 'duplication', severity: b.lines >= 30 || (b.occurrences.length >= 3 && b.lines >= 15) ? 'medium' : 'low', confidence: 'confirmed', title: `Duplicated code (${b.lines} lines × ${b.occurrences.length})`, message: `The same ${b.lines}-line block (ignoring whitespace and comments) appears ${b.occurrences.length} times: ${b.occurrences.slice(0, 4).map((o) => `${files[o.file].path}:${o.startLine}`).join(', ')}${b.occurrences.length > 4 ? ', …' : ''}.`, file: first.file, line: first.startLine, endLine: first.endLine, related: rest.map((o) => ({ file: o.file, line: o.startLine, endLine: o.endLine })), suggestion: 'Extract the shared logic into a function or module.' });
  }
  return out;
}

function testNameHint(f: FileRecord): string {
  const stem = f.name.replace(/\.[^.]+$/, '');
  switch (f.language) {
    case 'Python': return `test_${stem}.py`;
    case 'Go': return `${stem}_test.go`;
    case 'Ruby': return `${stem}_spec.rb`;
    case 'Java': case 'Kotlin': case 'C#': case 'Scala': return `${stem}Test`;
    default: return `${stem}.test${path.extname(f.name)}`;
  }
}

/** 0-100 file health from complexity, maintainability, findings, duplication and size. */
export function fileHealth(f: FileRecord, findings: { severity: Severity; category: string }[]): number | null {
  if (!['source', 'test'].includes(f.category) || f.lines.code === 0 || f.generated || f.languageType !== 'programming') return null;
  let score = 100;
  const maxCc = f.complexity?.max ?? 0;
  if (maxCc > 10) score -= Math.min(25, (maxCc - 10) * 1.2);
  const mi = f.complexity?.maintainability;
  if (mi != null && mi < 50) score -= Math.min(20, (50 - mi) * 0.5);
  let fp = 0;
  for (const x of findings) if (x.category !== 'todo' && x.category !== 'testing') fp += SEV_WEIGHT[x.severity];
  score -= Math.min(40, fp);
  if (f.lines.code > 0 && f.duplicatedLines > 0) score -= Math.min(15, (f.duplicatedLines / f.lines.code) * 30);
  if (f.lines.code > 500) score -= Math.min(10, (f.lines.code - 500) / 150);
  return Math.max(0, Math.round(score));
}

export function repoHealth(input: {
  files: FileRecord[];
  findings: Finding[];
  duplicationPercent: number;
  cycles: Cycle[];
  externals: ExternalDependency[];
  coveragePercent: number | null;
}): RepoHealth {
  const src = input.files.filter((f) => f.category === 'source' && f.languageType === 'programming' && !f.generated && f.lines.code > 0);
  const comps: HealthComponent[] = [];
  const fns = src.flatMap((f) => f.symbols.filter((s) => s.complexity != null));
  if (fns.length) {
    const simple = fns.filter((s) => (s.complexity ?? 0) <= 10).length;
    comps.push({ id: 'complexity', label: 'Complexity', score: Math.round((simple / fns.length) * 100), weight: 0.2, detail: `${simple.toLocaleString('en-US')} of ${fns.length.toLocaleString('en-US')} functions have cyclomatic complexity ≤ 10.` });
  } else comps.push({ id: 'complexity', label: 'Complexity', score: null, weight: 0.2, detail: 'No functions could be parsed.' });
  const mis = src.map((f) => [f.complexity?.maintainability, f.lines.code] as const).filter((x): x is readonly [number, number] => x[0] != null);
  if (mis.length) {
    const w = mis.reduce((s, [, c]) => s + c, 0);
    const avg = mis.reduce((s, [m, c]) => s + m * c, 0) / w;
    comps.push({ id: 'maintainability', label: 'Maintainability', score: Math.round(Math.min(100, avg * 1.25)), weight: 0.15, detail: `Code-weighted average maintainability index ${avg.toFixed(1)}/100 (Visual Studio formula, per function).` });
  } else comps.push({ id: 'maintainability', label: 'Maintainability', score: null, weight: 0.15, detail: 'Not available: no parsed source files.' });
  comps.push({ id: 'duplication', label: 'Duplication', score: src.length ? Math.max(0, Math.round(100 - input.duplicationPercent * 4)) : null, weight: 0.15, detail: `${input.duplicationPercent.toFixed(1)}% of code lines are in duplicated blocks (6+ significant lines).` });
  const tested = src.filter((f) => f.testLink).length;
  const direct = src.filter((f) => f.testLink === 'direct').length;
  const hasTests = input.files.some((f) => f.category === 'test');
  if (input.coveragePercent != null) comps.push({ id: 'tests', label: 'Tests', score: Math.round(input.coveragePercent), weight: 0.2, detail: `Line coverage ${input.coveragePercent.toFixed(1)}% from a committed coverage report.` });
  else comps.push({ id: 'tests', label: 'Tests', score: src.length ? (hasTests ? Math.round((tested / src.length) * 100) : 0) : null, weight: 0.2, detail: hasTests ? `${tested} of ${src.length} source files are reached by tests (${direct} directly by import/naming, ${tested - direct} within 3 import hops). This is not line coverage.` : 'No test files detected.' });
  const sec = input.findings.filter((f) => f.category === 'security');
  // Each finding adds a penalty by severity (heuristic findings count half); the score decays smoothly instead of hitting 0.
  const secPenalty = sec.reduce((s, f) => s + ({ critical: 25, high: 10, medium: 3, low: 0.25, info: 0 }[f.severity]) * (f.confidence === 'heuristic' ? 0.5 : 1), 0);
  comps.push({ id: 'security', label: 'Security', score: Math.round(100 * Math.exp(-secPenalty / 50)), weight: 0.2, detail: `${sec.length} basic security findings (${(['critical', 'high', 'medium', 'low'] as Severity[]).map((s) => `${sec.filter((f) => f.severity === s).length} ${s}`).join(', ')}); heuristic findings weigh half. Not a complete audit.` });
  const unused = input.externals.filter((d) => d.usage === 'unused-heuristic').length;
  // Cycles are judged by how much of the code they entangle, not only by their number.
  const inCycles = new Set(input.cycles.flatMap((c) => c.files)).size;
  const cycleShare = src.length ? inCycles / src.length : 0;
  const depPenalty = Math.min(60, (input.cycles.length ? 6 * Math.log2(1 + input.cycles.length) : 0) + 80 * cycleShare) + Math.min(20, unused * 2);
  comps.push({ id: 'structure', label: 'Dependencies & structure', score: Math.max(0, Math.round(100 - depPenalty)), weight: 0.1, detail: `${input.cycles.length} circular dependency chain${input.cycles.length === 1 ? '' : 's'} involving ${inCycles} of ${src.length} source files (${(cycleShare * 100).toFixed(1)}%); ${unused} possibly unused declared dependenc${unused === 1 ? 'y' : 'ies'}.` });
  const measurable = comps.filter((c) => c.score != null);
  const wsum = measurable.reduce((s, c) => s + c.weight, 0);
  const score = wsum ? Math.round(measurable.reduce((s, c) => s + c.score! * c.weight, 0) / wsum) : null;
  return { score, components: comps };
}
