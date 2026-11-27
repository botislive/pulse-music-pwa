/**
 * player.js — Centralized Audio Playback Engine for Pulse
 * Single source of truth for all playback state.
 */

import { DB } from './db.js';
import { API, normalizeTrack } from './api.js';

// ── Playback State ────────────────────────────────────
export const PlayerState = {
  queue: [],
  currentIndex: -1,
  shuffle: false,
  repeat: 'none', // 'none' | 'all' | 'one'
  volume: 1,
  playbackRate: 1,
  isPlaying: false,
  isLoading: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  error: null,
  crossfade: false,
  crossfadeDuration: 3,
  sleepTimerEnd: null,
  sleepTimerFading: false,
  // Shuffle history to avoid repeats
  _shuffleHistory: [],
  _shufflePool: [],
};

// ── Audio Elements ────────────────────────────────────
const audio = document.getElementById('audio-player');
const audioCF = document.getElementById('audio-crossfade'); // crossfade element
let _crossfadeTimer = null;
let _sleepTimer = null;

// ── Event Listeners ───────────────────────────────────
const _listeners = {};

export function on(event, cb) {
  if (!_listeners[event]) _listeners[event] = [];
  _listeners[event].push(cb);
  return () => off(event, cb);
}

export function off(event, cb) {
  if (_listeners[event]) _listeners[event] = _listeners[event].filter(f => f !== cb);
}

function emit(event, data) {
  (_listeners[event] || []).forEach(cb => cb(data));
}

// ── Core Playback ─────────────────────────────────────
export async function playIndex(index, fromQueue = null) {
  const queue = fromQueue || PlayerState.queue;
  if (index < 0 || index >= queue.length) return;

  PlayerState.currentIndex = index;
  if (fromQueue) PlayerState.queue = queue;

  const track = PlayerState.queue[index];
  if (!track) return;

  PlayerState.error = null;
  PlayerState.isLoading = true;
  emit('stateChange', { ...PlayerState });

  // Try to get a fresh stream URL if the stored one looks expired/empty
  let streamUrl = track.streamUrl;
  if (!streamUrl) {
    try {
      const fresh = await API.getSongDetails(track.id);
      if (fresh?.streamUrl) {
        streamUrl = fresh.streamUrl;
        PlayerState.queue[index] = { ...track, streamUrl };
      }
    } catch (_) {}
  }

  if (!streamUrl) {
    PlayerState.error = 'Stream unavailable for this track.';
    PlayerState.isLoading = false;
    emit('stateChange', { ...PlayerState });
    emit('error', PlayerState.error);
    playNext(); // Skip to next
    return;
  }

  // Crossfade out current
  if (PlayerState.crossfade && !audio.paused && audio.currentTime > 0) {
    _startCrossfade(streamUrl);
  } else {
    audio.src = streamUrl;
    audio.volume = PlayerState.volume;
    audio.playbackRate = PlayerState.playbackRate;
    try {
      await audio.play();
    } catch (err) {
      PlayerState.error = 'Playback blocked. Tap play to resume.';
      PlayerState.isLoading = false;
      emit('stateChange', { ...PlayerState });
      return;
    }
  }

  // Record history
  DB.history.add({ ...track, streamUrl: undefined });

  // Update MediaSession
  _updateMediaSession(track);

  PlayerState.isLoading = false;
  emit('trackChange', track);
  emit('stateChange', { ...PlayerState });
  saveQueueState();
}

function _startCrossfade(newSrc) {
  const dur = PlayerState.crossfadeDuration * 1000;
  audioCF.src = newSrc;
  audioCF.volume = 0;
  audioCF.play().catch(() => {});

  const steps = 20;
  const step = dur / steps;
  let i = 0;
  clearInterval(_crossfadeTimer);
  _crossfadeTimer = setInterval(() => {
    i++;
    const t = i / steps;
    audio.volume = Math.max(0, PlayerState.volume * (1 - t));
    audioCF.volume = Math.min(PlayerState.volume, PlayerState.volume * t);
    if (i >= steps) {
      clearInterval(_crossfadeTimer);
      audio.pause();
      // Swap: set audio src to what CF was playing
      audio.src = audioCF.src;
      audio.currentTime = audioCF.currentTime;
      audio.volume = PlayerState.volume;
      audio.play().catch(() => {});
      audioCF.pause();
      audioCF.src = '';
    }
  }, step);
}

