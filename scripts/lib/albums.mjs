import { readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const ALBUMS_DIR = join(ROOT, 'albums');
export const DATA_DIR = join(ROOT, 'app', 'data');

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

export function parseFrontMatter(text) {
  const match = text.match(FRONT_MATTER);
  return match ? parse(match[1]) ?? {} : null;
}

export async function readAlbumFiles() {
  const names = (await readdir(ALBUMS_DIR)).filter((n) => n.endsWith('.md')).sort();
  return Promise.all(
    names.map(async (name) => {
      const path = join(ALBUMS_DIR, name);
      const text = await readFile(path, 'utf8');
      return { id: basename(name, '.md'), path, text, data: parseFrontMatter(text) };
    }),
  );
}

export function normalizeTracks(tracks) {
  return (tracks ?? []).map((track) =>
    typeof track === 'string'
      ? { title: track }
      : { title: String(track.title ?? ''), artists: (track.artists ?? []).map(String) },
  );
}

export function trackArtists(album) {
  const names = new Set();
  for (const track of normalizeTracks(album.tracks)) {
    for (const name of track.artists ?? []) names.add(name);
  }
  return [...names];
}
