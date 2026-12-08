import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, type Node } from 'web-tree-sitter';
import type { SymbolInfo, SymbolKind } from '../../../../shared/types.ts';
import { Halstead, maintainabilityIndex, summarizeComplexity } from '../complexity.ts';
import { type LocalFinding, type ParseOutput, emptyOutput } from './types.ts';

const require = createRequire(import.meta.url);
let initPromise: Promise<void> | null = null;
const parserCache = new Map<string, Promise<Parser>>();

function grammarDir(): string {
  return path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
}

/**
 * Load grammars up front, in parallel. Loading a grammar lazily after parsing has started can stall
 * for seconds: async WebAssembly compilation queues behind V8's background tier-up of hot WASM code.
 */
export async function preloadGrammars(parserIds: string[]): Promise<void> {
  await Promise.all(parserIds.filter((id) => SPECS[id]).map((id) => getParser(SPECS[id].grammar)));
}

async function getParser(grammar: string): Promise<Parser> {
  if (!initPromise) initPromise = Parser.init();
  await initPromise;
  let p = parserCache.get(grammar);
  if (!p) {
    p = Language.load(path.join(grammarDir(), `tree-sitter-${grammar}.wasm`)).then((lang) => {
      const parser = new Parser();
      parser.setLanguage(lang);
      return parser;
    });
    parserCache.set(grammar, p);
  }
  return p;
}

interface Ctx {
  src: string;
  path: string;
  isTest: boolean;
  out: ParseOutput;
  lineOf: (n: Node) => number;
  idents: Map<string, number>;
  importRanges: [number, number][];
  finding: (f: LocalFinding) => void;
}

interface Spec {
  grammar: string;
  fn: Record<string, SymbolKind | 'lambda'>;
  cls: Record<string, SymbolKind | 'container'>;
  decision: Set<string>;
  caseLike?: Set<string>;
  isDefaultCase?: (head: string) => boolean;
  nest: Set<string>;
  ifTypes: Set<string>;
  elseWrappers: Set<string>;
  identTypes: Set<string>;
  fieldTypes?: Set<string>;
  fnName(n: Node): string | null;
  clsName?(n: Node): string | null;
  clsKind?(n: Node, base: SymbolKind): SymbolKind | null;
  fnParent?(n: Node): string | undefined;
  params?(n: Node): number;
  exported?(n: Node, name: string): boolean;
  isTestFn?(n: Node, name: string, ctx: Ctx): boolean;
  extract(root: Node, ctx: Ctx): void;
}

interface Unit {
  name: string | null;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  cc: number;
  maxNest: number;
  params: number;
  parent?: string;
  exported: boolean;
  isTest: boolean;
  lambda: boolean;
  parentUnit: Unit | null;
  hal: Halstead;
}

const LOGICAL_TOKENS = new Set(['&&', '||', '??', 'and', 'or', '?:']);
const LOGICAL_PARENT = /binary|boolean|conjunction|disjunction|infix|elvis|logical/;

