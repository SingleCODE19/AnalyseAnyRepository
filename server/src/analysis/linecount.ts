import type { LineCounts } from '../../../shared/types.ts';
import type { CommentStyle } from './languages.ts';

interface Syntax {
  line: string[];
  block: [string, string][];
  quotes: string[];
  /** Quotes that may span lines. */
  multiline: string[];
  /** Triple-quoted strings at the start of a statement count as comments (Python docstrings). */
  docstrings?: boolean;
  /** Line comments only valid at the start of a line (INI). */
  lineStartOnly?: boolean;
  /** Block comments that must start at column 0 (Ruby =begin/=end). */
  col0Block?: [string, string];
}

const SYNTAX: Record<CommentStyle, Syntax> = {
  c: { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'", '`'], multiline: ['`'] },
  css: { line: [], block: [['/*', '*/']], quotes: ['"', "'"], multiline: [] },
  hash: { line: ['#'], block: [], quotes: ['"', "'"], multiline: [] },
  python: { line: ['#'], block: [], quotes: ['"""', "'''", '"', "'"], multiline: ['"""', "'''"], docstrings: true },
  ruby: { line: ['#'], block: [], quotes: ['"', "'"], multiline: [], col0Block: ['=begin', '=end'] },
  php: { line: ['//', '#'], block: [['/*', '*/']], quotes: ['"', "'"], multiline: [] },
  sql: { line: ['--'], block: [['/*', '*/']], quotes: ["'", '"'], multiline: [] },
  lua: { line: ['--'], block: [['--[[', ']]']], quotes: ['"', "'"], multiline: [] },
  haskell: { line: ['--'], block: [['{-', '-}']], quotes: ['"'], multiline: [] },
  html: { line: [], block: [['<!--', '-->']], quotes: [], multiline: [] },
  vue: { line: ['//'], block: [['<!--', '-->'], ['/*', '*/']], quotes: ['"', "'", '`'], multiline: ['`'] },
  erlang: { line: ['%'], block: [], quotes: ['"'], multiline: [] },
  lisp: { line: [';'], block: [], quotes: ['"'], multiline: [] },
  powershell: { line: ['#'], block: [['<#', '#>']], quotes: ['"', "'"], multiline: [] },
  ini: { line: [';', '#'], block: [], quotes: [], multiline: [], lineStartOnly: true },
  none: { line: [], block: [], quotes: [], multiline: [] },
};

/**
 * Lexical line classifier (blank / comment / code), comparable to cloc/scc.
 * A line with any code token counts as code; a line with only comment text counts as comment.
 */
export function countLines(text: string, style: CommentStyle): LineCounts & { commentLines: Uint8Array } {
  const syn = SYNTAX[style];
  if (text === '') return { total: 0, code: 0, comment: 0, blank: 0, commentLines: new Uint8Array(0) };
  const lines = text.split(/\r\n|\r|\n/);
  // A trailing newline does not create an extra line.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const commentLines = new Uint8Array(lines.length);
  let code = 0;
  let comment = 0;
  let blank = 0;
  let inBlock: string | null = null; // closing delimiter
  let inString: string | null = null; // closing quote of a multi-line string
  let inDocstring = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    let hasCode = false;
    let hasComment = false;
    let i = 0;
    const n = line.length;

    if (syn.col0Block) {
      if (inBlock === syn.col0Block[1]) {
        hasComment = true;
        if (line.startsWith(syn.col0Block[1])) inBlock = null;
        comment++;
        commentLines[li] = 1;
        continue;
      }
      if (line.startsWith(syn.col0Block[0])) {
        inBlock = syn.col0Block[1];
        comment++;
        commentLines[li] = 1;
        continue;
      }
    }

    while (i < n) {
      if (inBlock) {
        hasComment = true;
        const end = line.indexOf(inBlock, i);
        if (end < 0) {
          i = n;
          break;
        }
        i = end + inBlock.length;
        inBlock = null;
        continue;
      }
      if (inString) {
        if (inDocstring) hasComment = true;
        else hasCode = true;
        const end = findClose(line, i, inString);
        if (end < 0) {
          i = n;
          break;
        }
        i = end + inString.length;
        inString = null;
        inDocstring = false;
        continue;
      }
      const ch = line.charCodeAt(i);
      if (ch === 32 || ch === 9) {
        i++;
        continue;
      }
      let matched = false;
      for (const lc of syn.line) {
        if (line.startsWith(lc, i) && (!syn.lineStartOnly || line.slice(0, i).trim() === '')) {
          hasComment = true;
          i = n;
          matched = true;
          break;
        }
      }
      if (matched) break;
      for (const [open, close] of syn.block) {
        if (line.startsWith(open, i)) {
          hasComment = true;
          inBlock = close;
          i += open.length;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      for (const q of syn.quotes) {
        if (line.startsWith(q, i)) {
          const isDoc = syn.docstrings && q.length === 3 && !hasCode;
          if (isDoc) hasComment = true;
          else hasCode = true;
          const end = findClose(line, i + q.length, q);
          if (end < 0) {
            if (syn.multiline.includes(q)) {
              inString = q;
              inDocstring = !!isDoc;
            }
            i = n;
          } else {
            i = end + q.length;
          }
          matched = true;
          break;
        }
      }
      if (matched) continue;
      hasCode = true;
      i++;
    }

    if (hasCode) code++;
    else if (hasComment) {
      comment++;
      commentLines[li] = 1;
    } else if (line.trim() === '') blank++;
    else code++;
  }
  return { total: lines.length, code, comment, blank, commentLines };
}

function findClose(line: string, from: number, quote: string): number {
  let i = from;
  while (i < line.length) {
    const idx = line.indexOf(quote, i);
    if (idx < 0) return -1;
    // count preceding backslashes
    let bs = 0;
    for (let k = idx - 1; k >= from && line[k] === '\\'; k--) bs++;
    if (bs % 2 === 0) return idx;
    i = idx + 1;
  }
  return -1;
}

const TODO_RE = /(?:\/\/|#|\/\*|\*|<!--|--|;|%)\s*(TODO|FIXME|HACK|XXX|BUG)\b[:(\s-]*(.{0,140})/;

/** Find TODO/FIXME style markers that appear in comments. */
export function findTodos(lines: string[], commentLines: Uint8Array): { line: number; tag: string; text: string }[] {
  const out: { line: number; tag: string; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 400) continue;
    if (!/TODO|FIXME|HACK|XXX|BUG/.test(l)) continue;
    const m = TODO_RE.exec(l);
    if (!m) continue;
    // Require a comment context: either the whole line is a comment, or the marker follows a comment token.
    if (!commentLines[i] && !/(\/\/|#|\/\*|<!--|--)\s*(TODO|FIXME|HACK|XXX|BUG)/.test(l)) continue;
    out.push({ line: i + 1, tag: m[1], text: m[2].replace(/\*\/\s*$|-->\s*$/, '').trim() });
  }
  return out;
}
