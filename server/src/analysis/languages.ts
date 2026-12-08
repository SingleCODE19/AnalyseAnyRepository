import type { FileCategory, LanguageType } from '../../../shared/types.ts';

export type CommentStyle = 'c' | 'hash' | 'sql' | 'lua' | 'html' | 'haskell' | 'css' | 'none' | 'php' | 'ruby' | 'python' | 'vue' | 'erlang' | 'lisp' | 'powershell' | 'ini';

export interface LanguageDef {
  name: string;
  type: LanguageType;
  color: string;
  comments: CommentStyle;
  /** Parser used for structural (AST) analysis. */
  parser?: 'typescript' | 'python' | 'go' | 'java' | 'kotlin' | 'rust' | 'ruby' | 'php' | 'csharp' | 'c' | 'cpp' | 'swift' | 'scala';
}

const L = (name: string, type: LanguageType, color: string, comments: CommentStyle, parser?: LanguageDef['parser']): LanguageDef => ({ name, type, color, comments, parser });

export const LANGUAGES: Record<string, LanguageDef> = {
  TypeScript: L('TypeScript', 'programming', '#3178c6', 'c', 'typescript'),
  TSX: L('TSX', 'programming', '#4f8fd8', 'c', 'typescript'),
  JavaScript: L('JavaScript', 'programming', '#e8d44d', 'c', 'typescript'),
  JSX: L('JSX', 'programming', '#d9c55a', 'c', 'typescript'),
  Vue: L('Vue', 'programming', '#41b883', 'vue', 'typescript'),
  Svelte: L('Svelte', 'programming', '#ff5a1f', 'vue', 'typescript'),
  Astro: L('Astro', 'programming', '#ff7e33', 'vue'),
  Python: L('Python', 'programming', '#4b8bbe', 'python', 'python'),
  Go: L('Go', 'programming', '#00add8', 'c', 'go'),
  Java: L('Java', 'programming', '#c47f2c', 'c', 'java'),
  Kotlin: L('Kotlin', 'programming', '#a97bff', 'c', 'kotlin'),
  Rust: L('Rust', 'programming', '#dea584', 'c', 'rust'),
  Ruby: L('Ruby', 'programming', '#cc342d', 'ruby', 'ruby'),
  PHP: L('PHP', 'programming', '#7a86b8', 'php', 'php'),
  'C#': L('C#', 'programming', '#68b04d', 'c', 'csharp'),
  C: L('C', 'programming', '#a8b9cc', 'c', 'c'),
  'C++': L('C++', 'programming', '#f34b7d', 'c', 'cpp'),
  'Objective-C': L('Objective-C', 'programming', '#438eff', 'c'),
  Swift: L('Swift', 'programming', '#f05138', 'c', 'swift'),
  Scala: L('Scala', 'programming', '#dc322f', 'c', 'scala'),
  Dart: L('Dart', 'programming', '#00b4ab', 'c'),
  Elixir: L('Elixir', 'programming', '#9a6fb0', 'hash'),
  Erlang: L('Erlang', 'programming', '#b83998', 'erlang'),
  Haskell: L('Haskell', 'programming', '#8d79c0', 'haskell'),
  Lua: L('Lua', 'programming', '#6f7bd9', 'lua'),
  Perl: L('Perl', 'programming', '#3f8eb8', 'hash'),
  R: L('R', 'programming', '#3d7fd1', 'hash'),
  Julia: L('Julia', 'programming', '#a270ba', 'hash'),
  Groovy: L('Groovy', 'programming', '#5b9bb3', 'c'),
  Clojure: L('Clojure', 'programming', '#db5855', 'lisp'),
  'F#': L('F#', 'programming', '#b845fc', 'c'),
  OCaml: L('OCaml', 'programming', '#ef7a08', 'none'),
  Zig: L('Zig', 'programming', '#ec915c', 'c'),
  Nim: L('Nim', 'programming', '#ffc200', 'hash'),
  Solidity: L('Solidity', 'programming', '#8a9fb5', 'c'),
  Shell: L('Shell', 'programming', '#89e051', 'hash'),
  PowerShell: L('PowerShell', 'programming', '#5391fe', 'powershell'),
  Batchfile: L('Batchfile', 'programming', '#c1f12e', 'none'),
  SQL: L('SQL', 'data', '#e38c00', 'sql'),
  HTML: L('HTML', 'markup', '#e34c26', 'html'),
  XML: L('XML', 'data', '#7f8c99', 'html'),
  CSS: L('CSS', 'markup', '#7b5fbf', 'css'),
  SCSS: L('SCSS', 'markup', '#c6538c', 'c'),
  Less: L('Less', 'markup', '#3e6aa8', 'c'),
  Handlebars: L('Handlebars', 'markup', '#f7931e', 'html'),
  Markdown: L('Markdown', 'prose', '#5f87c4', 'none'),
  reStructuredText: L('reStructuredText', 'prose', '#a1a7b0', 'none'),
  Text: L('Text', 'prose', '#9aa3ad', 'none'),
  JSON: L('JSON', 'data', '#8f99a3', 'none'),
  JSON5: L('JSON5', 'data', '#8f99a3', 'c'),
  YAML: L('YAML', 'data', '#b5525a', 'hash'),
  TOML: L('TOML', 'data', '#9c4221', 'hash'),
  INI: L('INI', 'data', '#d1dbe0', 'ini'),
  CSV: L('CSV', 'data', '#5a9e5a', 'none'),
  GraphQL: L('GraphQL', 'data', '#e10098', 'hash'),
  Protobuf: L('Protocol Buffers', 'data', '#7a8899', 'c'),
  Prisma: L('Prisma', 'data', '#5a67d8', 'c'),
  Dockerfile: L('Dockerfile', 'programming', '#4c8eda', 'hash'),
  Makefile: L('Makefile', 'programming', '#6d8a2d', 'hash'),
  CMake: L('CMake', 'programming', '#3d8fd1', 'hash'),
  HCL: L('HCL', 'programming', '#844fba', 'hash'),
  Nix: L('Nix', 'programming', '#7e7eff', 'hash'),
  Gradle: L('Gradle', 'programming', '#4a9d9a', 'c'),
  Other: L('Other', 'other', '#6b7480', 'none'),
};

