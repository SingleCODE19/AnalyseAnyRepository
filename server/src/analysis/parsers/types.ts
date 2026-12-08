import type { Confidence, FileComplexity, FindingCategory, ImportKind, Severity, SymbolInfo } from '../../../../shared/types.ts';

export interface RawImport {
  spec: string;
  line: number;
  kind: ImportKind;
  names: string[];
  typeOnly?: boolean;
}

export interface LocalFinding {
  rule: string;
  category: FindingCategory;
  severity: Severity;
  confidence: Confidence;
  title: string;
  message: string;
  line?: number;
  endLine?: number;
  symbol?: string;
  suggestion?: string;
  evidence?: string;
}

export interface RawEndpoint {
  method: string;
  path: string;
  line: number;
  framework: string;
  handler?: string;
  confidence: Confidence;
}

export interface HttpCall {
  line: number;
  method: string;
  url: string | null;
  client: string;
}

export interface ParseOutput {
  symbols: SymbolInfo[];
  imports: RawImport[];
  exports: string[];
  complexity: FileComplexity | null;
  findings: LocalFinding[];
  endpoints: RawEndpoint[];
  testCases: number;
  httpCalls: HttpCall[];
  envReads: string[];
  jsx?: boolean;
  /** File uses module syntax (import/export). */
  isModule?: boolean;
  /** Has an executable entry (python __main__ guard, go/java/rust/c main). */
  mainEntry?: boolean;
  /** Package / namespace declared by the file (Java, Kotlin, C#, Go, PHP, Scala). */
  pkg?: string;
  /** Top-level declared type / function names (used for symbol-based dependency resolution). */
  declared?: string[];
  /** Referenced identifiers (type names etc.) used for symbol-based resolution. */
  refs?: string[];
  /** Qualified references "alias.Name" (Go selector expressions). */
  selectors?: string[];
  parseError?: string;
}

export function emptyOutput(): ParseOutput {
  return { symbols: [], imports: [], exports: [], complexity: null, findings: [], endpoints: [], testCases: 0, httpCalls: [], envReads: [] };
}
