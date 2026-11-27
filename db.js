/**
 * db.js — IndexedDB persistence layer for Pulse
 * Stores: liked songs, playlists, saved albums, saved artists, history, settings, analytics
 */

const DB_NAME = 'pulse_db';
const DB_VERSION = 3;

let _db = null;

export function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains('liked')) {
        const liked = db.createObjectStore('liked', { keyPath: 'id' });
        liked.createIndex('addedAt', 'addedAt');
      }

      if (!db.objectStoreNames.contains('playlists')) {
        const pl = db.createObjectStore('playlists', { keyPath: 'id' });
        pl.createIndex('createdAt', 'createdAt');
      }

      if (!db.objectStoreNames.contains('albums')) {
        db.createObjectStore('albums', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('artists')) {
        db.createObjectStore('artists', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('history')) {
        const hist = db.createObjectStore('history', { keyPath: 'playId', autoIncrement: true });
        hist.createIndex('trackId', 'id');
        hist.createIndex('playedAt', 'playedAt');
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }

      if (!db.objectStoreNames.contains('analytics')) {
        const an = db.createObjectStore('analytics', { keyPath: 'id' });
        an.createIndex('date', 'date');
      }
    };

    req.onsuccess = (e) => { _db = e.target.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(storeName, mode = 'readonly') {
  return _db.transaction(storeName, mode).objectStore(storeName);
}

function all(store) {
  return new Promise((res, rej) => {
    const req = tx(store).getAll();
    req.onsuccess = () => res(req.result || []);
    req.onerror = () => rej(req.error);
  });
}

function get(store, key) {
  return new Promise((res, rej) => {
    const req = tx(store).get(key);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function put(store, value) {
  return new Promise((res, rej) => {
    const req = tx(store, 'readwrite').put(value);
    req.onsuccess = () => res();
    req.onerror = () => rej(req.error);
  });
}

function del(store, key) {
  return new Promise((res, rej) => {
    const req = tx(store, 'readwrite').delete(key);
    req.onsuccess = () => res();
    req.onerror = () => rej(req.error);
  });
}

function clear(store) {
  return new Promise((res, rej) => {
    const req = tx(store, 'readwrite').clear();
    req.onsuccess = () => res();
    req.onerror = () => rej(req.error);
  });
}

function countStore(store) {
  return new Promise((res, rej) => {
    const req = tx(store).count();
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

// ── Liked Songs ──────────────────────────────────────
export const DB = {
  liked: {
    getAll: () => all('liked').then(r => r.sort((a,b) => (b.addedAt||0)-(a.addedAt||0))),
    get: (id) => get('liked', id),
    add: (track) => put('liked', { ...track, addedAt: Date.now() }),
    remove: (id) => del('liked', id),
    has: async (id) => !!(await get('liked', id)),
    count: () => countStore('liked'),
    clear: () => clear('liked'),
  },

  playlists: {
    getAll: () => all('playlists').then(r => r.sort((a,b) => (b.updatedAt||0)-(a.updatedAt||0))),
    get: (id) => get('playlists', id),
    create: (name, desc = '') => {
      const pl = { id: 'pl_' + Date.now(), name, description: desc, tracks: [], createdAt: Date.now(), updatedAt: Date.now() };
      return put('playlists', pl).then(() => pl);
    },
    update: (playlist) => put('playlists', { ...playlist, updatedAt: Date.now() }),
    delete: (id) => del('playlists', id),
    addTrack: async (playlistId, track) => {
      const pl = await get('playlists', playlistId);
      if (!pl) return;
      if (!pl.tracks.find(t => t.id === track.id)) {
        pl.tracks.push(track);
        pl.updatedAt = Date.now();
        await put('playlists', pl);
      }
    },
    removeTrack: async (playlistId, trackId) => {
      const pl = await get('playlists', playlistId);
      if (!pl) return;
      pl.tracks = pl.tracks.filter(t => t.id !== trackId);
      pl.updatedAt = Date.now();
      await put('playlists', pl);
    },
    clear: () => clear('playlists'),
  },

  albums: {
    getAll: () => all('albums'),
    get: (id) => get('albums', id),
    save: (album) => put('albums', { ...album, savedAt: Date.now() }),
    remove: (id) => del('albums', id),
    has: async (id) => !!(await get('albums', id)),
    clear: () => clear('albums'),
  },

  artists: {
    getAll: () => all('artists'),
    get: (id) => get('artists', id),
    save: (artist) => put('artists', { ...artist, savedAt: Date.now() }),
    remove: (id) => del('artists', id),
    has: async (id) => !!(await get('artists', id)),
    clear: () => clear('artists'),
  },

  history: {
    getAll: () => all('history').then(r => r.sort((a,b) => (b.playedAt||0)-(a.playedAt||0)).slice(0, 200)),
    add: (track) => put('history', { ...track, playId: undefined, playedAt: Date.now() }),
    clear: () => clear('history'),
    // Get unique recently played tracks
    getRecent: async (limit = 20) => {
      const all_ = await all('history');
      const seen = new Set();
      const unique = [];
      for (const t of all_.sort((a,b) => (b.playedAt||0)-(a.playedAt||0))) {
        if (!seen.has(t.id)) { seen.add(t.id); unique.push(t); }
        if (unique.length >= limit) break;
      }
      return unique;
    },
    // Get top artists from history
    getTopArtists: async (limit = 5) => {
      const all_ = await all('history');
      const counts = {};
      for (const t of all_) {
        const a = t.artist || 'Unknown';
        counts[a] = (counts[a] || 0) + 1;
      }
      return Object.entries(counts)
        .sort((a,b) => b[1] - a[1])
        .slice(0, limit)
        .map(([artist, count]) => ({ artist, count }));
    },
    // Total listening minutes
    getTotalMinutes: async () => {
      const all_ = await all('history');
      return Math.floor(all_.reduce((s, t) => s + (t.duration || 0), 0) / 60);
    },
    getTopTracks: async (limit = 10) => {
      const all_ = await all('history');
      const counts = {};
      const tracks = {};
      for (const t of all_) {
        counts[t.id] = (counts[t.id] || 0) + 1;
        tracks[t.id] = t;
      }
      return Object.entries(counts)
        .sort((a,b) => b[1] - a[1])
        .slice(0, limit)
        .map(([id, count]) => ({ ...tracks[id], playCount: count }));
    },
  },

  settings: {
    get: async (key, fallback) => {
      const r = await get('settings', key);
      return r ? r.value : fallback;
    },
    set: (key, value) => put('settings', { key, value }),
    getAll: async () => {
      const rows = await all('settings');
      return Object.fromEntries(rows.map(r => [r.key, r.value]));
    },
    clear: () => clear('settings'),
  },

  clearAll: async () => {
    await Promise.all(['liked', 'playlists', 'albums', 'artists', 'history', 'settings', 'analytics'].map(clear));
  },

  export: async () => {
    const [liked, playlists, albums, artists] = await Promise.all([
      all('liked'), all('playlists'), all('albums'), all('artists')
    ]);
    return JSON.stringify({ liked, playlists, albums, artists, exportedAt: new Date().toISOString() }, null, 2);
  },
};