export function togglePlay() {
  if (!audio.src && PlayerState.queue.length > 0) {
    playIndex(Math.max(0, PlayerState.currentIndex));
    return;
  }
  if (audio.paused) {
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}

export function playNext() {
  if (!PlayerState.queue.length) return;
  if (PlayerState.repeat === 'one') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }

  if (PlayerState.shuffle) {
    const pool = PlayerState._shufflePool.length
      ? PlayerState._shufflePool
      : PlayerState.queue.map((_, i) => i).filter(i => i !== PlayerState.currentIndex);

    if (!pool.length) {
      if (PlayerState.repeat === 'all') {
        PlayerState._shufflePool = PlayerState.queue.map((_, i) => i);
        playNext();
      }
      return;
    }

    const randIdx = Math.floor(Math.random() * pool.length);
    const nextIdx = pool[randIdx];
    PlayerState._shufflePool = pool.filter((_, i) => i !== randIdx);
    playIndex(nextIdx);
  } else {
    const next = PlayerState.currentIndex + 1;
    if (next < PlayerState.queue.length) {
      playIndex(next);
    } else if (PlayerState.repeat === 'all') {
      playIndex(0);
    }
  }
}

export function playPrev() {
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  const prev = PlayerState.currentIndex - 1;
  if (prev >= 0) {
    playIndex(prev);
  } else if (PlayerState.repeat === 'all') {
    playIndex(PlayerState.queue.length - 1);
  } else {
    audio.currentTime = 0;
  }
}

export function seek(pct) {
  if (!audio.duration) return;
  audio.currentTime = (pct / 100) * audio.duration;
}

export function seekTo(seconds) {
  if (!audio.duration) return;
  audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
}

export function setVolume(v) {
  PlayerState.volume = Math.max(0, Math.min(1, v));
  audio.volume = PlayerState.volume;
}

export function setRepeat(mode) {
  // 'none' → 'all' → 'one' → 'none'
  const modes = ['none', 'all', 'one'];
  PlayerState.repeat = mode || modes[(modes.indexOf(PlayerState.repeat) + 1) % modes.length];
  emit('stateChange', { ...PlayerState });
  saveQueueState();
}

export function toggleShuffle() {
  PlayerState.shuffle = !PlayerState.shuffle;
  if (PlayerState.shuffle) {
    PlayerState._shufflePool = PlayerState.queue.map((_, i) => i).filter(i => i !== PlayerState.currentIndex);
  }
  emit('stateChange', { ...PlayerState });
  saveQueueState();
}

// ── Queue Management ──────────────────────────────────
export function setQueue(tracks, startIndex = 0) {
  PlayerState.queue = [...tracks];
  PlayerState._shufflePool = tracks.map((_, i) => i).filter(i => i !== startIndex);
  playIndex(startIndex);
}

export function addToQueue(track) {
  PlayerState.queue.push(track);
  emit('queueChange', [...PlayerState.queue]);
  saveQueueState();
}

export function playNext_AddTrack(track) {
  const insertAt = PlayerState.currentIndex + 1;
  PlayerState.queue.splice(insertAt, 0, track);
  emit('queueChange', [...PlayerState.queue]);
  saveQueueState();
}

export function removeFromQueue(index) {
  if (index === PlayerState.currentIndex) return; // Don't remove currently playing
  PlayerState.queue.splice(index, 1);
  if (index < PlayerState.currentIndex) PlayerState.currentIndex--;
  emit('queueChange', [...PlayerState.queue]);
  saveQueueState();
}

