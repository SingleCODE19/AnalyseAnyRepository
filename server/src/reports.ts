import PDFDocument from 'pdfkit';
import type { AnalysisResult, Finding, Severity } from '../../shared/types.ts';

/* ------------------------------ selected-result export ------------------------------ */

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};
const toCsv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  return [cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
};

export type ExportKind = 'findings' | 'files' | 'dependencies' | 'hotspots' | 'endpoints';

export function exportSelection(r: AnalysisResult, kind: ExportKind, ids: (string | number)[] | null, format: 'json' | 'csv'): { body: string; type: string; filename: string } {
  const P = (id?: number) => (id == null ? '' : r.files[id]?.path ?? '');
  let rows: Record<string, unknown>[] = [];
  const idSet = ids ? new Set(ids.map(String)) : null;
  if (kind === 'findings') {
    rows = r.findings
      .filter((f) => !idSet || idSet.has(f.id))
      .map((f) => ({ id: f.id, severity: f.severity, confidence: f.confidence, category: f.category, rule: f.rule, title: f.title, file: P(f.file), line: f.line ?? '', symbol: f.symbol ?? '', message: f.message, evidence: f.evidence ?? '', suggestion: f.suggestion ?? '' }));
  } else if (kind === 'files') {
    rows = r.files
      .filter((f) => !idSet || idSet.has(String(f.id)))
      .map((f) => ({ path: f.path, language: f.language, category: f.category, layer: f.layer, module: f.module, size: f.size, lines: f.lines.total, code: f.lines.code, comment: f.lines.comment, blank: f.lines.blank, functions: f.complexity?.functions ?? '', complexityTotal: f.complexity?.total ?? '', complexityMax: f.complexity?.max ?? '', maintainability: f.complexity?.maintainability ?? '', fanIn: f.fanIn, fanOut: f.fanOut, duplicatedLines: f.duplicatedLines, todos: f.todos, tests: f.testLink ?? 'none', commits: f.git?.commits ?? '', lastCommit: f.git?.lastCommit ?? '', health: f.health ?? '', critical: f.findingCounts.critical, high: f.findingCounts.high, medium: f.findingCounts.medium, low: f.findingCounts.low }));
  } else if (kind === 'dependencies') {
    rows = r.externals
      .filter((e) => !idSet || idSet.has(e.name))
      .map((e) => ({ name: e.name, ecosystem: e.ecosystem, version: e.version ?? '', declared: e.declared, declaredIn: e.declaredIn.join(' '), dev: e.dev, usage: e.usage, importedByFiles: e.importedBy.length, importStatements: e.importCount, vulnerabilities: (e.vulnerabilities ?? []).map((v) => v.id).join(' ') }));
  } else if (kind === 'hotspots') {
    rows = r.git.hotspots.map((h) => ({ path: P(h.file), score: h.score, commits: h.commits, complexity: h.complexity }));
  } else if (kind === 'endpoints') {
    rows = r.architecture.endpoints.map((e) => ({ method: e.method, path: e.path, file: P(e.file), line: e.line, framework: e.framework, handler: e.handler ?? '', confidence: e.confidence }));
  }
  const base = `${r.meta.name}-${kind}`.replace(/[^\w.-]+/g, '-');
  if (format === 'csv') return { body: toCsv(rows), type: 'text/csv; charset=utf-8', filename: `${base}.csv` };
  return { body: JSON.stringify({ repository: r.meta.name, source: r.meta.source.label, analyzedAt: r.meta.analyzedAt, kind, count: rows.length, items: rows }, null, 2), type: 'application/json', filename: `${base}.json` };
}

/* ------------------------------------ PDF report ------------------------------------ */

/** The built-in PDF fonts are Latin-1 only; map common symbols and drop anything else. */
function t(s: string): string {
  return s
    .replace(/[→⇒]/g, '->')
    .replace(/[←]/g, '<-')
    .replace(/[•·]/g, '-')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/×/g, 'x')
    .replace(/…/g, '...')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, '?');
}

