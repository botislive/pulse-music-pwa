/**
 * ui.js — All UI rendering, event binding, and view management for Pulse
 */

import { DB } from './db.js';
import { API, setApiBase, setQuality, clearApiCache } from './api.js';
import {
  PlayerState, on as playerOn,
  playIndex, setQueue, togglePlay, playNext, playPrev, seek, seekTo,
  setRepeat, toggleShuffle, addToQueue, playNext_AddTrack, removeFromQueue,
  clearQueue, reorderQueue, setSleepTimer, getAudioElement,
} from './player.js';

// ── Helpers ───────────────────────────────────────────
function qs(sel, ctx = document) { return ctx.querySelector(sel); }
function qsa(sel, ctx = document) { return [...ctx.querySelectorAll(sel)]; }

function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v);
    else e.setAttribute(k, v);
  }
  for (const c of children) {
    if (typeof c === 'string') e.append(c);
    else if (c) e.append(c);
  }
  return e;
}

function formatTime(sec) {
  if (!sec || isNaN(sec)) return '0:00';
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export function showToast(msg, duration = 2000) {
  const toast = qs('#toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.add('hidden'), duration);
}

// ── Color Extraction ──────────────────────────────────
let _colorCanvas = null;

export async function extractArtColors(imgUrl) {
  try {
    if (!_colorCanvas) _colorCanvas = document.createElement('canvas');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((res, rej) => {
      img.onload = res; img.onerror = rej;
      img.src = imgUrl;
    });
    const SIZE = 32;
    _colorCanvas.width = SIZE; _colorCanvas.height = SIZE;
    const ctx = _colorCanvas.getContext('2d');
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
    const data = ctx.getImageData(0, 0, SIZE, SIZE).data;

    // Average dominant color (simple but effective)
    let r = 0, g = 0, b = 0, count = 0;
    for (let i = 0; i < data.length; i += 16) {
      // Skip very light and very dark pixels
      const lum = (data[i] + data[i+1] + data[i+2]) / 3;
      if (lum < 20 || lum > 235) continue;
      r += data[i]; g += data[i+1]; b += data[i+2]; count++;
    }
    if (!count) return null;
    r = Math.floor(r / count);
    g = Math.floor(g / count);
    b = Math.floor(b / count);

    // Darken for background use
    const factor = 0.4;
    return {
      color1: `rgb(${Math.floor(r*factor)},${Math.floor(g*factor)},${Math.floor(b*factor)})`,
      color2: `rgb(${Math.floor(r*0.7)},${Math.floor(g*0.7)},${Math.floor(b*0.7)})`,
    };
  } catch {
    return null;
  }
}

// ── Navigation ────────────────────────────────────────
let _currentView = 'home';
let _prevView = 'home';
const _viewHistory = [];

export function navigateTo(viewId, pushHistory = true) {
  if (viewId === _currentView) return;

  const current = qs('.view.active');
  const next = qs(`#view-${viewId}`);
  if (!next) return;

  if (pushHistory) _viewHistory.push(_currentView);
  _prevView = _currentView;
  _currentView = viewId;

  current?.classList.remove('active');
  next.classList.add('active');

  // Sync nav buttons
  qsa('.nav-btn, .sidebar-nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.view === viewId);
    b.setAttribute('aria-current', b.dataset.view === viewId ? 'page' : '');
  });

  // Trigger view-specific load
  ViewLoaders[viewId]?.();
}

export function navigateBack() {
  if (_viewHistory.length) {
    const prev = _viewHistory.pop();
    navigateTo(prev, false);
  }
}

const ViewLoaders = {
  home: () => loadHome(),
  search: () => {},
  library: () => loadLibrary(),
  discover: () => loadDiscover(),
  settings: () => loadSettings(),
  detail: () => {},
  insights: () => loadInsights(),
};

// ── Track List Rendering ──────────────────────────────
let _contextTrack = null;

function createTrackItem(track, index, queue, opts = {}) {
  const isCurrentTrack = PlayerState.queue[PlayerState.currentIndex]?.id === track.id;
  const isPlaying = isCurrentTrack && PlayerState.isPlaying;

  const artWrap = el('div', { className: 'track-art-wrap' }, [
    (() => {
      const img = document.createElement('img');
      img.className = 'track-art';
      img.alt = '';
      img.loading = 'lazy';
      img.src = track.art || '';
      img.addEventListener('load', () => img.classList.add('loaded'));
      img.addEventListener('error', () => img.style.display = 'none');
      return img;
    })(),
    el('div', { className: 'track-art-fallback', html: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>` }),
  ]);

  const playingInd = isPlaying
    ? el('div', { className: 'playing-indicator', 'aria-label': 'Now playing' }, [
        el('div', { className: 'playing-bar' }),
        el('div', { className: 'playing-bar' }),
        el('div', { className: 'playing-bar' }),
      ])
    : null;

  const meta = el('div', { className: 'track-meta' }, [
    el('div', { className: 'track-title', html: escHtml(track.title) }),
    el('div', { className: 'track-artist', html: escHtml(track.artist) }),
  ]);

  const dur = track.duration
    ? el('span', { className: 'track-duration' }, [formatTime(track.duration)])
    : null;

  const moreBtn = el('button', {
    className: 'track-more-btn',
    'aria-label': 'More options',
    onclick: (e) => { e.stopPropagation(); showContextMenu(track, queue, index); },
  }, [el('svg', { viewBox: '0 0 24 24', width: '18', height: '18', fill: 'currentColor', html: '<circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/>' })]);

  const row = el('div', {
    className: `track-item${isCurrentTrack ? ' playing' : ''}`,
    role: 'listitem',
    'aria-label': `${track.title} by ${track.artist}`,
  }, [artWrap, meta, dur, playingInd, moreBtn]);

  row.addEventListener('click', () => {
    if (queue) {
      setQueue(queue, index);
    } else {
      playIndex(index);
    }
    if (opts.onPlay) opts.onPlay(track);
  });

  return row;
}

function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function renderTrackList(container, tracks, opts = {}) {
  container.innerHTML = '';
  if (!tracks.length) {
    container.appendChild(el('div', { className: 'empty-state' }, [
      el('p', {}, [opts.emptyMsg || 'No tracks available.']),
    ]));
    return;
  }
  const frag = document.createDocumentFragment();
  tracks.forEach((track, i) => frag.appendChild(createTrackItem(track, i, tracks, opts)));
  container.appendChild(frag);
}

function renderSkeletons(container, count = 6) {
  container.innerHTML = Array.from({ length: count }, () => `
    <div class="track-skeleton" aria-hidden="true">
      <div class="skeleton track-skeleton-art"></div>
      <div class="track-skeleton-meta">
        <div class="skeleton track-skeleton-title"></div>
        <div class="skeleton track-skeleton-artist"></div>
      </div>
    </div>
  `).join('');
}

// ── Context Menu ──────────────────────────────────────
let _ctxQueue = null;
let _ctxIndex = -1;

export function showContextMenu(track, queue, index) {
  _contextTrack = track;
  _ctxQueue = queue;
  _ctxIndex = index;

  qs('#ctx-art').src = track.art || '';
  qs('#ctx-title').textContent = track.title;
  qs('#ctx-artist').textContent = track.artist;

  const isLiked = !!_likedSet.has(track.id);
  qs('#ctx-like-label').textContent = isLiked ? 'Remove from Liked' : 'Like';

  qs('#context-menu').classList.remove('hidden');
  qs('#context-scrim').classList.remove('hidden');
}

function closeContextMenu() {
  qs('#context-menu').classList.add('hidden');
  qs('#context-scrim').classList.add('hidden');
}

// ── Home Screen ───────────────────────────────────────
let _homeLoaded = false;

async function loadHome() {
  // Greeting
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  qs('#greeting-time').textContent = greeting;

  // Recently played
  const recent = await DB.history.getRecent(6);
  const recentSection = qs('#home-recent-section');
  if (recent.length > 0) {
    recentSection.classList.remove('hidden');
    renderQuickAccess(qs('#home-recent-grid'), recent);
  } else {
    recentSection.classList.add('hidden');
  }

  // Liked preview
  const liked = await DB.liked.getAll();
  const likedSection = qs('#home-liked-section');
  if (liked.length > 0) {
    likedSection.classList.remove('hidden');
    renderTrackList(qs('#home-liked-preview'), liked.slice(0, 4));
  } else {
    likedSection.classList.add('hidden');
  }

  // Popular tracks (load once per session)
  if (!_homeLoaded) {
    await fetchHomePopular();
    _homeLoaded = true;
  }
}

async function fetchHomePopular() {
  const container = qs('#home-tracks');
  const statusEl = qs('#home-status');
  statusEl.classList.add('hidden');
  renderSkeletons(container, 8);

  try {
    const tracks = await API.getTrending(20);
    if (!tracks.length) throw new Error('No tracks');
    renderTrackList(container, tracks);
  } catch (err) {
    container.innerHTML = '';
    statusEl.textContent = `Could not reach the music API. Check your API endpoint in Settings, or try again.`;
    statusEl.classList.remove('hidden');
  }
}

function renderQuickAccess(container, tracks) {
  container.innerHTML = '';
  const frag = document.createDocumentFragment();
  tracks.forEach((track, i) => {
    const item = el('button', { className: 'quick-access-item' });
    const img = document.createElement('img');
    img.className = 'quick-access-art';
    img.src = track.art || '';
    img.alt = '';
    img.loading = 'lazy';
    item.appendChild(img);
    item.appendChild(el('span', { className: 'quick-access-name', html: escHtml(track.title) }));
    item.addEventListener('click', () => setQueue(tracks, i));
    frag.appendChild(item);
  });
  container.appendChild(frag);
}

// ── Search ────────────────────────────────────────────
let _searchTimer = null;
let _searchController = null;
let _currentFilter = 'songs';
let _lastResults = { songs: [], albums: [], artists: [] };
let _searchHistory = [];

function initSearch() {
  const input = qs('#search-input');
  const clearBtn = qs('#btn-clear-search');
  const filters = qs('#search-filters');
  const historyPanel = qs('#search-history-panel');
  const results = qs('#search-results');

  loadSearchHistory();

  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearBtn.classList.toggle('hidden', !q);

    clearTimeout(_searchTimer);
    if (!q) {
      filters.classList.add('hidden');
      results.classList.add('hidden');
      historyPanel.classList.remove('hidden');
      return;
    }

    filters.classList.remove('hidden');
    historyPanel.classList.add('hidden');
    results.classList.remove('hidden');
    renderSkeletons(qs('#results-songs-list'), 5);

    _searchTimer = setTimeout(() => runSearch(q), 350);
  });

  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.classList.add('hidden');
    filters.classList.add('hidden');
    results.classList.add('hidden');
    historyPanel.classList.remove('hidden');
  });

  // Filter chips
  qsa('.filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      _currentFilter = btn.dataset.filter;
      qsa('.filter-chip').forEach(b => b.classList.toggle('active', b.dataset.filter === _currentFilter));
      updateSearchResultsDisplay();
    });
  });

  qs('#btn-clear-history').addEventListener('click', () => {
    _searchHistory = [];
    localStorage.setItem('pulse_search_history', '[]');
    renderSearchHistory();
  });
}

async function runSearch(query) {
  if (_searchController) _searchController.abort();
  _searchController = new AbortController();

  try {
    const r = await API.searchAll(query);
    _lastResults = r;
    addSearchHistory(query);
    updateSearchResultsDisplay();
  } catch (err) {
    if (err.name === 'AbortError') return;
    qs('#results-songs-list').innerHTML = '<div class="empty-state"><p>Search failed. Check your connection.</p></div>';
  }
}

function updateSearchResultsDisplay() {
  const { songs, albums, artists, playlists = [] } = _lastResults;

  qs('#results-songs').classList.toggle('hidden', _currentFilter !== 'songs');
  qs('#results-albums').classList.toggle('hidden', _currentFilter !== 'albums');
  qs('#results-artists').classList.toggle('hidden', _currentFilter !== 'artists');
  qs('#results-playlists')?.classList.toggle('hidden', _currentFilter !== 'playlists');

  if (_currentFilter === 'songs') {
    renderTrackList(qs('#results-songs-list'), songs, { emptyMsg: 'No songs found.' });
  } else if (_currentFilter === 'albums') {
    renderCardGrid(qs('#results-albums-list'), albums, 'album');
  } else if (_currentFilter === 'artists') {
    renderArtistGrid(qs('#results-artists-list'), artists);
  } else if (_currentFilter === 'playlists') {
    renderCardGrid(qs('#results-playlists-list'), playlists, 'playlist');
  }
}

function loadSearchHistory() {
  try {
    _searchHistory = JSON.parse(localStorage.getItem('pulse_search_history') || '[]');
  } catch { _searchHistory = []; }
  renderSearchHistory();
}

function addSearchHistory(query) {
  _searchHistory = [query, ..._searchHistory.filter(q => q !== query)].slice(0, 10);
  localStorage.setItem('pulse_search_history', JSON.stringify(_searchHistory));
  renderSearchHistory();
}

function renderSearchHistory() {
  const list = qs('#search-history-list');
  const empty = qs('#search-history-empty');
  list.innerHTML = '';
  if (!_searchHistory.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  _searchHistory.forEach(q => {
    const item = el('button', {
      className: 'search-history-item',
      html: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>${escHtml(q)}`,
    });
    item.addEventListener('click', () => {
      qs('#search-input').value = q;
      qs('#search-input').dispatchEvent(new Event('input'));
    });
    list.appendChild(item);
  });
}

// ── Card Grid ─────────────────────────────────────────
function renderCardGrid(container, items, type) {
  container.innerHTML = '';
  if (!items.length) {
    container.innerHTML = '<div class="empty-state"><p>Nothing found.</p></div>';
    return;
  }
  items.forEach(item => {
    const card = el('button', { className: 'card-item' });
    const img = document.createElement('img');
    img.className = 'card-art';
    img.src = item.art || '';
    img.alt = '';
    img.loading = 'lazy';
    card.appendChild(img);
    card.appendChild(el('div', { className: 'card-name', html: escHtml(item.name) }));
    card.appendChild(el('div', { className: 'card-sub', html: escHtml(item.artist || item.sub || '') }));
    card.addEventListener('click', () => {
      if (type === 'album') openAlbumDetail(item.id, item);
      else if (type === 'playlist') openPlaylistDetail(item.id, item);
    });
    container.appendChild(card);
  });
}

function renderArtistGrid(container, artists) {
  container.innerHTML = '';
  if (!artists.length) {
    container.innerHTML = '<div class="empty-state"><p>No artists found.</p></div>';
    return;
  }
  artists.forEach(artist => {
    const item = el('button', { className: 'artist-item' });
    const img = document.createElement('img');
    img.className = 'artist-art';
    img.src = artist.art || '';
    img.alt = '';
    img.loading = 'lazy';
    item.appendChild(img);
    item.appendChild(el('div', { className: 'artist-name', html: escHtml(artist.name) }));
    item.addEventListener('click', () => openArtistDetail(artist.id, artist));
    container.appendChild(item);
  });
}

// ── Library ───────────────────────────────────────────
let _likedSet = new Set();
let _libView = 'list';

async function loadLibrary() {
  await refreshLikedSet();
  const tab = qs('.lib-tab.active')?.dataset.libTab || 'liked';
  loadLibraryTab(tab);
}

async function refreshLikedSet() {
  const liked = await DB.liked.getAll();
  _likedSet = new Set(liked.map(t => t.id));
  updateLikedCountUI(liked.length);
  return liked;
}

function updateLikedCountUI(count) {
  const countEl = qs('#liked-count-label');
  if (countEl) countEl.textContent = `${count} song${count !== 1 ? 's' : ''}`;
  const actEl = qs('#liked-actions');
  if (actEl) actEl.classList.toggle('hidden', count === 0);
}

async function loadLibraryTab(tabId) {
  qsa('.lib-tab').forEach(b => b.classList.toggle('active', b.dataset.libTab === tabId));
  qsa('.lib-tab-panel').forEach(p => p.classList.add('hidden'));
  qs(`#lib-tab-${tabId}`)?.classList.remove('hidden');

  if (tabId === 'liked') {
    const liked = await refreshLikedSet();
    renderTrackList(qs('#liked-tracks'), liked, { emptyMsg: 'Tap the ♥ on any track to save it here.' });
    // Sidebar playlists
    renderSidebarPlaylists();
  } else if (tabId === 'playlists') {
    const playlists = await DB.playlists.getAll();
    const grid = qs('#playlists-grid');
    const empty = qs('#playlists-empty');
    if (!playlists.length) { grid.innerHTML = ''; empty.classList.remove('hidden'); }
    else { empty.classList.add('hidden'); renderCardGrid(grid, playlists.map(p => ({ ...p, art: p.tracks[0]?.art || '', sub: `${p.tracks.length} songs` })), 'playlist'); }
    renderSidebarPlaylists();
  } else if (tabId === 'albums') {
    const albums = await DB.albums.getAll();
    const grid = qs('#saved-albums-grid');
    const empty = qs('#albums-empty');
    if (!albums.length) { grid.innerHTML = ''; empty.classList.remove('hidden'); }
    else { empty.classList.add('hidden'); renderCardGrid(grid, albums, 'album'); }
  } else if (tabId === 'artists') {
    const artists = await DB.artists.getAll();
    const grid = qs('#saved-artists-grid');
    const empty = qs('#artists-empty');
    if (!artists.length) { grid.innerHTML = ''; empty.classList.remove('hidden'); }
    else { empty.classList.add('hidden'); renderArtistGrid(grid, artists); }
  } else if (tabId === 'history') {
    const history = await DB.history.getRecent(50);
    renderTrackList(qs('#history-tracks'), history, { emptyMsg: 'No listening history yet.' });
  }
}

async function renderSidebarPlaylists() {
  const container = qs('#sidebar-playlists');
  if (!container) return;
  const playlists = await DB.playlists.getAll();
  container.innerHTML = '';
  playlists.slice(0, 10).forEach(pl => {
    const btn = el('button', { className: 'sidebar-playlist-item' });
    if (pl.tracks[0]?.art) {
      const img = document.createElement('img');
      img.className = 'sidebar-playlist-art';
      img.src = pl.tracks[0].art;
      img.alt = '';
      btn.appendChild(img);
    }
    btn.appendChild(el('span', { className: 'sidebar-playlist-name', html: escHtml(pl.name) }));
    btn.addEventListener('click', () => openPlaylistDetail(pl.id, pl, true));
    container.appendChild(btn);
  });
}

// ── Discover ──────────────────────────────────────────
let _discoverLoaded = false;

async function loadDiscover() {
  if (_discoverLoaded) return;
  _discoverLoaded = true;
  loadTrending();
  loadRecommended();
}

async function loadTrending() {
  const container = qs('#trending-tracks');
  renderSkeletons(container, 6);
  try {
    const tracks = await API.getTrending(20);
    renderTrackList(container, tracks);
  } catch {
    container.innerHTML = '<div class="empty-state"><p>Could not load trending tracks.</p></div>';
  }
}

async function loadRecommended() {
  const container = qs('#recommended-tracks');
  renderSkeletons(container, 5);
  try {
    const history = await DB.history.getRecent(30);
    if (!history.length) {
      container.innerHTML = '<div class="empty-state"><p>Play some music to get personalized recommendations.</p></div>';
      return;
    }
    const tracks = await API.getRecommendedFromHistory(history, 15);
    if (!tracks || !tracks.length) {
      container.innerHTML = '<div class="empty-state"><p>Recommendations based on your history will appear here.</p></div>';
      return;
    }
    renderTrackList(container, tracks);
  } catch {
    container.innerHTML = '<div class="empty-state"><p>Could not load recommendations.</p></div>';
  }
}

// ── Settings ──────────────────────────────────────────
let _appSettings = {
  apiBase: 'https://saavnx.vercel.app',
  theme: 'default',
  accent: '#B69CFF',
  quality: '320kbps',
  crossfade: false,
  crossfadeDuration: 3,
  autoplay: true,
};

export async function loadSettings() {
  const saved = await DB.settings.getAll();
  _appSettings = { ..._appSettings, ...saved };

  qs('#api-url-input').value = _appSettings.apiBase || '';
  applyTheme(_appSettings.theme || 'default');
  applyAccent(_appSettings.accent || '#B69CFF');
  updateQualityUI(_appSettings.quality || '320kbps');

  const cfToggle = qs('#toggle-crossfade');
  if (cfToggle) cfToggle.checked = !!_appSettings.crossfade;
  qs('#crossfade-row')?.classList.toggle('hidden', !_appSettings.crossfade);

  const cfSlider = qs('#crossfade-slider');
  if (cfSlider) {
    cfSlider.value = _appSettings.crossfadeDuration || 3;
    qs('#crossfade-label').textContent = `${cfSlider.value}s`;
  }

  const apToggle = qs('#toggle-autoplay');
  if (apToggle) apToggle.checked = _appSettings.autoplay !== false;
}

function applyTheme(theme) {
  _appSettings.theme = theme;
  document.body.setAttribute('data-theme', theme);
  qsa('#theme-selector .chip').forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'amoled' ? '#000000' : '#090A0D');
}

