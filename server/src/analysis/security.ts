import path from 'node:path/posix';
import type { Severity } from '../../../shared/types.ts';
import type { LocalFinding } from './parsers/types.ts';

/**
 * Basic security scanning: hard-coded secrets (all text files) and risky-pattern rules for languages that are not
 * covered by the TypeScript AST rules. This is a best-effort scanner, not a complete security audit.
 *
 * Detected secret values never leave this module: findings carry a masked evidence string, and `redactSecrets`
 * is used by every code path that serves file content (source preview, search snippets, assistant context, reports).
 */

interface SecretRule {
  id: string;
  label: string;
  re: RegExp;
  severity: Severity;
  /** Capture group holding the secret value (0 = whole match). */
  group?: number;
  /** Visible, non-secret prefix length kept when masking (e.g. "AKIA"). */
  keep?: number;
  /** Skip entropy/placeholder checks (pattern is specific enough). */
  specific?: boolean;
}

const SECRET_RULES: SecretRule[] = [
  { id: 'private-key', label: 'Private key', re: /-----BEGIN ((?:RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED) )?PRIVATE KEY( BLOCK)?-----/g, severity: 'critical', specific: true, keep: 0 },
  { id: 'aws-access-key', label: 'AWS access key ID', re: /\b((?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[0-9A-Z]{16})\b/g, severity: 'critical', group: 1, keep: 4, specific: true },
  { id: 'aws-secret-key', label: 'AWS secret access key', re: /aws_?secret_?(?:access_?)?key["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})\b/gi, severity: 'critical', group: 1, specific: true },
  { id: 'github-token', label: 'GitHub token', re: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b/g, severity: 'critical', group: 1, keep: 4, specific: true },
  { id: 'gitlab-token', label: 'GitLab token', re: /\b(glpat-[A-Za-z0-9_-]{20,})\b/g, severity: 'critical', group: 1, keep: 6, specific: true },
  { id: 'slack-token', label: 'Slack token', re: /\b(xox[abposr]-[A-Za-z0-9-]{10,})\b/g, severity: 'high', group: 1, keep: 5, specific: true },
  { id: 'slack-webhook', label: 'Slack webhook URL', re: /(https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9_]+\/B[A-Za-z0-9_]+\/[A-Za-z0-9_]+)/g, severity: 'high', group: 1, keep: 31, specific: true },
  { id: 'stripe-live', label: 'Stripe live secret key', re: /\b((?:sk|rk)_live_[0-9a-zA-Z]{20,})\b/g, severity: 'critical', group: 1, keep: 8, specific: true },
  { id: 'stripe-test', label: 'Stripe test secret key', re: /\b((?:sk|rk)_test_[0-9a-zA-Z]{20,})\b/g, severity: 'low', group: 1, keep: 8, specific: true },
  { id: 'google-api-key', label: 'Google API key', re: /\b(AIza[0-9A-Za-z_-]{35})\b/g, severity: 'high', group: 1, keep: 4, specific: true },
  { id: 'anthropic-key', label: 'Anthropic API key', re: /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g, severity: 'critical', group: 1, keep: 7, specific: true },
  { id: 'openai-key', label: 'OpenAI API key', re: /\b(sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{40,})\b/g, severity: 'critical', group: 1, keep: 3, specific: true },
  { id: 'sendgrid-key', label: 'SendGrid API key', re: /\b(SG\.[A-Za-z0-9_-]{20,24}\.[A-Za-z0-9_-]{39,50})\b/g, severity: 'high', group: 1, keep: 3, specific: true },
  { id: 'twilio-key', label: 'Twilio API key', re: /\b(SK[0-9a-f]{32})\b/g, severity: 'high', group: 1, keep: 2, specific: true },
  { id: 'npm-token', label: 'npm access token', re: /\b(npm_[A-Za-z0-9]{36})\b/g, severity: 'high', group: 1, keep: 4, specific: true },
  { id: 'pypi-token', label: 'PyPI token', re: /\b(pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,})\b/g, severity: 'high', group: 1, keep: 5, specific: true },
  { id: 'jwt', label: 'JSON Web Token', re: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, severity: 'medium', group: 1, keep: 3, specific: true },
  {
    id: 'connection-string',
    label: 'Credentials in connection string',
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver|ftp|smtp)s?:\/\/[^:/\s"'@]{1,64}:)([^@\s"'/]{3,128})@/gi,
    severity: 'high',
    group: 2,
  },
  {
    id: 'generic-secret',
    label: 'Hard-coded secret',
    re: /\b([A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|secret[_-]?key|signing[_-]?key|encryption[_-]?key)[A-Za-z0-9_-]*)["']?\s*(?::=|=>|[:=])\s*(?:[a-z]*\()?\s*["'`]([^"'`\s]{8,200})["'`]/gi,
    severity: 'high',
    group: 2,
  },
];

const PLACEHOLDER = /^(?:x+|\*+|\.+|-+|<[^>]*>|\{\{.*\}\}|\$\{.*\}|%\(?[\w]*\)?s?|changeme|change_me|change-me|password\d*|secret\d*|example\w*|sample\w*|test\w*|dummy\w*|fake\w*|placeholder\w*|your[\w-]*|my[\w-]*|todo|null|none|undefined|redacted|hidden|replace[\w-]*|insert[\w-]*|enter[\w-]*|abc123\w*|123456\w*|qwerty\w*|foo\w*|bar\w*|admin\w*|pass\w*|demo\w*|default\w*|string|value|token|key|\w+_here|.*xxxx.*|.*\.\.\..*)$/i;
const CODE_LIKE = /^(?:process\.env|os\.environ|env\(|getenv|import\.meta|config\.|settings\.|self\.|this\.|ENV\[|System\.getenv)|[(){}[\]]|^\$\w+$|^%\w+%$|^[A-Z_]{3,}$|^\w+\.\w+\(/;

function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function looksLikeRealSecret(value: string, key: string): boolean {
  if (PLACEHOLDER.test(value) || CODE_LIKE.test(value)) return false;
  if (/^(true|false|yes|no|on|off|\d+)$/i.test(value)) return false;
  if (/^(https?:\/\/|\/|\.\/|[a-z]+:\/\/)/i.test(value) && !/[:@]/.test(value.replace(/^[a-z]+:\/\//i, ''))) return false;
  if (/\s/.test(value)) return false;
  // Field names / i18n keys rather than values: "password_confirmation", "auth.password.label"
  if (/^[a-z][a-z0-9]*([._-][a-z0-9]+)+$/.test(value) && value.length < 40) return false;
  if (/(?:^|_)(?:field|label|name|type|input|placeholder|path|url|header|param|column|policy|prompt|hint|message|error|regex|pattern|file|prefix|suffix|length|len|min|max|count|size|format|kind|env|var|setting|id)s?$/i.test(key)) return false;
  return entropy(value) >= 3.0 && /[a-z]/i.test(value) && (/\d/.test(value) || /[A-Z]/.test(value) || /[^A-Za-z0-9]/.test(value));
}

export interface SecretMatch {
  rule: string;
  label: string;
  severity: Severity;
  line: number;
  /** Offsets of the secret value inside the line (UTF-16). */
  start: number;
  end: number;
  masked: string;
}

function mask(value: string, keep = 0): string {
  const k = Math.min(keep, Math.max(0, value.length - 4));
  return value.slice(0, k) + '•'.repeat(Math.min(12, Math.max(4, value.length - k)));
}

/** Finds secrets line by line. Only offsets and masked strings are returned. */
export function findSecrets(text: string, isEnvFile = false): SecretMatch[] {
  const out: SecretMatch[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 4000) continue;
    const taken: [number, number][] = [];
    for (const r of SECRET_RULES) {
      r.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = r.re.exec(line))) {
        const g = r.group ?? 0;
        const value = m[g];
        if (!value) continue;
        const start = m.index + (g === 0 ? 0 : m[0].indexOf(value, g === 2 ? m[1].length : 0));
        const end = start + value.length;
        if (taken.some(([s, e]) => start < e && end > s)) continue;
        if (!r.specific && !looksLikeRealSecret(value, m[1] ?? '')) continue;
        taken.push([start, end]);
        out.push({ rule: r.id, label: r.label, severity: r.severity, line: i + 1, start, end, masked: r.id === 'private-key' ? m[0] : mask(value, r.keep) });
      }
    }
    if (isEnvFile) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/.exec(line);
      if (m) {
        let v = m[2].trim();
        const quoted = /^(["'])(.*)\1$/.exec(v);
        if (quoted) v = quoted[2];
        const start = line.indexOf(v, line.indexOf('=') + 1);
        if (v && start >= 0 && !taken.some(([s, e]) => start < e && start + v.length > s) && /(?:key|secret|token|password|passwd|pwd|credential|auth|private|dsn|database_url|conn)/i.test(m[1]) && looksLikeRealSecret(v, '')) {
          out.push({ rule: 'env-secret', label: 'Secret in environment file', severity: 'high', line: i + 1, start, end: start + v.length, masked: mask(v) });
        }
      }
    }
  }
  return out;
}

const ENV_FILE = /(^|\/)\.env(\.[\w.-]+)?$|(^|\/)[\w.-]+\.env$/i;
const ENV_EXAMPLE = /(example|sample|template|dist|defaults?|schema)$/i;
export const isEnvFile = (p: string) => ENV_FILE.test(p) && !ENV_EXAMPLE.test(p);

/**
 * Returns the text with every detected secret value masked. For committed environment files every assigned value
 * is masked, because their values are configuration secrets by convention.
 */
export function redactSecrets(filePath: string, text: string): string {
  const env = isEnvFile(filePath);
  const lines = text.split('\n');
  const matches = findSecrets(text, env);
  const byLine = new Map<number, SecretMatch[]>();
  for (const m of matches) {
    const a = byLine.get(m.line);
    if (a) a.push(m);
    else byLine.set(m.line, [m]);
  }
  // A value detected once is masked wherever else it appears in the file: shell examples without "=", comments,
  // printed command output. Values shorter than 8 characters are not propagated to avoid masking ordinary words.
  const values = new Map<string, string>();
  for (const m of matches) {
    if (m.rule === 'private-key') continue;
    const v = lines[m.line - 1].slice(m.start, m.end);
    if (v.length >= 8 && !values.has(v)) values.set(v, m.label);
  }
  const byLength = [...values].sort((a, b) => b[0].length - a[0].length);
  let inKey = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // Private key bodies: mask everything between BEGIN and END.
    if (/-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/.test(line)) {
      inKey = !/-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----/.test(line);
      lines[i] = line.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----).*/, '$1 [REDACTED]');
      continue;
    }
    if (inKey) {
      if (/-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----/.test(line)) {
        inKey = false;
        lines[i] = line.replace(/^.*?(-----END)/, '$1');
      } else lines[i] = '[REDACTED]';
      continue;
    }
    const ms = byLine.get(i + 1);
    if (ms) {
      for (const m of [...ms].sort((a, b) => b.start - a.start)) line = line.slice(0, m.start) + `[REDACTED ${m.label}]` + line.slice(m.end);
    }
    for (const [v, label] of byLength) if (line.includes(v)) line = line.split(v).join(`[REDACTED ${label}]`);
    if (env) {
      const m = /^(\s*(?:export\s+)?[A-Za-z_][\w.]*\s*=\s*)(.+)$/.exec(line);
      if (m && !/^\s*#/.test(line) && !m[2].startsWith('[REDACTED')) line = m[1] + '[REDACTED value]';
    }
    lines[i] = line;
  }
  return lines.join('\n');
}

/* ---------------- pattern rules for non-TypeScript languages ---------------- */

interface PatternRule {
  rule: string;
  langs: string[];
  re: RegExp;
  severity: Severity;
  confidence: 'confirmed' | 'heuristic';
  title: string;
  message: string;
  suggestion: string;
  /** Only report in files whose path matches. */
  pathRe?: RegExp;
}

const SQL_KW = String.raw`(?:SELECT\s[\s\S]{0,80}?\sFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|DROP\s+TABLE|WHERE\s)`;

const PATTERNS: PatternRule[] = [
  // Python
  { rule: 'security/eval', langs: ['python'], re: /(?<![\w.])(?<!\bdef\s+)(eval|exec)\(\s*(?!["'][^"']*["']\s*\))[^)\s]/, severity: 'high', confidence: 'heuristic', title: 'Dynamic code execution', message: 'eval()/exec() executes a non-literal expression. If any part comes from user input this allows arbitrary code execution.', suggestion: 'Use ast.literal_eval, a parser or an explicit dispatch table instead.' },
  { rule: 'security/command-injection', langs: ['python'], re: /\b(subprocess\.(?:run|call|Popen|check_output|check_call)\([^)]*shell\s*=\s*True|os\.(?:system|popen)\(\s*(?!["'][^"']*["']\s*\)))/, severity: 'high', confidence: 'heuristic', title: 'Shell command built from variables', message: 'A shell command is executed with shell=True or built from interpolated strings, which can allow command injection.', suggestion: 'Pass an argument list without shell=True and validate inputs.' },
  { rule: 'security/sql-injection', langs: ['python'], re: new RegExp(String.raw`\.(?:execute|executemany|raw|extra)\(\s*(?:f["'][^"']*${SQL_KW}|["'][^"']*${SQL_KW}[^"']*["']\s*(?:%|\+|\.format\())`, 'i'), severity: 'high', confidence: 'heuristic', title: 'SQL query built with string formatting', message: 'A SQL statement is built with f-strings, % or + and passed to execute(). Unescaped values allow SQL injection.', suggestion: 'Use parameterised queries (cursor.execute(sql, params)).' },
  { rule: 'security/unsafe-deserialization', langs: ['python'], re: /\b(pickle|cPickle|dill|marshal|shelve)\.loads?\(|\byaml\.load\((?![^)]*(?:SafeLoader|safe_load|Loader\s*=\s*yaml\.(?:Safe|Base)Loader))/, severity: 'medium', confidence: 'heuristic', title: 'Unsafe deserialization', message: 'Deserializing data with pickle/marshal or yaml.load without a safe loader can execute arbitrary code if the data is untrusted.', suggestion: 'Use json or yaml.safe_load for untrusted data.' },
  { rule: 'security/tls-disabled', langs: ['python'], re: /\bverify\s*=\s*False\b|ssl\._create_unverified_context|CERT_NONE/, severity: 'medium', confidence: 'confirmed', title: 'TLS certificate verification disabled', message: 'Certificate verification is turned off, which exposes connections to man-in-the-middle attacks.', suggestion: 'Keep verification on; configure a CA bundle if needed.' },
  { rule: 'security/weak-hash', langs: ['python'], re: /\bhashlib\.(md5|sha1)\(/, severity: 'low', confidence: 'heuristic', title: 'Weak hash algorithm', message: 'MD5/SHA-1 are not collision resistant. This matters if the hash is used for passwords, signatures or integrity.', suggestion: 'Use SHA-256+ (or bcrypt/argon2 for passwords).' },
  { rule: 'security/debug-enabled', langs: ['python'], re: /^\s*DEBUG\s*=\s*True\b/, severity: 'medium', confidence: 'heuristic', title: 'Debug mode enabled in settings', message: 'DEBUG = True in a settings module exposes stack traces and internals if deployed.', suggestion: 'Read DEBUG from the environment and default to False.', pathRe: /settings|config/i },
  { rule: 'security/debug-enabled', langs: ['python'], re: /\.run\([^)]*debug\s*=\s*True/, severity: 'medium', confidence: 'confirmed', title: 'Flask debug server enabled', message: 'app.run(debug=True) enables the interactive debugger, which allows code execution if reachable.', suggestion: 'Never enable debug mode outside local development.' },
  { rule: 'security/jwt-no-verify', langs: ['python'], re: /jwt\.decode\([^)]*(verify\s*=\s*False|["']verify_signature["']\s*:\s*False)/, severity: 'high', confidence: 'confirmed', title: 'JWT signature verification disabled', message: 'Tokens are decoded without verifying their signature, so they can be forged.', suggestion: 'Always verify signatures and pin the algorithm.' },
  { rule: 'security/insecure-temp', langs: ['python'], re: /\btempfile\.mktemp\(/, severity: 'low', confidence: 'confirmed', title: 'Insecure temporary file', message: 'tempfile.mktemp is race-prone.', suggestion: 'Use tempfile.mkstemp or NamedTemporaryFile.' },
  { rule: 'security/allowed-hosts-wildcard', langs: ['python'], re: /ALLOWED_HOSTS\s*=\s*\[\s*["']\*["']\s*\]/, severity: 'low', confidence: 'confirmed', title: 'ALLOWED_HOSTS allows any host', message: 'A wildcard ALLOWED_HOSTS disables Host header validation.', suggestion: 'List the real host names.' },
  // Go
  { rule: 'security/command-injection', langs: ['go'], re: /exec\.Command(?:Context)?\([^)]*"(?:sh|bash|cmd)"\s*,\s*"(?:-c|\/c)"\s*,\s*(?!"[^"]*"\s*\))/, severity: 'high', confidence: 'heuristic', title: 'Shell command built from variables', message: 'A shell is invoked with a dynamic command string, which can allow command injection.', suggestion: 'Call the binary directly with separate arguments.' },
  { rule: 'security/sql-injection', langs: ['go'], re: new RegExp(String.raw`\.(?:Query|QueryRow|Exec|QueryContext|ExecContext|QueryRowContext|Raw)\(\s*(?:ctx\s*,\s*)?(?:fmt\.Sprintf\(\s*"[^"]*${SQL_KW}|"[^"]*${SQL_KW}[^"]*"\s*\+)`, 'i'), severity: 'high', confidence: 'heuristic', title: 'SQL query built with string formatting', message: 'A SQL statement is built with Sprintf or concatenation.', suggestion: 'Use placeholders ($1 / ?) and pass arguments separately.' },
  { rule: 'security/tls-disabled', langs: ['go'], re: /InsecureSkipVerify\s*:\s*true/, severity: 'medium', confidence: 'confirmed', title: 'TLS certificate verification disabled', message: 'InsecureSkipVerify disables certificate validation.', suggestion: 'Remove it or provide the proper root CAs.' },
  { rule: 'security/weak-hash', langs: ['go'], re: /\b(md5|sha1)\.(New|Sum)\(/, severity: 'low', confidence: 'heuristic', title: 'Weak hash algorithm', message: 'MD5/SHA-1 are not collision resistant.', suggestion: 'Use crypto/sha256 or stronger.' },
  { rule: 'security/xss-html', langs: ['go'], re: /template\.HTML\(\s*(?!")/, severity: 'medium', confidence: 'heuristic', title: 'Unescaped HTML', message: 'template.HTML marks dynamic content as safe, bypassing auto-escaping.', suggestion: 'Let html/template escape values.' },
  // Java / Kotlin / Scala
  { rule: 'security/command-injection', langs: ['java', 'kotlin', 'scala'], re: /Runtime\.getRuntime\(\)\.exec\(\s*(?!"[^"]*"\s*\))|new\s+ProcessBuilder\([^)]*\+/, severity: 'medium', confidence: 'heuristic', title: 'Process execution with dynamic input', message: 'An OS command is executed with a non-constant argument.', suggestion: 'Use an argument array and validate inputs.' },
  { rule: 'security/sql-injection', langs: ['java', 'kotlin', 'scala'], re: new RegExp(String.raw`\.(?:executeQuery|executeUpdate|execute|prepareStatement|createQuery|createNativeQuery|addBatch)\(\s*"[^"]*${SQL_KW}[^"]*"\s*\+`, 'i'), severity: 'high', confidence: 'heuristic', title: 'SQL query built with concatenation', message: 'A SQL statement is concatenated with variables.', suggestion: 'Use PreparedStatement parameters or named query parameters.' },
  { rule: 'security/unsafe-deserialization', langs: ['java', 'kotlin', 'scala'], re: /new\s+ObjectInputStream\(|XMLDecoder\(|enableDefaultTyping\(/, severity: 'medium', confidence: 'heuristic', title: 'Unsafe deserialization', message: 'Java native deserialization of untrusted data can lead to remote code execution.', suggestion: 'Use a data format such as JSON with explicit types.' },
  { rule: 'security/weak-hash', langs: ['java', 'kotlin', 'scala'], re: /MessageDigest\.getInstance\(\s*"(MD5|SHA-?1)"/i, severity: 'low', confidence: 'confirmed', title: 'Weak hash algorithm', message: 'MD5/SHA-1 are not collision resistant.', suggestion: 'Use SHA-256 or stronger.' },
  { rule: 'security/tls-disabled', langs: ['java', 'kotlin', 'scala'], re: /setHostnameVerifier\([^)]*(->|=>)\s*true|ALLOW_ALL_HOSTNAME_VERIFIER|NoopHostnameVerifier|TrustAllCerts|trustAllCerts/, severity: 'medium', confidence: 'heuristic', title: 'TLS validation disabled', message: 'Hostname or certificate verification is bypassed.', suggestion: 'Use the default trust manager and hostname verifier.' },
  { rule: 'security/cors-wildcard', langs: ['java', 'kotlin'], re: /@CrossOrigin\(\s*(origins\s*=\s*)?"\*"|allowedOrigins\(\s*"\*"/, severity: 'low', confidence: 'confirmed', title: 'CORS allows any origin', message: 'Any website can call this endpoint from a browser.', suggestion: 'Restrict allowed origins.' },
  // C#
  { rule: 'security/sql-injection', langs: ['csharp'], re: new RegExp(String.raw`(?:new\s+SqlCommand\(|\.(?:ExecuteSqlRaw|FromSqlRaw|ExecuteQuery|CommandText\s*=))\s*(?:\$"[^"]*${SQL_KW}|"[^"]*${SQL_KW}[^"]*"\s*\+)`, 'i'), severity: 'high', confidence: 'heuristic', title: 'SQL query built with interpolation', message: 'SQL is built with string interpolation or concatenation.', suggestion: 'Use SqlParameter / parameterised EF queries.' },
  { rule: 'security/unsafe-deserialization', langs: ['csharp'], re: /\bnew\s+(BinaryFormatter|NetDataContractSerializer|SoapFormatter|LosFormatter)\(|TypeNameHandling\s*=\s*TypeNameHandling\.(All|Auto|Objects)/, severity: 'high', confidence: 'confirmed', title: 'Unsafe deserializer', message: 'This serializer can execute code when reading untrusted data.', suggestion: 'Use System.Text.Json without polymorphic type handling.' },
  { rule: 'security/weak-hash', langs: ['csharp'], re: /\b(MD5|SHA1)\.Create\(|new\s+(MD5|SHA1)CryptoServiceProvider/, severity: 'low', confidence: 'confirmed', title: 'Weak hash algorithm', message: 'MD5/SHA-1 are not collision resistant.', suggestion: 'Use SHA256 or stronger.' },
  { rule: 'security/tls-disabled', langs: ['csharp'], re: /ServerCertificate(?:Custom)?ValidationCallback\s*=[^;]*=>\s*true|DangerousAcceptAnyServerCertificateValidator/, severity: 'medium', confidence: 'confirmed', title: 'TLS certificate validation disabled', message: 'All server certificates are accepted.', suggestion: 'Remove the callback.' },
  { rule: 'security/command-injection', langs: ['csharp'], re: /Process\.Start\([^)]*\+/, severity: 'medium', confidence: 'heuristic', title: 'Process execution with dynamic input', message: 'A process is started with a concatenated command.', suggestion: 'Validate inputs and use ArgumentList.' },
  // PHP
  { rule: 'security/eval', langs: ['php'], re: /(?<![\w>$])(eval|assert|create_function)\s*\(\s*\$/, severity: 'high', confidence: 'heuristic', title: 'Dynamic code execution', message: 'Code built from variables is executed.', suggestion: 'Avoid eval; use explicit logic.' },
  { rule: 'security/command-injection', langs: ['php'], re: /(?<![\w>$])(system|exec|shell_exec|passthru|popen|proc_open)\s*\([^)]*\$/, severity: 'high', confidence: 'heuristic', title: 'Shell command built from variables', message: 'A shell command includes variables, which can allow command injection.', suggestion: 'Use escapeshellarg and avoid shells.' },
  { rule: 'security/sql-injection', langs: ['php'], re: new RegExp(String.raw`(?:mysql_query|mysqli_query|->query|->exec|pg_query)\s*\([^;]*["'][^"']*${SQL_KW}[^"']*(?:\$\w|["']\s*\.\s*\$)`, 'i'), severity: 'high', confidence: 'heuristic', title: 'SQL query built from variables', message: 'Variables are interpolated into a SQL string.', suggestion: 'Use prepared statements with bound parameters.' },
  { rule: 'security/xss-html', langs: ['php'], re: /\b(echo|print)\b[^;]*\$_(GET|POST|REQUEST|COOKIE)\[/, severity: 'high', confidence: 'heuristic', title: 'Request data echoed without escaping', message: 'Request parameters are written directly into the response.', suggestion: 'Escape with htmlspecialchars().' },
  { rule: 'security/path-traversal', langs: ['php'], re: /\b(include|require)(_once)?\s*\(?\s*[^;]*\$_(GET|POST|REQUEST|COOKIE)/, severity: 'critical', confidence: 'heuristic', title: 'File inclusion from request data', message: 'A file path from the request is included, enabling local/remote file inclusion.', suggestion: 'Map allowed values to fixed paths.' },
  { rule: 'security/unsafe-deserialization', langs: ['php'], re: /\bunserialize\s*\(\s*\$/, severity: 'medium', confidence: 'heuristic', title: 'Unsafe deserialization', message: 'unserialize() on untrusted data can lead to object injection.', suggestion: 'Use json_decode.' },
  // Ruby
  { rule: 'security/eval', langs: ['ruby'], re: /(?<![\w.])(eval|instance_eval|class_eval)\(?\s*(?!["'][^"']*["'])[\w@]/, severity: 'high', confidence: 'heuristic', title: 'Dynamic code execution', message: 'Ruby code built at runtime is evaluated.', suggestion: 'Avoid eval with dynamic input.' },
  { rule: 'security/command-injection', langs: ['ruby'], re: /(?<![\w.])(system|exec|spawn|`|%x\{|IO\.popen|Open3\.\w+)\(?\s*["'`][^"'`]*#\{/, severity: 'high', confidence: 'heuristic', title: 'Shell command with interpolation', message: 'A shell command interpolates values, which can allow command injection.', suggestion: 'Pass arguments separately: system("cmd", arg).' },
  { rule: 'security/sql-injection', langs: ['ruby'], re: /\.(where|find_by_sql|execute|order|group|having|joins|select|pluck)\(\s*["'][^"']*#\{/, severity: 'high', confidence: 'heuristic', title: 'SQL fragment with interpolation', message: 'User data interpolated into ActiveRecord SQL fragments allows SQL injection.', suggestion: 'Use placeholders: where("name = ?", name).' },
  { rule: 'security/unsafe-deserialization', langs: ['ruby'], re: /\b(Marshal\.load|YAML\.load(?!_file)|Psych\.load)\(/, severity: 'medium', confidence: 'heuristic', title: 'Unsafe deserialization', message: 'Marshal/YAML.load can instantiate arbitrary objects.', suggestion: 'Use YAML.safe_load or JSON.' },
  { rule: 'security/xss-html', langs: ['ruby'], re: /\.html_safe\b|\braw\(/, severity: 'medium', confidence: 'heuristic', title: 'Escaping bypassed', message: 'html_safe/raw disable output escaping.', suggestion: 'Sanitize or keep auto-escaping.' },
  { rule: 'security/tls-disabled', langs: ['ruby'], re: /VERIFY_NONE/, severity: 'medium', confidence: 'confirmed', title: 'TLS verification disabled', message: 'OpenSSL verification is disabled.', suggestion: 'Use VERIFY_PEER.' },
  // C / C++
  { rule: 'security/unsafe-function', langs: ['c', 'cpp'], re: /(?<![\w.>])gets\s*\(/, severity: 'high', confidence: 'confirmed', title: 'Use of gets()', message: 'gets() cannot bound its input and always risks buffer overflow.', suggestion: 'Use fgets().' },
  { rule: 'security/unsafe-function', langs: ['c', 'cpp'], re: /(?<![\w.>])(strcpy|strcat|sprintf|vsprintf)\s*\(/, severity: 'medium', confidence: 'heuristic', title: 'Unbounded string function', message: 'This function does not check destination size and can overflow buffers.', suggestion: 'Use bounded variants (strncpy/strlcpy, snprintf).' },
  { rule: 'security/unsafe-function', langs: ['c', 'cpp'], re: /scanf\s*\(\s*"[^"]*%s/, severity: 'medium', confidence: 'confirmed', title: 'Unbounded scanf %s', message: '%s without width can overflow the buffer.', suggestion: 'Specify a field width, e.g. %63s.' },
  { rule: 'security/command-injection', langs: ['c', 'cpp'], re: /(?<![\w.>])(system|popen)\s*\(\s*(?!")/, severity: 'medium', confidence: 'heuristic', title: 'Shell execution with dynamic input', message: 'A shell command is built at runtime.', suggestion: 'Use exec* with argument arrays.' },
  // Rust
  { rule: 'security/tls-disabled', langs: ['rust'], re: /danger_accept_invalid_(certs|hostnames)\(\s*true/, severity: 'medium', confidence: 'confirmed', title: 'TLS verification disabled', message: 'Invalid certificates are accepted.', suggestion: 'Remove the danger_* option.' },
  { rule: 'security/command-injection', langs: ['rust'], re: /Command::new\(\s*"(sh|bash|cmd)"\s*\)\s*\.arg\(\s*"(-c|\/C)"\s*\)\s*\.arg\(\s*(?!")/, severity: 'medium', confidence: 'heuristic', title: 'Shell command with dynamic input', message: 'A shell is invoked with a dynamic command.', suggestion: 'Invoke the program directly with args.' },
  // Swift
  { rule: 'security/tls-disabled', langs: ['swift'], re: /NSAllowsArbitraryLoads|\.useCredential\(.*serverTrust/, severity: 'low', confidence: 'heuristic', title: 'Transport security relaxed', message: 'App Transport Security or server trust evaluation is relaxed.', suggestion: 'Keep ATS enabled.' },
];

const SHELL_RULES: PatternRule[] = [
  { rule: 'security/curl-pipe-shell', langs: ['shell', 'dockerfile'], re: /\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(ba|z)?sh\b/, severity: 'medium', confidence: 'confirmed', title: 'Remote script piped into a shell', message: 'Downloaded content is executed without integrity verification.', suggestion: 'Download, verify a checksum or signature, then execute.' },
  { rule: 'security/world-writable', langs: ['shell', 'dockerfile'], re: /\bchmod\s+(-R\s+)?0?777\b/, severity: 'low', confidence: 'confirmed', title: 'World-writable permissions', message: 'chmod 777 lets any user modify the files.', suggestion: 'Grant the minimum permissions required.' },
];

const LANG_KEY: Record<string, string> = { Python: 'python', Go: 'go', Java: 'java', Kotlin: 'kotlin', Scala: 'scala', 'C#': 'csharp', PHP: 'php', Ruby: 'ruby', C: 'c', 'C++': 'cpp', Rust: 'rust', Swift: 'swift', Shell: 'shell', Dockerfile: 'dockerfile' };

function snippet(line: string): string {
  const t = line.trim();
  return t.length > 160 ? t.slice(0, 157) + '…' : t;
}

/**
 * Runs secret detection and language pattern rules on one file. `commentLines` marks comment-only lines
 * (pattern rules skip them; secret detection does not).
 */
export type FileContext = 'test' | 'docs' | 'example' | null;

/** Where a file lives: findings in tests, documentation and examples are demoted (they are often fixtures). */
export function fileContext(filePath: string, category: string): FileContext {
  if (category === 'test' || /(^|\/)(tests?|__tests__|spec|specs|fixtures?|testdata|test_apps|__mocks__)\//i.test(filePath)) return 'test';
  if (category === 'docs' || /(^|\/)(docs?|documentation)\//i.test(filePath)) return 'docs';
  if (/(^|\/)(examples?|samples?|demos?|tutorials?|playground)\//i.test(filePath)) return 'example';
  return null;
}

/** Severity of a security finding in tests, documentation or examples (often fixtures or sample values). */
export function demoteForContext(s: Severity, context: FileContext): Severity {
  if (context == null) return s;
  return s === 'critical' ? 'medium' : s === 'high' || s === 'medium' ? 'low' : s;
}

export const CONTEXT_NOTE: Record<Exclude<FileContext, null>, string> = {
  test: ' (test file — may be a fixture)',
  docs: ' (documentation — may be an example value)',
  example: ' (example code)',
};

export function scanFileSecurity(filePath: string, language: string, text: string, commentLines: Uint8Array | null, context: FileContext): LocalFinding[] {
  const findings: LocalFinding[] = [];
  const env = isEnvFile(filePath);
  const lines = text.split('\n');
  const isTest = context != null;
  const demote = (s: Severity): Severity => (isTest ? (s === 'critical' ? 'medium' : s === 'high' ? 'low' : s === 'medium' ? 'low' : s) : s);
  const where = context === 'test' ? ' (test file — may be a fixture)' : context === 'docs' ? ' (documentation — may be an example value)' : context === 'example' ? ' (example code)' : '';

  const secrets = findSecrets(text, env);
  // Every detected value, longest first, so other occurrences on any line can be masked too.
  const values = [...new Set(secrets.filter((m) => m.rule !== 'private-key').map((m) => (lines[m.line - 1] ?? '').slice(m.start, m.end)))]
    .filter((v) => v.length >= 8)
    .sort((a, b) => b.length - a.length);
  const secretLines = new Map<number, SecretMatch[]>();
  for (const m of secrets) secretLines.set(m.line, [...(secretLines.get(m.line) ?? []), m]);
  /** The line with every secret on it masked (before any truncation, so no partial value survives). */
  const maskedLine = (n: number) => {
    let line = lines[n - 1] ?? '';
    for (const m of [...(secretLines.get(n) ?? [])].sort((a, b) => b.start - a.start)) line = line.slice(0, m.start) + m.masked + line.slice(m.end);
    for (const v of values) if (line.includes(v)) line = line.split(v).join(mask(v));
    return line;
  };
  let safe: string[] | null = null;
  const safeLine = (i: number) => (safe ??= redactSecrets(filePath, text).split('\n'))[i] ?? '';

  for (const s of secrets) {
    findings.push({
      rule: `security/secret-${s.rule}`,
      category: 'security',
      severity: demote(s.severity),
      confidence: s.rule === 'generic-secret' || s.rule === 'jwt' || s.rule === 'env-secret' ? 'heuristic' : 'confirmed',
      title: `${s.label} in source`,
      message: `A value that looks like a ${s.label.toLowerCase()} is committed in this file${where}. The value is redacted here.`,
      line: s.line,
      evidence: snippet(maskedLine(s.line)),
      suggestion: 'Revoke/rotate the credential if it is real, remove it from the repository history, and load it from a secret store or environment variable.',
    });
  }

  if (env) {
    const keys = lines.filter((l) => /^\s*(export\s+)?[A-Za-z_][\w.]*\s*=\s*\S/.test(l)).length;
    if (keys) {
      findings.push({
        rule: 'security/env-file-committed',
        category: 'security',
        severity: demote('medium'),
        confidence: 'confirmed',
        title: 'Environment file committed',
        message: `${path.basename(filePath)} is tracked in the repository and assigns ${keys} variable${keys === 1 ? '' : 's'}. Environment files usually hold deployment secrets. All values are redacted in this tool.`,
        line: 1,
        suggestion: 'Commit a .env.example with placeholder values and add the real file to .gitignore.',
      });
    }
  }

  const key = LANG_KEY[language];
  const rules = key ? [...PATTERNS.filter((r) => r.langs.includes(key)), ...SHELL_RULES.filter((r) => r.langs.includes(key))] : [];
  if (rules.length) {
    const seen = new Set<string>();
    for (let i = 0; i < lines.length; i++) {
      if (commentLines && commentLines[i]) continue;
      const line = lines[i];
      if (line.length > 2000) continue;
      for (const r of rules) {
        if (r.pathRe && !r.pathRe.test(filePath)) continue;
        if (!r.re.test(line)) continue;
        const k = `${r.rule}:${i}`;
        if (seen.has(k)) continue;
        seen.add(k);
        findings.push({ rule: r.rule, category: 'security', severity: demote(r.severity), confidence: r.confidence, title: r.title, message: r.message + where, line: i + 1, evidence: snippet(safeLine(i)), suggestion: r.suggestion });
      }
    }
  }

  if (language === 'Dockerfile') findings.push(...dockerfileRules(lines));
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(filePath)) findings.push(...workflowRules(lines));
  if (/(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/i.test(filePath)) {
    lines.forEach((l, i) => {
      if (/^\s*privileged:\s*true\b/.test(l)) findings.push({ rule: 'security/privileged-container', category: 'security', severity: 'medium', confidence: 'confirmed', title: 'Privileged container', message: 'privileged: true gives the container full access to the host.', line: i + 1, evidence: snippet(l), suggestion: 'Grant only the capabilities needed (cap_add).' });
    });
  }
  // Rule-specific evidence (Dockerfile, workflow, compose) is built from raw lines: re-derive it from the redacted
  // text wherever that line holds a detected secret or a detected value.
  if (secrets.length) {
    for (const f of findings) {
      if (!f.evidence || f.rule.startsWith('security/secret-')) continue;
      if ((f.line && secretLines.has(f.line)) || values.some((v) => f.evidence!.includes(v))) f.evidence = f.line ? snippet(safeLine(f.line - 1)) : undefined;
    }
  }
  return findings;
}

function dockerfileRules(lines: string[]): LocalFinding[] {
  const out: LocalFinding[] = [];
  let hasUser = false;
  let lastFrom = -1;
  lines.forEach((raw, i) => {
    const l = raw.trim();
    const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(l);
    if (from) {
      lastFrom = i;
      hasUser = false;
      const img = from[1];
      if (img.toLowerCase() !== 'scratch' && !img.includes('$') && !img.includes('@sha256') && (!/:[^/]+$/.test(img) || /:latest$/i.test(img))) {
        out.push({ rule: 'security/docker-unpinned-image', category: 'security', severity: 'low', confidence: 'confirmed', title: 'Unpinned base image', message: `Base image \`${img}\` uses an implicit or "latest" tag, so builds are not reproducible and can pick up unreviewed changes.`, line: i + 1, evidence: snippet(l), suggestion: 'Pin a specific version tag or digest.' });
      }
    }
    if (/^USER\s+/i.test(l)) hasUser = !/^USER\s+(root|0)(\s|:|$)/i.test(l);
    if (/^ADD\s+https?:\/\//i.test(l)) out.push({ rule: 'security/docker-add-url', category: 'security', severity: 'low', confidence: 'confirmed', title: 'ADD from remote URL', message: 'ADD downloads remote content without checksum verification.', line: i + 1, evidence: snippet(l), suggestion: 'Use curl with checksum verification, or COPY local files.' });
    const env = /^(ENV|ARG)\s+([A-Za-z_]\w*)[\s=]+(\S+)/i.exec(l);
    if (env && /(password|secret|token|api_?key|private_?key)/i.test(env[2]) && !/^\$/.test(env[3]) && looksLikeRealSecret(env[3].replace(/^["']|["']$/g, ''), env[2])) {
      out.push({ rule: 'security/docker-secret-env', category: 'security', severity: 'high', confidence: 'heuristic', title: 'Secret baked into image', message: `${env[1].toUpperCase()} ${env[2]} assigns a literal value that ends up in the image layers. The value is redacted.`, line: i + 1, evidence: `${env[1]} ${env[2]}=${mask(env[3])}`, suggestion: 'Pass secrets at runtime or use BuildKit secret mounts.' });
    }
  });
  if (lastFrom >= 0 && !hasUser) out.push({ rule: 'security/docker-root', category: 'security', severity: 'low', confidence: 'heuristic', title: 'Container runs as root', message: 'The final stage sets no non-root USER, so the process runs as root inside the container.', line: lastFrom + 1, suggestion: 'Add a non-root USER in the final stage.' });
  return out;
}

function workflowRules(lines: string[]): LocalFinding[] {
  const out: LocalFinding[] = [];
  const text = lines.join('\n');
  const prTarget = /\bpull_request_target\b/.test(text);
  let inRun = false;
  let runIndent = 0;
  lines.forEach((l, i) => {
    const m = /^(\s*)(-\s*)?run:\s*(\|[-+]?|>[-+]?)?\s*(.*)$/.exec(l);
    if (m) {
      inRun = true;
      runIndent = m[1].length + (m[2] ? 2 : 0);
    } else if (inRun && l.trim() && l.search(/\S/) <= runIndent) inRun = false;
    if ((m || inRun) && /\$\{\{\s*github\.event\.(issue\.title|issue\.body|pull_request\.title|pull_request\.body|comment\.body|review\.body|review_comment\.body|pages\.[^}]*\.page_name|commits\.[^}]*\.message|head_commit\.message|head_commit\.author\.(email|name)|pull_request\.head\.(ref|label)|pull_request\.head\.repo\.default_branch)|\$\{\{\s*github\.head_ref/.test(l)) {
      out.push({ rule: 'security/actions-script-injection', category: 'security', severity: 'high', confidence: 'confirmed', title: 'Untrusted input in workflow script', message: 'Attacker-controlled GitHub context is interpolated directly into a shell script, allowing command injection in CI.', line: i + 1, evidence: snippet(l), suggestion: 'Pass the value through an environment variable and quote it.' });
    }
    if (prTarget && /ref:\s*\$\{\{\s*github\.event\.pull_request\.head\.(sha|ref)/.test(l)) {
      out.push({ rule: 'security/actions-pr-target-checkout', category: 'security', severity: 'high', confidence: 'heuristic', title: 'pull_request_target checks out PR code', message: 'Untrusted pull request code runs with repository secrets and a write token.', line: i + 1, evidence: snippet(l), suggestion: 'Use pull_request, or never execute PR code in pull_request_target jobs.' });
    }
  });
  return out;
}