const EXT: Record<string, string> = {
  ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', tsx: 'TSX',
  js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JSX',
  vue: 'Vue', svelte: 'Svelte', astro: 'Astro',
  py: 'Python', pyi: 'Python', pyw: 'Python',
  go: 'Go', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', rs: 'Rust',
  rb: 'Ruby', rake: 'Ruby', gemspec: 'Ruby', php: 'PHP', phtml: 'PHP',
  cs: 'C#', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', cxx: 'C++', hpp: 'C++', hh: 'C++', hxx: 'C++', ino: 'C++',
  m: 'Objective-C', mm: 'Objective-C', swift: 'Swift', scala: 'Scala', sc: 'Scala', dart: 'Dart',
  ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', hrl: 'Erlang', hs: 'Haskell', lua: 'Lua',
  pl: 'Perl', pm: 'Perl', r: 'R', jl: 'Julia', groovy: 'Groovy', clj: 'Clojure', cljs: 'Clojure', cljc: 'Clojure',
  fs: 'F#', fsx: 'F#', ml: 'OCaml', mli: 'OCaml', zig: 'Zig', nim: 'Nim', sol: 'Solidity',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', fish: 'Shell', ps1: 'PowerShell', psm1: 'PowerShell', bat: 'Batchfile', cmd: 'Batchfile',
  sql: 'SQL', html: 'HTML', htm: 'HTML', xhtml: 'HTML', xml: 'XML', xsd: 'XML', svg: 'XML', plist: 'XML', csproj: 'XML', fsproj: 'XML', vbproj: 'XML',
  css: 'CSS', scss: 'SCSS', sass: 'SCSS', less: 'Less', hbs: 'Handlebars', handlebars: 'Handlebars', ejs: 'HTML', njk: 'HTML', jinja: 'HTML', j2: 'HTML',
  md: 'Markdown', mdx: 'Markdown', markdown: 'Markdown', rst: 'reStructuredText', txt: 'Text', adoc: 'Text',
  json: 'JSON', jsonc: 'JSON5', json5: 'JSON5', yml: 'YAML', yaml: 'YAML', toml: 'TOML', ini: 'INI', cfg: 'INI', conf: 'INI', properties: 'INI',
  csv: 'CSV', tsv: 'CSV', graphql: 'GraphQL', gql: 'GraphQL', proto: 'Protobuf', prisma: 'Prisma',
  dockerfile: 'Dockerfile', mk: 'Makefile', cmake: 'CMake', tf: 'HCL', tfvars: 'HCL', hcl: 'HCL', nix: 'Nix', gradle: 'Gradle',
};

