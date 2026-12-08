import { useMemo, useState, type ReactNode } from 'react';
import type { Finding, StackItem } from '../../../shared/types';
import { healthStatus, languageSlots, OTHER, SEQ_RAMP, CATEGORICAL } from '../lib/colors';
import { sevRank } from '../lib/model';
import { compact, date, dateTime, num, pct, plural } from '../lib/format';
import { getEngine, useStore } from '../store';
import { FileLink, Icon, NotAvailable, SeverityBadge } from './ui';
import type { Mode } from '../types';

export function Dashboard() {
  const model = useStore((s) => s.model);
  const setView = useStore((s) => s.setView);
  const setMode = useStore((s) => s.setMode);
  const setBottom = useStore((s) => s.setBottom);
  const setFilters = useStore((s) => s.setFilters);
  const resetFilters = useStore((s) => s.resetFilters);
  const select = useStore((s) => s.select);
  const setDialog = useStore((s) => s.setDialog);
  if (!model) return null;
  const o = model.overview;
  const s = o.summary;
  const g = o.git;
  const goMode = (m: Mode) => {
    setMode(m);
    setView('scene');
  };
  const goBottom = (t: Parameters<typeof setBottom>[0]) => {
    setBottom(t);
  };
  const totalFindings = Object.values(s.findings).reduce((a, b) => a + b, 0);

  return (
    <div className="dashboard">
      <div className="dash-inner">
        <div className="dash-head">
          <div className="grow">
            <h1>{o.meta.name}</h1>
            <div className="sub">
              {o.meta.source.label}
              {o.meta.source.branch ? ` · branch ${o.meta.source.branch}` : g.branch ? ` · branch ${g.branch}` : ''}
              {g.head ? ` · ${g.head.slice(0, 10)}` : ''} · analysed {dateTime(o.meta.analyzedAt)} in {(o.meta.durationMs / 1000).toFixed(1)} s · engine {o.meta.engineVersion}
            </div>
          </div>
          <button className="btn" onClick={() => setView('scene')}>
            <Icon name="cube" size={14} /> Open 3D explorer
          </button>
          <button className="btn" onClick={() => setDialog('export')}>
            <Icon name="download" size={14} /> Export report
          </button>
        </div>

        <div className="tiles">
          <Tile k="Files" v={compact(s.files)} sub={`${num(s.folders)} folders`} onClick={() => goMode('structure')} title="Show the structure view" />
          <Tile k="Lines of code" v={compact(s.codeLines)} sub={`${compact(s.totalLines)} total · ${compact(s.commentLines)} comments`} onClick={() => goMode('structure')} />
          <Tile k="Languages" v={num(s.languages.filter((l) => l.type === 'programming').length)} sub={s.mainLanguage ? `mainly ${s.mainLanguage}` : 'Not available'} onClick={() => goMode('structure')} />
          <Tile k="Functions" v={compact(s.functions)} sub={`${compact(s.classes)} classes`} onClick={() => goMode('complexity')} title="Show complexity" />
          <Tile k="Avg complexity" v={s.avgComplexity != null ? s.avgComplexity.toFixed(1) : <NotAvailable />} sub={s.avgMaintainability != null ? `maintainability ${s.avgMaintainability.toFixed(0)}/100` : 'maintainability not available'} onClick={() => goMode('complexity')} />
          <Tile k="API endpoints" v={num(s.endpoints)} sub="detected routes" onClick={() => goBottom('endpoints')} />
          <Tile
            k="Tests"
            v={num(s.testFiles)}
            sub={`${compact(s.testCases)} test cases${s.coverage ? ` · ${s.coverage.linePercent.toFixed(0)}% coverage` : ''}`}
            onClick={() => {
              resetFilters();
              setFilters({ categories: ['test'] });
              setView('scene');
            }}
            title="Highlight test files"
          />
          <Tile k="External packages" v={num(s.externalDependencies)} sub={`${num(s.declaredDependencies)} declared`} onClick={() => goBottom('dependencies')} />
          <Tile k="Internal imports" v={compact(s.internalEdges)} sub="file → file edges" onClick={() => goMode('dependency')} />
          <Tile k="Circular dependencies" v={num(s.cycles)} sub={s.cycles ? 'see cycles' : 'none found'} onClick={() => (s.cycles ? goBottom('cycles') : goMode('dependency'))} />
          <Tile
            k="Duplication"
            v={pct(s.duplication.percent, 1)}
            sub={`${num(s.duplication.blocks)} blocks · ${compact(s.duplication.duplicatedLines)} lines`}
            onClick={() => {
              setFilters({ findingCategory: 'duplication' });
              goBottom('findings');
            }}
          />
          <Tile k="Contributors" v={g.available ? num(g.contributors.length) : <NotAvailable />} sub={g.available ? `${num(g.totalCommitsAnalysed)} commits analysed` : 'git not available'} onClick={() => goMode('git')} />
        </div>

        <div className="cards">
          <HealthCard onMode={goMode} />
          <LanguagesCard />
          <PriorityCard />

          <div className="card span-8">
            <h3>
              <span className="grow">Architecture overview</span>
              <button className="btn small" onClick={() => goMode('architecture')}>
                <Icon name="layers" size={13} /> Architecture view
              </button>
            </h3>
            {o.architecture.narrative.length ? (
              <ul className="narrative">
                {o.architecture.narrative.map((n, i) => (
                  <li key={i}>
                    {n.text}
                    {n.files.length > 0 && (
                      <span className="refs">
                        {n.files.slice(0, 5).map((f) => (
                          <FileLink key={f} file={f}>
                            {model.files[f]?.name}
                          </FileLink>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <NotAvailable text="No architecture description could be derived." />
            )}
            <div className="hbars">
              {o.architecture.layers
                .filter((l) => l.files.length)
                .sort((a, b) => b.files.length - a.files.length)
                .map((l) => (
                  <button
                    key={l.id}
                    className="hbar"
                    onClick={() => {
                      setMode('architecture');
                      setView('scene');
                      setTimeout(() => getEngine()?.flyToFiles(l.files), 700);
                    }}
                    title={l.description}
                  >
                    <span className="lbl">{l.label}</span>
                    <span className="track">
                      <span className="fill" style={{ width: `${(l.files.length / s.files) * 100}%`, background: CATEGORICAL[0] }} />
                    </span>
                    <span className="val">{plural(l.files.length, 'file')}</span>
                  </button>
                ))}
            </div>
          </div>

          <StackCard />

          <GitCard onMode={goMode} />
          <HotspotsCard />

          <ComplexityCard />
          <DependenciesCard />

          <div className="card span-12">
            <h3>
              <span className="grow">Entry points & integrations</span>
            </h3>
            <div className="cards" style={{ gap: 18 }}>
              <div className="span-6">
                <div className="hint" style={{ marginBottom: 6 }}>
                  Entry points
                </div>
                {o.architecture.entryPoints.length ? (
                  <div className="list">
                    {o.architecture.entryPoints.slice(0, 10).map((e, i) => (
                      <button key={i} className="list-item" onClick={() => select({ kind: 'file', id: e.file }, { fly: true })} title={e.reason}>
                        <span className="tag">{e.kind}</span>
                        <span className="main mono">{model.files[e.file].path}</span>
                        <span className="side ellipsis" style={{ maxWidth: 220 }}>
                          {e.reason}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <NotAvailable text="No entry point identified." />
                )}
              </div>
              <div className="span-6">
                <div className="hint" style={{ marginBottom: 6 }}>
                  External integrations
                </div>
                {o.architecture.integrations.length ? (
                  <div className="list">
                    {o.architecture.integrations.slice(0, 10).map((it) => (
                      <button key={it.name} className="list-item" onClick={() => {
                          setView('scene');
                          getEngine()?.flyToFiles(it.files);
                        }} title={it.files.map((f) => model.files[f].path).join('\n')}>
                        <span className="tag">{it.kind}</span>
                        <span className="main">{it.name}</span>
                        <span className="side">{plural(it.files.length, 'file')}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <NotAvailable text="No external service integrations detected." />
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="hint">
          {totalFindings > 0 ? `${num(totalFindings)} findings in total. ` : ''}Security checks are basic static analysis (secrets, unsafe calls, insecure configuration) and are not a complete security audit. Heuristic findings need human review.
        </div>
      </div>
    </div>
  );
}

function Tile({ k, v, sub, onClick, title }: { k: string; v: ReactNode; sub?: string; onClick: () => void; title?: string }) {
  return (
    <button className="tile" onClick={onClick} title={title}>
      <span className="k">{k}</span>
      <span className="v">{v}</span>
      {sub && <span className="s">{sub}</span>}
    </button>
  );
}

const COMPONENT_MODE: Record<string, Mode> = { complexity: 'complexity', maintainability: 'complexity', duplication: 'health', tests: 'health', security: 'security', structure: 'dependency' };

function HealthCard({ onMode }: { onMode: (m: Mode) => void }) {
  const model = useStore((s) => s.model)!;
  const h = model.overview.summary.health;
  const st = healthStatus(h.score);
  return (
    <div className="card span-4">
      <h3>
        <span className="grow">Repository health</span>
        <button className="btn small ghost" onClick={() => onMode('health')}>
          Health view
        </button>
      </h3>
      <div className="hero">
        <span className="big">{h.score ?? <NotAvailable />}</span>
        <span className="of">/ 100</span>
        <span className="status-label" style={{ marginLeft: 8 }}>
          <i style={{ background: st.color }} />
          {h.score == null ? 'Not available' : st.label}
        </span>
      </div>
      <div className="hbars">
        {h.components.map((c) => {
          const cs = healthStatus(c.score);
          return (
            <button key={c.id} className="hbar" onClick={() => onMode(COMPONENT_MODE[c.id] ?? 'health')} title={`${c.detail}\nWeight ${Math.round(c.weight * 100)}%`}>
              <span className="lbl">{c.label}</span>
              <span className="track">{c.score != null && <span className="fill" style={{ width: `${c.score}%`, background: cs.color }} />}</span>
              <span className="val">{c.score != null ? `${c.score} · ${cs.label}` : 'Not available'}</span>
            </button>
          );
        })}
      </div>
      <div className="hint">Weighted heuristic score. Hover a component for the evidence behind it.</div>
    </div>
  );
}

function LanguagesCard() {
  const model = useStore((s) => s.model)!;
  const setFilters = useStore((s) => s.setFilters);
  const setMode = useStore((s) => s.setMode);
  const setView = useStore((s) => s.setView);
  const slots = useMemo(() => languageSlots(model), [model]);
  const langs = model.overview.summary.languages.filter((l) => l.percent > 0);
  const shown = langs.filter((l) => slots.has(l.language));
  const otherPct = langs.filter((l) => !slots.has(l.language)).reduce((a, b) => a + b.percent, 0);
  const pick = (lang: string) => {
    setMode('structure');
    setFilters({ languages: [lang] });
    setView('scene');
  };
  return (
    <div className="card span-4">
      <h3>Languages</h3>
      <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>Programming languages by share of code lines</div>
      {langs.length ? (
        <>
          <div className="segbar" role="img" aria-label="Language breakdown">
            {shown.map((l) => (
              <div key={l.language} style={{ width: `${l.percent}%`, background: slots.get(l.language) }} title={`${l.language}: ${l.percent.toFixed(1)}% · ${num(l.code)} code lines in ${num(l.files)} files`} onClick={() => pick(l.language)} />
            ))}
            {otherPct > 0.05 && <div style={{ width: `${otherPct}%`, background: OTHER }} title={`Other: ${otherPct.toFixed(1)}%`} />}
          </div>
          <div className="seg-legend">
            {shown.map((l) => (
              <button key={l.language} onClick={() => pick(l.language)} title={`Filter the 3D view to ${l.language}`}>
                <i style={{ background: slots.get(l.language) }} />
                {l.language} <span className="faint">{l.percent.toFixed(1)}%</span>
              </button>
            ))}
            {otherPct > 0.05 && (
              <span className="row" style={{ gap: 6 }}>
                <i style={{ width: 9, height: 9, borderRadius: 2, background: OTHER, display: 'inline-block' }} />
                Other <span className="faint">{otherPct.toFixed(1)}%</span>
              </span>
            )}
          </div>
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
              <tr className="faint" style={{ textAlign: 'left' }}>
                <th style={{ fontWeight: 500, padding: '3px 0' }}>All file types</th>
                <th className="num" style={{ fontWeight: 500 }}>
                  Files
                </th>
                <th className="num" style={{ fontWeight: 500 }} title="Non-blank, non-comment lines">
                  Lines
                </th>
              </tr>
            </thead>
            <tbody>
              {model.overview.summary.languages.slice(0, 8).map((l) => (
                <tr key={l.language} style={{ cursor: 'pointer', borderTop: '1px solid var(--border)' }} onClick={() => pick(l.language)}>
                  <td style={{ padding: '3px 0' }}>{l.language}</td>
                  <td className="num">{num(l.files)}</td>
                  <td className="num">{compact(l.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <NotAvailable />
      )}
    </div>
  );
}

function PriorityCard() {
  const model = useStore((s) => s.model)!;
  const openSource = useStore((s) => s.openSource);
  const setBottom = useStore((s) => s.setBottom);
  const select = useStore((s) => s.select);
  const top = useMemo(() => {
    const list = model.overview.findings.filter((f) => f.severity !== 'info');
    return [...list].sort((a, b) => sevRank(b.severity) - sevRank(a.severity) || (a.confidence === 'confirmed' ? -1 : 1) - (b.confidence === 'confirmed' ? -1 : 1)).slice(0, 8);
  }, [model]);
  const open = (f: Finding) => {
    if (f.file != null) openSource(f.file, f.line ?? 1, f.endLine);
    else if (f.folder != null) select({ kind: 'folder', id: f.folder }, { fly: true });
    setBottom('findings');
  };
  return (
    <div className="card span-4">
      <h3>
        <span className="grow">Priority issues</span>
        <button className="btn small ghost" onClick={() => setBottom('findings')}>
          All findings
        </button>
      </h3>
      {top.length ? (
        <div className="list">
          {top.map((f) => (
            <button key={f.id} className="list-item" onClick={() => open(f)} title={f.message}>
              <SeverityBadge severity={f.severity} compact />
              <span className="main">
                {f.title}
                <span className="faint mono" style={{ fontSize: 11, marginLeft: 6 }}>
                  {f.file != null ? model.files[f.file].name : f.folder != null ? model.scene.folders[f.folder].path : ''}
                </span>
              </span>
              <span className={`conf ${f.confidence}`}>{f.confidence}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="callout ok">
          <Icon name="check" size={15} /> No issues above informational severity were found.
        </div>
      )}
    </div>
  );
}

const STACK_GROUPS: [string, string][] = [
  ['frameworks', 'Frameworks & libraries'],
  ['packageManagers', 'Package managers'],
  ['buildTools', 'Build & tooling'],
  ['testFrameworks', 'Testing'],
  ['databases', 'Data stores'],
  ['ci', 'CI/CD'],
  ['containers', 'Containers & deploy'],
  ['other', 'Other'],
];
function StackCard() {
  const model = useStore((s) => s.model)!;
  const select = useStore((s) => s.select);
  const st = model.overview.stack;
  const groups = STACK_GROUPS.map(([k, label]) => ({ label, items: (st as unknown as Record<string, StackItem[]>)[k] ?? [] })).filter((g) => g.items.length);
  return (
    <div className="card span-4">
      <h3>Detected stack</h3>
      {groups.length ? (
        <div className="stack-list">
          {groups.map((g) => (
            <div className="stack-group" key={g.label}>
              <div className="k">{g.label}</div>
              <div className="chips">
                {g.items.map((it) => (
                  <button key={it.name} className="chip" title={`Evidence: ${it.evidence}`} onClick={() => it.file != null && select({ kind: 'file', id: it.file }, { fly: true })}>
                    {it.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="hint">
            {st.manifests.length} manifest{st.manifests.length === 1 ? '' : 's'}, {st.configFiles.length} config files
            {st.envFiles.length ? `, ${st.envFiles.length} env files (values never shown)` : ''}.
          </div>
        </div>
      ) : (
        <NotAvailable text="No frameworks or tools detected." />
      )}
    </div>
  );
}

function GitCard({ onMode }: { onMode: (m: Mode) => void }) {
  const model = useStore((s) => s.model)!;
  const g = model.overview.git;
  const [hover, setHover] = useState<number | null>(null);
  if (!g.available)
    return (
      <div className="card span-8">
        <h3>Git activity</h3>
        <NotAvailable text={`Not available: ${g.reason ?? 'no git history for this source.'}`} />
      </div>
    );
  // Aggregate to months when the history is long, so bars stay readable.
  const weekly = g.weekly;
  const monthly = weekly.length > 130;
  const series = monthly
    ? Object.values(
        weekly.reduce<Record<string, { label: string; commits: number; added: number; deleted: number }>>((acc, w) => {
          const k = w.week.slice(0, 7);
          acc[k] ??= { label: k, commits: 0, added: 0, deleted: 0 };
          acc[k].commits += w.commits;
          acc[k].added += w.added;
          acc[k].deleted += w.deleted;
          return acc;
        }, {}),
      )
    : weekly.map((w) => ({ label: w.week, commits: w.commits, added: w.added, deleted: w.deleted }));
  const max = Math.max(1, ...series.map((s) => s.commits));
  const W = 760;
  const H = 150;
  const padL = 30;
  const padB = 18;
  const bw = (W - padL) / Math.max(1, series.length);
  const ticks = [0, Math.ceil(max / 2), max];
  const years = series.map((s, i) => ({ i, y: s.label.slice(0, 4) })).filter((x, k, arr) => k === 0 || x.y !== arr[k - 1].y);
  const hv = hover != null ? series[hover] : null;
  return (
    <div className="card span-8">
      <h3>
        <span className="grow">
          Commits per {monthly ? 'month' : 'week'}
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            · {date(g.firstCommitDate)} – {date(g.lastCommitDate)}
            {g.historyLimited ? ' · history depth limited' : ''}
          </span>
        </span>
        <button className="btn small ghost" onClick={() => onMode('git')}>
          Git view
        </button>
      </h3>
      <div style={{ position: 'relative' }} onMouseLeave={() => setHover(null)}>
        <svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Commit activity, maximum ${max} per ${monthly ? 'month' : 'week'}`}>
          {ticks.map((t) => {
            const y = (H - padB) * (1 - t / max);
            return (
              <g key={t}>
                <line className="grid" x1={padL} x2={W} y1={y} y2={y} />
                <text className="axis-label" x={padL - 6} y={y + 3} textAnchor="end">
                  {t}
                </text>
              </g>
            );
          })}
          {series.map((s, i) => {
            const h = ((H - padB) * s.commits) / max;
            return (
              <g key={i} onMouseEnter={() => setHover(i)}>
                <rect x={padL + i * bw} y={0} width={bw} height={H - padB} fill={hover === i ? 'rgba(255,255,255,0.04)' : 'transparent'} />
                {s.commits > 0 && <rect x={padL + i * bw + Math.min(1, bw * 0.15)} y={H - padB - h} width={Math.max(1, bw - Math.min(2, bw * 0.3))} height={h} rx={Math.min(2, bw / 3)} fill={SEQ_RAMP[3]} opacity={hover == null || hover === i ? 1 : 0.55} />}
              </g>
            );
          })}
          {years.map((y) => (
            <text key={y.i} className="axis-label" x={padL + y.i * bw} y={H - 4}>
              {y.y}
            </text>
          ))}
        </svg>
        {hv && (
          <div className="tooltip" style={{ position: 'absolute', left: `${Math.min(78, ((padL + (hover ?? 0) * bw) / W) * 100)}%`, top: 0 }}>
            <div className="t">
              {monthly ? hv.label : `Week of ${hv.label}`}
            </div>
            <div className="v">
              {plural(hv.commits, 'commit')} · +{compact(hv.added)} / −{compact(hv.deleted)} lines
            </div>
          </div>
        )}
      </div>
      <div className="cards" style={{ gap: 14 }}>
        <div className="span-6">
          <div className="hint" style={{ marginBottom: 6 }}>
            Top contributors (by commits)
          </div>
          <div className="hbars">
            {g.contributors.slice(0, 6).map((c) => (
              <button key={c.name} className="hbar" onClick={() => onMode('git')} title={`${c.commits} commits · +${c.added} / -${c.deleted} lines · ${c.files} files · ${date(c.first)} – ${date(c.last)}`}>
                <span className="lbl">{c.name}</span>
                <span className="track">
                  <span className="fill" style={{ width: `${(c.commits / g.contributors[0].commits) * 100}%`, background: CATEGORICAL[0] }} />
                </span>
                <span className="val">{num(c.commits)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="span-6">
          <div className="kv-grid">
            <div className="kv">
              <div className="k">Commits analysed</div>
              <div className="v">{num(g.totalCommitsAnalysed)}</div>
            </div>
            <div className="kv">
              <div className="k">Contributors</div>
              <div className="v">{num(g.contributors.length)}</div>
            </div>
            <div className="kv" title="Smallest number of authors responsible for at least half of the analysed commits">
              <div className="k">Bus factor</div>
              <div className="v">{g.busFactor ?? <NotAvailable />}</div>
            </div>
            <div className="kv">
              <div className="k">Branches</div>
              <div className="v">{g.branches.length ? num(g.branches.length) : <NotAvailable />}</div>
            </div>
          </div>
          {g.recentCommits.length > 0 && (
            <div className="hint" style={{ marginTop: 8 }}>
              Latest: “{g.recentCommits[0].subject}” by {g.recentCommits[0].author}, {date(g.recentCommits[0].date)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function HotspotsCard() {
  const model = useStore((s) => s.model)!;
  const select = useStore((s) => s.select);
  const setMode = useStore((s) => s.setMode);
  const setBottom = useStore((s) => s.setBottom);
  const g = model.overview.git;
  return (
    <div className="card span-4">
      <h3>
        <span className="grow">Hotspots</span>
        {g.available && (
          <button className="btn small ghost" onClick={() => setBottom('hotspots')}>
            All
          </button>
        )}
      </h3>
      <div className="card-sub">Complex files that change often (commits × complexity).</div>
      {!g.available ? (
        <NotAvailable text="Requires git history." />
      ) : g.hotspots.length ? (
        <div className="list">
          {g.hotspots.slice(0, 8).map((h, i) => (
            <button
              key={h.file}
              className="list-item"
              onClick={() => {
                setMode('git');
                select({ kind: 'file', id: h.file }, { fly: true });
              }}
            >
              <span className="faint" style={{ width: 16 }}>
                {i + 1}
              </span>
              <span className="main mono">{model.files[h.file].path}</span>
              <span className="side">
                {h.commits} commits · CC {h.complexity}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <NotAvailable text="No hotspots: no file combines frequent change with complexity." />
      )}
    </div>
  );
}

const CC_BUCKETS: { label: string; min: number; max: number | null }[] = [
  { label: '1–5 (simple)', min: 1, max: 5 },
  { label: '6–10', min: 6, max: 10 },
  { label: '11–20 (complex)', min: 11, max: 20 },
  { label: '21–50', min: 21, max: 50 },
  { label: '> 50', min: 51, max: null },
];
const ORDINAL = ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#1757ac'];

function ComplexityCard() {
  const model = useStore((s) => s.model)!;
  const setFilters = useStore((s) => s.setFilters);
  const setMode = useStore((s) => s.setMode);
  const setView = useStore((s) => s.setView);
  const counts = useMemo(() => {
    const c = CC_BUCKETS.map(() => 0);
    let na = 0;
    for (const f of model.files) {
      if (!f.complexity || f.complexity.functions === 0) {
        if (f.category === 'source' && f.parsed !== 'ast') na++;
        continue;
      }
      const i = CC_BUCKETS.findIndex((b) => f.complexity!.max >= b.min && (b.max == null || f.complexity!.max <= b.max));
      if (i >= 0) c[i]++;
    }
    return { c, na };
  }, [model]);
  const max = Math.max(1, ...counts.c);
  return (
    <div className="card span-6">
      <h3>Files by highest function complexity</h3>
      <div className="hbars">
        {CC_BUCKETS.map((b, i) => (
          <button
            key={b.label}
            className="hbar"
            onClick={() => {
              setFilters({ complexityMin: b.min, complexityMax: b.max });
              setMode('complexity');
              setView('scene');
            }}
            title={`Show files whose most complex function is ${b.label}`}
          >
            <span className="lbl">{b.label}</span>
            <span className="track">
              <span className="fill" style={{ width: `${(counts.c[i] / max) * 100}%`, background: ORDINAL[i] }} />
            </span>
            <span className="val">{num(counts.c[i])}</span>
          </button>
        ))}
      </div>
      <div className="hint">
        Cyclomatic complexity per function, measured on the syntax tree.
        {counts.na ? ` ${num(counts.na)} source files could not be parsed (complexity not available).` : ''}
      </div>
    </div>
  );
}

function DependenciesCard() {
  const model = useStore((s) => s.model)!;
  const setBottom = useStore((s) => s.setBottom);
  const select = useStore((s) => s.select);
  const ex = model.overview.externals;
  const by = (u: string) => ex.filter((e) => e.usage === u).length;
  const vulns = ex.reduce((a, e) => a + (e.vulnerabilities?.length ?? 0), 0);
  const vc = model.overview.meta.vulnerabilityCheck;
  const mostImported = [...model.files].filter((f) => f.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 5);
  return (
    <div className="card span-6">
      <h3>
        <span className="grow">Dependencies</span>
        <button className="btn small ghost" onClick={() => setBottom('dependencies')}>
          Details
        </button>
      </h3>
      <div className="kv-grid">
        <div className="kv clickable" onClick={() => setBottom('dependencies')}>
          <div className="k">Used packages</div>
          <div className="v">{num(by('used'))}</div>
        </div>
        <div className="kv clickable" onClick={() => setBottom('dependencies')} title="Declared but no import found (heuristic: may be used by tooling or at runtime)">
          <div className="k">Possibly unused</div>
          <div className="v">{num(by('unused-heuristic'))}</div>
        </div>
        <div className="kv clickable" onClick={() => setBottom('dependencies')} title="Imported but not declared in any manifest">
          <div className="k">Undeclared</div>
          <div className="v">{num(by('undeclared'))}</div>
        </div>
        <div className="kv" title={vc.message}>
          <div className="k">Known vulnerabilities</div>
          <div className="v">{vc.status === 'ok' ? num(vulns) : <NotAvailable text={vc.status === 'skipped' ? 'not checked' : 'check failed'} />}</div>
        </div>
      </div>
      <div className="hint">Most imported internal files</div>
      <div className="list">
        {mostImported.length ? (
          mostImported.map((f) => (
            <button key={f.id} className="list-item" onClick={() => select({ kind: 'file', id: f.id }, { fly: true })}>
              <span className="main mono">{f.path}</span>
              <span className="side">imported by {f.fanIn}</span>
            </button>
          ))
        ) : (
          <div className="list-item static">No internal imports were resolved.</div>
        )}
      </div>
    </div>
  );
}
