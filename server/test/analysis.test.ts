import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { runAnalysis } from '../src/analysis/pipeline.ts';
import { DEFAULT_EXCLUDES } from '../src/analysis/scan.ts';
import { maintainabilityIndex } from '../src/analysis/complexity.ts';
import type { AnalysisResult } from '../../shared/types.ts';
import { makeFixture, type Fixture } from './fixture.ts';

describe('analysis pipeline on a hand-checked fixture', () => {
  let fx: Fixture;
  let r: AnalysisResult;
  const byPath = (p: string) => {
    const f = r.files.find((x) => x.path === p);
    assert.ok(f, `file ${p} missing`);
    return f;
  };

  before(async () => {
    fx = makeFixture();
    r = await runAnalysis({
      root: fx.root,
      id: 'test',
      name: 'fixture',
      source: { type: 'local', label: 'fixture' },
      options: { exclude: DEFAULT_EXCLUDES, respectGitignore: true, maxFileSizeKb: 1024, historyDepth: 10, checkVulnerabilities: false },
    });
  });
  after(() => fx.cleanup());

  it('indexes every file and folder', () => {
    assert.equal(r.summary.files, fx.files.length);
    assert.deepEqual(r.files.map((f) => f.path).sort(), [...fx.files].sort());
    assert.deepEqual(r.folders.map((f) => f.path).filter(Boolean).sort(), ['src', 'test', 'tools']);
  });

  it('resolves internal imports into file edges', () => {
    const edges = r.edges.map((e) => `${r.files[e.source].path} -> ${r.files[e.target].path}`).sort();
    assert.deepEqual(edges, ['src/a.ts -> src/b.ts', 'src/b.ts -> src/a.ts', 'src/index.ts -> src/a.ts', 'test/a.test.ts -> src/a.ts', 'tools/report.py -> tools/util.py']);
  });

  it('finds exactly the a.ts <-> b.ts cycle', () => {
    assert.equal(r.cycles.length, 1);
    assert.deepEqual(r.cycles[0].files.map((i) => r.files[i].path).sort(), ['src/a.ts', 'src/b.ts']);
  });

  it('computes cyclomatic complexity from the AST', () => {
    const cc = (p: string, name: string) => byPath(p).symbols.find((s) => s.name === name)?.complexity;
    assert.equal(cc('src/a.ts', 'classify'), 7);
    assert.equal(cc('src/b.ts', 'helper'), 1);
    assert.equal(cc('tools/report.py', 'main'), 3);
    assert.equal(cc('tools/util.py', 'fmt'), 1);
  });

  it('applies the standard maintainability index formula', () => {
    // 171 - 5.2 ln(V) - 0.23 CC - 16.2 ln(LOC), rescaled to 0-100.
    const expected = ((171 - 5.2 * Math.log(100) - 0.23 * 3 - 16.2 * Math.log(20)) * 100) / 171;
    assert.equal(maintainabilityIndex(100, 3, 20), Math.round(expected * 10) / 10);
    assert.equal(maintainabilityIndex(null, 3, 20), null);
  });

  it('detects stack, entry point, route and tests from real files', () => {
    assert.deepEqual(r.stack.frameworks.map((s) => s.name), ['Express']);
    assert.deepEqual(r.stack.testFrameworks.map((s) => s.name), ['Vitest']);
    assert.deepEqual(r.stack.packageManagers.map((s) => s.name), ['npm']);
    assert.deepEqual(r.architecture.entryPoints.map((e) => r.files[e.file].path), ['src/index.ts']);
    assert.deepEqual(r.architecture.endpoints.map((e) => `${e.method} ${e.path} ${r.files[e.file].path}:${e.line}`), ['GET /users/:id src/index.ts:5']);
    assert.equal(byPath('test/a.test.ts').testCases, 2);
    assert.equal(byPath('src/a.ts').testLink, 'direct');
    assert.equal(byPath('src/b.ts').testLink, 'indirect');
    assert.equal(byPath('src/config.ts').testLink, null);
  });

  it('reports declared and used external packages; stdlib imports are not external', () => {
    const ext = Object.fromEntries(r.externals.map((e) => [e.name, e]));
    assert.deepEqual(Object.keys(ext).sort(), ['express', 'typescript', 'vitest']);
    assert.ok(!('os' in ext));
  });

  it('reports git history as not available instead of inventing it', () => {
    assert.equal(r.git.available, false);
    assert.ok(r.git.reason);
  });

  it('flags the hard-coded secret without exposing its value anywhere in the result', () => {
    const f = r.findings.filter((x) => x.rule.startsWith('security/secret-'));
    assert.equal(f.length, 1);
    assert.equal(r.files[f[0].file!].path, 'src/config.ts');
    assert.equal(f[0].line, 1);
    assert.ok(!JSON.stringify(r).includes(fx.secret), 'raw secret value found in the analysis result');
  });
});
