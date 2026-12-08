import path from 'node:path/posix';
import type { FileRecord, StackInfo, StackItem } from '../../../shared/types.ts';
import type { ManifestInfo } from './manifests.ts';

type Kind = StackItem['kind'];
interface Rule {
  name: string;
  kind: Kind;
  deps: RegExp;
  eco?: string;
}

/** Dependency-name based detection of frameworks and libraries. */
const RULES: Rule[] = [
  // JS frameworks
  { name: 'Next.js', kind: 'framework', deps: /^next$/, eco: 'npm' },
  { name: 'React', kind: 'framework', deps: /^react$/, eco: 'npm' },
  { name: 'React Native', kind: 'framework', deps: /^react-native$/, eco: 'npm' },
  { name: 'Expo', kind: 'framework', deps: /^expo$/, eco: 'npm' },
  { name: 'Vue', kind: 'framework', deps: /^vue$/, eco: 'npm' },
  { name: 'Nuxt', kind: 'framework', deps: /^nuxt3?$/, eco: 'npm' },
  { name: 'Svelte', kind: 'framework', deps: /^svelte$/, eco: 'npm' },
  { name: 'SvelteKit', kind: 'framework', deps: /^@sveltejs\/kit$/, eco: 'npm' },
  { name: 'Angular', kind: 'framework', deps: /^@angular\/core$/, eco: 'npm' },
  { name: 'Solid', kind: 'framework', deps: /^solid-js$/, eco: 'npm' },
  { name: 'Preact', kind: 'framework', deps: /^preact$/, eco: 'npm' },
  { name: 'Astro', kind: 'framework', deps: /^astro$/, eco: 'npm' },
  { name: 'Remix', kind: 'framework', deps: /^@remix-run\/(react|node)$/, eco: 'npm' },
  { name: 'Electron', kind: 'framework', deps: /^electron$/, eco: 'npm' },
  { name: 'Express', kind: 'framework', deps: /^express$/, eco: 'npm' },
  { name: 'Fastify', kind: 'framework', deps: /^fastify$/, eco: 'npm' },
  { name: 'Koa', kind: 'framework', deps: /^koa$/, eco: 'npm' },
  { name: 'NestJS', kind: 'framework', deps: /^@nestjs\/core$/, eco: 'npm' },
  { name: 'Hono', kind: 'framework', deps: /^hono$/, eco: 'npm' },
  { name: 'hapi', kind: 'framework', deps: /^@hapi\/hapi$/, eco: 'npm' },
  { name: 'Three.js', kind: 'library', deps: /^three$/, eco: 'npm' },
  { name: 'GraphQL', kind: 'api', deps: /^(graphql|@apollo\/server|apollo-server(-express)?|graphql-yoga|type-graphql)$/, eco: 'npm' },
  { name: 'tRPC', kind: 'api', deps: /^@trpc\/server$/, eco: 'npm' },
  { name: 'Socket.IO', kind: 'api', deps: /^socket\.io$/, eco: 'npm' },
  { name: 'Prisma', kind: 'orm', deps: /^(prisma|@prisma\/client)$/, eco: 'npm' },
  { name: 'TypeORM', kind: 'orm', deps: /^typeorm$/, eco: 'npm' },
  { name: 'Sequelize', kind: 'orm', deps: /^sequelize$/, eco: 'npm' },
  { name: 'Mongoose', kind: 'orm', deps: /^mongoose$/, eco: 'npm' },
  { name: 'Drizzle', kind: 'orm', deps: /^drizzle-orm$/, eco: 'npm' },
  { name: 'Knex', kind: 'orm', deps: /^knex$/, eco: 'npm' },
  { name: 'PostgreSQL', kind: 'database', deps: /^(pg|postgres|@neondatabase\/serverless|psycopg2(-binary)?|psycopg|asyncpg|github\.com\/jackc\/pgx(\/v\d)?|github\.com\/lib\/pq|org\.postgresql:postgresql|Npgsql.*)$/ },
  { name: 'MySQL', kind: 'database', deps: /^(mysql2?|pymysql|mysqlclient|github\.com\/go-sql-driver\/mysql|mysql:mysql-connector-java|com\.mysql:mysql-connector-j)$/ },
  { name: 'SQLite', kind: 'database', deps: /^(sqlite3|better-sqlite3|github\.com\/mattn\/go-sqlite3|rusqlite)$/ },
  { name: 'MongoDB', kind: 'database', deps: /^(mongodb|pymongo|motor|go\.mongodb\.org\/mongo-driver|mongoid)$/ },
  { name: 'Redis', kind: 'database', deps: /^(redis|ioredis|github\.com\/(go-redis|redis)\/redis(\/v\d)?|redis-py|aioredis)$/ },
  { name: 'Supabase', kind: 'database', deps: /^@supabase\/supabase-js$/ },
  { name: 'Firebase', kind: 'cloud', deps: /^(firebase|firebase-admin)$/ },
  { name: 'AWS SDK', kind: 'cloud', deps: /^(aws-sdk|@aws-sdk\/.+|boto3|botocore|github\.com\/aws\/aws-sdk-go(-v2)?)$/ },
  { name: 'Google Cloud', kind: 'cloud', deps: /^(@google-cloud\/.+|google-cloud-.+)$/ },
  { name: 'Stripe', kind: 'library', deps: /^(stripe|@stripe\/stripe-js|github\.com\/stripe\/stripe-go.*)$/ },
  { name: 'Passport', kind: 'auth', deps: /^passport(-.+)?$/, eco: 'npm' },
  { name: 'NextAuth / Auth.js', kind: 'auth', deps: /^(next-auth|@auth\/core)$/, eco: 'npm' },
  { name: 'JSON Web Tokens', kind: 'auth', deps: /^(jsonwebtoken|jose|pyjwt|python-jose|github\.com\/golang-jwt\/jwt.*|jwt|io\.jsonwebtoken:.*)$/ },
  { name: 'bcrypt', kind: 'auth', deps: /^(bcrypt|bcryptjs|passlib)$/ },
  { name: 'Clerk', kind: 'auth', deps: /^@clerk\/.+$/ },
  { name: 'Auth0', kind: 'auth', deps: /^(@auth0\/.+|auth0)$/ },
  { name: 'Redux', kind: 'state', deps: /^(redux|@reduxjs\/toolkit)$/, eco: 'npm' },
  { name: 'Zustand', kind: 'state', deps: /^zustand$/, eco: 'npm' },
  { name: 'MobX', kind: 'state', deps: /^mobx$/, eco: 'npm' },
  { name: 'Recoil', kind: 'state', deps: /^recoil$/, eco: 'npm' },
  { name: 'Jotai', kind: 'state', deps: /^jotai$/, eco: 'npm' },
  { name: 'Pinia', kind: 'state', deps: /^pinia$/, eco: 'npm' },
  { name: 'Vuex', kind: 'state', deps: /^vuex$/, eco: 'npm' },
  { name: 'TanStack Query', kind: 'state', deps: /^(@tanstack\/react-query|react-query)$/, eco: 'npm' },
  { name: 'SWR', kind: 'state', deps: /^swr$/, eco: 'npm' },
  { name: 'Tailwind CSS', kind: 'styling', deps: /^tailwindcss$/, eco: 'npm' },
  { name: 'styled-components', kind: 'styling', deps: /^styled-components$/, eco: 'npm' },
  { name: 'Emotion', kind: 'styling', deps: /^@emotion\/react$/, eco: 'npm' },
  { name: 'Sass', kind: 'styling', deps: /^sass$/, eco: 'npm' },
  { name: 'Jest', kind: 'test', deps: /^jest$/, eco: 'npm' },
  { name: 'Vitest', kind: 'test', deps: /^vitest$/, eco: 'npm' },
  { name: 'Mocha', kind: 'test', deps: /^mocha$/, eco: 'npm' },
  { name: 'Jasmine', kind: 'test', deps: /^jasmine(-core)?$/, eco: 'npm' },
  { name: 'AVA', kind: 'test', deps: /^ava$/, eco: 'npm' },
  { name: 'Playwright', kind: 'test', deps: /^(@playwright\/test|playwright|pytest-playwright)$/ },
  { name: 'Cypress', kind: 'test', deps: /^cypress$/, eco: 'npm' },
  { name: 'Testing Library', kind: 'test', deps: /^@testing-library\/.+$/, eco: 'npm' },
  { name: 'Vite', kind: 'build', deps: /^vite$/, eco: 'npm' },
  { name: 'webpack', kind: 'build', deps: /^webpack$/, eco: 'npm' },
  { name: 'Rollup', kind: 'build', deps: /^rollup$/, eco: 'npm' },
  { name: 'esbuild', kind: 'build', deps: /^esbuild$/, eco: 'npm' },
  { name: 'Parcel', kind: 'build', deps: /^parcel$/, eco: 'npm' },
  { name: 'Turborepo', kind: 'build', deps: /^turbo$/, eco: 'npm' },
  { name: 'SWC', kind: 'build', deps: /^@swc\/core$/, eco: 'npm' },
  { name: 'tsup', kind: 'build', deps: /^tsup$/, eco: 'npm' },
  { name: 'Babel', kind: 'build', deps: /^@babel\/core$/, eco: 'npm' },
  { name: 'TypeScript', kind: 'runtime', deps: /^typescript$/, eco: 'npm' },
  { name: 'ESLint', kind: 'lint', deps: /^eslint$/, eco: 'npm' },
  { name: 'Prettier', kind: 'lint', deps: /^prettier$/, eco: 'npm' },
  { name: 'Biome', kind: 'lint', deps: /^@biomejs\/biome$/, eco: 'npm' },
  // Python
  { name: 'Django', kind: 'framework', deps: /^django$/, eco: 'pypi' },
  { name: 'Django REST Framework', kind: 'api', deps: /^djangorestframework$/, eco: 'pypi' },
  { name: 'Flask', kind: 'framework', deps: /^flask$/, eco: 'pypi' },
  { name: 'FastAPI', kind: 'framework', deps: /^fastapi$/, eco: 'pypi' },
  { name: 'Starlette', kind: 'framework', deps: /^starlette$/, eco: 'pypi' },
  { name: 'Tornado', kind: 'framework', deps: /^tornado$/, eco: 'pypi' },
  { name: 'aiohttp', kind: 'framework', deps: /^aiohttp$/, eco: 'pypi' },
  { name: 'Streamlit', kind: 'framework', deps: /^streamlit$/, eco: 'pypi' },
  { name: 'Celery', kind: 'library', deps: /^celery$/, eco: 'pypi' },
  { name: 'SQLAlchemy', kind: 'orm', deps: /^(sqlalchemy|flask-sqlalchemy|sqlmodel)$/, eco: 'pypi' },
  { name: 'Alembic', kind: 'orm', deps: /^alembic$/, eco: 'pypi' },
  { name: 'Pydantic', kind: 'library', deps: /^pydantic$/, eco: 'pypi' },
  { name: 'pytest', kind: 'test', deps: /^pytest$/, eco: 'pypi' },
  { name: 'tox', kind: 'test', deps: /^tox$/, eco: 'pypi' },
  { name: 'NumPy', kind: 'library', deps: /^numpy$/, eco: 'pypi' },
  { name: 'pandas', kind: 'library', deps: /^pandas$/, eco: 'pypi' },
  { name: 'PyTorch', kind: 'library', deps: /^torch$/, eco: 'pypi' },
  { name: 'TensorFlow', kind: 'library', deps: /^tensorflow$/, eco: 'pypi' },
  { name: 'scikit-learn', kind: 'library', deps: /^scikit-learn$/, eco: 'pypi' },
  { name: 'Gunicorn', kind: 'runtime', deps: /^gunicorn$/, eco: 'pypi' },
  { name: 'Uvicorn', kind: 'runtime', deps: /^uvicorn$/, eco: 'pypi' },
  { name: 'Ruff', kind: 'lint', deps: /^ruff$/, eco: 'pypi' },
  { name: 'mypy', kind: 'lint', deps: /^mypy$/, eco: 'pypi' },
  // Go
  { name: 'Gin', kind: 'framework', deps: /^github\.com\/gin-gonic\/gin$/ },
  { name: 'Echo', kind: 'framework', deps: /^github\.com\/labstack\/echo(\/v\d)?$/ },
  { name: 'Fiber', kind: 'framework', deps: /^github\.com\/gofiber\/fiber(\/v\d)?$/ },
  { name: 'chi', kind: 'framework', deps: /^github\.com\/go-chi\/chi(\/v\d)?$/ },
  { name: 'gorilla/mux', kind: 'framework', deps: /^github\.com\/gorilla\/mux$/ },
  { name: 'GORM', kind: 'orm', deps: /^gorm\.io\/gorm$/ },
  { name: 'gRPC', kind: 'api', deps: /^(google\.golang\.org\/grpc|grpcio|@grpc\/grpc-js|tonic|io\.grpc:.*)$/ },
  { name: 'Cobra', kind: 'library', deps: /^github\.com\/spf13\/cobra$/ },
  { name: 'Testify', kind: 'test', deps: /^github\.com\/stretchr\/testify$/ },
  // Rust
  { name: 'Actix Web', kind: 'framework', deps: /^actix-web$/ },
  { name: 'Axum', kind: 'framework', deps: /^axum$/ },
  { name: 'Rocket', kind: 'framework', deps: /^rocket$/ },
  { name: 'Warp', kind: 'framework', deps: /^warp$/ },
  { name: 'Tokio', kind: 'runtime', deps: /^tokio$/ },
  { name: 'Serde', kind: 'library', deps: /^serde$/ },
  { name: 'Diesel', kind: 'orm', deps: /^diesel$/ },
  { name: 'SQLx', kind: 'orm', deps: /^sqlx$/ },
  { name: 'SeaORM', kind: 'orm', deps: /^sea-orm$/ },
  { name: 'Clap', kind: 'library', deps: /^clap$/ },
  // JVM
  { name: 'Spring Boot', kind: 'framework', deps: /^org\.springframework\.boot:.+/ },
  { name: 'Spring', kind: 'framework', deps: /^org\.springframework:.+/ },
  { name: 'Quarkus', kind: 'framework', deps: /^io\.quarkus:.+/ },
  { name: 'Micronaut', kind: 'framework', deps: /^io\.micronaut:.+/ },
  { name: 'Hibernate', kind: 'orm', deps: /^org\.hibernate.*:.+/ },
  { name: 'JUnit', kind: 'test', deps: /^(junit:junit|org\.junit.*:.+)$/ },
  { name: 'Mockito', kind: 'test', deps: /^org\.mockito:.+/ },
  { name: 'Lombok', kind: 'library', deps: /^org\.projectlombok:lombok$/ },
  // Ruby
  { name: 'Ruby on Rails', kind: 'framework', deps: /^rails$/, eco: 'rubygems' },
  { name: 'Sinatra', kind: 'framework', deps: /^sinatra$/, eco: 'rubygems' },
  { name: 'RSpec', kind: 'test', deps: /^rspec(-rails)?$/, eco: 'rubygems' },
  { name: 'Sidekiq', kind: 'library', deps: /^sidekiq$/, eco: 'rubygems' },
  { name: 'Devise', kind: 'auth', deps: /^devise$/, eco: 'rubygems' },
  { name: 'Puma', kind: 'runtime', deps: /^puma$/, eco: 'rubygems' },
  // PHP
  { name: 'Laravel', kind: 'framework', deps: /^laravel\/framework$/ },
  { name: 'Symfony', kind: 'framework', deps: /^symfony\/(framework-bundle|http-kernel)$/ },
  { name: 'Doctrine', kind: 'orm', deps: /^doctrine\/orm$/ },
  { name: 'PHPUnit', kind: 'test', deps: /^phpunit\/phpunit$/ },
  { name: 'Guzzle', kind: 'library', deps: /^guzzlehttp\/guzzle$/ },
  // .NET
  { name: 'ASP.NET Core', kind: 'framework', deps: /^Microsoft\.AspNetCore.*/ },
  { name: 'Entity Framework Core', kind: 'orm', deps: /^Microsoft\.EntityFrameworkCore.*/ },
  { name: 'xUnit', kind: 'test', deps: /^xunit$/ },
  { name: 'NUnit', kind: 'test', deps: /^NUnit$/ },
  { name: 'MSTest', kind: 'test', deps: /^MSTest\.TestFramework$/ },
];

