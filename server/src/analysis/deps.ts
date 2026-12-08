import type { ExternalDependency, FileRecord, Severity, Vulnerability } from '../../../shared/types.ts';
import type { DeclaredDep, ManifestInfo } from './manifests.ts';

/** Python import name -> distribution name, for packages whose names differ. */
const PY_ALIASES: Record<string, string> = {
  yaml: 'pyyaml', cv2: 'opencv-python', bs4: 'beautifulsoup4', sklearn: 'scikit-learn', skimage: 'scikit-image', pil: 'pillow', dateutil: 'python-dateutil',
  jwt: 'pyjwt', dotenv: 'python-dotenv', attr: 'attrs', crypto: 'pycryptodome', serial: 'pyserial', zmq: 'pyzmq', mysqldb: 'mysqlclient', openssl: 'pyopenssl',
  win32api: 'pywin32', docx: 'python-docx', pptx: 'python-pptx', telegram: 'python-telegram-bot', discord: 'discord-py', gi: 'pygobject', jose: 'python-jose',
  multipart: 'python-multipart', socketio: 'python-socketio', engineio: 'python-engineio', slugify: 'python-slugify', magic: 'python-magic', google: 'google-api-core',
  grpc: 'grpcio', faiss: 'faiss-cpu', fitz: 'pymupdf', psycopg2: 'psycopg2-binary', usb: 'pyusb', git: 'gitpython', ldap: 'python-ldap', snappy: 'python-snappy',
  levenshtein: 'python-levenshtein', markdown: 'markdown', jinja2: 'jinja2', ruamel: 'ruamel-yaml', pkg_resources: 'setuptools', setuptools: 'setuptools',
  _pytest: 'pytest', websocket: 'websocket-client', memcache: 'pymemcache', pymemcache: 'pymemcache', oracledb: 'oracledb', selenium: 'selenium', tblib: 'tblib',
  argon2: 'argon2-cffi', bcrypt: 'bcrypt', geoip2: 'geoip2', colorama: 'colorama', igraph: 'python-igraph', lxml: 'lxml', nacl: 'pynacl', ujson: 'ujson', kafka: 'kafka-python', paho: 'paho-mqtt', OpenGL: 'pyopengl', sentry_sdk: 'sentry-sdk', azure: 'azure-core',
};

const norm = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-');

/** Ecosystems where "declared but never imported" is a meaningful signal. */
const IMPORT_MAPPED = new Set(['npm', 'pypi', 'go', 'crates.io']);

const OSV_ECO: Record<string, string> = { npm: 'npm', pypi: 'PyPI', go: 'Go', 'crates.io': 'crates.io', maven: 'Maven', rubygems: 'RubyGems', composer: 'Packagist', nuget: 'NuGet' };

