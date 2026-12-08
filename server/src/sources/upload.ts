import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { config } from '../config.ts';

/** Normalises an archive / upload entry path. Returns null for anything that could escape the destination. */
export function safeRelative(p: string): string | null {
  const s = p.replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('\0')) return null;
  const parts = s.split('/').filter((x) => x !== '' && x !== '.');
  if (!parts.length || parts.some((x) => x === '..')) return null;
  return parts.join('/');
}

const DIR_SKIP = /(^|\/)(node_modules|\.git)\//;

/** Extracts a ZIP archive with zip-slip, symlink, entry-count and size protections. */
export async function extractZip(zipPath: string, dest: string, signal?: AbortSignal, onProgress?: (msg: string) => void): Promise<string> {
  await mkdir(dest, { recursive: true });
  const maxBytes = config.maxExtractMb * 1024 * 1024;
  const zip = await new Promise<yauzl.ZipFile>((res, rej) => yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (e, z) => (e || !z ? rej(e ?? new Error('Invalid ZIP')) : res(z))));
  let total = 0;
  let count = 0;
  await new Promise<void>((resolve, reject) => {
    const fail = (e: Error) => {
      zip.close();
      reject(e);
    };
    zip.on('error', fail);
    zip.on('end', () => resolve());
    zip.on('entry', (entry: yauzl.Entry) => {
      if (signal?.aborted) return fail(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
      const rel = safeRelative(entry.fileName);
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      // Skip directories, symlinks, unsafe paths and dependency folders.
      if (!rel || entry.fileName.endsWith('/') || mode === 0o120000 || DIR_SKIP.test('/' + rel)) return zip.readEntry();
      if (++count > config.maxFiles * 2) return fail(new Error(`Archive has too many entries (limit ${config.maxFiles * 2}).`));
      total += entry.uncompressedSize;
      if (total > maxBytes) return fail(new Error(`Archive expands to more than ${config.maxExtractMb} MB.`));
      const out = path.join(dest, rel);
      if (!out.startsWith(dest + path.sep)) return zip.readEntry();
      zip.openReadStream(entry, async (err, stream) => {
        if (err || !stream) return fail(err ?? new Error('Unreadable ZIP entry'));
        try {
          await mkdir(path.dirname(out), { recursive: true });
          await pipeline(stream, createWriteStream(out, { mode: 0o600 }));
          if (count % 500 === 0) onProgress?.(`Extracted ${count} files`);
          zip.readEntry();
        } catch (e) {
          fail(e as Error);
        }
      });
    });
    zip.readEntry();
  });
  onProgress?.(`Extracted ${count} files`);
  return collapseSingleRoot(dest);
}

/** Archives often wrap everything in one top-level folder; use it as the repository root. */
export async function collapseSingleRoot(dest: string): Promise<string> {
  const entries = (await readdir(dest, { withFileTypes: true })).filter((e) => e.name !== '__MACOSX' && e.name !== '.DS_Store');
  if (entries.length === 1 && entries[0].isDirectory()) {
    const inner = path.join(dest, entries[0].name);
    const tmp = dest + '-collapse';
    await rename(inner, tmp);
    await rm(dest, { recursive: true, force: true });
    await rename(tmp, dest);
  }
  return dest;
}

export function zipRootName(fileName: string): string {
  return path.basename(fileName).replace(/\.zip$/i, '').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'upload';
}
