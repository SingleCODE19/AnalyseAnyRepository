import type { AnalysisResult, FileDetail, FileRecord, SceneData, SceneFile, Severity } from '../../shared/types.ts';

const SEV: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function toSceneFile(f: FileRecord): SceneFile {
  const { symbols, imports, exports, ...rest } = f;
  const maxSeverity = SEV.find((s) => f.findingCounts[s] > 0 && s !== 'info') ?? null;
  return { ...rest, symbolCount: symbols.length, importCount: imports.length, exportCount: exports.length, maxSeverity };
}

export function toScene(r: AnalysisResult): SceneData {
  return {
    meta: r.meta,
    folders: r.folders,
    files: r.files.map(toSceneFile),
    edges: r.edges,
    layers: r.architecture.layers,
    modules: r.architecture.modules,
    moduleEdges: r.architecture.moduleEdges,
    externals: r.externals.map((e) => ({ name: e.name, importedBy: e.importedBy, usage: e.usage })),
    cycles: r.cycles,
  };
}

/** Everything the dashboard and panels need, without per-file symbol/import detail. */
export function toOverview(r: AnalysisResult) {
  return {
    meta: r.meta,
    summary: r.summary,
    stack: r.stack,
    architecture: r.architecture,
    git: r.git,
    externals: r.externals,
    duplicates: r.duplicates,
    findings: r.findings,
  };
}

export function fileDetail(r: AnalysisResult, id: number): FileDetail | null {
  const file = r.files[id];
  if (!file) return null;
  const incoming = r.edges.filter((e) => e.target === id).map((e) => ({ file: e.source, path: r.files[e.source].path, lines: e.lines, kinds: e.kinds }));
  const outgoing = r.edges.filter((e) => e.source === id).map((e) => ({ file: e.target, path: r.files[e.target].path, lines: e.lines, kinds: e.kinds }));
  const findings = r.findings.filter((f) => f.file === id || f.related?.some((x) => x.file === id));
  const externals = [...new Set(file.imports.filter((i) => i.external).map((i) => i.external!))];
  const duplicates = r.duplicates.filter((d) => d.occurrences.some((o) => o.file === id));
  const cycles = r.cycles.filter((c) => c.files.includes(id)).map((c) => c.id);
  const endpoints = r.architecture.endpoints.filter((e) => e.file === id);
  return { file, findings, incoming, outgoing, externals, duplicates, cycles, endpoints, description: describeFile(r, file, incoming.length, outgoing.length, endpoints.length, cycles.length) };
}

const LAYER_LABEL: Record<string, string> = Object.fromEntries([
  ['ui', 'frontend / UI'], ['state', 'state management'], ['api', 'API & routing'], ['auth', 'auth & security'], ['service', 'services & domain logic'],
  ['integration', 'external integrations'], ['data', 'data access & models'], ['core', 'core application'], ['util', 'utilities & shared'],
  ['config', 'config, build & tooling'], ['infra', 'infrastructure & CI'], ['test', 'tests'], ['docs', 'documentation'], ['assets', 'assets & data'],
]);

/** Structured, evidence-based description of a file. Every statement is derived from analysis data. */
function describeFile(r: AnalysisResult, f: FileRecord, inc: number, out: number, eps: number, cycles: number): string[] {
  const d: string[] = [];
  const kinds = new Map<string, number>();
  for (const s of f.symbols) if (!s.parent || s.kind === 'class') kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const parts = [...kinds].map(([k, n]) => `${n} ${k}${n > 1 ? (k.endsWith('s') ? 'es' : 's') : ''}`);
  d.push(`${f.language} ${f.category} file in the ${LAYER_LABEL[f.layer] ?? f.layer} layer (module ${f.module || '(root)'}).${parts.length ? ` Defines ${parts.join(', ')}.` : ''}`);
  if (f.entry) d.push(`Entry point: ${f.entry}.`);
  if (eps) d.push(`Declares ${eps} HTTP route${eps > 1 ? 's' : ''}.`);
  if (f.exports.length) d.push(`Exports ${f.exports.slice(0, 8).map((e) => `\`${e}\``).join(', ')}${f.exports.length > 8 ? ` and ${f.exports.length - 8} more` : ''}.`);
  d.push(inc ? `Imported by ${inc} file${inc > 1 ? 's' : ''}${f.fanIn > 15 ? ' — a central dependency; changes here have a wide impact' : ''}.` : f.category === 'source' ? 'No internal file imports it.' : '');
  if (out) d.push(`Depends on ${out} internal file${out > 1 ? 's' : ''}.`);
  const ext = [...new Set(f.imports.filter((i) => i.external).map((i) => i.external))];
  if (ext.length) d.push(`Uses external packages: ${ext.slice(0, 10).join(', ')}${ext.length > 10 ? '…' : ''}.`);
  if (f.complexity && f.complexity.functions) {
    const worst = f.symbols.filter((s) => s.complexity != null).sort((a, b) => (b.complexity ?? 0) - (a.complexity ?? 0))[0];
    d.push(`Complexity: ${f.complexity.functions} functions, average ${f.complexity.avg}, max ${f.complexity.max}${worst ? ` (\`${worst.parent ? worst.parent + '.' : ''}${worst.name}\`)` : ''}.`);
  }
  if (f.category === 'test') d.push(`Test file with ${f.testCases} test case${f.testCases === 1 ? '' : 's'}${f.tests.length ? `, exercising ${f.tests.map((t) => r.files[t].name).slice(0, 5).join(', ')}` : ''}.`);
  else if (f.testLink === 'direct') d.push(`Tested by ${f.testedBy.map((t) => r.files[t].name).slice(0, 5).join(', ')}.`);
  else if (f.testLink === 'indirect') d.push('Reached from tests through imports, but no test targets it directly.');
  else if (f.category === 'source' && f.languageType === 'programming') d.push('No test was linked to this file.');
  if (cycles) d.push(`Part of ${cycles} circular dependency chain${cycles > 1 ? 's' : ''}.`);
  if (f.git) d.push(`Changed in ${f.git.commits} commit${f.git.commits > 1 ? 's' : ''} by ${f.git.authors} author${f.git.authors > 1 ? 's' : ''}; last change ${f.git.lastCommit.slice(0, 10)}.`);
  if (f.parseNote) d.push(f.parseNote + '.');
  return d.filter(Boolean);
}