const field = (n: Node, f: string): Node | null => n.childForFieldName(f);
const firstOfType = (n: Node, ...types: string[]): Node | null => {
  for (const c of n.namedChildren) if (c && types.includes(c.type)) return c;
  return null;
};
const unquote = (s: string) => s.replace(/^[rbuf]*["'`]+|["'`]+$/gi, '');
const paramCount = (n: Node | null, skip: RegExp = /^$/) => (n ? n.namedChildren.filter((c) => c && !/comment/.test(c.type) && !skip.test(c.text)).length : 0);
const hasChildType = (n: Node, re: RegExp) => n.children.some((c) => c && re.test(c.type));

/* ------------------------------------------------------------------ */
/*  Language specifications                                            */
/* ------------------------------------------------------------------ */

const PY_SEC_IMPORT_NAMES = /^(signals|admin|models|tasks|receivers|handlers|views|urls|conftest|apps)$/;

const python: Spec = {
  grammar: 'python',
  fn: { function_definition: 'function', lambda: 'lambda' },
  cls: { class_definition: 'class' },
  decision: new Set(['if_statement', 'elif_clause', 'for_statement', 'while_statement', 'except_clause', 'conditional_expression', 'for_in_clause', 'if_clause', 'case_clause']),
  caseLike: new Set(['case_clause']),
  isDefaultCase: (h) => /^case\s+_\s*:/.test(h),
  nest: new Set(['if_statement', 'for_statement', 'while_statement', 'try_statement', 'with_statement', 'match_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier']),
  fieldTypes: new Set(['expression_statement']),
  fnName: (n) => {
    if (n.type === 'lambda') {
      const p = n.parent;
      if (p?.type === 'assignment') return field(p, 'left')?.text ?? null;
      return null;
    }
    return field(n, 'name')?.text ?? null;
  },
  params: (n) => paramCount(field(n, 'parameters'), /^(self|cls)$/),
  exported: (_n, name) => !name.startsWith('_'),
  isTestFn: (_n, name, ctx) => ctx.isTest && /^test/.test(name),
  extract(root, ctx) {
    const pyBindings: { local: string; spec: string; line: number }[] = [];
    for (const n of root.descendantsOfType(['import_statement', 'import_from_statement'])) {
      if (!n) continue;
      ctx.importRanges.push([n.startIndex, n.endIndex]);
      const line = ctx.lineOf(n);
      // Imports inside functions run lazily (not at module load); imports under `if TYPE_CHECKING:` are type-only.
      let lazy = false;
      let typeOnly = false;
      for (let p = n.parent; p; p = p.parent) {
        if (p.type === 'function_definition') lazy = true;
        else if (p.type === 'if_statement' && /TYPE_CHECKING/.test(field(p, 'condition')?.text ?? '')) typeOnly = true;
      }
      const kind = lazy ? ('dynamic' as const) : ('static' as const);
      if (n.type === 'import_statement') {
        for (const c of n.namedChildren) {
          if (!c) continue;
          const mod = c.type === 'aliased_import' ? field(c, 'name')?.text : c.text;
          const local = c.type === 'aliased_import' ? field(c, 'alias')?.text : c.text.split('.')[0];
          if (mod) ctx.out.imports.push({ spec: mod, line, kind, names: ['*'], typeOnly: typeOnly || undefined });
          if (local) pyBindings.push({ local, spec: mod ?? '', line });
        }
      } else {
        const mod = field(n, 'module_name');
        const spec = mod?.text ?? '';
        const names: string[] = [];
        for (const c of n.namedChildren) {
          if (!c || c === mod || c.id === mod?.id) continue;
          if (c.type === 'wildcard_import') names.push('*');
          else if (c.type === 'dotted_name') {
            names.push(c.text);
            pyBindings.push({ local: c.text, spec, line });
          } else if (c.type === 'aliased_import') {
            names.push(field(c, 'name')?.text ?? '');
            const local = field(c, 'alias')?.text;
            if (local) pyBindings.push({ local, spec, line });
          }
        }
        ctx.out.imports.push({ spec, line, kind, names, typeOnly: typeOnly || undefined });
      }
    }
    for (const n of root.descendantsOfType('if_statement')) {
      if (n && /__name__\s*==\s*["']__main__["']/.test(field(n, 'condition')?.text ?? '')) ctx.out.mainEntry = true;
    }
    // Unused imports: binding never referenced outside import statements.
    const isInit = /(^|\/)__init__\.py$/.test(ctx.path);
    const hasAll = /^__all__\s*=/m.test(ctx.src);
    if (!isInit && !hasAll) {
      for (const b of pyBindings) {
        if ((ctx.idents.get(b.local) ?? 0) > 0) continue;
        if (b.local === '*' || PY_SEC_IMPORT_NAMES.test(b.local) || b.spec === '__future__') continue;
        ctx.finding({ rule: 'quality/unused-import', category: 'quality', severity: 'low', confidence: 'heuristic', title: 'Possibly unused import', message: `\`${b.local}\` is imported but never referenced in this module (it may be imported for side effects).`, line: b.line, symbol: b.local, suggestion: 'Remove it if it is not needed for side effects.' });
      }
    }
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
  },
};
const go: Spec = {
  grammar: 'go',
  fn: { function_declaration: 'function', method_declaration: 'method', func_literal: 'lambda' },
  cls: { type_spec: 'struct' },
  decision: new Set(['if_statement', 'for_statement', 'expression_case', 'type_case', 'communication_case']),
  nest: new Set(['if_statement', 'for_statement', 'expression_switch_statement', 'type_switch_statement', 'select_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier', 'type_identifier']),
  fnName: (n) => field(n, 'name')?.text ?? null,
  clsKind: (n) => {
    const t = field(n, 'type')?.type;
    return t === 'struct_type' ? 'struct' : t === 'interface_type' ? 'interface' : 'type';
  },
  fnParent: (n) => {
    if (n.type !== 'method_declaration') return undefined;
    const r = field(n, 'receiver');
    const t = r?.text.match(/\*?\s*([A-Za-z_]\w*)\s*(\[.*\])?\s*\)$/);
    return t?.[1];
  },
  params: (n) => paramCount(field(n, 'parameters')),
  exported: (_n, name) => /^[A-Z]/.test(name),
  isTestFn: (_n, name, ctx) => ctx.isTest && /^(Test|Benchmark|Fuzz|Example)/.test(name),
  extract(root, ctx) {
    const pkg = root.descendantsOfType('package_clause')[0];
    ctx.out.pkg = pkg?.namedChildren[0]?.text;
    const aliases = new Set<string>();
    for (const n of root.descendantsOfType('import_spec')) {
      if (!n) continue;
      const spec = unquote(field(n, 'path')?.text ?? '');
      const alias = field(n, 'name')?.text;
      ctx.out.imports.push({ spec, line: ctx.lineOf(n), kind: 'static', names: [alias ?? spec.split('/').pop() ?? spec] });
      aliases.add(alias ?? spec.split('/').pop() ?? spec);
    }
    const selectors = new Set<string>();
    for (const n of root.descendantsOfType(['selector_expression', 'qualified_type'])) {
      if (!n) continue;
      const op = n.type === 'selector_expression' ? field(n, 'operand') : field(n, 'package');
      const fld = n.type === 'selector_expression' ? field(n, 'field') : field(n, 'name');
      if (op && fld && aliases.has(op.text)) selectors.add(`${op.text}.${fld.text}`);
    }
    ctx.out.selectors = [...selectors];
    if (ctx.out.pkg === 'main' && ctx.out.symbols.some((s) => s.name === 'main' && s.kind === 'function')) ctx.out.mainEntry = true;
    const declared: string[] = [];
    for (const n of root.namedChildren) {
      if (!n) continue;
      if (n.type === 'function_declaration') declared.push(field(n, 'name')?.text ?? '');
      else if (n.type === 'type_declaration') for (const s of n.namedChildren) s && declared.push(field(s, 'name')?.text ?? '');
      else if (n.type === 'var_declaration' || n.type === 'const_declaration') for (const s of n.descendantsOfType(['var_spec', 'const_spec'])) s && declared.push(field(s, 'name')?.text ?? '');
    }
    ctx.out.declared = declared.filter(Boolean);
    ctx.out.refs = [...ctx.idents.keys()];
  },
};

function annotationNames(n: Node): string[] {
  const mods = firstOfType(n, 'modifiers');
  if (!mods) return [];
  return mods.namedChildren.filter((c) => c && /annotation/.test(c.type)).map((c) => field(c!, 'name')?.text ?? c!.text.replace(/^@/, '').split('(')[0]);
}

const java: Spec = {
  grammar: 'java',
  fn: { method_declaration: 'method', constructor_declaration: 'constructor', lambda_expression: 'lambda' },
  cls: { class_declaration: 'class', interface_declaration: 'interface', enum_declaration: 'enum', record_declaration: 'class', annotation_type_declaration: 'interface' },
  decision: new Set(['if_statement', 'for_statement', 'enhanced_for_statement', 'while_statement', 'do_statement', 'catch_clause', 'ternary_expression', 'switch_label']),
  caseLike: new Set(['switch_label']),
  isDefaultCase: (h) => h.startsWith('default'),
  nest: new Set(['if_statement', 'for_statement', 'enhanced_for_statement', 'while_statement', 'do_statement', 'switch_expression', 'switch_statement', 'try_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier', 'type_identifier']),
  fieldTypes: new Set(['field_declaration']),
  fnName: (n) => (n.type === 'lambda_expression' ? null : field(n, 'name')?.text ?? null),
  params: (n) => paramCount(field(n, 'parameters')),
  exported: (n) => /\bpublic\b/.test(firstOfType(n, 'modifiers')?.text ?? ''),
  isTestFn: (n) => annotationNames(n).some((a) => /^(Test|ParameterizedTest|RepeatedTest|TestFactory)$/.test(a)),
  extract(root, ctx) {
    ctx.out.pkg = root.descendantsOfType('package_declaration')[0]?.namedChildren.find((c) => c && /identifier/.test(c.type))?.text;
    const simpleImports: { name: string; line: number; spec: string }[] = [];
    for (const n of root.descendantsOfType('import_declaration')) {
      if (!n) continue;
      ctx.importRanges.push([n.startIndex, n.endIndex]);
      const isStatic = /^import\s+static\b/.test(n.text);
      const name = n.namedChildren.find((c) => c && /identifier/.test(c.type))?.text ?? '';
      const wildcard = n.namedChildren.some((c) => c?.type === 'asterisk');
      const spec = wildcard ? `${name}.*` : name;
      ctx.out.imports.push({ spec, line: ctx.lineOf(n), kind: 'static', names: [wildcard ? '*' : name.split('.').pop()!] });
      if (!wildcard && !isStatic) simpleImports.push({ name: name.split('.').pop()!, line: ctx.lineOf(n), spec });
    }
    if (ctx.out.symbols.some((s) => s.name === 'main' && s.kind === 'method') && /static\s+void\s+main\s*\(/.test(ctx.src)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => ['class', 'interface', 'enum'].includes(s.kind) && !s.parent).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()];
    for (const imp of simpleImports) {
      if ((ctx.idents.get(imp.name) ?? 0) > 0 || new RegExp(`\\b${imp.name}\\b`).test(commentsOnly(ctx.src))) continue;
      ctx.finding({ rule: 'quality/unused-import', category: 'quality', severity: 'low', confidence: 'confirmed', title: 'Unused import', message: `\`${imp.spec}\` is imported but \`${imp.name}\` is never referenced.`, line: imp.line, symbol: imp.name, suggestion: 'Remove the unused import.' });
    }
  },
};

function commentsOnly(src: string): string {
  return (src.match(/\/\*[\s\S]*?\*\/|\/\/.*$/gm) ?? []).join('\n');
}

const kotlin: Spec = {
  grammar: 'kotlin',
  fn: { function_declaration: 'function', anonymous_function: 'lambda', lambda_literal: 'lambda', secondary_constructor: 'constructor' },
  cls: { class_declaration: 'class', object_declaration: 'object' },
  decision: new Set(['if_expression', 'for_statement', 'while_statement', 'do_while_statement', 'catch_block', 'when_entry']),
  caseLike: new Set(['when_entry']),
  isDefaultCase: (h) => h.startsWith('else'),
  nest: new Set(['if_expression', 'for_statement', 'while_statement', 'do_while_statement', 'when_expression', 'try_expression']),
  ifTypes: new Set(['if_expression']),
  elseWrappers: new Set(['control_structure_body']),
  identTypes: new Set(['simple_identifier', 'type_identifier']),
  fieldTypes: new Set(['property_declaration']),
  fnName: (n) => (n.type === 'function_declaration' ? firstOfType(n, 'simple_identifier')?.text ?? null : n.type === 'secondary_constructor' ? 'constructor' : null),
  clsName: (n) => firstOfType(n, 'type_identifier', 'simple_identifier')?.text ?? null,
  clsKind: (n, base) => (base === 'class' && /^\s*(\w+\s+)*interface\b/.test(n.text.slice(0, 200)) ? 'interface' : base),
  params: (n) => paramCount(firstOfType(n, 'function_value_parameters')),
  exported: (n) => !/\b(private|internal)\b/.test(firstOfType(n, 'modifiers')?.text ?? ''),
  isTestFn: (n) => /@Test\b/.test(firstOfType(n, 'modifiers')?.text ?? ''),
  extract(root, ctx) {
    ctx.out.pkg = root.descendantsOfType('package_header')[0]?.namedChildren.find((c) => c?.type === 'identifier')?.text;
    for (const n of root.descendantsOfType('import_header')) {
      if (!n) continue;
      ctx.importRanges.push([n.startIndex, n.endIndex]);
      const id = n.namedChildren.find((c) => c?.type === 'identifier')?.text ?? '';
      const wildcard = n.namedChildren.some((c) => c?.type === 'wildcard_import');
      const alias = n.namedChildren.find((c) => c?.type === 'import_alias')?.namedChildren[0]?.text;
      ctx.out.imports.push({ spec: wildcard ? `${id}.*` : id, line: ctx.lineOf(n), kind: 'static', names: [wildcard ? '*' : id.split('.').pop()!] });
      const local = alias ?? id.split('.').pop()!;
      if (!wildcard && (ctx.idents.get(local) ?? 0) === 0) {
        ctx.finding({ rule: 'quality/unused-import', category: 'quality', severity: 'low', confidence: 'heuristic', title: 'Possibly unused import', message: `\`${id}\` is imported but \`${local}\` is never referenced.`, line: ctx.lineOf(n), symbol: local });
      }
    }
    if (ctx.out.symbols.some((s) => s.name === 'main' && !s.parent)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()];
  },
};

const rust: Spec = {
  grammar: 'rust',
  fn: { function_item: 'function', closure_expression: 'lambda' },
  cls: { struct_item: 'struct', enum_item: 'enum', trait_item: 'trait', impl_item: 'container', union_item: 'struct' },
  decision: new Set(['if_expression', 'if_let_expression', 'while_expression', 'while_let_expression', 'for_expression', 'match_arm']),
  caseLike: new Set(['match_arm']),
  isDefaultCase: (h) => /^_\s*(=>|if)/.test(h),
  nest: new Set(['if_expression', 'if_let_expression', 'for_expression', 'while_expression', 'while_let_expression', 'loop_expression', 'match_expression']),
  ifTypes: new Set(['if_expression', 'if_let_expression']),
  elseWrappers: new Set(['else_clause']),
  identTypes: new Set(['identifier', 'type_identifier']),
  fieldTypes: new Set(['field_declaration']),
  fnName: (n) => {
    if (n.type === 'closure_expression') {
      const p = n.parent;
      return p?.type === 'let_declaration' ? field(p, 'pattern')?.text ?? null : null;
    }
    return field(n, 'name')?.text ?? null;
  },
  clsName: (n) => (n.type === 'impl_item' ? (field(n, 'type')?.text ?? null) : field(n, 'name')?.text ?? null),
  params: (n) => paramCount(field(n, 'parameters'), /^&?\s*(mut\s+)?self$/),
  exported: (n) => hasChildType(n, /^visibility_modifier$/),
  isTestFn: (n) => {
    let p = n.previousNamedSibling;
    while (p && p.type === 'attribute_item') {
      if (/\btest\b/.test(p.text)) return true;
      p = p.previousNamedSibling;
    }
    return false;
  },
  extract(root, ctx) {
    for (const n of root.descendantsOfType(['use_declaration', 'mod_item', 'extern_crate_declaration'])) {
      if (!n) continue;
      const line = ctx.lineOf(n);
      if (n.type === 'mod_item') {
        if (!field(n, 'body')) ctx.out.imports.push({ spec: field(n, 'name')?.text ?? '', line, kind: 'mod', names: [] });
        continue;
      }
      if (n.type === 'extern_crate_declaration') {
        ctx.out.imports.push({ spec: field(n, 'name')?.text ?? n.text, line, kind: 'use', names: ['*'] });
        continue;
      }
      const arg = field(n, 'argument');
      if (!arg) continue;
      for (const { spec, names } of expandRustUse(arg.text.replace(/\s+as\s+\w+/g, '').replace(/\s+/g, ''))) ctx.out.imports.push({ spec, line, kind: 'use', names });
    }
    if (/(^|\/)(main\.rs|bin\/[^/]+\.rs)$/.test(ctx.path) && ctx.out.symbols.some((s) => s.name === 'main' && !s.parent)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
  },
};

/** Expand `a::b::{c, d::e}` into individual use paths. */
function expandRustUse(text: string): { spec: string; names: string[] }[] {
  const brace = text.indexOf('{');
  if (brace < 0) {
    const clean = text;
    const parts = clean.split('::');
    const last = parts[parts.length - 1];
    return [{ spec: last === '*' ? parts.slice(0, -1).join('::') : clean, names: [last] }];
  }
  const prefix = text.slice(0, brace).replace(/::$/, '');
  const inner = text.slice(brace + 1, text.lastIndexOf('}'));
  const items: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      items.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) items.push(cur);
  const out: { spec: string; names: string[] }[] = [];
  for (const it of items) {
    if (it === 'self') out.push({ spec: prefix, names: ['*'] });
    else for (const e of expandRustUse(`${prefix}::${it}`)) out.push(e);
  }
  return out;
}

const ruby: Spec = {
  grammar: 'ruby',
  fn: { method: 'method', singleton_method: 'method', lambda: 'lambda' },
  cls: { class: 'class', module: 'module' },
  decision: new Set(['if', 'elsif', 'unless', 'while', 'until', 'for', 'when', 'rescue', 'conditional', 'if_modifier', 'unless_modifier', 'while_modifier', 'until_modifier', 'rescue_modifier']),
  nest: new Set(['if', 'unless', 'while', 'until', 'for', 'case', 'begin']),
  ifTypes: new Set(['if']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier', 'constant']),
  fnName: (n) => (n.type === 'lambda' ? null : (n.type === 'singleton_method' ? 'self.' : '') + (field(n, 'name')?.text ?? '')),
  clsName: (n) => field(n, 'name')?.text ?? null,
  params: (n) => paramCount(field(n, 'parameters')),
  exported: () => true,
  isTestFn: (_n, name, ctx) => ctx.isTest && /^test_/.test(name),
  extract(root, ctx) {
    for (const n of root.descendantsOfType('call')) {
      if (!n) continue;
      const m = field(n, 'method')?.text;
      if (m === 'require' || m === 'require_relative' || m === 'load' || m === 'autoload') {
        const arg = field(n, 'arguments')?.namedChildren.find((c) => c?.type === 'string');
        if (arg) {
          const raw = unquote(arg.text);
          const spec = m === 'require_relative' && !raw.startsWith('.') ? `./${raw}` : raw;
          ctx.out.imports.push({ spec, line: ctx.lineOf(n), kind: 'require', names: ['*'] });
        }
      } else if (ctx.isTest && /^(it|specify|scenario|example|test)$/.test(m ?? '') && !field(n, 'receiver')) ctx.out.testCases++;
    }
    ctx.out.declared = ctx.out.symbols.filter((s) => s.kind === 'class' || s.kind === 'module').map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()].filter((k) => /^[A-Z]/.test(k));
  },
};

const php: Spec = {
  grammar: 'php',
  fn: { function_definition: 'function', method_declaration: 'method', anonymous_function_creation_expression: 'lambda', arrow_function: 'lambda' },
  cls: { class_declaration: 'class', interface_declaration: 'interface', trait_declaration: 'trait', enum_declaration: 'enum' },
  decision: new Set(['if_statement', 'else_if_clause', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'case_statement', 'catch_clause', 'conditional_expression']),
  nest: new Set(['if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'switch_statement', 'try_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set(['else_clause']),
  identTypes: new Set(['name']),
  fieldTypes: new Set(['property_declaration']),
  fnName: (n) => field(n, 'name')?.text ?? null,
  params: (n) => paramCount(field(n, 'parameters')),
  exported: (n) => !/\b(private|protected)\b/.test(n.namedChildren.filter((c) => c?.type === 'visibility_modifier').map((c) => c!.text).join(' ')),
  isTestFn: (n, name, ctx) => ctx.isTest && (/^test/.test(name) || /@test\b/.test(n.previousSibling?.text ?? '')),
  extract(root, ctx) {
    ctx.out.pkg = root.descendantsOfType('namespace_definition')[0] ? field(root.descendantsOfType('namespace_definition')[0]!, 'name')?.text : undefined;
    for (const n of root.descendantsOfType('namespace_use_declaration')) {
      if (!n) continue;
      ctx.importRanges.push([n.startIndex, n.endIndex]);
      const group = n.namedChildren.find((c) => c?.type === 'namespace_use_group');
      const prefix = n.namedChildren.find((c) => c?.type === 'namespace_name')?.text ?? '';
      if (group) {
        for (const c of group.namedChildren) if (c) ctx.out.imports.push({ spec: `${prefix}\\${c.text.split(/\s+as\s+/)[0].trim()}`, line: ctx.lineOf(n), kind: 'use', names: [c.text.split('\\').pop()!.split(/\s+as\s+/).pop()!.trim()] });
      } else {
        for (const c of n.namedChildren) {
          if (c?.type !== 'namespace_use_clause') continue;
          const q = c.namedChildren[0]?.text ?? c.text;
          ctx.out.imports.push({ spec: q.replace(/^\\/, ''), line: ctx.lineOf(n), kind: 'use', names: [c.text.split(/\s+as\s+/i).pop()!.split('\\').pop()!.trim()] });
        }
      }
    }
    for (const n of root.descendantsOfType(['require_expression', 'require_once_expression', 'include_expression', 'include_once_expression'])) {
      if (!n) continue;
      const s = n.descendantsOfType('string')[0];
      if (s) ctx.out.imports.push({ spec: (/__DIR__/.test(n.text) ? '.' : '') + unquote(s.text), line: ctx.lineOf(n), kind: 'include', names: ['*'] });
    }
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()];
  },
};

const csharp: Spec = {
  grammar: 'c_sharp',
  fn: { method_declaration: 'method', constructor_declaration: 'constructor', local_function_statement: 'function', lambda_expression: 'lambda', anonymous_method_expression: 'lambda' },
  cls: { class_declaration: 'class', interface_declaration: 'interface', struct_declaration: 'struct', enum_declaration: 'enum', record_declaration: 'class', record_struct_declaration: 'struct' },
  decision: new Set(['if_statement', 'for_statement', 'for_each_statement', 'while_statement', 'do_statement', 'case_switch_label', 'case_pattern_switch_label', 'catch_clause', 'conditional_expression', 'switch_expression_arm']),
  caseLike: new Set(['switch_expression_arm']),
  isDefaultCase: (h) => /^_\s*=>/.test(h),
  nest: new Set(['if_statement', 'for_statement', 'for_each_statement', 'while_statement', 'do_statement', 'switch_statement', 'try_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier']),
  fieldTypes: new Set(['field_declaration', 'property_declaration']),
  fnName: (n) => field(n, 'name')?.text ?? null,
  params: (n) => paramCount(field(n, 'parameters')),
  exported: (n) => n.namedChildren.some((c) => c?.type === 'modifier' && c.text === 'public'),
  isTestFn: (n) => n.namedChildren.some((c) => c?.type === 'attribute_list' && /\b(Fact|Theory|Test|TestMethod|TestCase)\b/.test(c.text)),
  extract(root, ctx) {
    const ns = root.descendantsOfType(['namespace_declaration', 'file_scoped_namespace_declaration'])[0];
    ctx.out.pkg = ns ? field(ns, 'name')?.text : undefined;
    for (const n of root.descendantsOfType('using_directive')) {
      if (!n) continue;
      const nm = n.namedChildren.find((c) => c && (c.type === 'qualified_name' || c.type === 'identifier'))?.text;
      if (nm) ctx.out.imports.push({ spec: nm, line: ctx.lineOf(n), kind: 'use', names: ['*'] });
    }
    if (/static\s+(async\s+)?(void|int|Task(<int>)?)\s+Main\s*\(/.test(ctx.src) || /^\s*(var\s+builder\s*=\s*WebApplication|app\.Run\(\))/m.test(ctx.src)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => ['class', 'interface', 'struct', 'enum'].includes(s.kind)).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()];
  },
};

function cDeclName(n: Node): { name: string | null; scope?: string } {
  let d: Node | null = field(n, 'declarator');
  for (let i = 0; d && i < 6; i++) {
    if (d.type === 'function_declarator') {
      const inner = field(d, 'declarator');
      if (!inner) return { name: null };
      if (inner.type === 'qualified_identifier') return { name: field(inner, 'name')?.text ?? inner.text, scope: field(inner, 'scope')?.text };
      return { name: inner.text };
    }
    d = field(d, 'declarator');
  }
  return { name: null };
}

const cLike = (grammar: 'c' | 'cpp'): Spec => ({
  grammar,
  fn: { function_definition: 'function', lambda_expression: 'lambda' },
  cls: grammar === 'cpp' ? { class_specifier: 'class', struct_specifier: 'struct', enum_specifier: 'enum', union_specifier: 'struct' } : { struct_specifier: 'struct', enum_specifier: 'enum', union_specifier: 'struct' },
  decision: new Set(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'case_statement', 'catch_clause', 'conditional_expression']),
  caseLike: new Set(['case_statement']),
  isDefaultCase: (h) => h.startsWith('default'),
  nest: new Set(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'switch_statement', 'try_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set(['else_clause']),
  identTypes: new Set(['identifier', 'type_identifier']),
  fieldTypes: new Set(['field_declaration']),
  fnName: (n) => (n.type === 'lambda_expression' ? null : cDeclName(n).name),
  fnParent: (n) => (n.type === 'function_definition' ? cDeclName(n).scope : undefined),
  clsName: (n) => (field(n, 'body') ? field(n, 'name')?.text ?? '<anonymous>' : null),
  params: (n) => {
    const fd = n.descendantsOfType('function_declarator')[0];
    return fd ? paramCount(field(fd, 'parameters'), /^void$/) : 0;
  },
  exported: (n) => !/^\s*static\b/.test(n.text.slice(0, 40)),
  isTestFn: (n, name, ctx) => ctx.isTest && /^(TEST|test_)/.test(name),
  extract(root, ctx) {
    for (const n of root.descendantsOfType('preproc_include')) {
      if (!n) continue;
      const p = field(n, 'path');
      if (!p) continue;
      const system = p.type === 'system_lib_string';
      ctx.out.imports.push({ spec: system ? p.text : p.text.replace(/^"|"$/g, ''), line: ctx.lineOf(n), kind: 'include', names: ['*'] });
    }
    if (ctx.out.symbols.some((s) => s.name === 'main' && !s.parent)) ctx.out.mainEntry = true;
    ctx.out.testCases += (ctx.src.match(/^\s*(TEST|TEST_F|TEST_P|TEST_CASE)\s*\(/gm) ?? []).length;
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
  },
});

const swift: Spec = {
  grammar: 'swift',
  fn: { function_declaration: 'function', init_declaration: 'constructor', lambda_literal: 'lambda' },
  cls: { class_declaration: 'class', protocol_declaration: 'interface' },
  decision: new Set(['if_statement', 'guard_statement', 'for_statement', 'while_statement', 'repeat_while_statement', 'switch_entry', 'catch_block', 'ternary_expression']),
  caseLike: new Set(['switch_entry']),
  isDefaultCase: (h) => h.startsWith('default'),
  nest: new Set(['if_statement', 'guard_statement', 'for_statement', 'while_statement', 'repeat_while_statement', 'switch_statement', 'do_statement']),
  ifTypes: new Set(['if_statement']),
  elseWrappers: new Set(['if_statement']),
  identTypes: new Set(['simple_identifier', 'type_identifier']),
  fieldTypes: new Set(['property_declaration']),
  fnName: (n) => (n.type === 'init_declaration' ? 'init' : n.type === 'lambda_literal' ? null : firstOfType(n, 'simple_identifier')?.text ?? null),
  clsName: (n) => field(n, 'name')?.text ?? firstOfType(n, 'type_identifier', 'user_type')?.text ?? null,
  clsKind: (n, base) => {
    const k = field(n, 'declaration_kind')?.text;
    return k === 'struct' ? 'struct' : k === 'enum' ? 'enum' : k === 'extension' ? 'class' : base;
  },
  params: (n) => n.namedChildren.filter((c) => c?.type === 'parameter').length,
  exported: (n) => !/\b(private|fileprivate)\b/.test(n.text.slice(0, 60)),
  isTestFn: (_n, name, ctx) => ctx.isTest && /^test/.test(name),
  extract(root, ctx) {
    for (const n of root.descendantsOfType('import_declaration')) n && ctx.out.imports.push({ spec: n.text.replace(/^import\s+(\w+\s+)?/, '').trim(), line: ctx.lineOf(n), kind: 'static', names: ['*'] });
    if (/@main\b/.test(ctx.src) || /(^|\/)main\.swift$/.test(ctx.path)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()].filter((k) => /^[A-Z]/.test(k));
  },
};

const scala: Spec = {
  grammar: 'scala',
  fn: { function_definition: 'function', lambda_expression: 'lambda' },
  cls: { class_definition: 'class', object_definition: 'object', trait_definition: 'trait' },
  decision: new Set(['if_expression', 'for_expression', 'while_expression', 'case_clause', 'catch_clause']),
  caseLike: new Set(['case_clause']),
  isDefaultCase: (h) => /^case\s+_\s*=>/.test(h),
  nest: new Set(['if_expression', 'for_expression', 'while_expression', 'match_expression', 'try_expression']),
  ifTypes: new Set(['if_expression']),
  elseWrappers: new Set([]),
  identTypes: new Set(['identifier', 'type_identifier']),
  fnName: (n) => field(n, 'name')?.text ?? null,
  params: (n) => paramCount(field(n, 'parameters')),
  exported: (n) => !/^\s*(private|protected)\b/.test(n.text.slice(0, 40)),
  extract(root, ctx) {
    ctx.out.pkg = root.descendantsOfType('package_clause')[0] ? field(root.descendantsOfType('package_clause')[0]!, 'name')?.text : undefined;
    for (const n of root.descendantsOfType('import_declaration')) {
      if (!n) continue;
      const p = field(n, 'path')?.text ?? n.text.replace(/^import\s+/, '');
      const wildcard = /\._$|\.\*$/.test(n.text) || n.namedChildren.some((c) => c?.type === 'wildcard');
      ctx.out.imports.push({ spec: wildcard ? `${p}.*` : p, line: ctx.lineOf(n), kind: 'static', names: [wildcard ? '*' : p.split('.').pop()!] });
    }
    if (ctx.isTest) ctx.out.testCases += (ctx.src.match(/^\s*(test|it|should)\s*\(\s*"/gm) ?? []).length;
    if (/def\s+main\s*\(/.test(ctx.src) || /extends\s+App\b/.test(ctx.src)) ctx.out.mainEntry = true;
    ctx.out.declared = ctx.out.symbols.filter((s) => !s.parent).map((s) => s.name);
    ctx.out.refs = [...ctx.idents.keys()].filter((k) => /^[A-Z]/.test(k));
  },
};

export const SPECS: Record<string, Spec> = { python, go, java, kotlin, rust, ruby, php, csharp, c: cLike('c'), cpp: cLike('cpp'), swift, scala };

/* ------------------------------------------------------------------ */
/*  Generic walker                                                     */
/* ------------------------------------------------------------------ */

interface Frame {
  type: string;
  unit: Unit | null;
  prevUnit: Unit;
  prevNest: number;
  cls: { name: string; sym: SymbolInfo; unit: Unit } | null;
}

export async function parseWithTreeSitter(parserId: string, filePath: string, src: string, isTest: boolean, codeLines: number): Promise<ParseOutput> {
  const spec = SPECS[parserId];
  const out = emptyOutput();
  if (!spec) return out;
  const parser = await getParser(spec.grammar);
  const tree = parser.parse(src);
  if (!tree) {
    out.parseError = 'parser returned no tree';
    return out;
  }
  try {
    const root = tree.rootNode;
    if (root.hasError) {
      const errs = root.descendantsOfType('ERROR');
      if (errs.length) out.parseError = `${errs.length} syntax error region(s); first at line ${errs[0]!.startPosition.row + 1}`;
    }
    const hal = new Halstead();
    const idents = new Map<string, number>();
    const identPos: { name: string; idx: number }[] = [];
    const symbols: SymbolInfo[] = [];
    const ctx: Ctx = {
      src,
      path: filePath,
      isTest,
      out,
      lineOf: (n) => n.startPosition.row + 1,
      idents,
      importRanges: [],
      finding: (f) => out.findings.push(f),
    };
    const fileUnit: Unit = { name: null, kind: 'function', startLine: 1, endLine: 1, cc: 0, maxNest: 0, params: 0, exported: false, isTest: false, lambda: false, parentUnit: null, hal: new Halstead() };
    let unit = fileUnit;
    let nest = 0;
    let topNest = 0;
    const clsStack: { name: string; sym: SymbolInfo; unit: Unit }[] = [];
    const frames: Frame[] = [];
    const cursor = tree.walk();

    const enter = () => {
      const type = cursor.nodeType;
      const parentType = frames.length ? frames[frames.length - 1].type : '';
      const frame: Frame = { type, unit: null, prevUnit: unit, prevNest: nest, cls: null };
      frames.push(frame);
      if (!cursor.nodeIsNamed) return;

      const fnKind = spec.fn[type];
      if (fnKind) {
        const node = cursor.currentNode;
        const name = spec.fnName(node);
        const curCls = clsStack[clsStack.length - 1];
        const isMethodOfClass = !!curCls && curCls.unit === unit && fnKind !== 'lambda';
        if (isMethodOfClass) curCls.sym.methods = (curCls.sym.methods ?? 0) + 1;
        const parentName = spec.fnParent?.(node) ?? (isMethodOfClass ? curCls.name : undefined);
        let kind: SymbolKind = fnKind === 'lambda' ? 'function' : fnKind;
        if (kind === 'function' && parentName) kind = 'method';
        const u: Unit = {
          name,
          kind,
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          cc: 1,
          maxNest: 0,
          params: spec.params?.(node) ?? 0,
          parent: parentName,
          exported: name ? (spec.exported?.(node, name) ?? true) : false,
          isTest: name ? (spec.isTestFn?.(node, name, ctx) ?? false) : false,
          lambda: fnKind === 'lambda',
          parentUnit: unit,
          hal: new Halstead(),
        };
        frame.unit = u;
        unit = u;
        nest = 0;
        return;
      }
      const clsKind = spec.cls[type];
      if (clsKind) {
        const node = cursor.currentNode;
        const name = spec.clsName ? spec.clsName(node) : field(node, 'name')?.text ?? null;
        if (name) {
          if (clsKind === 'container') {
            frame.cls = { name, sym: { name, kind: 'class', startLine: 0, endLine: 0, lines: 0 }, unit };
          } else {
            const kind = spec.clsKind ? spec.clsKind(node, clsKind) : clsKind;
            if (kind) {
              const startLine = node.startPosition.row + 1;
              const endLine = node.endPosition.row + 1;
              const sym: SymbolInfo = { name, kind, startLine, endLine, lines: endLine - startLine + 1, exported: spec.exported?.(node, name) ?? true, methods: 0, fields: 0, parent: clsStack.length ? clsStack[clsStack.length - 1].name : undefined };
              symbols.push(sym);
              frame.cls = { name, sym, unit };
            }
          }
          if (frame.cls) clsStack.push(frame.cls);
        }
        return;
      }
      if (spec.fieldTypes?.has(type)) {
        const curCls = clsStack[clsStack.length - 1];
        if (curCls && curCls.unit === unit) curCls.sym.fields = (curCls.sym.fields ?? 0) + 1;
      }
      if (spec.decision.has(type)) {
        if (spec.caseLike?.has(type)) {
          const head = src.slice(cursor.startIndex, cursor.startIndex + 24).trimStart();
          if (!spec.isDefaultCase?.(head)) unit.cc++;
        } else unit.cc++;
      }
      if (spec.nest.has(type)) {
        const elseIf = spec.ifTypes.has(type) && (cursor.currentFieldName === 'alternative' || spec.elseWrappers.has(parentType) || spec.ifTypes.has(parentType));
        if (!elseIf) {
          nest++;
          if (unit === fileUnit) topNest = Math.max(topNest, nest);
          else unit.maxNest = Math.max(unit.maxNest, nest);
        }
      }
    };

    const leaf = () => {
      const type = cursor.nodeType;
      if (cursor.nodeIsNamed) {
        if (type === 'comment' || type === 'line_comment' || type === 'block_comment') return;
        const text = src.slice(cursor.startIndex, cursor.endIndex);
        const key = text.length > 64 ? text.slice(0, 64) : text;
        hal.operand(key);
        unit.hal.operand(key);
        if (spec.identTypes.has(type)) identPos.push({ name: text, idx: cursor.startIndex });
        if (type === 'operator_identifier' && (text === '&&' || text === '||')) unit.cc++;
      } else {
        hal.op(type);
        unit.hal.op(type);
        if (LOGICAL_TOKENS.has(type) && frames.length >= 2 && LOGICAL_PARENT.test(frames[frames.length - 2].type)) unit.cc++;
      }
    };

    const exit = () => {
      const frame = frames.pop()!;
      if (frame.unit) {
        const u = frame.unit;
        const lines = u.endLine - u.startLine + 1;
        const record = !!u.name && (!u.lambda || lines >= 4 || u.cc >= 3);
        if (record) {
          symbols.push({ name: u.name!, kind: u.kind, startLine: u.startLine, endLine: u.endLine, lines, parent: u.parent, exported: u.exported, params: u.params, complexity: u.cc, maxNesting: u.maxNest, maintainability: maintainabilityIndex(u.hal.volume(), u.cc, lines) ?? undefined, isTest: u.isTest || undefined });
          if (u.isTest) out.testCases++;
        } else {
          frame.prevUnit.cc += u.cc - 1;
          frame.prevUnit.maxNest = Math.max(frame.prevUnit.maxNest, u.maxNest);
          frame.prevUnit.hal.merge(u.hal);
        }
      }
      if (frame.cls) clsStack.pop();
      unit = frame.prevUnit;
      nest = frame.prevNest;
    };

    enter();
    let done = false;
    while (!done) {
      if (cursor.gotoFirstChild()) {
        enter();
        continue;
      }
      leaf();
      exit();
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) {
          done = true;
          break;
        }
        exit();
      }
      if (!done) enter();
    }
    cursor.delete();

    out.symbols = symbols.sort((a, b) => a.startLine - b.startLine);
    // Methods declared outside their type (Go receivers, Rust impl blocks, C++ out-of-line definitions).
    for (const s of symbols) {
      if ((s.kind === 'struct' || s.kind === 'class' || s.kind === 'enum' || s.kind === 'trait' || s.kind === 'type') && !s.methods) {
        const n = symbols.filter((m) => m.parent === s.name && m.complexity != null).length;
        if (n) s.methods = n;
      }
    }
    // Count identifier references outside import statements, then run language-specific extraction.
    const preRanges: [number, number][] = [];
    for (const t of ['import_statement', 'import_from_statement', 'import_declaration', 'import_header', 'namespace_use_declaration', 'using_directive']) {
      for (const n of root.descendantsOfType(t)) if (n) preRanges.push([n.startIndex, n.endIndex]);
    }
    for (const { name, idx } of identPos) {
      if (preRanges.some(([s, e]) => idx >= s && idx < e)) continue;
      idents.set(name, (idents.get(name) ?? 0) + 1);
    }
    spec.extract(root, ctx);
    if (out.refs && out.refs.length > 4000) out.refs = out.refs.slice(0, 4000);
    out.complexity = summarizeComplexity(symbols, fileUnit.cc, topNest, hal.volume(), codeLines);
    out.envReads = [...new Set([...src.matchAll(/(?:os\.environ\.get|os\.getenv|os\.Getenv|System\.getenv|ENV\.fetch|getenv|Environment\.GetEnvironmentVariable|env::var)\(\s*["']([A-Z0-9_]+)["']|os\.environ\[\s*["']([A-Z0-9_]+)["']\s*\]|ENV\[\s*["']([A-Z0-9_]+)["']\s*\]/g)].map((m) => m[1] ?? m[2] ?? m[3]))];
    for (const m of src.matchAll(/\b(requests|httpx|aiohttp\.ClientSession\(\)|session|client|http\.DefaultClient|http|RestTemplate|restTemplate|HttpClient|httpClient|WebClient|Net::HTTP|HTTParty|Faraday|Guzzle|reqwest)\s*[.:]+\s*(get|post|put|patch|delete|Get|Post|PostAsync|GetAsync|GetAsync|getForObject|postForObject|exchange)\s*\(\s*(?:f?["']([^"']*)["'])?/g)) {
      const line = src.slice(0, m.index).split('\n').length;
      out.httpCalls.push({ line, method: m[2].replace(/Async$|ForObject$/, '').toUpperCase(), url: m[3] ?? null, client: m[1] });
    }
    return out;
  } finally {
    tree.delete();
  }
}
