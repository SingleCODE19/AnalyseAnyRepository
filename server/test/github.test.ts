import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

// The store reads DATA_DIR when first imported.
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'repo-atlas-data-'));
process.env.DATA_DIR = dataDir;
const { parseGithubUrl, scrub, cloneGithub } = await import('../src/sources/github.ts');

/** A token-shaped value generated at run time (never a real credential). */
const fakeToken = () => 'ghp_' + Array.from({ length: 36 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('');

describe('GitHub URL parsing', () => {
  it('accepts the usual URL shapes', () => {
    assert.deepEqual(parseGithubUrl('https://github.com/pallets/flask'), { owner: 'pallets', repo: 'flask' });
    assert.deepEqual(parseGithubUrl('github.com/pallets/flask.git'), { owner: 'pallets', repo: 'flask' });
    assert.deepEqual(parseGithubUrl('git@github.com:pallets/flask.git'), { owner: 'pallets', repo: 'flask' });
    assert.deepEqual(parseGithubUrl('pallets/flask'), { owner: 'pallets', repo: 'flask' });
    assert.deepEqual(parseGithubUrl('https://github.com/pallets/flask/tree/main/src/flask'), { owner: 'pallets', repo: 'flask', branch: 'main', subdir: 'src/flask' });
  });

  it('rejects other hosts, credentials in URLs and unsafe names', () => {
    assert.throws(() => parseGithubUrl('https://gitlab.com/a/b'));
    assert.throws(() => parseGithubUrl('https://user:pass@github.com/a/b'));
    assert.throws(() => parseGithubUrl('https://github.com/a/..'));
    assert.throws(() => parseGithubUrl('https://github.com/a/b', '--upload-pack=evil'));
    assert.throws(() => parseGithubUrl('https://github.com/a/b/tree/main/../../etc'));
  });
});

describe('token handling when cloning', () => {
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'repo-atlas-fakegit-'));
  const logDir = path.join(binDir, 'log');
  const origPath = process.env.PATH;
  before(() => {
    mkdirSync(logDir);
    // Behaves like git asking for credentials through GIT_ASKPASS, then failing and echoing the URL with the credential.
    const script = [
      '#!/bin/sh',
      `printf '%s\\n' "$@" > '${logDir}/args'`,
      `env > '${logDir}/env'`,
      'user=$("$GIT_ASKPASS" "Username for \'https://github.com\': ")',
      'pass=$("$GIT_ASKPASS" "Password for \'https://x-access-token@github.com\': ")',
      `printf '%s' "$user" > '${logDir}/user'`,
      `printf '%s' "$pass" > '${logDir}/pass'`,
      'echo "remote: Invalid username or password." >&2',
      'echo "fatal: Authentication failed for \'https://x-access-token:$pass@github.com/o/r.git/\'" >&2',
      'exit 128',
    ].join('\n');
    writeFileSync(path.join(binDir, 'git'), script);
    chmodSync(path.join(binDir, 'git'), 0o755);
    process.env.PATH = `${binDir}:${origPath}`;
    process.env.REPO_ATLAS_TEST_UNRELATED_SECRET = 'must-not-reach-git';
    mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
  });
  after(() => {
    process.env.PATH = origPath;
    delete process.env.REPO_ATLAS_TEST_UNRELATED_SECRET;
    rmSync(binDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('passes the token only through GIT_ASKPASS and scrubs it from every message', async () => {
    const token = fakeToken();
    const progress: string[] = [];
    const err = await cloneGithub({ owner: 'o', repo: 'r' }, path.join(dataDir, 'clone'), { depth: 1, token, onProgress: (m) => progress.push(m) }).then(
      () => null,
      (e: Error) => e,
    );
    assert.ok(err, 'clone should fail');
    // git received the token through the askpass helper...
    assert.equal(readFileSync(path.join(logDir, 'pass'), 'utf8'), token);
    assert.equal(readFileSync(path.join(logDir, 'user'), 'utf8'), 'x-access-token');
    // ...but not in its arguments or the clone URL.
    const args = readFileSync(path.join(logDir, 'args'), 'utf8');
    assert.ok(!args.includes(token));
    assert.ok(args.includes('https://github.com/o/r.git'));
    assert.ok(args.includes('credential.helper='));
    // Only an allow-list of environment variables reaches git.
    const env = readFileSync(path.join(logDir, 'env'), 'utf8');
    assert.ok(!env.includes('must-not-reach-git'));
    assert.ok(env.includes('GIT_TERMINAL_PROMPT=0'));
    // Errors and progress lines never carry the token.
    assert.ok(!err.message.includes(token), err.message);
    assert.match(err.message, /GitHub refused access/);
    assert.ok(progress.length > 0);
    for (const line of progress) assert.ok(!line.includes(token), line);
    // The askpass helper is deleted afterwards.
    assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')).filter((n) => n.startsWith('askpass-')), []);
    assert.ok(!existsSync(path.join(dataDir, 'clone', '.git')));
  });

  it('without a token, git cannot prompt for one', async () => {
    await cloneGithub({ owner: 'o', repo: 'r' }, path.join(dataDir, 'clone2'), { depth: 1 }).catch(() => null);
    assert.equal(readFileSync(path.join(logDir, 'pass'), 'utf8'), '');
  });

  it('scrubs token-shaped strings and URL credentials from messages', () => {
    const t = fakeToken();
    assert.equal(scrub(`failed with ${t}`), 'failed with [REDACTED]');
    assert.equal(scrub('https://someone:pw@github.com/o/r'), 'https://github.com/o/r');
    assert.equal(scrub('custom value abc', 'abc'), 'custom value [REDACTED]');
  });
});
