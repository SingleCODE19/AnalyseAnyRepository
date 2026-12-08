import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGitDiffNumstat, validateGitRef } from '../src/analysis/git.ts';
import { resolveAssistantConfig } from '../src/config.ts';

test('validateGitRef accepts safe refs and rejects argument injection', () => {
  assert.equal(validateGitRef('main'), 'main');
  assert.equal(validateGitRef('HEAD~5'), 'HEAD~5');
  assert.equal(validateGitRef('feature/auth-v2'), 'feature/auth-v2');
  assert.equal(validateGitRef('--exec=rm'), null);
  assert.equal(validateGitRef('a..b'), null);
  assert.equal(validateGitRef('main;ls'), null);
});

test('parseGitDiffNumstat maps changed files and flags cycles', () => {
  const files = [
    { id: 0, path: 'src/a.ts', complexity: { total: 7, max: 7, avg: 7, functions: 1, maxNesting: 2, maintainability: 70, halsteadVolume: 100 } },
  ] as any;
  const cycles = [{ id: 0, files: [0], path: [] }];
  const parsed = parseGitDiffNumstat('12\t3\tsrc/a.ts\n5\t0\tsrc/new.ts\n', 'M\tsrc/a.ts\nA\tsrc/new.ts\n', files, cycles);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].path, 'src/a.ts');
  assert.equal(parsed[0].inCycle, true);
  assert.equal(parsed[0].added, 12);
  assert.equal(parsed[1].status, 'added');
});

test('resolveAssistantConfig auto-detects Gemini, OpenAI, Ollama, and Anthropic', () => {
  assert.equal(resolveAssistantConfig({}).provider, 'none');
  assert.equal(resolveAssistantConfig({ GEMINI_API_KEY: 'gk' }).provider, 'gemini');
  assert.equal(resolveAssistantConfig({ OPENAI_API_KEY: 'ok' }).provider, 'openai');
  assert.equal(resolveAssistantConfig({ ASSISTANT_PROVIDER: 'ollama' }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(resolveAssistantConfig({ ANTHROPIC_API_KEY: 'ak' }).provider, 'anthropic');
});
