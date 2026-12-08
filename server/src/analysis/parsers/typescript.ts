import ts from 'typescript';
import type { SymbolInfo, SymbolKind } from '../../../../shared/types.ts';
import { Halstead, maintainabilityIndex, summarizeComplexity } from '../complexity.ts';
import { type HttpCall, type LocalFinding, type ParseOutput, type RawEndpoint, type RawImport, emptyOutput } from './types.ts';

const SK = ts.SyntaxKind;

interface Unit {
  name: string | null;
  kind: SymbolKind;
  node: ts.Node | null;
  start: number;
  end: number;
  cc: number;
  maxNest: number;
  params: number;
  parent?: string;
  exported: boolean;
  async: boolean;
  callback: boolean;
  jsx: boolean;
  parentUnit: Unit | null;
  hal: Halstead;
}

interface Decl {
  name: string;
  pos: number;
  scopeStart: number;
  scopeEnd: number;
  line: number;
  kind: 'variable' | 'function' | 'class';
  topLevel: boolean;
}

const LOGICAL = new Set([
  SK.AmpersandAmpersandToken,
  SK.BarBarToken,
  SK.QuestionQuestionToken,
  SK.AmpersandAmpersandEqualsToken,
  SK.BarBarEqualsToken,
  SK.QuestionQuestionEqualsToken,
]);

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'all', 'options', 'head']);
const ROUTER_OBJ = /(^|\.)(app|router|server|api|apiRouter|route|routes|r|fastify|instance|hono|koa|express|v\d|[a-zA-Z]*(Router|App|Routes|Api|Server))$/;
const NEST_DECORATORS: Record<string, string> = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE', All: 'ALL', Options: 'OPTIONS', Head: 'HEAD' };
const TAINT_RE = /\b(req|request|ctx|context)\s*\.\s*(query|body|params|headers|cookies|originalUrl|url|path|request\s*\.\s*(query|body))\b|\bevent\s*\.\s*(body|queryStringParameters|pathParameters|headers)\b|\bprocess\s*\.\s*argv\b|\blocation\s*\.\s*(search|hash|href)\b|searchParams\s*\.\s*get\s*\(/;
const SQL_RE = /\b(select\s+[\w*]|insert\s+into|update\s+\w+\s+set|delete\s+from|drop\s+table|where\s+\w+\s*=)/i;
const SECRETY_NAME = /(token|secret|password|passwd|salt|nonce|otp|apikey|api_key|session|csrf)/i;

function scriptKindFor(path: string, content: string): ts.ScriptKind {
  const p = path.toLowerCase();
  if (p.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (p.endsWith('.ts') || p.endsWith('.mts') || p.endsWith('.cts')) return ts.ScriptKind.TS;
  if (p.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (p.endsWith('.vue') || p.endsWith('.svelte')) return /<script[^>]*lang=["']ts["']/.test(content) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  // Plain .js often contains JSX in React projects; the JSX variant parses both.
  return ts.ScriptKind.JSX;
}

/** Replace everything outside <script> blocks with whitespace so that positions/lines are preserved. */
function maskSfc(content: string): string {
  const out = content.replace(/[^\n]/g, ' ').split('');
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const start = m.index + m[0].indexOf('>') + 1;
    for (let i = 0; i < m[1].length; i++) out[start + i] = content[start + i];
  }
  return out.join('');
}

function propName(n: ts.PropertyName | ts.BindingName | undefined): string | null {
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) return n.text;
  if (ts.isStringLiteral(n) || ts.isNumericLiteral(n)) return n.text;
  if (ts.isComputedPropertyName(n)) return null;
  return null;
}

function lastName(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) {
    const t = e.getText();
    if (t === 'module.exports') return 'module.exports';
    return e.name.text;
  }
  if (ts.isElementAccessExpression(e) && ts.isStringLiteral(e.argumentExpression)) return e.argumentExpression.text;
  return null;
}

function shortCallee(e: ts.Expression, sf: ts.SourceFile): string {
  const t = e.getText(sf);
  return t.length > 40 ? t.slice(0, 40) + '…' : t;
}

function literalText(e: ts.Expression | undefined): string | null {
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => ':param' + s.literal.text).join('');
  return null;
}

function isLiteralLike(e: ts.Expression): boolean {
  return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isNumericLiteral(e);
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods?.some((m) => m.kind === kind);
}

function isExported(node: ts.Node): boolean {
  try {
    return (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  } catch {
    return false;
  }
}

function isDeclarationName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  switch (p.kind) {
    case SK.VariableDeclaration:
    case SK.FunctionDeclaration:
    case SK.FunctionExpression:
    case SK.ClassDeclaration:
    case SK.ClassExpression:
    case SK.Parameter:
    case SK.MethodDeclaration:
    case SK.PropertyDeclaration:
    case SK.PropertySignature:
    case SK.MethodSignature:
    case SK.GetAccessor:
    case SK.SetAccessor:
    case SK.EnumMember:
    case SK.InterfaceDeclaration:
    case SK.TypeAliasDeclaration:
    case SK.EnumDeclaration:
    case SK.ModuleDeclaration:
    case SK.TypeParameter:
    case SK.PropertyAssignment:
    case SK.JsxAttribute:
    case SK.LabeledStatement:
    case SK.BreakStatement:
    case SK.ContinueStatement:
    case SK.ImportClause:
    case SK.ImportSpecifier:
    case SK.NamespaceImport:
    case SK.ImportEqualsDeclaration:
    case SK.NamespaceExportDeclaration:
      return (p as unknown as { name?: ts.Node }).name === id || p.kind === SK.ImportSpecifier || p.kind === SK.LabeledStatement || p.kind === SK.BreakStatement || p.kind === SK.ContinueStatement;
    case SK.BindingElement: {
      const be = p as ts.BindingElement;
      return be.name === id || be.propertyName === id;
    }
    case SK.PropertyAccessExpression:
      return (p as ts.PropertyAccessExpression).name === id;
    case SK.QualifiedName:
      return (p as ts.QualifiedName).right === id;
    case SK.ExportSpecifier: {
      const es = p as ts.ExportSpecifier;
      // `export { local as exported }`: only the local name is a reference.
      return es.propertyName ? es.name === id : false;
    }
    default:
      return false;
  }
}

