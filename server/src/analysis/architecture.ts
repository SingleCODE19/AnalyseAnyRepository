import path from 'node:path/posix';
import type { Architecture, ArchitectureLayer, ArchitectureModule, DependencyEdge, Endpoint, EntryPoint, ExternalDependency, FileRecord, FolderRecord, StackInfo } from '../../../shared/types.ts';
import { parseJsonLoose } from './resolve.ts';
import type { HttpCall } from './parsers/types.ts';

export interface FileSignals {
  jsx: boolean;
  listens: boolean;
  httpCalls: HttpCall[];
  envReads: string[];
  mainEntry: boolean;
  sql: boolean;
  dbAccess: boolean;
  isModule: boolean;
  usesRequire: boolean;
}

export const LAYERS: { id: string; label: string; description: string }[] = [
  { id: 'ui', label: 'Frontend / UI', description: 'Components, pages, views, styles and client-side code.' },
  { id: 'state', label: 'State management', description: 'Stores, reducers, contexts and client state.' },
  { id: 'api', label: 'API & routing', description: 'Routes, controllers and request handlers.' },
  { id: 'auth', label: 'Auth & security', description: 'Authentication, sessions, permissions and guards.' },
  { id: 'service', label: 'Services & domain logic', description: 'Business logic, use cases, jobs and workers.' },
  { id: 'integration', label: 'External integrations', description: 'Clients and adapters for third-party services.' },
  { id: 'data', label: 'Data access & models', description: 'Models, schemas, repositories, migrations and database code.' },
  { id: 'core', label: 'Core application', description: 'Application code that does not match a more specific layer.' },
  { id: 'util', label: 'Utilities & shared', description: 'Helpers, shared libraries and common code.' },
  { id: 'config', label: 'Config, build & tooling', description: 'Configuration, build scripts, manifests and lockfiles.' },
  { id: 'infra', label: 'Infrastructure & CI', description: 'Containers, deployment and CI/CD definitions.' },
  { id: 'test', label: 'Tests', description: 'Unit, integration and end-to-end tests.' },
  { id: 'docs', label: 'Documentation', description: 'READMEs, guides and other prose.' },
  { id: 'assets', label: 'Assets & data', description: 'Images, fonts, fixtures and data files.' },
];

const SEG_LAYER: [RegExp, string][] = [
  [/^(routes?|routers?|controllers?|handlers?|api|apis|endpoints?|resolvers?|graphql|rpc|rest|http|views?|urls)$/, 'api'],
  [/^(auth|authentication|authorization|security|login|oauth|permissions?|acl|guards?|sessions?|identity)$/, 'auth'],
  [/^(store|stores|redux|state|slices|reducers|atoms|contexts?|vuex|pinia|signals|actions)$/, 'state'],
  [/^(models?|entities|entity|schemas?|db|database|databases|repositor(y|ies)|repos|dao|migrations?|prisma|orm|persistence|storage|sql|seeds?|dal)$/, 'data'],
  [/^(services?|domain|usecases?|use-cases|use_cases|business|logic|application|interactors|managers?|jobs|workers?|tasks|queues?|commands|events|listeners|subscribers)$/, 'service'],
  [/^(integrations?|clients?|adapters?|providers|gateways?|external|third[-_]?party|sdk|webhooks|connectors?)$/, 'integration'],
  [/^(utils?|utilities|helpers?|common|shared|support|toolkit|misc)$/, 'util'],
  [/^(components?|pages|screens|layouts?|ui|widgets|templates|frontend|client|web|public|static|styles?|hooks|composables|assets|www|app)$/, 'ui'],
];

const STEM_LAYER: [RegExp, string][] = [
  [/(controller|handler|router|routes|endpoint|resolver|^views?$|^urls$|api$)/i, 'api'],
  [/(auth|login|jwt|passport|session|permission|guard|acl|oauth)/i, 'auth'],
  [/(\.store|store$|slice$|reducer|context$|atoms?$)/i, 'state'],
  [/(model|entity|schema|repository|repo$|dao$|migration|^db$|database)/i, 'data'],
  [/(service|manager|usecase|interactor|worker|job$|task$|queue)/i, 'service'],
  [/(client$|adapter|gateway|provider$|webhook|integration|sdk$)/i, 'integration'],
  [/(util|helper|common|constants?$)/i, 'util'],
];