export function clearQueue() {
  audio.pause();
  audio.src = '';
  PlayerState.queue = [];
  PlayerState.currentIndex = -1;
  PlayerState.isPlaying = false;
  emit('stateChange', { ...PlayerState });
  emit('queueChange', []);
  saveQueueState();
}

export function reorderQueue(fromIndex, toIndex) {
  if (fromIndex === toIndex) return;
  const q = [...PlayerState.queue];
  const [item] = q.splice(fromIndex, 1);
  q.splice(toIndex, 0, item);

  // Track current index through reorder
  let ci = PlayerState.currentIndex;
  if (fromIndex === ci) ci = toIndex;
  else if (fromIndex < ci && toIndex >= ci) ci--;
  else if (fromIndex > ci && toIndex <= ci) ci++;

  PlayerState.queue = q;
  PlayerState.currentIndex = ci;
  emit('queueChange', [...PlayerState.queue]);
  saveQueueState();
}

export function getCurrentTrack() {
  return PlayerState.queue[PlayerState.currentIndex] || null;
}

// ── Sleep Timer ───────────────────────────────────────
export function setSleepTimer(minutes) {
  clearTimeout(_sleepTimer);
  PlayerState.sleepTimerEnd = null;
  PlayerState.sleepTimerFading = false;

  if (!minutes) {
    emit('stateChange', { ...PlayerState });
    return;
  }

  PlayerState.sleepTimerEnd = Date.now() + minutes * 60 * 1000;
  emit('stateChange', { ...PlayerState });

  _sleepTimer = setTimeout(() => {
    // Fade out over 10s
    PlayerState.sleepTimerFading = true;
    const startVol = audio.volume;
    const fadeSteps = 50;
    let step = 0;
    const fadeInterval = setInterval(() => {
      step++;
      audio.volume = Math.max(0, startVol * (1 - step / fadeSteps));
      if (step >= fadeSteps) {
        clearInterval(fadeInterval);
        audio.pause();
        audio.volume = startVol;
        PlayerState.sleepTimerEnd = null;
        PlayerState.sleepTimerFading = false;
        emit('stateChange', { ...PlayerState });
      }
    }, 200);
  }, minutes * 60 * 1000);
}

// ── Audio Events ──────────────────────────────────────
audio.addEventListener('play', () => {
  PlayerState.isPlaying = true;
  PlayerState.isBuffering = false;
  emit('stateChange', { ...PlayerState });
  emit('play', null);
});

audio.addEventListener('pause', () => {
  PlayerState.isPlaying = false;
  emit('stateChange', { ...PlayerState });
  emit('pause', null);
});

audio.addEventListener('waiting', () => {
  PlayerState.isBuffering = true;
  emit('stateChange', { ...PlayerState });
});

audio.addEventListener('canplay', () => {
  PlayerState.isBuffering = false;
  emit('stateChange', { ...PlayerState });
});

audio.addEventListener('timeupdate', () => {
  PlayerState.currentTime = audio.currentTime;
  PlayerState.duration = audio.duration || 0;
  emit('timeUpdate', { currentTime: audio.currentTime, duration: audio.duration || 0 });

  // Crossfade preload: if near end, preload next
  if (PlayerState.crossfade && audio.duration > 0) {
    const remaining = audio.duration - audio.currentTime;
    if (remaining <= PlayerState.crossfadeDuration + 0.5 && remaining > PlayerState.crossfadeDuration - 0.5) {
      const next = PlayerState.shuffle
        ? PlayerState._shufflePool[0]
        : (PlayerState.currentIndex + 1 < PlayerState.queue.length ? PlayerState.currentIndex + 1 : -1);
      if (next >= 0 && PlayerState.queue[next]?.streamUrl) {
        // Preload for crossfade
      }
    }
  }
});

audio.addEventListener('ended', () => {
  if (PlayerState.repeat === 'one') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
  } else {
    playNext();
  }
});