export function analyzeExternals(files: FileRecord[], manifests: ManifestInfo, resolverExternals: Map<string, { name: string; ecosystem: string }>, workspacePackages: Set<string>, readText: (p: string) => string | null): ExternalDependency[] {
  const out = new Map<string, ExternalDependency>();
  const key = (eco: string, name: string) => `${eco}:${eco === 'pypi' ? norm(name) : name}`;

  // Declared dependencies.
  for (const d of manifests.deps) {
    if (d.ecosystem === 'npm' && workspacePackages.has(d.name)) continue;
    const k = key(d.ecosystem, d.name);
    let e = out.get(k);
    if (!e) {
      e = { name: d.name, ecosystem: d.ecosystem, declared: true, declaredIn: [], version: manifests.locked.get(k) ?? manifests.locked.get(`${d.ecosystem}:${d.name}`) ?? d.version, dev: d.dev, importedBy: [], importCount: 0, usage: 'unused-heuristic' };
      out.set(k, e);
    }
    if (!e.declaredIn.includes(d.manifest)) e.declaredIn.push(d.manifest);
    e.dev = e.dev && d.dev;
  }

  // Map an import's external name to a declared dependency.
  const pyDeclared = new Map<string, ExternalDependency>();
  const goDeclared: ExternalDependency[] = [];
  const crates = new Map<string, ExternalDependency>();
  const jvm: ExternalDependency[] = [];
  for (const e of out.values()) {
    if (e.ecosystem === 'pypi') pyDeclared.set(norm(e.name), e);
    if (e.ecosystem === 'go') goDeclared.push(e);
    if (e.ecosystem === 'crates.io') crates.set(e.name.replace(/-/g, '_'), e);
    if (e.ecosystem === 'maven') jvm.push(e);
  }
  goDeclared.sort((a, b) => b.name.length - a.name.length);

  const lookup = (eco: string, name: string): ExternalDependency | undefined => {
    if (eco === 'pypi') {
      const n = name.split('.')[0];
      return pyDeclared.get(norm(n)) ?? pyDeclared.get(norm(PY_ALIASES[n] ?? PY_ALIASES[n.toLowerCase()] ?? '')) ?? pyDeclared.get(norm('python-' + n)) ?? pyDeclared.get(norm('py' + n)) ?? pyDeclared.get(norm(n + '-python'));
    }
    if (eco === 'go') return goDeclared.find((d) => name === d.name || name.startsWith(d.name + '/'));
    if (eco === 'crates.io') return crates.get(name.replace(/-/g, '_'));
    if (eco === 'maven') {
      return jvm.find((d) => {
        const [g, a] = d.name.split(':');
        const gRoot = g.split('.').slice(0, 2).join('.');
        return name.startsWith(g) || name.startsWith(gRoot + '.') || name.split('.').includes(a.split('-')[0]);
      });
    }
    return out.get(key(eco, name));
  };

  for (const f of files) {
    for (const imp of f.imports) {
      if (!imp.external) continue;
      const eco = ecosystemOf(f.language);
      // A package importing itself by its published name (tests importing "ky" inside ky) is not an external dependency.
      if ((eco === 'npm' && workspacePackages.has(imp.external)) || (eco === 'pypi' && manifests.ownNames.has(norm(imp.external.split('.')[0])))) continue;
      let e = lookup(eco, imp.external);
      if (!e) {
        const k = key(eco, imp.external);
        e = out.get(k);
        if (!e) {
          e = { name: imp.external, ecosystem: eco, declared: false, declaredIn: [], dev: false, importedBy: [], importCount: 0, usage: 'undeclared' };
          out.set(k, e);
        }
      }
      e.importCount++;
      if (!e.importedBy.includes(f.id)) e.importedBy.push(f.id);
    }
  }
  for (const r of resolverExternals.values()) {
    const eco = r.ecosystem === 'pip' ? 'pypi' : r.ecosystem;
    if ((eco === 'npm' && workspacePackages.has(r.name)) || (eco === 'pypi' && manifests.ownNames.has(norm(r.name.split('.')[0])))) continue;
    if (!lookup(eco, r.name) && !out.has(key(eco, r.name))) out.set(key(eco, r.name), { name: r.name, ecosystem: eco, declared: false, declaredIn: [], dev: false, importedBy: [], importCount: 0, usage: 'undeclared' });
  }

  // Text where tooling packages are referenced without imports (scripts, config files).
  let configText = manifests.toolingText;
  const manifestFiles = new Set(manifests.manifests.map((m) => m.path));
  for (const f of files) {
    if ((f.category === 'config' || f.category === 'build') && f.size < 200_000 && !manifestFiles.has(f.path)) configText += '\n' + (readText(f.path) ?? '');
  }

  for (const e of out.values()) {
    if (!e.declared) {
      e.usage = 'undeclared';
      continue;
    }
    if (e.importCount > 0) {
      e.usage = 'used';
      continue;
    }
    if (!IMPORT_MAPPED.has(e.ecosystem)) {
      e.usage = 'implicit';
      continue;
    }
    if (e.ecosystem === 'npm') {
      const bare = e.name.replace(/^@types\//, '');
      if (e.name.startsWith('@types/') || mentioned(configText, e.name) || mentioned(configText, bare) || IMPLICIT_NPM.test(e.name)) e.usage = 'implicit';
    } else if (e.ecosystem === 'pypi') {
      if (IMPLICIT_PY.test(norm(e.name)) || mentioned(configText, e.name)) e.usage = 'implicit';
    } else if (e.ecosystem === 'go') {
      // Indirect requirements are transitive by definition.
      if (e.dev) e.usage = 'implicit';
    } else if (e.ecosystem === 'crates.io') {
      if (mentioned(configText, e.name)) e.usage = 'implicit';
    }
  }
  return [...out.values()].sort((a, b) => b.importedBy.length - a.importedBy.length || a.name.localeCompare(b.name));
}

function mentioned(text: string, name: string): boolean {
  if (!name || name.length < 2) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(`(^|[^\\w@/.-])${esc}($|[^\\w-])`, 'm').test(text);
}

/** Packages normally used through CLIs, framework conventions or as peer/runtime pieces. */
const IMPLICIT_NPM = /^(typescript|tslib|ts-node|tsx|nodemon|concurrently|cross-env|rimraf|npm-run-all2?|husky|lint-staged|prettier|eslint(-.+)?|@eslint\/.+|@typescript-eslint\/.+|eslint-plugin-.+|eslint-config-.+|stylelint.*|@commitlint\/.+|commitizen|semantic-release|@semantic-release\/.+|standard-version|changeset|@changesets\/.+|vite|webpack(-cli|-dev-server)?|rollup|esbuild|parcel|turbo|nx|lerna|@swc\/.+|@babel\/.+|babel-.+|postcss.*|autoprefixer|tailwindcss|@tailwindcss\/.+|sass|less|jest(-.+)?|@jest\/.+|ts-jest|babel-jest|vitest|@vitest\/.+|mocha|nyc|c8|chai|karma(-.+)?|playwright|@playwright\/test|cypress|react-dom|react-scripts|next|nuxt|@sveltejs\/.+|svelte-check|svelte-preprocess|@vitejs\/.+|@angular\/cli|@angular-devkit\/.+|@nestjs\/cli|nodemon|pm2|serve|http-server|vercel|netlify-cli|wrangler|prisma|@prisma\/client|typeorm|knex|sequelize-cli|dotenv-cli|patch-package|only-allow|npm|yarn|pnpm|@biomejs\/biome|vue-tsc|@vue\/.+|typedoc|jsdoc|storybook|@storybook\/.+|size-limit|@size-limit\/.+|tsup|unbuild|microbundle|madge|depcheck|knip|@types\/.+|source-map-support|regenerator-runtime|core-js)$/;
const IMPLICIT_PY = /^(pytest(-.+)?|tox(-.+)?|nox|pre-commit(-.+)?|coverage|black|ruff|flake8(-.+)?|isort|mypy|pylint|pre-commit|setuptools|wheel|pip|build|twine|hatchling|poetry-core|uvicorn|gunicorn|wsgi?|ipython|ipykernel|jupyter.*|notebook|sphinx.*|mkdocs.*|bandit|pyright|types-.+|.+-stubs|psycopg2(-binary)?|mysqlclient|pymysql|python-dotenv|whitenoise|celery|django-.+|flask-.+|gevent|eventlet|honcho|watchdog|debugpy|pip-tools|autopep8|yapf|pydocstyle|codecov|pytest-.+)$/;

export function ecosystemOf(language: string): string {
  switch (language) {
    case 'TypeScript': case 'TSX': case 'JavaScript': case 'JSX': case 'Vue': case 'Svelte': return 'npm';
    case 'Python': return 'pypi';
    case 'Go': return 'go';
    case 'Rust': return 'crates.io';
    case 'Java': case 'Kotlin': case 'Scala': return 'maven';
    case 'Ruby': return 'rubygems';
    case 'PHP': return 'composer';
    case 'C#': return 'nuget';
    case 'Swift': return 'swiftpm';
    case 'C': case 'C++': case 'Objective-C': return 'system';
    default: return 'other';
  }
}

/** Overlapping libraries that solve the same problem (heuristic). */
export const OVERLAPS: { label: string; names: string[] }[] = [
  { label: 'HTTP clients', names: ['axios', 'node-fetch', 'got', 'superagent', 'request', 'cross-fetch', 'isomorphic-fetch', 'ky', 'undici'] },
  { label: 'date libraries', names: ['moment', 'dayjs', 'date-fns', 'luxon'] },
  { label: 'utility belts', names: ['lodash', 'underscore', 'ramda', 'lodash-es'] },
  { label: 'test runners', names: ['jest', 'mocha', 'vitest', 'ava', 'jasmine', 'tap'] },
  { label: 'state managers', names: ['redux', '@reduxjs/toolkit', 'mobx', 'zustand', 'recoil', 'jotai', 'valtio'] },
  { label: 'CSS-in-JS libraries', names: ['styled-components', '@emotion/react', '@emotion/styled', '@stitches/react', 'goober'] },
  { label: 'UUID libraries', names: ['uuid', 'nanoid', 'cuid', 'shortid'] },
  { label: 'Python HTTP clients', names: ['requests', 'httpx', 'aiohttp', 'urllib3'] },
];

/**
 * Queries OSV.dev for known vulnerabilities in declared dependencies with exact versions.
 * Only package names and versions are sent. Failures are reported, never hidden.
 */
export async function checkVulnerabilities(deps: ExternalDependency[], signal?: AbortSignal): Promise<{ status: 'ok' | 'failed'; message?: string; checked: number }> {
  const candidates = deps.filter((d) => d.declared && d.version && /^\d+(\.\d+)*([-+.][\w.]+)?$/.test(d.version.replace(/^v/, '')) && OSV_ECO[d.ecosystem]);
  if (!candidates.length) return { status: 'ok', checked: 0, message: 'No dependencies with exact versions to check (lockfile or pinned versions are needed).' };
  const timeout = AbortSignal.timeout(20000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const vulnIds = new Map<ExternalDependency, string[]>();
    for (let i = 0; i < candidates.length; i += 500) {
      const batch = candidates.slice(i, i + 500);
      const res = await fetch('https://api.osv.dev/v1/querybatch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queries: batch.map((d) => ({ package: { name: d.name, ecosystem: OSV_ECO[d.ecosystem] }, version: d.version!.replace(/^v/, d.ecosystem === 'go' ? 'v' : '') })) }),
        signal: sig,
      });
      if (!res.ok) throw new Error(`OSV responded ${res.status}`);
      const json = (await res.json()) as { results: { vulns?: { id: string }[] }[] };
      json.results.forEach((r, j) => {
        if (r.vulns?.length) vulnIds.set(batch[j], r.vulns.map((v) => v.id));
      });
    }
    const details = new Map<string, Vulnerability>();
    const allIds = [...new Set([...vulnIds.values()].flat())].slice(0, 300);
    for (let i = 0; i < allIds.length; i += 10) {
      await Promise.all(
        allIds.slice(i, i + 10).map(async (id) => {
          const r = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, { signal: sig });
          if (!r.ok) return;
          const v = (await r.json()) as { id: string; summary?: string; details?: string; aliases?: string[]; database_specific?: { severity?: string }; affected?: { ranges?: { events?: { fixed?: string }[] }[] }[] };
          const sevText = (v.database_specific?.severity ?? '').toLowerCase();
          const severity: Severity = sevText === 'critical' ? 'critical' : sevText === 'high' ? 'high' : sevText === 'moderate' || sevText === 'medium' ? 'medium' : sevText === 'low' ? 'low' : 'medium';
          const fixed = v.affected?.flatMap((a) => a.ranges ?? []).flatMap((r) => r.events ?? []).find((e) => e.fixed)?.fixed;
          details.set(id, { id: v.id, summary: (v.summary ?? v.details ?? '').slice(0, 300), severity, aliases: v.aliases ?? [], fixedIn: fixed });
        }),
      );
    }
    for (const [d, ids] of vulnIds) d.vulnerabilities = ids.map((id) => details.get(id) ?? { id, summary: 'Details not retrieved', severity: 'medium' as Severity, aliases: [] });
    return { status: 'ok', checked: candidates.length };
  } catch (e) {
    return { status: 'failed', checked: 0, message: `Vulnerability database (OSV.dev) could not be reached: ${(e as Error).message}` };
  }
}

export type { DeclaredDep };
