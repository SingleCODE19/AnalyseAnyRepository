/**
 * Shared data contract between the analysis engine, the HTTP API and the web client.
 * Everything here is plain JSON-serialisable data.
 *
 * Conventions:
 *  - File and folder references are numeric indices into `files` / `folders`.
 *  - Lines are 1-based.
 *  - A metric that could not be computed is `null` (never a fabricated default).
 */

export const ENGINE_VERSION = '1.0.0';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** confirmed = derived from the AST / exact evidence; heuristic = a possibility that needs human review. */
export type Confidence = 'confirmed' | 'heuristic';

export type FindingCategory =
  | 'security'
  | 'quality'
  | 'complexity'
  | 'duplication'
  | 'dependency'
  | 'testing'
  | 'architecture'
  | 'todo';

export interface Finding {
  id: string;
  rule: string;
  category: FindingCategory;
  severity: Severity;
  confidence: Confidence;
  title: string;
  message: string;
  file?: number;
  /** Folder-level findings (e.g. naming consistency) reference a folder instead of a file. */
  folder?: number;
  line?: number;
  endLine?: number;
  symbol?: string;
  suggestion?: string;
  /** Redacted evidence snippet; secrets are never included verbatim. */
  evidence?: string;
  related?: { file: number; line?: number; endLine?: number }[];
}

export type SymbolKind =
  | 'function'
  | 'method'
  | 'constructor'
  | 'class'
  | 'interface'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'type'
  | 'component'
  | 'module'
  | 'object';

export interface SymbolInfo {
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  /** Physical line span (endLine - startLine + 1). */
  lines: number;
  parent?: string;
  exported?: boolean;
  async?: boolean;
  params?: number;
  /** Cyclomatic complexity (functions only). */
  complexity?: number;
  /** Deepest nesting of control-flow blocks (functions only). */
  maxNesting?: number;
  /** Maintainability index 0-100 of the function body (Halstead volume, complexity, lines). */
  maintainability?: number;
  /** Number of methods (classes only). */
  methods?: number;
  /** Number of fields/properties (classes only). */
  fields?: number;
  isTest?: boolean;
}

export type ImportKind = 'static' | 'dynamic' | 'require' | 'reexport' | 'include' | 'use' | 'mod' | 'symbol';

export interface ImportRef {
  /** Raw specifier as written in source (module path, package, header, namespace...). */
  spec: string;
  line: number;
  kind: ImportKind;
  /** Imported binding names ('default', '*', or identifiers). */
  names: string[];
  typeOnly?: boolean;
  /** Resolved internal file targets. */
  targets?: number[];
  /** External package name when the import refers to a third-party package. */
  external?: string;
  builtin?: boolean;
  /** True when it looks internal (relative path) but could not be resolved. */
  unresolved?: boolean;
  /** How the target was resolved: exact path, configured alias, or name-based heuristic. */
  resolution?: 'path' | 'alias' | 'workspace' | 'package' | 'symbol' | 'heuristic';
}

export type FileCategory =
  | 'source'
  | 'test'
  | 'config'
  | 'docs'
  | 'style'
  | 'markup'
  | 'data'
  | 'build'
  | 'lock'
  | 'asset'
  | 'other';

export type LanguageType = 'programming' | 'markup' | 'data' | 'prose' | 'other';

export interface LineCounts {
  total: number;
  code: number;
  comment: number;
  blank: number;
}

export interface FileComplexity {
  /** Sum of cyclomatic complexity over functions (+1 per file for top-level code paths). */
  total: number;
  max: number;
  avg: number;
  functions: number;
  maxNesting: number;
  /** Maintainability index 0-100 (SEI formula, normalised), from AST token Halstead volume. */
  maintainability: number | null;
  halsteadVolume: number | null;
}

export interface FileGit {
  commits: number;
  authors: number;
  added: number;
  deleted: number;
  firstCommit: string;
  lastCommit: string;
  topAuthor: string;
  topAuthorShare: number;
  /** Commits in the 90 days before the newest analysed commit. */
  recentCommits: number;
}

export interface FileRecord {
  id: number;
  path: string;
  name: string;
  ext: string;
  folder: number;
  language: string;
  languageType: LanguageType;
  category: FileCategory;
  size: number;
  binary: boolean;
  generated: boolean;
  lines: LineCounts;
  /** 'ast' = parsed with a real parser; 'lexical' = line counts and pattern scans only; 'none' = skipped. */
  parsed: 'ast' | 'lexical' | 'none';
  parseNote?: string;
  symbols: SymbolInfo[];
  imports: ImportRef[];
  exports: string[];
  complexity: FileComplexity | null;
  layer: string;
  module: string;
  entry?: string;
  /** Files that (likely) test this file. */
  testedBy: number[];
  /** direct = a test imports or is named after this file; indirect = reachable from a test through imports (max 3 hops). */
  testLink: 'direct' | 'indirect' | null;
  /** For test files: the files they exercise. */
  tests: number[];
  testCases: number;
  fanIn: number;
  fanOut: number;
  todos: number;
  duplicatedLines: number;
  git: FileGit | null;
  findingCounts: Record<Severity, number>;
  /** 0 (poor) - 100 (healthy), derived from complexity, findings, duplication, size. */
  health: number | null;
}

