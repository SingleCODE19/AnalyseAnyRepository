import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { AnalysisOptions, PublicConfig, RepoSource } from '../../shared/types.ts';
import { analyzeGitDiff } from './analysis/git.ts';
import { redactSecrets } from './analysis/security.ts';
import { runAssistant } from './assistant.ts';
import { config } from './config.ts';
import { jobs } from './jobs/manager.ts';
import { buildPdf, exportSelection, type ExportKind } from './reports.ts';
import { searchAnalysis, searchContent } from './search.ts';
import { clearGithubToken, ensureSession, getSession, githubTokenFor } from './sessions.ts';
import { cloneGithub, listRemoteBranches, parseGithubUrl, scrub } from './sources/github.ts';
import { collapseSingleRoot, extractZip, safeRelative, zipRootName } from './sources/upload.ts';
import { deleteAnalysis, ensureDirs, getMeta, listAnalyses, loadAnalysis, readSourceFile, tmpDir, workspacesDir } from './store.ts';
import { fileDetail, toOverview, toScene } from './views.ts';

await ensureDirs();

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    // Never log bodies, cookies or authorization headers; URLs carry no credentials.
    serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0] }), res: (res) => ({ statusCode: res.statusCode }) },
    redact: ['req.headers.authorization', 'req.headers.cookie', 'body.token'],
  },
  bodyLimit: 2 * 1024 * 1024,
  trustProxy: false,
});

await app.register(cookie);
await app.register(compress, { global: true, threshold: 2048 });
await app.register(multipart, { preservePath: true, limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: config.maxFiles, parts: config.maxFiles + 20, fields: 20 } });

app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  return payload;
});

// CSRF defence: state-changing API calls must carry a custom header (cross-site forms cannot set it).
app.addHook('preHandler', async (req, reply) => {
  if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-repo-atlas'] !== '1') {
    return reply.code(403).send({ error: 'Missing request header' });
  }
});

const bad = (reply: FastifyReply, code: number, error: string) => reply.code(code).send({ error });

function parseOptions(raw: unknown): AnalysisOptions {
  const d = config.defaultOptions;
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<AnalysisOptions>;
  const exclude = Array.isArray(o.exclude) ? o.exclude.filter((x) => typeof x === 'string' && x.length < 200).slice(0, 200) : d.exclude;
  return {
    exclude,
    respectGitignore: typeof o.respectGitignore === 'boolean' ? o.respectGitignore : d.respectGitignore,
    maxFileSizeKb: Number.isFinite(o.maxFileSizeKb) ? Math.min(Math.max(16, Number(o.maxFileSizeKb)), 8192) : d.maxFileSizeKb,
    historyDepth: Number.isFinite(o.historyDepth) ? Math.min(Math.max(1, Number(o.historyDepth)), 20000) : d.historyDepth,
    checkVulnerabilities: typeof o.checkVulnerabilities === 'boolean' ? o.checkVulnerabilities : d.checkVulnerabilities,
  };
}

/* ------------------------------- config & auth ------------------------------- */

app.get('/api/config', async (req): Promise<PublicConfig & { session: { githubToken: boolean } }> => ({
  assistant: { enabled: config.assistant.provider !== 'none', provider: config.assistant.provider, model: config.assistant.provider !== 'none' ? config.assistant.model : null },
  localPathsEnabled: config.allowLocalPaths,
  defaultOptions: config.defaultOptions,
  githubTokenConfigured: !!config.githubToken,
  maxUploadMb: config.maxUploadMb,
  session: { githubToken: !!getSession(req)?.githubToken },
}));

app.post('/api/auth/github', async (req, reply) => {
  const body = req.body as { token?: unknown } | undefined;
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!/^[A-Za-z0-9_-]{20,255}$/.test(token)) return bad(reply, 400, 'That does not look like a GitHub token.');
  const s = ensureSession(req, reply);
  s.githubToken = token;
  return { ok: true, githubToken: true };
});

app.delete('/api/auth/github', async (req) => {
  clearGithubToken(req);
  return { ok: true, githubToken: false };
});

/* ----------------------------------- jobs ----------------------------------- */

