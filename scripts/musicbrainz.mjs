import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, readAlbumFiles, trackArtists } from './lib/albums.mjs';
import { normalizeName } from './lib/normalize.mjs';

const API = 'https://musicbrainz.org/ws/2';
const USER_AGENT = 'ViCo/0.1 (personal vinyl collection app)';
// MusicBrainz allows at most one request per second per client.
const MIN_INTERVAL_MS = 1100;
const VARIOUS_ARTISTS = '89ad4ac3-39f7-470e-963a-56509c546377';
const DISCOGRAPHIES_PATH = join(DATA_DIR, 'discographies.json');

const refresh = process.argv.includes('--refresh');
let lastRequestAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function mb(path, params = {}) {
  const url = new URL(`${API}/${path}`);
  for (const [key, value] of Object.entries({ ...params, fmt: 'json' })) url.searchParams.set(key, value);
  for (let attempt = 1; ; attempt++) {
    const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (response.ok) return response.json();
    if ((response.status === 503 || response.status === 429) && attempt < 6) {
      await sleep(5000 * attempt);
      continue;
    }
    throw new Error(`${response.status} ${url}`);
  }
}

const creditName = (credit) => credit.map((c) => c.name + (c.joinphrase ?? '')).join('');
const quote = (value) => `"${String(value).replace(/["\\]/g, '\\$&')}"`;

async function findByBarcode(barcode) {
  const { releases = [] } = await mb('release', { query: `barcode:${barcode}`, limit: 5 });
  const release = releases.find((r) => r.barcode === barcode) ?? releases[0];
  if (!release) return null;
  const credit = release['artist-credit'] ?? [];
  return {
    releaseGroup: release['release-group'].id,
    artist: credit.length === 1 ? credit[0].artist.id : null,
  };
}

async function findByTitle(artist, album) {
  const { 'release-groups': groups = [] } = await mb('release-group', {
    query: `releasegroup:${quote(album)} AND artist:${quote(artist)}`,
    limit: 25,
  });
  const matches = groups
    .filter((g) => normalizeName(g.title) === normalizeName(album))
    .filter((g) => normalizeName(creditName(g['artist-credit'] ?? [])) === normalizeName(artist))
    .sort((a, b) => (a['first-release-date'] || '9999').localeCompare(b['first-release-date'] || '9999'));
  const group = matches[0];
  if (!group) return null;
  const credit = group['artist-credit'];
  return { releaseGroup: group.id, artist: credit.length === 1 ? credit[0].artist.id : null };
}

async function fillNullField(file, key, value) {
  const text = await readFile(file.path, 'utf8');
  const pattern = new RegExp(`^${key}:[ \\t]*null[ \\t]*$`, 'm');
  if (!pattern.test(text)) return;
  await writeFile(file.path, text.replace(pattern, `${key}: ${value}`));
  file.data[key] = value;
}

async function identifyAlbums(files) {
  for (const file of files) {
    const { data } = file;
    if (data.mbid_release_group && data.mbid_artist) continue;
    const found =
      (data.barcode && (await findByBarcode(String(data.barcode)))) ||
      (await findByTitle(data.artist, data.album));
    if (!found) {
      console.warn(`  not found: ${file.id}`);
      continue;
    }
    if (!data.mbid_release_group) await fillNullField(file, 'mbid_release_group', found.releaseGroup);
    if (!data.mbid_artist && found.artist) await fillNullField(file, 'mbid_artist', found.artist);
    console.log(`  ${file.id}: ${file.data.mbid_release_group}`);
  }
}

async function compilationArtistIds(file) {
  const ids = new Map();
  const { releases = [] } = await mb('release', {
    'release-group': file.data.mbid_release_group,
    inc: 'media',
    limit: 100,
  });
  const trackCount = (r) => r.media.reduce((sum, m) => sum + (m['track-count'] ?? 0), 0);
  const best = releases.sort((a, b) => trackCount(b) - trackCount(a))[0];
  if (best) {
    const release = await mb(`release/${best.id}`, { inc: 'recordings artist-credits' });
    for (const medium of release.media ?? []) {
      for (const track of medium.tracks ?? []) {
        for (const credit of track['artist-credit'] ?? []) {
          ids.set(normalizeName(credit.artist.name), { id: credit.artist.id, name: credit.artist.name });
        }
      }
    }
  }
  return ids;
}

