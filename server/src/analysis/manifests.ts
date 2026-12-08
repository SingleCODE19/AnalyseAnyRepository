import path from 'node:path/posix';
import { parseJsonLoose } from './resolve.ts';

export interface DeclaredDep {
  name: string;
  version?: string;
  dev: boolean;
  manifest: string;
  ecosystem: 'npm' | 'pypi' | 'go' | 'crates.io' | 'maven' | 'rubygems' | 'composer' | 'nuget';
}

export interface ManifestInfo {
  /** Normalised names of packages defined in this repository (pyproject [project] name, setup.py name). */
  ownNames: Set<string>;
  deps: DeclaredDep[];
  manifests: { path: string; kind: string }[];
  /** Text where tools are commonly referenced by name (package.json scripts, config files). */
  toolingText: string;
  /** Resolved versions from lockfiles: `${ecosystem}:${name}` -> version */
  locked: Map<string, string>;
  packageManagers: { name: string; evidence: string }[];
}

const MANIFEST_KINDS: Record<string, string> = {
  'package.json': 'npm',
  'requirements.txt': 'pip',
  'pyproject.toml': 'python',
  pipfile: 'pipenv',
  'setup.py': 'setuptools',
  'setup.cfg': 'setuptools',
  'go.mod': 'go modules',
  'cargo.toml': 'cargo',
  'pom.xml': 'maven',
  'build.gradle': 'gradle',
  'build.gradle.kts': 'gradle',
  gemfile: 'bundler',
  'composer.json': 'composer',
};

const LOCKS: Record<string, string> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'yarn.lock': 'yarn',
  'pnpm-lock.yaml': 'pnpm',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
  'poetry.lock': 'poetry',
  'pipfile.lock': 'pipenv',
  'uv.lock': 'uv',
  'pdm.lock': 'pdm',
  'cargo.lock': 'cargo',
  'go.sum': 'go modules',
  'gemfile.lock': 'bundler',
  'composer.lock': 'composer',
  'packages.lock.json': 'nuget',
};

const cleanVer = (v: string | undefined) => v?.trim().replace(/^[\^~=v>< ]+/, '').split(/[ ,;]/)[0] || undefined;