export interface FolderRecord {
  id: number;
  path: string;
  name: string;
  parent: number | null;
  depth: number;
  children: number[];
  files: number[];
  /** Aggregates over the whole subtree. */
  totalFiles: number;
  totalLines: number;
  codeLines: number;
  layer: string;
}

export interface DependencyEdge {
  source: number;
  target: number;
  kinds: ImportKind[];
  /** Number of import statements creating this edge. */
  weight: number;
  typeOnly: boolean;
  lines: number[];
  inCycle: boolean;
}

export interface ExternalDependency {
  name: string;
  ecosystem: string;
  declared: boolean;
  declaredIn: string[];
  version?: string;
  dev: boolean;
  importedBy: number[];
  /** Number of import statements. */
  importCount: number;
  usage: 'used' | 'unused-heuristic' | 'implicit' | 'undeclared';
  vulnerabilities?: Vulnerability[];
}

export interface Vulnerability {
  id: string;
  summary: string;
  severity: Severity;
  aliases: string[];
  fixedIn?: string;
}

export interface Cycle {
  id: number;
  files: number[];
  /** Concrete loop path a -> b -> ... -> a, with import lines. */
  path: { from: number; to: number; line: number }[];
}

export interface StackItem {
  name: string;
  kind:
    | 'framework'
    | 'library'
    | 'orm'
    | 'database'
    | 'test'
    | 'build'
    | 'lint'
    | 'state'
    | 'auth'
    | 'runtime'
    | 'ci'
    | 'container'
    | 'cloud'
    | 'package-manager'
    | 'api'
    | 'styling';
  evidence: string;
  file?: number;
}

export interface Endpoint {
  method: string;
  path: string;
  file: number;
  line: number;
  framework: string;
  handler?: string;
  confidence: Confidence;
}

export interface EntryPoint {
  file: number;
  reason: string;
  kind: 'main' | 'server' | 'cli' | 'web' | 'worker' | 'container' | 'script';
}

export interface ArchitectureModule {
  id: string;
  name: string;
  path: string;
  folder: number | null;
  layer: string;
  files: number[];
  codeLines: number;
  fanIn: number;
  fanOut: number;
  /** Fraction of outgoing file edges that stay inside the module. */
  cohesion: number | null;
  instability: number | null;
}

export interface ArchitectureLayer {
  id: string;
  label: string;
  description: string;
  files: number[];
  modules: string[];
}

export interface Architecture {
  layers: ArchitectureLayer[];
  modules: ArchitectureModule[];
  moduleEdges: { source: string; target: string; weight: number; files: [number, number][] }[];
  entryPoints: EntryPoint[];
  endpoints: Endpoint[];
  integrations: { name: string; kind: string; files: number[] }[];
  /** Generated, evidence-based description paragraphs. Each fact references files. */
  narrative: { text: string; files: number[] }[];
}

export interface GitContributor {
  name: string;
  commits: number;
  added: number;
  deleted: number;
  files: number;
  first: string;
  last: string;
}

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
  files: number;
  added: number;
  deleted: number;
}

export interface GitAnalysis {
  available: boolean;
  reason?: string;
  head?: string;
  branch?: string;
  branches: string[];
  totalCommitsAnalysed: number;
  historyLimited: boolean;
  firstCommitDate?: string;
  lastCommitDate?: string;
  contributors: GitContributor[];
  recentCommits: GitCommit[];
  weekly: { week: string; commits: number; added: number; deleted: number }[];
  /** File ids ordered by commit count. */
  mostChanged: number[];
  recentlyChanged: number[];
  unusualChurn: number[];
  hotspots: { file: number; score: number; commits: number; complexity: number }[];
  ownership: { folder: number; topAuthor: string; share: number; authors: number }[];
  busFactor: number | null;
}

export interface LanguageStat {
  language: string;
  type: LanguageType;
  files: number;
  code: number;
  comment: number;
  blank: number;
  bytes: number;
  /** Share of programming+markup code lines (0-100). */
  percent: number;
  color: string;
}

export interface RepoSummary {
  files: number;
  folders: number;
  totalLines: number;
  codeLines: number;
  commentLines: number;
  blankLines: number;
  bytes: number;
  excludedFiles: number;
  excludedDirs: string[];
  binaryFiles: number;
  skippedLargeFiles: number;
  parsedFiles: number;
  languages: LanguageStat[];
  mainLanguage: string | null;
  functions: number;
  classes: number;
  endpoints: number;
  testFiles: number;
  testCases: number;
  internalEdges: number;
  externalDependencies: number;
  declaredDependencies: number;
  cycles: number;
  findings: Record<Severity, number>;
  findingsByCategory: Record<string, number>;
  duplication: { blocks: number; duplicatedLines: number; percent: number };
  avgComplexity: number | null;
  avgMaintainability: number | null;
  coverage: CoverageInfo | null;
  health: RepoHealth;
}

