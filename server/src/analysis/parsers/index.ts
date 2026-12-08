import type { LanguageDef } from '../languages.ts';
import { parseWithTreeSitter } from './treesitter.ts';
import { parseTypeScript } from './typescript.ts';
import type { ParseOutput } from './types.ts';

export type { ParseOutput } from './types.ts';

/** Parse a file with the AST parser registered for its language. Returns null when no parser exists. */
export async function parseFile(lang: LanguageDef, path: string, content: string, isTest: boolean, codeLines: number): Promise<ParseOutput | null> {
  if (!lang.parser) return null;
  if (lang.parser === 'typescript') return parseTypeScript(path, content, isTest, codeLines);
  return parseWithTreeSitter(lang.parser, path, content, isTest, codeLines);
}
