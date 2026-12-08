import type { RawEndpoint } from './parsers/types.ts';

const HTTP = 'get|post|put|patch|delete|head|options';

function lineAt(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function joinPath(prefix: string, p: string): string {
  if (!prefix) return p || '/';
  const a = prefix.replace(/\/+$/, '');
  const b = p.replace(/^\/+/, '');
  return (a.startsWith('/') ? a : '/' + a) + (b ? '/' + b : '');
}

/** File-system routes (Next.js, SvelteKit, Nuxt) for JS/TS files, using the module's exported names. */
export function fileRouteEndpoints(filePath: string, exportsList: string[]): RawEndpoint[] {
  const out: RawEndpoint[] = [];
  const methods = exportsList.filter((e) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(e));
  let m: RegExpExecArray | null;
  const toRoute = (segs: string) =>
    '/' +
    segs
      .split('/')
      .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'))
      .map((s) => s.replace(/^\[\[?\.\.\.(\w+)\]?\]$/, '*$1').replace(/^\[(\w+)\]$/, ':$1'))
      .join('/');
  if ((m = /(?:^|\/)app\/(.*?)\/?route\.[cm]?[jt]sx?$/.exec(filePath))) {
    for (const meth of methods) out.push({ method: meth, path: toRoute(m[1]), line: 1, framework: 'Next.js (app router)', handler: meth, confidence: 'confirmed' });
  } else if ((m = /(?:^|\/)pages\/(api\/.*?)\.[cm]?[jt]sx?$/.exec(filePath))) {
    out.push({ method: 'ANY', path: toRoute(m[1].replace(/\/index$/, '')), line: 1, framework: 'Next.js (pages router)', handler: 'default', confidence: 'confirmed' });
  } else if ((m = /(?:^|\/)src\/routes\/(.*?)\/?\+server\.[jt]s$/.exec(filePath))) {
    for (const meth of methods) out.push({ method: meth, path: toRoute(m[1]), line: 1, framework: 'SvelteKit', handler: meth, confidence: 'confirmed' });
  } else if ((m = /(?:^|\/)server\/(api|routes)\/(.*?)(?:\.(get|post|put|patch|delete))?\.[jt]s$/.exec(filePath))) {
    out.push({ method: (m[3] ?? 'ANY').toUpperCase(), path: (m[1] === 'api' ? '/api' : '') + toRoute(m[2].replace(/(^|\/)index$/, '')), line: 1, framework: 'Nuxt / Nitro', confidence: 'heuristic' });
  }
  return out;
}

/** Regex-based route extraction for languages without AST route rules. */
export function extractEndpoints(filePath: string, language: string, text: string): RawEndpoint[] {
  const out: RawEndpoint[] = [];
  const add = (method: string, p: string, index: number, framework: string, handler?: string, confidence: 'confirmed' | 'heuristic' = 'confirmed') =>
    out.push({ method: method.toUpperCase(), path: p, line: lineAt(text, index), framework, handler, confidence });
  let m: RegExpExecArray | null;

  if (language === 'Python') {
    // Flask / FastAPI / APIRouter / Blueprint decorators
    const re = new RegExp(String.raw`@(\w+)\.(route|${HTTP}|api_route|websocket)\(\s*[rf]?["']([^"']*)["']([^)]*)\)\s*\n(?:\s*@[^\n]*\n)*\s*(?:async\s+)?def\s+(\w+)`, 'g');
    const prefixes = new Map<string, string>();
    for (const pm of text.matchAll(/(\w+)\s*=\s*(?:APIRouter|Blueprint)\(([^)]*)\)/g)) {
      const pre = /(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(pm[2]);
      if (pre) prefixes.set(pm[1], pre[1]);
    }
    while ((m = re.exec(text))) {
      const fw = /fastapi|APIRouter/.test(text) ? 'FastAPI' : /flask|Blueprint/i.test(text) ? 'Flask' : 'Python web';
      const full = joinPath(prefixes.get(m[1]) ?? '', m[3]);
      if (m[2] === 'route' || m[2] === 'api_route') {
        const methods = /methods\s*=\s*\[([^\]]*)\]/.exec(m[4]);
        const list = methods ? [...methods[1].matchAll(/["'](\w+)["']/g)].map((x) => x[1]) : ['GET'];
        for (const meth of list) add(meth, full, m.index, fw, m[5]);
      } else add(m[2] === 'websocket' ? 'WS' : m[2], full, m.index, fw, m[5]);
    }
    // Django urls.py
    if (/urls\.py$/.test(filePath)) {
      for (const um of text.matchAll(/\b(path|re_path|url)\(\s*r?["']([^"']*)["']\s*,\s*([\w.]+(?:\.as_view\(\))?)/g)) {
        if (/^include$|include\(/.test(um[3])) continue;
        add('ANY', '/' + um[2].replace(/^\^|\$$/g, ''), um.index!, 'Django', um[3], 'heuristic');
      }
    }
  } else if (language === 'Go') {
    const re = new RegExp(String.raw`\b(\w+)\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Get|Post|Put|Patch|Delete|Head|Options|Any|Handle|HandleFunc)\(\s*"([^"]*)"\s*,\s*([\w.]+)?`, 'g');
    while ((m = re.exec(text))) {
      let meth = m[2];
      let p = m[3];
      if (meth === 'Handle' || meth === 'HandleFunc') {
        const sp = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/.exec(p);
        if (sp) {
          meth = sp[1];
          p = sp[2];
        } else meth = 'ANY';
      }
      if (!p.startsWith('/')) continue;
      const fw = /gin-gonic/.test(text) ? 'Gin' : /labstack\/echo/.test(text) ? 'Echo' : /go-chi/.test(text) ? 'chi' : /gofiber/.test(text) ? 'Fiber' : /gorilla\/mux/.test(text) ? 'gorilla/mux' : 'net/http';
      add(meth, p, m.index, fw, m[4]);
    }
  } else if (language === 'Java' || language === 'Kotlin') {
    const classPrefix = /@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?["']([^"']*)["'][^)]*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+|open\s+|internal\s+)*(?:abstract\s+)?class\s/.exec(text)?.[1] ?? '';
    const re = /@(Get|Post|Put|Patch|Delete|Request)Mapping(?:\(\s*(?:value\s*=\s*|path\s*=\s*)?(?:\{\s*)?["']([^"']*)["']([^)]*)\)|\(\s*\)|(?=\s))[\s\S]{0,300}?(?:fun|public|private|protected|[\w<>[\],\s]+)\s+(\w+)\s*\(/g;
    while ((m = re.exec(text))) {
      if (m[1] === 'Request' && m.index === text.indexOf('@RequestMapping') && classPrefix && m[2] === classPrefix) continue;
      let meth = m[1] === 'Request' ? 'ANY' : m[1];
      if (m[1] === 'Request') {
        const rm = /method\s*=\s*(?:\[)?\s*RequestMethod\.(\w+)/.exec(m[3] ?? '');
        if (rm) meth = rm[1];
      }
      add(meth, joinPath(classPrefix, m[2] ?? ''), m.index, 'Spring', m[4]);
    }
    // JAX-RS
    if (/javax\.ws\.rs|jakarta\.ws\.rs/.test(text)) {
      const base = /@Path\(\s*"([^"]*)"\s*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+)?class/.exec(text)?.[1] ?? '';
      for (const jm of text.matchAll(/@(GET|POST|PUT|PATCH|DELETE)\s+(?:@Path\(\s*"([^"]*)"\s*\)\s+)?(?:@\w+(?:\([^)]*\))?\s+)*(?:public\s+)?[\w<>[\],\s]+\s+(\w+)\s*\(/g)) add(jm[1], joinPath(base, jm[2] ?? ''), jm.index!, 'JAX-RS', jm[3]);
    }
  } else if (language === 'C#') {
    const controller = /\[Route\(\s*"([^"]*)"\s*\)\]\s*(?:\[[^\]]*\]\s*)*public\s+(?:sealed\s+|partial\s+)*class\s+(\w+?)(?:Controller)?\b/.exec(text);
    const base = controller ? controller[1].replace('[controller]', controller[2].toLowerCase()) : '';
    for (const am of text.matchAll(/\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"[^)]*\))?\]\s*(?:\[[^\]]*\]\s*)*public\s+(?:async\s+)?[\w<>[\],\s]+?\s+(\w+)\s*\(/g)) add(am[1], joinPath(base, am[2] ?? ''), am.index!, 'ASP.NET Core', am[3]);
    for (const mm of text.matchAll(/\.Map(Get|Post|Put|Patch|Delete)\(\s*"([^"]*)"/g)) add(mm[1], mm[2], mm.index!, 'ASP.NET Core (minimal API)');
  } else if (language === 'Ruby') {
    if (/routes\.rb$/.test(filePath)) {
      for (const rm of text.matchAll(new RegExp(String.raw`^\s*(${HTTP}|match)\s+["']([^"']+)["'](?:\s*,\s*to:\s*["']([^"']+)["'])?`, 'gm'))) add(rm[1] === 'match' ? 'ANY' : rm[1], rm[2].startsWith('/') ? rm[2] : '/' + rm[2], rm.index!, 'Rails', rm[3]);
      for (const rm of text.matchAll(/^\s*resources?\s+:(\w+)/gm)) add('RESOURCE', '/' + rm[1], rm.index!, 'Rails', `${rm[1]}#index/show/create/update/destroy`, 'heuristic');
      for (const rm of text.matchAll(/^\s*root\s+(?:to:\s*)?["']([^"']+)["']/gm)) add('GET', '/', rm.index!, 'Rails', rm[1]);
    } else {
      for (const sm of text.matchAll(new RegExp(String.raw`^\s*(${HTTP})\s+["'](\/[^"']*)["']\s*(?:,[^\n]*)?\s+do\b`, 'gm'))) add(sm[1], sm[2], sm.index!, 'Sinatra');
    }
  } else if (language === 'PHP') {
    for (const lm of text.matchAll(new RegExp(String.raw`Route::(${HTTP}|any|match|resource|apiResource)\(\s*(?:\[[^\]]*\]\s*,\s*)?["']([^"']*)["']`, 'gi'))) {
      const meth = /resource/i.test(lm[1]) ? 'RESOURCE' : lm[1] === 'any' || lm[1] === 'match' ? 'ANY' : lm[1];
      add(meth, lm[2].startsWith('/') ? lm[2] : '/' + lm[2], lm.index!, 'Laravel', undefined, meth === 'RESOURCE' ? 'heuristic' : 'confirmed');
    }
    for (const sm of text.matchAll(/#\[Route\(\s*["']([^"']+)["'](?:[^)]*methods:\s*\[([^\]]*)\])?/g)) {
      const methods = sm[2] ? [...sm[2].matchAll(/["'](\w+)["']/g)].map((x) => x[1]) : ['ANY'];
      for (const meth of methods) add(meth, sm[1], sm.index!, 'Symfony');
    }
  } else if (language === 'Rust') {
    for (const am of text.matchAll(/#\[(get|post|put|patch|delete|head)\(\s*"([^"]*)"[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g)) add(am[1], am[2], am.index!, /rocket/.test(text) ? 'Rocket' : 'Actix Web', am[3]);
    for (const rm of text.matchAll(/\.route\(\s*"([^"]*)"\s*,\s*((?:(?:get|post|put|patch|delete)\(\s*[\w:]+\s*\)\.?)+)/g)) {
      for (const hm of rm[2].matchAll(/(get|post|put|patch|delete)\(\s*([\w:]+)\s*\)/g)) add(hm[1], rm[1], rm.index!, 'Axum', hm[2]);
    }
  }
  return out;
}
