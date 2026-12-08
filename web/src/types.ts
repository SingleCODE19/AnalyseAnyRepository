import type { AnalysisResult, PublicConfig } from '../../shared/types';

export type Overview = Pick<AnalysisResult, 'meta' | 'summary' | 'stack' | 'architecture' | 'git' | 'externals' | 'duplicates' | 'findings'>;

export type AppConfig = PublicConfig & { session: { githubToken: boolean } };

export type Mode = 'structure' | 'dependency' | 'complexity' | 'health' | 'security' | 'git' | 'architecture';

export const MODES: { id: Mode; label: string; key: string; hint: string }[] = [
  { id: 'structure', label: 'Structure', key: '1', hint: 'Folders as platforms, files as buildings coloured by language' },
  { id: 'dependency', label: 'Dependencies', key: '2', hint: 'Import graph; height and colour show how many files import each file' },
  { id: 'complexity', label: 'Complexity', key: '3', hint: 'Cyclomatic complexity of the most complex function in each file' },
  { id: 'health', label: 'Code health', key: '4', hint: 'File health score from complexity, findings, duplication and size' },
  { id: 'security', label: 'Security', key: '5', hint: 'Highest-severity security finding per file' },
  { id: 'git', label: 'Git activity', key: '6', hint: 'Commit frequency per file from the analysed history' },
  { id: 'architecture', label: 'Architecture', key: '7', hint: 'Files grouped by inferred layer and module' },
];

export type Selection = { kind: 'file'; id: number } | { kind: 'folder'; id: number } | { kind: 'edge'; source: number; target: number } | null;

export interface Filters {
  languages: string[];
  categories: string[];
  folder: number | null;
  complexityMin: number | null;
  complexityMax: number | null;
  severity: '' | 'critical' | 'high' | 'medium' | 'low';
  healthMax: number | null;
  healthMin: number | null;
  gitMinCommits: number | null;
  gitRecentOnly: boolean;
  findingCategory: string;
  hideNonMatching: boolean;
}

export const EMPTY_FILTERS: Filters = {
  languages: [],
  categories: [],
  folder: null,
  complexityMin: null,
  complexityMax: null,
  severity: '',
  healthMax: null,
  healthMin: null,
  gitMinCommits: null,
  gitRecentOnly: false,
  findingCategory: '',
  hideNonMatching: false,
};

export interface ViewSettings {
  shadows: boolean;
  labels: boolean;
  edges: 'auto' | 'all' | 'selection' | 'none';
  edgeOpacity: number;
  symbols: boolean;
  minimap: boolean;
  animate: boolean;
}

export const DEFAULT_VIEW: ViewSettings = { shadows: true, labels: true, edges: 'auto', edgeOpacity: 0.35, symbols: true, minimap: true, animate: true };