audio.addEventListener('error', (e) => {
  PlayerState.error = 'Failed to load audio stream.';
  PlayerState.isLoading = false;
  PlayerState.isBuffering = false;
  emit('stateChange', { ...PlayerState });
  emit('error', PlayerState.error);
  // Auto-skip on error after 2s
  setTimeout(() => {
    if (PlayerState.error) playNext();
  }, 2000);
});

audio.addEventListener('loadstart', () => {
  PlayerState.isLoading = true;
  emit('stateChange', { ...PlayerState });
});

audio.addEventListener('loadeddata', () => {
  PlayerState.isLoading = false;
  PlayerState.duration = audio.duration || 0;
  emit('stateChange', { ...PlayerState });
});

// ── MediaSession API ──────────────────────────────────
function _updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.albumName || '',
    artwork: track.art
      ? [
          { src: track.art.replace('500x500', '96x96'), sizes: '96x96', type: 'image/jpeg' },
          { src: track.art.replace('500x500', '192x192'), sizes: '192x192', type: 'image/jpeg' },
          { src: track.art, sizes: '512x512', type: 'image/jpeg' },
        ]
      : [],
  });

  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', playPrev);
  navigator.mediaSession.setActionHandler('nexttrack', playNext);
  navigator.mediaSession.setActionHandler('seekto', (details) => {
    if (details.seekTime !== undefined) audio.currentTime = details.seekTime;
  });
  navigator.mediaSession.setActionHandler('seekforward', () => { audio.currentTime += 10; });
  navigator.mediaSession.setActionHandler('seekbackward', () => { audio.currentTime -= 10; });
}

// ── State Persistence ─────────────────────────────────
let _saveTimer = null;

function saveQueueState() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(async () => {
    try {
      await DB.settings.set('queue', PlayerState.queue.slice(0, 50).map(t => ({ ...t, streamUrl: undefined })));
      await DB.settings.set('currentIndex', PlayerState.currentIndex);
      await DB.settings.set('shuffle', PlayerState.shuffle);
      await DB.settings.set('repeat', PlayerState.repeat);
      await DB.settings.set('volume', PlayerState.volume);
    } catch (_) {}
  }, 1000);
}

export async function restoreQueueState() {
  try {
    const [queue, index, shuffle, repeat, volume] = await Promise.all([
      DB.settings.get('queue', []),
      DB.settings.get('currentIndex', -1),
      DB.settings.get('shuffle', false),
      DB.settings.get('repeat', 'none'),
      DB.settings.get('volume', 1),
    ]);

    if (Array.isArray(queue) && queue.length > 0) {
      PlayerState.queue = queue;
      PlayerState.currentIndex = Math.min(index, queue.length - 1);
      PlayerState.shuffle = shuffle;
      PlayerState.repeat = repeat;
      PlayerState.volume = volume;
      audio.volume = volume;

      // Don't autoplay on restore — just pre-populate state
      const track = queue[PlayerState.currentIndex];
      if (track) {
        emit('trackChange', track);
        emit('stateChange', { ...PlayerState });
      }
    }
  } catch (_) {}
}

export function getAudioElement() { return audio; }

// ── Keyboard Shortcuts ────────────────────────────────
document.addEventListener('keydown', (e) => {
  // Don't intercept if typing in an input
  if (e.target.matches('input, textarea, [contenteditable]')) return;

  switch (e.code) {
    case 'Space':
      e.preventDefault();
      togglePlay();
      break;
    case 'ArrowRight':
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); playNext(); }
      else if (audio.duration) { e.preventDefault(); audio.currentTime = Math.min(audio.duration, audio.currentTime + 10); }
      break;
    case 'ArrowLeft':
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); playPrev(); }
      else if (audio.duration) { e.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - 10); }
      break;
    case 'ArrowUp':
      e.preventDefault();
      setVolume(PlayerState.volume + 0.1);
      break;
    case 'ArrowDown':
      e.preventDefault();
      setVolume(PlayerState.volume - 0.1);
      break;
  }
});