function tomlSection(text: string, header: string): string | null {
  const re = new RegExp(`^\\[${header.replace(/[.[\]]/g, (c) => '\\' + c)}\\]\\s*$`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = /^\[/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function tomlArray(text: string, key: string): string[] {
  const m = new RegExp(`^${key}\\s*=\\s*\\[`, 'm').exec(text);
  if (!m) return [];
  // Scan to the closing bracket outside quotes ("celery[redis]" contains brackets).
  const out: string[] = [];
  let i = m.index + m[0].length;
  while (i < text.length && text[i] !== ']') {
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      if (end < 0) break;
      out.push(text.slice(i + 1, end));
      i = end + 1;
    } else if (c === '#') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    } else i++;
  }
  return out;
}

/** Quoted TOML/Python strings, closed by the same quote that opened them ("x >= '3.12'" stays one string); skips `{include-group = "..."}`. */
const TOML_STR = /(?<!include-group\s*=\s*)(["'])((?:(?!\1)[^\n])+)\1/g;

function pyReq(line: string): { name: string; version?: string } | null {
  const l = line.split('#')[0].trim();
  if (!l || l.startsWith('-') || /^(git\+|https?:|file:)/.test(l)) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(?:(===|==|~=|>=|<=|!=|>|<)\s*([^;,\s]+))?/.exec(l);
  if (!m) return null;
  return { name: m[1].toLowerCase(), version: m[3] === '==' || m[3] === '===' ? m[4] : undefined };
}

export function parseManifests(paths: string[], readText: (p: string) => string | null): ManifestInfo {
  const deps: DeclaredDep[] = [];
  const manifests: ManifestInfo['manifests'] = [];
  const locked = new Map<string, string>();
  const packageManagers = new Map<string, string>();
  const ownNames = new Set<string>();
  let toolingText = '';

  for (const p of paths) {
    const base = path.basename(p).toLowerCase();
    const isReq = /^requirements.*\.(txt|in)$/.test(base) || (/(^|\/)requirements\/[^/]+\.(txt|in)$/i.test(p) && !/(^|\/)(docs?|licenses?)\//i.test(p));
    const kind = MANIFEST_KINDS[base] ?? (isReq ? 'pip' : base.endsWith('.csproj') ? 'nuget' : undefined);
    if (LOCKS[base] && !packageManagers.has(LOCKS[base])) packageManagers.set(LOCKS[base], p);
    if (!kind && !LOCKS[base]) continue;
    const text = readText(p);
    if (text == null) continue;
    if (kind) manifests.push({ path: p, kind });
    if (kind && kind !== 'npm' && !packageManagers.has(kind) && !['python', 'setuptools'].includes(kind)) packageManagers.set(kind, p);

    try {
      if (base === 'package.json') {
        const j = parseJsonLoose<Record<string, Record<string, string> | string | undefined>>(text);
        if (!j) continue;
        for (const [sec, dev] of [['dependencies', false], ['devDependencies', true], ['peerDependencies', false], ['optionalDependencies', false]] as const) {
          const obj = j[sec];
          if (obj && typeof obj === 'object') for (const [n, v] of Object.entries(obj)) deps.push({ name: n, version: cleanVer(v), dev, manifest: p, ecosystem: 'npm' });
        }
        const scripts = j.scripts;
        if (scripts && typeof scripts === 'object') toolingText += '\n' + Object.values(scripts).join('\n');
        if (typeof j.packageManager === 'string') packageManagers.set(j.packageManager.split('@')[0], p);
        if (!packageManagers.size) packageManagers.set('npm', p);
        for (const k of ['jest', 'eslintConfig', 'prettier', 'babel', 'browserslist', 'lint-staged', 'husky']) if (j[k]) toolingText += '\n' + k + ' ' + JSON.stringify(j[k]);
      } else if (isReq) {
        // pip-compile output ("# via" annotations) pins the full transitive set: treat it as a lockfile.
        const compiled = /^\s*#\s+via\b/m.test(text);
        for (const line of text.split('\n')) {
          const r = pyReq(line);
          if (!r) continue;
          if (compiled) {
            if (r.version) locked.set(`pypi:${r.name}`, r.version);
          } else deps.push({ ...r, dev: /dev|test|doc|lint|typ/.test(p.toLowerCase()), manifest: p, ecosystem: 'pypi' });
        }
      } else if (base === 'pyproject.toml') {
        const proj = tomlSection(text, 'project');
        const pname = proj && /^name\s*=\s*["']([^"']+)["']/m.exec(proj);
        if (pname) ownNames.add(pname[1].toLowerCase().replace(/[-_.]+/g, '-'));
        if (proj) for (const d of tomlArray(proj, 'dependencies')) { const r = pyReq(d); if (r) deps.push({ ...r, dev: false, manifest: p, ecosystem: 'pypi' }); }
        const opt = tomlSection(text, 'project.optional-dependencies');
        if (opt) for (const d of opt.matchAll(TOML_STR)) { const r = pyReq(d[2]); if (r) deps.push({ ...r, dev: true, manifest: p, ecosystem: 'pypi' }); }
        for (const [sec, dev] of [['tool.poetry.dependencies', false], ['tool.poetry.dev-dependencies', true], ['tool.poetry.group.dev.dependencies', true], ['tool.poetry.group.test.dependencies', true]] as const) {
          const s = tomlSection(text, sec);
          if (!s) continue;
          for (const m of s.matchAll(/^([A-Za-z0-9][\w.-]*)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")?/gm)) {
            if (m[1].toLowerCase() === 'python') continue;
            deps.push({ name: m[1].toLowerCase(), version: cleanVer(m[2] ?? m[3]), dev, manifest: p, ecosystem: 'pypi' });
          }
        }
        const groups = tomlSection(text, 'dependency-groups');
        if (groups) for (const d of groups.matchAll(TOML_STR)) { const r = pyReq(d[2]); if (r) deps.push({ ...r, dev: true, manifest: p, ecosystem: 'pypi' }); }
        if (/\[tool\.poetry\]/.test(text)) packageManagers.set('poetry', p);
        else if (/\[tool\.uv\]/.test(text)) packageManagers.set('uv', p);
        else if (/\[tool\.hatch/.test(text)) packageManagers.set('hatch', p);
        else if (!packageManagers.has('pip')) packageManagers.set('pip', p);
        // Tool configuration (pytest plugins, coverage, linters) references packages without importing them.
        for (const sec of text.split(/^(?=\[)/m)) if (/^\[tool\.(?!poetry|uv|pdm|hatch\.envs)/.test(sec)) toolingText += '\n' + sec;
      } else if (base === 'pipfile') {
        for (const [sec, dev] of [['packages', false], ['dev-packages', true]] as const) {
          const s = tomlSection(text, sec);
          if (s) for (const m of s.matchAll(/^([A-Za-z0-9][\w.-]*)\s*=\s*(?:"([^"]*)")?/gm)) deps.push({ name: m[1].toLowerCase(), version: m[2] && m[2] !== '*' ? cleanVer(m[2]) : undefined, dev, manifest: p, ecosystem: 'pypi' });
        }
      } else if (base === 'setup.py') {
        const sn = /\bname\s*=\s*["']([^"']+)["']/.exec(text);
        if (sn) ownNames.add(sn[1].toLowerCase().replace(/[-_.]+/g, '-'));
        const m = /install_requires\s*=\s*\[([\s\S]*?)\]/.exec(text);
        if (m) for (const d of m[1].matchAll(TOML_STR)) { const r = pyReq(d[2]); if (r) deps.push({ ...r, dev: false, manifest: p, ecosystem: 'pypi' }); }
      } else if (base === 'go.mod') {
        const block = text.match(/require\s*\(([\s\S]*?)\)/g)?.join('\n') ?? '';
        const single = [...text.matchAll(/^require\s+(\S+)\s+(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`).join('\n');
        for (const line of (block + '\n' + single).split('\n')) {
          const m = /^\s*([\w.\-/]+\.[\w.\-/]+)\s+(v[\w.\-+]+)(\s*\/\/\s*indirect)?/.exec(line.replace(/^require\s*\(/, ''));
          if (m) {
            deps.push({ name: m[1], version: m[2], dev: !!m[3], manifest: p, ecosystem: 'go' });
            locked.set(`go:${m[1]}`, m[2]);
          }
        }
      } else if (base === 'cargo.toml') {
        for (const [sec, dev] of [['dependencies', false], ['dev-dependencies', true], ['build-dependencies', true], ['workspace.dependencies', false]] as const) {
          const s = tomlSection(text, sec);
          if (s) for (const m of s.matchAll(/^([A-Za-z0-9][\w-]*)\s*=\s*(?:"([^"]*)"|\{[^}]*?version\s*=\s*"([^"]*)")?/gm)) deps.push({ name: m[1], version: cleanVer(m[2] ?? m[3]), dev, manifest: p, ecosystem: 'crates.io' });
        }
      } else if (base === 'pom.xml') {
        for (const m of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
          const g = /<groupId>([^<]+)<\/groupId>/.exec(m[1])?.[1];
          const a = /<artifactId>([^<]+)<\/artifactId>/.exec(m[1])?.[1];
          const v = /<version>([^<]+)<\/version>/.exec(m[1])?.[1];
          const scope = /<scope>([^<]+)<\/scope>/.exec(m[1])?.[1];
          if (g && a) deps.push({ name: `${g}:${a}`, version: v && !v.includes('$') ? v : undefined, dev: scope === 'test', manifest: p, ecosystem: 'maven' });
        }
      } else if (base === 'build.gradle' || base === 'build.gradle.kts') {
        for (const m of text.matchAll(/^\s*(implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|androidTestImplementation|kapt|annotationProcessor)\s*\(?\s*["']([^:"']+):([^:"']+)(?::([^"']+))?["']/gm)) {
          deps.push({ name: `${m[2]}:${m[3]}`, version: m[4], dev: /test/i.test(m[1]), manifest: p, ecosystem: 'maven' });
        }
      } else if (base === 'gemfile') {
        let group = false;
        for (const line of text.split('\n')) {
          if (/^\s*group\b.*:(test|development)/.test(line)) group = true;
          else if (/^\s*end\b/.test(line)) group = false;
          const m = /^\s*gem\s+["']([^"']+)["'](?:\s*,\s*["']([^"']+)["'])?/.exec(line);
          if (m) deps.push({ name: m[1], version: cleanVer(m[2]), dev: group || /group:\s*\[?:(test|development)/.test(line), manifest: p, ecosystem: 'rubygems' });
        }
      } else if (base === 'composer.json') {
        const j = parseJsonLoose<Record<string, Record<string, string>>>(text);
        for (const [sec, dev] of [['require', false], ['require-dev', true]] as const) for (const [n, v] of Object.entries(j?.[sec] ?? {})) if (n !== 'php' && !n.startsWith('ext-')) deps.push({ name: n, version: cleanVer(v), dev, manifest: p, ecosystem: 'composer' });
      } else if (base.endsWith('.csproj')) {
        for (const m of text.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?/g)) deps.push({ name: m[1], version: m[2], dev: /test/i.test(m[1]), manifest: p, ecosystem: 'nuget' });
      } else if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
        const j = parseJsonLoose<{ packages?: Record<string, { version?: string }>; dependencies?: Record<string, { version?: string }> }>(text);
        for (const [k, v] of Object.entries(j?.packages ?? {})) {
          const idx = k.lastIndexOf('node_modules/');
          if (idx >= 0 && v.version && k.indexOf('node_modules/', 0) === idx) locked.set(`npm:${k.slice(idx + 13)}`, v.version);
        }
        for (const [k, v] of Object.entries(j?.dependencies ?? {})) if (v.version && !locked.has(`npm:${k}`)) locked.set(`npm:${k}`, v.version);
      } else if (base === 'yarn.lock') {
        for (const m of text.matchAll(/^"?(@?[^@\s"]+)@[^\n]*:\n\s+version:?\s+"?([^"\n]+)"?/gm)) if (!locked.has(`npm:${m[1]}`)) locked.set(`npm:${m[1]}`, m[2]);
      } else if (base === 'pnpm-lock.yaml') {
        for (const m of text.matchAll(/^\s{2}'?\/?(@?[^@\s'(]+)@(\d[^:'(\s]*)/gm)) if (!locked.has(`npm:${m[1]}`)) locked.set(`npm:${m[1]}`, m[2]);
      } else if (base === 'poetry.lock' || base === 'cargo.lock' || base === 'uv.lock') {
        const eco = base === 'cargo.lock' ? 'crates.io' : 'pypi';
        for (const m of text.matchAll(/\[\[package\]\]\s*\nname\s*=\s*"([^"]+)"\s*\nversion\s*=\s*"([^"]+)"/g)) locked.set(`${eco}:${eco === 'pypi' ? m[1].toLowerCase() : m[1]}`, m[2]);
      } else if (base === 'pipfile.lock') {
        const j = parseJsonLoose<Record<string, Record<string, { version?: string }>>>(text);
        for (const sec of ['default', 'develop']) for (const [n, v] of Object.entries(j?.[sec] ?? {})) if (v.version) locked.set(`pypi:${n.toLowerCase()}`, v.version.replace(/^==/, ''));
      } else if (base === 'gemfile.lock') {
        for (const m of text.matchAll(/^ {4}([\w.-]+) \(([\d.]+[\w.-]*)\)$/gm)) locked.set(`rubygems:${m[1]}`, m[2]);
      } else if (base === 'composer.lock') {
        const j = parseJsonLoose<{ packages?: { name: string; version: string }[]; 'packages-dev'?: { name: string; version: string }[] }>(text);
        for (const pk of [...(j?.packages ?? []), ...(j?.['packages-dev'] ?? [])]) locked.set(`composer:${pk.name}`, pk.version.replace(/^v/, ''));
      }
    } catch {
      /* malformed manifest: skip */
    }
  }
  return { ownNames, deps, manifests, toolingText, locked, packageManagers: [...packageManagers].map(([name, evidence]) => ({ name, evidence })) };
}
