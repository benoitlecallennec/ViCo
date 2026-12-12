const VARIOUS_ARTISTS = '89ad4ac3-39f7-470e-963a-56509c546377';
const FILTERS = ['all', 'artist', 'album', 'track'];
// MusicBrainz often lacks the vinyl releases of recent albums: below this many
// vinyl albums, an artist's discography falls back to all their official albums.
const MIN_VINYL_ALBUMS = 2;

const state = { query: '', filter: 'all', artistTab: 'owned' };
let db;

const view = document.getElementById('view');
const queryInput = document.getElementById('query');
const pills = [...document.querySelectorAll('.pill')];

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[‐-―]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function loadJson(path, fallback) {
  try {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(response.status);
    return await response.json();
  } catch {
    return fallback;
  }
}

function selectDiscography(albums) {
  if (!albums) return { albums: null, vinylOnly: true };
  const onVinyl = albums.filter((album) => album.on_vinyl !== false);
  return onVinyl.length >= MIN_VINYL_ALBUMS ? { albums: onVinyl, vinylOnly: true } : { albums, vinylOnly: false };
}

function buildDatabase(collection, discographies) {
  const artists = new Map();
  const ownedGroups = new Set();
  const names = discographies.names ?? {};

  const keyFor = (name, mbid) => mbid || names[normalize(name)] || `name:${normalize(name)}`;
  const artistFor = (name, mbid) => {
    const key = keyFor(name, mbid);
    if (!artists.has(key)) {
      const discography = discographies.artists?.[key];
      const selected = selectDiscography(discography?.albums);
      artists.set(key, {
        key,
        name: discography?.name ?? name,
        discography: selected.albums,
        vinylOnly: selected.vinylOnly,
        owned: [],
        compilations: [],
      });
    }
    return artists.get(key);
  };

  const albums = collection.albums.map((album) => ({
    ...album,
    isCompilation: album.mbid_artist === VARIOUS_ARTISTS || normalize(album.artist) === 'various artists',
  }));

  for (const album of albums) {
    if (album.mbid_release_group) ownedGroups.add(album.mbid_release_group);
    if (album.isCompilation) {
      const credited = new Set();
      for (const track of album.tracks) {
        track.artistKeys = (track.artists ?? []).map((name) => artistFor(name).key);
        track.artistKeys.forEach((key) => credited.add(key));
      }
      for (const key of credited) artists.get(key).compilations.push(album);
    } else {
      const artist = artistFor(album.artist, album.mbid_artist);
      artist.owned.push(album);
      album.artistKey = artist.key;
    }
  }

  return { albums, artists, ownedGroups };
}

function coverUrl(album) {
  if (album.cover_url) return album.cover_url;
  return album.mbid ? `https://coverartarchive.org/release-group/${album.mbid}/front-250` : null;
}

function tile({ title, year, mbid, cover_url, owned, subtitle, href }) {
  const src = coverUrl({ mbid, cover_url });
  const placeholder = `<div class="placeholder">${escapeHtml(title)}</div>`;
  const cover = src
    ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" data-fallback="${escapeHtml(title)}">`
    : placeholder;
  const tag = href ? 'a' : 'div';
  return `
    <li>
      <${tag} class="tile${owned ? '' : ' off'}"${href ? ` href="${escapeHtml(href)}"` : ''}>
        <div class="cover">${cover}${owned ? '<span class="badge" aria-label="Possédé">✓</span>' : ''}</div>
        <span class="tile-title">${escapeHtml(title)}</span>
        ${subtitle ? `<span class="tile-sub">${escapeHtml(subtitle)}</span>` : ''}
        <span class="tile-year">${escapeHtml(year ?? '')}</span>
      </${tag}>
    </li>`;
}

const artistHref = (key) => `#/artist/${encodeURIComponent(key)}`;