const FILE_RULES: { re: RegExp; name: string; kind: Kind }[] = [
  { re: /(^|\/)(Dockerfile|Containerfile)[^/]*$|\.dockerfile$/i, name: 'Docker', kind: 'container' },
  { re: /(^|\/)(docker-)?compose\.ya?ml$/i, name: 'Docker Compose', kind: 'container' },
  { re: /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/, name: 'GitHub Actions', kind: 'ci' },
  { re: /(^|\/)\.gitlab-ci\.ya?ml$/, name: 'GitLab CI', kind: 'ci' },
  { re: /(^|\/)Jenkinsfile$/, name: 'Jenkins', kind: 'ci' },
  { re: /(^|\/)\.circleci\//, name: 'CircleCI', kind: 'ci' },
  { re: /(^|\/)azure-pipelines\.ya?ml$/, name: 'Azure Pipelines', kind: 'ci' },
  { re: /(^|\/)\.travis\.yml$/, name: 'Travis CI', kind: 'ci' },
  { re: /\.tf$/, name: 'Terraform', kind: 'cloud' },
  { re: /(^|\/)serverless\.ya?ml$/, name: 'Serverless Framework', kind: 'cloud' },
  { re: /(^|\/)vercel\.json$/, name: 'Vercel', kind: 'cloud' },
  { re: /(^|\/)netlify\.toml$/, name: 'Netlify', kind: 'cloud' },
  { re: /(^|\/)fly\.toml$/, name: 'Fly.io', kind: 'cloud' },
  { re: /(^|\/)(k8s|kubernetes|helm|charts)\//i, name: 'Kubernetes', kind: 'container' },
  { re: /(^|\/)Makefile$/, name: 'Make', kind: 'build' },
  { re: /(^|\/)CMakeLists\.txt$/, name: 'CMake', kind: 'build' },
  { re: /(^|\/)pom\.xml$/, name: 'Maven', kind: 'build' },
  { re: /(^|\/)build\.gradle(\.kts)?$/, name: 'Gradle', kind: 'build' },
  { re: /(^|\/)schema\.prisma$/, name: 'Prisma', kind: 'orm' },
  { re: /(^|\/)alembic\.ini$/, name: 'Alembic', kind: 'orm' },
  { re: /(^|\/)(pytest\.ini|conftest\.py)$/, name: 'pytest', kind: 'test' },
  { re: /(^|\/)jest\.config\.[cm]?[jt]s$/, name: 'Jest', kind: 'test' },
  { re: /(^|\/)vitest\.config\.[cm]?[jt]s$/, name: 'Vitest', kind: 'test' },
  { re: /(^|\/)playwright\.config\.[jt]s$/, name: 'Playwright', kind: 'test' },
  { re: /(^|\/)cypress\.config\.[jt]s$/, name: 'Cypress', kind: 'test' },
  { re: /(^|\/)phpunit\.xml(\.dist)?$/, name: 'PHPUnit', kind: 'test' },
  { re: /(^|\/)\.rspec$/, name: 'RSpec', kind: 'test' },
  { re: /(^|\/)manage\.py$/, name: 'Django', kind: 'framework' },
];

const COMPOSE_DBS: [RegExp, string][] = [
  [/image:\s*["']?postgres/i, 'PostgreSQL'],
  [/image:\s*["']?(mysql|mariadb)/i, 'MySQL'],
  [/image:\s*["']?mongo/i, 'MongoDB'],
  [/image:\s*["']?redis/i, 'Redis'],
  [/image:\s*["']?(elasticsearch|opensearch)/i, 'Elasticsearch'],
  [/image:\s*["']?rabbitmq/i, 'RabbitMQ'],
  [/image:\s*["']?(confluentinc\/cp-kafka|bitnami\/kafka|kafka)/i, 'Kafka'],
];

export function detectStack(files: FileRecord[], manifests: ManifestInfo, readText: (p: string) => string | null): StackInfo {
  const byPath = new Map(files.map((f) => [f.path, f.id]));
  const items = new Map<string, StackItem>();
  const add = (it: StackItem) => {
    const key = `${it.kind}:${it.name}`;
    if (!items.has(key)) items.set(key, it);
  };
  for (const d of manifests.deps) {
    for (const r of RULES) {
      if (r.eco && r.eco !== d.ecosystem) continue;
      // A framework that is only a dev dependency (e.g. Express for a test server) is not the project's framework.
      if (d.dev && (r.kind === 'framework' || r.kind === 'api')) continue;
      if (r.deps.test(d.name)) add({ name: r.name, kind: r.kind, evidence: `${d.name}${d.version ? '@' + d.version : ''} in ${d.manifest}`, file: byPath.get(d.manifest) });
    }
  }
  for (const f of files) {
    for (const r of FILE_RULES) if (r.re.test(f.path)) add({ name: r.name, kind: r.kind, evidence: f.path, file: f.id });
    if (/(^|\/)(docker-)?compose\.ya?ml$/i.test(f.path)) {
      const text = readText(f.path) ?? '';
      for (const [re, name] of COMPOSE_DBS) if (re.test(text)) add({ name, kind: 'database', evidence: `service image in ${f.path}`, file: f.id });
    }
  }
  // Standard-library test frameworks have no manifest entry: detect them from test files' imports.
  const STDLIB_TESTS: [RegExp, RegExp, string][] = [
    [/^Python$/, /^unittest(\.|$)/, 'unittest'],
    [/^Go$/, /^testing$/, 'Go testing'],
  ];
  for (const [lang, spec, name] of STDLIB_TESTS) {
    const f = files.find((x) => x.category === 'test' && lang.test(x.language) && x.imports.some((i) => spec.test(i.spec)));
    if (f) add({ name, kind: 'test', evidence: `imported by ${f.path}`, file: f.id });
  }
  if (files.some((x) => x.language === 'Rust' && x.symbols.some((sym) => sym.isTest))) {
    const f = files.find((x) => x.language === 'Rust' && x.symbols.some((sym) => sym.isTest))!;
    add({ name: 'Rust built-in tests', kind: 'test', evidence: `#[test] functions in ${f.path}`, file: f.id });
  }
  for (const pm of manifests.packageManagers) add({ name: pm.name, kind: 'package-manager', evidence: pm.evidence, file: byPath.get(pm.evidence) });

  const all = [...items.values()];
  const pick = (...kinds: Kind[]) => all.filter((i) => kinds.includes(i.kind));
  const envFiles = files
    .filter((f) => /(^|\/)\.env(\.[\w.-]+)?$/.test(f.path) || /(^|\/)[\w.-]*\.env$/.test(f.path))
    .map((f) => {
      const text = readText(f.path) ?? '';
      return { file: f.id, keys: text.split('\n').filter((l) => /^\s*(export\s+)?[A-Za-z_][\w.]*\s*=/.test(l)).length, example: /(example|sample|template|dist|defaults?)$/i.test(f.path) };
    });
  const readme = files.find((f) => /^readme(\.\w+)?$/i.test(path.basename(f.path)) && !f.path.includes('/'))?.id ?? files.find((f) => /^readme(\.\w+)?$/i.test(path.basename(f.path)))?.id ?? null;
  return {
    frameworks: pick('framework', 'api'),
    packageManagers: pick('package-manager'),
    buildTools: pick('build', 'lint', 'runtime'),
    testFrameworks: pick('test'),
    databases: pick('database', 'orm'),
    ci: pick('ci'),
    containers: pick('container', 'cloud'),
    other: pick('library', 'state', 'auth', 'styling'),
    manifests: manifests.manifests.map((m) => ({ file: byPath.get(m.path)!, kind: m.kind })).filter((m) => m.file != null),
    configFiles: files.filter((f) => f.category === 'config').map((f) => f.id),
    envFiles,
    readme,
  };
}