async function searchArtist(name) {
  const { artists = [] } = await mb('artist', { query: `artist:${quote(name)}`, limit: 5 });
  const artist = artists.find((a) => normalizeName(a.name) === normalizeName(name));
  return artist ? { id: artist.id, name: artist.name } : null;
}

async function resolveArtists(files) {
  const artists = new Map();
  for (const { data } of files) {
    if (data.mbid_artist && data.mbid_artist !== VARIOUS_ARTISTS) {
      artists.set(normalizeName(data.artist), { id: data.mbid_artist, name: data.artist });
    }
  }
  for (const file of files) {
    const names = trackArtists(file.data);
    if (!names.length) continue;
    const credited = file.data.mbid_release_group ? await compilationArtistIds(file) : new Map();
    for (const name of names) {
      const key = normalizeName(name);
      if (artists.has(key)) continue;
      const artist = credited.get(key) ?? (await searchArtist(name));
      if (artist) artists.set(key, artist);
      else console.warn(`  artist not found: ${name}`);
    }
  }
  return artists;
}

async function fetchDiscography(artistId) {
  const groups = new Map();
  for (let offset = 0, total = Infinity; offset < total; offset += 100) {
    const page = await mb('release', {
      artist: artistId,
      type: 'album',
      status: 'official',
      inc: 'release-groups media',
      limit: 100,
      offset,
    });
    total = page['release-count'];
    for (const release of page.releases) {
      const onVinyl = release.media.some((m) => (m.format ?? '').includes('Vinyl'));
      const group = release['release-group'];
      const known = groups.get(group.id);
      if (known) {
        known.on_vinyl ||= onVinyl;
        continue;
      }
      groups.set(group.id, {
        id: group.id,
        title: group.title,
        year: Number((group['first-release-date'] ?? '').slice(0, 4)) || null,
        secondary_types: group['secondary-types'] ?? [],
        on_vinyl: onVinyl,
      });
    }
    if (!page.releases.length) break;
  }
  return [...groups.values()].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
}

async function loadDiscographies() {
  try {
    return JSON.parse(await readFile(DISCOGRAPHIES_PATH, 'utf8'));
  } catch {
    return { artists: {}, names: {} };
  }
}

const files = (await readAlbumFiles()).filter((f) => f.data);

console.log('Identifying albums');
await identifyAlbums(files);

console.log('Resolving artists');
const artists = await resolveArtists(files);

const discographies = await loadDiscographies();
const todo = [...new Map([...artists.values()].map((a) => [a.id, a])).values()].filter(
  (a) => refresh || !discographies.artists[a.id],
);
for (const [key, artist] of artists) discographies.names[key] = artist.id;

const save = () => writeFile(DISCOGRAPHIES_PATH, JSON.stringify(discographies, null, 2) + '\n');
await mkdir(DATA_DIR, { recursive: true });

console.log(`Fetching ${todo.length} discographies`);
const failed = [];
for (const [index, artist] of todo.entries()) {
  try {
    const albums = await fetchDiscography(artist.id);
    discographies.artists[artist.id] = { name: artist.name, albums };
    await save();
    console.log(`  [${index + 1}/${todo.length}] ${artist.name}: ${albums.filter((a) => a.on_vinyl).length} on vinyl / ${albums.length} albums`);
  } catch (error) {
    failed.push(artist.name);
    console.warn(`  [${index + 1}/${todo.length}] ${artist.name}: failed (${error.message})`);
  }
}
if (failed.length) console.warn(`Failed, run again to retry: ${failed.join(', ')}`);
await save();
console.log('discographies.json written');
