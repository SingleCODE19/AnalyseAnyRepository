import { builtinModules } from 'node:module';
import path from 'node:path/posix';
import type { ImportRef } from '../../../shared/types.ts';
import type { RawImport } from './parsers/types.ts';

export interface ResolveFile {
  id: number;
  path: string;
  parser?: string;
  imports: RawImport[];
  pkg?: string;
  declared?: string[];
  refs?: string[];
  selectors?: string[];
  isTest: boolean;
}

export interface ResolveContext {
  files: ResolveFile[];
  readText: (p: string) => string | null;
}

export interface ResolvedExternal {
  name: string;
  ecosystem: string;
}

const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

const PY_STDLIB = new Set(
  'abc aifc argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 calendar cgi cgitb cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg cProfile csv ctypes curses dataclasses datetime dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox marshal math mimetypes mmap modulefinder multiprocessing netrc numbers operator optparse os pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo __future__ _thread _typeshed __main__ nt posixpath ntpath sre_constants sre_parse _collections_abc _io msvcrt winsound annotationlib compression asynchat asyncore chunk crypt distutils imghdr imp mailcap msilib nis nntplib ossaudiodev smtpd sndhdr spwd xdrlib _ast _string _weakref _abc _socket _ssl _json _pickle _datetime _decimal _sqlite3 _hashlib _random _struct _operator _functools _signal _warnings _tracemalloc _contextvars _asyncio _bz2 _lzma _csv _ctypes _curses _locale _opcode _osx_support _posixsubprocess _sitebuiltins _stat _symtable _winapi'.split(' '),
);

const C_STD_HEADERS = /^<(assert|complex|ctype|errno|fenv|float|inttypes|iso646|limits|locale|math|setjmp|signal|stdalign|stdarg|stdatomic|stdbool|stddef|stdint|stdio|stdlib|stdnoreturn|string|tgmath|threads|time|uchar|wchar|wctype|unistd|pthread|fcntl|dirent|sys\/[\w/]+|netinet\/\w+|arpa\/\w+|windows|algorithm|any|array|atomic|bitset|cassert|cctype|cerrno|cfloat|chrono|cinttypes|climits|cmath|codecvt|complex|condition_variable|cstdarg|cstddef|cstdint|cstdio|cstdlib|cstring|ctime|deque|exception|filesystem|forward_list|fstream|functional|future|initializer_list|iomanip|ios|iosfwd|iostream|istream|iterator|limits|list|locale|map|memory|mutex|new|numeric|optional|ostream|queue|random|ratio|regex|set|shared_mutex|span|sstream|stack|stdexcept|streambuf|string|string_view|system_error|thread|tuple|type_traits|typeindex|typeinfo|unordered_map|unordered_set|utility|valarray|variant|vector|format|ranges|concepts|coroutine|bit|numbers|source_location|compare|version)(\.h)?>$/;

const JS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.vue', '.svelte', '.json'];

function stripJsonComments(text: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function parseJsonLoose<T = unknown>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(stripJsonComments(text)) as T;
  } catch {
    return null;
  }
}

export function packageNameOf(spec: string): string {
  if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/');
  return spec.split('/')[0];
}

interface TsConfigInfo {
  dir: string;
  baseUrl: string | null;
  paths: [RegExp, string[], string][];
}

export class Resolver {
  private byPath = new Map<string, number>();
  private byDir = new Map<string, number[]>();
  private byBase = new Map<string, number[]>();
  private allDirs = new Set<string>();
  private tsconfigs: TsConfigInfo[] = [];
  private workspaces = new Map<string, { dir: string; entry: string | null }>();
  private pyRoots: string[] = [''];
  private goModules: { dir: string; module: string }[] = [];
  private goRequires: string[] = [];
  private jvmClass = new Map<string, number[]>();
  private jvmPkg = new Map<string, number[]>();
  private nsFiles = new Map<string, number[]>();
  private psr4: [string, string][] = [];
  private rustCrates: { dir: string; name: string; root: string | null }[] = [];
  private includeDirs: string[] = [];
  private files: ResolveFile[];
  private readText: (p: string) => string | null;
  readonly externals = new Map<string, ResolvedExternal>();