function ownedTile(album, { withArtist = false } = {}) {
  return tile({
    title: album.album,
    year: album.year,
    mbid: album.mbid_release_group,
    cover_url: album.cover_url,
    owned: true,
    subtitle: withArtist ? album.artist : null,
    href: album.artistKey ? artistHref(album.artistKey) : null,
  });
}

function grid(tiles) {
  return tiles.length ? `<ul class="grid">${tiles.join('')}</ul>` : '<p class="empty">Aucun album.</p>';
}

function discographyOf(artist) {
  const entries = new Map();
  for (const album of artist.discography ?? []) entries.set(album.id, { ...album, owned: db.ownedGroups.has(album.id) });
  for (const album of artist.owned) {
    if (album.mbid_release_group && entries.has(album.mbid_release_group)) continue;
    const id = album.mbid_release_group ?? `own:${album.id}`;
    entries.set(id, { id: album.mbid_release_group, title: album.album, year: album.year, owned: true, cover_url: album.cover_url });
  }
  return [...entries.values()].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
}

function renderHome() {
  const albums = [...db.albums].sort((a, b) => a.artist.localeCompare(b.artist) || a.year - b.year);
  return `
    <div class="section">
      <h2>Ma collection · ${albums.length}</h2>
      ${grid(albums.map((a) => ownedTile(a, { withArtist: true })))}
    </div>`;
}

function renderArtist(key) {
  const artist = db.artists.get(key);
  if (!artist) return '<p class="empty">Artiste inconnu.</p>';

  const discography = discographyOf(artist);
  const ownedCount = discography.filter((a) => a.owned).length;
  const mine = [...artist.owned, ...artist.compilations].sort((a, b) => a.year - b.year);
  const percent = discography.length ? Math.round((ownedCount / discography.length) * 100) : 0;

  const tiles =
    state.artistTab === 'owned'
      ? mine.map((a) => ownedTile(a, { withArtist: a.isCompilation }))
      : discography.map((a) => tile({ title: a.title, year: a.year, mbid: a.id, cover_url: a.cover_url, owned: a.owned }));

  const missing = artist.discography === null && state.artistTab === 'discography'
    ? '<p class="empty">Discographie pas encore récupérée.</p>'
    : '';

  return `
    <div class="view-head">
      <h1>${escapeHtml(artist.name)}</h1>
      <div class="stats">
        <span class="stats-label">${artist.vinylOnly ? 'Albums vinyle' : 'Albums, tous formats'}</span>
        <span class="stats-count">${ownedCount} / ${discography.length}</span>
      </div>
      <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${discography.length}" aria-valuenow="${ownedCount}"><span style="width:${percent}%"></span></div>
    </div>
    <div class="segmented" role="group" aria-label="Albums affichés">
      <button type="button" data-tab="owned" aria-pressed="${state.artistTab === 'owned'}">Mes vinyles · ${mine.length}</button>
      <button type="button" data-tab="discography" aria-pressed="${state.artistTab === 'discography'}">Discographie · ${discography.length}</button>
    </div>
    ${missing || grid(tiles)}`;
}