function applyAccent(color) {
  _appSettings.accent = color;
  document.documentElement.style.setProperty('--accent', color);
  document.documentElement.style.setProperty('--accent-dim', color + '26');
  qsa('#accent-selector .swatch').forEach(b => b.classList.toggle('active', b.dataset.color === color));
}

function updateQualityUI(q) {
  _appSettings.quality = q;
  qsa('#quality-selector .chip').forEach(b => b.classList.toggle('active', b.dataset.quality === q));
}

async function saveSettings(partial) {
  Object.assign(_appSettings, partial);
  for (const [k, v] of Object.entries(partial)) {
    await DB.settings.set(k, v);
  }
}

// ── Mini Player ───────────────────────────────────────
export function initMiniPlayer() {
  qs('#mini-open-full')?.addEventListener('click', openNowPlaying);
  qs('#mini-open-full2')?.addEventListener('click', openNowPlaying);
  qs('#mini-play-pause').addEventListener('click', togglePlay);
  qs('#mini-prev').addEventListener('click', playPrev);
  qs('#mini-next').addEventListener('click', playNext);
}

function updateMiniPlayer(track) {
  if (!track) return;
  const mp = qs('#mini-player');
  mp.classList.remove('hidden');

  const artEl = qs('#mini-art');
  if (artEl.src !== track.art) {
    artEl.src = track.art || '';
    artEl.onerror = () => { artEl.style.display = 'none'; };
    artEl.onload = () => { artEl.style.display = ''; };
  }

  qs('#mini-title').textContent = track.title;
  qs('#mini-artist').textContent = track.artist;
}

