/**
 * Builds a small repository on disk whose facts are known by hand, so analysis results can be checked exactly.
 * Secret-looking values are generated at run time: no credential-shaped literal is stored in this repository.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Fixture {
  root: string;
  /** Raw secret value written into src/config.ts (never expected in any output). */
  secret: string;
  files: string[];
  cleanup: () => void;
}

/** Random mixed-case alphanumeric string that passes the secret heuristics (entropy, letters + digits). */
export function randomSecret(len = 32): string {
  let s = '';
  while (s.length < len) s += randomBytes(48).toString('base64').replace(/[^A-Za-z0-9]/g, '');
  return 'Qx7' + s.slice(0, len - 3);
}

export function makeFixture(): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'repo-atlas-fixture-'));
  const secret = randomSecret();
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'fixture-app', version: '1.0.0', main: 'src/index.ts', dependencies: { express: '^4.19.0' }, devDependencies: { vitest: '^1.6.0', typescript: '^5.4.0' } }, null, 2),
    'README.md': '# Fixture\n\nA small app used by the tests.\n',
    // Entry point: imports a.ts and express, declares one route.
    'src/index.ts': [
      "import express from 'express';",
      "import { classify } from './a';",
      '',
      'const app = express();',
      "app.get('/users/:id', (req, res) => {",
      '  res.json({ kind: classify(Number(req.params.id)) });',
      '});',
      'app.listen(3000);',
      '',
    ].join('\n'),
    // classify: 1 + if + else-if + for + inner if + && + ?: = cyclomatic complexity 7.
    'src/a.ts': [
      "import { helper } from './b';",
      '',
      'export function classify(n: number): string {',
      '  if (n < 0) {',
      "    return 'negative';",
      '  } else if (n === 0) {',
      "    return 'zero';",
      '  }',
      '  let total = 0;',
      '  for (let i = 0; i < n; i++) {',
      '    if (i % 2 === 0 && i > 2) total += helper(i);',
      '  }',
      "  return total > 10 ? 'big' : 'small';",
      '}',
      '',
    ].join('\n'),
    // b.ts imports a.ts back: the only import cycle (a.ts <-> b.ts).
    'src/b.ts': ["import { classify } from './a';", '', 'export function helper(i: number): number {', '  return classify(-1).length + i;', '}', ''].join('\n'),
    // A hard-coded secret that also appears in a comment and in a shell example without "=".
    'src/config.ts': [`export const apiKey = '${secret}';`, `// rotate ${secret} before release`, `// $ set -x API_KEY "${secret}"`, "export const mode = 'dev';", ''].join('\n'),
    'test/a.test.ts': ["import { describe, it, expect } from 'vitest';", "import { classify } from '../src/a';", '', "describe('classify', () => {", "  it('handles zero', () => expect(classify(0)).toBe('zero'));", "  it('handles negatives', () => expect(classify(-3)).toBe('negative'));", '});', ''].join('\n'),
    'tools/report.py': ['import os', 'from util import fmt', '', 'def main(argv):', '    if not argv:', '        return 1', '    for a in argv:', '        print(fmt(a))', '    return 0', ''].join('\n'),
    'tools/util.py': ['def fmt(s):', '    return s.strip()', ''].join('\n'),
  };
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return { root, secret, files: Object.keys(files), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