function searchArtists(q) {
  return [...db.artists.values()]
    .filter((a) => normalize(a.name).includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function searchAlbums(q) {
  const results = new Map();
  for (const album of db.albums) {
    if (normalize(album.album).includes(q)) results.set(album.mbid_release_group ?? album.id, ownedTile(album, { withArtist: true }));
  }
  for (const artist of db.artists.values()) {
    for (const album of artist.discography ?? []) {
      if (results.has(album.id) || !normalize(album.title).includes(q)) continue;
      results.set(album.id, tile({
        title: album.title,
        year: album.year,
        mbid: album.id,
        owned: db.ownedGroups.has(album.id),
        subtitle: artist.name,
        href: artistHref(artist.key),
      }));
    }
  }
  return [...results.values()];
}

function searchTracks(q) {
  const results = [];
  for (const album of db.albums) {
    for (const track of album.tracks) {
      const credits = track.artists ?? [];
      if (normalize(track.title).includes(q) || credits.some((n) => normalize(n).includes(q))) {
        results.push({ track, album });
      }
    }
  }
  return results;
}

function artistRows(artists) {
  if (!artists.length) return '<p class="empty">Aucun artiste.</p>';
  return `<ul class="list">${artists
    .map((a) => {
      const owned = a.owned.length + a.compilations.length;
      return `
        <li><a class="row" href="${artistHref(a.key)}">
          <span class="row-main"><span class="row-title">${escapeHtml(a.name)}</span></span>
          <span class="row-count">${owned} vinyle${owned > 1 ? 's' : ''}</span>
        </a></li>`;
    })
    .join('')}</ul>`;
}

function trackRows(results) {
  if (!results.length) return '<p class="empty">Aucune chanson.</p>';
  return `<ul class="list">${results
    .map(({ track, album }) => {
      const by = track.artists?.length ? track.artists.join(', ') : album.artist;
      const key = album.artistKey ?? track.artistKeys?.[0];
      const href = key ? ` href="${artistHref(key)}"` : '';
      return `
        <li><a class="row"${href}>
          <span class="row-main">
            <span class="row-title">${escapeHtml(track.title)}</span>
            <span class="row-sub">${escapeHtml(by)} · ${escapeHtml(album.album)} (${escapeHtml(album.year)})</span>
          </span>
          <span class="row-count">✓</span>
        </a></li>`;
    })
    .join('')}</ul>`;
}

function renderSearch() {
  const q = normalize(state.query);
  const show = (filter) => state.filter === 'all' || state.filter === filter;
  const sections = [];
  if (show('artist')) sections.push(['Artistes', artistRows(searchArtists(q))]);
  if (show('album')) sections.push(['Albums', grid(searchAlbums(q))]);
  if (show('track')) sections.push(['Chansons', trackRows(searchTracks(q))]);
  return sections.map(([title, body]) => `<div class="section"><h2>${title}</h2>${body}</div>`).join('');
}

function currentArtistKey() {
  const match = location.hash.match(/^#\/artist\/(.+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function render() {
  for (const pill of pills) pill.setAttribute('aria-pressed', String(pill.dataset.filter === state.filter));
  const artistKey = currentArtistKey();
  if (artistKey) view.innerHTML = renderArtist(artistKey);
  else if (state.query.trim()) view.innerHTML = renderSearch();
  else view.innerHTML = renderHome();
}

view.addEventListener(
  'error',
  (event) => {
    const img = event.target;
    if (img.tagName !== 'IMG') return;
    const placeholder = document.createElement('div');
    placeholder.className = 'placeholder';
    placeholder.textContent = img.dataset.fallback ?? '';
    img.replaceWith(placeholder);
  },
  true,
);

view.addEventListener('click', (event) => {
  const button = event.target.closest('[data-tab]');
  if (!button) return;
  state.artistTab = button.dataset.tab;
  render();
});

queryInput.addEventListener('input', () => {
  state.query = queryInput.value;
  if (currentArtistKey()) history.replaceState(null, '', '#/');
  render();
});

for (const pill of pills) {
  pill.addEventListener('click', () => {
    state.filter = FILTERS.includes(pill.dataset.filter) ? pill.dataset.filter : 'all';
    if (currentArtistKey()) history.replaceState(null, '', '#/');
    render();
  });
}

window.addEventListener('hashchange', () => {
  if (currentArtistKey()) {
    state.artistTab = 'owned';
    queryInput.value = state.query = '';
  }
  render();
  window.scrollTo(0, 0);
});

const [collection, discographies] = await Promise.all([
  loadJson('data/collection.json', { albums: [] }),
  loadJson('data/discographies.json', { artists: {}, names: {} }),
]);
db = buildDatabase(collection, discographies);
render();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