function updateMiniPlayerTime(currentTime, duration) {
  if (!duration) return;
  const pct = (currentTime / duration) * 100;
  qs('#mini-progress').style.width = `${pct}%`;
}

function updateMiniPlayState(isPlaying) {
  const icon = qs('#mini-play-icon');
  icon.innerHTML = isPlaying
    ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
    : '<path d="M8 5v14l11-7z"/>';
}

// ── Now Playing ───────────────────────────────────────
let _isSeeking = false;
let _npVisible = false;

function openNowPlaying() {
  const np = qs('#now-playing');
  np.classList.remove('hidden');
  _npVisible = true;

  const track = PlayerState.queue[PlayerState.currentIndex];
  if (track) updateNowPlayingUI(track);
  updateNowPlayingTime(PlayerState.currentTime, PlayerState.duration);
  updateNowPlayingPlayState(PlayerState.isPlaying);
  updateNowPlayingShuffleRepeat();

  // Swipe-down to close
  _initNpGestures(np);
  document.body.style.overflow = 'hidden';
}

function closeNowPlaying() {
  qs('#now-playing').classList.add('hidden');
  _npVisible = false;
  document.body.style.overflow = '';
}

function updateNowPlayingUI(track) {
  if (!track) return;

  const npArt = qs('#np-art');
  const prevSrc = npArt.dataset.src;

  if (prevSrc !== track.art) {
    npArt.classList.add('loading');
    npArt.onload = () => {
      npArt.classList.remove('loading');
      qs('#np-art-fallback').classList.remove('show');
    };
    npArt.onerror = () => {
      npArt.classList.remove('loading');
      qs('#np-art-fallback').classList.add('show');
    };
    npArt.src = track.art || '';
    npArt.dataset.src = track.art || '';

    // Extract colors for ambient BG
    if (track.art) {
      extractArtColors(track.art).then(colors => {
        if (!colors) return;
        const bg = qs('#np-bg');
        bg.style.setProperty('--np-color-1', colors.color1);
        bg.style.setProperty('--np-color-2', colors.color2);
        bg.style.background = colors.color1;
        bg.style.setProperty('--np-color-radial', colors.color2);
      });
    }
  }

  qs('#np-title').textContent = track.title;
  qs('#np-artist').textContent = track.artist;
  qs('#np-header-playlist').textContent = track.albumName || '';

  // Like button
  const isLiked = _likedSet.has(track.id);
  const likeBtn = qs('#btn-np-like');
  likeBtn.classList.toggle('liked', isLiked);
  likeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
  likeBtn.querySelector('svg').style.fill = isLiked ? 'var(--accent)' : 'none';
}

