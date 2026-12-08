import { useEffect, useRef, useState } from 'react';
import type { AnalysisOptions, JobProgress } from '../../../shared/types';
import { api } from '../api';
import { useStore } from '../store';
import { bytes, compact, relative } from '../lib/format';
import { Icon, IconButton } from './ui';

type Source = 'github' | 'zip' | 'folder' | 'local';

export function ConnectScreen() {
  const config = useStore((s) => s.config);
  const analyses = useStore((s) => s.analyses);
  const refresh = useStore((s) => s.refreshAnalyses);
  const openAnalysis = useStore((s) => s.openAnalysis);
  const setActiveJob = useStore((s) => s.setActiveJob);
  const log = useStore((s) => s.log);
  const [source, setSource] = useState<Source>('github');
  const [job, setJob] = useState<JobProgress | null>(null);
  const [jobLog, setJobLog] = useState<JobProgress['log']>([]);
  const [error, setError] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ loaded: number; total: number } | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const unwatch = useRef<(() => void) | null>(null);
  const [options, setOptions] = useState<AnalysisOptions | null>(null);

  useEffect(() => {
    if (config && !options) setOptions(loadOptions(config.defaultOptions));
  }, [config, options]);

  // Resume watching a job that is still running (e.g. after a page reload).
  useEffect(() => {
    api
      .jobs()
      .then((jobs) => {
        const running = jobs.find((j) => j.status === 'running' || j.status === 'queued');
        if (running) watch(running);
      })
      .catch(() => {});
    return () => unwatch.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const watch = (j: JobProgress) => {
    setJob(j);
    setJobLog(j.log);
    setActiveJob(j);
    unwatch.current?.();
    unwatch.current = api.watchJob(
      j.id,
      (p, newLog) => {
        setJob(p);
        setActiveJob(p);
        if (newLog.length) setJobLog((l) => [...l, ...newLog].slice(-400));
        if (p.status === 'done' && p.analysisId) {
          log('info', `Analysis finished: ${p.message}`);
          setActiveJob(null);
          void refresh();
          void openAnalysis(p.analysisId);
        } else if (p.status === 'failed') {
          log('error', `Analysis failed: ${p.error ?? p.message}`);
          setActiveJob(null);
        } else if (p.status === 'cancelled') {
          setActiveJob(null);
        }
      },
      (e) => setError(e.message),
    );
  };

  const start = async (fn: () => Promise<JobProgress>) => {
    setError(null);
    try {
      if (options) saveOptions(options);
      const j = await fn();
      watch(j);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUpload(null);
    }
  };

  if (!config || !options) return <div className="connect" />;

  return (
    <div className="connect">
      <div className="connect-inner">
        <div>
          <h1>Analyse a repository</h1>
          <p className="lead">
            Connect a GitHub repository or upload a project. Repo Atlas parses every file, builds the dependency graph, measures complexity, health, security and history, and lays the codebase out as an explorable 3D city. All numbers come from the
            code itself; anything that cannot be measured is shown as “Not available”.
          </p>
        </div>
        <div className="connect-grid">
          <div className="panel">
            {job ? (
              <JobView
                job={job}
                log={jobLog}
                onCancel={() => void api.cancelJob(job.id).catch((e) => setError((e as Error).message))}
                onBack={() => {
                  unwatch.current?.();
                  setJob(null);
                  setActiveJob(null);
                }}
                error={error}
              />
            ) : upload ? (
              <div className="panel-content">
                <div className="row">
                  <span className="grow">Uploading… {bytes(upload.loaded)} of {bytes(upload.total)}</span>
                  <button className="btn small" onClick={() => uploadAbort.current?.abort()}>
                    Cancel
                  </button>
                </div>
                <div className="progress">
                  <div style={{ width: `${(upload.loaded / Math.max(1, upload.total)) * 100}%` }} />
                </div>
              </div>
            ) : (
              <>
                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={source === 'github'} className={`tab${source === 'github' ? ' on' : ''}`} onClick={() => setSource('github')}>
                    <Icon name="github" size={14} /> GitHub
                  </button>
                  <button role="tab" aria-selected={source === 'zip'} className={`tab${source === 'zip' ? ' on' : ''}`} onClick={() => setSource('zip')}>
                    <Icon name="upload" size={14} /> ZIP archive
                  </button>
                  <button role="tab" aria-selected={source === 'folder'} className={`tab${source === 'folder' ? ' on' : ''}`} onClick={() => setSource('folder')}>
                    <Icon name="folder" size={14} /> Local folder
                  </button>
                  {config.localPathsEnabled && (
                    <button role="tab" aria-selected={source === 'local'} className={`tab${source === 'local' ? ' on' : ''}`} onClick={() => setSource('local')}>
                      <Icon name="terminal" size={14} /> Server path
                    </button>
                  )}
                </div>
                <div className="panel-content">
                  {error && (
                    <div className="callout error">
                      <Icon name="alert" size={15} />
                      <span>{error}</span>
                    </div>
                  )}
                  {source === 'github' && <GithubForm options={options} onStart={(fn) => void start(fn)} />}
                  {source === 'zip' && (
                    <ZipForm
                      maxMb={config.maxUploadMb}
                      onStart={(form) => {
                        const ac = new AbortController();
                        uploadAbort.current = ac;
                        form.append('options', JSON.stringify(options));
                        setUpload({ loaded: 0, total: 1 });
                        void start(() => api.upload(form, (l, t) => setUpload({ loaded: l, total: t }), ac.signal));
                      }}
                      onError={setError}
                    />
                  )}
                  {source === 'folder' && (
                    <FolderForm
                      maxMb={config.maxUploadMb}
                      exclude={options.exclude}
                      onStart={(form) => {
                        const ac = new AbortController();
                        uploadAbort.current = ac;
                        setUpload({ loaded: 0, total: 1 });
                        void start(() => api.upload(form, (l, t) => setUpload({ loaded: l, total: t }), ac.signal));
                      }}
                      options={options}
                      onError={setError}
                    />
                  )}
                  {source === 'local' && <LocalForm options={options} onStart={(fn) => void start(fn)} />}
                  <OptionsEditor options={options} onChange={setOptions} defaults={config.defaultOptions} />
                </div>
              </>
            )}
          </div>

          <div className="panel">
            <div className="panel-title">
              <span className="grow">Analysed repositories</span>
              <IconButton small icon="refresh" title="Refresh" onClick={() => void refresh()} />
            </div>
            {analyses.length === 0 ? (
              <div className="empty">No analyses yet. Results are stored on the server and listed here.</div>
            ) : (
              <div className="analysis-list">
                {analyses.map((a) => (
                  <div key={a.id} className="analysis-item" onClick={() => void openAnalysis(a.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && void openAnalysis(a.id)}>
                    <span className="n">
                      <Icon name={a.source.type === 'github' ? 'github' : 'folder'} size={13} /> {a.source.label}
                    </span>
                    <span className="s">
                      {compact(a.files)} files · {compact(a.codeLines)} code lines · {a.mainLanguage ?? 'mixed'} · {relative(a.analyzedAt)}
                    </span>
                    <span className="actions">
                      {a.source.type === 'github' && a.source.url && (
                        <IconButton
                          small
                          icon="refresh"
                          title="Analyse again (latest commit)"
                          onClick={() => {
                            void start(() => api.startGithub(a.source.url!, a.source.branch, options, true));
                          }}
                        />
                      )}
                      <IconButton
                        small
                        icon="trash"
                        title="Delete this analysis"
                        onClick={() => {
                          if (!confirm(`Delete the analysis of ${a.source.label}? Stored results and the workspace copy are removed.`)) return;
                          void api
                            .deleteAnalysis(a.id)
                            .then(() => refresh())
                            .catch((e) => setError((e as Error).message));
                        }}
                      />
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="panel-content" style={{ borderTop: '1px solid var(--border)' }}>
              <div className="hint">
                AI assistant: {config.assistant.enabled ? `enabled (${config.assistant.model})` : 'not configured — retrieval-only mode'} · server paths: {config.localPathsEnabled ? 'enabled' : 'disabled'} · upload limit {config.maxUploadMb} MB
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const OPTIONS_KEY = 'repo-atlas:analysis-options';
function loadOptions(d: AnalysisOptions): AnalysisOptions {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    if (raw) return { ...d, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return d;
}
function saveOptions(o: AnalysisOptions) {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(o));
  } catch {
    /* ignore */
  }
}

function GithubForm({ options, onStart }: { options: AnalysisOptions; onStart: (fn: () => Promise<JobProgress>) => void }) {
  const config = useStore((s) => s.config)!;
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [tokenMsg, setTokenMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const connected = config.session.githubToken;
  const valid = /^(https?:\/\/)?(www\.)?github\.com\/[\w.-]+\/[\w.-]+|^[\w.-]+\/[\w.-]+$/.test(url.trim());

  const connect = async () => {
    setBusy(true);
    setTokenMsg(null);
    try {
      await api.connectGithub(token.trim());
      setToken('');
      useStore.setState({ config: await api.config() });
      setTokenMsg({ ok: true, text: 'Token connected for this browser session.' });
    } catch (e) {
      setTokenMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    await api.disconnectGithub();
    useStore.setState({ config: await api.config() });
    setTokenMsg({ ok: true, text: 'Token removed from the server session.' });
  };

  return (
    <form
      className="panel-content"
      style={{ padding: 0 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onStart(() => api.startGithub(url.trim(), branch.trim() || undefined, options, true));
      }}
    >
      <div className="field">
        <label htmlFor="gh-url">Repository</label>
        <input id="gh-url" className="input" placeholder="https://github.com/owner/repo  or  owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus spellCheck={false} />
        <span className="hint">Also accepts …/tree/branch/sub/folder to analyse part of a repository.</span>
      </div>
      <div className="field">
        <label htmlFor="gh-branch">Branch, tag or commit (optional)</label>
        <input id="gh-branch" className="input" placeholder="default branch" value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} />
      </div>
      <div className="field">
        <span className="field-label">Private repositories</span>
        {connected ? (
          <div className="callout ok">
            <Icon name="key" size={15} />
            <span className="grow">A GitHub token is connected for this browser session. It is held only in server memory and is used only if the anonymous clone fails.</span>
            <button type="button" className="btn small" onClick={() => void disconnect()}>
              Disconnect
            </button>
          </div>
        ) : (
          <>
            <div className="row">
              <input className="input" type="password" autoComplete="off" placeholder="Personal access token (repo read access)" value={token} onChange={(e) => setToken(e.target.value)} aria-label="GitHub personal access token" />
              <button type="button" className="btn" disabled={token.trim().length < 20 || busy} onClick={() => void connect()}>
                Connect
              </button>
            </div>
            <span className="hint">
              The token is sent once to this server, kept in its memory for your session only, and passed to git through a helper — never in URLs, the browser, logs or reports. Use a fine-grained token with read-only “Contents” access.
              {config.githubTokenConfigured ? ' A server-configured token is also available as a fallback.' : ''}
            </span>
          </>
        )}
        {tokenMsg && <div className={`callout ${tokenMsg.ok ? 'ok' : 'error'}`}>{tokenMsg.text}</div>}
      </div>
      <div className="row">
        <button className="btn primary" type="submit" disabled={!valid}>
          <Icon name="play" size={13} /> Analyse repository
        </button>
      </div>
    </form>
  );
}

function ZipForm({ maxMb, onStart, onError }: { maxMb: number; onStart: (form: FormData) => void; onError: (e: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!/\.zip$/i.test(f.name)) return onError('Please choose a .zip archive.');
    if (f.size > maxMb * 1024 * 1024) return onError(`The archive is ${bytes(f.size)}; the server accepts up to ${maxMb} MB.`);
    onError('');
    setFile(f);
  };
  return (
    <>
      <div
        className={`dropzone${over ? ' over' : ''}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}
      >
        <Icon name="upload" size={22} />
        {file ? (
          <span>
            <b>{file.name}</b> · {bytes(file.size)}
          </span>
        ) : (
          <span>Drop a .zip of the project here, or click to choose one</span>
        )}
        <span className="hint">Up to {maxMb} MB. A single top-level folder is unwrapped automatically. Archives are checked for unsafe paths.</span>
        <input ref={inputRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      <div className="row">
        <button
          className="btn primary"
          disabled={!file}
          onClick={() => {
            if (!file) return;
            const form = new FormData();
            form.append('name', file.name.replace(/\.zip$/i, ''));
            form.append('archive', file, file.name);
            onStart(form);
          }}
        >
          <Icon name="play" size={13} /> Upload and analyse
        </button>
      </div>
    </>
  );
}

function FolderForm({ maxMb, exclude, onStart, onError, options }: { maxMb: number; exclude: string[]; onStart: (form: FormData) => void; onError: (e: string) => void; options: AnalysisOptions }) {
  const [files, setFiles] = useState<{ file: File; path: string }[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // Directory names excluded before upload (simple "name/" patterns from the exclusion list), to avoid sending dependencies.
  const skipDirs = new Set(exclude.filter((p) => /^[\w.@-]+\/$/.test(p)).map((p) => p.slice(0, -1)));
  const total = files.reduce((a, f) => a + f.file.size, 0);
  const tooBig = total > maxMb * 1024 * 1024;
  const choose = (list: FileList | null) => {
    if (!list) return;
    const out: { file: File; path: string }[] = [];
    let skip = 0;
    let root = '';
    for (const f of Array.from(list)) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const parts = rel.split('/');
      root ||= parts.length > 1 ? parts[0] : '';
      if (parts.slice(0, -1).some((p) => skipDirs.has(p))) {
        skip++;
        continue;
      }
      out.push({ file: f, path: rel });
    }
    setFiles(out);
    setSkipped(skip);
    setName(root || 'folder');
    onError(out.length ? '' : 'The folder contains no files after exclusions.');
  };
  return (
    <>
      <div className="dropzone" onClick={() => inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}>
        <Icon name="folder" size={22} />
        {files.length ? (
          <span>
            <b>{name}</b> · {files.length.toLocaleString('en-US')} files · {bytes(total)}
            {skipped ? ` · ${skipped.toLocaleString('en-US')} excluded before upload` : ''}
          </span>
        ) : (
          <span>Choose a project folder from your computer</span>
        )}
        <span className="hint">Files are uploaded to this server for analysis. Excluded folders (node_modules, .git, build output…) are skipped before uploading.</span>
        <input
          ref={(el) => {
            inputRef.current = el;
            if (el) el.setAttribute('webkitdirectory', '');
          }}
          type="file"
          multiple
          hidden
          onChange={(e) => choose(e.target.files)}
        />
      </div>
      {tooBig && <div className="callout error">The selected files total {bytes(total)}; the server accepts up to {maxMb} MB per upload. Add exclusions or upload a ZIP.</div>}
      {files.length > 0 && <div className="hint">Git history is not available for folder uploads (the .git directory is not uploaded); git metrics will show “Not available”.</div>}
      <div className="row">
        <button
          className="btn primary"
          disabled={!files.length || tooBig}
          onClick={() => {
            const form = new FormData();
            form.append('name', name);
            form.append('options', JSON.stringify(options));
            for (const f of files) form.append('files', f.file, f.path);
            onStart(form);
          }}
        >
          <Icon name="play" size={13} /> Upload and analyse
        </button>
      </div>
    </>
  );
}

function LocalForm({ options, onStart }: { options: AnalysisOptions; onStart: (fn: () => Promise<JobProgress>) => void }) {
  const [path, setPath] = useState('');
  return (
    <form
      className="panel-content"
      style={{ padding: 0 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (path.trim()) onStart(() => api.startLocal(path.trim(), options));
      }}
    >
      <div className="field">
        <label htmlFor="local-path">Directory on the server</label>
        <input id="local-path" className="input" placeholder="/path/to/project" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
        <span className="hint">Enabled because the server runs with ALLOW_LOCAL_PATHS=true. The directory is analysed in place (read-only); git history is used if present.</span>
      </div>
      <div className="row">
        <button className="btn primary" type="submit" disabled={!path.trim()}>
          <Icon name="play" size={13} /> Analyse directory
        </button>
      </div>
    </form>
  );
}

function OptionsEditor({ options, onChange, defaults }: { options: AnalysisOptions; onChange: (o: AnalysisOptions) => void; defaults: AnalysisOptions }) {
  const [excl, setExcl] = useState(options.exclude.join('\n'));
  useEffect(() => setExcl(options.exclude.join('\n')), [options.exclude]);
  return (
    <details className="adv">
      <summary>
        <Icon name="chevronRight" size={13} /> Analysis options
      </summary>
      <div className="panel-content" style={{ padding: 0 }}>
        <div className="field">
          <label htmlFor="opt-excl">Excluded paths (gitignore syntax, one per line)</label>
          <textarea
            id="opt-excl"
            className="textarea"
            rows={6}
            value={excl}
            onChange={(e) => setExcl(e.target.value)}
            onBlur={() =>
              onChange({
                ...options,
                exclude: excl
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
        <div className="options-grid">
          <div className="field">
            <label htmlFor="opt-size">Skip files larger than (KB)</label>
            <input id="opt-size" className="input" type="number" min={16} max={8192} value={options.maxFileSizeKb} onChange={(e) => onChange({ ...options, maxFileSizeKb: Number(e.target.value) || defaults.maxFileSizeKb })} />
          </div>
          <div className="field">
            <label htmlFor="opt-depth">Git history depth (commits)</label>
            <input id="opt-depth" className="input" type="number" min={1} max={20000} value={options.historyDepth} onChange={(e) => onChange({ ...options, historyDepth: Number(e.target.value) || defaults.historyDepth })} />
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={options.respectGitignore} onChange={(e) => onChange({ ...options, respectGitignore: e.target.checked })} />
          Respect the repository’s .gitignore files
        </label>
        <label className="check">
          <input type="checkbox" checked={options.checkVulnerabilities} onChange={(e) => onChange({ ...options, checkVulnerabilities: e.target.checked })} />
          Check dependencies for known vulnerabilities (sends package names and versions to the OSV.dev database)
        </label>
        <div className="row">
          <button className="btn small ghost" onClick={() => onChange(defaults)}>
            Reset to defaults
          </button>
        </div>
      </div>
    </details>
  );
}

function JobView({ job, log, onCancel, onBack, error }: { job: JobProgress; log: JobProgress['log']; onCancel: () => void; onBack: () => void; error: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [log.length]);
  const running = job.status === 'running' || job.status === 'queued';
  const elapsed = Math.round((Date.now() - job.startedAt) / 1000);
  return (
    <div className="panel-content">
      <div className="row">
        <span className="grow" style={{ fontWeight: 600 }}>
          {job.status === 'queued' ? 'Queued' : running ? 'Analysing' : job.status === 'done' ? 'Done' : job.status === 'cancelled' ? 'Cancelled' : 'Failed'}
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            · {job.stage} · {elapsed}s
          </span>
        </span>
        {running ? (
          <button className="btn small" onClick={onCancel}>
            <Icon name="stop" size={12} /> Cancel
          </button>
        ) : (
          <button className="btn small" onClick={onBack}>
            Back
          </button>
        )}
      </div>
      <div className="progress" role="progressbar" aria-valuenow={Math.round(job.percent)} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${job.percent}%`, background: job.status === 'failed' ? 'var(--critical)' : undefined }} />
      </div>
      <div className="muted">{job.message}</div>
      {job.error && (
        <div className="callout error">
          <Icon name="alert" size={15} />
          <span>{job.error}</span>
        </div>
      )}
      {error && <div className="callout error">{error}</div>}
      <div className="job-log" ref={ref}>
        {log.map((l, i) => (
          <div key={i} className="console-line" style={{ gridTemplateColumns: '78px 1fr' }}>
            <span className="ts">{new Date(l.t).toLocaleTimeString()}</span>
            <span>{l.msg}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