app.post('/api/jobs', async (req, reply) => {
  const body = (req.body ?? {}) as { source?: { type?: string; url?: string; branch?: string; path?: string; private?: boolean }; options?: unknown };
  const options = parseOptions(body.options);
  const src = body.source ?? {};
  if (src.type === 'github') {
    let ref;
    try {
      ref = parseGithubUrl(String(src.url ?? ''), src.branch);
    } catch (e) {
      return bad(reply, 400, (e as Error).message);
    }
    const { token, source: tokenSource } = src.private === false ? { token: undefined, source: 'none' as const } : githubTokenFor(req);
    const name = ref.subdir ? `${ref.repo}/${ref.subdir}` : ref.repo;
    const source: RepoSource = { type: 'github', url: `https://github.com/${ref.owner}/${ref.repo}`, owner: ref.owner, repo: ref.repo, branch: ref.branch, label: `${ref.owner}/${ref.repo}${ref.subdir ? '/' + ref.subdir : ''}`, private: false };
    const job = jobs.create({
      name,
      source,
      options,
      prepare: async ({ id, signal, log, progress }) => {
        const dest = path.join(workspacesDir(), id);
        progress(2, `Cloning ${ref.owner}/${ref.repo}${ref.branch ? ` (${ref.branch})` : ''}…`);
        // Try without credentials first so public repositories never touch the token; fall back to it if needed.
        let usedToken = false;
        try {
          await cloneGithub(ref, dest, { depth: options.historyDepth, signal, onProgress: (m) => /Receiving|Resolving|Counting/.test(m) && progress(3, m.slice(0, 120)) });
        } catch (e) {
          if (signal.aborted || !token) throw e;
          await rm(dest, { recursive: true, force: true });
          log(`Anonymous clone failed; retrying with the ${tokenSource === 'session' ? 'connected' : 'server-configured'} token`);
          await cloneGithub(ref, dest, { depth: options.historyDepth, token, signal, onProgress: (m) => /Receiving|Resolving/.test(m) && progress(3, m.slice(0, 120)) });
          usedToken = true;
        }
        let branches: string[] | undefined;
        try {
          branches = await listRemoteBranches(ref, usedToken ? token : undefined, signal);
        } catch {
          branches = undefined;
        }
        const root = ref.subdir ? path.join(dest, ref.subdir) : dest;
        if (!root.startsWith(dest) || !existsSync(root)) throw new Error(`Sub-directory ${ref.subdir} does not exist in the repository.`);
        progress(5, 'Clone complete');
        return { root, ownedWorkspace: true, knownBranches: branches, source: { private: usedToken } };
      },
      cleanup: async (id) => rm(path.join(workspacesDir(), id), { recursive: true, force: true }),
    });
    return job;
  }
  if (src.type === 'local') {
    if (!config.allowLocalPaths) return bad(reply, 403, 'Analysing server paths is disabled. Start the server with ALLOW_LOCAL_PATHS=true to enable it.');
    const p = path.resolve(String(src.path ?? ''));
    if (!path.isAbsolute(String(src.path ?? '')) || !existsSync(p) || !(await stat(p)).isDirectory()) return bad(reply, 400, 'Enter an absolute path to an existing directory on the server.');
    const job = jobs.create({ name: path.basename(p), source: { type: 'local', label: p }, options, prepare: async () => ({ root: p, ownedWorkspace: false }) });
    return job;
  }
  return bad(reply, 400, 'Unknown source type');
});