function updateNowPlayingTime(currentTime, duration) {
  if (!_npVisible) return;
  const pct = duration ? (currentTime / duration) * 100 : 0;

  if (!_isSeeking) {
    qs('#np-seek-fill').style.width = `${pct}%`;
    qs('#np-seek-thumb').style.left = `${pct}%`;
  }

  qs('#np-time-current').textContent = formatTime(currentTime);
  qs('#np-time-total').textContent = formatTime(duration);
}

function updateNowPlayingPlayState(isPlaying) {
  if (!_npVisible) return;
  const icon = qs('#np-play-icon');
  icon.innerHTML = isPlaying
    ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
    : '<path d="M8 5v14l11-7z"/>';
}

function updateNowPlayingShuffleRepeat() {
  qs('#btn-np-shuffle')?.classList.toggle('active', PlayerState.shuffle);
  qs('#btn-np-shuffle')?.setAttribute('aria-pressed', PlayerState.shuffle ? 'true' : 'false');

  const repeatBtn = qs('#btn-np-repeat');
  if (repeatBtn) {
    const isActive = PlayerState.repeat !== 'none';
    repeatBtn.classList.toggle('active', isActive);
    repeatBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');

    // Show "1" badge for repeat-one
    const icon = qs('#np-repeat-icon');
    if (PlayerState.repeat === 'one') {
      icon.style.position = 'relative';
      repeatBtn.title = 'Repeat one';
    } else {
      repeatBtn.title = PlayerState.repeat === 'all' ? 'Repeat all' : 'Repeat off';
    }
  }
}

function _initNpGestures(np) {
  let startY = 0, curY = 0, isDragging = false;

  np.addEventListener('touchstart', (e) => {
    // Only start drag from header or artwork
    if (!e.target.closest('.np-header, .np-art-section')) return;
    startY = e.touches[0].clientY;
    isDragging = true;
  }, { passive: true });

  np.addEventListener('touchmove', (e) => {
    if (!isDragging) return;
    curY = e.touches[0].clientY;
    const delta = Math.max(0, curY - startY);
    np.style.transform = `translateY(${delta}px)`;
    np.style.opacity = 1 - (delta / 400);
  }, { passive: true });

  np.addEventListener('touchend', () => {
    if (!isDragging) return;
    isDragging = false;
    const delta = curY - startY;
    if (delta > 100) {
      closeNowPlaying();
    }
    np.style.transform = '';
    np.style.opacity = '';
  });
}

