import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.ts';
import { tmpDir } from '../store.ts';

export interface GithubRef {
  owner: string;
  repo: string;
  branch?: string;
  /** Sub-directory from a /tree/<branch>/<path> URL. */
  subdir?: string;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Parses github.com URLs (https, git@, owner/repo shorthand). Anything else is rejected. */
export function parseGithubUrl(input: string, branch?: string): GithubRef {
  const s = input.trim();
  let owner: string | undefined;
  let repo: string | undefined;
  let rest: string[] = [];
  let m: RegExpExecArray | null;
  if ((m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)(\/[^?#\s]*)?(?:[?#].*)?$/i.exec(s))) {
    [owner, repo] = [m[1], m[2]];
    rest = (m[3] ?? '').split('/').filter(Boolean);
  } else if ((m = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(s))) {
    [owner, repo] = [m[1], m[2]];
  } else if ((m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/.exec(s))) {
    [owner, repo] = [m[1], m[2]];
  } else throw new Error('Enter a GitHub repository URL such as https://github.com/owner/repo');
  repo = repo.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') throw new Error('Invalid GitHub owner or repository name');
  const ref: GithubRef = { owner, repo };
  if (rest[0] === 'tree' && rest[1]) {
    ref.branch = rest[1];
    if (rest.length > 2) ref.subdir = rest.slice(2).join('/');
  }
  if (branch && branch.trim()) ref.branch = branch.trim();
  if (ref.branch && !BRANCH.test(ref.branch)) throw new Error('Invalid branch name');
  if (ref.subdir && (ref.subdir.split('/').some((x) => x === '..' || x === '.') || !/^[\w./ -]+$/.test(ref.subdir))) throw new Error('Invalid sub-directory');
  return ref;
}

export const repoUrl = (r: GithubRef) => `https://github.com/${r.owner}/${r.repo}.git`;

/** Removes any occurrence of the token from a message (defence in depth for error output). */
export function scrub(msg: string, token?: string): string {
  let out = msg;
  if (token) out = out.split(token).join('[REDACTED]');
  return out.replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '[REDACTED]').replace(/https:\/\/[^@\s/]+@github\.com/g, 'https://github.com');
}

/**
 * Runs git with an optional token supplied through GIT_ASKPASS. The token is only placed in the child process
 * environment: it never appears in the URL, the argument vector, the on-disk git config, or logs.
 */
async function git(args: string[], opts: { cwd?: string; token?: string; signal?: AbortSignal; timeoutMs?: number; onLine?: (l: string) => void }): Promise<string> {
  let askDir: string | null = null;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: 'C',
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GCM_INTERACTIVE: 'never',
  };
  // Proxy / CA settings are needed in some environments; they never contain the repository token.
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'GIT_SSL_CAINFO', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS']) if (process.env[k]) env[k] = process.env[k];
  if (opts.token) {
    askDir = await mkdtemp(path.join(tmpDir(), 'askpass-'));
    const script = path.join(askDir, 'askpass.sh');
    await writeFile(script, '#!/bin/sh\ncase "$1" in\n  Username*) printf "%s\\n" "x-access-token" ;;\n  *) printf "%s\\n" "$REPO_ATLAS_GIT_TOKEN" ;;\nesac\n', { mode: 0o700 });
    await chmod(script, 0o700);
    env.GIT_ASKPASS = script;
    env.REPO_ATLAS_GIT_TOKEN = opts.token;
  } else {
    env.GIT_ASKPASS = '/bin/false';
  }
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn('git', ['-c', 'credential.helper=', '-c', 'core.symlinks=false', '-c', 'protocol.file.allow=never', '-c', 'protocol.ext.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd: opts.cwd, env, signal: opts.signal, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? config.cloneTimeoutMs);
      let out = '';
      let err = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr.on('data', (d: Buffer) => {
        const s = d.toString();
        err = (err + s).slice(-4000);
        for (const line of s.split(/[\r\n]+/)) if (line.trim()) opts.onLine?.(scrub(line.trim(), opts.token));
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(scrub(e.message, opts.token)));
      });
      child.on('close', (code, sig) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else if (opts.signal?.aborted) reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        else reject(new Error(explainGitError(scrub(err, opts.token), sig)));
      });
    });
  } finally {
    if (askDir) await rm(askDir, { recursive: true, force: true });
  }
}

function explainGitError(err: string, sig: NodeJS.Signals | null): string {
  if (sig === 'SIGKILL') return 'Cloning timed out.';
  if (/Authentication failed|could not read Username|terminal prompts disabled|Invalid username or password/i.test(err)) return 'GitHub refused access. The repository may be private: connect a token with read access to it.';
  if (/Repository not found|not found/i.test(err)) return 'Repository not found, or it is private and the token (if any) has no access to it.';
  if (/Remote branch .* not found/i.test(err)) return 'Branch not found in the repository.';
  if (/Could not resolve host|Failed to connect|Connection timed out|proxy/i.test(err)) return 'Could not reach github.com from the server.';
  const last = err.trim().split('\n').filter(Boolean).pop() ?? 'unknown error';
  return `git failed: ${last.replace(/^fatal:\s*/, '')}`;
}

export async function listRemoteBranches(ref: GithubRef, token?: string, signal?: AbortSignal): Promise<string[]> {
  const out = await git(['ls-remote', '--heads', repoUrl(ref)], { token, signal, timeoutMs: 60000 });
  return out
    .split('\n')
    .map((l) => l.split('\t')[1]?.replace(/^refs\/heads\//, ''))
    .filter((b): b is string => !!b);
}

export async function cloneGithub(ref: GithubRef, dest: string, opts: { depth: number; token?: string; signal?: AbortSignal; onProgress?: (msg: string) => void }): Promise<{ commit: string; branch: string }> {
  const args = ['clone', '--quiet', '--progress', '--no-tags', '--single-branch', `--depth=${Math.max(1, Math.min(opts.depth, 100000))}`];
  if (ref.branch) args.push('--branch', ref.branch);
  args.push('--', repoUrl(ref), dest);
  await git(args, { token: opts.token, signal: opts.signal, onLine: (l) => opts.onProgress?.(l) });
  const commit = (await git(['rev-parse', 'HEAD'], { cwd: dest, timeoutMs: 30000 })).trim();
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dest, timeoutMs: 30000 })).trim();
  return { commit, branch };
}