const FILENAMES: Record<string, string> = {
  dockerfile: 'Dockerfile', containerfile: 'Dockerfile', makefile: 'Makefile', gnumakefile: 'Makefile', 'cmakelists.txt': 'CMake',
  rakefile: 'Ruby', gemfile: 'Ruby', podfile: 'Ruby', vagrantfile: 'Ruby', procfile: 'YAML', jenkinsfile: 'Groovy',
  '.bashrc': 'Shell', '.zshrc': 'Shell', '.profile': 'Shell', '.env': 'INI', '.editorconfig': 'INI', '.gitignore': 'Text',
  '.npmrc': 'INI', '.babelrc': 'JSON', '.eslintrc': 'JSON', '.prettierrc': 'JSON', 'build.gradle': 'Gradle', 'build.gradle.kts': 'Kotlin',
};

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'avif', 'tif', 'tiff', 'psd', 'icns', 'heic',
  'mp3', 'mp4', 'wav', 'ogg', 'flac', 'mov', 'avi', 'webm', 'mkv', 'm4a',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war', 'ear', 'whl', 'egg',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt',
  'exe', 'dll', 'so', 'dylib', 'a', 'o', 'obj', 'lib', 'bin', 'class', 'pyc', 'pyo', 'wasm', 'node',
  'db', 'sqlite', 'sqlite3', 'mdb', 'parquet', 'avro', 'pkl', 'pickle', 'npy', 'npz', 'h5', 'onnx', 'pt', 'ckpt',
  'keystore', 'jks', 'p12', 'pfx', 'der',
]);

export function languageFor(path: string, firstLine?: string): LanguageDef {
  const base = path.split('/').pop()!.toLowerCase();
  if (FILENAMES[base]) return LANGUAGES[FILENAMES[base]];
  if (base.startsWith('dockerfile') || base.endsWith('.dockerfile')) return LANGUAGES.Dockerfile;
  if (base.startsWith('.env')) return LANGUAGES.INI;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (ext && EXT[ext]) return LANGUAGES[EXT[ext]];
  if (firstLine?.startsWith('#!')) {
    if (/\b(node|deno|bun)\b/.test(firstLine)) return LANGUAGES.JavaScript;
    if (/python/.test(firstLine)) return LANGUAGES.Python;
    if (/\b(ba|z|k)?sh\b/.test(firstLine)) return LANGUAGES.Shell;
    if (/ruby/.test(firstLine)) return LANGUAGES.Ruby;
    if (/perl/.test(firstLine)) return LANGUAGES.Perl;
  }
  return LANGUAGES.Other;
}

export function isBinaryExt(path: string): boolean {
  const base = path.toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 && BINARY_EXT.has(base.slice(dot + 1));
}

export function extOf(path: string): string {
  const base = path.split('/').pop()!;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

const TEST_PATTERNS = [
  /(^|\/)(__tests__|__test__|tests?|spec|specs|e2e|cypress|playwright|testing|integration[-_]tests?)\//i,
  /\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(py|go|rb|exs|dart)$/i,
  /_spec\.rb$/i,
  /(^|\/)src\/test\//i,
  /Tests?\.(java|kt|cs|scala|swift|php)$/,
  /(^|\/)[^/]*Spec\.(scala|groovy|kt)$/,
  /(^|\/)conftest\.py$/i,
];

const LOCK_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'npm-shrinkwrap.json', 'poetry.lock', 'pipfile.lock', 'uv.lock', 'pdm.lock',
  'cargo.lock', 'go.sum', 'gemfile.lock', 'composer.lock', 'packages.lock.json', 'pubspec.lock', 'mix.lock', 'flake.lock', 'gradle.lockfile', 'podfile.lock',
]);