function initNowPlayingSeek() {
  const wrap = qs('#np-seek-wrap');
  if (!wrap) return;

  function getSeekPct(e) {
    const rect = qs('#np-seek-track').getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  wrap.addEventListener('mousedown', (e) => {
    _isSeeking = true;
    wrap.classList.add('seeking');
    const pct = getSeekPct(e) * 100;
    qs('#np-seek-fill').style.width = `${pct}%`;
    qs('#np-seek-thumb').style.left = `${pct}%`;
  });

  document.addEventListener('mousemove', (e) => {
    if (!_isSeeking) return;
    const pct = getSeekPct(e) * 100;
    qs('#np-seek-fill').style.width = `${pct}%`;
    qs('#np-seek-thumb').style.left = `${pct}%`;
  });

  document.addEventListener('mouseup', (e) => {
    if (!_isSeeking) return;
    _isSeeking = false;
    wrap.classList.remove('seeking');
    seek(getSeekPct(e) * 100);
  });

  // Touch
  wrap.addEventListener('touchstart', (e) => {
    _isSeeking = true;
    wrap.classList.add('seeking');
  }, { passive: true });

  wrap.addEventListener('touchmove', (e) => {
    if (!_isSeeking) return;
    const pct = getSeekPct(e) * 100;
    qs('#np-seek-fill').style.width = `${pct}%`;
    qs('#np-seek-thumb').style.left = `${pct}%`;
  }, { passive: true });

  wrap.addEventListener('touchend', (e) => {
    if (!_isSeeking) return;
    _isSeeking = false;
    wrap.classList.remove('seeking');
    const touch = e.changedTouches[0];
    seek(getSeekPct({ clientX: touch.clientX }) * 100);
  });
}

// ── Queue Drawer ──────────────────────────────────────
function openQueue() {
  renderQueueDrawer();
  qs('#queue-drawer').classList.remove('hidden');
}

function closeQueue() {
  qs('#queue-drawer').classList.add('hidden');
}

function renderQueueDrawer() {
  const { queue, currentIndex } = PlayerState;
  const current = queue[currentIndex];
  const upcoming = queue.slice(currentIndex + 1);

  qs('#queue-subtitle').textContent = `${upcoming.length} track${upcoming.length !== 1 ? 's' : ''} up next`;

  // Now playing in queue
  const nowSection = qs('#queue-now-playing');
  nowSection.innerHTML = '';
  if (current) {
    const item = createTrackItem(current, currentIndex, null);
    item.style.borderRadius = '10px';
    item.style.background = 'var(--accent-dim)';
    nowSection.appendChild(item);
  }

  // Upcoming
  const list = qs('#queue-list');
  list.innerHTML = '';
  if (!upcoming.length) {
    list.innerHTML = '<div class="empty-state"><p>No upcoming tracks in queue.</p></div>';
    return;
  }
  upcoming.forEach((track, i) => {
    const realIndex = currentIndex + 1 + i;
    const item = createTrackItem(track, realIndex, null, {
      onPlay: () => { playIndex(realIndex); closeQueue(); },
    });

    const actions = el('div', { style: 'display:flex;align-items:center;gap:2px;flex-shrink:0' });
    if (i > 0) {
      actions.appendChild(el('button', {
        className: 'icon-btn',
        style: 'width:30px;height:30px',
        'aria-label': 'Move up',
        onclick: (e) => { e.stopPropagation(); reorderQueue(realIndex, realIndex - 1); },
      }, [el('svg', { viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', html: '<path d="M18 15l-6-6-6 6"/>' })]));
    }
    actions.appendChild(el('button', {
      className: 'icon-btn',
      style: 'width:30px;height:30px',
      'aria-label': 'Remove from queue',
      onclick: (e) => { e.stopPropagation(); removeFromQueue(realIndex); },
    }, [el('svg', { viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', html: '<path d="M18 6L6 18M6 6l12 12"/>' })]));

    item.appendChild(actions);
    list.appendChild(item);
  });
}

// ── Lyrics Drawer ─────────────────────────────────────
let _lyricsLoaded = false;

async function openLyrics() {
  qs('#lyrics-drawer').classList.remove('hidden');
  const track = PlayerState.queue[PlayerState.currentIndex];
  if (!track) return;

  const info = qs('#lyrics-track-info');
  info.innerHTML = `
    <img class="lyrics-track-art" src="${escHtml(track.art || '')}" alt="" loading="lazy" />
    <div>
      <div class="lyrics-track-title">${escHtml(track.title)}</div>
      <div class="lyrics-track-artist">${escHtml(track.artist)}</div>
    </div>
  `;

  const content = qs('#lyrics-content');
  if (_lyricsLoaded) return;
  _lyricsLoaded = false;

  content.innerHTML = '<div class="lyrics-loading">Loading lyrics...</div>';

  try {
    const result = await API.getLyrics(track.id);
    if (!result?.lyrics) {
      content.innerHTML = '<div class="lyrics-unavailable"><p>Lyrics not available for this track.</p></div>';
      return;
    }

    const lines = result.lyrics.split('\n').filter(l => l.trim());
    content.innerHTML = '';
    lines.forEach(line => {
      const div = el('div', { className: 'lyrics-line', html: escHtml(line) });
      content.appendChild(div);
    });
  } catch {
    content.innerHTML = '<div class="lyrics-unavailable"><p>Could not load lyrics.</p></div>';
  }
}

function closeLyrics() {
  qs('#lyrics-drawer').classList.add('hidden');
  _lyricsLoaded = false;
}

// ── Playlist Modal ────────────────────────────────────
let _pendingPlaylistTrack = null;

async function openAddToPlaylist(track) {
  _pendingPlaylistTrack = track;
  qs('#playlist-modal').classList.remove('hidden');

  const list = qs('#playlist-modal-list');
  list.innerHTML = '';
  const playlists = await DB.playlists.getAll();
  playlists.forEach(pl => {
    const item = el('button', { className: 'modal-playlist-item' });
    const img = document.createElement('img');
    img.className = 'modal-playlist-art';
    img.src = pl.tracks[0]?.art || '';
    img.alt = '';
    item.appendChild(img);
    const info = el('div', { className: 'modal-playlist-info' }, [
      el('div', { className: 'modal-playlist-name', html: escHtml(pl.name) }),
      el('div', { className: 'modal-playlist-count' }, [`${pl.tracks.length} songs`]),
    ]);
    item.appendChild(info);
    item.addEventListener('click', async () => {
      await DB.playlists.addTrack(pl.id, _pendingPlaylistTrack);
      qs('#playlist-modal').classList.add('hidden');
      showToast(`Added to "${pl.name}"`);
      await renderSidebarPlaylists();
    });
    list.appendChild(item);
  });

  if (!playlists.length) {
    list.innerHTML = '<div class="empty-state"><p>No playlists yet. Create one first.</p></div>';
  }
}

function closePlaylistModal() {
  qs('#playlist-modal').classList.add('hidden');
  _pendingPlaylistTrack = null;
}

function openCreatePlaylist(onCreated) {
  qs('#create-playlist-modal').classList.remove('hidden');
  qs('#playlist-name-input').value = '';
  qs('#playlist-desc-input').value = '';
  qs('#playlist-name-input').focus();
  qs('#btn-create-playlist-confirm')._onCreated = onCreated || null;
}

// ── Detail Pages ──────────────────────────────────────
let _detailPrevView = 'home';

async function openAlbumDetail(id, meta = {}) {
  _detailPrevView = _currentView;
  navigateTo('detail');

  const hero = qs('#detail-hero');
  const content = qs('#detail-content');

  // Show skeleton
  hero.innerHTML = `
    <div class="detail-hero-art-wrap">
      <div class="skeleton" style="width:100%;aspect-ratio:1;border-radius:16px"></div>
    </div>
    <div style="padding:16px 0 0">
      <div class="skeleton" style="height:24px;width:60%;border-radius:4px;margin-bottom:10px"></div>
      <div class="skeleton" style="height:16px;width:40%;border-radius:4px"></div>
    </div>
  `;
  content.innerHTML = '';

  try {
    const album = await API.getAlbum(id);
    if (!album) throw new Error('Not found');

    hero.innerHTML = `
      <div class="detail-hero-art-wrap">
        <img class="detail-hero-art" src="${escHtml(album.art)}" alt="${escHtml(album.name)}" loading="lazy" />
      </div>
      <h1 class="detail-hero-title">${escHtml(album.name)}</h1>
      <p class="detail-hero-sub">${escHtml(album.artist)}${album.year ? ` · ${album.year}` : ''}${album.songCount ? ` · ${album.songCount} songs` : ''}</p>
      <div class="detail-hero-actions">
        <button class="play-btn-large" id="btn-album-play">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          Play All
        </button>
        <button class="icon-btn-secondary" id="btn-album-shuffle">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
          Shuffle
        </button>
      </div>
    `;

    // Save album button
    const isSaved = await DB.albums.has(id);
    qs('#btn-detail-save').classList.toggle('active', isSaved);
    qs('#btn-detail-save').onclick = async () => {
      const saved = await DB.albums.has(id);
      if (saved) { await DB.albums.remove(id); showToast('Album removed'); }
      else { await DB.albums.save(normalizeForSave(album)); showToast('Album saved'); }
      qs('#btn-detail-save').classList.toggle('active', !saved);
    };

    const list = el('div', { className: 'track-list', role: 'list' });
    renderTrackListInto(list, album.tracks || []);
    content.appendChild(list);

    qs('#btn-album-play')?.addEventListener('click', () => setQueue(album.tracks, 0));
    qs('#btn-album-shuffle')?.addEventListener('click', () => {
      if (!album.tracks.length) return;
      const shuffled = [...album.tracks].sort(() => Math.random() - 0.5);
      setQueue(shuffled, 0);
    });
  } catch (err) {
    hero.innerHTML = '<div class="empty-state"><p>Could not load album.</p></div>';
  }
}

async function openArtistDetail(id, meta = {}) {
  _detailPrevView = _currentView;
  navigateTo('detail');

  const hero = qs('#detail-hero');
  const content = qs('#detail-content');
  hero.innerHTML = '<div class="empty-state"><p>Loading artist...</p></div>';
  content.innerHTML = '';

  try {
    const artist = await API.getArtist(id);
    if (!artist) throw new Error('Not found');

    // Artist page with banner-style layout
    hero.innerHTML = `
      <div class="detail-hero-art-wrap">
        <img class="detail-hero-art" style="border-radius:50%" src="${escHtml(artist.art)}" alt="${escHtml(artist.name)}" loading="lazy" />
      </div>
      <h1 class="detail-hero-title" style="text-align:center">${escHtml(artist.name)}</h1>
      <div class="detail-hero-actions" style="justify-content:center">
        <button class="play-btn-large" id="btn-artist-play">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          Play Top Songs
        </button>
      </div>
    `;

    // Save artist
    const isSaved = await DB.artists.has(id);
    qs('#btn-detail-save').classList.toggle('active', isSaved);
    qs('#btn-detail-save').onclick = async () => {
      const saved = await DB.artists.has(id);
      if (saved) { await DB.artists.remove(id); showToast('Artist unfollowed'); }
      else { await DB.artists.save({ id, name: artist.name, art: artist.art }); showToast('Artist saved'); }
      qs('#btn-detail-save').classList.toggle('active', !saved);
    };

    if (artist.topSongs?.length) {
      const title = el('h3', { className: 'results-section-title', style: 'margin-bottom:12px' }, ['Popular Songs']);
      const list = el('div', { className: 'track-list', role: 'list' });
      renderTrackListInto(list, artist.topSongs);
      content.append(title, list);

      qs('#btn-artist-play')?.addEventListener('click', () => setQueue(artist.topSongs, 0));
    }

    if (artist.albums?.length) {
      const title = el('h3', { className: 'results-section-title', style: 'margin:20px 0 12px' }, ['Albums']);
      const grid = el('div', { className: 'card-grid' });
      renderCardGrid(grid, artist.albums, 'album');
      content.append(title, grid);
    }
  } catch {
    hero.innerHTML = '<div class="empty-state"><p>Could not load artist.</p></div>';
  }
}

async function openPlaylistDetail(id, meta = {}, isLocal = false) {
  const local = isLocal || String(id).startsWith('pl_');
  _detailPrevView = _currentView;
  navigateTo('detail');

  const hero = qs('#detail-hero');
  const content = qs('#detail-content');
  hero.innerHTML = '<div class="empty-state"><p>Loading playlist...</p></div>';
  content.innerHTML = '';

  try {
    let playlist;
    if (local) {
      playlist = await DB.playlists.get(id);
      if (playlist) playlist.tracks = playlist.tracks || [];
    } else {
      playlist = await API.getPlaylist(id);
    }

    if (!playlist) throw new Error('Not found');

    const totalDur = (playlist.tracks || []).reduce((s, t) => s + (t.duration || 0), 0);

    hero.innerHTML = `
      <div class="detail-hero-art-wrap">
        <img class="detail-hero-art" src="${escHtml(playlist.art || playlist.tracks?.[0]?.art || '')}" alt="${escHtml(playlist.name)}" loading="lazy" />
      </div>
      <h1 class="detail-hero-title">${escHtml(playlist.name)}</h1>
      <p class="detail-hero-sub">${playlist.tracks?.length || 0} songs${totalDur ? ` · ${formatTime(totalDur)}` : ''}</p>
      <div class="detail-hero-actions">
        <button class="play-btn-large" id="btn-pl-play">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          Play All
        </button>
        <button class="icon-btn-secondary" id="btn-pl-shuffle">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
          Shuffle
        </button>
      </div>
    `;

    qs('#btn-detail-save').onclick = local ? async () => {
      if (confirm(`Delete playlist "${playlist.name}"?`)) {
        await DB.playlists.delete(id);
        navigateBack();
        showToast('Playlist deleted');
        renderSidebarPlaylists();
      }
    } : null;

    const list = el('div', { className: 'track-list', role: 'list' });
    renderTrackListInto(list, playlist.tracks || []);
    content.appendChild(list);

    qs('#btn-pl-play')?.addEventListener('click', () => setQueue(playlist.tracks, 0));
    qs('#btn-pl-shuffle')?.addEventListener('click', () => {
      const shuffled = [...(playlist.tracks || [])].sort(() => Math.random() - 0.5);
      setQueue(shuffled, 0);
    });
  } catch {
    hero.innerHTML = '<div class="empty-state"><p>Could not load playlist.</p></div>';
  }
}

function renderTrackListInto(container, tracks) {
  if (!tracks.length) {
    container.appendChild(el('div', { className: 'empty-state' }, [el('p', {}, ['No tracks'])]));
    return;
  }
  tracks.forEach((track, i) => container.appendChild(createTrackItem(track, i, tracks)));
}

function normalizeForSave(item) {
  const { tracks, ...rest } = item;
  return rest;
}

// ── Visualizer ────────────────────────────────────────
let _vizActive = false;
let _vizAnimFrame = null;
let _audioCtx = null;
let _analyser = null;
let _sourceNode = null;

function toggleVisualizer() {
  _vizActive = !_vizActive;
  const canvas = qs('#visualizer-canvas');
  const btn = qs('#btn-np-visualizer');
  btn?.classList.toggle('active', _vizActive);

  if (_vizActive) {
    canvas.classList.remove('hidden');
    startVisualizer();
  } else {
    canvas.classList.add('hidden');
    cancelAnimationFrame(_vizAnimFrame);
  }
}

function startVisualizer() {
  const audio = getAudioElement();
  const canvas = qs('#visualizer-canvas');
  const ctx2d = canvas.getContext('2d');

  if (!_audioCtx) {
    try {
      _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      _analyser = _audioCtx.createAnalyser();
      _analyser.fftSize = 128;
      _sourceNode = _audioCtx.createMediaElementSource(audio);
      _sourceNode.connect(_analyser);
      _analyser.connect(_audioCtx.destination);
    } catch (e) {
      _vizActive = false;
      showToast('Visualizer not supported in this browser');
      return;
    }
  }

  if (_audioCtx.state === 'suspended') _audioCtx.resume();

  const bufferLength = _analyser.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);

  function draw() {
    if (!_vizActive) return;
    _vizAnimFrame = requestAnimationFrame(draw);

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    _analyser.getByteFrequencyData(dataArray);

    ctx2d.clearRect(0, 0, canvas.width, canvas.height);

    const barW = (canvas.width / bufferLength) * 2.5;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

    let x = 0;
    for (let i = 0; i < bufferLength; i++) {
      const barH = (dataArray[i] / 255) * canvas.height * 0.5;
      ctx2d.fillStyle = accent;
      ctx2d.globalAlpha = 0.7;
      ctx2d.fillRect(x, canvas.height - barH, barW - 1, barH);
      x += barW + 1;
    }
  }

  draw();
}

// ── Insights ──────────────────────────────────────────
async function loadInsights() {
  const container = qs('#insights-content');
  container.innerHTML = '<div class="empty-state"><p>Loading insights...</p></div>';

  const [topTracks, topArtists, totalMins] = await Promise.all([
    DB.history.getTopTracks(5),
    DB.history.getTopArtists(5),
    DB.history.getTotalMinutes(),
  ]);

  const likedCount = await DB.liked.count();

  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;

  container.innerHTML = '';

  // Stats grid
  const grid = el('div', { className: 'insights-stat-grid' }, [
    insightCard(hours > 0 ? `${hours}h ${mins}m` : `${totalMins}m`, 'Listening Time'),
    insightCard(String(likedCount), 'Liked Songs'),
    insightCard(String(topArtists.length ? topArtists[0].count : 0), 'Top Artist Plays'),
    insightCard(String(topTracks.length), 'Unique Tracks'),
  ]);
  container.appendChild(grid);

  // Top Tracks
  if (topTracks.length) {
    const maxCount = topTracks[0].playCount;
    container.appendChild(el('p', { className: 'insights-section-title', style: 'margin-top:20px;margin-bottom:12px' }, ['Most Played']));
    topTracks.forEach(t => {
      const row = el('div', { className: 'insights-bar-row' }, [
        el('div', { className: 'insights-bar-label', html: escHtml(t.title) }),
        el('div', { className: 'insights-bar-track' }, [
          el('div', { className: 'insights-bar-fill', style: `width:${(t.playCount/maxCount)*100}%` }),
        ]),
        el('div', { className: 'insights-bar-count' }, [String(t.playCount)]),
      ]);
      container.appendChild(row);
    });
  }

  // Top Artists
  if (topArtists.length) {
    const maxCount = topArtists[0].count;
    container.appendChild(el('p', { className: 'insights-section-title', style: 'margin-top:24px;margin-bottom:12px' }, ['Top Artists']));
    topArtists.forEach(a => {
      const row = el('div', { className: 'insights-bar-row' }, [
        el('div', { className: 'insights-bar-label', html: escHtml(a.artist) }),
        el('div', { className: 'insights-bar-track' }, [
          el('div', { className: 'insights-bar-fill', style: `width:${(a.count/maxCount)*100}%` }),
        ]),
        el('div', { className: 'insights-bar-count' }, [String(a.count)]),
      ]);
      container.appendChild(row);
    });
  }

  if (!topTracks.length && !topArtists.length) {
    container.innerHTML = '<div class="empty-state"><p>Play some music to see your listening insights.</p></div>';
  }
}

function insightCard(value, label) {
  return el('div', { className: 'insights-stat-card' }, [
    el('div', { className: 'insights-stat-value' }, [value]),
    el('div', { className: 'insights-stat-label' }, [label]),
  ]);
}

// ── Player State Listeners ────────────────────────────
export function initPlayerListeners() {
  playerOn('trackChange', (track) => {
    updateMiniPlayer(track);
    if (_npVisible) updateNowPlayingUI(track);
    _lyricsLoaded = false;

    // Update liked status
    DB.liked.has(track.id).then(isLiked => {
      _likedSet[isLiked ? 'add' : 'delete'](track.id);
    });
  });

  playerOn('stateChange', (state) => {
    updateMiniPlayState(state.isPlaying);
    if (_npVisible) {
      updateNowPlayingPlayState(state.isPlaying);
      updateNowPlayingShuffleRepeat();
    }
  });

  playerOn('timeUpdate', ({ currentTime, duration }) => {
    updateMiniPlayerTime(currentTime, duration);
    if (_npVisible) updateNowPlayingTime(currentTime, duration);
  });

  playerOn('queueChange', () => {
    if (qs('#queue-drawer:not(.hidden)')) renderQueueDrawer();
  });

  playerOn('error', (msg) => {
    showToast(msg || 'Playback error');
  });
}

// ── Toggle Like ───────────────────────────────────────
export async function toggleLike(track) {
  if (!track) {
    track = PlayerState.queue[PlayerState.currentIndex];
    if (!track) return;
  }

  const isLiked = await DB.liked.has(track.id);
  if (isLiked) {
    await DB.liked.remove(track.id);
    _likedSet.delete(track.id);
    showToast('Removed from Liked Songs');
  } else {
    await DB.liked.add(track);
    _likedSet.add(track.id);
    showToast('Added to Liked Songs');
  }

  // Update UI
  const likeBtn = qs('#btn-np-like');
  const newLiked = !isLiked;
  likeBtn?.classList.toggle('liked', newLiked);
  likeBtn?.setAttribute('aria-pressed', String(newLiked));
  if (likeBtn) likeBtn.querySelector('svg').style.fill = newLiked ? 'var(--accent)' : 'none';

  updateLikedCountUI(await DB.liked.count());
}

// ── Main Init ─────────────────────────────────────────
export function initUI() {
  // Navigation — both mobile bottom nav and sidebar
  qsa('.nav-btn, .sidebar-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      if (view) navigateTo(view);
    });
  });

  // Header settings shortcut & insights
  qs('#btn-settings-shortcut')?.addEventListener('click', () => navigateTo('settings'));
  qs('#btn-open-insights')?.addEventListener('click', () => navigateTo('insights'));
  qs('#btn-view-insights-settings')?.addEventListener('click', () => navigateTo('insights'));
  qs('#btn-settings-back')?.addEventListener('click', navigateBack);
  qs('#btn-detail-back')?.addEventListener('click', navigateBack);
  qs('#btn-insights-back')?.addEventListener('click', navigateBack);

  // Home
  qs('#btn-refresh-home')?.addEventListener('click', () => { _homeLoaded = false; fetchHomePopular(); });
  qs('#btn-refresh-trending')?.addEventListener('click', () => { _discoverLoaded = false; loadTrending(); });

  // Mood cards
  qsa('.mood-card').forEach(btn => {
    btn.addEventListener('click', () => {
      const query = btn.dataset.query;
      qs('#search-input').value = query;
      navigateTo('search');
      runSearch(query);
    });
  });

  // Genre pills
  qsa('.genre-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      qs('#search-input').value = btn.dataset.query;
      navigateTo('search');
      runSearch(btn.dataset.query);
    });
  });

  // Discover language cards
  qsa('.language-card').forEach(btn => {
    btn.addEventListener('click', () => {
      qs('#search-input').value = btn.dataset.query;
      navigateTo('search');
      runSearch(btn.dataset.query);
    });
  });

  // "See all" buttons
  qsa('[data-view]').forEach(btn => {
    if (btn.classList.contains('text-btn')) {
      btn.addEventListener('click', () => navigateTo(btn.dataset.view));
    }
  });

  // Library tabs
  qsa('.lib-tab').forEach(btn => {
    btn.addEventListener('click', () => loadLibraryTab(btn.dataset.libTab));
  });

  // Library actions
  qs('#btn-new-playlist')?.addEventListener('click', () => openCreatePlaylist(() => loadLibraryTab('playlists')));
  qs('#btn-play-liked')?.addEventListener('click', async () => {
    const liked = await DB.liked.getAll();
    if (liked.length) setQueue(liked, 0);
  });
  qs('#btn-shuffle-liked')?.addEventListener('click', async () => {
    const liked = await DB.liked.getAll();
    if (liked.length) {
      const shuffled = [...liked].sort(() => Math.random() - 0.5);
      setQueue(shuffled, 0);
    }
  });
  qs('#btn-clear-history-lib')?.addEventListener('click', async () => {
    if (confirm('Clear listening history?')) {
      await DB.history.clear();
      loadLibraryTab('history');
    }
  });
  qs('#btn-lib-view-toggle')?.addEventListener('click', () => {
    _libView = _libView === 'list' ? 'grid' : 'list';
  });

  // Now Playing controls
  qs('#btn-np-close')?.addEventListener('click', closeNowPlaying);
  qs('#btn-np-play')?.addEventListener('click', togglePlay);
  qs('#btn-np-prev')?.addEventListener('click', playPrev);
  qs('#btn-np-next')?.addEventListener('click', playNext);
  qs('#btn-np-like')?.addEventListener('click', () => toggleLike());
  qs('#btn-np-shuffle')?.addEventListener('click', () => { toggleShuffle(); updateNowPlayingShuffleRepeat(); });
  qs('#btn-np-repeat')?.addEventListener('click', () => { setRepeat(); updateNowPlayingShuffleRepeat(); });
  qs('#btn-np-queue')?.addEventListener('click', openQueue);
  qs('#btn-np-lyrics')?.addEventListener('click', openLyrics);
  qs('#btn-np-add-playlist')?.addEventListener('click', () => {
    const track = PlayerState.queue[PlayerState.currentIndex];
    if (track) openAddToPlaylist(track);
  });
  qs('#btn-np-visualizer')?.addEventListener('click', toggleVisualizer);
  qs('#btn-np-more')?.addEventListener('click', () => {
    const track = PlayerState.queue[PlayerState.currentIndex];
    if (track) showContextMenu(track, PlayerState.queue, PlayerState.currentIndex);
  });

  initNowPlayingSeek();

  // Queue
  qs('#btn-close-queue')?.addEventListener('click', closeQueue);
  qs('#queue-scrim')?.addEventListener('click', closeQueue);
  qs('#btn-clear-queue')?.addEventListener('click', () => { clearQueue(); closeQueue(); });
  qs('#btn-save-queue-playlist')?.addEventListener('click', () => {
    if (!PlayerState.queue.length) { showToast('Queue is empty'); return; }
    openCreatePlaylist(async (pl) => {
      for (const t of PlayerState.queue) {
        await DB.playlists.addTrack(pl.id, t);
      }
      showToast(`Saved ${PlayerState.queue.length} tracks to "${pl.name}"`);
    });
  });

  // Lyrics
  qs('#btn-close-lyrics')?.addEventListener('click', closeLyrics);
  qs('#lyrics-scrim')?.addEventListener('click', closeLyrics);

  // Playlist modal
  qs('#btn-close-playlist-modal')?.addEventListener('click', closePlaylistModal);
  qs('#playlist-modal-scrim')?.addEventListener('click', closePlaylistModal);
  qs('#btn-create-new-playlist')?.addEventListener('click', () => {
    closePlaylistModal();
    openCreatePlaylist(null);
  });

  // Create playlist modal
  qs('#btn-close-create-modal')?.addEventListener('click', () => qs('#create-playlist-modal').classList.add('hidden'));
  qs('#create-modal-scrim')?.addEventListener('click', () => qs('#create-playlist-modal').classList.add('hidden'));
  qs('#btn-create-playlist-confirm')?.addEventListener('click', async () => {
    const name = qs('#playlist-name-input').value.trim();
    if (!name) { qs('#playlist-name-input').focus(); return; }
    const desc = qs('#playlist-desc-input').value.trim();
    const pl = await DB.playlists.create(name, desc);
    if (_pendingPlaylistTrack) {
      await DB.playlists.addTrack(pl.id, _pendingPlaylistTrack);
      _pendingPlaylistTrack = null;
      showToast(`Added to "${pl.name}"`);
    } else {
      showToast(`Playlist "${pl.name}" created`);
    }
    qs('#create-playlist-modal').classList.add('hidden');
    const cb = qs('#btn-create-playlist-confirm')._onCreated;
    if (cb) cb(pl);
    renderSidebarPlaylists();
  });

  // Context menu
  qs('#context-scrim')?.addEventListener('click', closeContextMenu);
  qs('#ctx-play-next')?.addEventListener('click', () => {
    if (_contextTrack) { playNext_AddTrack(_contextTrack); showToast('Playing next'); }
    closeContextMenu();
  });
  qs('#ctx-add-queue')?.addEventListener('click', () => {
    if (_contextTrack) { addToQueue(_contextTrack); showToast('Added to queue'); }
    closeContextMenu();
  });
  qs('#ctx-like')?.addEventListener('click', async () => {
    if (_contextTrack) await toggleLike(_contextTrack);
    closeContextMenu();
  });
  qs('#ctx-add-playlist')?.addEventListener('click', () => {
    if (_contextTrack) openAddToPlaylist(_contextTrack);
    closeContextMenu();
  });
  qs('#ctx-artist-page')?.addEventListener('click', () => {
    if (_contextTrack?._artistIds?.length) {
      openArtistDetail(_contextTrack._artistIds[0], { name: _contextTrack._artistName });
    }
    closeContextMenu();
  });

  // Settings
  qs('#btn-save-api')?.addEventListener('click', async () => {
    const val = qs('#api-url-input').value.trim();
    if (!val) return;
    await saveSettings({ apiBase: val });
    setApiBase(val);
    _homeLoaded = false;
    _discoverLoaded = false;
    showToast('API endpoint saved');
    qs('#api-status').textContent = 'Testing connection...';
    qs('#api-status').style.color = 'var(--text-muted)';
    const ok = await API.ping();
    qs('#api-status').textContent = ok ? '✓ Connected' : '✗ Could not connect. Check the URL.';
    qs('#api-status').style.color = ok ? 'var(--accent)' : '#ef4444';
  });

  qsa('#theme-selector .chip').forEach(btn => {
    btn.addEventListener('click', () => { applyTheme(btn.dataset.theme); saveSettings({ theme: btn.dataset.theme }); });
  });

  qsa('#accent-selector .swatch').forEach(btn => {
    btn.addEventListener('click', () => { applyAccent(btn.dataset.color); saveSettings({ accent: btn.dataset.color }); });
  });

  qsa('#quality-selector .chip').forEach(btn => {
    btn.addEventListener('click', async () => {
      updateQualityUI(btn.dataset.quality);
      await saveSettings({ quality: btn.dataset.quality });
      setQuality(btn.dataset.quality);
    });
  });

  qs('#toggle-crossfade')?.addEventListener('change', async (e) => {
    const checked = e.target.checked;
    qs('#crossfade-row').classList.toggle('hidden', !checked);
    await saveSettings({ crossfade: checked });
    // Update player
    PlayerState.crossfade = checked;
    PlayerState.crossfadeDuration = parseInt(qs('#crossfade-slider')?.value || 3);
  });

  qs('#crossfade-slider')?.addEventListener('input', async (e) => {
    const val = parseInt(e.target.value);
    qs('#crossfade-label').textContent = `${val}s`;
    await saveSettings({ crossfadeDuration: val });
    PlayerState.crossfadeDuration = val;
  });

  qs('#toggle-autoplay')?.addEventListener('change', async (e) => {
    await saveSettings({ autoplay: e.target.checked });
  });

  // Sleep timer
  qsa('#sleep-timer-selector .chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const mins = parseInt(btn.dataset.minutes);
      qsa('#sleep-timer-selector .chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      setSleepTimer(mins);
      const statusEl = qs('#sleep-timer-status');
      if (mins) {
        statusEl.textContent = `Playback will stop in ${mins} minutes`;
        statusEl.classList.remove('hidden');
      } else {
        statusEl.classList.add('hidden');
      }
    });
  });

  // Data management
  qs('#btn-clear-cache')?.addEventListener('click', async () => {
    clearApiCache();
    showToast('Cache cleared');
  });

  qs('#btn-clear-history-settings')?.addEventListener('click', async () => {
    if (confirm('Clear all listening history?')) {
      await DB.history.clear();
      showToast('History cleared');
    }
  });

  qs('#btn-export-library')?.addEventListener('click', async () => {
    const data = await DB.export();
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulse-library-${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  qs('#btn-reset-app')?.addEventListener('click', async () => {
    if (confirm('Reset all Pulse data? This cannot be undone.')) {
      await DB.clearAll();
      clearQueue();
      showToast('All data reset');
      location.reload();
    }
  });

  // PWA install prompt
  let _deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    _deferredInstall = e;
    qs('#btn-install-pwa')?.classList.remove('hidden');
  });

  qs('#btn-install-pwa')?.addEventListener('click', async () => {
    if (_deferredInstall) {
      _deferredInstall.prompt();
      await _deferredInstall.userChoice;
      _deferredInstall = null;
      qs('#btn-install-pwa')?.classList.add('hidden');
    }
  });

  initSearch();
  initMiniPlayer();
  initPlayerListeners();
}