/** Upload: a single .zip archive (field "archive") or a directory selection (many "files" with relative paths). */
app.post('/api/jobs/upload', async (req, reply) => {
  const staging = path.join(tmpDir(), `upload-${randomBytes(8).toString('hex')}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  let zipPath: string | null = null;
  let zipName = '';
  let count = 0;
  let name = '';
  let optionsRaw: unknown = undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (part.fieldname === 'options') optionsRaw = JSON.parse(String(part.value));
        if (part.fieldname === 'name') name = String(part.value).replace(/[^\w .-]+/g, '').slice(0, 80);
        continue;
      }
      if (part.fieldname === 'archive') {
        if (zipPath) throw new Error('Only one archive per upload.');
        zipName = part.filename;
        zipPath = path.join(staging, 'upload.zip');
        await pipeline(part.file, createWriteStream(zipPath, { mode: 0o600 }));
      } else if (part.fieldname === 'files') {
        const rel = safeRelative(part.filename);
        if (!rel || /(^|\/)(node_modules|\.git)\//.test('/' + rel + '/')) {
          part.file.resume();
          continue;
        }
        const out = path.join(staging, 'tree', rel);
        await mkdir(path.dirname(out), { recursive: true });
        await pipeline(part.file, createWriteStream(out, { mode: 0o600 }));
        count++;
      } else part.file.resume();
      if ((part.file as { truncated?: boolean }).truncated) throw new Error(`A file exceeds the ${config.maxUploadMb} MB upload limit.`);
    }
  } catch (e) {
    await rm(staging, { recursive: true, force: true });
    return bad(reply, 400, `Upload failed: ${(e as Error).message}`);
  }
  if (!zipPath && !count) {
    await rm(staging, { recursive: true, force: true });
    return bad(reply, 400, 'No files were uploaded.');
  }
  const options = parseOptions(optionsRaw);
  const label = zipPath ? zipRootName(zipName) : name || 'uploaded-folder';
  const job = jobs.create({
    name: label,
    source: { type: 'upload', label: zipPath ? `${zipName} (uploaded archive)` : `${label} (uploaded folder, ${count} files)` },
    options,
    prepare: async ({ id, signal, progress }) => {
      const dest = path.join(workspacesDir(), id);
      try {
        if (zipPath) {
          progress(2, 'Extracting archive…');
          await extractZip(zipPath, dest, signal, (m) => progress(3, m));
        } else {
          await rename(path.join(staging, 'tree'), dest);
          await collapseSingleRoot(dest);
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
      return { root: dest, ownedWorkspace: true };
    },
    cleanup: async (id) => rm(path.join(workspacesDir(), id), { recursive: true, force: true }),
  });
  return job;
});

app.get('/api/jobs', async () => jobs.list());
app.get('/api/jobs/:id', async (req, reply) => jobs.get((req.params as { id: string }).id) ?? bad(reply, 404, 'Job not found'));
app.post('/api/jobs/:id/cancel', async (req, reply) => (jobs.cancel((req.params as { id: string }).id) ? { ok: true } : bad(reply, 404, 'No running job with that id')));

app.get('/api/jobs/:id/events', (req, reply) => {
  const id = (req.params as { id: string }).id;
  if (!jobs.get(id)) return bad(reply, 404, 'Job not found');
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  let lastLog = 0;
  const unsub = jobs.subscribe(id, (p) => {
    const payload = { ...p, log: p.log.slice(lastLog) };
    lastLog = p.log.length;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    if (p.status === 'done' || p.status === 'failed' || p.status === 'cancelled') res.end();
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.raw.on('close', () => {
    clearInterval(ping);
    unsub();
  });
});

/* -------------------------------- analyses -------------------------------- */

app.get('/api/analyses', async () => listAnalyses());

async function withAnalysis(req: FastifyRequest, reply: FastifyReply) {
  const id = (req.params as { id: string }).id;
  const [r, meta] = await Promise.all([loadAnalysis(id), getMeta(id)]);
  if (!r || !meta) {
    bad(reply, 404, 'Analysis not found');
    return null;
  }
  return { r, meta };
}

app.get('/api/analyses/:id', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  return a && toOverview(a.r);
});
app.get('/api/analyses/:id/scene', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  return a && toScene(a.r);
});
app.delete('/api/analyses/:id', async (req, reply) => ((await deleteAnalysis((req.params as { id: string }).id)) ? { ok: true } : bad(reply, 404, 'Analysis not found')));


app.get('/api/analyses/:id/diff', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const q = req.query as { base?: string; head?: string };
  const base = (q.base || 'HEAD~5').trim();
  const head = (q.head || 'HEAD').trim();
  try {
    return await analyzeGitDiff(a.meta.root, base, head, a.r.files, a.r.cycles);
  } catch (e) {
    return bad(reply, 400, (e as Error).message);
  }
});

app.get('/api/analyses/:id/files/:fid', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const d = fileDetail(a.r, Number((req.params as { fid: string }).fid));
  return d ?? bad(reply, 404, 'File not found');
});

app.get('/api/analyses/:id/files/:fid/source', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const f = a.r.files[Number((req.params as { fid: string }).fid)];
  if (!f) return bad(reply, 404, 'File not found');
  if (f.binary) return bad(reply, 415, 'Binary file — no preview');
  const text = await readSourceFile(a.meta, f.path);
  if (text == null) return bad(reply, 404, 'The source is not available (too large, or the workspace was removed).');
  return { path: f.path, language: f.language, text: redactSecrets(f.path, text), redacted: true };
});

app.get('/api/analyses/:id/search', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const q = req.query as { q?: string; types?: string; content?: string };
  const query = String(q.q ?? '').slice(0, 200);
  if (q.content === '1') return searchContent(a.r, a.meta, query);
  const types = q.types ? new Set(q.types.split(',')) : null;
  return searchAnalysis(a.r, query, types);
});

app.post('/api/analyses/:id/assistant', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const body = (req.body ?? {}) as { question?: string; history?: { role: 'user' | 'assistant'; content: string }[]; focusFile?: number };
  const question = String(body.question ?? '').trim().slice(0, 4000);
  if (!question) return bad(reply, 400, 'Ask a question');
  const history = Array.isArray(body.history) ? body.history.filter((h) => (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string') : [];
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const ac = new AbortController();
  req.raw.on('close', () => ac.abort());
  const emit = (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  try {
    await runAssistant(a.r, a.meta, { question, history, focusFile: typeof body.focusFile === 'number' ? body.focusFile : undefined }, emit, ac.signal);
  } catch (e) {
    emit('error', { message: scrub((e as Error).message) });
  }
  res.end();
});

app.get('/api/analyses/:id/report.json', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  reply.header('Content-Disposition', `attachment; filename="${a.r.meta.name.replace(/[^\w.-]+/g, '-')}-analysis.json"`);
  reply.type('application/json');
  return JSON.stringify(a.r);
});

app.get('/api/analyses/:id/report.pdf', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const pdf = await buildPdf(a.r);
  reply.header('Content-Disposition', `attachment; filename="${a.r.meta.name.replace(/[^\w.-]+/g, '-')}-report.pdf"`);
  reply.type('application/pdf');
  return pdf;
});

app.post('/api/analyses/:id/export', async (req, reply) => {
  const a = await withAnalysis(req, reply);
  if (!a) return;
  const body = (req.body ?? {}) as { kind?: ExportKind; ids?: (string | number)[]; format?: 'json' | 'csv' };
  if (!['findings', 'files', 'dependencies', 'hotspots', 'endpoints'].includes(String(body.kind))) return bad(reply, 400, 'Unknown export kind');
  const out = exportSelection(a.r, body.kind!, Array.isArray(body.ids) ? body.ids.slice(0, 200000) : null, body.format === 'csv' ? 'csv' : 'json');
  reply.header('Content-Disposition', `attachment; filename="${out.filename}"`);
  reply.type(out.type);
  return out.body;
});

/* ----------------------------- static web client ----------------------------- */

const webDist = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist'), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/dist'), path.resolve(process.cwd(), 'web/dist')].find((p) => existsSync(path.join(p, 'index.html')));
if (webDist) {
  await app.register(fastifyStatic, { root: webDist, prefix: '/', wildcard: true, maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('index.html')) res.header('Cache-Control', 'no-cache'); } });
  app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? bad(reply, 404, 'Not found') : reply.sendFile('index.html')));
} else {
  app.get('/', async () => ({ message: 'API is running. Build the web client (npm run build) or use the Vite dev server.' }));
}

app.setErrorHandler((e, _req, reply) => {
  const err = e as Error & { code?: string; statusCode?: number };
  app.log.error({ err: { message: scrub(err.message ?? String(e)), code: err.code } }, 'request failed');
  const status = err.statusCode ?? 500;
  reply.code(status).send({ error: status >= 500 ? 'Internal server error' : scrub(err.message ?? 'Request failed') });
});

await app.listen({ port: config.port, host: config.host });
app.log.info(`Repo Atlas listening on http://${config.host}:${config.port} (assistant: ${config.assistant.provider}, local paths: ${config.allowLocalPaths ? 'enabled' : 'disabled'})`);
