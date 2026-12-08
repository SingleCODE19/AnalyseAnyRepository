import type { AnalysisListItem, AnalysisOptions, AssistantEvidence, Citation, FileDetail, GitDiffResult, JobProgress, SceneData, SearchHit } from '../../shared/types';
import type { AppConfig, Overview } from './types';

/** Every state-changing request carries this header; the server rejects requests without it (CSRF guard). */
const CSRF = { 'x-repo-atlas': '1' };

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init, headers: { ...(init.headers ?? {}), ...(init.method && init.method !== 'GET' ? CSRF : {}) } });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* not JSON */
    }
    throw new ApiError(message, res.status);
  }
  return res.json() as Promise<T>;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  config: () => request<AppConfig>('/api/config'),
  connectGithub: (token: string) => request<{ ok: boolean; githubToken: boolean }>('/api/auth/github', json('POST', { token })),
  disconnectGithub: () => request<{ ok: boolean; githubToken: boolean }>('/api/auth/github', { method: 'DELETE' }),

  analyses: () => request<AnalysisListItem[]>('/api/analyses'),
  deleteAnalysis: (id: string) => request<{ ok: boolean }>(`/api/analyses/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  overview: (id: string) => request<Overview>(`/api/analyses/${encodeURIComponent(id)}`),
  scene: (id: string) => request<SceneData>(`/api/analyses/${encodeURIComponent(id)}/scene`),
  diff: (id: string, base: string, head: string) => request<GitDiffResult>(`/api/analyses/${encodeURIComponent(id)}/diff?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`),
  file: (id: string, fid: number) => request<FileDetail>(`/api/analyses/${encodeURIComponent(id)}/files/${fid}`),
  source: (id: string, fid: number) => request<{ path: string; language: string; text: string; redacted: boolean }>(`/api/analyses/${encodeURIComponent(id)}/files/${fid}/source`),
  search: (id: string, q: string, opts: { types?: string[]; content?: boolean; signal?: AbortSignal } = {}) => {
    const p = new URLSearchParams({ q });
    if (opts.types?.length) p.set('types', opts.types.join(','));
    if (opts.content) p.set('content', '1');
    return request<SearchHit[]>(`/api/analyses/${encodeURIComponent(id)}/search?${p}`, { signal: opts.signal });
  },

  jobs: () => request<JobProgress[]>('/api/jobs'),
  job: (id: string) => request<JobProgress>(`/api/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id: string) => request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  startGithub: (url: string, branch: string | undefined, options: Partial<AnalysisOptions>, usePrivate: boolean) =>
    request<JobProgress>('/api/jobs', json('POST', { source: { type: 'github', url, branch: branch || undefined, private: usePrivate }, options })),
  startLocal: (path: string, options: Partial<AnalysisOptions>) => request<JobProgress>('/api/jobs', json('POST', { source: { type: 'local', path }, options })),
  upload: (form: FormData, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal) =>
    new Promise<JobProgress>((resolve, reject) => {
      // XMLHttpRequest because fetch has no upload progress events.
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/jobs/upload');
      xhr.setRequestHeader('x-repo-atlas', '1');
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
      xhr.onload = () => {
        let body: { error?: string } & JobProgress;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          return reject(new ApiError(`Upload failed (${xhr.status})`, xhr.status));
        }
        if (xhr.status >= 400) reject(new ApiError(body.error ?? `Upload failed (${xhr.status})`, xhr.status));
        else resolve(body);
      };
      xhr.onerror = () => reject(new ApiError('Upload failed: network error', 0));
      xhr.onabort = () => reject(new ApiError('Upload cancelled', 0));
      signal?.addEventListener('abort', () => xhr.abort());
      xhr.send(form);
    }),

  /** Subscribes to job progress over Server-Sent Events. Returns an unsubscribe function. */
  watchJob(id: string, onUpdate: (p: JobProgress, newLog: JobProgress['log']) => void, onError: (e: Error) => void): () => void {
    const es = new EventSource(`/api/jobs/${encodeURIComponent(id)}/events`);
    es.onmessage = (ev) => {
      const p = JSON.parse(ev.data) as JobProgress;
      onUpdate(p, p.log);
      if (p.status === 'done' || p.status === 'failed' || p.status === 'cancelled') es.close();
    };
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) return;
      es.close();
      onError(new Error('Lost connection to the progress stream'));
    };
    return () => es.close();
  },

  async exportSelection(id: string, kind: string, ids: (string | number)[] | null, format: 'json' | 'csv') {
    const res = await fetch(`/api/analyses/${encodeURIComponent(id)}/export`, { ...json('POST', { kind, ids, format }), headers: { 'content-type': 'application/json', ...CSRF } });
    if (!res.ok) throw new ApiError(`Export failed (${res.status})`, res.status);
    const disposition = res.headers.get('content-disposition') ?? '';
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${kind}.${format}`;
    downloadBlob(await res.blob(), name);
  },

  /** Streams an assistant answer. Events: evidence, delta, done, error. */
  async ask(
    id: string,
    body: { question: string; history: { role: 'user' | 'assistant'; content: string }[]; focusFile?: number },
    on: {
      evidence: (e: AssistantEvidence[]) => void;
      delta: (text: string) => void;
      done: (d: { mode: 'ai' | 'retrieval'; citations: Citation[]; message?: string; model?: string; truncated?: boolean }) => void;
      error: (message: string) => void;
    },
    signal: AbortSignal,
  ) {
    const res = await fetch(`/api/analyses/${encodeURIComponent(id)}/assistant`, { method: 'POST', headers: { 'content-type': 'application/json', ...CSRF }, body: JSON.stringify(body), signal });
    if (!res.ok || !res.body) {
      let msg = `Request failed (${res.status})`;
      try {
        msg = (await res.json()).error ?? msg;
      } catch {
        /* ignore */
      }
      on.error(msg);
      return;
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('data: ')) data.push(line.slice(6));
        }
        if (!data.length) continue;
        const payload = JSON.parse(data.join('\n'));
        if (event === 'evidence') on.evidence(payload);
        else if (event === 'delta') on.delta(payload.text ?? payload);
        else if (event === 'done') on.done(payload);
        else if (event === 'error') on.error(payload.message ?? 'Assistant error');
      }
    }
  },
};

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
