/**
 * Command-line analysis: `npm run analyze -- <path> [--out result.json]`.
 * Analyses a local directory with the same engine the server uses and prints a summary.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { runAnalysis } from './analysis/pipeline.ts';
import { DEFAULT_EXCLUDES } from './analysis/scan.ts';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
if (!target) {
  console.error('usage: analyze <directory> [--out file.json] [--depth N] [--vulns]');
  process.exit(2);
}
const outIdx = args.indexOf('--out');
const depthIdx = args.indexOf('--depth');
const root = path.resolve(target);
const ac = new AbortController();
process.on('SIGINT', () => ac.abort());

const result = await runAnalysis({
  root,
  id: 'cli',
  name: path.basename(root),
  source: { type: 'local', label: root },
  options: { exclude: DEFAULT_EXCLUDES, respectGitignore: true, maxFileSizeKb: 1024, historyDepth: depthIdx >= 0 ? +args[depthIdx + 1] : 2000, checkVulnerabilities: args.includes('--vulns') },
  signal: ac.signal,
  onProgress: (stage, pct, msg) => process.stderr.write(`\r[${pct.toFixed(0).padStart(3)}%] ${stage}: ${msg.slice(0, 90).padEnd(90)}`),
});
process.stderr.write('\n');
const s = result.summary;
console.log(`${result.meta.name}: ${s.files} files, ${s.folders} folders, ${s.codeLines} code lines (${s.commentLines} comment, ${s.blankLines} blank)`);
console.log(`languages: ${s.languages.slice(0, 8).map((l) => `${l.language} ${l.percent}%`).join(', ')}`);
console.log(`functions ${s.functions}, classes ${s.classes}, endpoints ${s.endpoints}, tests ${s.testFiles} files / ${s.testCases} cases`);
console.log(`edges ${s.internalEdges}, cycles ${s.cycles}, externals ${s.externalDependencies} (declared ${s.declaredDependencies})`);
console.log(`findings ${JSON.stringify(s.findings)} by category ${JSON.stringify(s.findingsByCategory)}`);
console.log(`duplication ${JSON.stringify(s.duplication)}, avg CC ${s.avgComplexity}, avg MI ${s.avgMaintainability}, health ${s.health.score}`);
console.log(`git: ${result.git.available ? `${result.git.totalCommitsAnalysed} commits, ${result.git.contributors.length} contributors` : result.git.reason}`);
console.log(`took ${result.meta.durationMs} ms`);
if (outIdx >= 0) writeFileSync(args[outIdx + 1], JSON.stringify(result));