export interface HealthComponent {
  id: string;
  label: string;
  /** 0-100, null when the input could not be measured. */
  score: number | null;
  weight: number;
  detail: string;
}

export interface RepoHealth {
  /** Weighted average of measurable components (0-100), null if none could be measured. */
  score: number | null;
  components: HealthComponent[];
}

export interface CoverageInfo {
  source: string;
  linePercent: number;
  filesCovered: number;
}

export interface DuplicateBlock {
  id: number;
  lines: number;
  occurrences: { file: number; startLine: number; endLine: number }[];
}

export interface RepoSource {
  type: 'github' | 'upload' | 'local';
  url?: string;
  owner?: string;
  repo?: string;
  branch?: string;
  commit?: string;
  private?: boolean;
  label: string;
}

export interface AnalysisOptions {
  exclude: string[];
  respectGitignore: boolean;
  maxFileSizeKb: number;
  historyDepth: number;
  checkVulnerabilities: boolean;
}

export interface StackInfo {
  frameworks: StackItem[];
  packageManagers: StackItem[];
  buildTools: StackItem[];
  testFrameworks: StackItem[];
  databases: StackItem[];
  ci: StackItem[];
  containers: StackItem[];
  other: StackItem[];
  manifests: { file: number; kind: string }[];
  configFiles: number[];
  envFiles: { file: number; keys: number; example: boolean }[];
  readme: number | null;
}

export interface AnalysisMeta {
  id: string;
  name: string;
  source: RepoSource;
  analyzedAt: string;
  durationMs: number;
  options: AnalysisOptions;
  engineVersion: string;
  vulnerabilityCheck: { status: 'skipped' | 'ok' | 'failed'; message?: string; checked?: number };
}

export interface AnalysisResult {
  meta: AnalysisMeta;
  summary: RepoSummary;
  stack: StackInfo;
  folders: FolderRecord[];
  files: FileRecord[];
  edges: DependencyEdge[];
  externals: ExternalDependency[];
  cycles: Cycle[];
  findings: Finding[];
  duplicates: DuplicateBlock[];
  architecture: Architecture;
  git: GitAnalysis;
}

/* ---------- API payloads ---------- */

export interface JobProgress {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  stage: string;
  percent: number;
  message: string;
  log: { t: number; msg: string }[];
  analysisId?: string;
  error?: string;
  startedAt: number;
}

export interface AnalysisListItem {
  id: string;
  name: string;
  source: RepoSource;
  analyzedAt: string;
  files: number;
  codeLines: number;
  mainLanguage: string | null;
}

/** Light per-file record for the 3D scene (no symbols / imports). */
export type SceneFile = Omit<FileRecord, 'symbols' | 'imports' | 'exports'> & {
  symbolCount: number;
  importCount: number;
  exportCount: number;
  maxSeverity: Severity | null;
};

export interface SceneData {
  meta: AnalysisMeta;
  folders: FolderRecord[];
  files: SceneFile[];
  edges: DependencyEdge[];
  layers: ArchitectureLayer[];
  modules: ArchitectureModule[];
  moduleEdges: Architecture['moduleEdges'];
  externals: { name: string; importedBy: number[]; usage: ExternalDependency['usage'] }[];
  cycles: Cycle[];
}

export interface FileDetail {
  file: FileRecord;
  findings: Finding[];
  incoming: { file: number; path: string; lines: number[]; kinds: ImportKind[] }[];
  outgoing: { file: number; path: string; lines: number[]; kinds: ImportKind[] }[];
  externals: string[];
  duplicates: DuplicateBlock[];
  cycles: number[];
  description: string[];
  endpoints: Endpoint[];
}

export interface SearchHit {
  type: 'file' | 'folder' | 'symbol' | 'dependency' | 'finding' | 'language' | 'content';
  label: string;
  detail: string;
  file?: number;
  folder?: number;
  line?: number;
  score: number;
  findingId?: string;
}

export interface Citation {
  path: string;
  file: number | null;
  line?: number;
  endLine?: number;
  valid: boolean;
}

export interface AssistantEvidence {
  file: number;
  path: string;
  startLine: number;
  endLine: number;
  reason: string;
}


export interface GitDiffFile {
  path: string;
  file: number | null;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  deleted: number;
  inCycle: boolean;
  complexity: number | null;
}

export interface GitDiffResult {
  base: string;
  head: string;
  totalAdded: number;
  totalDeleted: number;
  files: GitDiffFile[];
}

export interface PublicConfig {
  assistant: { enabled: boolean; provider: string; model: string | null };
  localPathsEnabled: boolean;
  defaultOptions: AnalysisOptions;
  githubTokenConfigured: boolean;
  maxUploadMb: number;
}