const CONFIG_NAMES = /^(package\.json|tsconfig.*\.json|jsconfig\.json|\.?babel\.config\.[cm]?js|\.babelrc.*|\.eslintrc.*|eslint\.config\.[cm]?[jt]s|\.prettierrc.*|prettier\.config\.[cm]?js|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s|webpack\..*\.?js|webpack\.config\.[cm]?[jt]s|rollup\.config\.[cm]?[jt]s|next\.config\.[cm]?[jt]s|nuxt\.config\.[jt]s|svelte\.config\.js|astro\.config\.mjs|tailwind\.config\.[cm]?[jt]s|postcss\.config\.[cm]?js|jest\.config\.[cm]?[jt]s|karma\.conf\.js|playwright\.config\.[jt]s|cypress\.config\.[jt]s|angular\.json|nest-cli\.json|nodemon\.json|turbo\.json|nx\.json|lerna\.json|pnpm-workspace\.yaml|\.npmrc|\.nvmrc|\.node-version|\.editorconfig|\.gitattributes|\.gitignore|\.dockerignore|requirements.*\.txt|pyproject\.toml|setup\.cfg|setup\.py|tox\.ini|pytest\.ini|mypy\.ini|\.flake8|pipfile|manage\.py|go\.mod|cargo\.toml|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|gemfile|\.rubocop\.yml|composer\.json|phpunit\.xml(\.dist)?|.*\.csproj|.*\.sln|global\.json|appsettings.*\.json|docker-compose.*\.ya?ml|compose\.ya?ml|\.env.*|config\.ya?ml|.*\.config\.[cm]?[jt]s|vercel\.json|netlify\.toml|fly\.toml|app\.yaml|serverless\.ya?ml|firebase\.json|renovate\.json|\.pre-commit-config\.yaml|codecov\.ya?ml|sonar-project\.properties|mkdocs\.yml|\.releaserc.*|biome\.json|deno\.jsonc?)$/i;

const BUILD_NAMES = /^(dockerfile.*|containerfile|makefile|gnumakefile|cmakelists\.txt|.*\.cmake|jenkinsfile|procfile|vagrantfile|.*\.mk|build\.sh|.*\.dockerfile)$/i;

export function categorize(path: string, lang: LanguageDef, binary: boolean): FileCategory {
  const lower = path.toLowerCase();
  const base = lower.split('/').pop()!;
  if (LOCK_FILES.has(base)) return 'lock';
  if (binary) return 'asset';
  if (/(^|\/)\.github\/workflows\//.test(lower) || /(^|\/)\.gitlab-ci\.ya?ml$/.test(lower) || /(^|\/)\.circleci\//.test(lower) || base === 'azure-pipelines.yml' || base === '.travis.yml') return 'build';
  if (BUILD_NAMES.test(base)) return 'build';
  if (lang.type === 'programming' && TEST_PATTERNS.some((r) => r.test(path))) return 'test';
  if (CONFIG_NAMES.test(base)) return 'config';
  if (lang.type === 'prose') return 'docs';
  if (lang.name === 'CSS' || lang.name === 'SCSS' || lang.name === 'Less') return 'style';
  if (lang.name === 'HTML' || lang.name === 'Handlebars') return 'markup';
  if (lang.type === 'data') {
    if (/(^|\/)(config|conf|settings|\.config)\//.test(lower) || /\.(ya?ml|toml|ini|properties|cfg|conf)$/.test(base)) return 'config';
    return 'data';
  }
  if (lang.type === 'programming') return 'source';
  return 'other';
}

export function isTestPath(path: string): boolean {
  return TEST_PATTERNS.some((r) => r.test(path));
}
