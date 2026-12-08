# Repo Atlas

An interactive 3D explorer and static-analysis system for source repositories. A repository becomes a navigable
world: folders are nested clusters, files are blocks, functions and classes are the floors of a selected file, and
imports are arcs between files. Every number in the interface comes from the analysed code; when something cannot
be computed (for example git history for an upload without `.git`) the interface says **Not available**.

## Quick start

Requirements: Node.js 20.10 or newer, and `git` on the `PATH` for GitHub sources and history.

```bash
npm install
npm run dev          # API on :8787 and the Vite dev server; open the URL Vite prints
```

Production build:

```bash
npm run build        # builds web/dist and server/dist
npm start            # serves the app and API on http://127.0.0.1:8787
```

Command-line analysis of a local folder (same engine, prints a summary, optional JSON output):

```bash
npm run analyze -- ../some-project --out result.json
```

Tests (analysis accuracy on a hand-checked fixture, secret redaction, credential handling):

```bash
npm test
```


## Docker quick start

```bash
docker compose up --build
```

Then open `http://127.0.0.1:8787`. Analysis data persists in the `repo_atlas_data` volume.

## Connecting a repository

- **Public GitHub**: paste `https://github.com/owner/repo`, `owner/repo`, or a `/tree/<branch>/<path>` URL.
- **Private GitHub**: connect a token (fine-grained, *Contents: read-only* is enough) in the connect screen, or set
  `GITHUB_TOKEN` on the server. See [Credential handling](#credential-handling).
- **ZIP upload**: drop a `.zip` of the project (default limit 300 MB compressed, 2 GB extracted).
- **Folder upload**: choose a directory in the browser; files are uploaded and analysed like a ZIP.
- **Server path**: analysing an arbitrary path on the server is disabled unless `ALLOW_LOCAL_PATHS=1`
  (intended for single-user local use).

Default exclusions (`node_modules/`, `vendor/`, build output, caches, virtual environments, minified bundles, source
maps and so on) are shown and editable in the connect screen; `.gitignore` is respected unless turned off.

## What is analysed

| Area | How |
| --- | --- |
| Languages, lines | Per-file detection by extension, shebang and file name; code, comment and blank line counts |
| Stack | Frameworks, package managers, build tools, test frameworks, databases, CI and containers from manifests (`package.json`, `requirements*.txt`, `pyproject.toml`, `setup.py`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `Gemfile`, `composer.json`, `Dockerfile`, compose files, workflows) and imports |
| Structure | Entry points, API routes (Express-style routers such as Express, Fastify, Koa Router and Hono; Next.js, SvelteKit, Nuxt, Flask, FastAPI, Django, Spring, ASP.NET Core, Gin, Echo, Go net/http, Axum, Rails, Laravel), environment files, config files, inferred architecture layers and modules |
| Dependencies | Import resolution per language (TS/JS with `tsconfig` paths and package `exports`, Python packages, Go modules, Rust `mod`/`use`, Java/Kotlin/Scala packages, C#, PHP, Ruby, C/C++ includes, Swift); file-level graph, module graph, external packages declared vs used, circular dependencies (Tarjan SCC with a concrete loop path) |
| Complexity | TypeScript/JavaScript through the TypeScript compiler API; Python, Go, Java, Kotlin, Scala, Rust, Ruby, PHP, C#, C/C++ and Swift through tree-sitter. Cyclomatic complexity, nesting depth, parameters, function length, Halstead volume and the Visual Studio maintainability index per function. Other languages get line counts and pattern scans only, and are marked as such |
| Quality | Large files and long functions, long parameter lists, god classes, duplicated blocks (normalised line-window hashing), TODO/FIXME markers, empty catch blocks, unused imports/variables/exports, unreachable code, untested files, high coupling, layer violations, orphan files. Each finding is labelled *confirmed* (measured) or *heuristic* (needs review) |
| Security | Hard-coded secrets (provider-specific patterns plus an entropy-checked generic rule), committed `.env` files, `eval`/dynamic code, shell and SQL injection patterns, XSS sinks, path traversal, open redirects, unsafe deserialisation, weak hashes, insecure randomness, TLS verification disabled, permissive CORS, debug mode, Dockerfile, compose and GitHub Actions risks; optional OSV vulnerability lookup for declared packages (`CHECK_VULNERABILITIES=1`). Findings in tests, docs and examples are demoted and marked. This is a basic scan, not a complete security audit |
| Git | Commits, contributors, churn, change frequency, ownership, recent activity and hotspots (churn x complexity), when `.git` history is present |

Severities are Critical, High, Medium and Low. The health score (0-100) combines complexity, maintainability,
duplication, tests, security and structure; the dashboard shows each component and how it was derived.

## Using the explorer

- Seven view modes: Structure, Dependencies, Complexity, Code health, Security, Git activity, Architecture. Each has
  a legend and a "How to read this" note.
- Click selects; double-click enters a folder or focuses a file; hover shows details. Selecting a file highlights its
  incoming (blue) and outgoing (orange) imports; cycles are red.
- Search (`/`) covers files, folders, symbols, dependencies, findings and file contents; choosing a result flies the
  camera to it. Filters (language, file category, folder, complexity, health, finding severity and category, git activity) dim or
  hide the rest.
- Repositories with 6,000 or more files switch to folder summaries when zoomed out. Dependency arcs are aggregated per layer and module in
  the Architecture view above 2,500 imports, and per module in every view above 40,000.
- Exports: full report as PDF or JSON, and CSV/JSON for findings (all or ticked), files (all or filtered), external
  dependencies, hotspots and endpoints.

Keyboard: `/` or `Ctrl K` search, `Esc` clear selection, `F` focus, `Backspace` up one level, `Home`/`R` reset camera,
`+`/`-` zoom, arrows pan, `L` labels, `E` dependency arcs, `M` minimap, `D` dashboard, `B` bottom panel,
`A` assistant, `?` all shortcuts.

## AI assistant

The assistant answers questions about the analysed repository from an index of its code (BM25 over symbols and
line windows, plus the analysis facts) and cites `path:line` references, which are checked against the analysed
files. Without an AI provider it still works: it returns the retrieved code evidence and the relevant facts.

To enable AI-generated answers, configure any supported provider (only secret-redacted excerpts are sent):

```bash
# Google Gemini
export GEMINI_API_KEY=...              # optional: ASSISTANT_MODEL=gemini-2.5-flash

# OpenAI or OpenAI-compatible endpoint
export OPENAI_API_KEY=...              # optional: OPENAI_BASE_URL=..., ASSISTANT_MODEL=gpt-4o-mini

# Local Ollama (no API key required)
export ASSISTANT_PROVIDER=ollama       # optional: ASSISTANT_MODEL=llama3.2

# Anthropic Claude
ant auth login && export ASSISTANT_PROVIDER=anthropic   # or: export ANTHROPIC_API_KEY=...
```

The default model is `claude-opus-5-5` (override with `ASSISTANT_MODEL`); requests stream, use adaptive thinking and
allow server-side fallback models when the primary is unavailable. Only excerpts with secrets already redacted are
sent to the provider.

## Credential handling

- A token entered in the browser is sent once over `POST /api/auth/github` and held **in server memory only**, tied
  to an opaque `HttpOnly`, `SameSite=Strict` session cookie scoped to `/api` (8-hour lifetime). It is never returned
  to the browser, written to disk, put in a URL, or logged (request logging redacts `authorization`, `cookie` and
  `token` fields).
- Public repositories are cloned anonymously first; the token is used only if that fails.
- `git` receives the token through a temporary `GIT_ASKPASS` helper and an environment variable visible only to that
  child process. The clone URL and argument vector never contain it, credential helpers and terminal prompts are
  disabled, only an allow-list of environment variables reaches `git`, and the helper is deleted afterwards. Any git
  output or error is scrubbed of the token and of token-shaped strings before it is shown.
- Mutating API calls require the `x-repo-atlas` header (CSRF protection); responses carry a strict
  Content-Security-Policy.
- `npm test` includes a test that runs the clone path against a fake `git` and asserts all of the above.

Detected secret values never leave the analysis module: findings carry masked evidence, and the source viewer,
content search, assistant excerpts and every report and export use redacted text. Once a value is detected, every
occurrence of it in that file is masked.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT`, `HOST` | `8787`, `127.0.0.1` | Listen address |
| `DATA_DIR` | `./.data` | Stored analyses, workspaces and temporary files |
| `GITHUB_TOKEN` | unset | Server-side token for private repositories (never sent to the browser) |
| `ALLOW_LOCAL_PATHS` | `0` | Allow analysing paths on the server |
| `MAX_UPLOAD_MB`, `MAX_EXTRACT_MB` | `300`, `2048` | Upload limits |
| `MAX_FILES`, `MAX_FILE_KB` | `60000`, `1024` | Scan limits (larger files are counted but not parsed) |
| `HISTORY_DEPTH` | `1000` | Commits fetched and analysed for git metrics |
| `MAX_CONCURRENT_JOBS` | `2` | Parallel analyses (each runs in a worker thread) |
| `CLONE_TIMEOUT_S` | `600` | Clone timeout |
| `CHECK_VULNERABILITIES` | `0` | Query OSV for known vulnerabilities in declared packages |
| `SESSION_TTL_H`, `SECURE_COOKIES` | `8`, `0` | Session lifetime; set `SECURE_COOKIES=1` behind HTTPS |
| `ASSISTANT_PROVIDER` | `anthropic` if a key is set, else `none` | AI assistant provider |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | Model for generated answers |

## Project layout

```
shared/types.ts        Types shared by server and web
server/src/analysis/   Scan, parsers (TypeScript API, tree-sitter), resolution, graph, analyzers, pipeline
server/src/sources/    GitHub cloning and upload extraction
server/src/jobs/       Worker-thread job runner with progress events
server/src/index.ts    Fastify API, sessions, static hosting
server/src/reports.ts  PDF/JSON reports and exports
web/src/three/         Imperative three.js engine (instanced meshes, LOD, picking, labels) and layout worker
web/src/components/    React UI: connect screen, panels, dashboard, dialogs
```

## Limitations

- Analysis is static: dynamic imports with computed paths, reflection and runtime-registered routes are not seen.
- Architecture layers are inferred from paths, imports and file contents; treat them as a starting point.
- Heuristic findings need review. Security results are a basic scan and do not replace a security audit.
- Upload sources have no git history unless the `.git` folder is included.