export function classifyLayer(f: FileRecord, sig: FileSignals | undefined, endpointCount: number): string {
  if (f.category === 'test') return 'test';
  if (f.category === 'docs') return 'docs';
  if (f.category === 'lock' || f.category === 'config') return /(^|\/)(\.github|\.circleci|deploy|deployment|k8s|kubernetes|helm|charts|terraform|infra|infrastructure|ops|\.gitlab)\//i.test(f.path) ? 'infra' : 'config';
  if (f.category === 'build') return /dockerfile|containerfile|jenkinsfile|procfile|\.github|gitlab|circleci|azure-pipelines|travis/i.test(f.path) ? 'infra' : 'config';
  if (f.category === 'asset' || f.category === 'data' || f.category === 'other') return /(^|\/)(\.github|deploy|k8s|kubernetes|helm|terraform|infra)\//i.test(f.path) ? 'infra' : 'assets';
  if (f.category === 'style' || f.category === 'markup') return 'ui';
  if (/\.(tf|hcl)$/.test(f.path) || /(^|\/)(deploy|deployment|k8s|kubernetes|helm|terraform|infra|infrastructure|\.github)\//i.test(f.path)) return 'infra';
  if (/(^|\/)(scripts?|bin|tools|build|tasks)\//.test(f.path) && f.language === 'Shell') return 'config';
  // Code that lives in a documentation tree (Sphinx conf.py, doc examples, site generators) supports the docs.
  if (/^(docs?|documentation)\//i.test(f.path)) return 'docs';
  if (endpointCount > 0) return 'api';
  if (sig?.jsx || f.language === 'Vue' || f.language === 'Svelte' || f.language === 'Astro') {
    const segs = path.dirname(f.path).toLowerCase().split('/');
    if (segs.some((s) => /^(store|stores|redux|state|contexts?)$/.test(s))) return 'state';
    return 'ui';
  }
  const segs = path.dirname(f.path).toLowerCase().split('/').filter((s) => s && s !== '.');
  for (let i = segs.length - 1; i >= 0; i--) {
    for (const [re, layer] of SEG_LAYER) {
      if (!re.test(segs[i])) continue;
      // "app" and "views" are ambiguous: only treat them as UI/API when the language fits.
      if (segs[i] === 'app' && !/TypeScript|TSX|JavaScript|JSX/.test(f.language)) continue;
      if (layer === 'ui' && !/TypeScript|TSX|JavaScript|JSX|Dart|Swift|Kotlin|HTML|CSS/.test(f.language)) continue;
      if (/^views?$/.test(segs[i]) && /TypeScript|TSX|JavaScript|JSX/.test(f.language)) return 'ui';
      return layer;
    }
  }
  const stem = f.name.replace(/\.[^.]+$/, '');
  for (const [re, layer] of STEM_LAYER) if (re.test(stem)) return layer;
  if (sig?.dbAccess || sig?.sql) return 'data';
  if (sig?.httpCalls.some((c) => c.url && /^https?:\/\//.test(c.url))) return 'integration';
  return 'core';
}

const CONTAINERS = new Set(['src', 'lib', 'app', 'source', 'sources', 'packages', 'apps', 'services', 'internal', 'pkg', 'cmd', 'modules', 'crates', 'projects', 'libs', 'main', 'java', 'kotlin', 'python', 'go', 'server', 'client']);

export function moduleOf(p: string, workspaceRoots: string[]): string {
  for (const w of workspaceRoots) if (w && (p === w || p.startsWith(w + '/'))) return w;
  const segs = p.split('/');
  if (segs.length === 1) return '(root)';
  const dirs = segs.slice(0, -1);
  let i = 0;
  // Skip container folders (src/, packages/, src/main/java/com/acme/...) to find a meaningful module folder.
  while (i < dirs.length - 1 && (CONTAINERS.has(dirs[i].toLowerCase()) || (i > 0 && /^(com|org|net|io|dev|me|co)$/.test(dirs[i - 1]) && i < 4))) i++;
  if (/^(com|org|net|io|dev|me|co)$/.test(dirs[i] ?? '') && i + 2 < dirs.length) i += 2;
  return dirs.slice(0, i + 1).join('/');
}

const INTEGRATIONS: [RegExp, string, string][] = [
  [/^(stripe|@stripe\/.+|github\.com\/stripe\/.+)$/, 'Stripe', 'payments'],
  [/^(paypal.*|@paypal\/.+|braintree)$/, 'PayPal / Braintree', 'payments'],
  [/^(aws-sdk|@aws-sdk\/.+|boto3|botocore|github\.com\/aws\/.+)$/, 'AWS', 'cloud'],
  [/^(firebase|firebase-admin|@firebase\/.+)$/, 'Firebase', 'cloud'],
  [/^(@google-cloud\/.+|google-cloud-.+|google-api-core|googleapis|cloud\.google\.com\/.+)$/, 'Google Cloud', 'cloud'],
  [/^(@azure\/.+|azure-.+)$/, 'Azure', 'cloud'],
  [/^(@supabase\/.+|supabase)$/, 'Supabase', 'backend'],
  [/^(@sentry\/.+|sentry-sdk|raven)$/, 'Sentry', 'monitoring'],
  [/^(dd-trace|datadog|newrelic|@opentelemetry\/.+|opentelemetry-.+|prom-client|prometheus-client|go\.opentelemetry\.io\/.+)$/, 'Observability (APM / metrics)', 'monitoring'],
  [/^(twilio)$/, 'Twilio', 'messaging'],
  [/^(@sendgrid\/.+|sendgrid|nodemailer|mailgun.*|postmark|resend|@react-email\/.+)$/, 'Email delivery', 'email'],
  [/^(openai)$/, 'OpenAI', 'ai'],
  [/^(@anthropic-ai\/sdk|anthropic)$/, 'Anthropic', 'ai'],
  [/^(@langchain\/.+|langchain.*|llama-index.*|@google\/generative-ai|cohere.*|replicate)$/, 'LLM tooling', 'ai'],
  [/^(@slack\/.+|slack-sdk|slack_bolt)$/, 'Slack', 'messaging'],
  [/^(discord\.js|discord-py)$/, 'Discord', 'messaging'],
  [/^(@octokit\/.+|octokit|pygithub|github\.com\/google\/go-github.*)$/, 'GitHub API', 'api'],
  [/^(kafkajs|kafka-python|confluent-kafka|github\.com\/segmentio\/kafka-go|github\.com\/IBM\/sarama|github\.com\/Shopify\/sarama)$/, 'Kafka', 'queue'],
  [/^(amqplib|pika|github\.com\/rabbitmq\/amqp091-go|bunny)$/, 'RabbitMQ', 'queue'],
  [/^(bull|bullmq|bee-queue|celery|rq|sidekiq|resque)$/, 'Background job queue', 'queue'],
  [/^(@elastic\/elasticsearch|elasticsearch|@opensearch-project\/opensearch)$/, 'Elasticsearch / OpenSearch', 'search'],
  [/^(algoliasearch|meilisearch|typesense)$/, 'Hosted search', 'search'],
  [/^(posthog-.+|mixpanel.*|@segment\/.+|analytics-node|@amplitude\/.+)$/, 'Product analytics', 'analytics'],
  [/^(cloudinary|@uploadthing\/.+|uploadthing|sharp)$/, 'Media processing', 'media'],
  [/^(socket\.io|socket\.io-client|ws|python-socketio|pusher.*|ably)$/, 'Realtime / WebSockets', 'realtime'],
  [/^(@auth0\/.+|auth0|@clerk\/.+|next-auth|@auth\/.+|passport.*|@okta\/.+|keycloak.*)$/, 'Identity provider / auth', 'auth'],
  [/^(pg|postgres|mysql2?|mongodb|mongoose|redis|ioredis|sqlite3|better-sqlite3|@prisma\/client|prisma|typeorm|sequelize|knex|drizzle-orm|psycopg2(-binary)?|psycopg|asyncpg|pymongo|sqlalchemy|redis-py|motor|gorm\.io\/gorm|github\.com\/jackc\/pgx.*|github\.com\/lib\/pq|github\.com\/go-redis\/redis.*|github\.com\/redis\/go-redis.*|go\.mongodb\.org\/mongo-driver|diesel|sqlx|sea-orm|activerecord|mongoid)$/, 'Database', 'database'],
];

export const DB_PACKAGES = /^(pg|postgres|mysql2?|mongodb|mongoose|redis|ioredis|sqlite3|better-sqlite3|@prisma\/client|typeorm|sequelize|knex|drizzle-orm|@neondatabase\/serverless|@planetscale\/database|psycopg2|psycopg|asyncpg|pymongo|sqlalchemy|peewee|motor|django|gorm\.io\/gorm|github\.com\/jackc\/pgx.*|github\.com\/lib\/pq|github\.com\/go-sql-driver\/mysql|github\.com\/mattn\/go-sqlite3|go\.mongodb\.org\/mongo-driver|database|diesel|sqlx|sea-orm|rusqlite|java\.sql|javax\.persistence|jakarta\.persistence|org\.hibernate|org\.springframework\.data|Microsoft\.EntityFrameworkCore|System\.Data|Dapper|doctrine|illuminate|PDO|activerecord|mongoid|sequel)$/;

export function buildArchitecture(input: {
  files: FileRecord[];
  folders: FolderRecord[];
  edges: DependencyEdge[];
  externals: ExternalDependency[];
  endpoints: Endpoint[];
  signals: FileSignals[];
  stack: StackInfo;
  workspaceRoots: string[];
  cycles: number;
  readText: (p: string) => string | null;
  repoName: string;
  mainLanguage: string | null;
}): Architecture {
  const { files, folders, edges, externals, endpoints, signals, stack } = input;
  const byPath = new Map(files.map((f) => [f.path, f.id]));
  const folderByPath = new Map(folders.map((f) => [f.path, f.id]));

  /* ---------- layers ---------- */
  const layerFiles = new Map<string, number[]>();
  for (const f of files) {
    const a = layerFiles.get(f.layer);
    if (a) a.push(f.id);
    else layerFiles.set(f.layer, [f.id]);
  }

  /* ---------- modules ---------- */
  const modMap = new Map<string, ArchitectureModule>();
  for (const f of files) {
    if (!['source', 'test', 'style', 'markup'].includes(f.category)) continue;
    let m = modMap.get(f.module);
    if (!m) {
      m = { id: f.module, name: f.module === '(root)' ? input.repoName : path.basename(f.module), path: f.module === '(root)' ? '' : f.module, folder: folderByPath.get(f.module === '(root)' ? '' : f.module) ?? null, layer: '', files: [], codeLines: 0, fanIn: 0, fanOut: 0, cohesion: null, instability: null };
      modMap.set(f.module, m);
    }
    m.files.push(f.id);
    m.codeLines += f.lines.code;
  }
  for (const m of modMap.values()) {
    const weight = new Map<string, number>();
    for (const id of m.files) {
      const f = files[id];
      weight.set(f.layer, (weight.get(f.layer) ?? 0) + Math.max(1, f.lines.code));
    }
    m.layer = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'test';
  }
  const meCount = new Map<string, { weight: number; files: [number, number][] }>();
  const internal = new Map<string, number>();
  const outTotal = new Map<string, number>();
  const ca = new Map<string, Set<string>>();
  const ce = new Map<string, Set<string>>();
  for (const e of edges) {
    const sm = files[e.source].module;
    const tm = files[e.target].module;
    if (!modMap.has(sm) || !modMap.has(tm)) continue;
    outTotal.set(sm, (outTotal.get(sm) ?? 0) + 1);
    if (sm === tm) {
      internal.set(sm, (internal.get(sm) ?? 0) + 1);
      continue;
    }
    const k = `${sm}\u0000${tm}`;
    let me = meCount.get(k);
    if (!me) {
      me = { weight: 0, files: [] };
      meCount.set(k, me);
    }
    me.weight++;
    if (me.files.length < 25) me.files.push([e.source, e.target]);
    (ce.get(sm) ?? ce.set(sm, new Set()).get(sm)!).add(tm);
    (ca.get(tm) ?? ca.set(tm, new Set()).get(tm)!).add(sm);
  }
  for (const m of modMap.values()) {
    m.fanOut = ce.get(m.id)?.size ?? 0;
    m.fanIn = ca.get(m.id)?.size ?? 0;
    const tot = outTotal.get(m.id) ?? 0;
    m.cohesion = tot ? Math.round(((internal.get(m.id) ?? 0) / tot) * 100) / 100 : null;
    m.instability = m.fanIn + m.fanOut ? Math.round((m.fanOut / (m.fanIn + m.fanOut)) * 100) / 100 : null;
  }
  const modules = [...modMap.values()].sort((a, b) => b.codeLines - a.codeLines);
  const moduleEdges = [...meCount].map(([k, v]) => {
    const [source, target] = k.split('\u0000');
    return { source, target, weight: v.weight, files: v.files };
  });

  const layers: ArchitectureLayer[] = LAYERS.filter((l) => layerFiles.has(l.id)).map((l) => ({ ...l, files: layerFiles.get(l.id)!, modules: modules.filter((m) => m.layer === l.id).map((m) => m.id) }));

  /* ---------- entry points ---------- */
  const entries = new Map<number, EntryPoint>();
  const addEntry = (id: number | undefined, kind: EntryPoint['kind'], reason: string) => {
    if (id == null || entries.has(id)) return;
    entries.set(id, { file: id, kind, reason });
  };
  const resolveRel = (dir: string, p: string): number | undefined => {
    const clean = path.normalize(path.join(dir, p.replace(/^\.\//, ''))).replace(/^\.\//, '');
    for (const cand of [clean, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.py'].map((e) => clean + e), ...['index.ts', 'index.js', 'index.tsx'].map((i) => path.join(clean, i))]) {
      const id = byPath.get(cand);
      if (id != null) return id;
    }
    // Built output (dist/, build/, lib/) usually maps back to src/.
    const src = clean.replace(/^(dist|build|lib|out)\//, 'src/').replace(/\.(m|c)?js$/, '');
    if (src !== clean) for (const e of ['.ts', '.tsx', '.js', '.mts']) { const id = byPath.get(src + e); if (id != null) return id; }
    return undefined;
  };
  for (const f of files) {
    const base = f.name.toLowerCase();
    const dir = path.dirname(f.path) === '.' ? '' : path.dirname(f.path);
    if (base === 'package.json') {
      const pkg = parseJsonLoose<{ main?: string; module?: string; bin?: string | Record<string, string>; exports?: unknown; scripts?: Record<string, string> }>(input.readText(f.path));
      if (!pkg) continue;
      if (pkg.main) addEntry(resolveRel(dir, pkg.main), 'main', `"main" in ${f.path}`);
      else if (!pkg.module && !pkg.exports && !pkg.bin) addEntry(byPath.get(path.join(dir, 'index.js')), 'main', `default package entry (no "main" in ${f.path})`);
      if (pkg.module) addEntry(resolveRel(dir, pkg.module), 'main', `"module" in ${f.path}`);
      const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
      for (const b of bins) addEntry(resolveRel(dir, b), 'cli', `"bin" in ${f.path}`);
      const exp = pkg.exports;
      const dot = typeof exp === 'string' ? exp : exp && typeof exp === 'object' ? ((exp as Record<string, unknown>)['.'] ?? null) : null;
      const firstStr = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' ? Object.values(v as object).map(firstStr).find(Boolean) ?? null : null);
      const ds = firstStr(dot);
      if (ds) addEntry(resolveRel(dir, ds), 'main', `"exports" in ${f.path}`);
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        const m = /(?:^|&&\s*|\s)(?:node|ts-node|tsx|nodemon|bun|deno run)\s+(?:--?[\w-]+(?:[= ]\S+)?\s+)*([\w./-]+\.(?:[cm]?[jt]sx?))/.exec(cmd);
        if (m) addEntry(resolveRel(dir, m[1]), /start|serve|dev/.test(name) ? 'server' : 'script', `npm script "${name}" in ${f.path}`);
      }
    } else if (base === 'index.html') {
      const html = input.readText(f.path) ?? '';
      for (const m of html.matchAll(/<script[^>]*\bsrc=["']([^"']+\.(?:[jt]sx?|mjs))["']/g)) {
        if (/^https?:/.test(m[1])) continue;
        addEntry(m[1].startsWith('/') ? resolveRel('', m[1].slice(1)) : resolveRel(dir, m[1]), 'web', `<script> in ${f.path}`);
      }
    } else if (f.language === 'Dockerfile') {
      const text = input.readText(f.path) ?? '';
      for (const m of text.matchAll(/^\s*(?:CMD|ENTRYPOINT)\s+(.*)$/gm)) {
        for (const tok of m[1].matchAll(/([\w./-]+\.(?:py|js|mjs|cjs|ts|rb|sh|php))/g)) addEntry(byPath.get(tok[1].replace(/^\.?\//, '')) ?? byPath.get(path.join(dir, tok[1].replace(/^\.?\//, ''))), 'container', `CMD/ENTRYPOINT in ${f.path}`);
      }
    } else if (base === 'pyproject.toml' || base === 'setup.cfg' || base === 'setup.py') {
      // Console scripts: name = "package.module:function"
      const text = input.readText(f.path) ?? '';
      const sec = base === 'pyproject.toml' ? /^\[(?:project\.scripts|tool\.poetry\.scripts)\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? '' : text;
      for (const m of sec.matchAll(/["']?([\w.-]+)["']?\s*=\s*["']?([\w.]+):(\w+)/g)) {
        const mod = m[2].replace(/\./g, '/');
        const id = [`${mod}.py`, `${mod}/__init__.py`, `src/${mod}.py`, `src/${mod}/__init__.py`].map((c) => byPath.get(path.join(dir, c))).find((x) => x != null);
        addEntry(id, 'cli', `console script "${m[1]}" in ${f.path}`);
      }
    } else if (base === 'procfile') {
      const text = input.readText(f.path) ?? '';
      for (const m of text.matchAll(/^(\w+):\s*(.*)$/gm)) {
        const mod = /(?:gunicorn|uvicorn|waitress-serve|hypercorn)\s+(?:[-\w=. ]+\s+)?([\w.]+):\w+/.exec(m[2]);
        if (mod) addEntry(byPath.get(mod[1].replace(/\./g, '/') + '.py'), m[1] === 'web' ? 'server' : 'worker', `Procfile "${m[1]}" process`);
        const node = /node\s+([\w./-]+)/.exec(m[2]);
        if (node) addEntry(resolveRel('', node[1]), m[1] === 'web' ? 'server' : 'worker', `Procfile "${m[1]}" process`);
      }
    }
  }
  for (const f of files) {
    if (f.category !== 'source') continue;
    const sig = signals[f.id];
    const base = f.name.toLowerCase();
    if (base === 'manage.py') addEntry(f.id, 'cli', 'Django management entry (manage.py)');
    else if (/^(wsgi|asgi)\.py$/.test(base)) addEntry(f.id, 'server', `${base} application entry`);
    else if (/^(main\.(go|rs|c|cpp|swift|kt|java|py)|program\.cs|__main__\.py)$/i.test(base) && sig?.mainEntry) addEntry(f.id, /(^|\/)cmd\//.test(f.path) ? 'cli' : 'main', 'Defines the program main function');
    else if (sig?.mainEntry) addEntry(f.id, f.language === 'Python' ? 'script' : 'main', f.language === 'Python' ? 'Has an `if __name__ == "__main__"` guard' : 'Defines a main function');
    if (sig?.listens) addEntry(f.id, 'server', 'Starts a server (listen/run call)');
    if (/(^|\/)(app\/layout|pages\/_app|src\/app\/layout)\.[jt]sx?$/.test(f.path)) addEntry(f.id, 'web', 'Next.js root layout / app component');
    if (/(^|\/)config\.ru$/.test(f.path)) addEntry(f.id, 'server', 'Rack application entry');
  }
  const entryPoints = [...entries.values()].slice(0, 200);
  for (const e of entryPoints) if (!files[e.file].entry) files[e.file].entry = e.reason;

  /* ---------- integrations ---------- */
  const integ = new Map<string, { name: string; kind: string; files: Set<number> }>();
  for (const ext of externals) {
    if (!ext.importedBy.length && !ext.declared) continue;
    for (const [re, name, kind] of INTEGRATIONS) {
      if (!re.test(ext.name)) continue;
      const display = kind === 'database' ? `${name}: ${ext.name}` : name;
      let it = integ.get(display);
      if (!it) {
        it = { name: display, kind, files: new Set() };
        integ.set(display, it);
      }
      for (const id of ext.importedBy) it.files.add(id);
      break;
    }
  }
  const hosts = new Map<string, Set<number>>();
  signals.forEach((s, id) => {
    if (files[id].category === 'test') return;
    for (const c of s?.httpCalls ?? []) {
      const m = c.url && /^https?:\/\/([^/:?#${}]+)/.exec(c.url);
      if (!m || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|example\.com)$/.test(m[1])) continue;
      (hosts.get(m[1]) ?? hosts.set(m[1], new Set()).get(m[1])!).add(id);
    }
  });
  for (const [host, ids] of hosts) integ.set(`HTTP API: ${host}`, { name: `HTTP API: ${host}`, kind: 'http', files: ids });
  const integrations = [...integ.values()].map((i) => ({ name: i.name, kind: i.kind, files: [...i.files] })).sort((a, b) => b.files.length - a.files.length);

  /* ---------- narrative (every sentence is derived from data above) ---------- */
  const narrative: Architecture['narrative'] = [];
  const src = files.filter((f) => f.category === 'source');
  const codeLines = src.reduce((s, f) => s + f.lines.code, 0);
  const fw = stack.frameworks.map((x) => x.name);
  narrative.push({
    text: `${input.repoName} is ${input.mainLanguage ? `primarily a ${input.mainLanguage} codebase` : 'a codebase'} with ${src.length.toLocaleString('en-US')} source files (${codeLines.toLocaleString('en-US')} lines of code)${fw.length ? `, built with ${listJoin(fw.slice(0, 6))}` : ''}.`,
    files: stack.frameworks.map((x) => x.file).filter((x): x is number => x != null).slice(0, 10),
  });
  if (entryPoints.length) {
    const top = entryPoints.slice(0, 5);
    narrative.push({ text: `Execution starts from ${entryPoints.length} detected entry point${entryPoints.length > 1 ? 's' : ''}, including ${listJoin(top.map((e) => `${files[e.file].path} (${e.reason})`))}.`, files: top.map((e) => e.file) });
  }
  const layerSummary = layers.filter((l) => !['config', 'docs', 'assets', 'infra'].includes(l.id)).map((l) => ({ l, code: l.files.reduce((s, id) => s + files[id].lines.code, 0) })).filter((x) => x.code > 0).sort((a, b) => b.code - a.code);
  if (layerSummary.length) {
    const layerCode = layerSummary.reduce((s, x) => s + x.code, 0);
    narrative.push({
      text: `By path conventions and code signals, the code divides into ${layerSummary.length} layers: ${listJoin(layerSummary.slice(0, 6).map((x) => `${x.l.label.toLowerCase()} (${x.l.files.length} file${x.l.files.length === 1 ? "" : "s"}, ${pct(x.code, layerCode)}% of code)`))}.`,
      files: [],
    });
  }
  if (endpoints.length) {
    const byFile = new Map<number, number>();
    for (const e of endpoints) byFile.set(e.file, (byFile.get(e.file) ?? 0) + 1);
    const topFiles = [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const fws = [...new Set(endpoints.map((e) => e.framework))];
    narrative.push({ text: `The HTTP surface has ${endpoints.length} route definitions in ${byFile.size} files (${listJoin(fws.slice(0, 4))}); the largest route files are ${listJoin(topFiles.map(([id, n]) => `${files[id].path} (${n})`))}.`, files: topFiles.map(([id]) => id) });
  }
  const dataFiles = layerFiles.get('data') ?? [];
  const dbs = [...stack.databases.map((d) => d.name)];
  if (dbs.length || dataFiles.length) {
    narrative.push({ text: `Data access: ${dbs.length ? `detected ${listJoin([...new Set(dbs)].slice(0, 6))}` : 'no database dependency detected'}${dataFiles.length ? `; ${dataFiles.length} file${dataFiles.length === 1 ? ' is' : 's are'} classified as models/data access` : ''}.`, files: dataFiles.slice(0, 8) });
  }
  const authFiles = layerFiles.get('auth') ?? [];
  const authLibs = [...stack.other.filter((x) => x.kind === 'auth').map((x) => x.name)];
  if (authFiles.length || authLibs.length) narrative.push({ text: `Authentication-related code: ${authFiles.length} file${authFiles.length === 1 ? '' : 's'}${authLibs.length ? `, using ${listJoin(authLibs)}` : ''}.`, files: authFiles.slice(0, 8) });
  const stateLibs = stack.other.filter((x) => x.kind === 'state').map((x) => x.name);
  if (stateLibs.length) narrative.push({ text: `Client state is managed with ${listJoin(stateLibs)}.`, files: (layerFiles.get('state') ?? []).slice(0, 8) });
  if (integrations.length) narrative.push({ text: `External integrations detected from imports and HTTP calls: ${listJoin(integrations.slice(0, 8).map((i) => i.name))}.`, files: integrations.slice(0, 8).flatMap((i) => i.files.slice(0, 2)) });
  const internalEdges = edges.filter((e) => !e.kinds.every((k) => k === 'symbol'));
  if (internalEdges.length) {
    const fanIn = src.filter((f) => f.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 3);
    narrative.push({ text: `There are ${edges.length.toLocaleString('en-US')} internal file dependencies. The most depended-upon files are ${listJoin(fanIn.map((f) => `${f.path} (imported by ${f.fanIn})`))}.${input.cycles ? ` ${input.cycles} circular dependency chain${input.cycles > 1 ? 's were' : ' was'} found.` : ' No circular import chains were found.'}`, files: fanIn.map((f) => f.id) });
  }
  const strong = modules.filter((m) => m.codeLines > 0).slice(0, 6);
  if (strong.length > 1) narrative.push({ text: `Largest modules by code: ${listJoin(strong.map((m) => `${m.path || '(root)'} (${m.codeLines.toLocaleString('en-US')} lines)`))}.`, files: [] });
  const tests = files.filter((f) => f.category === 'test');
  narrative.push({ text: tests.length ? `${tests.length} test files were found${stack.testFrameworks.length ? ` (${listJoin(stack.testFrameworks.map((t) => t.name))})` : ''}; ${src.filter((f) => f.testLink === 'direct').length} of ${src.length} source files are linked to a test directly and ${src.filter((f) => f.testLink === 'indirect').length} more are reachable from tests through imports.` : 'No test files were detected.', files: tests.slice(0, 5).map((t) => t.id) });

  return { layers, modules, moduleEdges, entryPoints, endpoints, integrations, narrative };
}

function pct(a: number, b: number) {
  return b ? Math.round((a / b) * 100) : 0;
}

function listJoin(xs: string[]): string {
  if (xs.length <= 1) return xs[0] ?? '';
  return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}
