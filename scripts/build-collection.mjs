import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readAlbumFiles, normalizeTracks } from './lib/albums.mjs';

const REQUIRED = ['artist', 'album', 'year'];

const files = await readAlbumFiles();
const errors = [];
const albums = [];

for (const { id, data } of files) {
  if (!data) {
    errors.push(`${id}.md: missing YAML header`);
    continue;
  }
  const missing = REQUIRED.filter((key) => data[key] === undefined || data[key] === null || data[key] === '');
  if (missing.length) {
    errors.push(`${id}.md: missing ${missing.join(', ')}`);
    continue;
  }
  albums.push({
    id,
    artist: String(data.artist),
    album: String(data.album),
    year: Number(data.year),
    tracks: normalizeTracks(data.tracks),
    barcode: data.barcode == null ? null : String(data.barcode),
    mbid_artist: data.mbid_artist ?? null,
    mbid_release_group: data.mbid_release_group ?? null,
    cover_url: data.cover_url ?? null,
    to_check: Boolean(data.to_check),
  });
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}

albums.sort((a, b) => a.artist.localeCompare(b.artist) || a.year - b.year);

await mkdir(DATA_DIR, { recursive: true });
await writeFile(join(DATA_DIR, 'collection.json'), JSON.stringify({ albums }, null, 2) + '\n');
console.log(`collection.json: ${albums.length} albums`);