export function parseTypeScript(path: string, rawContent: string, isTestFile: boolean, codeLines: number): ParseOutput {
  const out = emptyOutput();
  const isSfc = /\.(vue|svelte)$/i.test(path);
  const isDts = /\.d\.[cm]?ts$/i.test(path);
  const content = isSfc ? maskSfc(rawContent) : rawContent;
  const sf = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKindFor(path, rawContent));
  const diags = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics;
  if (diags && diags.length) out.parseError = `${diags.length} syntax error(s); first: ${ts.flattenDiagnosticMessageText(diags[0].messageText, ' ').slice(0, 120)}`;

  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const hal = new Halstead();
  const identPositions = new Map<string, number[]>();
  const decls: Decl[] = [];
  const importBindings: { local: string; spec: string; line: number; typeOnly: boolean }[] = [];
  const exportedLocals = new Set<string>();
  const exports = new Set<string>();
  const symbols: SymbolInfo[] = [];
  const findings: LocalFinding[] = [];
  const endpoints: RawEndpoint[] = [];
  const httpCalls: HttpCall[] = [];
  const envReads = new Set<string>();
  const imports: RawImport[] = [];
  let testCases = 0;
  let isModule = false;
  let usesChildProcess = false;
  let fileHasJsx = false;
  let topNest = 0;

  const fileUnit: Unit = { name: null, kind: 'function', node: null, start: 0, end: content.length, cc: 0, maxNest: 0, params: 0, exported: false, async: false, callback: false, jsx: false, parentUnit: null, hal: new Halstead() };
  const classStack: string[] = [];
  const classExportStack: boolean[] = [];
  let nestController: string | null = null;

  const addFinding = (f: Omit<LocalFinding, 'line'> & { node?: ts.Node; line?: number }) => {
    const { node, ...rest } = f;
    const line = rest.line ?? (node ? lineOf(node.getStart(sf)) : undefined);
    const endLine = node ? lineOf(node.getEnd()) : undefined;
    findings.push({ ...rest, line, endLine: endLine && line && endLine > line ? endLine : undefined });
  };

  const isTainted = (n: ts.Node | undefined) => !!n && TAINT_RE.test(n.getText(sf));
  const isDynamicString = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    if (ts.isTemplateExpression(e)) return true;
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === SK.PlusToken) return !(isLiteralLike(e.left) && isLiteralLike(e.right));
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) || ts.isElementAccessExpression(e)) return true;
    return false;
  };

  function functionName(node: ts.SignatureDeclaration): { name: string | null; callback: boolean } {
    if (ts.isFunctionDeclaration(node)) return { name: node.name?.text ?? (hasModifier(node, SK.DefaultKeyword) ? 'default' : null), callback: false };
    if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) return { name: propName(node.name), callback: false };
    if (ts.isConstructorDeclaration(node)) return { name: 'constructor', callback: false };
    if (ts.isFunctionExpression(node) && node.name) return { name: node.name.text, callback: false };
    let p: ts.Node = node.parent;
    let child: ts.Node = node;
    while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression?.(p) || ts.isTypeAssertionExpression(p))) {
      child = p;
      p = p.parent;
    }
    if (!p) return { name: null, callback: false };
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return { name: p.name.text, callback: false };
    if (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) return { name: propName(p.name), callback: false };
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === SK.EqualsToken && p.right === child) return { name: lastName(p.left), callback: false };
    if (ts.isExportAssignment(p)) return { name: 'default', callback: false };
    if (ts.isCallExpression(p)) {
      // Wrapped component / hook: const X = memo(() => ...), useCallback(...)
      const gp = p.parent;
      if (gp && ts.isVariableDeclaration(gp) && ts.isIdentifier(gp.name)) return { name: gp.name.text, callback: false };
      if (gp && ts.isExportAssignment(gp)) return { name: 'default', callback: false };
      const first = literalText(p.arguments[0]);
      const callee = shortCallee(p.expression, sf);
      return { name: first != null ? `${callee}(${JSON.stringify(first.slice(0, 50))}) callback` : `${callee}() callback`, callback: true };
    }
    return { name: null, callback: false };
  }

  function recordIdentifier(id: ts.Identifier) {
    if (isDeclarationName(id)) return;
    const name = id.text;
    let arr = identPositions.get(name);
    if (!arr) identPositions.set(name, (arr = []));
    arr.push(id.getStart(sf));
  }

  function collectBindingNames(name: ts.BindingName, acc: { name: string; pos: number; hasRestSibling: boolean }[], hasRest = false) {
    if (ts.isIdentifier(name)) acc.push({ name: name.text, pos: name.getStart(sf), hasRestSibling: hasRest });
    else {
      const rest = ts.isObjectBindingPattern(name) && name.elements.some((e) => !!e.dotDotDotToken);
      for (const el of name.elements) if (ts.isBindingElement(el)) collectBindingNames(el.name, acc, rest);
    }
  }

  function checkUnreachable(statements: ts.NodeArray<ts.Statement>) {
    for (let i = 0; i < statements.length - 1; i++) {
      const s = statements[i];
      if (ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) {
        const next = statements.slice(i + 1).find(
          (n) => !ts.isFunctionDeclaration(n) && !ts.isInterfaceDeclaration(n) && !ts.isTypeAliasDeclaration(n) && !ts.isEmptyStatement(n),
        );
        if (next) {
          addFinding({
            rule: 'quality/unreachable-code',
            category: 'quality',
            severity: 'low',
            confidence: 'confirmed',
            title: 'Unreachable code',
            message: `Statement after \`${s.getText(sf).split('\n')[0].slice(0, 40)}\` can never execute.`,
            node: next,
            suggestion: 'Remove the dead statements or fix the control flow.',
          });
        }
        return;
      }
    }
  }

  function visitCall(node: ts.CallExpression, unit: Unit) {
    const callee = node.expression;
    const calleeText = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.getText(sf) : '';
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    const arg0 = node.arguments[0];

    // --- imports via require / dynamic import
    if (callee.kind === SK.ImportKeyword) {
      const spec = literalText(arg0);
      if (spec != null && !spec.includes(':param')) imports.push({ spec, line: lineOf(node.getStart(sf)), kind: 'dynamic', names: ['*'] });
    } else if (ts.isIdentifier(callee) && callee.text === 'require' && node.arguments.length === 1) {
      const spec = literalText(arg0);
      if (spec != null && !spec.includes(':param')) {
        const names: string[] = [];
        const p = node.parent;
        if (p && ts.isVariableDeclaration(p)) {
          if (ts.isObjectBindingPattern(p.name)) for (const el of p.name.elements) names.push(propName(el.propertyName ?? el.name) ?? '*');
          else names.push('default');
        } else if (p && ts.isPropertyAccessExpression(p)) names.push(p.name.text);
        imports.push({ spec, line: lineOf(node.getStart(sf)), kind: 'require', names });
        if (/^(node:)?child_process$/.test(spec) || spec === 'shelljs' || spec === 'execa') usesChildProcess = true;
      }
    }

    // --- tests
    if (ts.isIdentifier(callee) && (callee.text === 'it' || callee.text === 'test' || callee.text === 'specify') && arg0 && literalText(arg0) != null) testCases++;
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && ['it', 'test'].includes(callee.expression.text) && ['only', 'skip', 'concurrent', 'todo', 'failing'].includes(callee.name.text)) testCases++;
    else if (ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && ts.isIdentifier(callee.expression.expression) && ['it', 'test'].includes(callee.expression.expression.text) && callee.expression.name.text === 'each') testCases++;

    // --- endpoints: app.get('/x', handler)
    if (ts.isPropertyAccessExpression(callee) && HTTP_METHODS.has(method) && arg0) {
      const routePath = literalText(arg0);
      const objText = callee.expression.getText(sf);
      if (routePath != null && /^[/*]/.test(routePath) && node.arguments.length >= 2) {
        if (ROUTER_OBJ.test(objText)) endpoints.push({ method: method === 'del' ? 'DELETE' : method.toUpperCase(), path: routePath, line: lineOf(node.getStart(sf)), framework: 'router', handler: handlerName(node.arguments[node.arguments.length - 1]), confidence: 'heuristic' });
        else if (ts.isCallExpression(callee.expression) && ts.isPropertyAccessExpression(callee.expression.expression) && callee.expression.expression.name.text === 'route') {
          // router.route('/x').get(handler) handled below
        }
      } else if (routePath == null && ts.isCallExpression(callee.expression) && ts.isPropertyAccessExpression(callee.expression.expression) && callee.expression.expression.name.text === 'route') {
        const p = literalText(callee.expression.arguments[0]);
        if (p != null) endpoints.push({ method: method.toUpperCase(), path: p, line: lineOf(node.getStart(sf)), framework: 'router', handler: handlerName(arg0), confidence: 'heuristic' });
      }
    }
    // fastify.route({ method, url })
    if (method === 'route' && arg0 && ts.isObjectLiteralExpression(arg0)) {
      let m: string | null = null;
      let u: string | null = null;
      for (const p of arg0.properties) {
        if (ts.isPropertyAssignment(p)) {
          const k = propName(p.name);
          if (k === 'method') m = literalText(p.initializer) ?? (ts.isArrayLiteralExpression(p.initializer) ? p.initializer.elements.map((e) => literalText(e) ?? '?').join('|') : null);
          if (k === 'url' || k === 'path') u = literalText(p.initializer);
        }
      }
      if (u) endpoints.push({ method: (m ?? 'ANY').toUpperCase(), path: u, line: lineOf(node.getStart(sf)), framework: 'fastify', confidence: 'heuristic' });
    }

    // --- outbound HTTP calls (frontend <-> backend communication)
    if (calleeText === 'fetch' || calleeText === 'window.fetch' || calleeText === '$fetch' || calleeText === 'ofetch' || calleeText === 'useFetch') {
      let m = 'GET';
      const opts = node.arguments[1];
      if (opts && ts.isObjectLiteralExpression(opts)) {
        for (const p of opts.properties) if (ts.isPropertyAssignment(p) && propName(p.name) === 'method') m = (literalText(p.initializer) ?? 'GET').toUpperCase();
      }
      httpCalls.push({ line: lineOf(node.getStart(sf)), method: m, url: literalText(arg0), client: 'fetch' });
    } else if (ts.isPropertyAccessExpression(callee) && HTTP_METHODS.has(method) && /^(axios|api|http|client|this\.http|this\.\$http|\$http|ky|request|instance|apiClient|httpClient|superagent|got)$/i.test(callee.expression.getText(sf))) {
      httpCalls.push({ line: lineOf(node.getStart(sf)), method: method.toUpperCase(), url: literalText(arg0), client: callee.expression.getText(sf) });
    } else if (calleeText === 'axios' && arg0 && ts.isObjectLiteralExpression(arg0)) {
      let u: string | null = null;
      let m = 'GET';
      for (const p of arg0.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const k = propName(p.name);
        if (k === 'url') u = literalText(p.initializer);
        if (k === 'method') m = (literalText(p.initializer) ?? 'GET').toUpperCase();
      }
      httpCalls.push({ line: lineOf(node.getStart(sf)), method: m, url: u, client: 'axios' });
    }

    // --- security sinks
    if (ts.isIdentifier(callee) && callee.text === 'eval') {
      addFinding({ rule: 'security/eval', category: 'security', severity: isTainted(arg0) ? 'critical' : 'high', confidence: 'confirmed', title: 'Use of eval()', message: 'eval() executes arbitrary code. ' + (isTainted(arg0) ? 'Its argument includes request/user input.' : 'Avoid it, especially with dynamic input.'), node, suggestion: 'Replace eval with explicit parsing (e.g. JSON.parse) or a lookup table.' });
    } else if ((calleeText === 'setTimeout' || calleeText === 'setInterval') && arg0 && (ts.isStringLiteral(arg0) || isDynamicString(arg0) && !ts.isIdentifier(arg0) && !ts.isPropertyAccessExpression(arg0) && !ts.isCallExpression(arg0))) {
      addFinding({ rule: 'security/string-timer', category: 'security', severity: 'medium', confidence: 'confirmed', title: `${calleeText} with a string argument`, message: 'Passing a string to timers evaluates it as code.', node, suggestion: 'Pass a function instead of a string.' });
    } else if (/^(vm\.)?(runInNewContext|runInThisContext|runInContext)$/.test(calleeText) || calleeText === 'vm.compileFunction') {
      addFinding({ rule: 'security/vm-exec', category: 'security', severity: 'high', confidence: 'confirmed', title: 'Dynamic code execution via vm', message: `\`${calleeText}\` executes code at runtime; the vm module is not a security sandbox.`, node });
    }
    if (usesChildProcess && /^(exec|execSync)$/.test(method) && arg0 && isDynamicString(arg0)) {
      const tainted = isTainted(arg0);
      addFinding({ rule: 'security/command-injection', category: 'security', severity: tainted ? 'critical' : 'high', confidence: 'heuristic', title: 'Shell command built from dynamic input', message: `\`${method}\` runs its argument through a shell${tainted ? ' and the command includes request input' : ''}; interpolated values may allow command injection.`, node, suggestion: 'Use execFile/spawn with an argument array and validate inputs.' });
    }
    if (/^(query|execute|raw|exec|run|all|get|prepare|\$queryRawUnsafe|\$executeRawUnsafe|queryRaw|whereRaw|sequelize\.query)$/.test(method) && arg0) {
      const unsafeApi = /Unsafe$/.test(method);
      const text = arg0.getText(sf);
      if ((unsafeApi && !isLiteralLike(arg0)) || ((ts.isTemplateExpression(arg0) || (ts.isBinaryExpression(arg0) && arg0.operatorToken.kind === SK.PlusToken)) && SQL_RE.test(text))) {
        const tainted = isTainted(arg0);
        addFinding({ rule: 'security/sql-injection', category: 'security', severity: tainted ? 'critical' : 'high', confidence: 'heuristic', title: 'SQL query built with string interpolation', message: `A SQL string passed to \`${method}\` is built by ${ts.isTemplateExpression(arg0) ? 'template interpolation' : 'concatenation'}${tainted ? ' including request input' : ''}.`, node: arg0, suggestion: 'Use parameterised queries / placeholders instead of interpolating values.' });
      }
    }
    if (/^(readFile|readFileSync|createReadStream|sendFile|download|unlink|unlinkSync|writeFile|writeFileSync|readdir|open)$/.test(method) && arg0 && isTainted(arg0)) {
      addFinding({ rule: 'security/path-traversal', category: 'security', severity: 'high', confidence: 'heuristic', title: 'File path derived from request input', message: `\`${method}\` receives a path that includes request data, which may allow path traversal.`, node: arg0, suggestion: 'Normalise the path and verify it stays inside an allowed base directory.' });
    }
    if (method === 'redirect' && node.arguments.some((a) => isTainted(a))) {
      addFinding({ rule: 'security/open-redirect', category: 'security', severity: 'medium', confidence: 'heuristic', title: 'Redirect target from request input', message: 'Redirecting to a URL taken from the request can enable open-redirect phishing.', node, suggestion: 'Allow-list redirect destinations.' });
    }
    if ((calleeText.endsWith('createHash') || calleeText.endsWith('createHmac')) && arg0) {
      const algo = literalText(arg0)?.toLowerCase();
      if (algo === 'md5' || algo === 'sha1') {
        const ctx = (unit.name ?? '') + ' ' + node.parent.getText(sf).slice(0, 200);
        addFinding({ rule: 'security/weak-hash', category: 'security', severity: /password|passwd|pwd/i.test(ctx) ? 'high' : 'low', confidence: 'confirmed', title: `Weak hash algorithm (${algo})`, message: `${algo.toUpperCase()} is not collision resistant and must not be used for passwords or signatures.`, node, suggestion: 'Use SHA-256+ for integrity, and bcrypt/scrypt/argon2 for passwords.' });
      }
    }
    if (calleeText === 'Math.random') {
      let holder: string | null = null;
      for (let p: ts.Node | undefined = node.parent, i = 0; p && i < 6 && !holder; p = p.parent, i++) {
        if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) holder = p.name.text;
        else if (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) holder = propName(p.name);
        else if (ts.isBinaryExpression(p) && p.operatorToken.kind === SK.EqualsToken) holder = lastName(p.left);
      }
      const ctxName = holder ?? unit.name;
      if (ctxName && SECRETY_NAME.test(ctxName)) {
        addFinding({ rule: 'security/insecure-random', category: 'security', severity: 'medium', confidence: 'heuristic', title: 'Math.random() used for a security value', message: `Math.random() is used for \`${ctxName}\`, which looks security-sensitive; it is not cryptographically secure.`, node, suggestion: 'Use crypto.randomBytes / crypto.getRandomValues.' });
      }
    }
    if ((method === 'write' || method === 'writeln') && /^document\./.test(calleeText)) {
      addFinding({ rule: 'security/document-write', category: 'security', severity: 'medium', confidence: 'confirmed', title: 'document.write()', message: 'document.write with dynamic content can introduce XSS.', node });
    }
    if (method === 'insertAdjacentHTML' && node.arguments[1] && !isLiteralLike(node.arguments[1])) {
      addFinding({ rule: 'security/xss-html', category: 'security', severity: 'medium', confidence: 'heuristic', title: 'Dynamic HTML insertion', message: 'insertAdjacentHTML with non-literal content can introduce XSS.', node, suggestion: 'Sanitise the HTML (e.g. DOMPurify) or use textContent.' });
    }
    if (calleeText === 'localStorage.setItem' && arg0 && /token|jwt|auth|session/i.test(literalText(arg0) ?? '')) {
      addFinding({ rule: 'security/token-localstorage', category: 'security', severity: 'low', confidence: 'heuristic', title: 'Auth token stored in localStorage', message: 'Tokens in localStorage are readable by any script on the page (XSS exposure).', node, suggestion: 'Prefer httpOnly, secure cookies for session tokens.' });
    }
    if (/^(unserialize|deserialize)$/.test(method) && /serialize/.test(calleeText)) {
      addFinding({ rule: 'security/unsafe-deserialization', category: 'security', severity: 'high', confidence: 'heuristic', title: 'Unsafe deserialisation', message: `\`${calleeText}\` can execute code embedded in serialised data.`, node });
    }
  }

  function handlerName(e: ts.Expression | undefined): string | undefined {
    if (!e) return undefined;
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) return e.getText(sf).slice(0, 60);
    return undefined;
  }

  function enterUnit(node: ts.SignatureDeclaration, parent: Unit): Unit {
    const { name, callback } = functionName(node);
    let kind: SymbolKind = 'function';
    if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) kind = 'method';
    else if (ts.isConstructorDeclaration(node)) kind = 'constructor';
    else if (classStack.length && node.parent && ts.isPropertyDeclaration(node.parent)) kind = 'method';
    const params = node.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === 'this')).length;
    let exported = false;
    if (ts.isFunctionDeclaration(node)) exported = isExported(node);
    else if (node.parent && ts.isVariableDeclaration(node.parent)) exported = isExported(node.parent);
    else if ((kind === 'method' || kind === 'constructor') && classExportStack[classExportStack.length - 1]) {
      exported = !hasModifier(node, SK.PrivateKeyword) && !hasModifier(node, SK.ProtectedKeyword) && !(name ?? '').startsWith('#');
    }
    return {
      name,
      kind,
      node,
      start: node.getStart(sf),
      end: node.getEnd(),
      cc: 1,
      maxNest: 0,
      params,
      parent: kind === 'method' || kind === 'constructor' ? classStack[classStack.length - 1] : undefined,
      exported,
      async: hasModifier(node, SK.AsyncKeyword),
      callback,
      jsx: false,
      parentUnit: parent,
      hal: new Halstead(),
    };
  }

  function exitUnit(u: Unit) {
    const startLine = lineOf(u.start);
    const endLine = lineOf(u.end);
    const lines = endLine - startLine + 1;
    if (u.jsx && u.parentUnit) u.parentUnit.jsx = true;
    const record = u.name && (!u.callback || lines >= 4 || u.cc >= 3);
    if (!record) {
      // Fold tiny anonymous callbacks into their enclosing function.
      if (u.parentUnit) {
        u.parentUnit.cc += u.cc - 1;
        u.parentUnit.maxNest = Math.max(u.parentUnit.maxNest, u.maxNest);
        u.parentUnit.hal.merge(u.hal);
      }
      return;
    }
    let kind = u.kind;
    if (kind === 'function' && u.jsx && /^[A-Z]/.test(u.name!)) kind = 'component';
    symbols.push({
      name: u.name!,
      kind,
      startLine,
      endLine,
      lines,
      parent: u.parent,
      exported: u.exported || exportedLocals.has(u.name!),
      async: u.async || undefined,
      params: u.params,
      complexity: u.cc,
      maxNesting: u.maxNest,
      maintainability: maintainabilityIndex(u.hal.volume(), u.cc, lines) ?? undefined,
      isTest: isTestFile && u.callback && /^(it|test|specify)\b/.test(u.name!) ? true : undefined,
    });
  }

  function visit(node: ts.Node, unit: Unit, nest: number): void {
    const k = node.kind;

    // Halstead (AST based): identifiers/literals are operands, other node kinds are operators.
    {
      // Counted for the file and for the enclosing function (per-function maintainability).
      const uh = unit.hal;
      let key: string;
      let operand = true;
      if (k === SK.Identifier || k === SK.PrivateIdentifier) key = (node as ts.Identifier).text;
      else if (k === SK.StringLiteral || k === SK.NumericLiteral || k === SK.NoSubstitutionTemplateLiteral || k === SK.BigIntLiteral || k === SK.RegularExpressionLiteral) key = (node as ts.LiteralLikeNode).text;
      else if (k === SK.TrueKeyword || k === SK.FalseKeyword || k === SK.NullKeyword || k === SK.ThisKeyword || k === SK.UndefinedKeyword) key = String(k);
      else {
        operand = false;
        if (k === SK.BinaryExpression) key = 'b' + (node as ts.BinaryExpression).operatorToken.kind;
        else if (k === SK.PrefixUnaryExpression || k === SK.PostfixUnaryExpression) key = 'u' + (node as ts.PrefixUnaryExpression).operator;
        else key = 'k' + k;
      }
      if (operand) {
        hal.operand(key);
        uh.operand(key);
      } else {
        hal.op(key);
        uh.op(key);
      }
    }

    if (k === SK.Block || k === SK.SourceFile || k === SK.CaseClause || k === SK.DefaultClause || k === SK.ModuleBlock) {
      checkUnreachable((node as ts.Block).statements);
    }

    switch (k) {
      case SK.Identifier:
        recordIdentifier(node as ts.Identifier);
        return;
      case SK.IfStatement: {
        const s = node as ts.IfStatement;
        unit.cc++;
        const n2 = nest + 1;
        if (unit === fileUnit) topNest = Math.max(topNest, n2);
        else unit.maxNest = Math.max(unit.maxNest, n2);
        visit(s.expression, unit, nest);
        visit(s.thenStatement, unit, n2);
        if (s.elseStatement) visit(s.elseStatement, unit, ts.isIfStatement(s.elseStatement) ? nest : n2);
        return;
      }
      case SK.ConditionalExpression:
      case SK.CaseClause:
      case SK.CatchClause:
        unit.cc++;
        if (k === SK.CatchClause) {
          const cc = node as ts.CatchClause;
          if (cc.block.statements.length === 0 && !/\/\/|\/\*/.test(cc.block.getText(sf))) {
            addFinding({ rule: 'quality/empty-catch', category: 'quality', severity: 'low', confidence: 'confirmed', title: 'Empty catch block', message: 'Errors are silently swallowed here.', node, suggestion: 'Log, rethrow, or document why the error is ignored.' });
          }
        }
        break;
      case SK.ForStatement:
      case SK.ForInStatement:
      case SK.ForOfStatement:
      case SK.WhileStatement:
      case SK.DoStatement:
        unit.cc++;
        break;
      case SK.BinaryExpression: {
        const b = node as ts.BinaryExpression;
        if (LOGICAL.has(b.operatorToken.kind)) unit.cc++;
        // innerHTML = <dynamic>
        if (b.operatorToken.kind === SK.EqualsToken && ts.isPropertyAccessExpression(b.left) && /^(innerHTML|outerHTML)$/.test(b.left.name.text) && !isLiteralLike(b.right)) {
          addFinding({ rule: 'security/xss-html', category: 'security', severity: isTainted(b.right) ? 'high' : 'medium', confidence: 'heuristic', title: `Assignment to ${b.left.name.text}`, message: 'Setting HTML from a non-literal value can introduce cross-site scripting.', node, suggestion: 'Use textContent, or sanitise with a vetted library before inserting HTML.' });
        }
        if (b.operatorToken.kind === SK.EqualsToken && /process\.env\.NODE_TLS_REJECT_UNAUTHORIZED|process\.env\[["']NODE_TLS_REJECT_UNAUTHORIZED["']\]/.test(b.left.getText(sf)) && /["']?0["']?/.test(b.right.getText(sf))) {
          addFinding({ rule: 'security/tls-disabled', category: 'security', severity: 'high', confidence: 'confirmed', title: 'TLS certificate verification disabled', message: 'NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate validation for the whole process.', node });
        }
        // CommonJS exports
        if (b.operatorToken.kind === SK.EqualsToken) {
          const lt = b.left.getText(sf);
          if (lt === 'module.exports') {
            exports.add('default');
            isModule = true;
            if (ts.isObjectLiteralExpression(b.right)) for (const p of b.right.properties) { const nm = p.name && propName(p.name as ts.PropertyName); if (nm) exports.add(nm); }
            else if (ts.isIdentifier(b.right)) exportedLocals.add(b.right.text);
          } else if (/^(module\.)?exports\.[\w$]+$/.test(lt)) {
            exports.add(lt.split('.').pop()!);
            isModule = true;
          }
        }
        break;
      }
      case SK.SwitchStatement:
      case SK.TryStatement:
        break;
      case SK.DebuggerStatement:
        addFinding({ rule: 'quality/debugger', category: 'quality', severity: 'low', confidence: 'confirmed', title: 'debugger statement', message: 'A debugger statement is left in the code.', node });
        break;
      case SK.JsxElement:
      case SK.JsxSelfClosingElement:
      case SK.JsxFragment:
        unit.jsx = true;
        fileHasJsx = true;
        break;
      case SK.JsxAttribute: {
        const a = node as ts.JsxAttribute;
        if (ts.isIdentifier(a.name) && a.name.text === 'dangerouslySetInnerHTML' && !/sanitize|purify/i.test(a.getText(sf))) {
          addFinding({ rule: 'security/xss-react', category: 'security', severity: 'medium', confidence: 'heuristic', title: 'dangerouslySetInnerHTML', message: 'Raw HTML is rendered without visible sanitisation.', node, suggestion: 'Sanitise the HTML (e.g. DOMPurify.sanitize) before rendering.' });
        }
        break;
      }
      case SK.PropertyAssignment: {
        const pa = node as ts.PropertyAssignment;
        const nm = propName(pa.name);
        if (nm === 'rejectUnauthorized' && pa.initializer.kind === SK.FalseKeyword) {
          addFinding({ rule: 'security/tls-disabled', category: 'security', severity: 'high', confidence: 'confirmed', title: 'TLS certificate verification disabled', message: '`rejectUnauthorized: false` accepts any certificate, enabling man-in-the-middle attacks.', node, suggestion: 'Remove it, or supply the correct CA instead.' });
        }
        if (nm === 'origin' && ts.isObjectLiteralExpression(pa.parent) && literalText(pa.initializer) === '*' && pa.parent.properties.some((p) => ts.isPropertyAssignment(p) && propName(p.name) === 'credentials' && p.initializer.kind === SK.TrueKeyword)) {
          addFinding({ rule: 'security/cors-wildcard-credentials', category: 'security', severity: 'medium', confidence: 'confirmed', title: 'CORS wildcard origin with credentials', message: 'A wildcard origin combined with credentials is insecure (and rejected by browsers).', node: pa.parent });
        }
        break;
      }
      case SK.PropertyAccessExpression: {
        const pa = node as ts.PropertyAccessExpression;
        const objText = pa.expression.getText(sf);
        if (objText === 'process.env' || objText === 'import.meta.env') envReads.add(pa.name.text);
        break;
      }
      case SK.ElementAccessExpression: {
        const ea = node as ts.ElementAccessExpression;
        if (ea.expression.getText(sf) === 'process.env' && ts.isStringLiteral(ea.argumentExpression)) envReads.add(ea.argumentExpression.text);
        break;
      }
      case SK.CallExpression:
        visitCall(node as ts.CallExpression, unit);
        break;
      case SK.NewExpression: {
        const ne = node as ts.NewExpression;
        if (ts.isIdentifier(ne.expression) && ne.expression.text === 'Function') {
          addFinding({ rule: 'security/new-function', category: 'security', severity: 'high', confidence: 'confirmed', title: 'new Function()', message: 'Constructing functions from strings is equivalent to eval().', node });
        }
        break;
      }
      case SK.ImportDeclaration: {
        isModule = true;
        const d = node as ts.ImportDeclaration;
        if (!ts.isStringLiteral(d.moduleSpecifier)) return;
        const spec = d.moduleSpecifier.text;
        const line = lineOf(d.getStart(sf));
        const names: string[] = [];
        const clause = d.importClause;
        const clauseTypeOnly = !!clause?.isTypeOnly;
        let allTypeOnly = clauseTypeOnly;
        if (clause) {
          if (clause.name) {
            names.push('default');
            importBindings.push({ local: clause.name.text, spec, line, typeOnly: clauseTypeOnly });
          }
          const nb = clause.namedBindings;
          if (nb && ts.isNamespaceImport(nb)) {
            names.push('*');
            importBindings.push({ local: nb.name.text, spec, line, typeOnly: clauseTypeOnly });
          } else if (nb && ts.isNamedImports(nb)) {
            if (nb.elements.length) allTypeOnly = clauseTypeOnly || nb.elements.every((e) => e.isTypeOnly);
            for (const el of nb.elements) {
              names.push((el.propertyName ?? el.name).text);
              importBindings.push({ local: el.name.text, spec, line, typeOnly: clauseTypeOnly || el.isTypeOnly });
            }
          }
        }
        imports.push({ spec, line, kind: 'static', names, typeOnly: allTypeOnly || undefined });
        if (/^(node:)?child_process$/.test(spec) || spec === 'shelljs' || spec === 'execa') usesChildProcess = true;
        return; // do not count import bindings as references
      }
      case SK.ImportEqualsDeclaration: {
        const d = node as ts.ImportEqualsDeclaration;
        if (ts.isExternalModuleReference(d.moduleReference) && ts.isStringLiteral(d.moduleReference.expression)) {
          isModule = true;
          imports.push({ spec: d.moduleReference.expression.text, line: lineOf(d.getStart(sf)), kind: 'require', names: ['default'] });
          importBindings.push({ local: d.name.text, spec: d.moduleReference.expression.text, line: lineOf(d.getStart(sf)), typeOnly: d.isTypeOnly });
        }
        return;
      }
      case SK.ExportDeclaration: {
        isModule = true;
        const d = node as ts.ExportDeclaration;
        const names: string[] = [];
        if (d.exportClause && ts.isNamedExports(d.exportClause)) {
          for (const el of d.exportClause.elements) {
            exports.add(el.name.text);
            names.push((el.propertyName ?? el.name).text);
            if (!d.moduleSpecifier) exportedLocals.add((el.propertyName ?? el.name).text);
          }
        } else if (d.exportClause && ts.isNamespaceExport(d.exportClause)) {
          exports.add(d.exportClause.name.text);
          names.push('*');
        } else names.push('*');
        if (d.moduleSpecifier && ts.isStringLiteral(d.moduleSpecifier)) {
          imports.push({ spec: d.moduleSpecifier.text, line: lineOf(d.getStart(sf)), kind: 'reexport', names, typeOnly: d.isTypeOnly || undefined });
          if (!d.exportClause) exports.add('*');
          return;
        }
        break;
      }
      case SK.ExportAssignment:
        isModule = true;
        exports.add('default');
        break;
      case SK.Decorator: {
        // NestJS: @Get('path') on controller methods
        const d = node as ts.Decorator;
        if (ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression)) {
          const dn = d.expression.expression.text;
          if (dn === 'Controller') nestController = literalText(d.expression.arguments[0]) ?? '';
          else if (NEST_DECORATORS[dn] && d.parent && ts.isMethodDeclaration(d.parent)) {
            const sub = literalText(d.expression.arguments[0]) ?? '';
            const prefix = nestController ?? '';
            const full = ('/' + [prefix, sub].filter(Boolean).join('/')).replace(/\/+/g, '/');
            endpoints.push({ method: NEST_DECORATORS[dn], path: full, line: lineOf(d.getStart(sf)), framework: 'nestjs', handler: propName(d.parent.name) ?? undefined, confidence: 'confirmed' });
          }
        }
        break;
      }
    }

    // Declarations for unused-binding analysis.
    if (ts.isVariableDeclaration(node) && !isDts && !isSfc) {
      const stmt = node.parent?.parent;
      const exported = stmt && ts.isVariableStatement(stmt) && isExported(stmt);
      const isForInit = node.parent?.parent && (ts.isForOfStatement(node.parent.parent) || ts.isForInStatement(node.parent.parent) || ts.isForStatement(node.parent.parent));
      const ambient = stmt && ts.isVariableStatement(stmt) && hasModifier(stmt, SK.DeclareKeyword);
      const isCatchBinding = node.parent && ts.isCatchClause(node.parent);
      if (!exported && !isForInit && !ambient && !isCatchBinding) {
        const acc: { name: string; pos: number; hasRestSibling: boolean }[] = [];
        collectBindingNames(node.name, acc);
        for (const b of acc) {
          if (b.hasRestSibling || b.name.startsWith('_')) continue;
          decls.push({ name: b.name, pos: b.pos, scopeStart: unit.start, scopeEnd: unit.end, line: lineOf(b.pos), kind: 'variable', topLevel: unit === fileUnit });
        }
      }
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && !isDts && !isSfc && !isExported(node) && !hasModifier(node, SK.DeclareKeyword) && !node.name.text.startsWith('_')) {
      decls.push({ name: node.name.text, pos: node.name.getStart(sf), scopeStart: unit.start, scopeEnd: unit.end, line: lineOf(node.name.getStart(sf)), kind: ts.isFunctionDeclaration(node) ? 'function' : 'class', topLevel: unit === fileUnit });
    }

    // Exports via modifiers.
    if (ts.canHaveModifiers(node) && hasModifier(node, SK.ExportKeyword)) {
      isModule = true;
      if (hasModifier(node, SK.DefaultKeyword)) exports.add('default');
      else if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          const acc: { name: string; pos: number; hasRestSibling: boolean }[] = [];
          collectBindingNames(d.name, acc);
          acc.forEach((a) => exports.add(a.name));
        }
      } else {
        const nm = (node as ts.DeclarationStatement).name;
        if (nm && ts.isIdentifier(nm)) exports.add(nm.text);
      }
    }

    // Classes and type-level declarations.
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      let name = node.name?.text ?? null;
      if (!name && node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) name = node.parent.name.text;
      if (!name && hasModifier(node, SK.DefaultKeyword)) name = 'default';
      const methods = node.members.filter((m) => ts.isMethodDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m) || ts.isConstructorDeclaration(m) || (ts.isPropertyDeclaration(m) && m.initializer && (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer)))).length;
      const fields = node.members.filter((m) => ts.isPropertyDeclaration(m) && !(m.initializer && (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer)))).length;
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      symbols.push({ name: name ?? '<anonymous class>', kind: 'class', startLine, endLine, lines: endLine - startLine + 1, exported: isExported(node) || (name ? exportedLocals.has(name) : false), methods, fields });
      classStack.push(name ?? '<anonymous class>');
      classExportStack.push(isExported(node) || (name ? exportedLocals.has(name) : false));
      const prevController = nestController;
      // Decorators are visited first so @Controller prefix is known before methods.
      const mods = ts.getDecorators(node) ?? [];
      for (const d of mods) visit(d, unit, nest);
      ts.forEachChild(node, (c) => {
        if (c.kind !== SK.Decorator) visit(c, unit, nest);
      });
      nestController = prevController;
      classStack.pop();
      classExportStack.pop();
      return;
    }
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node) || (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name))) {
      const startLine = lineOf(node.getStart(sf));
      const endLine = lineOf(node.getEnd());
      const kind: SymbolKind = ts.isInterfaceDeclaration(node) ? 'interface' : ts.isTypeAliasDeclaration(node) ? 'type' : ts.isEnumDeclaration(node) ? 'enum' : 'module';
      symbols.push({ name: (node.name as ts.Identifier).text, kind, startLine, endLine, lines: endLine - startLine + 1, exported: isExported(node) });
    }

    // Function-like nodes open a new complexity unit.
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
      if (!(node as ts.FunctionLikeDeclaration).body) {
        // overload signatures / abstract methods
        ts.forEachChild(node, (c) => visit(c, unit, nest));
        return;
      }
      const u = enterUnit(node, unit);
      ts.forEachChild(node, (c) => visit(c, u, 0));
      exitUnit(u);
      return;
    }

    const nests = k === SK.ForStatement || k === SK.ForInStatement || k === SK.ForOfStatement || k === SK.WhileStatement || k === SK.DoStatement || k === SK.SwitchStatement || k === SK.TryStatement || k === SK.CatchClause;
    const n2 = nests ? nest + 1 : nest;
    if (nests) {
      if (unit === fileUnit) topNest = Math.max(topNest, n2);
      else unit.maxNest = Math.max(unit.maxNest, n2);
    }
    ts.forEachChild(node, (c) => visit(c, unit, n2));
  }

  // Pre-pass: names exported later via `export { a, b }` or `module.exports = X`.
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) exportedLocals.add((el.propertyName ?? el.name).text);
    } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.left.getText(sf) === 'module.exports' && ts.isIdentifier(st.expression.right)) {
      exportedLocals.add(st.expression.right.text);
    }
  }
  visit(sf, fileUnit, 0);

  // Unused imports (AST-confirmed: the local binding is never referenced).
  if (!isSfc && !isDts) {
    for (const b of importBindings) {
      if (identPositions.has(b.local)) continue;
      if (b.local === 'React' && fileHasJsx) continue;
      if (b.local === 'h' && fileHasJsx) continue;
      findings.push({ rule: 'quality/unused-import', category: 'quality', severity: 'low', confidence: 'confirmed', title: 'Unused import', message: `\`${b.local}\` is imported from '${b.spec}' but never used.`, line: b.line, symbol: b.local, suggestion: 'Remove the unused import.' });
    }
    // Unused local declarations.
    for (const d of decls) {
      const positions = identPositions.get(d.name);
      const used = positions?.some((p) => p !== d.pos && p >= d.scopeStart && p <= d.scopeEnd);
      if (used || exportedLocals.has(d.name)) continue;
      const scriptGlobal = d.topLevel && !isModule;
      findings.push({
        rule: d.kind === 'variable' ? 'quality/unused-variable' : 'quality/unused-declaration',
        category: 'quality',
        severity: 'low',
        confidence: scriptGlobal ? 'heuristic' : 'confirmed',
        title: d.kind === 'variable' ? 'Unused variable' : `Unused ${d.kind}`,
        message: `\`${d.name}\` is declared but never referenced${d.topLevel ? ' in this module' : ' in its scope'}.${scriptGlobal ? ' (Non-module script: it may be used as a global elsewhere.)' : ''}`,
        line: d.line,
        symbol: d.name,
        suggestion: 'Remove it, or prefix with _ if it is intentionally unused.',
      });
    }
  }

  // Mark symbols exported via `export { a }`.
  for (const s of symbols) if (!s.exported && exportedLocals.has(s.name)) s.exported = true;

  symbols.sort((a, b) => a.startLine - b.startLine);
  out.symbols = symbols;
  out.imports = imports;
  out.exports = [...exports];
  out.findings = findings;
  out.endpoints = endpoints;
  out.httpCalls = httpCalls;
  out.envReads = [...envReads];
  out.testCases = testCases;
  out.jsx = fileHasJsx;
  out.isModule = isModule;
  out.complexity = summarizeComplexity(symbols, fileUnit.cc, topNest, hal.volume(), codeLines);
  out.declared = symbols.filter((s) => !s.parent).map((s) => s.name);
  return out;
}
