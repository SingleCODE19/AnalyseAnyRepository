import { useEffect, useMemo, useState } from 'react';
import type { FileDetail, Finding, Severity, SymbolInfo } from '../../../shared/types';
import { SEVERITIES } from '../../../shared/types';
import { api } from '../api';
import { healthStatus, rampHex, SEVERITY_COLOR } from '../lib/colors';
import { sevRank } from '../lib/model';
import { bytes, compact, date, num, pct, plural, relative } from '../lib/format';
import { getEngine, useStore } from '../store';
import { FileLink, Icon, Kv, NotAvailable, SeverityBadge, Spinner } from './ui';
import { SourceView } from './SourceView';

export function Inspector() {
  const selection = useStore((s) => s.selection);
  if (!selection) return <RepoInspector />;
  if (selection.kind === 'file') return <FileInspector key={selection.id} id={selection.id} />;
  if (selection.kind === 'folder') return <FolderInspector key={selection.id} id={selection.id} />;
  return <EdgeInspector key={`${selection.source}:${selection.target}`} source={selection.source} target={selection.target} />;
}

/* ----------------------------------------------------------------------- shared bits ----------------------------------------------------------------------- */

export function FindingCard({ f, showFile = false }: { f: Finding; showFile?: boolean }) {
  const openSource = useStore((s) => s.openSource);
  const select = useStore((s) => s.select);
  const model = useStore((s) => s.model);
  return (
    <div className="finding">
      <div className="head">
        <SeverityBadge severity={f.severity} />
        <span className="title">{f.title}</span>
        <span className={`conf ${f.confidence}`} title={f.confidence === 'confirmed' ? 'Derived from exact evidence (syntax tree, manifest or pattern match)' : 'Heuristic: a possibility that needs human review'}>
          {f.confidence}
        </span>
      </div>
      <div className="msg">{f.message}</div>
      {f.evidence && <div className="evidence">{f.evidence}</div>}
      {f.suggestion && <div className="sugg">Suggestion: {f.suggestion}</div>}
      <div className="row wrap" style={{ gap: 10 }}>
        {f.file != null && (showFile || f.line) && (
          <button className="file-link" onClick={() => openSource(f.file!, f.line ?? 1, f.endLine)}>
            {showFile ? model?.files[f.file]?.path : ''}
            {f.line ? `${showFile ? ':' : 'line '}${f.line}${f.endLine && f.endLine !== f.line ? `–${f.endLine}` : ''}` : ''}
          </button>
        )}
        {f.folder != null && (
          <button className="file-link" onClick={() => select({ kind: 'folder', id: f.folder! }, { fly: true })}>
            {model?.scene.folders[f.folder]?.path || '/'}
          </button>
        )}
        {f.related?.slice(0, 6).map((r, i) => (
          <FileLink key={i} file={r.file} line={r.line} endLine={r.endLine} />
        ))}
        <span className="faint" style={{ fontSize: 11, marginLeft: 'auto' }}>
          {f.rule}
        </span>
      </div>
    </div>
  );
}

function sortFindings(list: Finding[]) {
  return [...list].sort((a, b) => sevRank(b.severity) - sevRank(a.severity) || (a.line ?? 0) - (b.line ?? 0));
}

function Section({ title, count, children, action }: { title: string; count?: number | string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="section">
      <h3>
        <span className="grow">
          {title} {count != null && <span className="count">· {count}</span>}
        </span>
        {action}
      </h3>
      {children}
    </section>
  );
}

function ccStyle(cc: number | undefined) {
  if (cc == null) return { background: 'var(--surface-3)', color: 'var(--text-3)' };
  const t = Math.min(1, Math.log1p(cc) / Math.log1p(30));
  return { background: rampHex(t) + '33', color: cc > 10 ? '#fbc24a' : 'var(--text-2)' };
}

const KIND_ABBR: Record<string, string> = { function: 'fn', method: 'm', constructor: 'new', class: 'C', interface: 'I', struct: 'S', enum: 'E', trait: 'T', type: 'T', component: '<>', module: 'mod', object: 'obj' };