export function buildPdf(r: AnalysisResult): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 56, left: 54, right: 54 }, info: { Title: `${r.meta.name} - repository analysis`, Creator: 'Repo Atlas' }, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 108;
  const P = (id?: number) => (id == null ? '' : r.files[id]?.path ?? '');
  const s = r.summary;

  const h1 = (x: string) => {
    doc.moveDown(0.6).font('Helvetica-Bold').fontSize(15).fillColor('#101828').text(t(x));
    doc.moveTo(54, doc.y + 2).lineTo(54 + W, doc.y + 2).lineWidth(0.5).strokeColor('#d0d5dd').stroke();
    doc.moveDown(0.5);
  };
  const h2 = (x: string) => doc.moveDown(0.4).font('Helvetica-Bold').fontSize(11).fillColor('#101828').text(t(x)).moveDown(0.2);
  const p = (x: string, opts: PDFKit.Mixins.TextOptions = {}) => doc.font('Helvetica').fontSize(9.5).fillColor('#344054').text(t(x), { width: W, ...opts });
  const kv = (rows: [string, string][]) => {
    for (const [k, v] of rows) {
      const y = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor('#667085').text(t(k), 54, y, { width: 170 });
      doc.font('Helvetica-Bold').fillColor('#101828').text(t(v), 230, y, { width: W - 176 });
      doc.moveDown(0.15);
    }
    doc.x = 54;
  };
  const table = (cols: { h: string; w: number; align?: 'left' | 'right' }[], rows: string[][]) => {
    const drawRow = (cells: string[], bold: boolean) => {
      if (doc.y > doc.page.height - 90) doc.addPage();
      const y = doc.y;
      let x = 54;
      let maxH = 0;
      cells.forEach((c, i) => {
        const opts = { width: cols[i].w - 6, align: cols[i].align ?? 'left' };
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(bold ? '#101828' : '#344054');
        const h = doc.heightOfString(t(c), opts);
        doc.text(t(c), x, y, opts);
        maxH = Math.max(maxH, h);
        x += cols[i].w;
      });
      doc.y = y + maxH + 3;
      doc.moveTo(54, doc.y - 1).lineTo(54 + W, doc.y - 1).lineWidth(0.3).strokeColor('#eaecf0').stroke();
    };
    drawRow(cols.map((c) => c.h), true);
    for (const row of rows) drawRow(row, false);
    doc.x = 54;
    doc.moveDown(0.3);
  };
  const na = (v: number | null | undefined, suffix = '') => (v == null ? 'Not available' : `${v.toLocaleString('en-US')}${suffix}`);

  // Cover
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#101828').text(t(r.meta.name));
  doc.font('Helvetica').fontSize(10).fillColor('#667085').text(t(`Repository analysis report - ${r.meta.source.label}`));
  doc.text(t(`Analysed ${new Date(r.meta.analyzedAt).toUTCString()}${r.git.head ? ` at commit ${r.git.head.slice(0, 12)}` : ''}${r.git.branch ? ` (${r.git.branch})` : ''}. Engine ${r.meta.engineVersion}.`));
  doc.moveDown(1);

  h1('Summary');
  kv([
    ['Overall health', s.health.score == null ? 'Not available' : `${s.health.score} / 100`],
    ['Files / folders', `${s.files.toLocaleString('en-US')} / ${s.folders.toLocaleString('en-US')}`],
    ['Lines (code / comment / blank)', `${s.codeLines.toLocaleString('en-US')} / ${s.commentLines.toLocaleString('en-US')} / ${s.blankLines.toLocaleString('en-US')}`],
    ['Repository size', `${(s.bytes / 1048576).toFixed(1)} MB (${s.excludedFiles.toLocaleString('en-US')} files excluded)`],
    ['Main language', s.mainLanguage ?? 'Not available'],
    ['Functions / classes', `${s.functions.toLocaleString('en-US')} / ${s.classes.toLocaleString('en-US')}`],
    ['API endpoints', s.endpoints.toLocaleString('en-US')],
    ['Test files / test cases', `${s.testFiles} / ${s.testCases}`],
    ['Internal dependencies / cycles', `${s.internalEdges.toLocaleString('en-US')} / ${s.cycles}`],
    ['External packages (declared)', `${s.externalDependencies} (${s.declaredDependencies})`],
    ['Average cyclomatic complexity', na(s.avgComplexity)],
    ['Average maintainability index', na(s.avgMaintainability)],
    ['Duplicated code', `${s.duplication.percent}% (${s.duplication.blocks} blocks)`],
    ['Findings', (['critical', 'high', 'medium', 'low', 'info'] as Severity[]).map((x) => `${s.findings[x]} ${x}`).join(', ')],
    ['Test coverage report', s.coverage ? `${s.coverage.linePercent}% lines (${s.coverage.source})` : 'Not available'],
  ]);
  h2('Health components');
  table([{ h: 'Component', w: 130 }, { h: 'Score', w: 50, align: 'right' }, { h: 'Basis', w: W - 180 }], s.health.components.map((c) => [c.label, c.score == null ? 'n/a' : String(c.score), c.detail]));

  h2('Languages');
  const langs = s.languages.filter((l) => l.percent > 0).slice(0, 10);
  for (const l of langs) {
    const y = doc.y;
    doc.font('Helvetica').fontSize(9).fillColor('#344054').text(t(l.language), 54, y, { width: 110 });
    doc.rect(170, y + 2, Math.max(1, (W - 230) * (l.percent / 100)), 7).fill(l.color);
    doc.fillColor('#344054').text(`${l.percent}%  (${l.code.toLocaleString('en-US')} lines)`, W - 50, y, { width: 104, align: 'right' });
    doc.y = y + 13;
  }
  doc.x = 54;

  h1('Technology stack');
  const st = r.stack;
  kv([
    ['Frameworks', st.frameworks.map((x) => x.name).join(', ') || 'None detected'],
    ['Package managers', st.packageManagers.map((x) => x.name).join(', ') || 'None detected'],
    ['Build & tooling', st.buildTools.map((x) => x.name).join(', ') || 'None detected'],
    ['Test frameworks', st.testFrameworks.map((x) => x.name).join(', ') || 'None detected'],
    ['Databases / ORMs', st.databases.map((x) => x.name).join(', ') || 'None detected'],
    ['CI', st.ci.map((x) => x.name).join(', ') || 'None detected'],
    ['Containers & cloud', st.containers.map((x) => x.name).join(', ') || 'None detected'],
    ['Other libraries', st.other.map((x) => x.name).join(', ') || 'None detected'],
  ]);

  h1('Architecture');
  for (const n of r.architecture.narrative) p(n.text).moveDown(0.3);
  h2('Entry points');
  table([{ h: 'File', w: W * 0.5 }, { h: 'Kind', w: 60 }, { h: 'Evidence', w: W * 0.5 - 60 }], r.architecture.entryPoints.slice(0, 30).map((e) => [P(e.file), e.kind, e.reason]));
  h2('Modules');
  table(
    [{ h: 'Module', w: W * 0.4 }, { h: 'Layer', w: 70 }, { h: 'Files', w: 45, align: 'right' }, { h: 'Code lines', w: 65, align: 'right' }, { h: 'In / out', w: 55, align: 'right' }, { h: 'Instability', w: W * 0.6 - 235, align: 'right' }],
    r.architecture.modules.slice(0, 25).map((m) => [m.path || '(root)', m.layer, String(m.files.length), m.codeLines.toLocaleString('en-US'), `${m.fanIn} / ${m.fanOut}`, m.instability == null ? 'n/a' : String(m.instability)]),
  );
  if (r.architecture.endpoints.length) {
    h2(`HTTP endpoints (${r.architecture.endpoints.length})`);
    table([{ h: 'Method', w: 55 }, { h: 'Path', w: W * 0.4 }, { h: 'Location', w: W * 0.6 - 55 }], r.architecture.endpoints.slice(0, 60).map((e) => [e.method, e.path, `${P(e.file)}:${e.line}`]));
  }

  h1('Priority findings');
  p('Severity reflects potential impact. "Heuristic" findings are possibilities that need review; "confirmed" findings are measured directly from the code. Secret values are always redacted. The security scan is a basic pattern and AST scan, not a complete security audit.').moveDown(0.4);
  const top = r.findings.filter((f) => f.category !== 'todo' && f.severity !== 'info').slice(0, 80);
  const findingRows = (fs: Finding[]) => fs.map((f) => [f.severity.toUpperCase(), `${f.title}${f.confidence === 'heuristic' ? ' (heuristic)' : ''}`, `${P(f.file)}${f.line ? ':' + f.line : ''}`, (f.evidence ? `${f.evidence} - ` : '') + f.message]);
  table([{ h: 'Severity', w: 52 }, { h: 'Finding', w: 120 }, { h: 'Location', w: 130 }, { h: 'Details', w: W - 302 }], findingRows(top));
  if (r.findings.length > top.length) p(`${r.findings.length - top.length} further findings (including low-impact and TODO items) are listed in the JSON report.`);

  h1('Complexity');
  const fns = r.files.flatMap((f) => f.symbols.filter((x) => x.complexity != null && f.category !== 'test').map((x) => ({ f, x }))).sort((a, b) => (b.x.complexity ?? 0) - (a.x.complexity ?? 0)).slice(0, 25);
  table([{ h: 'Function', w: 150 }, { h: 'File', w: W - 290 }, { h: 'CC', w: 40, align: 'right' }, { h: 'Lines', w: 45, align: 'right' }, { h: 'Nesting', w: 55, align: 'right' }], fns.map(({ f, x }) => [x.parent ? `${x.parent}.${x.name}` : x.name, `${f.path}:${x.startLine}`, String(x.complexity), String(x.lines), String(x.maxNesting ?? '')]));

  h1('Dependencies');
  h2('Most imported internal files');
  table([{ h: 'File', w: W - 120 }, { h: 'Imported by', w: 60, align: 'right' }, { h: 'Imports', w: 60, align: 'right' }], [...r.files].filter((f) => f.fanIn).sort((a, b) => b.fanIn - a.fanIn).slice(0, 15).map((f) => [f.path, String(f.fanIn), String(f.fanOut)]));
  if (r.cycles.length) {
    h2(`Circular dependencies (${r.cycles.length})`);
    for (const c of r.cycles.slice(0, 15)) p(`- ${c.path.map((x) => P(x.from)).join(' -> ')} -> ${P(c.path[0].from)}`);
  }
  const unusual = r.externals.filter((e) => e.usage === 'unused-heuristic' || e.usage === 'undeclared' || e.vulnerabilities?.length);
  h2('External packages needing attention');
  if (unusual.length) table([{ h: 'Package', w: 150 }, { h: 'Status', w: 100 }, { h: 'Details', w: W - 250 }], unusual.slice(0, 40).map((e) => [e.name, e.vulnerabilities?.length ? 'vulnerable' : e.usage, e.vulnerabilities?.length ? e.vulnerabilities.map((v) => `${v.id} (${v.severity})`).join(', ') : e.usage === 'undeclared' ? `imported by ${e.importedBy.length} files, not declared` : `declared in ${e.declaredIn.join(', ')}, no imports found`]));
  else p('None.');
  p(`Vulnerability lookup: ${r.meta.vulnerabilityCheck.status}${r.meta.vulnerabilityCheck.message ? ` - ${r.meta.vulnerabilityCheck.message}` : ''}.`);

  h1('Git history');
  if (!r.git.available) p(`Not available: ${r.git.reason ?? 'no git metadata'}.`);
  else {
    kv([
      ['Commits analysed', `${r.git.totalCommitsAnalysed.toLocaleString('en-US')}${r.git.historyLimited ? ' (history limited to the cloned depth)' : ''}`],
      ['Period', `${r.git.firstCommitDate?.slice(0, 10)} to ${r.git.lastCommitDate?.slice(0, 10)}`],
      ['Contributors', String(r.git.contributors.length)],
      ['Bus factor (commit-based estimate)', r.git.busFactor == null ? 'Not available' : String(r.git.busFactor)],
    ]);
    h2('Top contributors');
    table([{ h: 'Author', w: W - 240 }, { h: 'Commits', w: 60, align: 'right' }, { h: 'Lines +/-', w: 110, align: 'right' }, { h: 'Files', w: 70, align: 'right' }], r.git.contributors.slice(0, 12).map((c) => [c.name, String(c.commits), `+${c.added.toLocaleString('en-US')} / -${c.deleted.toLocaleString('en-US')}`, String(c.files)]));
    h2('Hotspots (change frequency x complexity)');
    table([{ h: 'File', w: W - 180 }, { h: 'Commits', w: 60, align: 'right' }, { h: 'Complexity', w: 60, align: 'right' }, { h: 'Score', w: 60, align: 'right' }], r.git.hotspots.slice(0, 15).map((h) => [P(h.file), String(h.commits), String(h.complexity), String(h.score)]));
  }

  if (r.duplicates.length) {
    h1('Duplication');
    table([{ h: 'Lines', w: 40, align: 'right' }, { h: 'Occurrences', w: W - 40 }], r.duplicates.slice(0, 20).map((d) => [String(d.lines), d.occurrences.map((o) => `${P(o.file)}:${o.startLine}-${o.endLine}`).join(', ')]));
  }

  h1('Method and limitations');
  p('Structure, symbols, imports and complexity come from real parsers (TypeScript compiler API for JS/TS, tree-sitter grammars for Python, Go, Java, Kotlin, Rust, Ruby, PHP, C#, C, C++, Swift and Scala). Other languages are counted lexically. Cyclomatic complexity counts decision points per function; the maintainability index uses the Visual Studio formula (Halstead volume, cyclomatic complexity, lines) per function, averaged by function length for each file. Dependency edges come from resolved import statements; same-package references in Java/Kotlin/C#/Go/PHP are resolved by name and marked as such. Architecture layers are inferred from path conventions and code signals. Unused-code, missing-test and dependency-usage results are heuristics. Metrics that could not be computed are reported as "Not available".');

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(8).fillColor('#98a2b3').text(t(`${r.meta.name} - page ${i + 1} of ${range.count}`), 54, doc.page.height - 40, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