  constructor(ctx: ResolveContext) {
    this.files = ctx.files;
    this.readText = ctx.readText;
    for (const f of ctx.files) {
      this.byPath.set(f.path, f.id);
      const dir = path.dirname(f.path);
      push(this.byDir, dir === '.' ? '' : dir, f.id);
      push(this.byBase, path.basename(f.path), f.id);
      for (let d = dir; d && d !== '.' && !this.allDirs.has(d); d = path.dirname(d)) this.allDirs.add(d);
    }
    this.loadJsConfig();
    this.loadPython();
    this.loadGo();
    this.loadJvmAndDotnet();
    this.loadPhp();
    this.loadRust();
    this.includeDirs = [...new Set(ctx.files.map((f) => f.path).filter((p) => /(^|\/)include\//.test(p)).map((p) => p.slice(0, p.indexOf('include/') + 'include'.length)))];
  }

  private dirOf(p: string) {
    const d = path.dirname(p);
    return d === '.' ? '' : d;
  }

  private exists(p: string): number | undefined {
    return this.byPath.get(p.replace(/^\.\//, ''));
  }

  /* ---------- JS / TS ---------- */

  private loadJsConfig() {
    for (const f of this.files) {
      const base = path.basename(f.path);
      if (/^(tsconfig.*|jsconfig)\.json$/.test(base)) {
        const info = this.readTsConfig(f.path, 0);
        if (info && (info.baseUrl != null || info.paths.length)) this.tsconfigs.push(info);
      } else if (base === 'package.json') {
        const pkg = parseJsonLoose<Record<string, unknown>>(this.readText(f.path));
        if (pkg && typeof pkg.name === 'string') {
          const dir = this.dirOf(f.path);
          let entry: string | null = null;
          for (const key of ['source', 'module', 'main', 'types']) {
            const v = pkg[key];
            if (typeof v === 'string') {
              const r = this.resolveJsPath(path.join(dir, v));
              if (r != null) {
                entry = this.files[r].path;
                break;
              }
            }
          }
          if (!entry) {
            const exp = pkg.exports as unknown;
            const dot = typeof exp === 'string' ? exp : exp && typeof exp === 'object' ? (exp as Record<string, unknown>)['.'] : null;
            const target = typeof dot === 'string' ? dot : dot && typeof dot === 'object' ? ((dot as Record<string, string>).import ?? (dot as Record<string, string>).default ?? (dot as Record<string, string>).require) : null;
            if (typeof target === 'string') {
              const r = this.resolveJsPath(path.join(dir, target));
              if (r != null) entry = this.files[r].path;
            }
          }
          for (const cand of ['src/index', 'index', 'lib/index']) {
            if (entry) break;
            const r = this.resolveJsPath(path.join(dir, cand));
            if (r != null) entry = this.files[r].path;
          }
          if (dir !== '' || this.files.filter((x) => path.basename(x.path) === 'package.json').length > 1) this.workspaces.set(pkg.name, { dir, entry });
        }
      }
    }
    this.tsconfigs.sort((a, b) => b.dir.length - a.dir.length);
  }

  private readTsConfig(p: string, depth: number): TsConfigInfo | null {
    const json = parseJsonLoose<{ extends?: string; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }>(this.readText(p));
    if (!json) return null;
    const dir = this.dirOf(p);
    let parent: TsConfigInfo | null = null;
    if (json.extends && depth < 3 && json.extends.startsWith('.')) {
      let ext = path.join(dir, json.extends);
      if (!ext.endsWith('.json')) ext += '.json';
      if (this.byPath.has(ext)) parent = this.readTsConfig(ext, depth + 1);
    }
    const co = json.compilerOptions ?? {};
    const baseUrl = co.baseUrl != null ? path.join(dir, co.baseUrl) : parent?.baseUrl ?? null;
    const paths: TsConfigInfo['paths'] = [];
    if (co.paths) {
      const base = baseUrl ?? dir;
      for (const [pattern, targets] of Object.entries(co.paths)) {
        const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '(.*)') + '$');
        paths.push([re, targets.map((t) => path.join(base, t)), pattern]);
      }
    } else if (parent) paths.push(...parent.paths);
    return { dir, baseUrl: baseUrl === '.' ? '' : baseUrl, paths };
  }

  private resolveJsPath(p: string): number | undefined {
    p = path.normalize(p).replace(/^\.\//, '').replace(/\/$/, '');
    if (p === '.') p = '';
    const direct = this.exists(p);
    if (direct != null && !this.isDirLike(p)) return direct;
    const m = /\.(js|jsx|mjs|cjs)$/.exec(p);
    if (m) {
      const stem = p.slice(0, -m[0].length);
      for (const e of m[1] === 'mjs' ? ['.mts', '.ts'] : m[1] === 'cjs' ? ['.cts', '.ts'] : ['.ts', '.tsx']) {
        const r = this.exists(stem + e);
        if (r != null) return r;
      }
    }
    for (const e of JS_EXTS) {
      const r = this.exists(p + e);
      if (r != null) return r;
    }
    for (const e of JS_EXTS) {
      const r = this.exists((p ? p + '/' : '') + 'index' + e);
      if (r != null) return r;
    }
    return direct;
  }

  private isDirLike(p: string) {
    return this.allDirs.has(p);
  }

  private resolveJs(f: ResolveFile, spec: string): Partial<ImportRef> {
    const clean = spec.split('?')[0].split('#')[0];
    if (clean.startsWith('.') || clean.startsWith('/')) {
      const base = clean.startsWith('/') ? clean.slice(1) : path.join(this.dirOf(f.path), clean);
      const r = this.resolveJsPath(base);
      return r != null ? { targets: [r], resolution: 'path' } : { unresolved: true };
    }
    if (NODE_BUILTINS.has(clean) || clean.startsWith('node:') || clean.startsWith('bun:')) return { builtin: true };
    if (/^(https?:|data:|virtual:|~icons\/|\$)/.test(clean)) return { builtin: true };
    const cfg = this.tsconfigs.find((c) => c.dir === '' || f.path.startsWith(c.dir + '/'));
    if (cfg) {
      for (const [re, targets] of cfg.paths) {
        const m = re.exec(clean);
        if (!m) continue;
        for (const t of targets) {
          const r = this.resolveJsPath(t.replace('*', m[1] ?? ''));
          if (r != null) return { targets: [r], resolution: 'alias' };
        }
      }
      if (cfg.baseUrl != null) {
        const r = this.resolveJsPath(path.join(cfg.baseUrl, clean));
        if (r != null) return { targets: [r], resolution: 'alias' };
      }
    }
    const pkgName = packageNameOf(clean);
    const ws = this.workspaces.get(pkgName);
    if (ws) {
      const sub = clean.slice(pkgName.length).replace(/^\//, '');
      if (!sub && ws.entry) return { targets: [this.byPath.get(ws.entry)!], resolution: 'workspace' };
      if (sub) {
        const r = this.resolveJsPath(path.join(ws.dir, sub)) ?? this.resolveJsPath(path.join(ws.dir, 'src', sub));
        if (r != null) return { targets: [r], resolution: 'workspace' };
      }
    }
    if (/^[@~#]\//.test(clean)) {
      const rest = clean.slice(2);
      const near = this.nearestDirWith(f.path, 'src');
      for (const cand of [path.join(near, 'src', rest), path.join(near, rest), path.join('src', rest), rest]) {
        const r = this.resolveJsPath(cand);
        if (r != null) return { targets: [r], resolution: 'heuristic' };
      }
      return { unresolved: true };
    }
    this.addExternal(pkgName, 'npm');
    return { external: pkgName };
  }

  private nearestDirWith(filePath: string, child: string): string {
    let d = this.dirOf(filePath);
    while (true) {
      if (this.allDirs.has(d ? `${d}/${child}` : child)) return d;
      if (!d) return '';
      d = this.dirOf(d);
    }
  }

  /* ---------- Python ---------- */

  private loadPython() {
    const initDirs = new Set(this.files.filter((f) => path.basename(f.path) === '__init__.py').map((f) => this.dirOf(f.path)));
    const roots = new Set<string>(['']);
    for (const d of initDirs) {
      const parent = this.dirOf(d);
      if (!initDirs.has(parent) || d === '') roots.add(parent);
    }
    for (const f of this.files) {
      const b = path.basename(f.path);
      if (b === 'setup.py' || b === 'pyproject.toml' || b === 'manage.py') roots.add(this.dirOf(f.path));
    }
    if (this.byDir.has('src')) roots.add('src');
    this.pyRoots = [...roots].sort((a, b) => b.length - a.length);
  }

  private pyModule(base: string, parts: string[]): number | undefined {
    const p = path.join(base, ...parts);
    return this.exists(p + '.py') ?? this.exists(p + '.pyi') ?? this.exists(path.join(p, '__init__.py'));
  }

  private resolvePython(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const spec = imp.spec;
    const dots = /^\.+/.exec(spec)?.[0].length ?? 0;
    const modParts = spec.slice(dots).split('.').filter(Boolean);
    const names = imp.names.filter((n) => n !== '*');
    const targets = new Set<number>();
    const tryBase = (base: string): boolean => {
      // from x import submodule
      let found = false;
      for (const n of names) {
        const r = this.pyModule(base, [...modParts, ...n.split('.')]);
        if (r != null) {
          targets.add(r);
          found = true;
        }
      }
      const r = this.pyModule(base, modParts);
      if (r != null && (!found || modParts.length)) {
        targets.add(r);
        found = true;
      }
      return found;
    };
    if (dots > 0) {
      let base = this.dirOf(f.path);
      for (let i = 1; i < dots; i++) base = this.dirOf(base);
      return tryBase(base) ? { targets: [...targets], resolution: 'path' } : { unresolved: true };
    }
    for (const root of this.pyRoots) {
      if (tryBase(root)) return { targets: [...targets], resolution: 'path' };
    }
    // same-directory implicit import (scripts run from their own folder)
    if (tryBase(this.dirOf(f.path))) return { targets: [...targets], resolution: 'heuristic' };
    const top = modParts[0];
    if (PY_STDLIB.has(top)) return { builtin: true };
    this.addExternal(top, 'pypi');
    return { external: top };
  }

  /* ---------- Go ---------- */

  private loadGo() {
    const reqs = new Set<string>();
    for (const f of this.files) {
      if (path.basename(f.path) !== 'go.mod') continue;
      const text = this.readText(f.path) ?? '';
      const m = /^module\s+(\S+)/m.exec(text);
      if (m) this.goModules.push({ dir: this.dirOf(f.path), module: m[1] });
      // Required module paths, so imports map to the exact module (".../v2", "golang.org/x/text", "cloud.google.com/go/storage").
      const blocks = text.match(/require\s*\(([\s\S]*?)\)/g)?.join('\n') ?? '';
      for (const line of (blocks + '\n' + [...text.matchAll(/^require\s+(\S+)\s+\S+/gm)].map((x) => x[1]).join('\n')).split('\n')) {
        const r = /^\s*(?:require\s*\(\s*)?([\w.\-~]+\.[\w.\-~]+(?:\/[\w.\-~]+)*)(?:\s|$)/.exec(line);
        if (r) reqs.add(r[1]);
      }
    }
    this.goModules.sort((a, b) => b.module.length - a.module.length);
    this.goRequires = [...reqs].sort((a, b) => b.length - a.length);
  }

  /** Module path of an external Go import: the longest required module that prefixes it, else a path-convention guess. */
  private goModuleOf(spec: string): string {
    const req = this.goRequires.find((r) => spec === r || spec.startsWith(r + '/'));
    if (req) return req;
    const parts = spec.split('/');
    let n = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'].includes(parts[0]) || (parts[0] === 'golang.org' && parts[1] === 'x') ? 3 : 2;
    n = Math.min(n, parts.length);
    if (/^v\d+$/.test(parts[n] ?? '')) n++;
    return parts.slice(0, n).join('/');
  }

  private resolveGo(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const spec = imp.spec;
    const mod = this.goModules.find((m) => spec === m.module || spec.startsWith(m.module + '/'));
    if (mod) {
      const dir = path.join(mod.dir, spec.slice(mod.module.length).replace(/^\//, '')).replace(/^\.$/, '');
      const pkgFiles = (this.byDir.get(dir) ?? []).filter((id) => this.files[id].path.endsWith('.go') && (!this.files[id].isTest || f.isTest));
      if (!pkgFiles.length) return { unresolved: true };
      const alias = imp.names[0];
      const wanted = new Set((f.selectors ?? []).filter((s) => s.startsWith(alias + '.')).map((s) => s.slice(alias.length + 1)));
      const targets = pkgFiles.filter((id) => (this.files[id].declared ?? []).some((d) => wanted.has(d)));
      if (targets.length) return { targets, resolution: 'symbol' };
      return { targets: [pkgFiles.find((id) => path.basename(this.files[id].path, '.go') === path.basename(dir)) ?? pkgFiles[0]], resolution: 'heuristic' };
    }
    if (!spec.split('/')[0].includes('.')) return { builtin: true };
    const name = this.goModuleOf(spec);
    this.addExternal(name, 'go');
    return { external: name };
  }

  /* ---------- JVM / .NET ---------- */

  private loadJvmAndDotnet() {
    for (const f of this.files) {
      if (!f.pkg || !f.declared) continue;
      if (f.parser === 'java' || f.parser === 'kotlin' || f.parser === 'scala') {
        push(this.jvmPkg, f.pkg, f.id);
        for (const d of f.declared) push(this.jvmClass, `${f.pkg}.${d}`, f.id);
      } else if (f.parser === 'csharp') {
        push(this.nsFiles, f.pkg, f.id);
      }
    }
  }

  private resolveJvm(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const spec = imp.spec.replace(/\.\*$/, '');
    if (imp.spec.endsWith('.*')) {
      const pkgFiles = this.jvmPkg.get(spec);
      if (pkgFiles) {
        const refs = new Set(f.refs ?? []);
        const t = pkgFiles.filter((id) => id !== f.id && (this.files[id].declared ?? []).some((d) => refs.has(d)));
        return t.length ? { targets: t, resolution: 'symbol' } : { targets: [], resolution: 'symbol' };
      }
      const cls = this.jvmClass.get(spec);
      if (cls) return { targets: cls, resolution: 'path' };
    } else {
      const parts = spec.split('.');
      for (let i = parts.length; i > 1; i--) {
        const cls = this.jvmClass.get(parts.slice(0, i).join('.'));
        if (cls) return { targets: cls, resolution: 'path' };
      }
    }
    if (/^(java|javax|jdk|sun|kotlin|kotlinx\.coroutines|scala|android)\b/.test(spec)) return { builtin: true };
    const internalPrefix = [...this.jvmPkg.keys()].some((p) => p.split('.').slice(0, 2).join('.') === spec.split('.').slice(0, 2).join('.'));
    if (internalPrefix) return { unresolved: true };
    const name = spec.split('.').slice(0, 2).join('.');
    this.addExternal(name, 'maven');
    return { external: name };
  }

  private resolveCsharp(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const files = this.nsFiles.get(imp.spec);
    if (files) {
      const refs = new Set(f.refs ?? []);
      const t = files.filter((id) => id !== f.id && (this.files[id].declared ?? []).some((d) => refs.has(d)));
      return { targets: t, resolution: 'symbol' };
    }
    if (/^(System|Microsoft)\b/.test(imp.spec)) return { builtin: true };
    if ([...this.nsFiles.keys()].some((k) => k.split('.')[0] === imp.spec.split('.')[0])) return { unresolved: true };
    const name = imp.spec.split('.').slice(0, 2).join('.');
    this.addExternal(name, 'nuget');
    return { external: name };
  }

  /* ---------- PHP ---------- */

  private loadPhp() {
    for (const f of this.files) {
      if (path.basename(f.path) !== 'composer.json') continue;
      const json = parseJsonLoose<{ autoload?: { 'psr-4'?: Record<string, string | string[]> }; 'autoload-dev'?: { 'psr-4'?: Record<string, string | string[]> } }>(this.readText(f.path));
      const dir = this.dirOf(f.path);
      for (const section of [json?.autoload?.['psr-4'], json?.['autoload-dev']?.['psr-4']]) {
        for (const [ns, d] of Object.entries(section ?? {})) for (const dd of Array.isArray(d) ? d : [d]) this.psr4.push([ns.replace(/\\+$/, ''), path.join(dir, dd)]);
      }
    }
  }

  private resolvePhp(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    if (imp.kind === 'include') {
      const r = this.exists(path.join(this.dirOf(f.path), imp.spec)) ?? this.exists(imp.spec.replace(/^\.?\//, ''));
      return r != null ? { targets: [r], resolution: 'path' } : { unresolved: true };
    }
    const spec = imp.spec.replace(/^\\/, '');
    for (const [ns, dir] of this.psr4) {
      if (spec === ns || spec.startsWith(ns + '\\')) {
        const rel = spec.slice(ns.length + 1).split('\\').join('/');
        const r = this.exists(path.join(dir, rel + '.php'));
        if (r != null) return { targets: [r], resolution: 'path' };
        return { unresolved: true };
      }
    }
    const parts = spec.split('\\');
    const cls = parts.pop()!;
    const ns = parts.join('\\');
    const t = this.files.filter((x) => x.parser === 'php' && x.pkg === ns && (x.declared ?? []).includes(cls)).map((x) => x.id);
    if (t.length) return { targets: t, resolution: 'symbol' };
    const name = parts[0] ?? spec;
    this.addExternal(name.toLowerCase(), 'composer');
    return { external: name.toLowerCase() };
  }

  /* ---------- Rust ---------- */

  private loadRust() {
    for (const f of this.files) {
      if (path.basename(f.path) !== 'Cargo.toml') continue;
      const text = this.readText(f.path) ?? '';
      const m = /\[package\][^[]*?name\s*=\s*"([^"]+)"/s.exec(text);
      const dir = this.dirOf(f.path);
      const root = [path.join(dir, 'src/lib.rs'), path.join(dir, 'src/main.rs')].find((p) => this.byPath.has(p)) ?? null;
      if (m || root) this.rustCrates.push({ dir, name: (m?.[1] ?? path.basename(dir)).replace(/-/g, '_'), root });
    }
    this.rustCrates.sort((a, b) => b.dir.length - a.dir.length);
  }

  /** Directory holding the child modules of a Rust source file. */
  private rustModDir(filePath: string): string {
    const base = path.basename(filePath);
    const dir = this.dirOf(filePath);
    if (base === 'mod.rs' || base === 'lib.rs' || base === 'main.rs') return dir;
    return path.join(dir, base.replace(/\.rs$/, ''));
  }

  private rustFind(dir: string, segs: string[]): number | undefined {
    for (let i = segs.length; i >= 1; i--) {
      const p = path.join(dir, ...segs.slice(0, i));
      const r = this.exists(p + '.rs') ?? this.exists(path.join(p, 'mod.rs'));
      if (r != null) return r;
    }
    return undefined;
  }

  private resolveRust(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    if (imp.kind === 'mod') {
      const d = this.rustModDir(f.path);
      const r = this.exists(path.join(d, imp.spec + '.rs')) ?? this.exists(path.join(d, imp.spec, 'mod.rs'));
      return r != null ? { targets: [r], resolution: 'path' } : { unresolved: true };
    }
    const segs = imp.spec.split('::').filter(Boolean);
    const crate = this.rustCrates.find((c) => c.dir === '' || f.path.startsWith(c.dir + '/'));
    const first = segs[0];
    if (first === 'crate' && crate) {
      const r = this.rustFind(path.join(crate.dir, 'src'), segs.slice(1));
      return r != null ? { targets: [r], resolution: 'path' } : crate.root ? { targets: [this.byPath.get(crate.root)!], resolution: 'heuristic' } : { unresolved: true };
    }
    if (first === 'self' || first === 'super') {
      let dir = this.rustModDir(f.path);
      let i = 0;
      while (segs[i] === 'super') {
        dir = this.dirOf(dir);
        i++;
      }
      if (segs[i] === 'self') i++;
      const r = this.rustFind(dir, segs.slice(i));
      return r != null ? { targets: [r], resolution: 'path' } : { unresolved: true };
    }
    if (first === 'std' || first === 'core' || first === 'alloc') return { builtin: true };
    const sibling = this.rustCrates.find((c) => c.name === first);
    if (sibling) {
      const r = this.rustFind(path.join(sibling.dir, 'src'), segs.slice(1)) ?? (sibling.root ? this.byPath.get(sibling.root) : undefined);
      if (r != null) return { targets: [r], resolution: 'workspace' };
    }
    // `use foo::bar` where foo is a top-level module of the current crate (2015 edition paths)
    if (crate) {
      const r = this.rustFind(path.join(crate.dir, 'src'), segs);
      if (r != null && this.exists(path.join(crate.dir, 'src', first + '.rs')) != null) return { targets: [r], resolution: 'path' };
    }
    this.addExternal(first.replace(/_/g, '-'), 'crates.io');
    return { external: first.replace(/_/g, '-') };
  }

  /* ---------- C / C++ ---------- */

  private resolveC(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const system = imp.spec.startsWith('<');
    const spec = imp.spec.replace(/^<|>$/g, '');
    if (!system) {
      const r = this.exists(path.join(this.dirOf(f.path), spec));
      if (r != null) return { targets: [r], resolution: 'path' };
    }
    for (const d of [...this.includeDirs, '', 'src', 'lib']) {
      const r = this.exists(path.join(d, spec));
      if (r != null) return { targets: [r], resolution: 'path' };
    }
    const byBase = this.byBase.get(path.basename(spec));
    if (byBase && byBase.length === 1 && this.files[byBase[0]].path.endsWith(spec)) return { targets: byBase, resolution: 'heuristic' };
    if (system || C_STD_HEADERS.test(`<${spec}>`)) {
      if (C_STD_HEADERS.test(`<${spec}>`)) return { builtin: true };
      const name = spec.split('/')[0].replace(/\.h(pp)?$/, '');
      this.addExternal(name, 'system');
      return { external: name };
    }
    return { unresolved: true };
  }

  /* ---------- Ruby ---------- */

  private resolveRuby(f: ResolveFile, imp: RawImport): Partial<ImportRef> {
    const spec = imp.spec.replace(/\.rb$/, '');
    if (spec.startsWith('.')) {
      const r = this.exists(path.join(this.dirOf(f.path), spec) + '.rb');
      return r != null ? { targets: [r], resolution: 'path' } : { unresolved: true };
    }
    for (const base of ['lib', '', 'app', 'config']) {
      const r = this.exists(path.join(base, spec) + '.rb');
      if (r != null) return { targets: [r], resolution: 'path' };
    }
    const name = spec.split('/')[0];
    if (/^(json|set|yaml|csv|time|date|net|uri|open-uri|securerandom|digest|fileutils|pathname|logger|erb|optparse|ostruct|tempfile|benchmark|socket|openssl|base64|zlib|stringio|forwardable|singleton|English|pp|irb|webrick|rbconfig|bigdecimal|io)$/.test(name)) return { builtin: true };
    this.addExternal(name, 'rubygems');
    return { external: name };
  }

  private addExternal(name: string, ecosystem: string) {
    if (!name) return;
    const key = `${ecosystem}:${name}`;
    if (!this.externals.has(key)) this.externals.set(key, { name, ecosystem });
  }

  resolveImport(f: ResolveFile, imp: RawImport): ImportRef {
    let r: Partial<ImportRef> = {};
    switch (f.parser) {
      case 'typescript':
        r = this.resolveJs(f, imp.spec);
        break;
      case 'python':
        r = this.resolvePython(f, imp);
        break;
      case 'go':
        r = this.resolveGo(f, imp);
        break;
      case 'java':
      case 'kotlin':
      case 'scala':
        r = this.resolveJvm(f, imp);
        break;
      case 'csharp':
        r = this.resolveCsharp(f, imp);
        break;
      case 'php':
        r = this.resolvePhp(f, imp);
        break;
      case 'rust':
        r = this.resolveRust(f, imp);
        break;
      case 'c':
      case 'cpp':
        r = this.resolveC(f, imp);
        break;
      case 'ruby':
        r = this.resolveRuby(f, imp);
        break;
      case 'swift':
        r = { external: imp.spec.split('.')[0] };
        if (/^(Foundation|UIKit|SwiftUI|Combine|XCTest|AppKit|Darwin|Dispatch|os|CoreData|CoreGraphics|MapKit|AVFoundation)$/.test(imp.spec)) r = { builtin: true };
        else this.addExternal(imp.spec.split('.')[0], 'swiftpm');
        break;
    }
    const targets = r.targets?.filter((t) => t !== f.id);
    return { ...imp, ...r, targets: targets && targets.length ? targets : undefined } as ImportRef;
  }

  /**
   * Name-based references that need no import statement: same-package types (Java/Kotlin/Scala/C#/Go/PHP)
   * and autoloaded constants (Ruby) / module-wide types (Swift). Returns synthetic ImportRefs of kind 'symbol'.
   */
  symbolRefs(f: ResolveFile, importedTargets: Set<number>): ImportRef[] {
    if (!f.refs || !f.refs.length) return [];
    let candidates: number[] = [];
    if (f.parser === 'java' || f.parser === 'kotlin' || f.parser === 'scala') candidates = f.pkg ? this.jvmPkg.get(f.pkg) ?? [] : [];
    else if (f.parser === 'csharp') {
      if (f.pkg) {
        const parts = f.pkg.split('.');
        for (let i = parts.length; i >= 1; i--) candidates.push(...(this.nsFiles.get(parts.slice(0, i).join('.')) ?? []));
      }
    } else if (f.parser === 'go') candidates = (this.byDir.get(this.dirOf(f.path)) ?? []).filter((id) => this.files[id].parser === 'go' && this.files[id].pkg === f.pkg);
    else if (f.parser === 'php') candidates = this.files.filter((x) => x.parser === 'php' && x.pkg === f.pkg).map((x) => x.id);
    else if (f.parser === 'ruby' || f.parser === 'swift') candidates = this.symbolGlobal(f.parser);
    else return [];
    const refs = new Set(f.refs);
    const byName = new Map<string, number[]>();
    for (const id of candidates) {
      if (id === f.id || importedTargets.has(id)) continue;
      for (const d of this.files[id].declared ?? []) {
        if (!refs.has(d) || d.length < 2) continue;
        push(byName, d, id);
      }
    }
    const out = new Map<number, string[]>();
    for (const [name, ids] of byName) {
      const uniq = [...new Set(ids)];
      if (uniq.length > 2) continue; // ambiguous name
      for (const id of uniq) push(out, id, name);
    }
    return [...out].map(([target, names]) => ({ spec: names.slice(0, 6).join(', '), line: 0, kind: 'symbol', names, targets: [target], resolution: 'symbol' }) as ImportRef);
  }

  private globalCache = new Map<string, number[]>();
  private symbolGlobal(parser: string): number[] {
    let c = this.globalCache.get(parser);
    if (!c) {
      c = this.files.filter((x) => x.parser === parser).map((x) => x.id);
      this.globalCache.set(parser, c);
    }
    return c;
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}
