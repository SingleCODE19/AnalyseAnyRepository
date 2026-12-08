import path from 'node:path';
import type { AnalysisOptions } from '../../shared/types.ts';
import { DEFAULT_EXCLUDES } from './analysis/scan.ts';

const env = process.env;
const bool = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v: string | undefined, d: number) => (v != null && v !== '' && Number.isFinite(+v) ? +v : d);

export type AssistantProvider = 'anthropic' | 'gemini' | 'openai' | 'ollama' | 'none';

export function resolveAssistantConfig(sourceEnv: Record<string, string | undefined>) {
  const explicit = (sourceEnv.ASSISTANT_PROVIDER || '').trim().toLowerCase();
  let provider: AssistantProvider = 'none';
  if (explicit === 'anthropic' || explicit === 'gemini' || explicit === 'openai' || explicit === 'ollama' || explicit === 'none') {
    provider = explicit;
  } else if (sourceEnv.ANTHROPIC_API_KEY || sourceEnv.ANTHROPIC_AUTH_TOKEN) {
    provider = 'anthropic';
  } else if (sourceEnv.GEMINI_API_KEY || sourceEnv.GOOGLE_API_KEY) {
    provider = 'gemini';
  } else if (sourceEnv.OPENAI_API_KEY) {
    provider = 'openai';
  }

  const defaultModel =
    provider === 'anthropic'
      ? 'claude-opus-5-5'
      : provider === 'gemini'
        ? 'gemini-flash-latest'
        : provider === 'ollama'
          ? 'llama3.2'
          : provider === 'openai'
            ? 'gpt-4o-mini'
            : '';

  const defaultBaseUrl =
    provider === 'ollama'
      ? 'http://127.0.0.1:11434/v1'
      : provider === 'openai'
        ? 'https://api.openai.com/v1'
        : '';

  return {
    provider,
    model: (sourceEnv.ASSISTANT_MODEL || defaultModel).trim(),
    baseUrl: (sourceEnv.ASSISTANT_BASE_URL || sourceEnv.OPENAI_BASE_URL || defaultBaseUrl).replace(/\/+$/, ''),
    apiKey:
      provider === 'gemini'
        ? (sourceEnv.GEMINI_API_KEY || sourceEnv.GOOGLE_API_KEY || '').trim()
        : provider === 'openai'
          ? (sourceEnv.OPENAI_API_KEY || '').trim()
          : provider === 'ollama'
            ? (sourceEnv.OPENAI_API_KEY || 'ollama').trim()
            : (sourceEnv.ANTHROPIC_API_KEY || sourceEnv.ANTHROPIC_AUTH_TOKEN || '').trim(),
    maxContextChars: num(sourceEnv.ASSISTANT_MAX_CONTEXT_CHARS, 120000),
  };
}

export const config = {
  port: num(env.PORT, 8787),
  host: env.HOST || '127.0.0.1',
  dataDir: path.resolve(env.DATA_DIR || path.join(process.cwd(), '.data')),
  /** Analysing arbitrary server paths is off unless explicitly enabled (single-user local deployments). */
  allowLocalPaths: bool(env.ALLOW_LOCAL_PATHS, false),
  maxUploadMb: num(env.MAX_UPLOAD_MB, 300),
  maxExtractMb: num(env.MAX_EXTRACT_MB, 2048),
  maxFiles: num(env.MAX_FILES, 60000),
  maxConcurrentJobs: num(env.MAX_CONCURRENT_JOBS, 2),
  cloneTimeoutMs: num(env.CLONE_TIMEOUT_S, 600) * 1000,
  /** Optional server-side token for private GitHub repositories. Never sent to the browser. */
  githubToken: env.GITHUB_TOKEN || '',
  sessionTtlMs: num(env.SESSION_TTL_H, 8) * 3600 * 1000,
  secureCookies: bool(env.SECURE_COOKIES, false),
  assistant: resolveAssistantConfig(env),
  defaultOptions: {
    exclude: DEFAULT_EXCLUDES,
    respectGitignore: true,
    maxFileSizeKb: num(env.MAX_FILE_KB, 1024),
    historyDepth: num(env.HISTORY_DEPTH, 1000),
    checkVulnerabilities: bool(env.CHECK_VULNERABILITIES, false),
  } satisfies AnalysisOptions,
};

export type Config = typeof config;