function SymbolList({ file, symbols }: { file: number; symbols: SymbolInfo[] }) {
  const openSource = useStore((s) => s.openSource);
  const [sort, setSort] = useState<'line' | 'complexity'>('line');
  const list = useMemo(() => {
    const l = [...symbols];
    if (sort === 'complexity') l.sort((a, b) => (b.complexity ?? -1) - (a.complexity ?? -1));
    else l.sort((a, b) => a.startLine - b.startLine);
    return l;
  }, [symbols, sort]);
  if (!symbols.length) return <div className="hint">No functions or classes were found in this file.</div>;
  return (
    <>
      <div className="row">
        <span className="hint grow">Floors in the 3D building mark where each one sits in the file (line 1 at the top).</span>
        <select className="select small" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value as 'line' | 'complexity')} aria-label="Sort symbols">
          <option value="line">By position</option>
          <option value="complexity">By complexity</option>
        </select>
      </div>
      <div className="symbols">
        {list.map((s, i) => (
          <button key={i} className={`symbol${s.parent && sort === 'line' ? ' nested' : ''}`} onClick={() => openSource(file, s.startLine, s.endLine)} title={`${s.kind} ${s.parent ? s.parent + '.' : ''}${s.name} · lines ${s.startLine}–${s.endLine}${s.params != null ? ` · ${s.params} parameters` : ''}${s.maxNesting != null ? ` · nesting ${s.maxNesting}` : ''}`}>
            <span className="kind">{KIND_ABBR[s.kind] ?? s.kind}</span>
            <span className="nm">
              {sort === 'complexity' && s.parent ? `${s.parent}.` : ''}
              {s.name}
              {s.async ? ' (async)' : ''}
            </span>
            <span className="ln">
              L{s.startLine} · {s.lines}
            </span>
            {s.complexity != null ? (
              <span className="cc" style={ccStyle(s.complexity)} title="Cyclomatic complexity">
                CC {s.complexity}
              </span>
            ) : s.methods != null ? (
              <span className="cc" style={ccStyle(undefined)}>
                {s.methods} m
              </span>
            ) : (
              <span />
            )}
          </button>
        ))}
      </div>
    </>
  );
}

