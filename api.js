/**
 * api.js — JioSaavn API adapter for Pulse
 * Centralizes all network requests, normalizes responses, and handles caching
 */

// ── Cache ────────────────────────────────────────────
const _cache = new Map(); // key → { data, ts }
const CACHE_TTL = 5 * 60 * 1000; // 5 min

function cacheGet(key) {
  const entry = _cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL) { _cache.delete(key); return null; }
  return entry.data;
}

function cachePut(key, data) {
  _cache.set(key, { data, ts: Date.now() });
}

export function clearApiCache() { _cache.clear(); }

// ── Config ───────────────────────────────────────────
let _base = 'https://saavnx.vercel.app';
let _quality = '320kbps';

export function setApiBase(url) { _base = url.replace(/\/+$/, ''); }
export function setQuality(q) { _quality = q; }
export function getApiBase() { return _base; }

// ── Core Fetch ───────────────────────────────────────
let _activeFetches = {};

async function apiFetch(path, { cache = true, signal } = {}) {
  const key = _base + path;
  if (cache) {
    const cached = cacheGet(key);
    if (cached) return cached;
  }

  const url = `${_base}${path}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`API Error ${res.status}: ${path}`);
  const json = await res.json();
  if (cache) cachePut(key, json);
  return json;
}

// ── HTML Decode ──────────────────────────────────────
const _decoder = document.createElement('textarea');
function decodeHtml(str) {
  if (!str || typeof str !== 'string') return '';
  _decoder.innerHTML = str;
  return _decoder.value;
}

// ── Image Quality ────────────────────────────────────
function getBestImage(images) {
  if (!images) return '';
  if (typeof images === 'string') {
    // Replace 50x50 / 150x150 with 500x500 for high quality
    return images.replace(/50x50|150x150|_50_|_150_/g, '500x500');
  }
  if (Array.isArray(images) && images.length) {
    const img = images[images.length - 1];
    const url = img?.url || img?.link || img || '';
    return typeof url === 'string' ? url.replace(/50x50|150x150|_50_|_150_/g, '500x500') : '';
  }
  return '';
}

// ── Track Normalization ───────────────────────────────
export function normalizeTrack(raw) {
  if (!raw) return null;

  // Pick stream URL by preferred quality
  const downloads = raw.downloadUrl || raw.media_url || [];
  let streamUrl = '';
  if (Array.isArray(downloads) && downloads.length) {
    const preferred = downloads.find(d => d.quality === _quality);
    const high = downloads.find(d => d.quality === '320kbps' || d.quality === '160kbps');
    const fallback = downloads[downloads.length - 1];
    const chosen = preferred || high || fallback;
    streamUrl = chosen?.url || chosen?.link || '';
    // JioSaavn uses encrypted URLs — decode if needed
    if (streamUrl && !streamUrl.startsWith('http')) {
      try { streamUrl = atob(streamUrl); } catch (_) {}
    }
  } else if (typeof downloads === 'string') {
    streamUrl = downloads;
  }

  const artist = decodeHtml(
    (Array.isArray(raw.artists?.primary) ? raw.artists.primary.map(a => a.name).join(', ') : null)
    || raw.primaryArtists
    || raw.subtitle
    || (Array.isArray(raw.artists?.all) ? raw.artists.all.slice(0,2).map(a=>a.name).join(', ') : null)
    || 'Unknown Artist'
  );

  const id = raw.id || ('' + Math.random()).slice(2);
  const art = getBestImage(raw.image);
  const albumId = raw.album?.id || raw.albumId || '';
  const albumName = decodeHtml(raw.album?.name || raw.album || '');

  return {
    id,
    title: decodeHtml(raw.name || raw.title || 'Untitled'),
    artist,
    art,
    streamUrl,
    duration: Number(raw.duration || 0),
    albumId,
    albumName,
    language: raw.language || '',
    hasLyrics: !!raw.hasLyrics || false,
    // Keep raw for context menu / detail pages
    _artistIds: (raw.artists?.primary || []).map(a => a.id || a.name),
    _artistName: artist,
  };
}

function normalizeAlbum(raw) {
  if (!raw) return null;
  return {
    id: raw.id,
    name: decodeHtml(raw.name || raw.title || ''),
    artist: decodeHtml((Array.isArray(raw.artists?.primary) ? raw.artists.primary.map(a=>a.name).join(', ') : null) || raw.primaryArtists || ''),
    art: getBestImage(raw.image),
    year: raw.year || '',
    songCount: raw.songCount || raw.songs?.length || 0,
    type: 'album',
  };
}

function normalizeArtist(raw) {
  if (!raw) return null;
  return {
    id: raw.id,
    name: decodeHtml(raw.name || ''),
    art: getBestImage(raw.image),
    followerCount: raw.followerCount || '',
    type: 'artist',
  };
}

function normalizePlaylist(raw) {
  if (!raw) return null;
  return {
    id: raw.id,
    name: decodeHtml(raw.name || raw.title || ''),
    art: getBestImage(raw.image),
    songCount: raw.songCount || 0,
    type: 'playlist',
  };
}

// ── API Methods ───────────────────────────────────────
export const API = {
  // Search songs
  async searchSongs(query, limit = 20) {
    if (!query) return [];
    const json = await apiFetch(`/api/search/songs?query=${encodeURIComponent(query)}&limit=${limit}`);
    const items = json?.data?.results || json?.results || [];
    return items.map(normalizeTrack).filter(t => t && t.streamUrl);
  },

  // Search all (songs + albums + artists + playlists)
  async searchAll(query) {
    const [songs, albums, artists, playlists] = await Promise.allSettled([
      this.searchSongs(query, 15),
      this.searchAlbums(query, 8),
      this.searchArtists(query, 6),
      this.searchPlaylists(query, 8),
    ]);
    return {
      songs: songs.status === 'fulfilled' ? songs.value : [],
      albums: albums.status === 'fulfilled' ? albums.value : [],
      artists: artists.status === 'fulfilled' ? artists.value : [],
      playlists: playlists.status === 'fulfilled' ? playlists.value : [],
    };
  },

  async searchAlbums(query, limit = 10) {
    try {
      const json = await apiFetch(`/api/search/albums?query=${encodeURIComponent(query)}&limit=${limit}`);
      const items = json?.data?.results || json?.results || [];
      return items.map(normalizeAlbum).filter(Boolean);
    } catch { return []; }
  },

  async searchArtists(query, limit = 10) {
    try {
      const json = await apiFetch(`/api/search/artists?query=${encodeURIComponent(query)}&limit=${limit}`);
      const items = json?.data?.results || json?.results || [];
      return items.map(normalizeArtist).filter(Boolean);
    } catch { return []; }
  },

  async searchPlaylists(query, limit = 10) {
    try {
      const json = await apiFetch(`/api/search/playlists?query=${encodeURIComponent(query)}&limit=${limit}`);
      const items = json?.data?.results || json?.results || [];
      return items.map(normalizePlaylist).filter(Boolean);
    } catch { return []; }
  },

  // Get songs by query (home / trending)
  async getSongs(query, limit = 20) {
    return this.searchSongs(query, limit);
  },

  // Get album details with tracklist
  async getAlbum(id) {
    const json = await apiFetch(`/api/albums?id=${id}`);
    const data = json?.data || json;
    if (!data) return null;
    const album = normalizeAlbum(data);
    const tracks = (data.songs || data.tracks || []).map(normalizeTrack).filter(t => t && t.streamUrl);
    return { ...album, tracks };
  },

  // Get artist details
  async getArtist(id) {
    const json = await apiFetch(`/api/artists/${id}`);
    const data = json?.data || json;
    if (!data) return null;
    const artist = normalizeArtist(data);
    const topSongs = (data.topSongs || data.songs || []).map(normalizeTrack).filter(t => t && t.streamUrl);
    const albums = (data.topAlbums || data.albums || []).map(normalizeAlbum).filter(Boolean);
    return { ...artist, topSongs, albums };
  },

  // Get artist songs (paginated)
  async getArtistSongs(id, page = 0) {
    try {
      const json = await apiFetch(`/api/artists/${id}/songs?page=${page}`);
      const items = json?.data?.songs || json?.data?.results || [];
      return items.map(normalizeTrack).filter(t => t && t.streamUrl);
    } catch { return []; }
  },

  // Get playlist details
  async getPlaylist(id) {
    const json = await apiFetch(`/api/playlists?id=${encodeURIComponent(id)}&limit=50`);
    const data = json?.data || json;
    if (!data) return null;
    const playlist = normalizePlaylist(data);
    const tracks = (data.songs || []).map(normalizeTrack).filter(t => t && t.streamUrl);
    return { ...playlist, tracks };
  },

  // Get lyrics
  async getLyrics(id) {
    try {
      const json = await apiFetch(`/api/songs/${id}/lyrics`);
      const data = json?.data || json;
      if (!data) return null;
      return {
        lyrics: data.lyrics || data.snippet || '',
        snippet: data.snippet || '',
        copyright: data.copyright || '',
        hasTimestamps: false, // JioSaavn doesn't expose LRC timestamps
      };
    } catch { return null; }
  },

  // Get song details (for refreshing stream URL)
  async getSongDetails(id) {
    try {
      const json = await apiFetch(`/api/songs/${id}`, { cache: false });
      const data = (json?.data || json)?.[0] || json?.data || json;
      return data ? normalizeTrack(data) : null;
    } catch { return null; }
  },

  // Trending — search "top hits" fallback
  async getTrending(limit = 20) {
    return this.getSongs('top hits songs 2024', limit);
  },

  // Mood-based suggestions from history (local algorithm)
  async getRecommendedFromHistory(history, limit = 15) {
    if (!history.length) return [];
    // Extract top artists from history
    const artistCounts = {};
    for (const t of history) {
      const a = t.artist || '';
      if (a) artistCounts[a] = (artistCounts[a] || 0) + 1;
    }
    const topArtist = Object.entries(artistCounts).sort((a,b)=>b[1]-a[1])[0]?.[0];
    if (!topArtist) return [];
    return this.searchSongs(topArtist, limit);
  },

  // Check API connectivity
  async ping() {
    try {
      const json = await apiFetch('/api/search/songs?query=test&limit=1', { cache: false });
      return !!(json?.data || json?.results);
    } catch { return false; }
  },
};
