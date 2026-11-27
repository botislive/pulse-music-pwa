/**
 * app.js — Main application entry point for Pulse
 * Orchestrates initialization of all modules
 */

import { openDB, DB } from './db.js';
import { API, setApiBase, setQuality } from './api.js';
import { restoreQueueState, PlayerState } from './player.js';
import { initUI, loadSettings, navigateTo, showToast } from './ui.js';

async function init() {
  // 1. Open IndexedDB
  try {
    await openDB();
  } catch (err) {
    console.warn('IndexedDB unavailable, falling back to localStorage:', err);
  }

  // 2. Load & apply persisted settings
  await loadSettings();

  // 3. Configure API from saved settings
  const apiBase = await DB.settings.get('apiBase', 'https://saavnx.vercel.app');
  const quality = await DB.settings.get('quality', '320kbps');
  const crossfade = await DB.settings.get('crossfade', false);
  const crossfadeDuration = await DB.settings.get('crossfadeDuration', 3);
  const autoplay = await DB.settings.get('autoplay', true);

  setApiBase(apiBase);
  setQuality(quality);
  PlayerState.crossfade = crossfade;
  PlayerState.crossfadeDuration = crossfadeDuration;

  // 4. Initialize all UI bindings
  initUI();

  // 5. Restore queue state from last session
  await restoreQueueState();

  // 6. Trigger initial home load
  navigateTo('home', false);

  // 7. Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(err => {
      console.warn('Service Worker registration failed:', err);
    });
  }

  // 8. Liked songs set bootstrap (populate the in-memory set before first render)
  const liked = await DB.liked.getAll();
  // The UI module maintains _likedSet internally; it will refresh on each library load

  console.log('[Pulse] Initialized — Feel every frequency.');
}

// Start
init().catch(err => {
  console.error('[Pulse] Failed to initialize:', err);
  document.body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:16px;font-family:system-ui;color:#9296A1;background:#090A0D;padding:24px;text-align:center">
      <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="#B69CFF" stroke-width="1.5">
        <path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>
      </svg>
      <h2 style="color:#F5F5F7;font-size:1.3rem;margin:0">Pulse failed to start</h2>
      <p style="margin:0;font-size:0.9rem">Try refreshing the page or clearing browser data.</p>
      <button onclick="location.reload()" style="background:#B69CFF;color:#000;border:none;padding:10px 24px;border-radius:999px;font-weight:700;cursor:pointer;font-size:0.9rem;margin-top:8px">Refresh</button>
    </div>
  `;
});