function DepList({ items, dir, self }: { items: FileDetail['incoming']; dir: 'in' | 'out'; self: number }) {
  const select = useStore((s) => s.select);
  const [all, setAll] = useState(false);
  if (!items.length) return <div className="hint">{dir === 'in' ? 'No internal file imports this file.' : 'This file imports no other internal file.'}</div>;
  const shown = all ? items : items.slice(0, 12);
  return (
    <>
      <div className="list">
        {shown.map((d) => (
          <button
            key={d.file}
            className="list-item"
            onClick={() => select(dir === 'in' ? { kind: 'edge', source: d.file, target: self } : { kind: 'edge', source: self, target: d.file }, { fly: true })}
            title={`${d.path}\nClick to see why this dependency exists`}
          >
            <Icon name={dir === 'in' ? 'chevronLeft' : 'chevronRight'} size={13} />
            <span className="main mono">{d.path}</span>
            <span className="side">
              {d.kinds.join(', ')} · L{d.lines.slice(0, 3).join(', ')}
              {d.lines.length > 3 ? '…' : ''}
            </span>
          </button>
        ))}
      </div>
      {items.length > 12 && (
        <button className="btn small ghost" style={{ justifySelf: 'start' }} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </>
  );
}

/* ----------------------------------------------------------------------- file ----------------------------------------------------------------------- */

function FileInspector({ id }: { id: number }) {
  const analysisId = useStore((s) => s.analysisId);
  const model = useStore((s) => s.model);
  const askAssistant = useStore((s) => s.askAssistant);
  const setFilters = useStore((s) => s.setFilters);
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!analysisId) return;
    let cancelled = false;
    setDetail(null);
    setError(null);
    api
      .file(analysisId, id)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [analysisId, id]);

  if (!model) return null;
  const sf = model.files[id];
  if (!sf) return <div className="inspector">File not found.</div>;
  const h = healthStatus(sf.health);
  const c = sf.complexity;
  const g = sf.git;
  const file = detail?.file;
  const findings = detail ? sortFindings(detail.findings) : [];
  const hot = model.hotspotRank.get(id);

  return (
    <div className="inspector">
      <div className="insp-title">
        <h2>
          <Icon name="file" size={16} /> {sf.name}
        </h2>
        <div className="path">{sf.path}</div>
        <div className="tags" style={{ marginTop: 4 }}>
          <span className="tag accent">{sf.language}</span>
          <span className="tag">{sf.category}</span>
          <span className="tag" title="Inferred architecture layer">
            {model.layerLabel.get(sf.layer) ?? sf.layer}
          </span>
          <span className="tag" title="Module">
            module {sf.module}
          </span>
          {sf.entry && <span className="tag warn" title="Entry point">entry: {sf.entry}</span>}
          {sf.generated && <span className="tag">generated</span>}
          {sf.binary && <span className="tag">binary</span>}
          {hot && <span className="tag crit">hotspot #{hot}</span>}
          <span className="tag" title={sf.parseNote ?? (sf.parsed === 'ast' ? 'Parsed with a syntax-tree parser' : 'Only line counts and pattern scans')}>
            {sf.parsed === 'ast' ? 'AST parsed' : sf.parsed === 'lexical' ? 'lexical only' : 'not parsed'}
          </span>
        </div>
      </div>

      <div className="row wrap">
        <button className="btn small" onClick={() => getEngine()?.flyToFile(id)}>
          <Icon name="target" size={13} /> Focus
        </button>
        <button className="btn small" onClick={() => askAssistant(`Explain what ${sf.path} does, how it is used, and any risks in it.`)}>
          <Icon name="sparkle" size={13} /> Ask about this file
        </button>
        <button className="btn small ghost" onClick={() => void navigator.clipboard?.writeText(sf.path)} title="Copy path">
          <Icon name="copy" size={13} /> Copy path
        </button>
      </div>

      <div className="kv-grid three">
        <Kv k="Lines" v={num(sf.lines.total)} sub={`${num(sf.lines.code)} code`} />
        <Kv k="Comments / blank" v={`${num(sf.lines.comment)} / ${num(sf.lines.blank)}`} />
        <Kv k="Size" v={bytes(sf.size)} />
        <Kv k="Imports (internal)" v={num(sf.fanOut)} sub={detail ? `+${detail.externals.length} ext.` : undefined} />
        <Kv k="Imported by" v={num(sf.fanIn)} sub="files" onClick={sf.fanIn ? () => useStore.getState().setMode('dependency') : undefined} title="Switch to dependency mode" />
        <Kv k="Exports" v={num(sf.exportCount)} />
        <Kv k="Functions / classes" v={num(sf.symbolCount)} />
        <Kv k="Max complexity" v={c ? num(c.max) : <NotAvailable />} sub={c ? `avg ${c.avg.toFixed(1)}` : undefined} title="Highest cyclomatic complexity of any function" />
        <Kv k="Maintainability" v={c?.maintainability != null ? num(c.maintainability) : <NotAvailable />} sub={c?.maintainability != null ? '/ 100' : undefined} />
        <Kv k="Health" v={sf.health != null ? <span className="status-label"><i style={{ background: h.color }} />{sf.health}</span> : <NotAvailable />} sub={sf.health != null ? h.label : undefined} />
        <Kv k="Tests" v={sf.category === 'test' ? `${sf.testCases} cases` : sf.testLink ? (sf.testLink === 'direct' ? 'Direct' : 'Indirect') : 'None found'} sub={sf.testedBy.length ? `${sf.testedBy.length} files` : undefined} />
        <Kv k="Duplicated lines" v={num(sf.duplicatedLines)} />
        <Kv k="Last modified" v={g ? date(g.lastCommit) : <NotAvailable />} sub={g ? relative(g.lastCommit) : undefined} title={g ? `Last commit touching this file: ${g.lastCommit}` : 'No git history available'} />
        <Kv k="Commits" v={g ? num(g.commits) : <NotAvailable />} sub={g ? `${g.recentCommits} in last 90d` : undefined} />
        <Kv k="Authors" v={g ? num(g.authors) : <NotAvailable />} sub={g ? `${g.topAuthor} ${pct(g.topAuthorShare * 100)}` : undefined} />
      </div>

      {error && (
        <div className="callout error">
          <Icon name="alert" size={15} /> Could not load file details: {error}
        </div>
      )}
      {!detail && !error && (
        <div className="row muted">
          <Spinner /> Loading details…
        </div>
      )}

      {detail && (
        <>
          <Section title="What this file does">
            <ul className="desc">
              {detail.description.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </Section>

          {findings.length > 0 && (
            <Section title="Findings" count={findings.length} action={<button className="btn small ghost" onClick={() => { setFilters({}); useStore.getState().setBottom('findings'); }}>All findings</button>}>
              {findings.slice(0, 30).map((f) => (
                <FindingCard key={f.id} f={f} />
              ))}
              {findings.length > 30 && <div className="more">{findings.length - 30} more in the findings panel.</div>}
            </Section>
          )}

          {file && file.symbols.length > 0 && (
            <Section title="Functions & classes" count={file.symbols.length}>
              <SymbolList file={id} symbols={file.symbols} />
            </Section>
          )}

          {detail.endpoints.length > 0 && (
            <Section title="API endpoints" count={detail.endpoints.length}>
              <div className="list">
                {detail.endpoints.map((e, i) => (
                  <button key={i} className="list-item" onClick={() => useStore.getState().openSource(id, e.line)}>
                    <span className="tag accent" style={{ minWidth: 50, justifyContent: 'center' }}>
                      {e.method}
                    </span>
                    <span className="main mono">{e.path}</span>
                    <span className="side">
                      {e.framework} · L{e.line}
                    </span>
                  </button>
                ))}
              </div>
            </Section>
          )}

          <Section title="Imports" count={detail.outgoing.length}>
            <DepList items={detail.outgoing} dir="out" self={id} />
            {detail.externals.length > 0 && (
              <div className="tags">
                {detail.externals.map((e) => (
                  <span key={e} className="tag" title="External package">
                    <Icon name="package" size={11} /> {e}
                  </span>
                ))}
              </div>
            )}
          </Section>

          <Section title="Imported by" count={detail.incoming.length}>
            <DepList items={detail.incoming} dir="in" self={id} />
          </Section>

          {detail.cycles.length > 0 && (
            <Section title="Circular dependencies" count={detail.cycles.length}>
              {detail.cycles.map((cid) => (
                <CyclePath key={cid} cycle={cid} />
              ))}
            </Section>
          )}

          {(sf.testedBy.length > 0 || sf.tests.length > 0) && (
            <Section title={sf.category === 'test' ? 'Files exercised by this test' : 'Tests'} count={sf.category === 'test' ? sf.tests.length : sf.testedBy.length}>
              <div className="list">
                {(sf.category === 'test' ? sf.tests : sf.testedBy).slice(0, 20).map((t) => (
                  <button key={t} className="list-item" onClick={() => useStore.getState().select({ kind: 'file', id: t }, { fly: true })}>
                    <Icon name="check" size={13} />
                    <span className="main mono">{model.files[t].path}</span>
                  </button>
                ))}
              </div>
              {sf.category !== 'test' && sf.testLink === 'indirect' && <div className="hint">Reached from tests through imports (indirect); no test targets it by name or direct import.</div>}
            </Section>
          )}

          {detail.duplicates.length > 0 && (
            <Section title="Duplicated blocks" count={detail.duplicates.length}>
              <div className="list">
                {detail.duplicates.slice(0, 10).map((d) => (
                  <div key={d.id} className="list-item static" style={{ display: 'grid', gap: 4 }}>
                    <span>
                      {d.lines} lines repeated {d.occurrences.length}×
                    </span>
                    <span className="row wrap">
                      {d.occurrences.map((o, i) => (
                        <FileLink key={i} file={o.file} line={o.startLine} endLine={o.endLine} />
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </Section>
          )}

          <Section title="Source">
            {sf.binary ? <div className="hint">Binary file: no preview.</div> : <SourceView fileId={id} />}
          </Section>
        </>
      )}
    </div>
  );
}

function CyclePath({ cycle }: { cycle: number }) {
  const model = useStore((s) => s.model);
  const c = model?.scene.cycles.find((x) => x.id === cycle);
  if (!model || !c) return null;
  return (
    <div className="list">
      <div className="list-item static" style={{ display: 'grid', gap: 3 }}>
        <span className="faint" style={{ fontSize: 11.5 }}>
          Cycle of {c.files.length} files · import path:
        </span>
        {c.path.map((p, i) => (
          <span key={i} className="row" style={{ gap: 6 }}>
            <FileLink file={p.from} line={p.line}>
              {model.files[p.from].path}:{p.line}
            </FileLink>
            <span className="faint">→</span>
            <span className="mono ellipsis" style={{ fontSize: 11.5 }}>
              {model.files[p.to].name}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------- folder ----------------------------------------------------------------------- */

function FolderInspector({ id }: { id: number }) {
  const model = useStore((s) => s.model);
  const setFilters = useStore((s) => s.setFilters);
  const enterFolder = useStore((s) => s.enterFolder);
  const select = useStore((s) => s.select);
  const askAssistant = useStore((s) => s.askAssistant);
  const info = useMemo(() => {
    if (!model) return null;
    const ids = model.subtreeFiles(id);
    const inside = new Set(ids);
    const langs = new Map<string, number>();
    const sev: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    let healthSum = 0;
    let healthN = 0;
    let maxCC = 0;
    let tests = 0;
    for (const fid of ids) {
      const f = model.files[fid];
      langs.set(f.language, (langs.get(f.language) ?? 0) + f.lines.code);
      for (const s of SEVERITIES) sev[s] += f.findingCounts[s];
      if (f.health != null) {
        healthSum += f.health;
        healthN++;
      }
      if (f.complexity) maxCC = Math.max(maxCC, f.complexity.max);
      if (f.category === 'test') tests++;
    }
    let inEdges = 0;
    let outEdges = 0;
    const outFolders = new Map<number, number>();
    const inFolders = new Map<number, number>();
    for (const e of model.scene.edges) {
      const si = inside.has(e.source);
      const ti = inside.has(e.target);
      if (si && !ti) {
        outEdges++;
        const tf = model.files[e.target].folder;
        outFolders.set(tf, (outFolders.get(tf) ?? 0) + 1);
      } else if (!si && ti) {
        inEdges++;
        const sf = model.files[e.source].folder;
        inFolders.set(sf, (inFolders.get(sf) ?? 0) + 1);
      }
    }
    const largest = [...ids].sort((a, b) => model.files[b].lines.total - model.files[a].lines.total).slice(0, 6);
    const complex = [...ids].filter((f) => model.files[f].complexity).sort((a, b) => model.files[b].complexity!.max - model.files[a].complexity!.max).slice(0, 6);
    const totalCode = [...langs.values()].reduce((a, b) => a + b, 0);
    return {
      ids,
      langs: [...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([l, n]) => ({ l, p: totalCode ? (n / totalCode) * 100 : 0 })),
      sev,
      health: healthN ? Math.round(healthSum / healthN) : null,
      maxCC,
      tests,
      inEdges,
      outEdges,
      outFolders: [...outFolders.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
      inFolders: [...inFolders.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
      largest,
      complex,
    };
  }, [model, id]);
  if (!model || !info) return null;
  const d = model.scene.folders[id];
  const own = model.overview.git.ownership.find((o) => o.folder === id);
  const folderFindings = model.findingsByFolder.get(id) ?? [];
  const h = healthStatus(info.health);
  const totalFindings = Object.values(info.sev).reduce((a, b) => a + b, 0);
  return (
    <div className="inspector">
      <div className="insp-title">
        <h2>
          <Icon name="folder" size={16} /> {id === 0 ? model.overview.meta.name : d.name + '/'}
        </h2>
        <div className="path">{d.path || '(repository root)'}</div>
        <div className="tags" style={{ marginTop: 4 }}>
          <span className="tag">{model.layerLabel.get(d.layer) ?? d.layer}</span>
          {info.langs.slice(0, 3).map((l) => (
            <span key={l.l} className="tag">
              {l.l} {pct(l.p)}
            </span>
          ))}
        </div>
      </div>
      <div className="row wrap">
        <button className="btn small" onClick={() => enterFolder(id)}>
          <Icon name="target" size={13} /> Enter
        </button>
        <button className="btn small" onClick={() => setFilters({ folder: id })}>
          <Icon name="filter" size={13} /> Filter to folder
        </button>
        <button className="btn small" onClick={() => askAssistant(`What is the responsibility of the ${d.path || 'root'} folder and how does it interact with the rest of the codebase?`)}>
          <Icon name="sparkle" size={13} /> Ask
        </button>
      </div>
      <div className="kv-grid three">
        <Kv k="Files" v={num(d.totalFiles)} sub={`${d.files.length} direct`} />
        <Kv k="Sub-folders" v={num(d.children.length)} />
        <Kv k="Lines" v={compact(d.totalLines)} sub={`${compact(d.codeLines)} code`} />
        <Kv k="Avg file health" v={info.health != null ? <span className="status-label"><i style={{ background: h.color }} />{info.health}</span> : <NotAvailable />} sub={info.health != null ? h.label : undefined} />
        <Kv k="Max complexity" v={info.maxCC ? num(info.maxCC) : <NotAvailable />} />
        <Kv k="Test files" v={num(info.tests)} />
        <Kv k="Imports out" v={num(info.outEdges)} sub="edges" />
        <Kv k="Imports in" v={num(info.inEdges)} sub="edges" />
        <Kv k="Findings" v={num(totalFindings)} onClick={totalFindings ? () => { setFilters({ folder: id }); useStore.getState().setBottom('findings'); } : undefined} />
      </div>
      {totalFindings > 0 && (
        <div className="row wrap">
          {SEVERITIES.filter((s) => info.sev[s]).map((s) => (
            <span key={s} className="row" style={{ gap: 4 }}>
              <SeverityBadge severity={s} /> <span className="muted">{info.sev[s]}</span>
            </span>
          ))}
        </div>
      )}
      {own && (
        <Section title="Ownership (git)">
          <div className="muted">
            {own.topAuthor} authored {pct(own.share * 100)} of commits here; {plural(own.authors, 'author')} in total.
          </div>
        </Section>
      )}
      {(info.outFolders.length > 0 || info.inFolders.length > 0) && (
        <Section title="Relationships">
          {info.outFolders.length > 0 && (
            <>
              <div className="hint">Depends on</div>
              <div className="list">
                {info.outFolders.map(([f, n]) => (
                  <button key={f} className="list-item" onClick={() => select({ kind: 'folder', id: f }, { fly: true })}>
                    <Icon name="chevronRight" size={13} />
                    <span className="main mono">{model.scene.folders[f].path || '/'}</span>
                    <span className="side">{plural(n, 'import')}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {info.inFolders.length > 0 && (
            <>
              <div className="hint">Used by</div>
              <div className="list">
                {info.inFolders.map(([f, n]) => (
                  <button key={f} className="list-item" onClick={() => select({ kind: 'folder', id: f }, { fly: true })}>
                    <Icon name="chevronLeft" size={13} />
                    <span className="main mono">{model.scene.folders[f].path || '/'}</span>
                    <span className="side">{plural(n, 'import')}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Section>
      )}
      <Section title="Largest files">
        <div className="list">
          {info.largest.map((f) => (
            <button key={f} className="list-item" onClick={() => select({ kind: 'file', id: f }, { fly: true })}>
              <span className="main mono">{model.files[f].path.slice(d.path ? d.path.length + 1 : 0)}</span>
              <span className="side">{num(model.files[f].lines.total)} lines</span>
            </button>
          ))}
        </div>
      </Section>
      {info.complex.length > 0 && (
        <Section title="Most complex files">
          <div className="list">
            {info.complex.map((f) => (
              <button key={f} className="list-item" onClick={() => select({ kind: 'file', id: f }, { fly: true })}>
                <span className="main mono">{model.files[f].path.slice(d.path ? d.path.length + 1 : 0)}</span>
                <span className="cc" style={ccStyle(model.files[f].complexity!.max)}>
                  CC {model.files[f].complexity!.max}
                </span>
              </button>
            ))}
          </div>
        </Section>
      )}
      {folderFindings.length > 0 && (
        <Section title="Folder findings" count={folderFindings.length}>
          {folderFindings.map((f) => (
            <FindingCard key={f.id} f={f} />
          ))}
        </Section>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------------- edge ----------------------------------------------------------------------- */

function EdgeInspector({ source, target }: { source: number; target: number }) {
  const analysisId = useStore((s) => s.analysisId);
  const model = useStore((s) => s.model);
  const select = useStore((s) => s.select);
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!analysisId) return;
    let cancelled = false;
    api
      .file(analysisId, source)
      .then((d) => !cancelled && setDetail(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [analysisId, source]);
  if (!model) return null;
  const ei = model.edgeIndex.get(`${source}:${target}`);
  const edge = ei != null ? model.scene.edges[ei] : null;
  const imports = detail?.file.imports.filter((i) => i.targets?.includes(target)) ?? [];
  const cycles = model.scene.cycles.filter((c) => c.files.includes(source) && c.files.includes(target));
  const reverse = model.edgeIndex.has(`${target}:${source}`);
  const RES: Record<string, string> = { path: 'resolved by relative/absolute path', alias: 'resolved through a configured path alias', workspace: 'resolved to a workspace package', package: 'resolved by package/module name', symbol: 'resolved by symbol name', heuristic: 'resolved heuristically by name (verify)' };
  return (
    <div className="inspector">
      <div className="insp-title">
        <h2>
          <Icon name="link" size={16} /> Dependency
        </h2>
        <div className="path">Why does this connection exist?</div>
      </div>
      <div className="list">
        <button className="list-item" onClick={() => select({ kind: 'file', id: source }, { fly: true })}>
          <span className="tag">from</span>
          <span className="main mono">{model.files[source].path}</span>
        </button>
        <button className="list-item" onClick={() => select({ kind: 'file', id: target }, { fly: true })}>
          <span className="tag">to</span>
          <span className="main mono">{model.files[target].path}</span>
        </button>
      </div>
      {edge && (
        <div className="kv-grid three">
          <Kv k="Import statements" v={num(edge.weight)} />
          <Kv k="Kind" v={edge.kinds.join(', ')} />
          <Kv k="Type-only" v={edge.typeOnly ? 'Yes' : 'No'} />
        </div>
      )}
      {error && <div className="callout error">Could not load the import statements: {error}</div>}
      <Section title="Import statements in the source file" count={imports.length || undefined}>
        {!detail && !error && <Spinner />}
        {detail && !imports.length && <div className="hint">The edge was recorded from lines {edge?.lines.join(', ')}.</div>}
        {imports.map((imp, i) => (
          <div key={i} className="finding">
            <div className="head">
              <span className="tag accent">{imp.kind}</span>
              <span className="title mono" style={{ fontSize: 12 }}>
                {imp.spec}
              </span>
              <button className="file-link" onClick={() => useStore.getState().openSource(source, imp.line)}>
                line {imp.line}
              </button>
            </div>
            <div className="msg">
              {imp.names.length ? `Imports ${imp.names.slice(0, 12).join(', ')}${imp.names.length > 12 ? '…' : ''}` : 'Imports the module for its side effects or as a whole'}
              {imp.typeOnly ? ' (types only, erased at runtime)' : ''}.
            </div>
            {imp.resolution && <div className="sugg">{RES[imp.resolution] ?? imp.resolution}</div>}
          </div>
        ))}
      </Section>
      {(cycles.length > 0 || reverse) && (
        <Section title="Circularity">
          {reverse && <div className="callout error">The target also imports the source: these two files depend on each other directly.</div>}
          {cycles.map((c) => (
            <CyclePath key={c.id} cycle={c.id} />
          ))}
        </Section>
      )}
      {edge && edge.lines.length > 0 && (
        <Section title="Source of the importing file">
          <SourceAt file={source} line={edge.lines[0]} />
        </Section>
      )}
    </div>
  );
}

function SourceAt({ file, line }: { file: number; line: number }) {
  const openSource = useStore((s) => s.openSource);
  useEffect(() => {
    useStore.setState({ sourceTarget: { file, line, nonce: Date.now() } });
  }, [file, line]);
  return (
    <>
      <SourceView fileId={file} />
      <button className="btn small ghost" style={{ justifySelf: 'start' }} onClick={() => openSource(file, line)}>
        Open the file
      </button>
    </>
  );
}

/* ----------------------------------------------------------------------- repository ----------------------------------------------------------------------- */

function RepoInspector() {
  const model = useStore((s) => s.model);
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  if (!model) return null;
  const o = model.overview;
  const s = o.summary;
  const h = healthStatus(s.health.score);
  return (
    <div className="inspector">
      <div className="insp-title">
        <h2>
          <Icon name={o.meta.source.type === 'github' ? 'github' : 'folder'} size={16} /> {o.meta.name}
        </h2>
        <div className="path">
          {o.meta.source.label}
          {o.meta.source.branch ? ` · ${o.meta.source.branch}` : ''}
          {o.git.head ? ` · ${o.git.head.slice(0, 10)}` : ''}
        </div>
      </div>
      <div className="callout">
        <Icon name="info" size={15} />
        <span>Select a file or folder in the 3D view or the explorer to inspect it. Double-click a folder to enter it; double-click a file to focus it.</span>
      </div>
      <div className="kv-grid three">
        <Kv k="Files" v={num(s.files)} />
        <Kv k="Code lines" v={compact(s.codeLines)} />
        <Kv k="Main language" v={s.mainLanguage ?? <NotAvailable />} />
        <Kv k="Health" v={s.health.score != null ? <span className="status-label"><i style={{ background: h.color }} />{s.health.score}</span> : <NotAvailable />} sub={s.health.score != null ? h.label : undefined} onClick={() => setView('dashboard')} />
        <Kv k="Findings" v={num(Object.values(s.findings).reduce((a, b) => a + b, 0))} onClick={() => useStore.getState().setBottom('findings')} />
        <Kv k="Cycles" v={num(s.cycles)} onClick={s.cycles ? () => useStore.getState().setBottom('cycles') : undefined} />
      </div>
      <Section title="Entry points" count={o.architecture.entryPoints.length}>
        {o.architecture.entryPoints.length ? (
          <div className="list">
            {o.architecture.entryPoints.slice(0, 12).map((e, i) => (
              <button key={i} className="list-item" onClick={() => select({ kind: 'file', id: e.file }, { fly: true })} title={e.reason}>
                <span className="tag">{e.kind}</span>
                <span className="main mono">{model.files[e.file].path}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="hint">No entry point could be identified from manifests, scripts or code.</div>
        )}
      </Section>
      <Section title="Top-level folders">
        <div className="list">
          {[...model.scene.folders[0].children]
            .sort((a, b) => model.scene.folders[b].totalLines - model.scene.folders[a].totalLines)
            .slice(0, 12)
            .map((f) => (
              <button key={f} className="list-item" onClick={() => select({ kind: 'folder', id: f }, { fly: true })}>
                <Icon name="folder" size={13} />
                <span className="main">{model.scene.folders[f].name}/</span>
                <span className="side">
                  {compact(model.scene.folders[f].totalFiles)} files · {compact(model.scene.folders[f].totalLines)} lines
                </span>
              </button>
            ))}
        </div>
      </Section>
      {SEVERITIES.some((sv) => s.findings[sv] > 0) && (
        <Section title="Findings by severity">
          <div className="row wrap">
            {SEVERITIES.filter((sv) => s.findings[sv] > 0).map((sv) => (
              <button
                key={sv}
                className="chip"
                onClick={() => {
                  useStore.getState().setFilters({ severity: sv === 'info' ? '' : sv });
                  useStore.getState().setBottom('findings');
                }}
              >
                <i style={{ width: 7, height: 7, borderRadius: 4, background: SEVERITY_COLOR[sv] }} />
                {sv} <span className="n">{s.findings[sv]}</span>
              </button>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
