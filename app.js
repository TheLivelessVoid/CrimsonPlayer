(function () {
  'use strict';

  const SUPABASE_URL = 'https://avsjzmuauvemoyhqbvya.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_goQKo_cabKDbLpNw5TEREQ_WQoZj9gF';
  const AUTH_STORAGE_KEY = 'crimson_web_auth';
  const HOST_OVERRIDE_KEY = 'crimson_web_host_override';
  const LIBRARY_CACHE_KEY = 'crimson_web_library_cache';
  const LIBRARY_UPDATED_AT_KEY = 'crimson_web_library_updated_at';

  // Storage wrapper: a blocked or full localStorage must never stop the app from starting.
  const memStore = new Map();
  const store = {
    get(key) {
      try {
        const v = localStorage.getItem(key);
        if (v !== null) return v;
      } catch {}
      return memStore.has(key) ? memStore.get(key) : null;
    },
    set(key, value) {
      const v = String(value);
      memStore.set(key, v);
      try { localStorage.setItem(key, v); } catch {}
    },
    remove(key) {
      memStore.delete(key);
      try { localStorage.removeItem(key); } catch {}
    }
  };

  let authSession = null;
  let remoteHostUrl = '';
  let originHostAvailable = false;
  let playbackTarget = 'device'; // 'device' | 'pc'
  const EMPTY_STATS = () => ({ totalSeconds: 0, byMonth: {}, playsByMonth: {}, trackDays: {}, byHour: {} });
  const EMPTY_LIBRARY = () => ({ tracks: [], playlists: [], playlistFolders: [], favorites: [], recentlyPlayed: [], settings: {}, artistProfiles: {}, stats: EMPTY_STATS(), radioStations: [], scanFolders: [], theme: 'crimson', session: {} });
  let library = EMPTY_LIBRARY();
  let pendingResume = null;
  let trackIndex = new Map();
  let streamRetryCount = 0;
  let currentView = { type: 'home' };
  let navHistory = [{ type: 'home' }];
  let navIdx = 0;

  let sidebarQuery = '';
  let sidebarFilter = 'all';
  let playlistSearch = '';
  let topSearch = '';
  let groupRemixes = true;
  const expandedRemixes = new Set();

  let visibleTracks = [];
  let queue = [];
  let baseQueue = [];
  let queueIndex = -1;
  let currentTrackId = null;
  let isPlaying = false;
  let isShuffle = false;
  let repeatMode = 'off'; // 'off' | 'all' | 'one'
  try {
    isShuffle = store.get('crimson_web_shuffle') === '1';
    const savedRepeat = store.get('crimson_web_repeat');
    if (['off', 'all', 'one'].includes(savedRepeat)) repeatMode = savedRepeat;
  } catch {}
  let volume = 1;
  try { const sv = Number(store.get('crimson_web_volume')); if (isFinite(sv) && sv >= 0 && sv <= 1) volume = sv; } catch {}
  let isMuted = store.get('crimson_web_muted') === '1';
  let isSeeking = false;
  let playbackRate = 1.0;
  let preservePitch = true;
  let fsTab = 'cover';
  let activeLyrics = null;
  let activeLyricIdx = -1;
  let syncPushTimer = null;

  // DSP / visual state
  let chameleonEnabled = store.get('crimson_web_chameleon') === '1';
  let dspBypass = store.get('crimson_web_dsp_bypass') === '1';
  let dspProfile = store.get('crimson_web_dsp_profile') || 'clean';
  let dspReverbWet = Number(store.get('crimson_web_dsp_reverb') || 0);
  let dspSpatial = store.get('crimson_web_dsp_spatial') === '1';
  let eqBands = [0,0,0,0,0,0];
  try { eqBands = JSON.parse(store.get('crimson_web_eq') || 'null') || eqBands; } catch {}

  let audioCtx = null, audioSource = null, dspGraph = null, dspAnalyse = null;
  let beatBopRaf = 0;

  // Phones get performance mode by default: a simple audio path and no heavy visuals.
  const IS_PHONE = (() => {
    try {
      if (navigator.connection && navigator.connection.saveData) return true;
      if (Number(navigator.deviceMemory) && Number(navigator.deviceMemory) <= 4) return true;
      return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 900;
    } catch { return false; }
  })();
  let perfMode = 'auto'; // 'auto' | 'on' | 'off'
  try { const pm = store.get('crimson_web_perf_mode'); if (pm === 'on' || pm === 'off' || pm === 'auto') perfMode = pm; } catch {}
  let perfLite = perfMode === 'on' || (perfMode === 'auto' && IS_PHONE);
  let currentTheme = store.get('crimson_web_theme') || 'crimson';
  let canvasVisible = store.get('crimson_web_canvas') !== '0';
  let sortBy = store.get('crimson_web_sort') || 'default';
  const APPEARANCE_DEFAULTS = { uiTheme: 'crimson', customAccent: '', sidebar: 'normal', artwork: 'medium', density: 'cozy', titleSize: 70, playerStyle: 'default', coverDblClick: 'favorite', bopEnabled: true, bopIntensity: 40, reducedMotion: false };
  let appearance = Object.assign({}, APPEARANCE_DEFAULTS);
  try { appearance = Object.assign(appearance, JSON.parse(store.get('crimson_web_appearance') || 'null') || {}); } catch {}
  let activePrefetch = null;
  let canvasUnlockedFor = '';
  let sleepTimerId = null;
  let sleepTimerEndsAt = 0;
  const THEME_COLORS = { crimson: [225, 29, 72], emerald: [16, 185, 129], ocean: [59, 130, 246], violet: [139, 92, 246], amber: [245, 158, 11], rose: [244, 63, 94], mono: [156, 163, 175] };
  const EQ_PRESETS = { flat: [0,0,0,0,0,0], bass: [6,4,1,0,0,1], vocal: [0,0,3,5,2,0], rock: [4,2,-1,2,4,5], pop: [-1,2,4,4,1,-1] };

  const audio = document.getElementById('audio') || document.createElement('audio');

    function loadCachedLibrary() {
    try {
      const raw = store.get(LIBRARY_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return Object.assign({}, parsed, {
        tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
        playlistFolders: Array.isArray(parsed.playlistFolders) ? parsed.playlistFolders : [],
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        recentlyPlayed: Array.isArray(parsed.recentlyPlayed) ? parsed.recentlyPlayed : [],
        settings: parsed.settings || {},
        artistProfiles: parsed.artistProfiles || {},
        stats: parsed.stats && typeof parsed.stats === 'object' ? parsed.stats : EMPTY_STATS(),
        radioStations: Array.isArray(parsed.radioStations) ? parsed.radioStations : [],
        scanFolders: Array.isArray(parsed.scanFolders) ? parsed.scanFolders : [],
        theme: typeof parsed.theme === 'string' && parsed.theme ? parsed.theme : 'crimson',
        session: parsed.session && typeof parsed.session === 'object' ? parsed.session : {}
      });
    } catch {
      return null;
    }
  }

  function saveCachedLibrary(lib, updatedAt) {
    try {
      if (lib) {
        store.set(LIBRARY_CACHE_KEY, JSON.stringify(lib));
        if (updatedAt) store.set(LIBRARY_UPDATED_AT_KEY, String(updatedAt));
      }
    } catch {}
  }

function safeOn(idOrEl, evt, fn) {
    try {
      const el = typeof idOrEl === 'string' ? document.getElementById(idOrEl) : idOrEl;
      if (el) el.addEventListener(evt, fn);
      return el;
    } catch (err) {
      console.warn('safeOn failed:', evt, err);
      return null;
    }
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatTime(sec) {
    if (!sec || !isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  // Ignores case and accents, and matches every word in any order.
  function foldText(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  function matchesQuery(t, query) {
    const hay = foldText(`${t.title || ''} ${t.artist || ''} ${t.album || ''}`);
    return foldText(query).split(/\s+/).every((word) => hay.includes(word));
  }

  function generateGradient(seed) {
    let h = 0;
    const str = String(seed || 'crimson');
    for (let i = 0; i < str.length; i++) h = str.charCodeAt(i) + ((h << 5) - h);
    const h1 = Math.abs(h) % 360;
    return `linear-gradient(135deg, hsl(${h1}, 62%, 38%), hsl(${(h1 + 55) % 360}, 62%, 22%))`;
  }

  function rebuildTrackIndex() {
    trackIndex = new Map();
    (library.tracks || []).forEach((t) => { if (t && t.id) trackIndex.set(t.id, t); });
  }

  function getTrack(id) {
    return trackIndex.get(id) || null;
  }

  /* ---------- Cloud mode ----------
     On GitHub Pages the songs, covers and Canvas files come from a private Supabase
     bucket. When the PC serves this page, everything works as before. */
  const CLOUD = location.hostname.endsWith('.github.io');
  const MEDIA_BUCKET = 'media';
  const LINK_SECONDS = 7 * 24 * 3600;
  const CLOUD_LINKS_KEY = 'crimson_web_cloud_links';
  const NOT_UPLOADED = 'This song is not in the cloud yet. Run the upload script on your PC.';
  const PLAY_FAILED = CLOUD ? 'Playback failed. Try Sync Library Now.' : 'Stream playback failed — check PC tunnel connection';
  const noCloudFile = new Set();
  let cloudLinks = { at: 0, uid: '', urls: {} };
  try { cloudLinks = JSON.parse(store.get(CLOUD_LINKS_KEY)) || cloudLinks; } catch {}
  let linkJob = null;

  // Must match the names used by scripts/upload-cloud.js.
  const cloudName = (id) => String(id).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const fileIdOf = (t) => (t.isRemix && getTrack(t.remixOf)?.id) || t.id;
  const canvasIdOf = (t) => (t.isRemix && getTrack(t.remixOf)?.canvas === t.canvas ? t.remixOf : t.id);

  function cloudUrl(kind, id) {
    const uid = authSession?.user?.id;
    if (!uid || cloudLinks.uid !== uid) return '';
    return cloudLinks.urls[`${uid}/${kind}/${cloudName(id)}`] || '';
  }

  // Temporary links are made in batches and kept, so song and cover lookups stay instant.
  async function refreshCloudLinks(force = false) {
    if (!CLOUD || !authSession) return;
    if (linkJob) return linkJob;
    linkJob = (async () => {
      if (!(await ensureValidToken())) return;
      const uid = authSession.user.id;
      const stale = force || cloudLinks.uid !== uid || Date.now() - cloudLinks.at > (LINK_SECONDS - 86400) * 1000;
      if (stale) noCloudFile.clear();
      const keys = new Set();
      const want = (kind, id) => {
        const key = `${uid}/${kind}/${cloudName(id)}`;
        if (stale || (!cloudLinks.urls[key] && !noCloudFile.has(key))) keys.add(key);
      };
      (library.tracks || []).forEach((t) => {
        if (!t || !t.id) return;
        want('tracks', fileIdOf(t));
        want('covers', fileIdOf(t));
        if (t.canvas) want('canvas', canvasIdOf(t));
      });
      (library.playlists || []).forEach((p) => { if (p && p.id) want('playlist-covers', p.id); });
      const ap = library.artistProfiles || {};
      Object.keys(ap).forEach((key) => {
        const prof = ap[key];
        if (prof && prof.pfp && !/^(https?:|data:image)/i.test(prof.pfp)) want('artist-pfps', key);
      });
      const paths = [...keys];
      if (!paths.length) return;
      const urls = stale ? {} : { ...cloudLinks.urls };
      let added = 0;
      for (let i = 0; i < paths.length; i += 500) {
        const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${MEDIA_BUCKET}`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ expiresIn: LINK_SECONDS, paths: paths.slice(i, i + 500) })
        });
        if (!res.ok) throw new Error('Could not open cloud files (' + res.status + ')');
        (await res.json()).forEach((row) => {
          if (row.signedURL) { urls[row.path] = encodeURI(`${SUPABASE_URL}/storage/v1${row.signedURL}`); added++; }
          else noCloudFile.add(row.path);
        });
      }
      // Signed out or switched account while waiting.
      if (authSession?.user?.id !== uid) return;
      cloudLinks = { at: stale ? Date.now() : cloudLinks.at, uid, urls };
      store.set(CLOUD_LINKS_KEY, JSON.stringify(cloudLinks));
      if (added) { renderSidebar(); renderMain(); renderNowPlaying(); updatePlayerUI(); }
    })().catch((e) => console.warn('Cloud links:', e)).finally(() => { linkJob = null; });
    return linkJob;
  }

  function getActiveHost() {
    // The current origin is always tried first; if it serves the CrimsonPlayer Web API, use it.
    if (originHostAvailable) return window.location.origin.replace(/\/+$/, '');
    const manual = store.get(HOST_OVERRIDE_KEY) || '';
    const host = (manual || remoteHostUrl || '').trim().replace(/\/+$/, '');
    if (host) return host;
    if (/^https?:/.test(location.origin) && !location.hostname.endsWith('github.io')) {
      return location.origin;
    }
    return '';
  }

  function streamTokenQuery() {
    const tok = authSession && authSession.access_token ? authSession.access_token : '';
    return tok ? '?token=' + encodeURIComponent(tok) : '';
  }

  function trackStreamUrl(trackId) {
    const t = getTrack(trackId), file = (t?.isRemix && getTrack(t.remixOf)?.id) || trackId;
    if (CLOUD) return cloudUrl('tracks', file);
    const host = getActiveHost();
    if (!host) return '';
    return `${host}/stream/track/${encodeURIComponent(file)}${streamTokenQuery()}`;
  }

  function withAssetVersion(url, version) {
    if (!url) return '';
    const v = assetVersion(version);
    return v ? url + (url.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(v) : url;
  }

  function getCoverUrl(item, type = 'track') {
    if (!item) return '';
    if (type === 'track' && item.isRemix) item = getTrack(item.remixOf) || item;
    if (item.cover && /^data:image\/|^https:\/\//i.test(item.cover)) return item.cover;
    if (CLOUD) {
      if (!item.id) return '';
      return withAssetVersion(cloudUrl(type === 'playlist' ? 'playlist-covers' : 'covers', item.id), item.cover);
    }
    const hostBaseUrl = getActiveHost();
    if (!hostBaseUrl) return '';
    const accessToken = authSession && authSession.access_token ? authSession.access_token : '';
    if (item.cover && item.cover.charAt(0) === '/') {
      return withAssetVersion(`${hostBaseUrl}${item.cover}${item.cover.includes('?') ? '&' : '?'}token=${encodeURIComponent(accessToken)}`, item.cover);
    }
    if (!item.id) return '';
    return withAssetVersion(`${hostBaseUrl}/cover/${encodeURIComponent(item.id)}?type=${encodeURIComponent(type)}&token=${encodeURIComponent(accessToken)}`, item.cover);
  }

  function trackCoverUrl(track) { return getCoverUrl(track, 'track'); }

  function normalizeLibrary(src) {
    const lib = src || {};
    // Keep every other top-level field (theme, session, future fields) so a web push never drops them.
    return Object.assign({}, lib, {
      tracks: Array.isArray(lib.tracks) ? lib.tracks : [],
      playlists: Array.isArray(lib.playlists) ? lib.playlists : [],
      playlistFolders: Array.isArray(lib.playlistFolders) ? lib.playlistFolders : [],
      favorites: Array.isArray(lib.favorites) ? lib.favorites : [],
      recentlyPlayed: Array.isArray(lib.recentlyPlayed) ? lib.recentlyPlayed : [],
      settings: lib.settings || {},
      artistProfiles: lib.artistProfiles || {},
      stats: lib.stats && typeof lib.stats === 'object' ? lib.stats : EMPTY_STATS(),
      radioStations: Array.isArray(lib.radioStations) ? lib.radioStations : [],
      scanFolders: Array.isArray(lib.scanFolders) ? lib.scanFolders : [],
      theme: typeof lib.theme === 'string' && lib.theme ? lib.theme : 'crimson',
      session: lib.session && typeof lib.session === 'object' ? lib.session : {}
    });
  }

  // Beat sync is set by hand. A cloud copy must never erase a local calibration that is
  // missing there or was saved later. If the cloud copy is newer, it wins.
  function mergeSavedBeatSync(cloudTracks, localTracks) {
    const localById = new Map((localTracks || []).filter((t) => t && t.id).map((t) => [t.id, t]));
    let kept = false;
    const tracks = (cloudTracks || []).map((ct) => {
      if (!ct || !ct.id) return ct;
      const lt = localById.get(ct.id);
      if (!lt || !lt.beatSync) return ct;
      const cloudAt = ct.beatSync ? (Number(ct.beatSync.savedAt) || 0) : -1;
      const localAt = Number(lt.beatSync.savedAt) || 0;
      if (localAt >= cloudAt) {
        kept = true;
        return Object.assign({}, ct, { beatSync: lt.beatSync });
      }
      return ct;
    });
    return { tracks, kept };
  }

  // The desktop stores asset paths like "C:\\...\\cover-123.jpg". The file name changes when the
  // asset changes, so it works as a cache version for cover and Canvas URLs.
  function assetVersion(value) {
    const s = String(value || '');
    if (!s || /^(https?:|data:|blob:)/i.test(s)) return '';
    const base = s.split(/[\\/]/).pop() || '';
    return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  }

  async function fetchPcLibrary() {
    const host = getActiveHost();
    const token = authSession && authSession.access_token;
    if (!host || !token) return null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, 6000);
      let res;
      try {
        res = await fetch(`${host}/api/library`, {
          headers: { Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: ctrl.signal
        });
      } finally { clearTimeout(timer); }
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.tracks)) return null;
      return normalizeLibrary(data);
    } catch { return null; }
  }
  function playlistCoverUrl(pl) { return getCoverUrl(pl, 'playlist'); }

  function coverImgTag(item, type = 'track', cls = 'cover-img') {
    const url = getCoverUrl(item, type);
    if (!url) return '';
    const id = item && item.id ? String(item.id) : '';
    return `<img class="${cls}" src="${escapeHtml(url)}" alt="" loading="lazy" decoding="async" data-cover-id="${escapeHtml(id)}" data-cover-type="${escapeHtml(type)}">`;
  }

  // If a cover request fails (for example after a long-idle token expiry), refresh
  // the session token and try the cover once more before falling back to the icon.
  async function retryCoverImg(img) {
    if (!img || !img.dataset) return;
    const tries = Number(img.dataset.coverTries || 0);
    if (tries >= 1) { img.style.visibility = 'hidden'; return; }
    img.dataset.coverTries = String(tries + 1);
    try { await ensureValidToken(); } catch {}
    const id = img.dataset.coverId || '';
    const type = img.dataset.coverType || 'track';
    const item = getTrack(id) || (library.playlists || []).find((p) => p && p.id === id) || { id };
    const base = getCoverUrl(item, type);
    if (!base) { img.style.visibility = 'hidden'; return; }
    img.src = base + (base.includes('?') ? '&' : '?') + '_r=' + Date.now();
  }

  function trackCanvasUrl(track) {
    if (!track || !track.canvas) return '';
    const version = track.canvasFile || track.canvasBounceFile || track.canvas;
    if (CLOUD) {
      const base = cloudUrl('canvas', canvasIdOf(track));
      return withAssetVersion(base, version);
    }
    const host = getActiveHost();
    if (!host) return '';
    return withAssetVersion(`${host}/canvas/track/${encodeURIComponent(track.id)}${streamTokenQuery()}`, version);
  }

  function artistPfpUrl(name) {
    const p = getArtistProfile(name);
    if (!p || !p.pfp) return '';
    if (/^(https?:|data:image)/i.test(p.pfp)) return p.pfp;
    if (!CLOUD) return '';
    return withAssetVersion(cloudUrl('artist-pfps', artistProfileKey(name)), p.pfp);
  }

  function showToast(msg) {
    const box = document.getElementById('toast-container');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => { try { el.remove(); } catch {} }, 3000);
  }

  function applyHeroColorsFromImage(imgUrl, fallbackColor) {
    const main = document.getElementById('main');
    if (!main) return;
    const setHsl = (r, g, b) => {
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
      let h = 0, s = 0;
      const l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
        else if (max === gn) h = (bn - rn) / d + 2;
        else h = (rn - gn) / d + 4;
        h /= 6;
      }
      s = Math.min(0.6, Math.max(0.45, s));
      main.style.setProperty('--cover-bright', `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, 50%)`);
      main.style.setProperty('--cover-dark', `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, 30%)`);
      main.style.setProperty('--cover-muted-rgb', `${r}, ${g}, ${b}`);
    };
    setHsl(225, 29, 72);
    if (fallbackColor && /^#[0-9a-f]{6}$/i.test(fallbackColor)) {
      const n = parseInt(fallbackColor.slice(1), 16);
      setHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
    }
    if (!imgUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 20; c.height = 20;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 20, 20);
        const d = ctx.getImageData(0, 0, 20, 20).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128) continue;
          r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
        }
        if (n) setHsl(Math.round(r / n), Math.round(g / n), Math.round(b / n));
      } catch {}
    };
    img.src = imgUrl;
  }

  /* ============================================================
     SUPABASE AUTH & SYNC
  ============================================================ */
  function authHeaders(token) {
    const t = token || (authSession && authSession.access_token) || SUPABASE_KEY;
    return {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + t,
      'Content-Type': 'application/json'
    };
  }

  function loadStoredAuth() {
    try {
      const raw = store.get(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.access_token && parsed.user ? parsed : null;
    } catch { return null; }
  }

  function saveStoredAuth(session) {
    authSession = session;
    try {
      if (session) store.set(AUTH_STORAGE_KEY, JSON.stringify(session));
      else store.remove(AUTH_STORAGE_KEY);
    } catch {}
    updateAccountBadge();
  }

  async function ensureValidToken() {
    if (!authSession) return false;
    if (authSession.expires_at && Date.now() < authSession.expires_at - 60000) return true;
    if (!authSession.refresh_token) return true;
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: authHeaders(SUPABASE_KEY),
        body: JSON.stringify({ refresh_token: authSession.refresh_token })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) return false;
      saveStoredAuth({
        access_token: data.access_token,
        refresh_token: data.refresh_token || authSession.refresh_token,
        user: data.user || authSession.user,
        expires_at: Date.now() + (data.expires_in || 3600) * 1000
      });
      return true;
    } catch { return false; }
  }

  async function signIn(email, password) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: authHeaders(SUPABASE_KEY),
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || data.msg || 'Sign in failed');
    }
    saveStoredAuth({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      user: data.user,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000
    });
    await pullCloudLibrary();
  }

  async function signUp(email, password) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
      method: 'POST',
      headers: authHeaders(SUPABASE_KEY),
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error_description || data.msg || 'Sign up failed');
    if (data.access_token) {
      saveStoredAuth({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        user: data.user,
        expires_at: Date.now() + (data.expires_in || 3600) * 1000
      });
      await pullCloudLibrary();
    }
    return data;
  }

  function signOut() {
    saveStoredAuth(null);
    remoteHostUrl = '';
    originHostAvailable = false;
    if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null; }
    sleepTimerEndsAt = 0;
    try {
      store.remove(LIBRARY_CACHE_KEY);
      store.remove(LIBRARY_UPDATED_AT_KEY);
      store.remove(CLOUD_LINKS_KEY);
    } catch {}
    cloudLinks = { at: 0, uid: '', urls: {} };
    noCloudFile.clear();
    headQueue = [];
    try { caches.delete('crimson-head-v1').catch(() => {}); } catch {}
    try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch {}
    closeFsOverlay();
    closeModal();
    currentTrackId = null;
    isPlaying = false;
    queue = []; baseQueue = []; queueIndex = -1;
    visibleTracks = [];
    activeLyrics = null; activeLyricIdx = -1;
    if (sessionSaveTimer) { clearTimeout(sessionSaveTimer); sessionSaveTimer = 0; }
    pendingResume = null;
    library = EMPTY_LIBRARY();
    rebuildTrackIndex();
    navigateTo({ type: 'home' }, false);
    navHistory = [{ type: 'home' }];
    navIdx = 0;
    updateNavButtons();
    renderNowPlaying();
    updatePlayerUI();
    updateHostStatusPill();
    showToast('Signed out');
  }

  async function pullCloudLibrary(opts = {}) {
    const tokenBefore = authSession && authSession.access_token;
    if (!(await ensureValidToken())) return false;
    const tokenChanged = !!(authSession && authSession.access_token !== tokenBefore);
    if (tokenChanged) {
      // Fresh token: re-render cached covers that may have failed with the old one.
      try { renderSidebar(); renderNowPlaying(); updatePlayerUI(); renderMain(); } catch {}
    }
    // Check the current origin first, before trusting Supabase's remote_host_url.
    if (!originHostAvailable) await pingOriginHost();
    const uid = authSession.user.id;
    let res;
    try {
      res = await fetch(
        `${SUPABASE_URL}/rest/v1/user_library?user_id=eq.${encodeURIComponent(uid)}&select=library_data,updated_at,remote_host_url`,
        { headers: authHeaders() }
      );
      if (!res.ok) {
        res = await fetch(
          `${SUPABASE_URL}/rest/v1/user_library?user_id=eq.${encodeURIComponent(uid)}&select=library_data,updated_at`,
          { headers: authHeaders() }
        );
      }
    } catch (err) {
      // Cloud unreachable: fall back to the PC library if the PC is online.
      const pcLib = await fetchPcLibrary();
      if (!pcLib) throw err;
      applyPcLibraryFallback(pcLib, opts);
      await pingPcHost();
      return true;
    }
    if (!res.ok) {
      const pcLib = await fetchPcLibrary();
      if (pcLib) {
        applyPcLibraryFallback(pcLib, opts);
        await pingPcHost();
        return true;
      }
      throw new Error('Cloud sync failed (' + res.status + ')');
    }
    const rows = await res.json();
    let cloudChanged = false;
    if (Array.isArray(rows) && rows.length) {
      const row = rows[0];
      if (row.remote_host_url && !originHostAvailable) remoteHostUrl = String(row.remote_host_url).trim();
      const cloud = row.library_data || {};
      const cloudUpdated = row.updated_at || '';
      const lastUpdated = store.get(LIBRARY_UPDATED_AT_KEY) || '';

      const isNewer = !lastUpdated || (cloudUpdated && cloudUpdated > lastUpdated);
      const countChanged = (library.tracks || []).length !== (cloud.tracks || []).length ||
                           (library.playlists || []).length !== (cloud.playlists || []).length ||
                           (library.favorites || []).length !== (cloud.favorites || []).length;
      const localIsNewer = !!(lastUpdated && cloudUpdated && cloudUpdated < lastUpdated && !countChanged);

      if (isNewer || countChanged || tokenChanged) {
        const nextLib = normalizeLibrary(cloud);
        const mergedBeat = mergeSavedBeatSync(nextLib.tracks, library.tracks);
        nextLib.tracks = mergedBeat.tracks;
        let changedData = false;
        try { changedData = JSON.stringify(nextLib) !== JSON.stringify(library); } catch { changedData = true; }
        saveCachedLibrary(nextLib, cloudUpdated || new Date().toISOString());
        library = nextLib;
        rebuildTrackIndex();
        hydrateFromLibrarySettings();
        restoreWebSession();
        if (mergedBeat.kept) scheduleCloudPush({ undo: false });
        if (!opts.background || changedData || tokenChanged) {
          renderSidebar();
          renderMain();
          renderNowPlaying();
          updatePlayerUI();
        }
        cloudChanged = isNewer || countChanged || changedData;
      } else if (localIsNewer) {
        // Local changes were not pushed yet (for example a failed push). Send them now.
        scheduleCloudPush({ undo: false });
      }
    } else if (!opts.background && (library.tracks || []).length) {
      // No cloud row for this account yet: create it from the local library.
      scheduleCloudPush({ undo: false });
    }
    // Re-sign files when cloud data changed or on a manual sync, so new covers and Canvas show.
    if (!opts.background || cloudChanged) noCloudFile.clear();
    await refreshCloudLinks(cloudChanged || !opts.background);
    await pingPcHost();
    return true;
  }

  function applyPcLibraryFallback(pcLib) {
    saveCachedLibrary(pcLib, new Date().toISOString());
    library = pcLib;
    rebuildTrackIndex();
    hydrateFromLibrarySettings();
    restoreWebSession();
    renderSidebar();
    renderMain();
    renderNowPlaying();
    updatePlayerUI();
  }

  let hydratingSettings = false;
  let settingsSyncTimer = 0;
  let sessionSaveTimer = 0;

  // Copy the live web UI state into library.settings, so it travels to the desktop app.
  function syncSettingsToLibrary() {
    if (!library.settings || typeof library.settings !== 'object') library.settings = {};
    const s = library.settings;
    s.volume = volume;
    s.shuffle = isShuffle;
    s.repeat = repeatMode;
    s.playbackRate = playbackRate;
    s.preservePitch = preservePitch;
    const ap = (s.appearance && typeof s.appearance === 'object') ? s.appearance : (s.appearance = {});
    ap.sidebar = appearance.sidebar;
    ap.artwork = appearance.artwork;
    ap.player = appearance.playerStyle;
    ap.coverDblClick = appearance.coverDblClick;
    ap.titleSize = appearance.titleSize;
    ap.bopIntensity = appearance.bopIntensity;
    ap.tracklistDensity = appearance.density;
    ap.beatBop = !!appearance.bopEnabled;
    ap.beatGlow = !!appearance.bopEnabled;
    ap.reducedMotion = !!appearance.reducedMotion;
    ap.coverAccent = !!chameleonEnabled;
    ap.showCanvas = !!canvasVisible;
    ap.accent = (appearance.customAccent && /^#[0-9a-f]{6}$/i.test(appearance.customAccent))
      ? appearance.customAccent
      : (currentTheme && currentTheme !== 'crimson' && THEME_COLORS[currentTheme]
          ? '#' + THEME_COLORS[currentTheme].map((x) => x.toString(16).padStart(2, '0')).join('')
          : '');
    if (appearance.uiTheme && appearance.uiTheme !== 'chameleon') {
      library.theme = chameleonEnabled ? 'chameleon' : appearance.uiTheme;
    }
    if (!s.eq || typeof s.eq !== 'object') s.eq = {};
    s.eq.bands = Array.isArray(eqBands) ? eqBands.slice() : [0, 0, 0, 0, 0, 0];
    s.eq.preset = '';
    s.eq.enabled = true;
  }

  // Apply settings that came from the cloud (or the local cache) to the running web app.
  function hydrateFromLibrarySettings() {
    if (!library.settings || typeof library.settings !== 'object') library.settings = {};
    const s = library.settings;
    const ap = (s.appearance && typeof s.appearance === 'object') ? s.appearance : {};
    hydratingSettings = true;
    try {
      if (typeof s.volume === 'number' && isFinite(s.volume)) { volume = Math.max(0, Math.min(1, s.volume)); try { store.set('crimson_web_volume', String(volume)); } catch {} }
      if (typeof s.shuffle === 'boolean') { isShuffle = s.shuffle; try { store.set('crimson_web_shuffle', isShuffle ? '1' : '0'); } catch {} }
      if (['off', 'all', 'one'].includes(s.repeat)) { repeatMode = s.repeat; try { store.set('crimson_web_repeat', repeatMode); } catch {} }
      if (typeof s.playbackRate === 'number' && isFinite(s.playbackRate)) playbackRate = Math.max(0.5, Math.min(2, Math.round(s.playbackRate * 100) / 100));
      if (typeof s.preservePitch === 'boolean') preservePitch = s.preservePitch;
      if (s.eq && Array.isArray(s.eq.bands) && s.eq.bands.length === 6) {
        eqBands = s.eq.bands.map((v) => { const n = Number(v); return isFinite(n) ? Math.max(-12, Math.min(12, n)) : 0; });
        try { store.set('crimson_web_eq', JSON.stringify(eqBands)); } catch {}
      }
      if (typeof library.theme === 'string' && ['crimson', 'oled', 'midnight', 'chameleon'].includes(library.theme)) {
        if (library.theme === 'chameleon') {
          chameleonEnabled = true;
          try { store.set('crimson_web_chameleon', '1'); } catch {}
        } else {
          appearance.uiTheme = library.theme;
          chameleonEnabled = ap.coverAccent === true;
          try { store.set('crimson_web_chameleon', chameleonEnabled ? '1' : '0'); } catch {}
        }
      } else if (typeof ap.coverAccent === 'boolean') {
        chameleonEnabled = ap.coverAccent;
        try { store.set('crimson_web_chameleon', chameleonEnabled ? '1' : '0'); } catch {}
      }
      if (typeof ap.accent === 'string') {
        if (/^#[0-9a-f]{6}$/i.test(ap.accent)) appearance.customAccent = ap.accent;
        else appearance.customAccent = '';
      }
      if (['narrow', 'normal', 'wide'].includes(ap.sidebar)) appearance.sidebar = ap.sidebar;
      if (['small', 'medium', 'large'].includes(ap.artwork)) appearance.artwork = ap.artwork;
      if (['default', 'compact', 'large', 'minimal'].includes(ap.player)) appearance.playerStyle = ap.player;
      if (['favorite', 'lyrics', 'slowed'].includes(ap.coverDblClick)) appearance.coverDblClick = ap.coverDblClick;
      if (['compact', 'cozy', 'spacious'].includes(ap.tracklistDensity)) appearance.density = ap.tracklistDensity;
      if (typeof ap.titleSize === 'number' && isFinite(ap.titleSize)) appearance.titleSize = Math.max(40, Math.min(100, Math.round(ap.titleSize)));
      if (typeof ap.bopIntensity === 'number' && isFinite(ap.bopIntensity)) appearance.bopIntensity = Math.max(0, Math.min(100, Math.round(ap.bopIntensity)));
      if (typeof ap.beatBop === 'boolean') appearance.bopEnabled = ap.beatBop;
      if (typeof ap.reducedMotion === 'boolean') appearance.reducedMotion = ap.reducedMotion;
      if (typeof ap.showCanvas === 'boolean') {
        canvasVisible = ap.showCanvas;
        try { store.set('crimson_web_canvas', canvasVisible ? '1' : '0'); } catch {}
      }
      saveAppearance();
      applyAppearance();
      applyVolume();
      const t = getTrack(currentTrackId);
      if (t) applySpeedAndPitch(t);
    } finally {
      hydratingSettings = false;
    }
  }

  function persistSettingsSoon() {
    if (hydratingSettings) return;
    try { syncSettingsToLibrary(); } catch {}
    try { saveCachedLibrary(library, new Date().toISOString()); } catch {}
    if (!authSession) return;
    clearTimeout(settingsSyncTimer);
    settingsSyncTimer = setTimeout(() => { scheduleCloudPush({ undo: false }); }, 2000);
  }

  function scheduleCloudPush(opts) {
    if (!opts || opts.undo !== false) recordUndo();
    try { syncSettingsToLibrary(); } catch {}
    saveCachedLibrary(library, new Date().toISOString());
    if (!authSession) return;
    clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(pushLibraryToCloud, 1500);
  }

  // Upsert the whole library. A PATCH would update zero rows for a new account.
  async function pushLibraryToCloud() {
    if (!authSession || !authSession.user) return;
    if (!(await ensureValidToken())) return;
    try {
      const uid = authSession.user.id;
      const nowIso = new Date().toISOString();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/user_library`, {
        method: 'POST',
        headers: Object.assign(authHeaders(), { Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify({
          user_id: uid,
          library_data: library,
          updated_at: nowIso
        })
      });
      if (!res.ok) throw new Error('Cloud push failed (' + res.status + ')');
      saveCachedLibrary(library, nowIso);
    } catch (e) {
      console.warn('Cloud push:', e);
    }
  }

  // Save the play state, so the desktop app can pick up where the web player stopped.
  // push=false saves on this device only (used by the timer during playback, to keep network use low).
  function saveWebSession(push = true) {
    if (!currentTrackId || radioId || playbackTarget !== 'device') return;
    const t = getTrack(currentTrackId);
    if (!t) return;
    if (!library.session || typeof library.session !== 'object') library.session = {};
    library.session.lastTrackId = currentTrackId;
    library.session.lastPosition = Math.max(0, Number(audio.currentTime) || 0);
    library.session.queue = Array.isArray(queue) ? [...queue] : [];
    library.session.queueIndex = queueIndex;
    library.session.playbackRate = playbackRate;
    library.session.paused = true;
    library.session.savedAt = Date.now();
    try { saveCachedLibrary(library, new Date().toISOString()); } catch {}
    if (authSession) {
      clearTimeout(sessionSaveTimer);
      if (push) sessionSaveTimer = setTimeout(() => {
        sessionSaveTimer = 0;
        scheduleCloudPush({ undo: false });
      }, 5000);
    }
  }

  // Restore the last song from the synced session without starting playback.
  function restoreWebSession() {
    if (currentTrackId) return;
    const s = library.session && typeof library.session === 'object' ? library.session : null;
    if (!s || !s.lastTrackId || !getTrack(s.lastTrackId)) return;
    const validQueue = (Array.isArray(s.queue) ? s.queue : []).filter((id) => getTrack(id));
    if (validQueue.length) {
      baseQueue = [...validQueue];
      queue = [...validQueue];
      queueIndex = validQueue.includes(s.lastTrackId) ? validQueue.indexOf(s.lastTrackId) : 0;
    }
    currentTrackId = s.lastTrackId;
    if (typeof s.playbackRate === 'number' && isFinite(s.playbackRate)) {
      playbackRate = Math.max(0.5, Math.min(2, Math.round(s.playbackRate * 100) / 100));
    }
    const t = getTrack(currentTrackId);
    const pos = Math.max(0, Number(s.lastPosition) || 0);
    if (pos > 1) pendingResume = { trackId: currentTrackId, pos };
    resetProgressUI(t);
    if (pos > 1) {
      const el = document.getElementById('elapsed'); if (el) el.textContent = formatTime(pos);
      const fsEl = document.getElementById('fs-elapsed'); if (fsEl) fsEl.textContent = formatTime(pos);
      const frac = t && t.duration ? Math.min(1, pos / t.duration) : 0;
      const seek = document.getElementById('seek-slider'); if (seek) seek.value = String(Math.round(frac * 1000));
      const fsSeek = document.getElementById('fs-seek'); if (fsSeek) fsSeek.value = String(Math.round(frac * 1000));
      const mob = document.getElementById('mobile-progress-fill'); if (mob) mob.style.width = (frac * 100).toFixed(2) + '%';
    }
    updatePlayerUI();
    renderNowPlaying();
  }

  let originPingInFlight = null;
  async function pingOriginHost() {
    if (!/^https?:/.test(location.origin)) return false;
    if (location.hostname.endsWith('github.io')) return false;
    if (originPingInFlight) return originPingInFlight;
    originPingInFlight = (async () => {
      const wasAvailable = originHostAvailable;
      const urls = [window.location.origin + '/api/health', window.location.origin + '/api/status', window.location.origin + '/'];
      for (const u of urls) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, 2500);
        try {
          const res = await fetch(u, {
            method: 'GET',
            cache: 'no-store',
            signal: ctrl.signal,
            headers: authSession && authSession.access_token ? { Authorization: 'Bearer ' + authSession.access_token } : {}
          });
          if (res.ok) {
            originHostAvailable = true;
            remoteHostUrl = window.location.origin.replace(/\/+$/, '');
            if (!wasAvailable) {
              try { renderSidebar(); renderMain(); renderNowPlaying(); updatePlayerUI(); } catch {}
              const pill = document.getElementById('sidebar-conn-pill');
              if (pill) { pill.textContent = 'PC Online'; pill.className = 'conn-pill ok'; }
            }
            return true;
          }
        } catch {} finally { clearTimeout(timer); }
      }
      return false;
    })();
    try { return await originPingInFlight; } finally { originPingInFlight = null; }
  }

  async function pingPcHost() {
    const pill = document.getElementById('sidebar-conn-pill');
    if (CLOUD) {
      if (pill) { pill.textContent = 'Cloud'; pill.className = 'conn-pill ok'; }
      return true;
    }
    if (originHostAvailable) {
      if (pill) { pill.textContent = 'PC Online'; pill.className = 'conn-pill ok'; }
      return true;
    }
    // Always check the current origin first.
    const originOk = await pingOriginHost();
    if (originOk) {
      if (pill) { pill.textContent = 'PC Online'; pill.className = 'conn-pill ok'; }
      return true;
    }
    const host = getActiveHost();
    if (!host || !authSession) {
      if (pill) { pill.textContent = 'Cloud Only'; pill.className = 'conn-pill warn'; }
      return false;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, 4000);
      let res;
      try {
        res = await fetch(`${host}/api/ping`, {
          headers: { Authorization: 'Bearer ' + authSession.access_token },
          signal: ctrl.signal
        });
      } finally { clearTimeout(timer); }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      if (pill) { pill.textContent = 'PC Online'; pill.className = 'conn-pill ok'; }
      return true;
    } catch {
      if (pill) { pill.textContent = 'PC Offline'; pill.className = 'conn-pill warn'; }
      return false;
    }
  }

  function updateHostStatusPill() { pingPcHost(); }

  function updateAccountBadge() {
    const el = document.getElementById('account-avatar');
    if (!el) return;
    if (authSession && authSession.user && authSession.user.email) {
      el.textContent = authSession.user.email.charAt(0).toUpperCase();
    } else {
      el.textContent = '👤';
    }
  }

  /* ============================================================
     LYRICS & REMIX GROUPING
  ============================================================ */
  function parseLrc(text) {
    if (!text) return null;
    const out = [];
    const tagRe = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    for (const line of String(text).split(/\r?\n/)) {
      tagRe.lastIndex = 0;
      const times = [];
      let m;
      while ((m = tagRe.exec(line))) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        const frac = m[3] != null ? parseInt(m[3], 10) / Math.pow(10, m[3].length) : 0;
        times.push(min * 60 + sec + frac);
      }
      if (times.length) {
        const txt = line.replace(/\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g, '').trim();
        times.forEach((time) => out.push({ time, text: txt || '♪' }));
      }
    }
    if (!out.length) return null;
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  function trackOffsetSec(track) {
    if (!track) return 0;
    if (typeof track.lyricOffsetMs === 'number' && isFinite(track.lyricOffsetMs)) return track.lyricOffsetMs / 1000;
    if (typeof track.lyricsOffset === 'number' && isFinite(track.lyricsOffset)) return track.lyricsOffset;
    return 0;
  }

  function findLyricIndex(lines, cur, offset) {
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time + (offset || 0) <= cur + 0.15) idx = i;
      else break;
    }
    return idx;
  }

  function buildRemixDisplayItems(tracks) {
    const idxById = new Map();
    tracks.forEach((t, i) => { if (t && t.id) idxById.set(t.id, i); });
    const rootFor = (t) => {
      let cur = t;
      const seen = new Set();
      while (cur && cur.isRemix && cur.remixOf && !seen.has(cur.id)) {
        seen.add(cur.id);
        const p = getTrack(cur.remixOf);
        if (!p) break;
        cur = p;
      }
      return cur ? cur.id : t.id;
    };
    const children = new Map();
    tracks.forEach((t) => {
      const rid = rootFor(t);
      if (rid !== t.id && idxById.has(rid)) {
        if (!children.has(rid)) children.set(rid, []);
        children.get(rid).push(t);
      }
    });
    const out = [];
    let seq = 0;
    tracks.forEach((t) => {
      const rid = rootFor(t);
      if (rid !== t.id && idxById.has(rid)) return;
      seq++;
      const kids = children.get(t.id) || [];
      const open = kids.length > 0 && expandedRemixes.has(t.id);
      out.push({ type: 'track', track: t, num: String(seq), remixCount: kids.length, expanded: open });
      if (open) {
        kids.forEach((k, idx) => {
          out.push({ type: 'remix', track: k, num: `${seq}.${idx + 1}`, parentId: t.id });
        });
      }
    });
    return out;
  }

  function trackTitleHtml(track) {
    let title = escapeHtml(track.title || 'Unknown Title');
    if (track.isRemix || track.remixPreset) {
      title = title.replace(/\((Slowed|Sped Up)\)/gi, (_m, lbl) =>
        /sped/i.test(lbl)
          ? '<span class="remix-badge remix-badge-spedup">Sped Up</span>'
          : '<span class="remix-badge remix-badge-slowed">Slowed</span>'
      );
    }
    const lyr = parseLrc(track.lyrics) ? '<span class="lyrics-badge">LYRICS</span>' : '';
    const tags = Array.isArray(track.tags) ? track.tags.slice(0, 3).map((tg) => `<span class="tag-pill">#${escapeHtml(tg)}</span>`).join('') : '';
    return title + lyr + tags;
  }

  /* ============================================================
     PLAYBACK & AUDIO SPEED
  ============================================================ */
  function applySpeedAndPitch(track) {
    const fx = track && track.fx ? track.fx : null;
    let rate = fx && typeof fx.speed === 'number' ? fx.speed : playbackRate;
    if (!dspBypass) {
      if (dspProfile === 'slowed') rate *= 0.85;
      else if (dspProfile === 'nightcore') rate *= 1.25;
    }
    rate = Math.max(0.25, Math.min(4, rate));
    const keep = fx ? !fx.pitchWithSpeed : preservePitch;
    try {
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
      audio.preservesPitch = keep;
      audio.mozPreservesPitch = keep;
      audio.webkitPreservesPitch = keep;
    } catch {}
    syncSpeedUI(rate, keep);
  }

  function setCustomSpeed(rate, unlockPitch) {
    playbackRate = Math.max(0.5, Math.min(2.0, Math.round(rate * 100) / 100));
    if (typeof unlockPitch === 'boolean') preservePitch = !unlockPitch;
    applySpeedAndPitch(null);
    try { persistSettingsSoon(); } catch {}
    if (playbackTarget === 'pc') sendPcCommand({ action: 'speed', value: playbackRate });
  }

  function syncSpeedUI(rateOverride, keepOverride) {
    const rate = rateOverride != null ? rateOverride : playbackRate;
    const keep = keepOverride != null ? keepOverride : preservePitch;
    const label = rate.toFixed(2).replace(/\.?0+$/, '') + 'x';
    const btn = document.getElementById('btn-speed');
    if (btn) {
      btn.textContent = label;
      btn.classList.toggle('active', Math.abs(rate - 1) > 0.01 || !keep);
    }
    const fsPill = document.getElementById('fs-speed-pill');
    if (fsPill) fsPill.textContent = label;
    const val = document.getElementById('speed-val');
    if (val) val.textContent = rate.toFixed(2) + 'x';
    const range = document.getElementById('speed-range');
    if (range) range.value = String(rate);
    const pitchBox = document.getElementById('speed-pitch');
    if (pitchBox) pitchBox.checked = !!keep;
    document.querySelectorAll('[data-speed-preset], [data-fs-speed]').forEach((el) => {
      const target = Number(el.dataset.speedPreset || el.dataset.fsSpeed);
      el.classList.toggle('active', Math.abs(rate - target) < 0.02);
    });
  }

  async function sendPcCommand(cmd) {
    const host = getActiveHost();
    if (!host || !authSession) { showToast('Sign in & connect PC to control remote'); return; }
    try {
      await fetch(`${host}/api/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + authSession.access_token
        },
        body: JSON.stringify(cmd)
      });
    } catch { showToast('Could not reach PC'); }
  }

  // iPhone and iPad ignore audio.volume, so there the level is set inside the sound graph instead.
  const volumeLocked = (() => { const a = new Audio(); a.volume = 0.5; return a.volume !== 0.5; })();
  function outputLevel() {
    if (!volumeLocked) return 1;
    return isMuted ? 0 : Math.pow(volume, 3);
  }

  // True when the sound must go through the Web Audio graph (EQ, sound profile, reverb, 8D or iOS volume).
  // With no effect on, the phone plays the plain audio element. That path is the smoothest on Android.
  function audioFxWanted() {
    if (volumeLocked) return true;
    if (dspBypass) return false;
    if (dspProfile && dspProfile !== 'clean') return true;
    if (dspSpatial) return true;
    if (dspReverbWet > 0.001) return true;
    return eqBands.some((v) => Math.abs(Number(v) || 0) > 0.01);
  }

  function ensureDspGraph() {
    if (dspGraph) return dspGraph;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = audioCtx || new Ctx();
      if (audio.crossOrigin !== 'anonymous') audio.crossOrigin = 'anonymous';
      audioSource = audioCtx.createMediaElementSource(audio);
      const bass = audioCtx.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 120;
      const treble = audioCtx.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 8000;
      const bands = [60, 250, 1000, 4000, 8000, 16000].map((f) => {
        const n = audioCtx.createBiquadFilter(); n.type = 'peaking'; n.frequency.value = f; n.Q.value = 1.1; n.gain.value = 0; return n;
      });
      const master = audioCtx.createGain(); master.gain.value = 1;
      const fxBass = audioCtx.createBiquadFilter(); fxBass.type = 'lowshelf'; fxBass.frequency.value = 110; fxBass.gain.value = 0;
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 12; comp.attack.value = 0.003; comp.release.value = 0.25;
      const normGain = audioCtx.createGain(); normGain.gain.value = 1;
      const convolver = audioCtx.createConvolver();
      try {
        const rate = audioCtx.sampleRate; const len = Math.floor(rate * 2.2);
        const buf = audioCtx.createBuffer(2, len, rate);
        for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random()*2-1)*Math.pow(1-i/len,3); }
        convolver.buffer = buf;
      } catch (e) {}
      const revWet = audioCtx.createGain(); revWet.gain.value = dspReverbWet;
      const revDry = audioCtx.createGain(); revDry.gain.value = 0;
      let panner = null, lfo = null, lfoGain = null;
      if (typeof audioCtx.createStereoPanner === 'function') {
        panner = audioCtx.createStereoPanner(); panner.pan.value = 0;
        lfo = audioCtx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = Number(store.get('crimson_web_8d_speed')) || 0.25;
        lfoGain = audioCtx.createGain(); lfoGain.gain.value = 0;
        lfo.connect(lfoGain); lfoGain.connect(panner.pan); lfo.start();
      }
      // wiring
      audioSource.connect(bass);
      bass.connect(treble);
      let prev = treble;
      bands.forEach((b) => { prev.connect(b); prev = b; });
      prev.connect(fxBass);
      fxBass.connect(master);
      master.connect(convolver); convolver.connect(revWet); revWet.connect(normGain);
      master.connect(comp);
      // bypass: master -> comp directly already; reverb parallel above
      comp.connect(normGain);
      dspAnalyser = audioCtx.createAnalyser(); dspAnalyser.fftSize = 1024; dspAnalyser.smoothingTimeConstant = 0.8;
      normGain.connect(dspAnalyser);
      const out = audioCtx.createGain(); out.gain.value = outputLevel(); out.connect(audioCtx.destination);
      if (panner) { dspAnalyser.connect(panner); panner.connect(out); }
      else { dspAnalyser.connect(out); }
      dspGraph = { bass, treble, bands, master, fxBass, comp, normGain, convolver, revWet, revDry, panner, lfo, lfoGain, analyser: dspAnalyser, out };
      applyDspProfile();
      applyEqToGraph();
      applySpatial();
      applyBypass();
      startBeatBop();
      return dspGraph;
    } catch (e) { console.warn('DSP graph init failed', e); return null; }
  }

  function applyEqToGraph() {
    if (!dspGraph) return;
    dspGraph.bands.forEach((b, i) => { b.gain.value = Number(eqBands[i] || 0); });
  }

  function applyDspProfile() {
    if (!dspGraph) return;
    const g = dspGraph;
    // reset fx
    g.fxBass.gain.value = 0;
    g.bass.gain.value = 0; g.treble.gain.value = 0;
    g.revWet.gain.value = dspReverbWet;
    g.revDry.gain.value = 0;
    if (dspProfile === 'slowed') {
      g.fxBass.gain.value = 4;
      g.revWet.gain.value = Math.max(dspReverbWet, 0.35);
    } else if (dspProfile === 'nightcore') {
      g.treble.gain.value = 3;
    } else if (dspProfile === 'bass') {
      g.fxBass.gain.value = 8;
      g.bass.gain.value = 6;
    }
  }

  function applySpatial() {
    if (!dspGraph || !dspGraph.lfoGain) return;
    dspGraph.lfoGain.gain.value = dspSpatial ? 0.6 : 0;
  }

  function applyBypass() {
    try { store.set('crimson_web_dsp_bypass', dspBypass ? '1' : '0'); } catch {}
    if (!dspGraph) return;
    if (dspBypass) {
      dspGraph.bands.forEach((b) => { b.gain.value = 0; });
      dspGraph.bass.gain.value = 0;
      dspGraph.treble.gain.value = 0;
      dspGraph.fxBass.gain.value = 0;
      dspGraph.revWet.gain.value = 0;
      dspGraph.revDry.gain.value = 0;
      if (dspGraph.lfoGain) dspGraph.lfoGain.gain.value = 0;
    } else {
      applyDspProfile();
      applyEqToGraph();
      applySpatial();
    }
  }

  let beatTargets = [];
  let beatBar = null;
  let beatRim = null;
  function refreshBeatTargets() {
    // Only elements that are on screen. Hidden panels (phone layout, closed full-screen view) are skipped.
    beatTargets = Array.from(document.querySelectorAll('.np-cover, #player-cover, #fs-cover'))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => ({ el, small: el.id === 'player-cover', big: el.id === 'fs-cover', lastT: '', lastS: '' }));
    beatBar = document.getElementById('seek-slider');
  }
  function resetBeatStyles() {
    for (const t of beatTargets) {
      t.el.style.transition = ''; t.el.style.transform = ''; t.el.style.boxShadow = '';
      t.lastT = ''; t.lastS = '';
    }
    if (beatBar) beatBar.style.filter = '';
    if (beatRim) beatRim.style.setProperty('--edge-pulse', '0');
  }
  function stopBeatBop() {
    if (beatBopRaf) { cancelAnimationFrame(beatBopRaf); beatBopRaf = 0; }
    resetBeatStyles();
  }
  // Beat visuals need the audio analyser, so they need the Web Audio graph. Performance mode skips both.
  function beatFxWanted() {
    if (perfLite || appearance.reducedMotion) return false;
    if (appearance.bopEnabled && Number(appearance.bopIntensity) > 0) return true;
    return store.get('crimson_web_glow') === '1' || store.get('crimson_web_pulse') === '1' || flag('edge', false);
  }
  function refreshBeatFx() {
    if (!beatFxWanted()) { stopBeatBop(); return; }
    if (!dspGraph) {
      if (isPlaying && !audio.paused) {
        ensureDspGraph();
        try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch {}
      }
      return;
    }
    if (isPlaying && !audio.paused) startBeatBop();
  }
  function startBeatBop() {
    if (beatBopRaf || !dspGraph || !beatFxWanted()) return;
    for (const t of beatTargets) t.el.style.transition = 'none';
    // Same beat model as the desktop app: low-end energy, tempo lock when the BPM is known, then a spring.
    let an, bins, last = performance.now(), peak = 0.22, avg = 0, gate = 0, env = 0, e = 0, vel = 0;
    let pos = 0, lastT = -9, hit = false, frame = 0;
    const tick = (now) => {
      beatBopRaf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (!an) {
        an = dspGraph.analyser;
        an.fftSize = 2048; an.smoothingTimeConstant = 0.4;
        bins = new Uint8Array(an.frequencyBinCount);
      }
      const playingNow = isPlaying && !audio.paused;
      let target = 0;
      if (playingNow) {
        an.getByteFrequencyData(bins);
        const hz = an.context.sampleRate / an.fftSize;
        const lo = Math.max(1, Math.floor(20 / hz)), hi = Math.ceil(150 / hz);
        let sum = 0;
        for (let i = lo; i <= hi; i++) sum += bins[i];
        const raw = sum / ((hi - lo + 1) * 255);
        peak = Math.max(raw, 0.22, peak * Math.exp(-dt / 7));
        const rel = Math.min(1.25, raw / peak);
        avg += (rel - avg) * (1 - Math.exp(-dt / 1.6));
        const beat = Math.max(0, rel - avg);
        gate += (Math.max(0, Math.min(1, rel * 2.2)) - gate) * (1 - Math.exp(-dt / 0.35));
        const t = getTrack(currentTrackId), cal = t?.beatSync;
        const bpm = Number(cal?.bpm || t?.bpm || autoBpm?.get(currentTrackId)) || 0;
        if (bpm > 40 && bpm < 240) {
          const at = audio.currentTime;
          if (Math.abs(at - lastT) > 0.2) pos = (at - (Number(cal?.offsetMs) || 0) / 1000) * bpm / 60;
          else pos += (at - lastT) * bpm / 60;
          lastT = at;
          let ph = ((pos % 1) + 1) % 1;
          if (!cal && beat > 0.12 && !hit) pos -= (ph < 0.5 ? ph : ph - 1) * 0.12;
          hit = beat > 0.12;
          ph = ((pos % 1) + 1) % 1;
          target = gate * (ph < 0.05 ? ph / 0.05 : Math.pow(Math.max(0, 1 - (ph - 0.05) / 0.95), ph < 0.5 ? 1 : 2.4));
        } else target = gate * Math.min(1, beat * 3.5);
      }
      env += (target - env) * (1 - Math.exp(-dt / (target > env ? 0.006 : 0.08)));
      for (let i = 0; i < 2; i++) { vel += ((env - e) * 900 - vel * 34) * dt / 2; e += vel * dt / 2; }
      const p = Math.max(0, Math.min(1.05, e));
      if (!playingNow && p < 0.005) {
        // Nothing moves while paused: stop the loop until the next play.
        stopBeatBop();
        return;
      }
      const lite = perfLite;
      const glow = !lite && store.get('crimson_web_glow') === '1';
      const amount = !lite && appearance.bopEnabled && !appearance.reducedMotion ? (Number(appearance.bopIntensity) || 0) / 1000 : 0;
      const pulse = !lite && store.get('crimson_web_pulse') === '1';
      const rimOn = !lite && document.body.classList.contains('cx-edge');
      // Shadow, filter and edge light repaint the screen. Update them at half rate; the bounce stays at full rate.
      const heavy = (frame++ & 1) === 0;
      for (const t of beatTargets) {
        const el = t.el;
        if (amount) {
          const v = (1 + amount * p).toFixed(4);
          if (v !== t.lastT) { t.lastT = v; el.style.transform = `scale(${v})`; }
        } else if (t.lastT) { t.lastT = ''; el.style.transform = ''; }
        if (glow && heavy) {
          const s = `0 ${t.small ? '4px 16px' : '10px 34px'} rgba(0,0,0,.42), 0 0 ${((t.small ? 8 : t.big ? 32 : 24) + p * (t.small ? 18 : t.big ? 58 : 44)).toFixed(1)}px rgba(var(--accent-rgb), ${(0.3 + p * 0.55).toFixed(3)})`;
          if (s !== t.lastS) { t.lastS = s; el.style.boxShadow = s; }
        } else if (!glow && t.lastS) { t.lastS = ''; el.style.boxShadow = ''; }
      }
      if (pulse && beatBar && heavy) beatBar.style.filter = `brightness(${(1 + p * 0.6).toFixed(3)})`;
      else if (!pulse && beatBar && beatBar.style.filter) beatBar.style.filter = '';
      if (rimOn && heavy) {
        if (!beatRim || !beatRim.isConnected) {
          beatRim = document.getElementById('cx-rim');
          if (!beatRim) { beatRim = document.createElement('div'); beatRim.id = 'cx-rim'; document.body.appendChild(beatRim); }
        }
        beatRim.style.setProperty('--edge-pulse', p.toFixed(2));
      }
    };
    beatBopRaf = requestAnimationFrame(tick);
  }

  function setAccentVars(r, g, b) {
    const root = document.documentElement;
    const hex = '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    root.style.setProperty('--accent', hex);
    root.style.setProperty('--accent-rgb', `${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}`);
    root.style.setProperty('--accent-text', hex);
    root.style.setProperty('--accent-hover', hex);
    root.style.setProperty('--accent-soft', `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.16)`);
    root.style.setProperty('--accent-contrast', lum > 0.55 ? '#000' : '#fff');
    try { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', hex); } catch {}
  }

  function applyTheme(id) {
    currentTheme = THEME_COLORS[id] ? id : 'crimson';
    try { store.set('crimson_web_theme', currentTheme); } catch {}
    const root = document.documentElement;
    if (currentTheme === 'crimson') {
      ['--accent','--accent-rgb','--accent-text','--accent-hover','--accent-soft','--accent-contrast'].forEach((v) => root.style.removeProperty(v));
      try { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', '#e11d48'); } catch {}
      return;
    }
    const rgb = THEME_COLORS[currentTheme];
    setAccentVars(rgb[0], rgb[1], rgb[2]);
  }

  function applyAccentColor() {
    if (chameleonEnabled) return;
    if (appearance.customAccent && /^#[0-9a-f]{6}$/i.test(appearance.customAccent)) {
      const n = parseInt(appearance.customAccent.slice(1), 16);
      setAccentVars((n >> 16) & 255, (n >> 8) & 255, n & 255);
      return;
    }
    applyTheme(currentTheme);
  }

  function saveAppearance() {
    try { store.set('crimson_web_appearance', JSON.stringify(appearance)); } catch {}
    try { persistSettingsSoon(); } catch {}
  }

  function applyAppearance() {
    const b = document.body;
    b.dataset.theme = appearance.uiTheme && appearance.uiTheme !== 'crimson' ? appearance.uiTheme : '';
    b.dataset.sidebar = ['narrow','normal','wide'].includes(appearance.sidebar) ? appearance.sidebar : 'normal';
    b.dataset.artwork = ['small','medium','large'].includes(appearance.artwork) ? appearance.artwork : 'medium';
    b.dataset.tracklistDensity = ['compact','cozy','spacious'].includes(appearance.density) ? appearance.density : 'cozy';
    b.dataset.playerStyle = ['default','compact','large','minimal'].includes(appearance.playerStyle) ? appearance.playerStyle : 'default';
    document.documentElement.style.setProperty('--hero-title-size', Math.max(40, Math.min(100, Number(appearance.titleSize) || 70)) + 'px');
    document.documentElement.classList.toggle('reduced-motion', !!appearance.reducedMotion);
    applyAccentColor();
    applyPerfMode();
  }

  function setPerfMode(mode) {
    perfMode = ['auto', 'on', 'off'].includes(mode) ? mode : 'auto';
    try { store.set('crimson_web_perf_mode', perfMode); } catch {}
    applyPerfMode();
  }
  function applyPerfMode() {
    perfLite = perfMode === 'on' || (perfMode === 'auto' && IS_PHONE);
    try { document.documentElement.classList.toggle('perf-lite', perfLite); } catch {}
    try { paintHud(); } catch {}
    try { refreshBeatFx(); } catch {}
  }

  function applyChameleonColor(imgUrl) {
    if (!chameleonEnabled || !imgUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = 16; c.height = 16;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16);
        const d = ctx.getImageData(0,0,16,16).data;
        let r=0,g=0,b=0,n=0;
        for (let i=0;i<d.length;i+=4){ if(d[i+3]<128) continue; r+=d[i];g+=d[i+1];b+=d[i+2];n++; }
        if(!n) return;
        r=Math.round(r/n);g=Math.round(g/n);b=Math.round(b/n);
        setAccentVars(r, g, b);
      } catch {}
    };
    img.src = imgUrl;
  }

  function resetProgressUI(track) {
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('elapsed', '0:00');
    set('fs-elapsed', '0:00');
    const dur = track && track.duration ? formatTime(track.duration) : '0:00';
    set('total', dur);
    set('fs-total', dur);
    const seek = document.getElementById('seek-slider'); if (seek) seek.value = '0';
    const fsSeek = document.getElementById('fs-seek'); if (fsSeek) fsSeek.value = '0';
    const mobFill = document.getElementById('mobile-progress-fill'); if (mobFill) mobFill.style.width = '0%';
  }

  function playTrack(trackId, listTracks) {
    const track = getTrack(trackId);
    if (!track) return;
    if (radioId) stopRadio();
    if (Array.isArray(listTracks) && listTracks.length) {
      baseQueue = listTracks.map((t) => t.id);
      queue = isShuffle ? shuffleArray(baseQueue, trackId) : [...baseQueue];
      queueIndex = queue.indexOf(trackId);
    } else if (!queue.includes(trackId)) {
      baseQueue = [trackId];
      queue = [trackId];
      queueIndex = 0;
    } else {
      queueIndex = queue.indexOf(trackId);
    }

    if (playbackTarget === 'pc') {
      currentTrackId = trackId;
      sendPcCommand({ action: 'playTrack', trackId });
      isPlaying = true;
      resetProgressUI(track);
      updatePlayerUI();
      renderNowPlaying();
      return;
    }

    // Use the on-device copy when ready (instant start); otherwise stream progressively.
    const directUrl = trackStreamUrl(trackId);
    const readyUrl = cachedAudioBlobUrl(trackId);
    if (!readyUrl && !directUrl) {
      showToast(CLOUD ? NOT_UPLOADED : 'PC Stream Server offline — enable Anywhere Access on PC');
      if (CLOUD) refreshCloudLinks();
      return;
    }

    currentTrackId = trackId;
    streamRetryCount = 0;
    audioStarting = true;
    if (headAbort) headAbort.abort();
    const clickedAt = performance.now();
    document.querySelectorAll('video.np-canvas-video, #fs-canvas-video').forEach((v) => { v.removeAttribute('src'); v.load(); });
    isSeeking = false;
    resetProgressUI(track);
    // Phones stay on the plain audio path unless a sound effect or beat visual is on (smoother playback, less CPU).
    if (audioFxWanted() || beatFxWanted()) ensureDspGraph();
    audio.volume = isMuted ? 0 : Math.pow(volume, 3);
    const cov = trackCoverUrl(track);
    if (cov) applyChameleonColor(cov);
    applySpeedAndPitch(track);
    try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch {}
    const attemptPlay = () => audio.play().then(() => {
      if (currentTrackId !== trackId) return;
      isPlaying = true;
      track.playCount = (track.playCount || 0) + 1;
      library.recentlyPlayed = [trackId, ...(library.recentlyPlayed || []).filter((x) => x !== trackId)].slice(0, 100);
      scheduleCloudPush();
      try { saveWebSession(); } catch {}
      updatePlayerUI();
      renderNowPlaying();
      updateMediaSession();
      schedulePreload();
    }).catch((err) => {
      if (err && err.name === 'AbortError') return;
      console.error(err);
      // Retry once after a short delay (helps when DSP/AudioContext not ready)
      setTimeout(() => {
        if (currentTrackId !== trackId) return;
        audio.play().then(() => {
          if (currentTrackId !== trackId) return;
          isPlaying = true;
          updatePlayerUI();
          updateMediaSession();
          schedulePreload();
        }).catch((e2) => {
          if (e2 && e2.name === 'AbortError') return;
          showToast(PLAY_FAILED);
        });
      }, 300);
    });
    // Start as soon as we know the best source. A background download for this
    // song that is nearly finished gets a short moment; a miss streams at once.
    let started = false;
    const startAudio = (url) => {
      if (started || currentTrackId !== trackId || !url) return;
      started = true;
      audio.src = url;
      if (pendingResume && pendingResume.trackId === trackId && pendingResume.pos > 1) {
        const rp = pendingResume;
        pendingResume = null;
        audio.addEventListener('loadedmetadata', () => {
          if (currentTrackId !== trackId) return;
          try {
            const dur = Number(audio.duration);
            audio.currentTime = (isFinite(dur) && dur > 0) ? Math.min(rp.pos, Math.max(0, dur - 1)) : rp.pos;
          } catch {}
        }, { once: true });
      }
      audio.addEventListener('playing', () => {
        if (currentTrackId === trackId) console.info(`[play] sound after ${Math.round(performance.now() - clickedAt)} ms (${url.startsWith('blob:') ? 'saved song' : navigator.serviceWorker && navigator.serviceWorker.controller ? 'stream' : 'stream, instant start is OFF'})`);
      }, { once: true });
      attemptPlay();
    };
    (async () => {
      try {
        if (activePrefetch && activePrefetch.id === trackId && prefetchNearlyDone(activePrefetch)) {
          const waited = await waitForPrefetch(trackId, 250);
          if (currentTrackId !== trackId) return;
          if (waited) { startAudio(waited); return; }
          stopPreload();
          startAudio(directUrl);
          return;
        }
        stopPreload();
        if (readyUrl) { startAudio(readyUrl); return; }
        // Look in the persistent device cache, so songs cached before a reload start at once.
        const fromCache = await Promise.race([
          findCachedAudioBlobUrl(trackId),
          new Promise((resolve) => setTimeout(() => resolve(''), 60))
        ]);
        if (currentTrackId !== trackId) return;
        startAudio(fromCache || directUrl);
      } catch {
        if (currentTrackId === trackId) startAudio(directUrl);
      }
    })();

    activeLyrics = parseLrc(track.lyrics);
    activeLyricIdx = -1;
    updatePlayerUI();
    renderNowPlaying();
    updateMediaSession();
  }

  function togglePlay() {
    if (playbackTarget === 'pc') {
      sendPcCommand({ action: isPlaying ? 'pause' : 'play' });
      isPlaying = !isPlaying;
      updatePlayerUI();
      return;
    }
    if (radioId) { toggleRadio(); return; }
    if (!currentTrackId) {
      if (visibleTracks.length) playTrack(visibleTracks[0].id, visibleTracks);
      else if (library.tracks && library.tracks.length) playTrack(library.tracks[0].id, library.tracks);
      return;
    }
    if (!audio.getAttribute('src')) { playTrack(currentTrackId, queue.map(getTrack).filter(Boolean)); return; }
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  function nextTrack() {
    if (playbackTarget === 'pc') { sendPcCommand({ action: 'next' }); return; }
    if (radioId) { showToast('Radio is playing — pick a song to leave radio'); return; }
    if (!queue.length) { isPlaying = false; updatePlayerUI(); return; }
    let next = queueIndex + 1;
    if (next >= queue.length) {
      if (repeatMode === 'all') next = 0;
      else { isPlaying = false; updatePlayerUI(); updateMediaSession(); return; }
    }
    queueIndex = next;
    playTrack(queue[queueIndex]);
  }

  function prevTrack() {
    if (playbackTarget === 'pc') { sendPcCommand({ action: 'prev' }); return; }
    if (radioId) { showToast('Radio is playing — pick a song to leave radio'); return; }
    if (audio.currentTime > 3) { audio.currentTime = 0; return; }
    if (!queue.length) return;
    if (queueIndex > 0) {
      queueIndex--;
      playTrack(queue[queueIndex]);
    } else {
      audio.currentTime = 0;
    }
  }

  function shuffleArray(arr, keepFirst) {
    const rest = arr.filter((id) => id !== keepFirst);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    // Smart shuffle: songs you have played less tend to come first.
    if (store.get('crimson_web_smart') === '1') {
      const key = new Map(rest.map((id) => [id, Math.random() ** (1 + (Number(getTrack(id)?.playCount) || 0))]));
      rest.sort((a, b) => key.get(b) - key.get(a));
    }
    // Avoid playing two songs by the same artist back to back.
    for (let i = 0; i < rest.length; i++) {
      const prev = getTrack(i === 0 ? keepFirst : rest[i - 1]);
      const cur = getTrack(rest[i]);
      if (!prev || !cur || !prev.artist || prev.artist !== cur.artist) continue;
      for (let j = i + 1; j < rest.length; j++) {
        const cand = getTrack(rest[j]);
        if (cand && cand.artist !== prev.artist) { [rest[i], rest[j]] = [rest[j], rest[i]]; break; }
      }
    }
    return keepFirst ? [keepFirst, ...rest] : rest;
  }

  function addToQueue(trackId, next = false) {
    if (!trackId || !getTrack(trackId)) return;
    if (!queue.length) {
      baseQueue = [trackId];
      queue = [trackId];
      queueIndex = -1;
    } else if (next) {
      const at = Math.max(0, queueIndex) + 1;
      queue.splice(at, 0, trackId);
    } else {
      queue.push(trackId);
    }
    if (!baseQueue.includes(trackId)) baseQueue.push(trackId);
    showToast(next ? 'Playing next' : 'Added to queue');
    renderNowPlaying();
  }

  function clearQueue() {
    if (!queue.length) return;
    const cur = queue[queueIndex] || null;
    queue = cur ? [cur] : [];
    baseQueue = cur ? [cur] : [];
    queueIndex = cur ? 0 : -1;
    showToast('Queue cleared');
    renderNowPlaying();
  }

  function removeFromQueue(index) {
    if (index < 0 || index >= queue.length) return;
    const wasCurrent = index === queueIndex;
    queue.splice(index, 1);
    baseQueue = baseQueue.filter((id) => queue.includes(id));
    if (wasCurrent) {
      if (!queue.length) {
        try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch {}
        currentTrackId = null; isPlaying = false; queueIndex = -1;
        updatePlayerUI();
        renderNowPlaying();
        showToast('Removed from queue');
        return;
      }
      queueIndex = Math.min(index, queue.length - 1);
      showToast('Removed from queue');
      playTrack(queue[queueIndex]);
      return;
    }
    if (index < queueIndex) queueIndex--;
    showToast('Removed from queue');
    renderNowPlaying();
  }

  let preloadTimer = 0;
  let audioStarting = false; // true from the click until sound starts
  let headAbort = null;

  /* On-device audio cache (Spotify-style): the song most likely to play next
     is downloaded in the background at low priority into Cache Storage, so
     Next, repeats and page reloads start from memory at once. */
  const AUDIO_CACHE_NAME = 'crimson-audio-v1';
  const AUDIO_CACHE_MAX = 100;
  const audioBlobUrls = new Map();
  const audioCachePending = new Map();
  const audioCacheKey = (trackId) => '/__crimson_audio/' + encodeURIComponent(String(trackId));

  function audioCacheAvailable() {
    return typeof caches !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  }
  function cachedAudioBlobUrl(trackId) {
    return audioBlobUrls.get(trackId) || '';
  }
  function rememberAudioBlobUrl(trackId, blob) {
    try {
      const old = audioBlobUrls.get(trackId);
      if (old) return old;
      const u = URL.createObjectURL(blob);
      audioBlobUrls.set(trackId, u);
      if (audioBlobUrls.size > 12) {
        const first = audioBlobUrls.keys().next().value;
        if (first && first !== trackId) {
          const firstUrl = audioBlobUrls.get(first);
          audioBlobUrls.delete(first);
          try { URL.revokeObjectURL(firstUrl); } catch {}
        }
      }
      return u;
    } catch { return ''; }
  }
  // Read a song from the persistent device cache without downloading it again.
  async function findCachedAudioBlobUrl(trackId) {
    const ready = cachedAudioBlobUrl(trackId);
    if (ready) return ready;
    if (!audioCacheAvailable()) return '';
    try {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const hit = await cache.match(audioCacheKey(trackId));
      if (!hit) return '';
      const blob = await hit.blob();
      if (!blob || blob.size < 1024) { try { await cache.delete(audioCacheKey(trackId)); } catch {} return ''; }
      return rememberAudioBlobUrl(trackId, blob);
    } catch { return ''; }
  }
  async function pruneAudioCache(cache) {
    try {
      const keys = await cache.keys();
      if (keys.length <= AUDIO_CACHE_MAX) return;
      for (let i = 0; i < keys.length - AUDIO_CACHE_MAX; i++) {
        await cache.delete(keys[i]);
        const m = /\/__crimson_audio\/([^/?#]+)/.exec(keys[i].url || '');
        if (m) {
          const id = decodeURIComponent(m[1]);
          const u = audioBlobUrls.get(id);
          if (u) { audioBlobUrls.delete(id); try { URL.revokeObjectURL(u); } catch {} }
        }
      }
    } catch {}
  }
  // True when a background download has most of its bytes already.
  function prefetchNearlyDone(job) {
    return !!(job && job.total > 0 && job.received / job.total >= 0.9);
  }
  async function waitForPrefetch(trackId, maxMs) {
    const job = activePrefetch;
    if (!job || job.id !== trackId || !job.promise) return '';
    let timer = 0;
    await Promise.race([
      job.promise.catch(() => {}),
      new Promise((resolve) => { timer = setTimeout(resolve, maxMs); })
    ]);
    if (timer) clearTimeout(timer);
    return cachedAudioBlobUrl(trackId);
  }
  function prepareTrackForPlayback(trackId) {
    if (!trackId || playbackTarget !== 'device' || !authSession) return null;
    if (!audioCacheAvailable() || audioCachePending.has(trackId) || audioBlobUrls.has(trackId)) return null;
    const url = trackStreamUrl(trackId);
    if (!url) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const job = { id: trackId, ctrl, received: 0, total: 0, promise: null };
    if (activePrefetch && activePrefetch.id !== trackId) {
      try { if (activePrefetch.ctrl) activePrefetch.ctrl.abort(); } catch {}
    }
    activePrefetch = job;
    const task = (async () => {
      try {
        const cache = await caches.open(AUDIO_CACHE_NAME);
        const key = audioCacheKey(trackId);
        const hit = await cache.match(key);
        if (hit) {
          const oldBlob = await hit.blob();
          if (oldBlob && oldBlob.size > 0) { rememberAudioBlobUrl(trackId, oldBlob); return; }
          try { await cache.delete(key); } catch {}
        }
        const res = await fetch(url, {
          cache: 'no-store',
          priority: 'low', // never slow down the song that is playing now
          signal: ctrl ? ctrl.signal : undefined
        });
        if (!res.ok) return;
        const len = Number(res.headers.get('Content-Length') || 0);
        if (len > 0) job.total = len;
        let blob;
        if (res.body && typeof res.body.getReader === 'function' && typeof Blob === 'function') {
          const reader = res.body.getReader();
          const parts = [];
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            const chunk = step.value;
            if (chunk && chunk.byteLength) { parts.push(chunk); job.received += chunk.byteLength; }
          }
          blob = new Blob(parts, { type: res.headers.get('Content-Type') || 'audio/mp4' });
        } else {
          blob = await res.blob();
          job.received = blob ? blob.size : 0;
        }
        if (!blob || blob.size < 1024) return;
        job.total = job.total || blob.size;
        job.received = blob.size;
        try {
          await cache.put(new Request(key, { method: 'GET' }), new Response(blob, { headers: { 'Content-Type': blob.type || 'audio/mp4', 'Content-Length': String(blob.size) } }));
          await pruneAudioCache(cache);
        } catch {}
        rememberAudioBlobUrl(trackId, blob);
      } catch {} finally {
        audioCachePending.delete(trackId);
        if (activePrefetch === job) activePrefetch = null;
      }
    })();
    job.promise = task;
    audioCachePending.set(trackId, task);
    return task;
  }
  function schedulePreload(delay = 900) {
    if (preloadTimer) clearTimeout(preloadTimer);
    preloadTimer = setTimeout(() => {
      preloadTimer = 0;
      preloadNextTrack();
    }, delay);
  }
  function bufferedAheadSeconds() {
    try {
      const b = audio.buffered;
      if (!b || !b.length) return 0;
      const t = audio.currentTime || 0;
      let ahead = 0;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= t + 0.5 && b.end(i) > t) ahead = Math.max(ahead, b.end(i) - t);
      }
      return ahead;
    } catch { return 0; }
  }
  function preloadNextTrack() {
    if (playbackTarget !== 'device' || !queue.length || !authSession) return;
    // Do not take tunnel bandwidth while the current song still fills its buffer.
    // Let the current song fill a big buffer first. Phones wait longer, so a download never cuts into the sound.
    if (currentTrackId && !audio.paused && (audio.readyState < 4 || bufferedAheadSeconds() < (perfLite ? 15 : 8))) {
      schedulePreload(1500);
      return;
    }
    // Keep the next songs and the previous one ready, one download at a time.
    // Phones and data saver keep the list short: the next song, then the song that plays.
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    const offsets = saveData ? [1] : perfLite ? [1, 0] : CLOUD ? [1, 0] : [1, 2, 3, -1, 0]; // 0 keeps the played song on the device
    for (const off of offsets) {
      let i = queueIndex + off;
      if (repeatMode === 'all') i = (i + queue.length) % queue.length;
      const id = queue[i];
      if (!id || audioBlobUrls.has(id)) continue;
      const task = prepareTrackForPlayback(id);
      // Continue with the following song only if this one succeeded (no retry loop).
      if (task) task.then(() => { if (audioBlobUrls.has(id)) schedulePreload(200); }).catch(() => {});
      return;
    }
  }
  function stopPreload() {
    if (preloadTimer) { clearTimeout(preloadTimer); preloadTimer = 0; }
    if (activePrefetch) {
      try { if (activePrefetch.ctrl) activePrefetch.ctrl.abort(); } catch {}
      audioCachePending.delete(activePrefetch.id);
      activePrefetch = null;
    }
  }

  /* Save the first part of many songs, so a first click starts from the device (sw.js joins it to the stream). */
  const HEAD_BYTES = 384 * 1024;
  const HEAD_MAX = 200;
  let headQueue = [];
  let headBusy = false;
  // MP4 heads are safe only when the whole index (moov) sits before the audio data.
  function hasIndexUpFront(b) {
    const v = new DataView(b);
    for (let p = 0; p + 8 <= b.byteLength;) {
      const size = v.getUint32(p);
      const box = String.fromCharCode(...new Uint8Array(b, p + 4, 4));
      if (box === 'moov') return size >= 8 && p + size <= b.byteLength;
      if (box === 'mdat' || size < 8) return false;
      p += size;
    }
    return false;
  }
  async function saveHead(cache, id) {
    const key = '/__crimson_head/' + encodeURIComponent(String(id));
    const url = trackStreamUrl(id);
    if (!url || await cache.match(key)) return;
    const res = await fetch(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` }, cache: 'no-store', priority: 'low', signal: headAbort.signal });
    const total = Number(((res.headers.get('Content-Range') || '').split('/')[1]) || 0);
    const type = res.headers.get('Content-Type') || '';
    if (res.status !== 206 || !total) return;
    if (/flac|wav/.test(type)) return; // the PC swaps these for a smaller copy later
    const buf = await res.arrayBuffer();
    if (/mp4|m4a/.test(type) && !hasIndexUpFront(buf)) return;
    const h = new Uint8Array(buf, 0, 10); // skip MP3s that start with large artwork (the PC makes a lean copy)
    if (h[0] === 73 && h[1] === 68 && h[2] === 51 && ((h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9]) > 200 * 1024) return;
    await cache.put(key, new Response(buf, { headers: { 'Content-Type': type, 'X-Total': String(total) } }));
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - HEAD_MAX))) await cache.delete(old);
  }
  async function pumpHeads() {
    if (headBusy) return;
    headBusy = true;
    try {
      const cache = await caches.open('crimson-head-v1');
      while (headQueue.length && authSession && playbackTarget === 'device') {
        // The song that is playing gets the bandwidth first.
        if (!audio.paused && bufferedAheadSeconds() < 15) { setTimeout(pumpHeads, 1500); break; }
        if (audioStarting && !audio.paused) { setTimeout(pumpHeads, 1500); break; }
        headAbort = new AbortController();
        await saveHead(cache, headQueue.shift()).catch(() => {});
      }
    } catch {}
    headBusy = false;
  }
  function queueHeads(ids) {
    if (CLOUD || !audioCacheAvailable() || !('serviceWorker' in navigator)) return;
    if ((navigator.connection && navigator.connection.saveData) || store.get('crimson_web_saver') === '1') return;
    headQueue = [...new Set([...ids, ...headQueue])].slice(0, 60);
    pumpHeads();
  }

  // Ask the PC to prepare MP4/M4A files before the play click. The request only
  // asks for 2 bytes, but the server uses it to finish the faststart remux early.
  const warmedTracks = new Set();
  let warmTimer = 0;
  let warmCandidate = '';
  function warmTrack(trackId) {
    if (!trackId || !authSession || trackId === currentTrackId) return;
    queueHeads([trackId]);
    // Hover or touch: start downloading the song now, unless the current one still needs the bandwidth.
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    if (CLOUD) return; // no downloads on hover: they count against the monthly allowance
    if (!saveData && (audio.paused || bufferedAheadSeconds() >= 15)) prepareTrackForPlayback(trackId);
    if (warmedTracks.has(trackId)) return;
    const t = getTrack(trackId);
    if (!t) return;
    const ext = String(t.path || '').toLowerCase().split(/[?#]/)[0].split('.').pop();
    if (ext !== 'm4a' && ext !== 'mp4' && ext !== 'flac' && ext !== 'wav') return;
    const url = trackStreamUrl(trackId);
    if (!url) return;
    if (warmedTracks.size > 200) warmedTracks.clear();
    warmedTracks.add(trackId);
    try {
      fetch(url, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' })
        .then((r) => { try { if (r && r.body && r.body.cancel) r.body.cancel(); } catch {} })
        .catch(() => {});
    } catch {}
  }

  function endSleepTimer() {
    if (!sleepTimerId) return;
    clearTimeout(sleepTimerId);
    sleepTimerId = null;
    sleepTimerEndsAt = 0;
    if (playbackTarget === 'pc') sendPcCommand({ action: 'pause' });
    else audio.pause();
    showToast('Sleep timer ended — playback paused');
  }

  function setSleepTimer(minutes) {
    if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null; }
    sleepTimerEndsAt = 0;
    if (!minutes) { showToast('Sleep timer off'); return; }
    sleepTimerEndsAt = Date.now() + minutes * 60000;
    sleepTimerId = setTimeout(endSleepTimer, minutes * 60000);
    showToast(`Sleep timer set for ${minutes} min`);
  }

  function toggleShuffle() {
    isShuffle = !isShuffle;
    try { store.set('crimson_web_shuffle', isShuffle ? '1' : '0'); } catch {}
    if (queue.length) {
      const cur = queue[queueIndex];
      queue = isShuffle ? shuffleArray(baseQueue, cur) : [...baseQueue];
      queueIndex = cur ? queue.indexOf(cur) : 0;
    }
    try { persistSettingsSoon(); } catch {}
    updatePlayerUI();
    renderNowPlaying();
  }

  function cycleRepeat() {
    repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    try { store.set('crimson_web_repeat', repeatMode); } catch {}
    try { persistSettingsSoon(); } catch {}
    updatePlayerUI();
  }

  function toggleLike(trackId) {
    if (!trackId) { showToast('No song playing'); return; }
    if (!Array.isArray(library.favorites)) library.favorites = [];
    const idx = library.favorites.indexOf(trackId);
    if (idx >= 0) library.favorites.splice(idx, 1);
    else library.favorites.push(trackId);
    scheduleCloudPush();
    updatePlayerUI();
    renderSidebar();
    renderTrackRows();
    if (currentView.type === 'stats') renderMain();
  }

  /* ============================================================
     MEDIA SESSION & POSITION
  ============================================================ */
  function updatePositionState() {
    if (!navigator.mediaSession?.setPositionState || !isFinite(audio.duration) || !(audio.duration > 0)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(audio.currentTime || 0, audio.duration)
      });
    } catch {}
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const track = getTrack(currentTrackId);
    if (!track) return;
    const art = trackCoverUrl(track);
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Unknown Title',
        artist: track.artist || 'Unknown Artist',
        album: track.album || 'CrimsonPlayer',
        artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      updatePositionState();
    } catch {}
  }

  function wireMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
      navigator.mediaSession.setActionHandler('nexttrack', nextTrack);
      navigator.mediaSession.setActionHandler('seekbackward', () => { audio.currentTime = Math.max(0, audio.currentTime - 10); });
      navigator.mediaSession.setActionHandler('seekforward', () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); });
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d && typeof d.seekTime === 'number' && isFinite(audio.duration)) audio.currentTime = d.seekTime;
      });
    } catch {}
  }

  /* ============================================================
     VIEWS & NAVIGATION
  ============================================================ */
  function navigateTo(view, push = true) {
    if (push) {
      navHistory = navHistory.slice(0, navIdx + 1);
      navHistory.push(view);
      navIdx++;
    }
    currentView = view;
    playlistSearch = '';
    try { renderSidebar(); } catch (err) { console.warn('renderSidebar error:', err); }
    renderMain();
    updateNavButtons();
    syncMobileNav();
  }

  function updateNavButtons() {
    const b = document.getElementById('nav-back');
    const f = document.getElementById('nav-forward');
    if (b) b.disabled = navIdx <= 0;
    if (f) f.disabled = navIdx >= navHistory.length - 1;
  }

  function syncMobileNav() {
    document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
      const tab = btn.dataset.mobTab;
      const active =
        (tab === 'home' && currentView.type === 'home') ||
        (tab === 'search' && currentView.type === 'search') ||
        (tab === 'library' && ['library', 'playlist', 'favorites', 'recent', 'mostplayed', 'artists', 'albums', 'genres', 'genre', 'album', 'artist', 'radio'].includes(currentView.type)) ||
        (tab === 'account' && currentView.type === 'account');
      btn.classList.toggle('active', active);
    });
  }

  function renderSidebar() {
    const scroll = document.getElementById('library-scroll');
    if (!scroll) return;
    const q = sidebarQuery.trim().toLowerCase();
    const items = [];

    const allTracks = library.tracks || [];
    const builtins = [
      { type: 'favorites', title: 'Liked Songs', sub: `${(library.favorites || []).length} songs`, cls: 'cover-liked', icon: '♥' },
      { type: 'recent', title: 'Recently Played', sub: `${(library.recentlyPlayed || []).length} songs`, cls: 'cover-recent', icon: '⏱' },
      { type: 'mostplayed', title: 'Most Played', sub: 'Top tracks', cls: 'cover-popular', icon: '🔥' },
      { type: 'artists', title: 'Artists', sub: `${new Set(allTracks.map((t) => t.artist || 'Unknown Artist')).size} artists`, cls: 'cover-artist', icon: '🎤' },
      { type: 'albums', title: 'Albums', sub: `${new Set(allTracks.map((t) => t.album || 'Unknown Album')).size} albums`, cls: 'cover-album', icon: '💿' },
      { type: 'genres', title: 'Genres & Moods', sub: 'Browse by style', cls: 'cover-genre', icon: '🎭' },
      { type: 'radio', title: 'Radio', sub: 'Live stations', cls: 'cover-radio', icon: '📻' },
      { type: 'stats', title: 'Listening Stats', sub: 'Plays and top songs', cls: 'cover-popular', icon: '📊' }
    ];
    if (sidebarFilter === 'all') {
      builtins.forEach((b) => {
        if (q && !b.title.toLowerCase().includes(q)) return;
        const active = currentView.type === b.type;
        items.push(`<button type="button" class="library-item${active ? ' active' : ''}" data-nav='${JSON.stringify({ type: b.type })}'>
          <div class="library-item-cover ${b.cls}">${b.icon}</div>
          <div class="library-item-meta">
            <div class="library-item-title">${b.title}</div>
            <div class="library-item-subtitle">${b.sub}</div>
          </div>
        </button>`);
      });
    }

    const pls = (library.playlists || []).filter((pl) => !q || (pl.name || '').toLowerCase().includes(q));
    const pinned = pls.filter((p) => p.pinned);
    const unpinned = pls.filter((p) => !p.pinned);
    const renderPl = (pl) => {
      const active = currentView.type === 'playlist' && currentView.id === pl.id;
      const cov = playlistCoverUrl(pl);
      const style = !cov && pl.color ? `background:linear-gradient(135deg,${escapeHtml(pl.color)},#181818);` : '';
      const count = playlistTracks(pl).length;
      return `<button type="button" class="library-item${active ? ' active' : ''}" data-nav='${escapeHtml(JSON.stringify({ type: 'playlist', id: pl.id }))}'>
        <div class="library-item-cover cover-playlist" style="${style}"><span class="cover-fallback" aria-hidden="true">♪</span>${cov ? coverImgTag(pl, 'playlist') : ''}</div>
        <div class="library-item-meta">
          <div class="library-item-title">${escapeHtml(pl.name)}</div>
          <div class="library-item-subtitle">Playlist • ${count} song${count === 1 ? '' : 's'}</div>
        </div>
      </button>`;
    };

    if (sidebarFilter !== 'folders') {
      pinned.forEach((pl) => items.push(renderPl(pl)));
      if (pinned.length && unpinned.length) items.push('<div class="pinned-sep"></div>');
      unpinned.filter((pl) => !pl.folderId).forEach((pl) => items.push(renderPl(pl)));
    }

    (library.playlistFolders || []).forEach((folder) => {
      const inFolder = unpinned.filter((pl) => pl.folderId === folder.id);
      if (!inFolder.length && sidebarFilter !== 'folders') return;
      items.push(`<div class="folder-header">📁 ${escapeHtml(folder.name)}</div>`);
      inFolder.forEach((pl) => items.push(renderPl(pl)));
    });

    scroll.innerHTML = items.join('') || '<div class="empty-state">No playlists yet</div>';
    scroll.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => navigateTo(JSON.parse(btn.dataset.nav)));
    });
    // Keep the mobile Library tab copy in sync when it is visible.
    const mobList = document.getElementById('mob-lib-list');
    if (mobList) {
      mobList.innerHTML = scroll.innerHTML;
      mobList.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => navigateTo(JSON.parse(b.dataset.nav))));
    }
  }

  function baseViewTracks(view) {
    if (view.type === 'playlist') {
      const pl = (library.playlists || []).find((p) => p.id === view.id);
      if (!pl) return [];
      return playlistTracks(pl);
    }
    if (view.type === 'favorites') return (library.favorites || []).map(getTrack).filter(Boolean);
    if (view.type === 'recent') return (library.recentlyPlayed || []).map(getTrack).filter(Boolean);
    if (view.type === 'mostplayed') return [...(library.tracks || [])].sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 100);
    if (view.type === 'artist') {
      const q = String(view.name || '').toLowerCase();
      return (library.tracks || []).filter((t) => String(t.artist || '').toLowerCase().includes(q));
    }
    if (view.type === 'album') {
      return (library.tracks || []).filter((t) => (t.album || 'Unknown Album') === view.name);
    }
    if (view.type === 'genre') {
      return (library.tracks || []).filter((t) => String(t.genre || 'Unknown Genre') === view.name);
    }
    if (view.type === 'search') {
      const q = topSearch.trim().toLowerCase();
      if (!q) return [];
      return (library.tracks || []).filter((t) => matchesQuery(t, q));
    }
    return library.tracks || [];
  }

  function renderMain() {
    const mainEl = document.getElementById('main-content');
    if (!mainEl) return;

    if (currentView.type === 'account') {
      renderAccountView(mainEl);
      return;
    }

    if (currentView.type === 'settings') {
      renderSettingsView(mainEl);
      return;
    }

    if (currentView.type === 'library') {
      renderMobileLibraryView(mainEl);
      return;
    }

    if (currentView.type === 'stats') {
      renderStatsView(mainEl);
      return;
    }

    if (currentView.type === 'artists' || currentView.type === 'albums' || currentView.type === 'genres') {
      renderBrowseView(mainEl, currentView.type);
      return;
    }

    if (currentView.type === 'radio') {
      renderRadioView(mainEl);
      return;
    }

    if (currentView.type === 'home') {
      applyHeroColorsFromImage('', '');
      const h = new Date().getHours();
      const greet = h < 5 ? 'Late night session' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
      const shortcuts = [
        { type: 'favorites', title: 'Liked Songs', cls: 'cover-liked', icon: '♥' },
        { type: 'recent', title: 'Recently Played', cls: 'cover-recent', icon: '⏱' },
        { type: 'mostplayed', title: 'Most Played', cls: 'cover-popular', icon: '🔥' },
        ...(library.playlists || []).slice(0, 5).map((p) => ({ type: 'playlist', id: p.id, title: p.name, pl: p }))
      ].slice(0, 8);

      const recent = (library.recentlyPlayed || []).map(getTrack).filter(Boolean).slice(0, 8);
      visibleTracks = library.tracks || [];

      mainEl.innerHTML = `
        <div class="home-content">
          <h1 class="greeting">${greet}</h1>
          ${!authSession ? `<div class="account-card" style="margin:0 0 20px;">
            <h2>Welcome to CrimsonPlayer Web</h2>
            <p class="account-sub">Sign in with your CrimsonPlayer Supabase account to load your playlists, Liked Songs, synced lyrics, and stream music directly from your PC anywhere.</p>
            <button type="button" class="play-btn" id="home-signin-btn">Sign In / Connect PC</button>
          </div>` : ''}
          <div class="shortcut-grid">
            ${shortcuts.map((s) => {
              const cov = s.pl ? playlistCoverUrl(s.pl) : '';
              const st = !cov && s.pl && s.pl.color ? `background:linear-gradient(135deg,${escapeHtml(s.pl.color)},#181818);` : '';
              return `<button type="button" class="shortcut-card" data-nav='${escapeHtml(JSON.stringify(s.id ? { type: 'playlist', id: s.id } : { type: s.type }))}'>
                <div class="shortcut-cover ${s.cls || 'cover-playlist'}" style="${st}"><span class="cover-fallback" aria-hidden="true">${cov ? '♪' : (s.icon || '♪')}</span>${cov ? coverImgTag(s.pl, 'playlist') : ''}</div>
                <span class="shortcut-title">${escapeHtml(s.title)}</span>
              </button>`;
            }).join('')}
          </div>
          <div class="section-header"><h2>Vibe mixes</h2><span class="section-sub">Built from your library</span></div>
          <div class="vibe-grid">
            ${MOOD_SPLITS.map((m) => `<button type="button" class="vibe-card" data-vibe="${m.key}" style="--vibe:${m.color};">
              <span class="vibe-icon">${m.icon}</span>
              <span class="vibe-name">${m.name}</span>
              <span class="vibe-sub">${vibeDesc(m.key)}</span>
            </button>`).join('')}
          </div>
          ${recent.length ? `
            <div class="section-header"><h2>Recently Played</h2></div>
            <div class="card-row">
              ${recent.map((t) => {
                const cov = trackCoverUrl(t);
                return `<button type="button" class="card" data-play-card="${escapeHtml(t.id)}">
                  <div class="card-cover" style="${cov ? `background-image:url('${escapeHtml(cov)}');` : `background:${generateGradient(t.id)};`}">${cov ? '' : '♪'}</div>
                  <div class="card-title">${escapeHtml(t.title || 'Unknown')}</div>
                  <div class="card-subtitle">${escapeHtml(t.artist || 'Unknown Artist')}</div>
                </button>`;
              }).join('')}
            </div>
          ` : ''}
          <div class="section-header">
            <h2>Your Songs (${visibleTracks.length})</h2>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <select id="track-sort" class="inline-search" style="min-width:110px;" aria-label="Sort tracks">${sortOptionsHtml()}</select>
              <button type="button" class="pill-btn ${groupRemixes ? 'active' : ''}" id="btn-group-remixes">Group Remixes</button>
            </div>
          </div>
          <div class="track-list" id="track-list"></div>
        </div>
      `;
      safeOn('home-signin-btn', 'click', () => navigateTo({ type: 'account' }));
      mainEl.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => navigateTo(JSON.parse(b.dataset.nav))));
      mainEl.querySelectorAll('[data-play-card]').forEach((c) => c.addEventListener('click', () => playTrack(c.dataset.playCard, recent)));
      mainEl.querySelectorAll('[data-vibe]').forEach((c) => c.addEventListener('click', () => playMood(c.dataset.vibe)));
      wireGroupRemixToggle();
      renderTrackRows();
      return;
    }

    let title = 'Songs';
    let subtitle = 'Collection';
    let covUrl = '';
    let plColor = '';
    if (currentView.type === 'playlist') {
      const pl = (library.playlists || []).find((p) => p.id === currentView.id);
      if (!pl) { navigateTo({ type: 'home' }, false); return; }
      title = pl.name;
      subtitle = pl.description || 'Playlist';
      covUrl = playlistCoverUrl(pl);
      plColor = pl.color || '';
    } else if (currentView.type === 'favorites') {
      title = 'Liked Songs';
    } else if (currentView.type === 'recent') {
      title = 'Recently Played';
    } else if (currentView.type === 'mostplayed') {
      title = 'Most Played';
    } else if (currentView.type === 'artist') {
      title = currentView.name;
      subtitle = 'Artist';
    } else if (currentView.type === 'album') {
      title = currentView.name;
      subtitle = 'Album';
    } else if (currentView.type === 'search') {
      title = topSearch ? `Results for "${topSearch}"` : 'Search';
      subtitle = 'Search library';
    } else if (currentView.type === 'genre') {
      title = currentView.name;
      subtitle = 'Genre';
    }

    const baseList = viewTracksFor(currentView);
    if (!covUrl && baseList.length) covUrl = trackCoverUrl(baseList.find((t) => t.cover));
    if (currentView.type === 'artist') {
      const apfp = artistPfpUrl(currentView.name);
      if (apfp) covUrl = apfp;
    }
    applyHeroColorsFromImage(covUrl, plColor);

    mainEl.innerHTML = `
      <div class="view-header">
        <div class="view-header-cover" style="${covUrl ? `background-image:url('${escapeHtml(covUrl)}');` : `background:${generateGradient(title)};`}">${covUrl ? '' : '♪'}</div>
        <div class="view-header-info">
          <div class="view-type">${escapeHtml(subtitle)}</div>
          <h1 class="view-title">${escapeHtml(title)}</h1>
          <div class="view-meta">${baseList.length} song${baseList.length === 1 ? '' : 's'}</div>
          ${currentView.type === 'artist' ? artistHeaderExtra(currentView.name) : ''}
        </div>
      </div>
      <div class="playlist-lower">
        <div class="playlist-toolbar">
          <button type="button" class="play-btn" id="btn-play-view">▶ Play</button>
          <button type="button" class="pill-btn" id="btn-shuffle-view">🔀 Shuffle</button>
          <select id="track-sort" class="inline-search" style="min-width:110px;" aria-label="Sort tracks">${sortOptionsHtml()}</select>
          <button type="button" class="pill-btn ${groupRemixes ? 'active' : ''}" id="btn-group-remixes">Group Remixes</button>
          <input type="text" class="inline-search" id="inline-search" placeholder="Filter songs..." value="${escapeHtml(playlistSearch)}">
        </div>
        <div class="track-list" id="track-list"></div>
      </div>
    `;
    safeOn('btn-play-view', 'click', () => {
      if (visibleTracks.length) playTrack(visibleTracks[0].id, visibleTracks);
    });
    safeOn('btn-shuffle-view', 'click', () => {
      if (!visibleTracks.length) return;
      const pick = visibleTracks[Math.floor(Math.random() * visibleTracks.length)];
      if (!isShuffle) {
        isShuffle = true;
        try { store.set('crimson_web_shuffle', '1'); } catch {}
        updatePlayerUI();
      }
      baseQueue = visibleTracks.map((t) => t.id);
      queue = shuffleArray(baseQueue, pick.id);
      queueIndex = queue.indexOf(pick.id);
      playTrack(pick.id);
    });
    safeOn('btn-edit-artist', 'click', () => editArtist(currentView.name));
    safeOn('inline-search', 'input', (e) => { playlistSearch = e.target.value; renderTrackRows(); });
    wireGroupRemixToggle();
    renderTrackRows();
  }

  function sortOptionsHtml() {
    const opts = [['default', 'Default'], ['title', 'Title'], ['artist', 'Artist'], ['album', 'Album'], ['plays', 'Most played'], ['duration', 'Longest']];
    return opts.map(([v, l]) => `<option value="${v}" ${sortBy === v ? 'selected' : ''}>${l}</option>`).join('');
  }

  function wireGroupRemixToggle() {
    const btn = document.getElementById('btn-group-remixes');
    if (!btn) return;
    btn.onclick = () => {
      groupRemixes = !groupRemixes;
      btn.classList.toggle('active', groupRemixes);
      renderTrackRows();
    };
  }

  let trackCoverObserver = null;
  function initTrackCoverObserver() {
    if (trackCoverObserver) return trackCoverObserver;
    if (!('IntersectionObserver' in window)) return null;
    trackCoverObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const img = entry.target.querySelector('img[data-src]');
        if (img) { img.src = img.dataset.src; img.removeAttribute('data-src'); }
        try { trackCoverObserver.unobserve(entry.target); } catch {}
      });
    }, { rootMargin: '300px 0px' });
    return trackCoverObserver;
  }
  function hydrateTrackCovers(root) {
    const obs = initTrackCoverObserver();
    (root || document).querySelectorAll('.track-cover[data-cover]').forEach((el) => {
      const img = el.querySelector('img[data-src]');
      if (!img) return;
      const rect = el.getBoundingClientRect();
      const inView = rect.top < (window.innerHeight || 800) + 300 && rect.bottom > -300;
      if (inView) {
        img.src = img.dataset.src;
        img.removeAttribute('data-src');
        if (obs) { try { obs.unobserve(el); } catch {} }
      } else if (obs) {
        obs.observe(el);
      } else {
        img.src = img.dataset.src;
        img.removeAttribute('data-src');
      }
    });
  }

  function renderTrackRows() {
    const listEl = document.getElementById('track-list');
    if (!listEl) return;
    let tracks = viewTracksFor(currentView);
    if (playlistSearch.trim()) {
      const q = playlistSearch.trim().toLowerCase();
      tracks = tracks.filter((t) => matchesQuery(t, q));
    }
    if (sortBy === 'title') tracks = [...tracks].sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    else if (sortBy === 'artist') tracks = [...tracks].sort((a, b) => String(a.artist || '').localeCompare(String(b.artist || '')) || String(a.title || '').localeCompare(String(b.title || '')));
    else if (sortBy === 'album') tracks = [...tracks].sort((a, b) => String(a.album || '').localeCompare(String(b.album || '')) || String(a.title || '').localeCompare(String(b.title || '')));
    else if (sortBy === 'duration') tracks = [...tracks].sort((a, b) => (b.duration || 0) - (a.duration || 0));
    else if (sortBy === 'plays') tracks = [...tracks].sort((a, b) => (b.playCount || 0) - (a.playCount || 0));
    visibleTracks = tracks;
    queueHeads(tracks.slice(0, 30).map((t) => t.id));
    if (!tracks.length) {
      const msg = currentView.type === 'search' && !topSearch.trim()
        ? 'Type a song, artist or album in the search bar.'
        : currentView.type === 'search'
          ? `No songs match "${escapeHtml(topSearch.trim())}".`
          : authSession ? 'No songs here yet.' : 'Sign in from Account to view and play your library.';
      listEl.innerHTML = `<div class="empty-state">${msg}</div>`;
      return;
    }

    const displayItems = groupRemixes
      ? buildRemixDisplayItems(tracks)
      : tracks.map((t, i) => ({ type: 'track', track: t, num: String(i + 1), remixCount: 0, expanded: false }));

    const favs = new Set(library.favorites || []);
    listEl.innerHTML = displayItems.map((item) => {
      const t = item.track;
      const cov = trackCoverUrl(t);
      const isCur = t.id === currentTrackId;
      const isChild = item.type === 'remix';
      const liked = favs.has(t.id);
      const remixPill = item.remixCount > 0
        ? `<button type="button" class="remix-pill" data-remix-toggle="${escapeHtml(t.id)}">${item.remixCount} remix${item.remixCount === 1 ? '' : 'es'} ${item.expanded ? '▴' : '▾'}</button>`
        : '';
      return `<div class="track-row${isCur ? ' current' : ''}${isChild ? ' remix-child' : ''}" data-track-id="${escapeHtml(t.id)}">
        <div class="track-num">${isCur && isPlaying ? '♪' : item.num}</div>
        <div class="track-cover" data-cover="${escapeHtml(cov)}" style="${cov ? '' : `background:${generateGradient(t.id)};`}" >${cov ? `<img data-src="${escapeHtml(cov)}" alt="" loading="lazy" decoding="async" class="track-cover-img">` : ''}</div>
        <div class="track-meta">
          <div class="track-title-line"><span class="track-title">${trackTitleHtml(t)}</span>${remixPill}</div>
          <div class="track-artist"><button type="button" class="artist-link" data-artist="${escapeHtml(t.artist || 'Unknown Artist')}">${escapeHtml(t.artist || 'Unknown Artist')}</button></div>
        </div>
        <div class="track-plays">${t.playCount || 0}</div>
        <div class="track-duration">${formatTime(t.duration)}</div>
        <button type="button" class="row-action-btn" data-queue-next="${escapeHtml(t.id)}" title="Play next" aria-label="Play next">⤴</button>
        <button type="button" class="row-action-btn" data-queue-add="${escapeHtml(t.id)}" title="Add to queue" aria-label="Add to queue">＋</button>
        <button type="button" class="row-action-btn" data-add-playlist="${escapeHtml(t.id)}" title="Add to playlist" aria-label="Add to playlist">☰</button>
        <button type="button" class="row-like-btn${liked ? ' liked' : ''}" data-like-id="${escapeHtml(t.id)}" aria-label="Like">${liked ? '♥' : '♡'}</button>
      </div>`;
    }).join('');

    listEl.querySelectorAll('.track-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-remix-toggle], [data-like-id], [data-artist], [data-queue-next], [data-queue-add], [data-add-playlist]')) return;
        playTrack(row.dataset.trackId, visibleTracks);
      });
    });
    listEl.querySelectorAll('[data-remix-toggle]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.remixToggle;
        if (expandedRemixes.has(id)) expandedRemixes.delete(id);
        else expandedRemixes.add(id);
        renderTrackRows();
      });
    });
    listEl.querySelectorAll('[data-queue-next]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); addToQueue(btn.dataset.queueNext, true); });
    });
    listEl.querySelectorAll('[data-queue-add]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); addToQueue(btn.dataset.queueAdd, false); });
    });
    listEl.querySelectorAll('[data-add-playlist]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openAddToPlaylist(btn.dataset.addPlaylist); });
    });
    listEl.querySelectorAll('[data-like-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleLike(btn.dataset.likeId); });
    });
    listEl.querySelectorAll('[data-artist]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); navigateTo({ type: 'artist', name: btn.dataset.artist }); });
    });
    hydrateTrackCovers(listEl);
  }

  function formatLongTime(sec) {
    if (!sec || !isFinite(sec) || sec < 0) return '0:00';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return formatTime(sec);
  }

  function renderStatsView(mainEl) {
    applyHeroColorsFromImage('', '');
    const tracks = library.tracks || [];
    const totalPlays = tracks.reduce((s, t) => s + (Number(t.playCount) || 0), 0);
    const totalSec = tracks.reduce((s, t) => s + (Number(t.duration) || 0), 0);
    const topTracks = [...tracks].sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).filter((t) => (t.playCount || 0) > 0).slice(0, 10);
    const artistMap = new Map();
    tracks.forEach((t) => {
      const a = t.artist || 'Unknown Artist';
      if (!artistMap.has(a)) artistMap.set(a, { name: a, plays: 0, songs: 0 });
      const e = artistMap.get(a);
      e.plays += Number(t.playCount) || 0;
      e.songs += 1;
    });
    const topArtists = [...artistMap.values()].sort((a, b) => b.plays - a.plays).slice(0, 10);
    const card = (label, value) => `<div class="account-card" style="padding:14px 16px;"><div style="font-size:12px;color:var(--text-dim);">${label}</div><div style="font-size:22px;font-weight:700;margin-top:4px;">${value}</div></div>`;
    mainEl.innerHTML = `
      <div class="home-content">
        <div class="section-header"><h2>Listening Stats</h2></div>
        <button type="button" class="wrapped-launch-card" id="btn-open-wrapped">
          <span class="wrapped-launch-icon">✨</span>
          <span class="wrapped-launch-text"><span class="wrapped-launch-title">Crimson Wrapped</span><span class="wrapped-launch-desc">Your listening story: total time, top artists, top songs and audio aura</span></span>
          <span class="wrapped-launch-cta">Open →</span>
        </button>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px;">
          ${card('Songs in library', tracks.length)}
          ${card('Total plays', totalPlays)}
          ${card('Library time', formatLongTime(totalSec))}
          ${card('Artists', artistMap.size)}
        </div>
        <div class="section-header"><h2>Top Songs</h2></div>
        ${topTracks.length ? `<div class="track-list">${topTracks.map((t, i) => `<div class="track-row stats-row" data-stat-track="${escapeHtml(t.id)}"><div class="track-num">${i + 1}</div><div class="track-cover" style="background:${generateGradient(t.id)};">${trackCoverUrl(t) ? `<img class="track-cover-img" src="${escapeHtml(trackCoverUrl(t))}" alt="" loading="lazy" decoding="async">` : ''}</div><div class="track-meta"><div class="track-title-line"><span class="track-title">${escapeHtml(t.title || 'Unknown')}</span></div><div class="track-artist">${escapeHtml(t.artist || 'Unknown Artist')}</div></div><div class="track-plays">${t.playCount || 0} plays</div><div class="track-duration">${formatTime(t.duration)}</div></div>`).join('')}</div>` : '<div class="empty-state">Play some songs to see stats.</div>'}
        <div class="section-header"><h2>Top Artists</h2></div>
        ${topArtists.length ? `<div class="track-list">${topArtists.map((a, i) => `<div class="track-row stats-row" data-stat-artist="${escapeHtml(a.name)}"><div class="track-num">${i + 1}</div><div class="track-meta"><div class="track-title-line"><span class="track-title">${escapeHtml(a.name)}</span></div><div class="track-artist">${a.songs} song${a.songs === 1 ? '' : 's'}</div></div><div class="track-plays">${a.plays} plays</div></div>`).join('')}</div>` : ''}
      </div>
    `;
    safeOn('btn-open-wrapped', 'click', openWrapped);
    mainEl.querySelectorAll('[data-stat-track]').forEach((row) => row.addEventListener('click', () => playTrack(row.dataset.statTrack, topTracks)));
    mainEl.querySelectorAll('[data-stat-artist]').forEach((row) => row.addEventListener('click', () => navigateTo({ type: 'artist', name: row.dataset.statArtist })));
  }

  function renderMobileLibraryView(mainEl) {
    applyHeroColorsFromImage('', '');
    mainEl.innerHTML = `
      <div class="home-content">
        <div class="section-header"><h2>Your Library</h2></div>
        <div class="mob-lib-tools">
          <div class="library-search" style="padding:0;"><input type="text" id="mob-lib-search" placeholder="Search in library" spellcheck="false" autocomplete="off" value="${escapeHtml(sidebarQuery)}"></div>
          <div class="library-chips" id="mob-lib-chips">
            <button type="button" class="library-chip${sidebarFilter === 'all' ? ' active' : ''}" data-mob-lib-filter="all">All</button>
            <button type="button" class="library-chip${sidebarFilter === 'playlists' ? ' active' : ''}" data-mob-lib-filter="playlists">Playlists</button>
            <button type="button" class="library-chip${sidebarFilter === 'folders' ? ' active' : ''}" data-mob-lib-filter="folders">Folders</button>
          </div>
        </div>
        <div id="mob-lib-list" class="library-scroll" style="padding:0;"></div>
      </div>
    `;
    const dst = document.getElementById('mob-lib-list');
    const src = document.getElementById('library-scroll');
    if (dst && src) {
      dst.innerHTML = src.innerHTML;
      dst.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => navigateTo(JSON.parse(b.dataset.nav))));
    }
    safeOn('mob-lib-search', 'input', (e) => {
      sidebarQuery = e.target.value;
      const desk = document.getElementById('library-search-input');
      if (desk) desk.value = sidebarQuery;
      renderSidebar();
    });
    mainEl.querySelectorAll('[data-mob-lib-filter]').forEach((chip) => chip.addEventListener('click', () => {
      sidebarFilter = chip.dataset.mobLibFilter || 'all';
      mainEl.querySelectorAll('[data-mob-lib-filter]').forEach((c) => c.classList.toggle('active', c === chip));
      document.querySelectorAll('#library-chips .library-chip').forEach((c) => c.classList.toggle('active', c.dataset.libFilter === sidebarFilter));
      renderSidebar();
    }));
  }

  function switchRowHtml(title, desc, id, checked) {
    return `<div class="setting-row">
      <div class="setting-info"><div class="setting-switch-title">${title}</div><div class="setting-desc">${desc}</div></div>
      <label class="eq-switch"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''} aria-label="${title}"><span class="eq-switch-track"></span></label>
    </div>`;
  }

  function renderSettingsView(mainEl) {
    applyHeroColorsFromImage('', '');
    const themes = [
      { id: 'crimson', name: 'Crimson Dark', desc: 'Deep red on black', preview: ['#000000', '#181818', '#e11d48'] },
      { id: 'oled', name: 'OLED Pure Black', desc: 'True black surfaces', preview: ['#000000', '#050505', '#e11d48'] },
      { id: 'midnight', name: 'Midnight Slate', desc: 'Navy and cyan', preview: ['#040814', '#0f1a33', '#22d3ee'] },
      { id: 'chameleon', name: 'Chameleon Adaptive', desc: 'Accent follows cover art', preview: ['#0a0a0a', '#1a1a1a', '#e11d48'] }
    ];
    const accentSwatches = [
      { id: 'crimson', name: 'Crimson' }, { id: 'emerald', name: 'Emerald' }, { id: 'ocean', name: 'Ocean' },
      { id: 'violet', name: 'Violet' }, { id: 'amber', name: 'Amber' }, { id: 'rose', name: 'Rose' }, { id: 'mono', name: 'Slate' }
    ];
    const activeSwatch = !appearance.customAccent && !chameleonEnabled ? currentTheme : '';
    const eqLabels = ['60 Hz', '250 Hz', '1 kHz', '4 kHz', '8 kHz', '16 kHz'];
    const sleepLeft = sleepTimerEndsAt > Date.now() ? Math.ceil((sleepTimerEndsAt - Date.now()) / 60000) : 0;
    const selOpt = (val, label, current) => `<option value="${val}" ${current === val ? 'selected' : ''}>${label}</option>`;
    mainEl.innerHTML = `
      <div class="view-header settings-hero">
        <div class="view-header-info">
          <div class="view-type">Settings</div>
          <h1 class="view-title">Appearance</h1>
          <div class="view-meta">Customize the look, layout and sound of CrimsonPlayer Web</div>
        </div>
      </div>
      <div class="settings-body">
        <div class="settings-section">
          <h3>Theme</h3>
          <div class="theme-grid">
            ${themes.map((t) => {
              const active = t.id === 'chameleon' ? chameleonEnabled : (!chameleonEnabled && appearance.uiTheme === t.id);
              return `<button type="button" class="theme-card${active ? ' active' : ''}" data-ui-theme="${t.id}">
                <div class="theme-preview" style="background:${t.preview[0]};">
                  <span class="theme-swatch" style="background:${t.preview[0]};"></span>
                  <span class="theme-swatch" style="background:${t.preview[1]};"></span>
                  <span class="theme-swatch accent" style="background:${t.preview[2]};"></span>
                </div>
                <div class="theme-name">${t.name}</div>
                <div class="theme-desc">${t.desc}</div>
              </button>`;
            }).join('')}
          </div>
          <div class="appearance-block">
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Accent color</div><div class="setting-desc">Color for buttons, highlights and active items</div></div>
              <div class="color-row">
                <div class="color-swatches" id="accent-swatches">
                  ${accentSwatches.map((s) => `<button type="button" class="color-swatch${activeSwatch === s.id ? ' active' : ''}" data-accent-swatch="${s.id}" title="${s.name}" aria-label="${s.name} accent" style="background:rgb(${THEME_COLORS[s.id].join(',')});"></button>`).join('')}
                </div>
                <input type="color" id="accent-custom-input" class="color-custom" value="${/^#[0-9a-f]{6}$/i.test(appearance.customAccent) ? appearance.customAccent : '#e11d48'}" title="Custom accent color" aria-label="Custom accent color">
                <button type="button" class="btn-small" id="accent-reset">Reset</button>
              </div>
            </div>
            ${switchRowHtml('Dynamic Cover Accent (Chameleon Mode)', 'Tint buttons and highlights with the color of the song cover. Off keeps your accent color.', 'chk-chameleon', chameleonEnabled)}
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Sidebar width</div><div class="setting-desc">Width of the Your Library panel on desktop</div></div>
              <select id="setting-sidebar">${selOpt('narrow', 'Narrow', appearance.sidebar)}${selOpt('normal', 'Normal', appearance.sidebar)}${selOpt('wide', 'Wide', appearance.sidebar)}</select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Artwork size</div><div class="setting-desc">Size of cover art cards and playlist header art</div></div>
              <select id="setting-artwork">${selOpt('small', 'Small', appearance.artwork)}${selOpt('medium', 'Medium', appearance.artwork)}${selOpt('large', 'Large', appearance.artwork)}</select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Tracklist density</div><div class="setting-desc">Row spacing for songs in lists and playlists</div></div>
              <select id="setting-tracklist-density">${selOpt('compact', 'Compact', appearance.density)}${selOpt('cozy', 'Cozy (Default)', appearance.density)}${selOpt('spacious', 'Spacious', appearance.density)}</select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Playlist title size</div><div class="setting-desc">Size of the title in the playlist hero header</div></div>
              <div class="setting-slider-row">
                <input type="range" id="setting-title-size" min="40" max="100" step="1" value="${Math.max(40, Math.min(100, Number(appearance.titleSize) || 70))}" aria-label="Playlist title size">
                <span class="setting-value" id="title-size-value">${Math.max(40, Math.min(100, Number(appearance.titleSize) || 70))}px</span>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Player bar</div><div class="setting-desc">Change the size and style of the bottom player on desktop</div></div>
              <select id="setting-player-style">${selOpt('default', 'Default', appearance.playerStyle)}${selOpt('compact', 'Compact', appearance.playerStyle)}${selOpt('large', 'Large artwork', appearance.playerStyle)}${selOpt('minimal', 'Minimal', appearance.playerStyle)}</select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Cover art double-click</div><div class="setting-desc">Action when you double-click the Now Playing cover</div></div>
              <select id="setting-cover-dblclick">${selOpt('favorite', 'Like / Unlike song', appearance.coverDblClick)}${selOpt('lyrics', 'Open lyrics', appearance.coverDblClick)}${selOpt('slowed', 'Toggle 0.85x slowed', appearance.coverDblClick)}</select>
            </div>
            ${switchRowHtml('Beat-reactive cover bop', 'Subtle bounce of the Now Playing cover on the beat', 'chk-bop', appearance.bopEnabled)}
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Cover bop intensity</div><div class="setting-desc">How much the cover bounces on the beat</div></div>
              <div class="setting-slider-row">
                <input type="range" id="setting-bop-intensity" min="0" max="100" step="1" value="${Math.max(0, Math.min(100, Number(appearance.bopIntensity) || 40))}" aria-label="Cover bop intensity">
                <span class="setting-value" id="bop-intensity-value">${Math.max(0, Math.min(100, Number(appearance.bopIntensity) || 40))}%</span>
              </div>
            </div>
            ${switchRowHtml('Show Crimson Canvas', 'Play a short looping visual in Now Playing when a track has a Canvas', 'chk-show-canvas', canvasVisible)}
            ${switchRowHtml('Reduced motion', 'Turn off the cover bop and heavy UI animations', 'chk-reduced-motion', !!appearance.reducedMotion)}
            <div class="setting-row">
              <div class="setting-info"><div class="setting-switch-title">Performance mode</div><div class="setting-desc">Keeps audio smooth. It turns off beat visuals and skips sound processing when no effect is set. Auto is on for phones.</div></div>
              <select id="sel-perf-mode">${selOpt('auto', 'Auto (Default)', perfMode)}${selOpt('on', 'On', perfMode)}${selOpt('off', 'Off', perfMode)}</select>
            </div>
          </div>
        </div>
        <div class="settings-section">
          <h3>Playback</h3>
          <div class="setting-row">
            <div class="setting-info"><div class="setting-switch-title">Sleep timer</div><div class="setting-desc">Pause playback after the chosen time${sleepLeft ? ` — about ${sleepLeft} min left` : ''}</div></div>
            <select id="sel-sleep">
              <option value="0">Off</option>
              <option value="15">15 minutes</option>
              <option value="30">30 minutes</option>
              <option value="45">45 minutes</option>
              <option value="60">60 minutes</option>
            </select>
          </div>
        </div>
        <div class="settings-section">
          <h3>Audio &amp; EQ</h3>
          ${switchRowHtml('Bypass DSP', 'Turn off the sound profile, EQ, reverb and 8D spatial effects', 'chk-dsp-bypass', dspBypass)}
          <div class="setting-row">
            <div class="setting-info"><div class="setting-switch-title">Sound profile</div><div class="setting-desc">Quick sound presets applied on top of the EQ</div></div>
            <select id="sel-dsp-profile">${selOpt('clean', 'Clean', dspProfile)}${selOpt('slowed', 'Slowed + Reverb', dspProfile)}${selOpt('nightcore', 'Nightcore', dspProfile)}${selOpt('bass', 'Bass Boost', dspProfile)}</select>
          </div>
          <div class="setting-row">
            <div class="setting-info"><div class="setting-switch-title">Reverb wet</div><div class="setting-desc">Amount of room reverb added to the sound</div></div>
            <div class="setting-slider-row">
              <input type="range" id="rng-reverb" min="0" max="100" step="1" value="${Math.round(dspReverbWet * 100)}" aria-label="Reverb wet">
              <span class="setting-value" id="reverb-value">${Math.round(dspReverbWet * 100)}%</span>
            </div>
          </div>
          ${switchRowHtml('8D Spatial Audio', 'Move the sound around your head', 'chk-spatial', dspSpatial)}
          <div class="setting-row">
            <div class="setting-info"><div class="setting-switch-title">EQ preset</div><div class="setting-desc">Pick a preset or set the 6 bands yourself</div></div>
            <select id="sel-eq-preset">
              <option value="">Custom</option>
              ${selOpt('flat', 'Flat', '')}${selOpt('bass', 'Bass Boost', '')}${selOpt('vocal', 'Vocal Boost', '')}${selOpt('rock', 'Rock', '')}${selOpt('pop', 'Pop', '')}
            </select>
          </div>
          <div class="eq-bands">
            ${eqBands.map((v, i) => `<div class="eq-band"><input type="range" min="-12" max="12" step="1" value="${Number(v) || 0}" data-eq="${i}" aria-label="${eqLabels[i]}"><span>${eqLabels[i]}</span></div>`).join('')}
          </div>
        </div>
        <div class="settings-section">
          <h3>Account</h3>
          <div class="setting-row">
            <div class="setting-info"><div class="setting-switch-title">Account &amp; Anywhere Access</div><div class="setting-desc">Sign in, sync your library and set the PC stream host</div></div>
            <button type="button" class="pill-btn" id="btn-settings-account">Open</button>
          </div>
        </div>
      </div>
    `;
    wireSettingsView(mainEl);
  }

  function wireSettingsView(mainEl) {
    if (!mainEl) return;
    const syncThemeCards = () => {
      mainEl.querySelectorAll('[data-ui-theme]').forEach((c) => {
        const cid = c.dataset.uiTheme;
        c.classList.toggle('active', cid === 'chameleon' ? chameleonEnabled : (!chameleonEnabled && appearance.uiTheme === cid));
      });
      const chk = document.getElementById('chk-chameleon');
      if (chk) chk.checked = chameleonEnabled;
    };
    const syncSwatches = () => {
      const active = !appearance.customAccent && !chameleonEnabled ? currentTheme : '';
      mainEl.querySelectorAll('[data-accent-swatch]').forEach((b) => b.classList.toggle('active', b.dataset.accentSwatch === active));
    };
    mainEl.querySelectorAll('[data-ui-theme]').forEach((card) => card.addEventListener('click', () => {
      const id = card.dataset.uiTheme;
      if (id === 'chameleon') {
        chameleonEnabled = true;
        try { store.set('crimson_web_chameleon', '1'); } catch {}
        const t = getTrack(currentTrackId);
        if (t) applyChameleonColor(trackCoverUrl(t));
      } else {
        chameleonEnabled = false;
        try { store.set('crimson_web_chameleon', '0'); } catch {}
        appearance.uiTheme = id;
        saveAppearance();
        applyAppearance();
      }
      try { persistSettingsSoon(); } catch {}
      syncThemeCards();
      syncSwatches();
      showToast(id === 'chameleon' ? 'Chameleon mode on' : ('Theme: ' + card.querySelector('.theme-name').textContent));
    }));
    mainEl.querySelectorAll('[data-accent-swatch]').forEach((btn) => btn.addEventListener('click', () => {
      currentTheme = btn.dataset.accentSwatch;
      appearance.customAccent = '';
      chameleonEnabled = false;
      try { store.set('crimson_web_chameleon', '0'); store.set('crimson_web_theme', currentTheme); } catch {}
      saveAppearance();
      applyAppearance();
      syncSwatches();
      syncThemeCards();
    }));
    safeOn('accent-custom-input', 'input', (e) => {
      appearance.customAccent = e.target.value;
      chameleonEnabled = false;
      try { store.set('crimson_web_chameleon', '0'); } catch {}
      saveAppearance();
      applyAppearance();
      syncSwatches();
      syncThemeCards();
    });
    safeOn('accent-reset', 'click', () => {
      appearance.customAccent = '';
      currentTheme = 'crimson';
      chameleonEnabled = false;
      try { store.set('crimson_web_chameleon', '0'); store.set('crimson_web_theme', 'crimson'); } catch {}
      saveAppearance();
      applyAppearance();
      const inp = document.getElementById('accent-custom-input');
      if (inp) inp.value = '#e11d48';
      syncSwatches();
      syncThemeCards();
    });
    safeOn('chk-chameleon', 'change', (e) => {
      chameleonEnabled = e.target.checked;
      try { store.set('crimson_web_chameleon', chameleonEnabled ? '1' : '0'); } catch {}
      if (chameleonEnabled) { const t = getTrack(currentTrackId); if (t) applyChameleonColor(trackCoverUrl(t)); }
      else applyAccentColor();
      try { persistSettingsSoon(); } catch {}
      syncThemeCards();
      syncSwatches();
      showToast(chameleonEnabled ? 'Chameleon on' : 'Chameleon off');
    });
    const bindSelect = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', (e) => {
        appearance[key] = e.target.value;
        saveAppearance();
        applyAppearance();
      });
    };
    bindSelect('setting-sidebar', 'sidebar');
    bindSelect('setting-artwork', 'artwork');
    bindSelect('setting-tracklist-density', 'density');
    bindSelect('setting-player-style', 'playerStyle');
    bindSelect('setting-cover-dblclick', 'coverDblClick');
    safeOn('setting-title-size', 'input', (e) => {
      appearance.titleSize = Number(e.target.value) || 70;
      saveAppearance();
      applyAppearance();
      const v = document.getElementById('title-size-value');
      if (v) v.textContent = appearance.titleSize + 'px';
    });
    safeOn('chk-bop', 'change', (e) => {
      appearance.bopEnabled = e.target.checked;
      if (appearance.bopEnabled) {
        // The bop must work when it is switched on: clear whatever blocks it and say so.
        if (appearance.reducedMotion) {
          appearance.reducedMotion = false;
          const rm = document.getElementById('chk-reduced-motion'); if (rm) rm.checked = false;
          showToast('Reduced motion turned off — the cover bop is on');
        } else if (perfMode === 'on' || (perfMode === 'auto' && IS_PHONE)) {
          setPerfMode('off');
          const pm = document.getElementById('sel-perf-mode'); if (pm) pm.value = 'off';
          showToast('Performance mode turned off — the cover bop is on');
        }
      }
      saveAppearance(); applyAppearance();
    });
    safeOn('setting-bop-intensity', 'input', (e) => {
      appearance.bopIntensity = Number(e.target.value) || 0;
      saveAppearance();
      const v = document.getElementById('bop-intensity-value');
      if (v) v.textContent = appearance.bopIntensity + '%';
    });
    safeOn('chk-show-canvas', 'change', (e) => {
      canvasVisible = e.target.checked;
      try { store.set('crimson_web_canvas', canvasVisible ? '1' : '0'); } catch {}
      try { persistSettingsSoon(); } catch {}
      renderNowPlaying();
      updatePlayerUI();
    });
    safeOn('chk-reduced-motion', 'change', (e) => { appearance.reducedMotion = e.target.checked; saveAppearance(); applyAppearance(); });
    safeOn('sel-perf-mode', 'change', (e) => { setPerfMode(e.target.value); showToast(perfLite ? 'Performance mode on' : 'Performance mode off'); });
    safeOn('sel-sleep', 'change', (e) => setSleepTimer(Number(e.target.value) || 0));
    safeOn('chk-dsp-bypass', 'change', (e) => { dspBypass = e.target.checked; applyBypass(); applySpeedAndPitch(getTrack(currentTrackId)); });
    safeOn('sel-dsp-profile', 'change', (e) => { dspProfile = e.target.value; try { store.set('crimson_web_dsp_profile', dspProfile); } catch {} ensureDspGraph(); applyDspProfile(); applySpeedAndPitch(getTrack(currentTrackId)); });
    safeOn('rng-reverb', 'input', (e) => {
      dspReverbWet = Number(e.target.value) / 100;
      try { store.set('crimson_web_dsp_reverb', String(dspReverbWet)); } catch {}
      const v = document.getElementById('reverb-value');
      if (v) v.textContent = Math.round(dspReverbWet * 100) + '%';
      if (dspGraph) { dspGraph.revWet.gain.value = dspReverbWet; dspGraph.revDry.gain.value = 0; }
    });
    safeOn('chk-spatial', 'change', (e) => { dspSpatial = e.target.checked; try { store.set('crimson_web_dsp_spatial', dspSpatial ? '1' : '0'); } catch {} applySpatial(); });
    mainEl.querySelectorAll('[data-eq]').forEach((el) => {
      el.addEventListener('input', () => {
        const i = Number(el.dataset.eq);
        eqBands[i] = Number(el.value);
        try { store.set('crimson_web_eq', JSON.stringify(eqBands)); } catch {}
        try { persistSettingsSoon(); } catch {}
        applyEqToGraph();
        const sel = document.getElementById('sel-eq-preset');
        if (sel) sel.value = '';
      });
    });
    safeOn('sel-eq-preset', 'change', (e) => {
      const preset = EQ_PRESETS[e.target.value];
      if (!preset) return;
      eqBands = preset.slice();
      try { store.set('crimson_web_eq', JSON.stringify(eqBands)); } catch {}
      try { persistSettingsSoon(); } catch {}
      ensureDspGraph();
      applyEqToGraph();
      document.querySelectorAll('[data-eq]').forEach((el) => { el.value = String(eqBands[Number(el.dataset.eq)] || 0); });
      showToast('EQ preset: ' + e.target.options[e.target.selectedIndex].text);
    });
    safeOn('btn-settings-account', 'click', () => navigateTo({ type: 'account' }));
  }

  function renderAccountView(mainEl) {
    applyHeroColorsFromImage('', '');
    const activeHost = getActiveHost();
    const override = store.get(HOST_OVERRIDE_KEY) || '';
    mainEl.innerHTML = `
      <div class="home-content">
        <div class="account-card">
          <h2>Account &amp; Anywhere Access</h2>
          <p class="account-sub">Sign in with your CrimsonPlayer account to sync playlists, Liked Songs, play counts, tags, and lyrics, and stream music directly from your PC over Wi-Fi or 4G/5G.</p>
          ${authSession ? `
            <div class="form-field"><label>Signed in as</label><div><strong>${escapeHtml(authSession.user.email || authSession.user.id)}</strong></div></div>
            <div class="form-field"><label>${CLOUD ? 'Songs come from' : 'Active PC Stream Host'}</label><div>${CLOUD ? 'Your Supabase cloud storage' : activeHost ? escapeHtml(activeHost) : 'Not set — enable Anywhere Access on your PC'}</div></div>
            <div class="form-field">
              <label for="host-override-input">Manual PC Host Override (Optional)</label>
              <input type="text" id="host-override-input" value="${escapeHtml(override)}" placeholder="https://your-tunnel.trycloudflare.com or http://192.168.x.x:8765">
            </div>
            <div class="btn-row">
              <button type="button" class="play-btn" id="btn-sync-now">Sync Library Now</button>
              <button type="button" class="pill-btn" id="btn-save-host">Save Host URL</button>
              <button type="button" class="pill-btn" id="btn-sign-out">Sign Out</button>
            </div>
            <div class="btn-row"><button type="button" class="pill-btn" id="btn-open-settings">Appearance &amp; Playback Settings →</button></div>
          ` : `
            <form id="auth-form" novalidate>
              <div class="form-field"><label for="auth-email">Email</label><input type="email" id="auth-email" autocomplete="email" inputmode="email"></div>
              <div class="form-field"><label for="auth-password">Password</label><input type="password" id="auth-password" autocomplete="current-password"></div>
              <div class="btn-row">
                <button type="submit" class="play-btn" id="btn-sign-in">Sign In</button>
                <button type="button" class="pill-btn" id="btn-sign-up">Create Account</button>
              </div>
            </form>
            <div class="btn-row"><button type="button" class="pill-btn" id="btn-open-settings">Appearance &amp; Playback Settings →</button></div>
          `}
        </div>
      </div>
    `;
    safeOn('btn-open-settings', 'click', () => navigateTo({ type: 'settings' }));
    if (authSession) {
      safeOn('btn-sync-now', 'click', async () => {
        try { await pullCloudLibrary(); showToast('Library synced'); }
        catch (e) { showToast(e.message); }
      });
      safeOn('btn-save-host', 'click', () => {
        const val = (document.getElementById('host-override-input') || {}).value.trim();
        if (val) store.set(HOST_OVERRIDE_KEY, val);
        else store.remove(HOST_OVERRIDE_KEY);
        pingPcHost();
        showToast(val ? 'Host URL saved' : 'Cleared manual host URL');
      });
      safeOn('btn-sign-out', 'click', signOut);
    } else {
      const runAuth = async (mode) => {
        const email = String((document.getElementById('auth-email') || {}).value || '').trim();
        const pass = String((document.getElementById('auth-password') || {}).value || '');
        if (!email || !pass) { showToast('Enter your email and password'); return; }
        const inBtn = document.getElementById('btn-sign-in');
        const upBtn = document.getElementById('btn-sign-up');
        if (inBtn) inBtn.disabled = true;
        if (upBtn) upBtn.disabled = true;
        try {
          if (mode === 'signup') {
            await signUp(email, pass);
            showToast('Account created');
            if (authSession) navigateTo({ type: 'home' });
          } else {
            await signIn(email, pass);
            showToast('Signed in');
            navigateTo({ type: 'home' });
          }
        } catch (e) {
          const msg = e && e.message ? e.message : 'Something went wrong';
          showToast(/fetch|network/i.test(msg) ? 'Cannot reach the sign-in server. Check your connection.' : msg);
        } finally {
          const b1 = document.getElementById('btn-sign-in');
          const b2 = document.getElementById('btn-sign-up');
          if (b1) b1.disabled = false;
          if (b2) b2.disabled = false;
        }
      };
      const authForm = document.getElementById('auth-form');
      if (authForm) authForm.addEventListener('submit', (e) => { e.preventDefault(); runAuth('signin'); });
      safeOn('btn-sign-in', 'click', (e) => { if (!authForm) { e.preventDefault(); runAuth('signin'); } });
      safeOn('btn-sign-up', 'click', () => runAuth('signup'));
    }
  }

  /* ============================================================
     NOW PLAYING SIDEBAR & OVERLAYS
  ============================================================ */
  function renderNowPlaying() {
    const box = document.getElementById('right-panel-content');
    if (!box) return;
    const track = getTrack(currentTrackId);
    if (!track) {
      const st = radioId && getRadioStation(radioId);
      box.innerHTML = st
        ? `<div class="np-radio"><div class="np-radio-badge">● LIVE RADIO</div><div class="np-track-title">${escapeHtml(st.name)}</div><div class="np-track-artist">${escapeHtml(st.genre || 'Live stream')}</div></div>`
        : '<div class="empty-state">Pick a song to start streaming</div>';
      return;
    }
    const cov = trackCoverUrl(track);
    const canvasUrl = trackCanvasUrl(track);
    const canvasFile = String(track.canvasFile || track.canvasBounceFile || track.canvas || '');
    const isGifCanvas = /\.gif(\?|$)/i.test(canvasFile);
    const showCanvas = !!canvasUrl && canvasVisible && canvasUnlockedFor === track.id;
    const liked = (library.favorites || []).includes(track.id);
    const upcoming = queue.slice(Math.max(0, queueIndex)).map((id, offset) => ({ t: getTrack(id), idx: queueIndex + offset })).filter((x) => x.t);

    box.innerHTML = `
      <div class="np-cover" style="background:${generateGradient(track.id)};">
        ${cov ? `<img class="np-cover-img" src="${escapeHtml(cov)}" alt="" onerror="this.style.display='none'">` : ''}
        ${showCanvas ? (isGifCanvas ? `<img class="np-canvas-video" src="${escapeHtml(canvasUrl)}" alt="">` : `<video class="np-canvas-video" src="${escapeHtml(canvasUrl)}" autoplay muted loop playsinline preload="auto"></video>`) : ''}
      </div>
      <div class="np-track-info">
        <div class="np-track-meta">
          <div class="np-track-title">${escapeHtml(track.title || 'Unknown Title')}</div>
          <div class="np-track-artist"><button type="button" class="artist-link" data-np-artist="${escapeHtml(track.artist || 'Unknown Artist')}">${escapeHtml(track.artist || 'Unknown Artist')}</button></div>
        </div>
        <button type="button" class="row-like-btn${liked ? ' liked' : ''}" id="np-like-btn">${liked ? '♥' : '♡'}</button>
      </div>
      <div class="np-lyrics-card" id="np-lyrics-card">
        <div class="np-lyrics-label">Lyrics</div>
        <div id="np-lyrics-lines"></div>
      </div>
      <div class="section-header" style="margin:4px 0 6px;display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <h2 style="font-size:14px;">Queue (${upcoming.length})</h2>
        <div style="display:flex;gap:6px;">
          ${track.canvas ? `<button type="button" class="pill-btn" id="np-canvas-toggle">Canvas ${canvasVisible ? 'On' : 'Off'}</button>` : ''}
          <button type="button" class="pill-btn" id="np-clear-queue">Clear</button>
        </div>
      </div>
      <div class="np-queue-list">
        ${upcoming.slice(0, 20).map((x) => {
          const qcov = trackCoverUrl(x.t);
          return `<div class="np-queue-item${x.idx === queueIndex ? ' current' : ''}" data-q-idx="${x.idx}">
            <div class="np-queue-cover" style="${qcov ? `background-image:url('${escapeHtml(qcov)}');` : `background:${generateGradient(x.t.id)};`}"></div>
            <div class="np-queue-meta">
              <div class="np-queue-title">${escapeHtml(x.t.title || 'Unknown')}</div>
              <div class="np-queue-artist">${escapeHtml(x.t.artist || 'Unknown Artist')}</div>
            </div>
            <button type="button" class="queue-remove-btn" data-q-remove="${x.idx}" title="Remove from queue" aria-label="Remove from queue">✕</button>
          </div>`;
        }).join('')}
      </div>
    `;

    const npVid = box.querySelector('video.np-canvas-video');
    if (npVid) {
      npVid.muted = true;
      if (audioStarting && playbackTarget === 'device') {
        const src = npVid.getAttribute('src');
        npVid.removeAttribute('src'); npVid.load();
        audio.addEventListener('playing', () => { if (npVid.isConnected) { npVid.src = src; npVid.play().catch(() => {}); } }, { once: true });
      } else npVid.play().catch(() => {});
      npVid.addEventListener('error', () => {
        if (!canvasUrl) return;
        const img = document.createElement('img');
        img.className = 'np-canvas-video'; img.alt = ''; img.src = canvasUrl;
        npVid.replaceWith(img);
      }, { once: true });
    }
    refreshBeatTargets();
    safeOn('np-clear-queue', 'click', clearQueue);
    safeOn('np-canvas-toggle', 'click', () => {
      canvasVisible = !canvasVisible;
      if (canvasVisible) canvasUnlockedFor = track.id;
      try { store.set('crimson_web_canvas', canvasVisible ? '1' : '0'); } catch {}
      try { persistSettingsSoon(); } catch {}
      renderNowPlaying();
    });
    safeOn('np-like-btn', 'click', () => toggleLike(track.id));
    const artBtn = box.querySelector('[data-np-artist]');
    if (artBtn) artBtn.addEventListener('click', () => navigateTo({ type: 'artist', name: artBtn.dataset.npArtist }));
    safeOn('np-lyrics-card', 'click', () => openFsOverlay('lyrics'));
    box.querySelectorAll('[data-q-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-q-remove]');
        if (rm) { e.stopPropagation(); removeFromQueue(Number(rm.dataset.qRemove)); return; }
        const i = Number(row.dataset.qIdx);
        if (i !== queueIndex && queue[i]) { queueIndex = i; playTrack(queue[i]); }
      });
    });
    updateLyricsUI(audio.currentTime || 0, true);
  }

  function updateLyricsUI(cur, force) {
    const track = getTrack(currentTrackId);
    const lines = activeLyrics;
    const offset = trackOffsetSec(track);
    const idx = lines ? findLyricIndex(lines, cur, offset) : -1;
    if (!force && idx === activeLyricIdx) return;
    activeLyricIdx = idx;

    const npLines = document.getElementById('np-lyrics-lines');
    if (npLines) {
      if (lines && lines.length) {
        const start = idx < 0 ? 0 : Math.max(0, Math.min(lines.length - 3, idx - 1));
        npLines.innerHTML = lines.slice(start, start + 3)
          .map((l, i) => `<div class="np-lyric-line${start + i === idx ? ' active' : ''}">${escapeHtml(l.text)}</div>`)
          .join('');
      } else if (track && track.lyrics) {
        npLines.innerHTML = String(track.lyrics).split(/\r?\n/).slice(0, 3).map((s) => `<div class="np-lyric-line">${escapeHtml(s)}</div>`).join('');
      } else {
        npLines.innerHTML = '<div class="np-lyric-line">No lyrics for this track</div>';
      }
    }

    const fsScroll = document.getElementById('fs-lyrics-scroll');
    const fsOverlay = document.getElementById('fs-overlay');
    if (fsScroll && fsOverlay && !fsOverlay.classList.contains('hidden')) {
      if (lines && lines.length) {
        if (force || !fsScroll.querySelector('.fs-lrc-line')) {
          fsScroll.innerHTML = lines.map((l, i) =>
            `<button type="button" class="fs-lrc-line${i === idx ? ' active' : ''}" data-lrc-time="${l.time}">${escapeHtml(l.text)}</button>`
          ).join('');
        } else {
          fsScroll.querySelectorAll('.fs-lrc-line').forEach((el, i) => el.classList.toggle('active', i === idx));
        }
        const activeEl = fsScroll.querySelector('.fs-lrc-line.active');
        if (activeEl) activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else if (track && track.lyrics) {
        fsScroll.innerHTML = `<div style="white-space:pre-line;font-size:18px;line-height:1.7;color:rgba(255,255,255,.85);">${escapeHtml(track.lyrics)}</div>`;
      } else {
        fsScroll.innerHTML = '<div class="empty-state">No lyrics for this song</div>';
      }
    }
  }

  function openFsOverlay(tab) {
    const ov = document.getElementById('fs-overlay');
    if (!ov) return;
    ov.classList.remove('hidden');
    updatePlayerUI();
    ov.setAttribute('aria-hidden', 'false');
    setFsTab(tab || fsTab);
    updatePlayerUI();
    refreshBeatTargets();
    updateLyricsUI(audio.currentTime || 0, true);
  }

  function closeFsOverlay() {
    const ov = document.getElementById('fs-overlay');
    if (!ov) return;
    ov.classList.add('hidden');
    ov.setAttribute('aria-hidden', 'true');
  }

  function setFsTab(tab) {
    fsTab = tab || 'cover';
    const ovEl = document.getElementById('fs-overlay');
    if (ovEl) ovEl.classList.toggle('fs-tab-lyrics', fsTab === 'lyrics');
    document.querySelectorAll('.fs-tab').forEach((b) => b.classList.toggle('active', b.dataset.fsTab === fsTab));
    const covPanel = document.getElementById('fs-cover-panel');
    const lyrPanel = document.getElementById('fs-lyrics-panel');
    const quePanel = document.getElementById('fs-queue-panel');
    if (covPanel) covPanel.classList.toggle('hidden', fsTab !== 'cover');
    if (lyrPanel) lyrPanel.classList.toggle('hidden', fsTab !== 'lyrics');
    if (quePanel) quePanel.classList.toggle('hidden', fsTab !== 'queue');
    if (fsTab === 'lyrics') updateLyricsUI(audio.currentTime || 0, true);
    if (fsTab === 'queue') {
      const qBox = document.getElementById('fs-queue-list');
      if (!qBox) return;
      const upcoming = queue.slice(Math.max(0, queueIndex)).map((id, off) => ({ t: getTrack(id), idx: queueIndex + off })).filter((x) => x.t);
      qBox.innerHTML = upcoming.length ? upcoming.map((x) => {
        const qcov = trackCoverUrl(x.t);
        return `<div class="np-queue-item${x.idx === queueIndex ? ' current' : ''}" data-fsq-idx="${x.idx}">
          <div class="np-queue-cover" style="${qcov ? `background-image:url('${escapeHtml(qcov)}');` : `background:${generateGradient(x.t.id)};`}"></div>
          <div class="np-queue-meta"><div class="np-queue-title">${escapeHtml(x.t.title || 'Unknown')}</div><div class="np-queue-artist">${escapeHtml(x.t.artist || 'Unknown Artist')}</div></div>
          <button type="button" class="queue-remove-btn" data-fsq-remove="${x.idx}" title="Remove from queue" aria-label="Remove from queue">✕</button>
        </div>`;
      }).join('') : '<div class="empty-state">Queue is empty</div>';
      qBox.querySelectorAll('[data-fsq-idx]').forEach((row) => row.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-fsq-remove]');
        if (rm) { e.stopPropagation(); removeFromQueue(Number(rm.dataset.fsqRemove)); setFsTab('queue'); return; }
        const i = Number(row.dataset.fsqIdx);
        if (queue[i]) { queueIndex = i; playTrack(queue[i]); setFsTab('queue'); }
      }));
    }
  }

  function updatePlayerUI() {
    const track = getTrack(currentTrackId);
    const cov = trackCoverUrl(track);
    const covStyle = cov ? `url('${escapeHtml(cov)}')` : '';
    const pCov = document.getElementById('player-cover');
    if (pCov) {
      pCov.style.background = cov ? '' : (track ? generateGradient(track.id) : 'var(--bg-card)');
      pCov.style.backgroundSize = 'cover';
      pCov.style.backgroundPosition = 'center';
      pCov.style.backgroundImage = cov ? `url("${cov}")` : '';
    }
    const fsCov = document.getElementById('fs-cover');
    const fsBg = document.getElementById('fs-bg');
    if (fsCov) {
      fsCov.style.background = cov ? '' : (track ? generateGradient(track.id) : '');
      fsCov.style.backgroundSize = 'cover';
      fsCov.style.backgroundPosition = 'center';
      fsCov.style.backgroundImage = cov ? `url("${cov}")` : '';
    }
    if (fsBg) fsBg.style.backgroundImage = covStyle;

    const fsVid = document.getElementById('fs-canvas-video');
    const fsImg = document.getElementById('fs-canvas-img');
    const cUrl = trackCanvasUrl(track);
    const cFile = String((track && (track.canvasFile || track.canvasBounceFile || track.canvas)) || '');
    const gifCanvas = /\.gif(\?|$)/i.test(cFile);
    // Only load video when fullscreen is open and the song is already playing.
    const fsOpen = !!fsVid && !fsVid.parentElement.closest('.hidden');
    const canvasOn = !!(cUrl && canvasVisible && fsOpen && !(audioStarting && playbackTarget === 'device'));
    if (fsVid) {
      if (canvasOn && !gifCanvas) {
        if (fsVid.src !== cUrl) fsVid.src = cUrl;
        fsVid.classList.remove('hidden');
        if (isPlaying) fsVid.play().catch(() => {});
        else fsVid.pause();
      } else {
        fsVid.pause();
        fsVid.classList.add('hidden');
      }
    }
    if (fsImg) {
      if (canvasOn && gifCanvas) {
        if (fsImg.src !== cUrl) fsImg.src = cUrl;
        fsImg.classList.remove('hidden');
      } else {
        fsImg.removeAttribute('src');
        fsImg.classList.add('hidden');
      }
    }

    const pTitle = document.getElementById('player-title');
    const pArtist = document.getElementById('player-artist');
    const fsTitle = document.getElementById('fs-title');
    const fsArtist = document.getElementById('fs-artist');
    const radioSt = !track && radioId ? getRadioStation(radioId) : null;
    if (pTitle) pTitle.textContent = radioSt ? radioSt.name : track ? (track.title || 'Unknown Title') : 'Not playing';
    if (pArtist) pArtist.textContent = radioSt ? ((radioSt.genre ? radioSt.genre + ' • ' : '') + 'LIVE') : track ? (track.artist || 'Unknown Artist') : (authSession ? 'Pick any song' : 'Sign in to load your library');
    if (fsTitle) fsTitle.textContent = radioSt ? radioSt.name : track ? (track.title || 'Unknown Title') : 'Not playing';
    if (fsArtist) fsArtist.textContent = radioSt ? (radioSt.genre || 'Live radio') : track ? (track.artist || 'Unknown Artist') : '';
    const onRadio = !!(radioSt && currentTrackId == null);
    ['seek-slider', 'fs-seek'].forEach((id) => { const el = document.getElementById(id); if (el) el.disabled = onRadio; });

    const liked = !!(track && (library.favorites || []).includes(track.id));
    ['player-like', 'fs-like', 'np-like-btn'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) { btn.textContent = liked ? '♥' : '♡'; btn.classList.toggle('liked', liked); }
    });

    const playSvg = isPlaying
      ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
      : '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>';
    const btnPlay = document.getElementById('btn-play-pause');
    const fsPlay = document.getElementById('fs-play');
    if (btnPlay) btnPlay.innerHTML = playSvg;
    if (fsPlay) fsPlay.innerHTML = playSvg;

    const btnShuff = document.getElementById('btn-shuffle');
    const fsShuff = document.getElementById('fs-shuffle');
    if (btnShuff) btnShuff.classList.toggle('active', isShuffle);
    if (fsShuff) fsShuff.classList.toggle('active', isShuffle);

    const btnRep = document.getElementById('btn-repeat');
    const fsRep = document.getElementById('fs-repeat');
    if (btnRep) btnRep.classList.toggle('active', repeatMode !== 'off');
    if (fsRep) fsRep.classList.toggle('active', repeatMode !== 'off');

    document.querySelectorAll('.track-row').forEach((r) => {
      r.classList.toggle('current', r.dataset.trackId === currentTrackId);
    });
    refreshBeatTargets();
  }

  /* ============================================================
     EVENT WIRING (SAFE & RESILIENT)
  ============================================================ */
  function wireEvents() {
    ['loadedmetadata', 'seeked', 'ratechange'].forEach((n) => audio.addEventListener(n, updatePositionState));
    // Background tabs and sleeping phones can delay timers, so also check the clock while audio plays.
    audio.addEventListener('timeupdate', () => {
      if (sleepTimerId && Date.now() >= sleepTimerEndsAt) endSleepTimer();
    });
    let skippedInARow = 0;
    audio.addEventListener('playing', () => {
      skippedInARow = 0;
      streamRetryCount = 0;
      audioStarting = false; // must be cleared before the panel is redrawn below
      // Load the canvas video only after the audio has started, so it never competes with the song.
      if (currentTrackId && canvasUnlockedFor !== currentTrackId) {
        canvasUnlockedFor = currentTrackId;
        const t = getTrack(currentTrackId);
        if (t && (t.canvas || t.canvasFile || t.canvasBounceFile)) { try { renderNowPlaying(); } catch {} }
      }
      schedulePreload();
    });
    audio.addEventListener('error', async () => {
      if (!currentTrackId || playbackTarget === 'pc') return;
      if (audio.error && audio.error.code === 1) return; // aborted by a new load
      if (streamRetryCount >= 2) {
        // Skip a broken song, but stop after 3 in a row (or when offline) so the queue isn't burned through.
        const hasNext = queueIndex + 1 < queue.length || (repeatMode === 'all' && queue.length > 1);
        if (navigator.onLine && hasNext && skippedInARow < 3) {
          skippedInARow++;
          showToast('Couldn’t play that song, skipping to the next');
          nextTrack();
        } else { isPlaying = false; updatePlayerUI(); showToast(PLAY_FAILED); }
        return;
      }
      streamRetryCount++;
      const failedId = currentTrackId;
      const resumeAt = audio.currentTime || 0;
      try { await ensureValidToken(); } catch {}
      if (CLOUD && Date.now() - cloudLinks.at > 600000) await refreshCloudLinks(true);
      if (currentTrackId !== failedId) return;
      setTimeout(() => {
        if (currentTrackId !== failedId) return;
        const url = cachedAudioBlobUrl(failedId) || trackStreamUrl(failedId);
        if (!url) return;
        audio.src = url;
        audio.load();
        if (resumeAt > 1) audio.addEventListener('loadedmetadata', () => { if (currentTrackId === failedId) audio.currentTime = resumeAt; }, { once: true });
        audio.play().catch(() => {});
      }, 250 * streamRetryCount);
    });
    audio.addEventListener('playing', () => { audioStarting = false; updatePlayerUI(); startBeatBop(); });
    audio.addEventListener('play', () => { isPlaying = true; updatePlayerUI(); updateMediaSession(); startBeatBop(); });
    audio.addEventListener('pause', () => { isPlaying = false; updatePlayerUI(); updateMediaSession(); try { saveWebSession(); } catch {} });
    audio.addEventListener('ended', () => {
      if (repeatMode === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); }
      else nextTrack();
    });
    audio.addEventListener('timeupdate', () => {
      const dur = audio.duration;
      const cur = audio.currentTime || 0;
      const elap = document.getElementById('elapsed');
      const fsElap = document.getElementById('fs-elapsed');
      const tot = document.getElementById('total');
      const fsTot = document.getElementById('fs-total');
      const seek = document.getElementById('seek-slider');
      const fsSeek = document.getElementById('fs-seek');
      const mobFill = document.getElementById('mobile-progress-fill');

      if (elap) elap.textContent = formatTime(cur);
      if (fsElap) fsElap.textContent = formatTime(cur);
      if (dur && isFinite(dur)) {
        if (tot) tot.textContent = formatTime(dur);
        if (fsTot) fsTot.textContent = formatTime(dur);
        const frac = Math.max(0, Math.min(1, cur / dur));
        if (!isSeeking) {
          if (seek) seek.value = String(Math.round(frac * 1000));
          if (fsSeek) fsSeek.value = String(Math.round(frac * 1000));
        }
        if (mobFill) mobFill.style.width = (frac * 100).toFixed(2) + '%';
      }
      updateLyricsUI(cur, false);
    });

    const onSeek = (e) => {
      if (!audio.duration || !isFinite(audio.duration)) return;
      isSeeking = true;
      audio.currentTime = (Number(e.target.value) / 1000) * audio.duration;
    };
    safeOn('seek-slider', 'input', onSeek);
    safeOn('fs-seek', 'input', onSeek);
    ['seek-slider', 'fs-seek'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const endSeek = () => { isSeeking = false; };
      el.addEventListener('pointerup', endSeek);
      el.addEventListener('change', endSeek);
      el.addEventListener('touchend', endSeek);
    });

    safeOn('btn-play-pause', 'click', togglePlay);
    safeOn('fs-play', 'click', togglePlay);
    safeOn('btn-next', 'click', nextTrack);
    safeOn('fs-next', 'click', nextTrack);
    safeOn('btn-prev', 'click', prevTrack);
    safeOn('fs-prev', 'click', prevTrack);
    safeOn('btn-shuffle', 'click', toggleShuffle);
    safeOn('fs-shuffle', 'click', toggleShuffle);
    safeOn('btn-repeat', 'click', cycleRepeat);
    safeOn('fs-repeat', 'click', cycleRepeat);
    safeOn('player-like', 'click', (e) => { e.stopPropagation(); toggleLike(currentTrackId); });
    safeOn('fs-like', 'click', () => toggleLike(currentTrackId));

    ['volume-slider', 'fs-volume'].forEach((id) => safeOn(id, 'input', (e) => {
      volume = Number(e.target.value) / 100;
      isMuted = volume === 0;
      applyVolume();
      if (playbackTarget === 'pc') sendPcCommand({ action: 'volume', value: volume });
    }));
    ['btn-mute', 'fs-mute'].forEach((id) => safeOn(id, 'click', () => {
      isMuted = !isMuted;
      applyVolume();
    }));

    const speedPop = document.getElementById('speed-pop');
    safeOn('btn-speed', 'click', (e) => {
      e.stopPropagation();
      if (speedPop) speedPop.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (speedPop && !e.target.closest('.speed-wrap')) speedPop.classList.add('hidden');
    });
    document.querySelectorAll('[data-speed-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = Number(btn.dataset.speedPreset);
        setCustomSpeed(sp, Math.abs(sp - 1) > 0.01);
      });
    });
    document.querySelectorAll('[data-fs-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = Number(btn.dataset.fsSpeed);
        setCustomSpeed(sp, Math.abs(sp - 1) > 0.01);
      });
    });
    safeOn('speed-range', 'input', (e) => setCustomSpeed(Number(e.target.value)));
    safeOn('speed-pitch', 'change', (e) => {
      preservePitch = e.target.checked;
      applySpeedAndPitch(null);
    });
    safeOn('fs-speed-pill', 'click', () => {
      const next = Math.abs(playbackRate - 1) < 0.02 ? 0.85 : Math.abs(playbackRate - 0.85) < 0.02 ? 1.15 : 1.0;
      setCustomSpeed(next, Math.abs(next - 1) > 0.01);
    });

    safeOn('player-open-fs', 'click', (e) => {
      if (e.target.closest('#player-like')) return;
      openFsOverlay('cover');
    });
    safeOn('btn-fullscreen', 'click', () => openFsOverlay('cover'));
    safeOn('btn-rp-expand', 'click', () => openFsOverlay('cover'));
    safeOn('fs-close', 'click', closeFsOverlay);
    document.querySelectorAll('.fs-tab').forEach((btn) => btn.addEventListener('click', () => setFsTab(btn.dataset.fsTab)));
    safeOn('fs-lyrics-scroll', 'click', (e) => {
      const line = e.target.closest('[data-lrc-time]');
      if (!line) return;
      const t = Number(line.dataset.lrcTime) + trackOffsetSec(getTrack(currentTrackId));
      if (isFinite(t)) { audio.currentTime = Math.max(0, t); updateLyricsUI(audio.currentTime, true); }
    });

    safeOn('nav-back', 'click', () => { if (navIdx > 0) { navIdx--; navigateTo(navHistory[navIdx], false); } });
    safeOn('nav-forward', 'click', () => { if (navIdx < navHistory.length - 1) { navIdx++; navigateTo(navHistory[navIdx], false); } });
    safeOn('btn-home', 'click', () => navigateTo({ type: 'home' }));
    safeOn('btn-account', 'click', () => navigateTo({ type: 'account' }));
    safeOn('btn-settings', 'click', () => navigateTo({ type: 'settings' }));
    safeOn('btn-shortcuts', 'click', openShortcutsModal);
    document.addEventListener('mouseover', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-track-id], [data-play-card]') : null;
      const id = row ? (row.dataset.trackId || row.dataset.playCard) : '';
      if (!id || id === warmCandidate) return;
      warmCandidate = id;
      if (warmTimer) clearTimeout(warmTimer);
      warmTimer = setTimeout(() => { if (warmCandidate === id) warmTrack(id); }, 180);
    });
    document.addEventListener('pointerdown', (e) => {
      const row = e.target && e.target.closest ? e.target.closest('[data-track-id], [data-play-card]') : null;
      if (!row) return;
      const id = row.dataset.trackId || row.dataset.playCard;
      if (warmTimer) { clearTimeout(warmTimer); warmTimer = 0; }
      warmCandidate = '';
      warmTrack(id);
    }, true);
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (img && img.tagName === 'IMG' && img.dataset && img.dataset.coverId) retryCoverImg(img);
    }, true);
    document.addEventListener('dblclick', (e) => {
      const cover = e.target && e.target.closest ? e.target.closest('.np-cover, #fs-cover') : null;
      if (!cover || (e.target.closest && e.target.closest('button'))) return;
      const action = appearance.coverDblClick || 'favorite';
      if (action === 'lyrics') openFsOverlay('lyrics');
      else if (action === 'slowed') { const next = Math.abs(playbackRate - 0.85) < 0.02 ? 1.0 : 0.85; setCustomSpeed(next, Math.abs(next - 1) > 0.01); }
      else toggleLike(currentTrackId);
    });
    safeOn('btn-new-playlist', 'click', () => {
      const name = window.prompt('New playlist name');
      if (name && name.trim()) createPlaylist(name.trim());
    });
    ['modal-root'].forEach((id) => {
      const root = document.getElementById(id);
      if (root) root.addEventListener('click', (e) => { if (e.target.closest('[data-modal-close]')) closeModal(); });
    });
    safeOn('btn-target-toggle', 'click', () => {
      playbackTarget = playbackTarget === 'device' ? 'pc' : 'device';
      if (playbackTarget === 'pc') {
        // Stop local audio so it does not keep playing while the PC is controlled.
        try { audio.pause(); } catch {}
        isPlaying = false;
        updatePlayerUI();
      }
      const btn = document.getElementById('btn-target-toggle');
      if (btn) btn.classList.toggle('remote', playbackTarget === 'pc');
      const lbl = document.getElementById('target-label');
      if (lbl) lbl.textContent = playbackTarget === 'pc' ? 'PC Remote' : 'Device';
      showToast(playbackTarget === 'pc' ? 'Controlling desktop PC playback' : 'Streaming audio to this device');
    });
    safeOn('top-search-input', 'input', (e) => {
      topSearch = e.target.value;
      if (topSearch.trim()) navigateTo({ type: 'search' }, currentView.type !== 'search');
      else if (currentView.type === 'search') navigateTo({ type: 'home' });
    });
    safeOn('library-search-input', 'input', (e) => { sidebarQuery = e.target.value; renderSidebar(); });
    document.querySelectorAll('.library-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        sidebarFilter = chip.dataset.libFilter || 'all';
        document.querySelectorAll('.library-chip').forEach((c) => c.classList.toggle('active', c === chip));
        renderSidebar();
      });
    });

    document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.mobTab;
        if (tab === 'home') navigateTo({ type: 'home' });
        else if (tab === 'search') {
          navigateTo({ type: 'search' });
          setTimeout(() => {
            const inp = document.getElementById('top-search-input');
            if (inp) inp.focus();
          }, 40);
        } else if (tab === 'library') navigateTo({ type: 'library' });
        else if (tab === 'account') navigateTo({ type: 'account' });
      });
    });

    document.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'track-sort') {
        sortBy = e.target.value;
        try { store.set('crimson_web_sort', sortBy); } catch {}
        renderTrackRows();
      }
    });

    document.addEventListener('keydown', (e) => {
      const el = e.target;
      const tag = (el && el.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key;
      if (key === ' ' || key === 'Spacebar') { if (tag === 'BUTTON') return; e.preventDefault(); togglePlay(); }
      else if (key === 'ArrowRight') { if (audio.duration && isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, (audio.currentTime || 0) + 5); }
      else if (key === 'ArrowLeft') { if (audio.duration && isFinite(audio.duration)) audio.currentTime = Math.max(0, (audio.currentTime || 0) - 5); }
      else if (key === 'ArrowUp') { e.preventDefault(); volume = Math.min(1, Math.round((volume + 0.05) * 100) / 100); isMuted = false; applyVolume(); }
      else if (key === 'ArrowDown') { e.preventDefault(); volume = Math.max(0, Math.round((volume - 0.05) * 100) / 100); isMuted = volume === 0; applyVolume(); }
      else if (key === 'm' || key === 'M') { isMuted = !isMuted; applyVolume(); }
      else if (key === 'n' || key === 'N') nextTrack();
      else if (key === 'p' || key === 'P') prevTrack();
      else if (key === 's' || key === 'S') toggleShuffle();
      else if (key === 'r' || key === 'R') cycleRepeat();
      else if (key === 'f' || key === 'F') openFsOverlay('cover');
      else if (key === 'l' || key === 'L') toggleLike(currentTrackId);
      else if (key === '[') adjustLyricOffset(-0.25);
      else if (key === ']') adjustLyricOffset(0.25);
      else if (key === '?') openShortcutsModal();
      else if (key === 'Escape') {
        const mr = document.getElementById('modal-root');
        if (mr && !mr.classList.contains('hidden')) closeModal();
        else closeFsOverlay();
      }
      else if (key === '/') { e.preventDefault(); const si = document.getElementById('top-search-input'); if (si) si.focus(); }
    });
  }

  function applyVolume() {
    volume = Math.max(0, Math.min(1, volume));
    audio.muted = isMuted;
    audio.volume = isMuted ? 0 : Math.pow(volume, 3);
    try {
      store.set('crimson_web_volume', String(volume));
      store.set('crimson_web_muted', isMuted ? '1' : '0');
    } catch {}
    try { persistSettingsSoon(); } catch {}
    if (dspGraph) dspGraph.out.gain.value = outputLevel();
    ['btn-mute', 'fs-mute'].forEach((id) => {
      const mb = document.getElementById(id);
      if (mb) mb.textContent = isMuted ? '🔇' : '🔊';
    });
    ['volume-slider', 'fs-volume'].forEach((id) => {
      const s = document.getElementById(id);
      if (s) s.value = String(Math.round(volume * 100));
    });
  }

  function adjustLyricOffset(deltaSec) {
    const track = getTrack(currentTrackId);
    if (!track) { showToast('No song playing'); return; }
    const cur = typeof track.lyricOffsetMs === 'number' && isFinite(track.lyricOffsetMs)
      ? track.lyricOffsetMs
      : (typeof track.lyricsOffset === 'number' && isFinite(track.lyricsOffset) ? track.lyricsOffset * 1000 : 0);
    const next = Math.max(-15000, Math.min(15000, Math.round(cur + deltaSec * 1000)));
    track.lyricOffsetMs = next;
    activeLyricIdx = -1;
    scheduleCloudPush();
    updateLyricsUI(audio.currentTime || 0, true);
    showToast(`Lyrics offset ${next > 0 ? '+' : ''}${(next / 1000).toFixed(2)}s`);
  }

  function closeModal() {
    const root = document.getElementById('modal-root');
    if (!root) return;
    root.classList.add('hidden');
    root.setAttribute('aria-hidden', 'true');
    const body = document.getElementById('modal-body');
    if (body) body.innerHTML = '';
  }

  function createPlaylist(name) {
    if (!Array.isArray(library.playlists)) library.playlists = [];
    const pl = {
      id: 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: String(name || 'New Playlist').slice(0, 80),
      trackIds: [],
      createdAt: new Date().toISOString()
    };
    library.playlists.push(pl);
    scheduleCloudPush();
    renderSidebar();
    if (currentView.type === 'library') renderMain();
    showToast('Playlist created');
    return pl;
  }

  function addTrackToPlaylist(playlistId, trackId) {
    const pl = (library.playlists || []).find((p) => p && p.id === playlistId);
    if (!pl || !getTrack(trackId)) return;
    if (!Array.isArray(pl.trackIds)) pl.trackIds = [];
    if (pl.trackIds.includes(trackId)) { showToast('Already in playlist'); return; }
    pl.trackIds.push(trackId);
    scheduleCloudPush();
    renderSidebar();
    if (currentView.type === 'playlist' && currentView.id === playlistId) renderMain();
    showToast(`Added to ${pl.name || 'playlist'}`);
  }

  function openAddToPlaylist(trackId) {
    const track = getTrack(trackId);
    const root = document.getElementById('modal-root');
    const titleEl = document.getElementById('modal-title');
    const body = document.getElementById('modal-body');
    if (!track || !root || !body) return;
    if (titleEl) titleEl.textContent = 'Add to playlist';
    const pls = library.playlists || [];
    body.innerHTML = `
      <div class="modal-sub">${escapeHtml(track.title || 'Unknown')} — ${escapeHtml(track.artist || 'Unknown Artist')}</div>
      <div class="modal-list">
        ${pls.length ? pls.map((pl) => {
          const has = Array.isArray(pl.trackIds) && pl.trackIds.includes(trackId);
          const cov = playlistCoverUrl(pl);
          const count = Array.isArray(pl.trackIds) ? pl.trackIds.length : 0;
          return `<button type="button" class="modal-list-item" data-add-pl="${escapeHtml(pl.id)}" ${has ? 'disabled' : ''}>
            <div class="library-item-cover cover-playlist"><span class="cover-fallback" aria-hidden="true">♪</span>${cov ? coverImgTag(pl, 'playlist') : ''}</div>
            <div class="library-item-meta"><div class="library-item-title">${escapeHtml(pl.name || 'Playlist')}</div>
            <div class="library-item-subtitle">${has ? 'Already in playlist' : `${count} song${count === 1 ? '' : 's'}`}</div></div>
          </button>`;
        }).join('') : '<div class="empty-state">No playlists yet. Create one below.</div>'}
      </div>
      <div class="modal-new-pl">
        <input type="text" id="new-pl-name" class="inline-search" placeholder="New playlist name..." maxlength="80">
        <button type="button" class="pill-btn" id="new-pl-add">Create &amp; add</button>
      </div>
    `;
    root.classList.remove('hidden');
    root.setAttribute('aria-hidden', 'false');
    body.querySelectorAll('[data-add-pl]').forEach((btn) => btn.addEventListener('click', () => {
      addTrackToPlaylist(btn.dataset.addPl, trackId);
      closeModal();
    }));
    const createBtn = document.getElementById('new-pl-add');
    if (createBtn) createBtn.addEventListener('click', () => {
      const name = (document.getElementById('new-pl-name') || {}).value.trim();
      if (!name) { showToast('Enter a playlist name'); return; }
      const pl = createPlaylist(name);
      addTrackToPlaylist(pl.id, trackId);
      closeModal();
    });
    const nameInput = document.getElementById('new-pl-name');
    if (nameInput) {
      nameInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (createBtn) createBtn.click();
      });
      setTimeout(() => { try { nameInput.focus(); } catch {} }, 30);
    }
  }

  function openShortcutsModal() {
    const root = document.getElementById('modal-root');
    const titleEl = document.getElementById('modal-title');
    const body = document.getElementById('modal-body');
    if (!root || !body) return;
    if (titleEl) titleEl.textContent = 'Keyboard shortcuts';
    const rows = [
      ['Space', 'Play / Pause'],
      ['Q', 'Toggle queue panel'],
      ['Ctrl / ⌘ + K', 'Focus search'],
      ['← / →', 'Seek 5 seconds'],
      ['↑ / ↓', 'Volume'],
      ['M / m', 'Mute'],
      ['N / P', 'Next / Previous track'],
      ['S', 'Shuffle'],
      ['R', 'Repeat'],
      ['L', 'Like current song'],
      ['F', 'Full-screen player'],
      ['[ / ]', 'Lyrics offset -/+ 0.25s'],
      ['/', 'Focus search'],
      ['Esc', 'Close overlay or dialog'],
      ['?', 'Show this help']
    ];
    body.innerHTML = `<div class="shortcut-list">${rows.map(([k, d]) => `<div class="shortcut-item"><kbd>${escapeHtml(k)}</kbd><span>${escapeHtml(d)}</span></div>`).join('')}</div>`;
    root.classList.remove('hidden');
    root.setAttribute('aria-hidden', 'false');
  }

  document.addEventListener('pointerdown', () => { try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch {} }, true);

  function init() {
    try {
      wireEvents();
    } catch (err) {
      console.error('wireEvents error:', err);
    }

    try {
      wireMediaSession();
    } catch (err) {
      console.warn('wireMediaSession error:', err);
    }

    try {
      authSession = loadStoredAuth();
      updateAccountBadge();
      try { applyAppearance(); } catch (err) { console.warn('applyAppearance error:', err); }
      try { applyVolume(); } catch (err) { console.warn('applyVolume error:', err); }
      // The page was served by the PC origin, so treat it as available immediately.
      if (/^https?:/.test(location.origin) && !location.hostname.endsWith('github.io')) {
        originHostAvailable = true;
        remoteHostUrl = location.origin.replace(/\/+$/, '');
        const pill = document.getElementById('sidebar-conn-pill');
        if (pill) { pill.textContent = 'PC Online'; pill.className = 'conn-pill ok'; }
      }
      pingOriginHost().catch(() => {});
    } catch (err) {
      console.warn('loadStoredAuth error:', err);
    }

    // 1. Instant Cache-First Library Render (< 100ms)
    try {
      const cached = loadCachedLibrary();
      if (cached && (cached.tracks.length || cached.playlists.length || cached.favorites.length)) {
        library = cached;
        rebuildTrackIndex();
        try { hydrateFromLibrarySettings(); } catch {}
        try { restoreWebSession(); } catch {}
      }
      try { renderSidebar(); } catch (err) { console.warn('renderSidebar error:', err); }
      if (!authSession && (!cached || !cached.tracks.length)) {
        navigateTo({ type: 'account' }, false);
      } else {
        renderMain();
      }
      renderNowPlaying();
      updatePlayerUI();
    } catch (err) {
      console.error('initial render error:', err);
    }

    // 2. Background cloud sync without blocking UI
    if (authSession) {
      pullCloudLibrary({ background: true }).catch((e) => console.warn('Background sync error:', e));
    }

    if (CLOUD) {
      updateHostStatusPill();
      // Keep links fresh in a tab that stays open for days.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshCloudLinks(); });
    }

    // 2a. Auto-sync: pull desktop changes (covers, Canvas, metadata, settings) on focus and on a timer.
    let lastBackgroundPull = 0;
    const backgroundPullNow = () => {
      if (!authSession || document.hidden) return;
      const now = Date.now();
      if (now - lastBackgroundPull < 5000) return;
      lastBackgroundPull = now;
      pullCloudLibrary({ background: true }).catch((e) => console.warn('Background sync error:', e));
    };
    setInterval(backgroundPullNow, 30000);
    window.addEventListener('focus', backgroundPullNow);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundPullNow(); });

    // Save the play state for the desktop app and push it when it changes.
    const flushSession = () => { try { saveWebSession(); } catch {} };
    window.addEventListener('pagehide', flushSession);
    window.addEventListener('beforeunload', flushSession);
    // Every 8 s: save the position on this device only. The cloud gets the session on pause and on track change.
    setInterval(() => { if (isPlaying && !document.hidden && !radioId) { try { saveWebSession(false); } catch {} } }, 8000);

    // 2b. Prepare the songs most likely to play first (recently played, then the first tracks).
    try {
      const recent = (library.recentlyPlayed || []).filter(Boolean);
      const firstId = recent[0] || (library.tracks && library.tracks[0] && library.tracks[0].id);
      const secondId = recent[1] || (library.tracks && library.tracks[1] && library.tracks[1].id);
      if (firstId && authSession) {
        setTimeout(() => {
          if (currentTrackId) return;
          const p = prepareTrackForPlayback(firstId);
          if (p && secondId && secondId !== firstId && typeof p.then === 'function') {
            p.then(() => { if (!currentTrackId && !activePrefetch) prepareTrackForPlayback(secondId); }).catch(() => {});
          }
        }, 600);
      }
    } catch {}

    // 3. Stale-While-Revalidate Service Worker
    try {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('./sw.js').catch((err) => {
          console.warn('SW registration failed:', err);
        });
      }
    } catch (err) {
      console.warn('SW register error:', err);
    }
  }

  /* ---------- Desktop features: right-click menu, queue panel, autoplay, search keys ---------- */
  let autoplayOn = true;
  try { autoplayOn = store.get('crimson_web_autoplay') !== '0'; } catch {}

  // When the queue runs out, add similar songs: same artist first, then same genre, then random.
  function extendQueue() {
    const now = getTrack(currentTrackId);
    if (!autoplayOn || !now || playbackTarget !== 'device' || repeatMode !== 'off' || queueIndex < queue.length - 1) return;
    const used = new Set(queue);
    const score = (t) => (t.artist === now.artist ? 2 : 0) + (now.genre && t.genre === now.genre ? 1 : 0) + Math.random() * 0.9;
    const picks = (library.tracks || []).filter((t) => !used.has(t.id))
      .map((t) => [score(t), t.id]).sort((a, b) => b[0] - a[0]).slice(0, 10).map((x) => x[1]);
    queue.push(...picks);
    baseQueue.push(...picks);
  }

  function popup(id, html) {
    document.getElementById(id)?.remove();
    const el = document.createElement('div');
    el.id = id;
    el.className = 'cx-pop';
    el.innerHTML = html;
    document.body.appendChild(el);
    return el;
  }
  const closePopups = (sel = '.cx-pop') => document.querySelectorAll(sel).forEach((el) => el.remove());

  function openTrackMenu(id, x, y) {
    const t = getTrack(id);
    if (!t) return;
    const artist = t.artist || 'Unknown Artist';
    const items = [
      ['Play', () => playTrack(id, visibleTracks)],
      ['Play next', () => addToQueue(id, true)],
      ['Add to queue', () => addToQueue(id, false)],
      ['Add to playlist…', () => openAddToPlaylist(id)],
      [(library.favorites || []).includes(id) ? 'Remove from Liked' : 'Add to Liked', () => toggleLike(id)],
      ['Go to artist', () => navigateTo({ type: 'artist', name: artist })],
      ['Go to album', () => navigateTo({ type: 'album', name: t.album || 'Unknown Album' })],
      ['Edit details and tags', () => editSong(id)],
      ['Edit lyrics', () => editLyrics(id)],
      ['Beat sync', () => calibrate(id)],
      ['Make slowed version', () => makeRemix(id, 'slowed')],
      ['Make sped-up version', () => makeRemix(id, 'spedup')],
      ['Select', () => { picked.add(id); paintPicked(); }]
    ];
    const open = openPl();
    if (open && !open.smart) items.push(['Remove from this playlist', () => removeFrom(open, [id])]);
    closePopups();
    const menu = popup('cx-menu', items.map(([label], i) => `<button type="button" data-i="${i}">${label}</button>`).join(''));
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) { menu.remove(); items[b.dataset.i][1](); }
    });
  }

  function renderQueuePanel() {
    const start = Math.max(0, queueIndex);
    const rows = queue.slice(start, start + 60).map((id, n) => {
      const i = start + n;
      const t = getTrack(id);
      if (!t) return '';
      const tools = i > queueIndex ? `<button type="button" data-up="${i}" title="Move up">↑</button><button type="button" data-del="${i}" title="Remove">✕</button>` : '';
      return `<div class="cx-row${i === queueIndex ? ' on' : ''}"><button type="button" class="cx-song" data-jump="${i}">${escapeHtml(t.title || 'Untitled')}<small>${escapeHtml(t.artist || '')}</small></button>${tools}</div>`;
    }).join('');
    const panel = popup('cx-queue', `<header><b>Queue</b><button type="button" data-auto>Autoplay ${autoplayOn ? 'on' : 'off'}</button><button type="button" data-clear>Clear</button><button type="button" data-x>✕</button></header>${rows || '<p>Nothing queued. Right-click a song to add it.</p>'}`);
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      e.stopPropagation();
      const d = b.dataset;
      if ('x' in d) { panel.remove(); return; }
      if ('jump' in d) { queueIndex = Number(d.jump); playTrack(queue[queueIndex]); }
      else if ('del' in d) queue.splice(Number(d.del), 1);
      else if ('up' in d) {
        const i = Number(d.up);
        if (i - 1 > queueIndex) [queue[i - 1], queue[i]] = [queue[i], queue[i - 1]];
      } else if ('clear' in d) queue.splice(queueIndex + 1);
      else if ('auto' in d) {
        autoplayOn = !autoplayOn;
        try { store.set('crimson_web_autoplay', autoplayOn ? '1' : '0'); } catch {}
      }
      renderQueuePanel();
      schedulePreload();
    });
  }
  function toggleQueuePanel() {
    if (document.getElementById('cx-queue')) closePopups('#cx-queue');
    else renderQueuePanel();
  }

  function initExtras() {
    const style = document.createElement('style');
    style.textContent = `.cx-pop{position:fixed;z-index:9999;background:#1b1b1f;color:#eee;border:1px solid #ffffff1f;border-radius:10px;box-shadow:0 12px 40px #000a;padding:6px}
.cx-pop button{background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:8px 10px;border-radius:6px;text-align:left}
.cx-pop button:hover{background:#ffffff17}
#cx-menu{display:flex;flex-direction:column;min-width:190px}
#cx-queue{right:12px;bottom:100px;width:min(360px,calc(100vw - 24px));max-height:60vh;overflow:auto}
#cx-queue header,.cx-row{display:flex;align-items:center;gap:2px}
#cx-queue header b,.cx-song{flex:1;min-width:0;padding-left:8px}
.cx-pop .cx-song{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cx-song small{display:block;opacity:.6}
.cx-row.on .cx-song{color:#ff4d6a}
#cx-queue p{padding:8px;opacity:.7}`;
    document.head.appendChild(style);

    const full = document.getElementById('btn-fullscreen');
    if (full) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ctrl-btn';
      b.title = 'Queue (Q)';
      b.setAttribute('aria-label', 'Queue');
      b.textContent = '☰';
      b.addEventListener('click', toggleQueuePanel);
      full.before(b);
    }
    // Right-click (or long-press on Android) on any song row.
    document.addEventListener('contextmenu', (e) => {
      const row = e.target.closest && e.target.closest('.track-row[data-track-id]');
      if (!row) return;
      e.preventDefault();
      openTrackMenu(row.dataset.trackId, e.clientX, e.clientY);
    });
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#cx-menu')) closePopups('#cx-menu'); });
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#cx-tools, [aria-label="Tools"]')) closePopups('#cx-tools'); });
    document.addEventListener('scroll', () => closePopups('#cx-menu'), true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closePopups(); return; }
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      const find = ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing);
      if (find) { e.preventDefault(); document.getElementById('top-search-input')?.focus(); }
      else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'q') toggleQueuePanel();
    });
    audio.addEventListener('playing', () => {
      extendQueue();
      if (document.getElementById('cx-queue')) renderQueuePanel();
    });
  }

  /* ---------- Tools menu: more desktop features ---------- */
  let stopAfter = false, fadeOn = false, loop = null, ghost = null;
  try { fadeOn = store.get('crimson_web_fade') === '1'; } catch {}

  // Same rules as the desktop app's smart playlists.
  function playlistTracks(pl) {
    if (!pl.smart) return (pl.trackIds || []).map(getTrack).filter(Boolean);
    const r = pl.rules || {};
    const keys = ['playsMin', 'playsMax', 'addedAfter', 'addedBefore', 'durationMin', 'durationMax'];
    if (!r.artist && !r.excludeRemix && keys.every((k) => r[k] == null)) return [];
    const out = (v, min, max) => (min != null && v < min) || (max != null && v > max);
    return (library.tracks || []).filter((t) =>
      (!r.artist || String(t.artist || 'Unknown Artist').toLowerCase().includes(r.artist.toLowerCase())) &&
      !out(Number(t.playCount) || 0, r.playsMin, r.playsMax) &&
      !out(Number(t.addedAt) || 0, r.addedAfter, r.addedBefore) &&
      !out(Number(t.duration) || 0, r.durationMin, r.durationMax) &&
      !(r.excludeRemix && t.isRemix));
  }

  function setAccent(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    appearance.customAccent = hex;
    chameleonEnabled = false;
    try { store.set('crimson_web_chameleon', '0'); store.set('crimson_web_accent', hex); } catch {}
    saveAppearance();
    applyAccentColor();
  }
  const playlistsChanged = () => { scheduleCloudPush(); renderSidebar(); renderMain(); };

  function exportM3u(pl) {
    const lines = playlistTracks(pl).map((t) => `#EXTINF:${Math.round(t.duration || -1)},${t.artist || ''} - ${t.title || ''}\n${t.path || t.title}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['#EXTM3U\n' + lines.join('\n')], { type: 'audio/x-mpegurl' }));
    a.download = String(pl.name).replace(/[\\/:*?"<>|]/g, '_') + '.m3u8';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function openMiniPlayer() {
    if (!window.documentPictureInPicture) { showToast('Mini player needs Chrome or Edge'); return; }
    const win = await documentPictureInPicture.requestWindow({ width: 300, height: 130 });
    win.document.body.style.cssText = 'background:#121214;color:#eee;font:14px system-ui;text-align:center';
    win.document.body.innerHTML = '<b></b><p></p><button>⏮</button> <button>⏯</button> <button>⏭</button>';
    const [prev, play, next] = win.document.querySelectorAll('button');
    prev.onclick = prevTrack; play.onclick = togglePlay; next.onclick = nextTrack;
    const update = () => {
      const t = getTrack(currentTrackId) || {};
      win.document.querySelector('b').textContent = t.title || 'Nothing playing';
      win.document.querySelector('p').textContent = t.artist || '';
    };
    update();
    audio.addEventListener('playing', update);
    win.addEventListener('pagehide', () => audio.removeEventListener('playing', update));
  }

  function openTools() {
    if (document.getElementById('cx-tools')) { closePopups('#cx-tools'); return; }
    const pl = currentView.type === 'playlist' && (library.playlists || []).find((p) => p.id === currentView.id);
    const items = [
      ['Open queue', renderQueuePanel],
      ['Edit lyrics for this song', () => editLyrics(currentTrackId)],
      ['Beat sync for this song', () => calibrate(currentTrackId)],
      ['Shuffle play this view', () => {
        if (!visibleTracks.length) return showToast('No songs in this view');
        if (!isShuffle) toggleShuffle();
        playTrack(visibleTracks[Math.floor(Math.random() * visibleTracks.length)].id, visibleTracks);
      }],
      [!loop ? 'A-B loop: set start' : loop.b == null ? 'A-B loop: set end' : 'A-B loop: turn off', () => {
        const now = audio.currentTime;
        if (!loop) loop = { id: currentTrackId, a: now };
        else if (loop.b == null && now > loop.a + 1) loop.b = now;
        else loop = null;
      }],
      [`Stop after this song: ${stopAfter ? 'on' : 'off'}`, () => { stopAfter = !stopAfter; }],
      [`Crossfade (saved songs): ${fadeOn ? 'on' : 'off'}`, () => { fadeOn = !fadeOn; store.set('crimson_web_fade', fadeOn ? '1' : '0'); }],
      ['Mini player', openMiniPlayer],
      ['Save queue as playlist', () => {
        const name = queue.length && prompt('Playlist name');
        if (!name) return;
        createPlaylist(name).trackIds = [...new Set(queue)];
        playlistsChanged();
      }]
    ];
    if (pl) items.push(
      ['Rename this playlist', () => {
        const name = (prompt('New name', pl.name) || '').trim();
        if (name) { pl.name = name.slice(0, 80); playlistsChanged(); }
      }],
      ['Export as M3U', () => exportM3u(pl)],
      ['Delete this playlist', () => {
        if (!confirm(`Delete "${pl.name}"? The songs stay in your library.`)) return;
        library.playlists = library.playlists.filter((p) => p !== pl);
        navigateTo({ type: 'home' });
        playlistsChanged();
      }]);
    const menu = popup('cx-tools', items.map(([label], i) => `<button type="button" data-i="${i}">${label}</button>`).join('') +
      `<label style="padding:8px 10px">Accent color <input type="color" value="${/^#[0-9a-f]{6}$/i.test(appearance.customAccent || '') ? appearance.customAccent : '#e11d48'}"></label>`);
    menu.querySelector('input').addEventListener('input', (e) => setAccent(e.target.value));
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) { menu.remove(); items[b.dataset.i][1](); }
    });
  }

  function initTools() {
    const full = document.getElementById('btn-fullscreen');
    if (full) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ctrl-btn'; b.title = 'Tools'; b.textContent = '✦';
      b.setAttribute('aria-label', 'Tools');
      b.addEventListener('click', openTools);
      full.before(b);
    }
    // Phones hide the player's extra buttons, so Tools also lives in the top bar.
    const top = document.querySelector('.top-right');
    if (top) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'top-circle-btn cx-mobile'; b.textContent = '✦';
      b.setAttribute('aria-label', 'Tools');
      b.addEventListener('click', openTools);
      top.prepend(b);
    }
    // Long-press a song for its menu (iPhone has no right-click event).
    let hold = 0, held = false;
    const cancel = () => clearTimeout(hold);
    document.addEventListener('touchstart', (e) => {
      cancel(); held = false;
      const row = e.target.closest('.track-row[data-track-id]');
      if (!row) return;
      const { clientX, clientY } = e.touches[0];
      hold = setTimeout(() => { held = true; openTrackMenu(row.dataset.trackId, clientX, clientY); }, 500);
    }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach((n) => document.addEventListener(n, cancel, { passive: true }));
    // The tap that ends a long-press must not also play the song.
    document.addEventListener('click', (e) => {
      if (held && !e.target.closest('#cx-menu')) { e.stopPropagation(); e.preventDefault(); }
      held = false;
    }, true);

    const accent = store.get('crimson_web_accent');
    if (accent) setAccent(accent);

    audio.addEventListener('ended', (e) => {
      if (!stopAfter) return;
      stopAfter = false; isPlaying = false; updatePlayerUI();
      e.stopImmediatePropagation();
    }, true);

    audio.addEventListener('timeupdate', () => {
      if (loop && loop.id !== currentTrackId) loop = null;
      if (loop && loop.b != null && audio.currentTime >= loop.b) audio.currentTime = loop.a;
      const left = audio.duration - audio.currentTime;
      const blob = cachedAudioBlobUrl(currentTrackId);
      if (!fadeOn || (volumeLocked && volume < 1) || ghost || loop || stopAfter || audioStarting || audio.paused || !blob || !(left > 0.3 && left <= (Number(store.get('crimson_web_fade_sec')) || 5)) ||
          repeatMode === 'one' || playbackTarget !== 'device' || queueIndex >= queue.length - 1) return;
      // Crossfade: a second player finishes the old song while the next one fades in.
      ghost = new Audio(blob);
      ghost.currentTime = audio.currentTime;
      ghost.volume = audio.volume;
      ghost.play().catch(() => {});
      const from = Number(getTrack(currentTrackId)?.bpm);
      nextTrack();
      const to = Number(getTrack(currentTrackId)?.bpm);
      const ratio = flag('bpm', false) && from && to && Math.abs(from / to - 1) <= 0.08 ? from / to : 1;
      const began = performance.now();
      const timer = setInterval(() => {
        const k = Math.min(1, (performance.now() - began) / (left * 1000));
        const full = isMuted ? 0 : Math.pow(volume, 3);
        audio.volume = full * k;
        if (ghost) ghost.volume = full * (1 - k);
        if (ratio !== 1) audio.playbackRate = playbackRate * (ratio + (1 - ratio) * k);
        if (k === 1) { clearInterval(timer); ghost.pause(); ghost = null; }
      }, 100);
    });
    audio.addEventListener('pause', () => { if (ghost && !audioStarting) ghost.pause(); });
  }

  if ('serviceWorker' in navigator && !navigator.serviceWorker.controller) {
    navigator.serviceWorker.ready.then((reg) => reg.active && reg.active.postMessage('claim')).catch(() => {});
  }
  /* ---------- Desktop look ---------- */
  const flag = (k, def) => { const v = store.get('crimson_web_' + k); return v == null || v === '' ? def : v === '1'; };
  const setFlag = (k, on) => store.set('crimson_web_' + k, on ? '1' : '0');

  function ago(value) {
    const ms = Number(value) || Date.parse(value);
    if (!ms) return '';
    const d = Math.floor((Date.now() - ms) / 86400000);
    return d < 1 ? 'Today' : d === 1 ? '1 day ago' : d < 30 ? d + ' days ago' : new Date(ms).toLocaleDateString();
  }
  function add(parent, cls, html, tag = 'div') {
    const el = document.createElement(tag);
    el.className = cls; el.innerHTML = html;
    parent.appendChild(el);
    return el;
  }
  // Seek bar drawn as a waveform (a pattern made from the song id, not the real audio).
  let waveId = null;
  function paintWave() {
    const s = document.getElementById('seek-slider');
    if (!s) return;
    s.classList.toggle('cx-wave', flag('wave', true));
    s.style.setProperty('--p', (s.value / s.max) * 100 + '%');
    if (waveId === currentTrackId) return;
    waveId = currentTrackId;
    let h = 7, bars = '';
    for (const c of String(waveId)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    for (let i = 0; i < 120; i++) {
      h = (h * 1103515245 + 12345) >>> 0;
      const y = 6 + ((h >>> 16) % 19);
      bars += `<rect x="${i * 5}" y="${(26 - y) / 2}" width="3" height="${y}"/>`;
    }
    s.style.setProperty('--wave', `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 26" preserveAspectRatio="none">${bars}</svg>`)}")`);
  }

  function decorate() {
    const main = document.getElementById('main-content');
    if (!main) return;
    playlistPage(main);
    polish(main);
    document.body.classList.toggle('cx-cols', flag('cols', true));
    main.querySelectorAll('.track-row[data-track-id]:not(.stats-row):not([data-cx])').forEach((row) => {
      const t = getTrack(row.dataset.trackId), dur = row.querySelector('.track-duration');
      if (!t || !dur) return;
      row.dataset.cx = '1';
      dur.insertAdjacentHTML('afterend', `<div class="cx-col">${escapeHtml(t.album || '')}</div><div class="cx-col">${ago(t.addedAt)}</div>`);
      const kind = /sped up|slowed/i.exec(t.title || '');
      if (kind) row.querySelector('.track-title-line')?.insertAdjacentHTML('beforeend', `<span class="cx-badge ${/slow/i.test(kind[0]) ? 'slow' : ''}">${kind[0]}</span>`);
    });
    const first = main.querySelector('.track-row[data-cx]');
    if (first && !main.querySelector('.cx-head')) {
      first.parentElement.insertAdjacentHTML('beforebegin', '<div class="track-row cx-head"><span>#</span><span></span><span>Title</span><span>Plays</span><span>Duration</span><span class="cx-col">Album</span><span class="cx-col">Date added</span></div>');
    }
    const info = main.querySelector('.view-header-info');
    if (info && currentView.type === 'playlist' && !info.querySelector('.cx-total')) {
      const pl = (library.playlists || []).find((p) => p.id === currentView.id);
      if (pl) {
        const min = Math.round(playlistTracks(pl).filter((t) => flag('remix', true) || !t.isRemix).reduce((n, t) => n + (Number(t.duration) || 0), 0) / 60);
        add(info, 'cx-total', `${Math.floor(min / 60)}h ${min % 60}m total`);
      }
    }
    // Artist card under the lyrics, like the desktop side panel.
    const panel = document.getElementById('right-panel-content'), now = getTrack(currentTrackId);
    const queueHead = panel?.querySelector('.section-header');
    if (now && queueHead && !panel.querySelector('.cx-artist')) {
      const songs = library.tracks.filter((t) => t.artist === now.artist);
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'cx-artist';
      card.innerHTML = `<small>ARTIST</small><b>${escapeHtml(now.artist || 'Unknown Artist')}</b><span>${songs.length} songs • ${songs.reduce((n, t) => n + (t.playCount || 0), 0)} plays</span>`;
      card.onclick = () => navigateTo({ type: 'artist', name: now.artist || 'Unknown Artist' });
      queueHead.before(card);
    }
    const body = main.querySelector('.settings-body');
    if (currentView.type === 'settings' && body && !body.querySelector('#cx-settings')) {
      const rows = [
        ['Crossfade', 'Blend into the next song (saved songs)', () => fadeOn, (v) => { fadeOn = v; setFlag('fade', v); }],
        ['Autoplay', 'Keep playing similar songs when the queue ends', () => autoplayOn, (v) => { autoplayOn = v; setFlag('autoplay', v); }],
        ['Waveform seek bar', 'Desktop-style progress bar', () => flag('wave', true), (v) => { setFlag('wave', v); paintWave(); }],
        ['Album and date columns', 'Shown on wide screens', () => flag('cols', true), (v) => { setFlag('cols', v); decorate(); }],
        ['Smart shuffle', 'Favor songs you play less (applies from the next shuffle)', () => flag('smart', false), (v) => setFlag('smart', v)],
        ['Song notifications', 'Show the title and artist when a song starts', () => flag('notify', false), async (v) => {
          const ok = v && 'Notification' in window && (await Notification.requestPermission()) === 'granted';
          setFlag('notify', ok);
          if (v && !ok) { showToast('Notifications are blocked or not supported here'); renderMain(); }
        }],
        ['Live clock and session HUD', 'Time and session length in the corner', () => flag('hud', false), (v) => { setFlag('hud', v); paintHud(); }],
        ['Window edge lighting', 'Thin glowing rim in your accent color', () => flag('edge', false), (v) => { setFlag('edge', v); paintHud(); }],
        ['Data saver', 'Stop saving song starts in advance', () => flag('saver', false), (v) => setFlag('saver', v)],
        ['Sleep timer (30 min)', 'Pause playback after half an hour', () => !!sleepTimerId, (v) => setSleepTimer(v ? 30 : 0)]
      ];
      const sec = add(body, 'settings-section', '<h3>Desktop extras</h3>');
      sec.id = 'cx-settings';
      rows.forEach(([name, help, get, set]) => {
        const label = add(sec, 'setting-row', `<div class="setting-info"><b>${name}</b><br><small>${help}</small></div><input type="checkbox">`, 'label');
        const box = label.querySelector('input');
        box.checked = get();
        box.onchange = () => set(box.checked);
      });
      const slider = (name, key, def, min, max, step, unit, apply) => {
        const row = add(sec, 'setting-row', `<div class="setting-info"><b>${name}</b></div><div class="setting-slider-row"><input type="range" min="${min}" max="${max}" step="${step}" aria-label="${name}"><span class="setting-value"></span></div>`);
        const input = row.querySelector('input'), out = row.querySelector('.setting-value');
        input.value = Number(store.get('crimson_web_' + key)) || def;
        out.textContent = input.value + unit;
        input.oninput = () => { out.textContent = input.value + unit; store.set('crimson_web_' + key, input.value); apply?.(Number(input.value)); };
      };
      slider('Crossfade length', 'fade_sec', 5, 0.5, 12, 0.5, ' s');
      slider('8D rotation speed', '8d_speed', 0.25, 0.05, 1.5, 0.05, ' Hz', (v) => { if (dspGraph?.lfo) dspGraph.lfo.frequency.value = v; });
      const save = add(sec, 'pill-btn', 'Export library as JSON', 'button');
      save.type = 'button';
      save.onclick = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(library, null, 2)], { type: 'application/json' }));
        a.download = 'crimson-library.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
      const clear = add(sec, 'pill-btn', 'Clear saved songs from this device', 'button');
      clear.type = 'button';
      clear.onclick = async () => {
        await Promise.all(['crimson-audio-v1', 'crimson-head-v1'].map((n) => caches.delete(n)));
        showToast('Saved songs cleared');
      };
      moreSettings(sec);
      columnSettings(sec);
    }
  }

  const sessionStart = Date.now();
  function paintHud() {
    document.body.classList.toggle('cx-edge', flag('edge', false) && !perfLite);
    let hud = document.getElementById('cx-hud');
    if (!flag('hud', false)) { hud?.remove(); return; }
    hud = hud || add(document.body, '', '');
    hud.id = 'cx-hud';
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    hud.textContent = `${time}, listening ${Math.floor((Date.now() - sessionStart) / 60000)} min`;
  }

  function initLook() {
    add(document.head, '', `#cx-hud{position:fixed;left:12px;bottom:100px;z-index:50;pointer-events:none;font-size:12px;padding:4px 8px;border-radius:6px;background:#000a;color:#fff}
#cx-rim{display:none;position:fixed;inset:0;z-index:4000;pointer-events:none;box-shadow:inset 0 0 0 1px rgba(var(--accent-rgb),.6),inset 0 0 14px rgba(var(--accent-rgb),calc(.16 + var(--edge-pulse,0)*.38)),inset 0 0 42px rgba(var(--accent-rgb),calc(.06 + var(--edge-pulse,0)*.22))}
body.cx-edge #cx-rim{display:block}
.track-row.current{background:rgba(var(--accent-rgb),.14);box-shadow:inset 0 -2px 0 var(--accent)}
#now-playing{background-image:linear-gradient(180deg,rgba(var(--accent-rgb),.42),transparent 460px)}
.np-lyrics-card{background:rgba(var(--accent-rgb),.45)!important}
.ctrl-btn,.pill-btn{transition:transform .12s,background-color .15s,color .15s}
.ctrl-btn:active,.pill-btn:active{transform:scale(.9)}`, 'style');
    paintHud();
    setInterval(paintHud, 15000);
    let notified = null;
    audio.addEventListener('playing', async () => {
      const t = getTrack(currentTrackId);
      if (!t || notified === t.id) return;
      notified = t.id;
      if (!flag('notify', false) || window.Notification?.permission !== 'granted') return;
      const opts = { body: t.artist || 'Now playing', tag: 'crimson-now-playing', icon: './icon-192.png', silent: true };
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) await reg.showNotification(t.title || 'Untitled', opts);
        else new Notification(t.title || 'Untitled', opts);
      } catch {}
    });
    const playerBtn = (ref, where, text, title, fn) => {
      const el = document.getElementById(ref);
      if (!el) return;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ctrl-btn'; b.textContent = text; b.title = title;
      b.setAttribute('aria-label', title);
      b.onclick = () => fn(b);
      el[where](b);
    };
    playerBtn('btn-repeat', 'after', 'A-B', 'A-B loop', (b) => {
      if (!loop) loop = { id: currentTrackId, a: audio.currentTime };
      else if (loop.b == null && audio.currentTime > loop.a + 1) loop.b = audio.currentTime;
      else loop = null;
      b.classList.toggle('active', !!loop);
      showToast(!loop ? 'Loop off' : loop.b == null ? 'Start set, press again at the end' : 'Looping A-B');
    });
    playerBtn('btn-fullscreen', 'after', '🎤', 'Lyrics', () => openFsOverlay('lyrics'));
    playerBtn('btn-fullscreen', 'before', '⧉', 'Mini player', openMiniPlayer);
    document.querySelector('.top-left')?.insertAdjacentHTML('afterbegin', '<b class="cx-brand">♪ CrimsonPlayer</b>');

    const lib = document.getElementById('library-scroll');
    const chips = document.getElementById('library-chips');
    if (lib && chips) {
      lib.classList.toggle('cx-grid', flag('grid', false));
      const b = add(chips, 'library-chip', '▦', 'button');
      b.type = 'button'; b.title = 'Grid view';
      b.onclick = (e) => { e.stopPropagation(); setFlag('grid', lib.classList.toggle('cx-grid')); };
    }
    const jump = add(document.getElementById('main') || document.body, 'cx-jump', '↓ Jump to playing track', 'button');
    jump.type = 'button';
    jump.onclick = () => document.querySelector('#main-content .track-row.current')?.scrollIntoView({ block: 'center', behavior: 'smooth' });

    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        decorate(); paintWave();
        jump.hidden = !document.querySelector('#main-content .track-row.current');
      });
    };
    new MutationObserver(refresh).observe(document.getElementById('app') || document.body, { childList: true, subtree: true });
    ['timeupdate', 'playing'].forEach((n) => audio.addEventListener(n, paintWave));
    // Turn on the desktop look once: accent from the cover plus its effects.
    setTimeout(() => {
      if (flag('desk', false)) return;
      setFlag('desk', true);
      ['glow', 'pulse', 'edge', 'smooth', 'parallax', 'chameleon'].forEach((k) => setFlag(k, true));
      chameleonEnabled = true;
      appearance.customAccent = '';
      store.remove('crimson_web_accent');
      ['', '-hover', '-text', '-rgb', '-soft'].forEach((k) => document.documentElement.style.removeProperty('--accent' + k));
      saveAppearance(); applyAppearance(); paintHud();
    }, 0);
    // Line icons like the desktop player bar.
    const icons = {
      'Queue (Q)': 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
      Tools: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
      'Mini player': 'M3 5h18v14H3zM12 12h7v5h-7z',
      Lyrics: 'M9 6a3 3 0 016 0v5a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3'
    };
    document.querySelectorAll('.ctrl-btn').forEach((b) => {
      if (icons[b.title]) b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[b.title]}"/></svg>`;
    });
  }

  var undoStack = [], undoBase = '', undoLib = null;
  const snap = () => JSON.stringify({ p: library.playlists || [], f: library.favorites || [] });
  function watchUndo() {
    if (undoLib !== library) { undoLib = library; undoStack = []; undoBase = snap(); }
  }
  function recordUndo() {
    if (undoLib !== library) return;
    const now = snap();
    if (now !== undoBase) { undoStack = [...undoStack.slice(-19), undoBase]; undoBase = now; }
  }
  function undo() {
    if (undoLib !== library || !undoStack.length) return showToast('Nothing to undo');
    undoBase = undoStack.pop();
    const old = JSON.parse(undoBase);
    library.playlists = old.p; library.favorites = old.f;
    playlistsChanged();
    showToast('Change undone');
  }

  function applyExtraCss() {
    let el = document.getElementById('cx-hide');
    if (!el) { el = add(document.head, '', '', 'style'); el.id = 'cx-hide'; }
    el.textContent = ['favorites', 'recent', 'mostplayed', 'stats'].filter((k) => flag('hide_' + k, false))
      .map((k) => `.library-item[data-nav*='"${k}"']{display:none}`).join('');
  }

  const profiles = () => { try { return JSON.parse(store.get('crimson_web_profiles')) || {}; } catch { return {}; } };
  function moreSettings(sec) {
    const toggle = (name, key, def = false) => {
      const row = add(sec, 'setting-row', `<div class="setting-info"><b>${name}</b></div><input type="checkbox">`, 'label');
      const box = row.querySelector('input');
      box.checked = flag(key, def);
      box.onchange = () => { setFlag(key, box.checked); applyExtraCss(); renderSidebar(); decorate(); refreshBeatFx(); };
    };
    toggle('Gapless playback (saved songs)', 'gapless');
    toggle('Volume normalization (saved songs)', 'norm');
    toggle('BPM-matched crossfade', 'bpm');
    toggle('Beat-reactive cover glow', 'glow');
    toggle('Beat-reactive waveform pulse', 'pulse');
    toggle('Fetch missing lyrics automatically', 'autolyrics', true);
    toggle('Smooth cover transition', 'smooth');
    toggle('Playlist header parallax', 'parallax');
    toggle('Startup sound (plays on your first tap)', 'chime');
    toggle('Count remixes in playlist total time', 'remix', true);
    [['favorites', 'Liked Songs'], ['recent', 'Recently Played'], ['mostplayed', 'Most Played'], ['stats', 'Statistics']]
      .forEach(([k, n]) => toggle(`Hide ${n} in sidebar`, 'hide_' + k));

    const button = (text, fn) => { const b = add(sec, 'pill-btn', text, 'button'); b.type = 'button'; b.onclick = fn; };
    const saved = profiles();
    const pick = add(sec, 'setting-row', '<div class="setting-info"><b>My sound profiles</b></div><select aria-label="My sound profiles"></select>').querySelector('select');
    Object.keys(saved).forEach((n) => pick.add(new Option(n)));
    button('Save current sound', () => {
      const name = (prompt('Profile name') || '').trim();
      if (!name) return;
      store.set('crimson_web_profiles', JSON.stringify({ ...profiles(), [name]: { eq: [...eqBands], fx: dspProfile, rev: dspReverbWet, spatial: dspSpatial } }));
      renderMain();
    });
    button('Apply profile', () => {
      const p = saved[pick.value];
      if (!p) return;
      eqBands = [...p.eq]; dspProfile = p.fx; dspReverbWet = p.rev; dspSpatial = p.spatial;
      store.set('crimson_web_eq', JSON.stringify(eqBands));
      store.set('crimson_web_dsp_profile', dspProfile);
      store.set('crimson_web_dsp_reverb', String(dspReverbWet));
      store.set('crimson_web_dsp_spatial', dspSpatial ? '1' : '0');
      try { persistSettingsSoon(); } catch {}
      applyBypass();
      renderMain();
    });
    button('Delete profile', () => {
      const all = profiles();
      delete all[pick.value];
      store.set('crimson_web_profiles', JSON.stringify(all));
      renderMain();
    });
    button('Undo last playlist or Liked change', undo);
    button('Import playlists and Liked from JSON', () => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = '.json';
      input.onchange = async () => {
        try {
          const data = JSON.parse(await input.files[0].text());
          if (!Array.isArray(data.playlists)) throw new Error('No playlists');
          watchUndo();
          const have = new Set((library.playlists || []).map((p) => p.id));
          library.playlists = [...(library.playlists || []), ...data.playlists.filter((p) => !have.has(p.id))];
          library.favorites = [...new Set([...(library.favorites || []), ...(data.favorites || []).filter(getTrack)])];
          playlistsChanged();
          showToast('Import finished');
        } catch { showToast('That file is not a library export'); }
      };
      input.click();
    });
    button('Find and remove duplicates', removeDuplicates);
  }

  const gains = new Map();
  async function normalize() {
    const id = currentTrackId, t = getTrack(id), node = dspGraph?.normGain;
    if (!node || !t) return;
    node.gain.value = 1;
    if (!flag('norm', false)) return;
    let g = gains.get(id);
    if (g == null) {
      if (t.replayGain != null && isFinite(t.replayGain)) g = 10 ** (Number(t.replayGain) / 20);
      else {
        const url = cachedAudioBlobUrl(id);
        if (!url) return;
        const data = (await audioCtx.decodeAudioData(await (await fetch(url)).arrayBuffer())).getChannelData(0);
        let sum = 0;
        for (let i = 0; i < data.length; i += 100) sum += data[i] * data[i];
        g = 0.14 / (Math.sqrt(sum / Math.ceil(data.length / 100)) || 0.14);
      }
      g = Math.max(0.3, Math.min(1.5, g));
      gains.set(id, g);
    }
    if (currentTrackId === id) node.gain.value = g;
  }

  function chime() {
    if (!flag('chime', false)) return;
    const ctx = new AudioContext();
    [262, 392, 523].forEach((hz, i) => {
      const o = ctx.createOscillator(), v = ctx.createGain(), at = ctx.currentTime + i * 0.09;
      o.frequency.value = hz;
      v.gain.setValueAtTime(0.06, at);
      v.gain.exponentialRampToValueAtTime(0.001, at + 0.9);
      o.connect(v); v.connect(ctx.destination);
      o.start(at); o.stop(at + 1);
    });
    setTimeout(() => ctx.close(), 1500);
  }

  function initMore() {
    applyExtraCss();
    ['pointerdown', 'keydown'].forEach((n) => document.addEventListener(n, watchUndo, true));
    document.addEventListener('pointerdown', chime, { once: true });
    document.addEventListener('keydown', (e) => {
      if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    });
    document.addEventListener('scroll', (e) => {
      const head = e.target.querySelector?.('.view-header');
      if (!head) return;
      const y = flag('parallax', false) && !appearance.reducedMotion ? e.target.scrollTop : 0;
      head.style.transform = y ? `translateY(${y * 0.3}px)` : '';
      head.style.opacity = y ? String(Math.max(0.2, 1 - y / 400)) : '';
    }, true);
    let shown = null;
    audio.addEventListener('playing', () => {
      normalize().catch(() => {});
      if (shown !== currentTrackId && flag('smooth', false) && !appearance.reducedMotion) {
        document.querySelectorAll('.np-cover, #player-cover, #fs-cover').forEach((el) =>
          el.animate([{ opacity: 0, translate: '16px 0' }, { opacity: 1, translate: '0 0' }], 400));
      }
      shown = currentTrackId;
    });
    audio.addEventListener('timeupdate', () => {
      const left = audio.duration - audio.currentTime;
      if (flag('gapless', false) && !fadeOn && !loop && !stopAfter && !audioStarting && !audio.paused && repeatMode !== 'one' &&
          playbackTarget === 'device' && left > 0 && left <= 0.25 && queueIndex < queue.length - 1 &&
          cachedAudioBlobUrl(queue[queueIndex + 1])) nextTrack();
    });
  }

  var tagFilter = '', tagView = '';
  const picked = new Set();
  const esc = (v) => escapeHtml(String(v ?? ''));
  const openPl = () => (currentView.type === 'playlist' ? (library.playlists || []).find((p) => p.id === currentView.id) : null);
  function viewTracksFor(view) {
    const pl = view.type === 'playlist' && (library.playlists || []).find((p) => p.id === view.id);
    const list = pl ? playlistTracks(pl) : baseViewTracks(view);
    if (tagView !== view.id) { tagView = view.id; tagFilter = ''; }
    return pl && tagFilter ? list.filter((t) => (t.tags || []).includes(tagFilter)) : list;
  }
  function dialog(title, html, save, ok = 'Save') {
    const body = document.getElementById('modal-body');
    document.getElementById('modal-title').textContent = title;
    body.innerHTML = `${html}<button type="button" class="play-btn" data-ok>${ok}</button>`;
    document.getElementById('modal-root').classList.remove('hidden');
    body.querySelector('[data-ok]').onclick = async () => { if ((await save(body)) !== false) closeModal(); };
    return body;
  }
  const field = (name, label, value, type = 'text') => `<label class="cx-f">${label}<input name="${name}" type="${type}" value="${esc(value)}"></label>`;
  const val = (body, name) => body.querySelector(`[name="${name}"]`).value.trim();

  async function smallImage(file) {
    const img = await createImageBitmap(file), c = document.createElement('canvas'), side = Math.min(img.width, img.height);
    c.width = c.height = Math.min(400, side);
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  }
  function editPlaylist(pl) {
    dialog('Name and details', field('name', 'Name', pl.name) + field('description', 'Description', pl.description) +
      field('color', 'Color', pl.color || '#e11d48', 'color') + '<label class="cx-f">Cover image<input name="cover" type="file" accept="image/*"></label>' +
      `<label><input name="pinned" type="checkbox" ${pl.pinned ? 'checked' : ''}> Pin to top</label>`, async (b) => {
      const file = b.querySelector('[name="cover"]').files[0], color = val(b, 'color');
      if (file) pl.cover = await smallImage(file);
      pl.name = val(b, 'name').slice(0, 80) || pl.name;
      pl.description = val(b, 'description');
      if (pl.color || color !== '#e11d48') pl.color = color;
      pl.pinned = b.querySelector('[name="pinned"]').checked;
      playlistsChanged();
    });
  }
  function addSongs(pl) {
    const chosen = new Set(), have = new Set(pl.trackIds || []);
    const body = dialog(`Add to ${pl.name}`, '<input class="inline-search" placeholder="Search your songs" aria-label="Search your songs"><div class="cx-list"></div>', () => {
      pl.trackIds = [...(pl.trackIds || []), ...chosen];
      playlistsChanged();
    }, 'Add songs');
    const list = body.querySelector('.cx-list'), search = body.querySelector('.inline-search');
    const draw = () => {
      const q = search.value.toLowerCase();
      list.innerHTML = library.tracks.filter((t) => !have.has(t.id) && matchesQuery(t, q)).slice(0, 100)
        .map((t) => `<label><input type="checkbox" value="${esc(t.id)}" ${chosen.has(t.id) ? 'checked' : ''}> ${esc(t.title)} <small>${esc(t.artist)}</small></label>`).join('');
    };
    search.oninput = draw;
    list.onchange = (e) => chosen[e.target.checked ? 'add' : 'delete'](e.target.value);
    draw();
  }
  function smartEditor(pl) {
    const r = pl?.rules || {}, day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
    const nums = [['playsMin', 'Plays, at least'], ['playsMax', 'Plays, at most'], ['durationMin', 'Seconds, at least'], ['durationMax', 'Seconds, at most']];
    const dates = [['addedAfter', 'Added after'], ['addedBefore', 'Added before']];
    dialog(pl ? 'Edit smart playlist' : 'New smart playlist', field('name', 'Name', pl?.name) + field('artist', 'Artist contains', r.artist) +
      nums.map(([k, l]) => field(k, l, r[k], 'number')).join('') + dates.map(([k, l]) => field(k, l, day(r[k]), 'date')).join('') +
      `<label><input name="noremix" type="checkbox" ${r.excludeRemix ? 'checked' : ''}> Leave out remixes</label>`, (b) => {
      const rules = { artist: val(b, 'artist'), excludeRemix: b.querySelector('[name="noremix"]').checked };
      nums.forEach(([k]) => { if (val(b, k) !== '') rules[k] = Number(val(b, k)); });
      dates.forEach(([k]) => { if (val(b, k)) rules[k] = Date.parse(val(b, k)); });
      const target = pl || createPlaylist(val(b, 'name') || 'Smart playlist');
      Object.assign(target, { name: val(b, 'name') || target.name, smart: true, rules });
      playlistsChanged();
    });
  }
  const parseTags = (text) => [...new Set(text.split(',').map((x) => x.replace(/#/g, '').trim().toLowerCase()).filter(Boolean))];
  function editSong(id) {
    const t = getTrack(id);
    dialog('Edit details', ['title', 'artist', 'album', 'genre'].map((k) => field(k, k[0].toUpperCase() + k.slice(1), t[k])).join('') +
      field('tags', 'Mood tags, separated by commas', (t.tags || []).join(', ')), (b) => {
      ['title', 'artist', 'album', 'genre'].forEach((k) => { t[k] = val(b, k) || t[k]; });
      t.tags = parseTags(val(b, 'tags'));
      playlistsChanged();
    });
  }
  function removeFrom(pl, ids) {
    pl.trackIds = (pl.trackIds || []).filter((id) => !ids.includes(id));
    playlistsChanged();
  }

  function paintPicked() {
    document.querySelectorAll('#main-content .track-row[data-track-id]').forEach((r) => r.classList.toggle('cx-sel', picked.has(r.dataset.trackId)));
    document.getElementById('cx-bulk')?.remove();
    if (!picked.size) return;
    const ids = [...picked], pl = openPl(), done = () => { picked.clear(); paintPicked(); };
    const actions = [
      ['Add to playlist', () => dialog('Add to playlist', `<select name="pl">${(library.playlists || []).filter((p) => !p.smart).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>`, (b) => {
        const to = library.playlists.find((p) => p.id === val(b, 'pl'));
        if (!to) return;
        to.trackIds = [...new Set([...(to.trackIds || []), ...ids])];
        playlistsChanged(); done();
      }, 'Add')],
      ['Add to queue', () => { ids.forEach((id) => addToQueue(id, false)); done(); }],
      ['Like', () => { library.favorites = [...new Set([...(library.favorites || []), ...ids])]; playlistsChanged(); done(); }],
      ['Add tags', () => dialog('Add tags', field('tags', 'Tags, separated by commas', ''), (b) => {
        ids.forEach((id) => { const t = getTrack(id); t.tags = [...new Set([...(t.tags || []), ...parseTags(val(b, 'tags'))])]; });
        playlistsChanged(); done();
      })]
    ];
    if (pl && !pl.smart) actions.push(['Remove from playlist', () => { removeFrom(pl, ids); done(); }]);
    actions.push(['Cancel', done]);
    const bar = add(document.body, '', `<b>${ids.length} selected</b>`);
    bar.id = 'cx-bulk';
    actions.forEach(([text, fn]) => { const b = add(bar, 'pill-btn', text, 'button'); b.type = 'button'; b.onclick = fn; });
  }

  function playlistPage(main) {
    const pl = openPl();
    main.classList.toggle('cx-bighead', !!pl);
    main.style.setProperty('--pl', pl?.color || 'rgba(var(--accent-rgb),.6)');
    main.querySelectorAll('.track-row[data-track-id]').forEach((r) => {
      r.classList.toggle('cx-sel', picked.has(r.dataset.trackId));
      if (pl && !pl.smart && matchMedia('(pointer:fine)').matches) r.draggable = true;
    });
    const bar = main.querySelector('.playlist-toolbar');
    if (!pl || !bar || bar.querySelector('.cx-pl')) return;
    const button = (text, fn, cls = 'pill-btn') => { const b = add(bar, cls + ' cx-pl', text, 'button'); b.type = 'button'; b.onclick = fn; };
    button(pl.smart ? 'Edit rules' : '+ Add songs', () => (pl.smart ? smartEditor(pl) : addSongs(pl)));
    button('Name and details', () => editPlaylist(pl));
    button(pl.pinned ? 'Unpin' : 'Pin', () => { pl.pinned = !pl.pinned; playlistsChanged(); });
    button('Download list', () => exportM3u(pl));
    button('Delete', () => {
      if (!confirm(`Delete "${pl.name}"? The songs stay in your library.`)) return;
      library.playlists = library.playlists.filter((p) => p !== pl);
      navigateTo({ type: 'home' });
      playlistsChanged();
    });
    [...new Set(playlistTracks(pl).flatMap((t) => t.tags || []))].forEach((tag) => {
      button('#' + esc(tag), () => { tagFilter = tagFilter === tag ? '' : tag; renderMain(); }, 'library-chip' + (tagFilter === tag ? ' active' : ''));
    });
  }

  function removeDuplicates() {
    const groups = new Map();
    library.tracks.filter((t) => !t.isRemix).forEach((t) => {
      const key = `${t.artist}|${t.title}`.toLowerCase();
      const list = groups.get(key) || groups.set(key, []).get(key);
      list.push(t);
    });
    const swap = new Map();
    groups.forEach((list) => {
      list.sort((a, b) => (b.id === currentTrackId) - (a.id === currentTrackId) || (b.playCount || 0) - (a.playCount || 0));
      const keep = list[0];
      list.slice(1).filter((t) => Math.abs((t.duration || 0) - (keep.duration || 0)) <= 2).forEach((t) => swap.set(t.id, keep.id));
    });
    if (!swap.size) return showToast('No duplicates found');
    dialog('Remove duplicates', `<p>These extra copies leave your synced library. Files on your PC are not deleted. Undo does not cover this, so export a backup first.</p><div class="cx-list">${[...swap.keys()].map((id) => `<div>${esc(getTrack(id).artist)} - ${esc(getTrack(id).title)}</div>`).join('')}</div>`, () => {
      const map = (ids) => [...new Set((ids || []).map((id) => swap.get(id) || id))];
      swap.forEach((keep, gone) => { getTrack(keep).playCount = (getTrack(keep).playCount || 0) + (getTrack(gone).playCount || 0); });
      (library.playlists || []).forEach((p) => { p.trackIds = map(p.trackIds); });
      library.favorites = map(library.favorites);
      library.recentlyPlayed = map(library.recentlyPlayed);
      const current = queue[queueIndex];
      queue = map(queue); baseQueue = map(baseQueue); queueIndex = queue.indexOf(swap.get(current) || current);
      library.tracks = library.tracks.filter((t) => !swap.has(t.id));
      rebuildTrackIndex();
      playlistsChanged();
    }, `Remove ${swap.size}`);
  }

  function initPlaylists() {
    add(document.head, '', `.cx-bighead .view-header{min-height:280px;align-items:flex-end;background:linear-gradient(180deg,var(--pl),transparent)}
.cx-bighead .view-header-cover{width:clamp(130px,18vw,232px);height:clamp(130px,18vw,232px)}
.cx-bighead .view-title{font-size:clamp(36px,7vw,96px)}
.cx-bighead .playlist-toolbar{flex-wrap:wrap}
@media (max-width:900px){.cx-bighead .view-header{align-items:center}}
.cx-f{display:flex;flex-direction:column;gap:4px;margin:8px 0}
.cx-f input,#modal-body select{padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);color:var(--text)}
.cx-list{max-height:40vh;overflow:auto;margin:8px 0}.cx-list label{display:block;padding:6px 0}
.track-row.cx-sel{background:rgba(var(--accent-rgb),.35)}
#cx-bulk{position:fixed;left:50%;transform:translateX(-50%);bottom:110px;z-index:900;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;width:max-content;max-width:95vw;padding:10px;border-radius:12px;background:#1b1b1f;color:#fff;box-shadow:0 8px 30px #000a}`, 'style');
    const chips = document.getElementById('library-chips');
    if (chips) {
      const b = add(chips, 'library-chip', '+ Smart', 'button');
      b.type = 'button'; b.title = 'New smart playlist';
      b.onclick = (e) => { e.stopPropagation(); smartEditor(); };
    }
    let anchor = null, drag = null;
    // Ctrl or Cmd click picks songs, Shift click picks a range. While picking, a plain tap toggles.
    document.addEventListener('click', (e) => {
      const row = e.target.closest('#main-content .track-row[data-track-id]');
      if (!row || !(e.ctrlKey || e.metaKey || e.shiftKey || picked.size) || e.target.closest('button')) return;
      e.preventDefault(); e.stopPropagation();
      const id = row.dataset.trackId, ids = visibleTracks.map((t) => t.id);
      if (e.shiftKey && anchor) {
        const [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
        ids.slice(a, b + 1).forEach((x) => picked.add(x));
      } else picked[picked.has(id) ? 'delete' : 'add'](id);
      anchor = id;
      paintPicked();
    }, true);
    // Drag to reorder: playlist songs, queue rows and sidebar playlists.
    const spot = (el) => {
      const q = el.closest?.('#cx-queue .cx-row');
      if (q) return ['queue', Number(q.querySelector('[data-jump]').dataset.jump)];
      const row = el.closest?.('#main-content .track-row[data-track-id]');
      if (row) return ['song', row.dataset.trackId];
      const item = el.closest?.('.library-item[data-nav]'), nav = item && JSON.parse(item.dataset.nav);
      return nav?.type === 'playlist' ? ['list', nav.id] : null;
    };
    const move = (arr, from, to) => { if (from >= 0 && to >= 0) arr.splice(to, 0, ...arr.splice(from, 1)); };
    document.addEventListener('pointerover', (e) => {
      const el = e.target.closest('#cx-queue .cx-row, .library-item[data-nav*=\'"playlist"\']');
      if (el && e.pointerType === 'mouse') el.draggable = true;
    });
    document.addEventListener('dragstart', (e) => { drag = e.target.nodeType === 1 ? spot(e.target) : null; if (drag) e.dataTransfer.setData('text/plain', ''); });
    document.addEventListener('dragover', (e) => { if (drag && spot(e.target)?.[0] === drag[0]) e.preventDefault(); });
    document.addEventListener('dragend', () => { drag = null; });
    document.addEventListener('drop', (e) => {
      const to = drag && spot(e.target);
      if (!to || to[0] !== drag[0]) return;
      e.preventDefault();
      const [kind, from] = drag, pl = openPl();
      if (kind === 'queue') { move(queue, from, to[1]); queueIndex = queue.indexOf(currentTrackId); renderQueuePanel(); schedulePreload(); }
      else if (kind === 'list') { move(library.playlists, library.playlists.findIndex((p) => p.id === from), library.playlists.findIndex((p) => p.id === to[1])); playlistsChanged(); }
      else if (pl && !pl.smart) {
        if (document.getElementById('track-sort')?.selectedIndex > 0) return showToast('Switch to the default sort to reorder');
        move(pl.trackIds, pl.trackIds.indexOf(from), pl.trackIds.indexOf(to[1]));
        playlistsChanged();
      }
    });
  }

  var autoBpm = new Map();
  const rootOf = (t) => (t?.isRemix && getTrack(t.remixOf)) || t;
  const familyOf = (t) => { const root = rootOf(t); return library.tracks.filter((x) => x === root || (x.isRemix && x.remixOf === root.id)); };

  function refreshLyrics(id) {
    if (id === currentTrackId) { activeLyrics = parseLrc(getTrack(id).lyrics); renderNowPlaying(); updateLyricsUI(audio.currentTime, true); }
    playlistsChanged();
  }
  async function findLyrics(t) {
    const src = rootOf(t), title = String(src.title || '').replace(/\s*\((slowed|sped up)[^)]*\)/i, '');
    const res = await fetch(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: title, artist_name: src.artist || '' })}`);
    if (!res.ok) throw new Error('Lyrics search failed');
    const close = (await res.json()).filter((r) => !src.duration || Math.abs(r.duration - src.duration) <= 3);
    const hit = close.find((r) => r.syncedLyrics) || close.find((r) => r.plainLyrics);
    return hit ? hit.syncedLyrics || hit.plainLyrics : '';
  }
  function editLyrics(id) {
    const t = getTrack(id);
    if (!t) return showToast('No song selected');
    const body = dialog(`Lyrics: ${t.title}`, `<textarea class="cx-lyrics" aria-label="Lyrics">${esc(t.lyrics)}</textarea>
      <button type="button" class="pill-btn" data-find>Fetch lyrics</button> <button type="button" class="pill-btn" data-stamp>Stamp time on line</button> `, (b) => {
      t.lyrics = b.querySelector('textarea').value.trim();
      refreshLyrics(id);
    });
    const box = body.querySelector('textarea');
    body.querySelector('[data-find]').onclick = async () => {
      try {
        const text = await findLyrics(t);
        if (text) box.value = text; else showToast('No matching lyrics found');
      } catch { showToast('Could not reach the lyrics service'); }
    };
    body.querySelector('[data-stamp]').onclick = () => {
      if (currentTrackId !== id) return showToast('Play this song first');
      const start = box.value.lastIndexOf('\n', box.selectionStart - 1) + 1;
      const end = box.value.indexOf('\n', start), line = box.value.slice(start, end < 0 ? undefined : end);
      const at = audio.currentTime, stamp = `[${String(Math.floor(at / 60)).padStart(2, '0')}:${(at % 60).toFixed(2).padStart(5, '0')}]`;
      const next = stamp + line.replace(/^\[\d+:[\d.]+\]/, '');
      box.value = box.value.slice(0, start) + next + box.value.slice(start + line.length);
      box.focus();
      box.selectionStart = box.selectionEnd = start + next.length + 1;
    };
  }

  function calibrate(id) {
    const t = getTrack(id);
    if (!t) return showToast('No song selected');
    let taps = [];
    const body = dialog('Beat sync', field('bpm', 'Beats per minute', t.beatSync?.bpm || autoBpm.get(id) || t.bpm || 120, 'number') +
      field('offset', 'Offset in milliseconds', t.beatSync?.offsetMs || 0, 'number') +
      '<button type="button" class="pill-btn" data-tap>Tap on each beat</button> <button type="button" class="pill-btn" data-auto>Back to automatic</button> ', (b) => {
      const bpm = Number(val(b, 'bpm'));
      if (!(bpm >= 40 && bpm <= 240)) { showToast('Enter a BPM from 40 to 240'); return false; }
      const offsetMs = Number(val(b, 'offset')) || 0;
      const savedAt = Date.now();
      familyOf(t).forEach((x) => { x.beatSync = { bpm, offsetMs, savedAt }; });
      playlistsChanged();
    });
    body.querySelector('[data-tap]').onclick = () => {
      if (currentTrackId !== id || audio.paused) return showToast('Play this song first');
      const at = audio.currentTime;
      if (taps.length && (at - taps[taps.length - 1] > 2 || at < taps[taps.length - 1])) taps = [];
      taps.push(at);
      if (taps.length < 4) return;
      const gap = (at - taps[0]) / (taps.length - 1);
      body.querySelector('[name="bpm"]').value = (60 / gap).toFixed(1);
      body.querySelector('[name="offset"]').value = Math.round((at % gap) * 1000);
    };
    body.querySelector('[data-auto]').onclick = () => {
      familyOf(t).forEach((x) => { x.beatSync = null; });
      closeModal();
      playlistsChanged();
    };
  }

  function makeRemix(id, preset) {
    const t = rootOf(getTrack(id)), [label, speed] = preset === 'slowed' ? ['Slowed', 0.85] : ['Sped Up', 1.15];
    if (familyOf(t).some((x) => x.remixPreset === preset)) return showToast(`A ${label} version already exists`);
    const copy = {
      ...t, id: 'rx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      title: `${t.title} (${label})`, duration: (Number(t.duration) || 0) / speed, playCount: 0, addedAt: Date.now(),
      peaks: null, bpm: null, isCopy: false, copyOf: null, isRemix: true, remixOf: t.id, remixPreset: preset,
      fx: { speed, reverb: 0, pitch: 0, pitchWithSpeed: true, bassBoost: 0, volume: 1 }
    };
    library.tracks.push(copy);
    rebuildTrackIndex();
    const pl = openPl();
    if (pl && !pl.smart) pl.trackIds.splice((pl.trackIds.indexOf(id) + 1) || pl.trackIds.length, 0, copy.id);
    playlistsChanged();
    showToast(`${label} version created`);
  }

  const looked = new Set();
  let analyzing = false;
  async function detectTempo() {
    const id = currentTrackId, t = getTrack(id), url = t && cachedAudioBlobUrl(id);
    if (!url || analyzing || autoBpm.has(id) || t.beatSync || t.bpm || !audioCtx) return;
    analyzing = true;
    try {
      autoBpm.set(id, 0);
      autoBpm.set(id, estimateBpmFromBuffer(await audioCtx.decodeAudioData(await (await fetch(url)).arrayBuffer())));
    } catch {}
    analyzing = false;
  }

  function initStudio() {
    add(document.head, '', '.cx-lyrics{width:100%;min-height:40vh;margin-bottom:8px;padding:10px;border-radius:8px;background:var(--bg-card);color:var(--text);border:1px solid var(--border);font:inherit}', 'style');
    let resume = null, saved = null, stored = 0;
    try { saved = JSON.parse(store.get('crimson_web_last')); } catch {}
    const remember = () => {
      if (!currentTrackId || resume || !audio.getAttribute('src') || playbackTarget !== 'device') return;
      store.set('crimson_web_last', JSON.stringify({ id: currentTrackId, time: audio.currentTime, queue: queue.slice(Math.max(0, queueIndex - 20), queueIndex + 100) }));
    };
    addEventListener('pagehide', remember);
    audio.addEventListener('pause', remember);
    audio.addEventListener('timeupdate', () => {
      if (Date.now() - stored < 5000) return;
      stored = Date.now();
      remember();
      detectTempo();
    });
    // Show the last song, paused, once the library has arrived. Browsers need a tap before sound.
    let tries = 0;
    const wait = setInterval(() => {
      if (!saved || currentTrackId || ++tries > 60) return clearInterval(wait);
      if (!getTrack(saved.id)) return;
      clearInterval(wait);
      resume = saved;
      currentTrackId = saved.id;
      queue = saved.queue.filter(getTrack);
      baseQueue = [...queue];
      queueIndex = queue.indexOf(saved.id);
      activeLyrics = parseLrc(getTrack(saved.id).lyrics);
      updatePlayerUI();
      renderNowPlaying();
    }, 500);
    audio.addEventListener('playing', () => {
      if (resume && resume.id === currentTrackId && resume.time > 2) audio.currentTime = resume.time;
      resume = null;
      const id = currentTrackId, t = getTrack(id);
      if (!t || t.lyrics || looked.has(id) || !flag('autolyrics', true)) return;
      looked.add(id);
      findLyrics(t).then((text) => { if (text && !t.lyrics) { t.lyrics = text; refreshLyrics(id); } }).catch(() => {});
    });
  }

  function estimateBpmFromBuffer(audioBuf) {
    try {
      const sr = audioBuf.sampleRate;
      const dur = audioBuf.duration;
      if (!sr || !dur || dur < 8) return 0;
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : null;
      const framesPerSec = 100;
      const samplesPerFrame = Math.max(1, Math.round(sr * 0.01));
      const startSec = Math.max(0, Math.min(dur * 0.2, dur - 45));
      const maxSec = Math.min(90, dur - startSec);
      const startSample = Math.floor(startSec * sr);
      const frameCount = Math.floor(maxSec * framesPerSec);
      if (frameCount < framesPerSec * 8) return 0;
      const env = new Float32Array(frameCount);
      for (let f = 0; f < frameCount; f++) {
        const s0 = startSample + f * samplesPerFrame;
        const s1 = Math.min(ch0.length, s0 + samplesPerFrame);
        let sum = 0;
        for (let i = s0; i < s1; i++) {
          const v = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
          sum += v * v;
        }
        env[f] = Math.sqrt(sum / Math.max(1, s1 - s0));
      }
      // Onset strength: positive rise of the smoothed envelope.
      const onset = new Float32Array(frameCount);
      let prev = 0;
      for (let f = 0; f < frameCount; f++) {
        const smooth = (env[f] + (env[f - 1] || 0) + (env[f - 2] || 0)) / 3;
        const diff = smooth - prev;
        onset[f] = diff > 0 ? diff : 0;
        prev = smooth;
      }
      // Autocorrelation over beat periods from 55 to 190 BPM, with a 120 BPM prior.
      const minLag = Math.round(60 / 190 * framesPerSec);
      const maxLag = Math.round(60 / 55 * framesPerSec);
      const rawScores = new Float32Array(maxLag + 2);
      let bestLag = 0, bestScore = 0;
      for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
        let s = 0;
        for (let i = 0; i + lag < frameCount; i++) s += onset[i] * onset[i + lag];
        rawScores[lag] = s;
        const bpm = 60 * framesPerSec / lag;
        const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.8, 2));
        const score = s * prior;
        if (score > bestScore) { bestScore = score; bestLag = lag; }
      }
      if (!bestLag || bestScore <= 0) return 0;
      // Prefer the faster tempo when the half-period correlates almost as well.
      const half = Math.round(bestLag / 2);
      if (half >= minLag - 1 && rawScores[half] >= rawScores[bestLag] * 0.72) bestLag = half;
      let lag = bestLag;
      const a = rawScores[bestLag - 1] || 0, b = rawScores[bestLag], c = rawScores[bestLag + 1] || 0;
      const denom = a - 2 * b + c;
      if (denom !== 0) {
        const delta = 0.5 * (a - c) / denom;
        if (Math.abs(delta) <= 1) lag = bestLag + delta;
      }
      let bpm = 60 * framesPerSec / lag;
      while (bpm < 65) bpm *= 2;
      while (bpm > 180) bpm /= 2;
      return Math.round(bpm * 10) / 10;
    } catch (e) {
      return 0;
    }
  }


  function spawnParticles(anchor, count, kind) {
    if (appearance.reducedMotion || !anchor || !document.body || typeof document.createElement !== 'function') return false;
    const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    if (!rect || !rect.width) return false;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const n = Math.max(1, Number(count) || 6);
    for (let i = 0; i < n; i++) {
      const p = document.createElement('span');
      p.className = kind === 'heart' ? 'heart-particle' : 'save-particle';
      const ang = (Math.PI * 2 * i) / n + (Math.random() * 0.4);
      const dist = 18 + Math.random() * 20;
      p.style.left = cx + 'px';
      p.style.top = cy + 'px';
      p.style.setProperty('--dx', Math.cos(ang) * dist + 'px');
      p.style.setProperty('--dy', (Math.sin(ang) * dist - (kind === 'heart' ? 14 : 4)) + 'px');
      if (kind === 'heart') p.textContent = '♥';
      document.body.appendChild(p);
      setTimeout(() => { try { p.remove(); } catch (e) {} }, 700);
    }
    return true;
  }

  function playSaveBurst(btn) {
    if (!btn || appearance.reducedMotion) return false;
    try {
      btn.classList.remove('save-pop');
      void btn.offsetWidth;
      btn.classList.add('save-pop');
      setTimeout(() => { try { btn.classList.remove('save-pop'); } catch (e) {} }, 520);
    } catch (e) {}
    spawnParticles(btn, 8, 'dot');
    return true;
  }

  function spawnHeartBurst(anchor) {
    if (appearance.reducedMotion) return false;
    if (anchor && anchor.classList) {
      try {
        anchor.classList.remove('heart-pop');
        void anchor.offsetWidth;
        anchor.classList.add('heart-pop');
        setTimeout(() => { try { anchor.classList.remove('heart-pop'); } catch (e) {} }, 650);
      } catch (e) {}
    }
    spawnParticles(anchor, 6, 'heart');
    return true;
  }

  const COLS = { plays: ['Plays', '64px'], duration: ['Duration', '64px'], album: ['Album', 'minmax(80px,.7fr)'], date: ['Date added', '100px'] };
  const columnOrder = () => { const o = (store.get('crimson_web_cols_order') || '').split(',').filter((k) => COLS[k]); return o.length === 4 ? o : Object.keys(COLS); };
  function orderColumns(main) {
    const order = columnOrder(), key = order.join(',');
    const custom = key !== Object.keys(COLS).join(',');
    main.querySelectorAll('.track-row:not(.stats-row)').forEach((row) => {
      if (row.dataset.order === key || !(row.dataset.cx || row.classList.contains('cx-head'))) return;
      row.dataset.order = key;
      if (!custom) return;
      const head = row.classList.contains('cx-head');
      const start = head ? row.children[3] : row.querySelector('.track-plays');
      if (!start) return;
      const cells = [start, start.nextElementSibling, start.nextElementSibling?.nextElementSibling, start.nextElementSibling?.nextElementSibling?.nextElementSibling];
      if (cells.some((c) => !c)) return;
      const after = cells[3].nextSibling;
      Object.keys(COLS).forEach((k, i) => cells[i].classList.add('cx-c-' + k));
      order.forEach((k) => row.insertBefore(row.querySelector('.cx-c-' + k), after));
    });
    let el = document.getElementById('cx-order');
    if (!el) { el = add(document.head, '', '', 'style'); el.id = 'cx-order'; }
    const css = custom ? `@media(min-width:1500px){body.cx-cols #main-content .track-row:not(.stats-row){grid-template-columns:36px 44px minmax(120px,1fr) ${order.map((k) => COLS[k][1]).join(' ')} 28px 28px 28px 40px}}` : '';
    if (el.textContent !== css) el.textContent = css;
  }
  function columnSettings(sec) {
    columnOrder().forEach((k, i) => {
      const row = add(sec, 'setting-row', `<div class="setting-info"><b>Column ${i + 1}: ${COLS[k][0]}</b></div>`);
      if (!i) return;
      const b = add(row, 'pill-btn', 'Move left', 'button');
      b.type = 'button';
      b.onclick = () => { const o = columnOrder(); [o[i - 1], o[i]] = [o[i], o[i - 1]]; store.set('crimson_web_cols_order', o.join(',')); renderMain(); };
    });
  }

  let shownView = '';
  function marquee(el) {
    const text = el.textContent;
    if (el.dataset.marquee === text || !el.clientWidth) return;
    el.dataset.marquee = text;
    el.getAnimations().forEach((a) => a.cancel());
    Object.assign(el.style, { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'clip' });
    const over = el.scrollWidth - el.clientWidth;
    if (over > 4 && !appearance.reducedMotion) {
      el.animate([{ textIndent: '0px', offset: 0 }, { textIndent: '0px', offset: 0.2 }, { textIndent: `-${over}px`, offset: 0.8 }, { textIndent: `-${over}px`, offset: 1 }],
        { duration: 4000 + over * 40, iterations: Infinity, direction: 'alternate' });
    }
  }
  function polish(main) {
    const view = `${currentView.type}|${currentView.id || currentView.name || ''}`;
    if (view !== shownView) {
      shownView = view;
      if (!appearance.reducedMotion) main.animate([{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], { duration: 240, easing: 'ease-out' });
    }
    orderColumns(main);
    document.querySelectorAll('#player-title, #fs-title, .np-title').forEach(marquee);
    document.querySelectorAll('button').forEach((b) => {
      const t = b.textContent.trim();
      if (t === '♥' || t === '♡') { b.classList.add('cx-save', 'save-btn'); b.classList.toggle('cx-on', t === '♥'); }
    });
    if (library.tracks.length) document.body.classList.remove('cx-loading');
  }

  function initPolish() {
    const face = [['Regular', 400], ['Bold', 700], ['Extrabold', 800]].map(([n, w]) => `@font-face{font-family:CrimsonMix;font-weight:${w};font-display:swap;src:url('./fonts/SpotifyMix-${n}.ttf')}`).join('');
    add(document.head, '', face + `body,button,input,select,textarea{font-family:CrimsonMix,system-ui,sans-serif}
.cx-save{font-size:0!important}
.cx-save::before{content:'+';display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;border:2px solid currentColor;font-size:14px;font-weight:800;line-height:1}
.cx-save.cx-on::before{content:'✓';background:var(--accent);border-color:var(--accent);color:#121212}
body.cx-compact .library-item-cover{display:none}body.cx-compact .library-item-subtitle{display:none}
@media(min-width:1101px){#sidebar,#now-playing{position:relative}}.cx-grip{position:absolute;top:0;bottom:0;width:6px;cursor:col-resize;z-index:20;touch-action:none}
#sidebar .cx-grip{right:0}#now-playing .cx-grip{left:0}
@media(min-width:1101px){body[data-sidebar="narrow"]{--cx-s:220px}body[data-sidebar="wide"]{--cx-s:330px}
body #app#app{grid-template-columns:var(--cx-l,var(--cx-s,280px)) minmax(0,1fr) var(--cx-r,340px)}
body.cx-lc #app{--cx-l:84px!important}body.cx-lc #sidebar :is(.library-item-meta,.library-chips,.library-search,.library-header){display:none}
body.cx-rc #app{--cx-r:0px!important}body.cx-rc #now-playing{visibility:hidden;overflow:hidden;padding:0}}
@media(max-width:1100px){.cx-grip,.cx-side{display:none}}
body.cx-loading #main-content::before{content:'';display:block;height:360px;margin:24px;border-radius:12px;background:repeating-linear-gradient(#ffffff12 0 44px,transparent 44px 60px);animation:cxPulse 1.1s ease-in-out infinite alternate}
@keyframes cxPulse{to{opacity:.35}}
#cx-splash{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;background:#0b0b0d;color:var(--accent);font-size:28px;font-weight:800;pointer-events:none}
#fs-bg::after{content:'';position:absolute;inset:-30%;pointer-events:none;background:radial-gradient(40% 40% at 30% 35%,rgba(var(--accent-rgb),.55),transparent),radial-gradient(35% 35% at 70% 65%,rgba(var(--accent-rgb),.35),transparent);animation:cxDrift 14s ease-in-out infinite alternate}
@keyframes cxDrift{to{transform:translate(12%,-8%) rotate(25deg)}}
@media(prefers-reduced-motion:reduce){#fs-bg::after,body.cx-loading #main-content::before{animation:none}}
` + `.save-btn { transition: transform .18s cubic-bezier(.34,1.56,.64,1), color .18s ease, background .18s ease; }
.save-btn.saved svg { animation: saveCheckIn .42s cubic-bezier(.34,1.56,.64,1) both; }
@keyframes saveCheckIn { 0% { transform: scale(.45) rotate(-25deg); } 65% { transform: scale(1.18) rotate(4deg); } 100% { transform: scale(1) rotate(0); } }
@keyframes savePop { 0% { transform: scale(1); } 35% { transform: scale(1.28); } 65% { transform: scale(.94); } 100% { transform: scale(1); } }
.save-particle, .heart-particle { position: fixed; z-index: 4200; pointer-events: none; border-radius: 50%; animation: particleBurst .62s cubic-bezier(.16,.84,.44,1) forwards; will-change: transform, opacity; }
.save-particle { width: 6px; height: 6px; background: var(--accent); box-shadow: 0 0 8px rgba(232, 38, 56, .75); }
.heart-particle { color: var(--accent); font-size: 14px; line-height: 1; text-shadow: 0 0 8px rgba(232, 38, 56, .6); }
@keyframes particleBurst { 0% { opacity: 0; transform: translate(-50%,-50%) scale(.4); } 20% { opacity: 1; } 100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(1.1) rotate(90deg); } }
.heart-pop { animation: heartPop .6s cubic-bezier(.34,1.56,.64,1) both; }
@keyframes heartPop { 0% { transform: scale(1); } 30% { transform: scale(1.09); } 55% { transform: scale(.97); } 100% { transform: scale(1); } }
.save-btn svg { width: 18px; height: 18px; display: block; }
.save-btn.saved { color: #121212 !important; }
.save-btn .atp-spinner { width: 15px; height: 15px; }
.save-btn.loading { cursor: default; opacity: 1 !important; }`, 'style');

    const splash = add(document.body, '', '♪ CrimsonPlayer');
    splash.id = 'cx-splash';
    setTimeout(() => splash.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 350, fill: 'forwards' }).finished.then(() => splash.remove()), 700);
    if (!library.tracks.length) document.body.classList.add('cx-loading');
    setTimeout(() => document.body.classList.remove('cx-loading'), 8000);

    document.addEventListener('click', (e) => {
      const b = e.target.closest('.cx-save');
      if (b && b.textContent.trim() === '♡') playSaveBurst(b);
    }, true);

    // Sidebar views: list, compact, grid.
    const lib = document.getElementById('library-scroll'), chips = document.getElementById('library-chips');
    const setView = (v) => {
      store.set('crimson_web_view', v);
      lib.classList.toggle('cx-grid', v === 'grid');
      document.body.classList.toggle('cx-compact', v === 'compact');
    };
    if (lib && chips) {
      chips.querySelector('[title="Grid view"]')?.remove();
      setView(store.get('crimson_web_view') || (flag('grid', false) ? 'grid' : 'list'));
      const b = add(chips, 'library-chip', '▦', 'button');
      b.type = 'button'; b.title = 'Change view: list, compact or grid';
      b.onclick = (e) => { e.stopPropagation(); const all = ['list', 'compact', 'grid']; setView(all[(all.indexOf(store.get('crimson_web_view')) + 1) % 3]); };
    }

    // Resize by dragging a panel edge; the top bar buttons collapse the panels.
    const root = document.documentElement.style;
    [['sidebar', 'l', 220, 440, '.top-left', 'Show or hide library'], ['now-playing', 'r', 260, 520, '.top-right', 'Show or hide Now Playing']].forEach(([id, side, min, max, spotSel, label]) => {
      const panel = document.getElementById(id);
      if (!panel) return;
      const width = Number(store.get('crimson_web_w' + side));
      if (width) root.setProperty('--cx-' + side, width + 'px');
      document.body.classList.toggle(`cx-${side}c`, flag(side + 'c', false));
      const grip = add(panel, 'cx-grip', '');
      grip.onpointerdown = (e) => {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        grip.onpointermove = (m) => {
          const box = panel.getBoundingClientRect();
          const w = Math.round(Math.max(min, Math.min(max, side === 'l' ? m.clientX - box.left : box.right - m.clientX)));
          root.setProperty('--cx-' + side, w + 'px');
          store.set('crimson_web_w' + side, String(w));
        };
        grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; };
      };
      const spot = document.querySelector(spotSel);
      if (!spot) return;
      const b = add(spot, 'top-circle-btn cx-side', side === 'l' ? '◧' : '◨', 'button');
      b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
      b.onclick = () => setFlag(side + 'c', document.body.classList.toggle(`cx-${side}c`));
    });

    // Full screen: scroll to zoom the cover or Canvas, double-click to reset.
    const art = document.getElementById('fs-cover'), stage = document.getElementById('fs-cover-panel');
    let zoom = 1;
    stage?.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoom = Math.max(0.6, Math.min(2, zoom - e.deltaY * 0.001));
      art.style.scale = String(zoom);
    }, { passive: false });
    stage?.addEventListener('dblclick', () => { zoom = 1; art.style.scale = ''; });
  }

  /* ---------- Desktop parity: Browse, Artist page, Vibe mixes, Radio, Wrapped ---------- */
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const VIBE_HYPE_WORDS = ['hype', 'party', 'dance', 'edm', 'rock', 'metal', 'trap', 'bass', 'drop', 'remix', 'sped', 'fast', 'run', 'gym', 'workout', 'fire', 'rage', 'battle', 'game', 'gaming', 'electric', 'club', 'drums'];
  const VIBE_CHILL_WORDS = ['chill', 'relax', 'lofi', 'lo-fi', 'acoustic', 'soft', 'calm', 'sleep', 'ambient', 'piano', 'dream', 'ocean', 'rain', 'river', 'slow', 'mellow', 'peace'];
  const VIBE_NIGHT_WORDS = ['night', 'moon', 'dark', 'midnight', 'lonely', 'sad', 'tears', 'shadow', 'stars', 'dream', 'sleep', 'ghost', 'cold', 'blue'];
  const VIBE_GOOD_WORDS = ['happy', 'sun', 'summer', 'good', 'joy', 'smile', 'fun', 'love', 'beach', 'bright', 'golden', 'shine', 'feel', 'dance', 'pop'];
  const MOOD_SPLITS = [
    { key: 'latenight', name: 'Late Night', color: '#6366f1', icon: '🌙' },
    { key: 'gaming', name: 'Gaming / Hype', color: '#ef4444', icon: '🎮' },
    { key: 'chill', name: 'Chill / Relax', color: '#14b8a6', icon: '🌊' },
    { key: 'goodmood', name: 'Good Mood', color: '#f59e0b', icon: '☀️' }
  ];
  const vibeDesc = (key) => ({ latenight: 'Slow, dark and quiet songs', gaming: 'Loud, fast and driving', chill: 'Soft, calm and easy', goodmood: 'Bright, happy and upbeat' }[key] || 'A mix for your mood');
  const vibeText = (v) => [v.title, v.artist, v.album, v.genre].filter(Boolean).join(' ').toLowerCase();
  const vibeCountWords = (text, words) => words.reduce((n, w) => n + (text.indexOf(w) >= 0 ? 1 : 0), 0);
  const validBpm = (v) => { const n = Number(v); return isFinite(n) && n >= 40 && n <= 240 ? n : null; };
  function vibeProfileForTrack(track) {
    const t = track || {};
    const speed = Math.max(0.5, Math.min(2, Number(t.fx && t.fx.speed) || 1));
    const bpmRaw = validBpm(t.bpm) || validBpm(t.beatSync && t.beatSync.bpm) || validBpm(autoBpm.get(t.id)) || 0;
    const effBpm = bpmRaw ? bpmRaw * speed : null;
    const rmsLoud = (typeof t.rms === 'number' && t.rms > 0) ? clamp01((t.rms - 0.02) / 0.16) : null;
    const gainLoud = (typeof t.replayGain === 'number' && isFinite(t.replayGain)) ? clamp01((t.replayGain + 12) / 14) : null;
    const loudness = (rmsLoud !== null && gainLoud !== null) ? (rmsLoud + gainLoud) / 2 : (rmsLoud !== null ? rmsLoud : gainLoud);
    const bpmTempo = effBpm !== null ? clamp01((effBpm - 70) / 100) : null;
    const text = vibeText(t);
    const hype = vibeCountWords(text, VIBE_HYPE_WORDS), chill = vibeCountWords(text, VIBE_CHILL_WORDS);
    let energy = 0, weight = 0;
    if (bpmTempo !== null) { energy += bpmTempo * 0.45; weight += 0.45; }
    if (loudness !== null) { energy += loudness * 0.35; weight += 0.35; }
    if (speed !== 1) { energy += clamp01(0.5 + (speed - 1) * 1.6) * 0.2; weight += 0.2; }
    energy = weight > 0 ? energy / weight : 0.5;
    energy += (hype - chill) * 0.12;
    if (t.isRemix && t.remixPreset === 'spedup') energy += 0.12;
    if (t.isRemix && t.remixPreset === 'slowed') energy -= 0.12;
    energy = clamp01(energy);
    let tempo;
    if (bpmTempo !== null) tempo = bpmTempo;
    else if (speed !== 1) tempo = clamp01(0.5 + (speed - 1) * 1.4);
    else if (loudness !== null) tempo = clamp01(0.35 + loudness * 0.4);
    else tempo = 0.5;
    tempo = clamp01(tempo + (hype - chill) * 0.08);
    return { energy, tempo };
  }
  function moodScoresForTrack(track) {
    const t = track || {};
    const v = vibeProfileForTrack(t);
    const text = vibeText(t);
    const hype = vibeCountWords(text, VIBE_HYPE_WORDS), chill = vibeCountWords(text, VIBE_CHILL_WORDS);
    const night = vibeCountWords(text, VIBE_NIGHT_WORDS), good = vibeCountWords(text, VIBE_GOOD_WORDS);
    const dur = Number(t.duration) || 0;
    const genre = String(t.genre || '').toLowerCase();
    const plays = Math.min(10, Number(t.playCount) || 0) * 0.03;
    return {
      latenight: (1 - v.energy) * 0.9 + (1 - v.tempo) * 0.6 + night * 0.3 + (dur > 240 ? 0.15 : 0) + (t.remixPreset === 'slowed' ? 0.35 : 0) - good * 0.1,
      gaming: v.energy * 0.9 + v.tempo * 0.7 + hype * 0.25 + (t.remixPreset === 'spedup' ? 0.35 : 0) + ((t.fx && Number(t.fx.bassBoost) > 0) ? 0.15 : 0),
      chill: (1 - Math.abs(v.energy - 0.3)) * 0.6 + (1 - Math.abs(v.tempo - 0.25)) * 0.5 + chill * 0.3 + (/acoustic|lofi|lo-fi|ambient|chill|jazz|classical|soft/.test(genre) ? 0.2 : 0) + (t.remixPreset === 'slowed' ? 0.15 : 0),
      goodmood: v.energy * 0.5 + v.tempo * 0.45 + good * 0.35 + hype * 0.12 + plays - night * 0.15
    };
  }
  function moodTracks(key) {
    return (library.tracks || []).filter((t) => t && !t.isStream)
      .map((t) => [(moodScoresForTrack(t)[key] || 0) + Math.random() * 0.05, t])
      .sort((a, b) => b[0] - a[0]).map((x) => x[1]).slice(0, 80);
  }
  function playMood(key) {
    const tracks = moodTracks(key);
    if (!tracks.length) { showToast('No songs in your library yet'); return; }
    const m = MOOD_SPLITS.find((x) => x.key === key);
    const pick = tracks[Math.floor(Math.random() * Math.min(tracks.length, 8))];
    isShuffle = true;
    try { store.set('crimson_web_shuffle', '1'); } catch {}
    baseQueue = shuffleArray(tracks.map((t) => t.id), pick.id);
    queue = [...baseQueue];
    queueIndex = 0;
    playTrack(pick.id);
    showToast(`Vibe mix: ${m ? m.name : key}`);
  }

  /* ---- Browse: artists, albums, genres ---- */
  function renderBrowseView(mainEl, kind) {
    applyHeroColorsFromImage('', '');
    const tracks = library.tracks || [];
    const list = [];
    const card = (attr, name, sub, img, seed) => `<button type="button" class="browse-card" ${attr}>
      <div class="browse-art" style="${img ? `background-image:url('${escapeHtml(img)}');` : `background:${generateGradient(seed || name)};`}">${img ? '' : '<span>♪</span>'}</div>
      <div class="browse-name">${escapeHtml(name)}</div>
      <div class="browse-sub">${escapeHtml(sub)}</div>
    </button>`;
    let title = 'Artists', sub = 'Browse by artist', grid = '';
    const moods = kind === 'genres' ? `<div class="section-header"><h2>Moods &amp; Vibes</h2><span class="section-sub">Auto mixes</span></div>
      <div class="vibe-grid">${MOOD_SPLITS.map((m) => `<button type="button" class="vibe-card" data-vibe="${m.key}" style="--vibe:${m.color};"><span class="vibe-icon">${m.icon}</span><span class="vibe-name">${m.name}</span><span class="vibe-sub">${vibeDesc(m.key)}</span></button>`).join('')}</div>` : '';
    if (kind === 'artists') {
      const map = new Map();
      tracks.forEach((t) => {
        const a = t.artist || 'Unknown Artist';
        if (!map.has(a)) map.set(a, { name: a, songs: 0, plays: 0, cover: '' });
        const e = map.get(a);
        e.songs++; e.plays += Number(t.playCount) || 0;
        if (!e.cover && t.cover) e.cover = trackCoverUrl(t);
      });
      [...map.values()].sort((a, b) => b.plays - a.plays || b.songs - a.songs || a.name.localeCompare(b.name)).forEach((a) => {
        list.push(card(`data-browse-artist="${escapeHtml(a.name)}"`, a.name, `${a.songs} song${a.songs === 1 ? '' : 's'}`, a.cover, a.name));
      });
      title = 'Artists'; sub = `${map.size} artists`;
    } else if (kind === 'albums') {
      const map = new Map();
      tracks.forEach((t) => {
        const al = t.album || 'Unknown Album';
        if (!map.has(al)) map.set(al, { name: al, artist: t.artist || 'Unknown Artist', songs: 0, year: 0, cover: '' });
        const e = map.get(al);
        e.songs++;
        const y = Number(t.year) || 0; if (y > e.year) e.year = y;
        if (!e.cover && t.cover) e.cover = trackCoverUrl(t);
      });
      [...map.values()].sort((a, b) => (b.year || 0) - (a.year || 0) || a.name.localeCompare(b.name)).forEach((a) => {
        list.push(card(`data-browse-album="${escapeHtml(a.name)}"`, a.name, `${a.artist}${a.year ? ' • ' + a.year : ''} • ${a.songs} song${a.songs === 1 ? '' : 's'}`, a.cover, a.name));
      });
      title = 'Albums'; sub = `${map.size} albums`;
    } else {
      const map = new Map();
      tracks.forEach((t) => {
        const g = t.genre || 'Unknown Genre';
        map.set(g, (map.get(g) || 0) + 1);
      });
      [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).forEach(([g, n]) => {
        list.push(card(`data-browse-genre="${escapeHtml(g)}"`, g, `${n} song${n === 1 ? '' : 's'}`, '', g));
      });
      title = 'Genres & Moods'; sub = `${map.size} genres`;
    }
    mainEl.innerHTML = `
      <div class="home-content">
        <div class="view-header browse-hero"><div class="view-header-info">
          <div class="view-type">Browse</div><h1 class="view-title">${title}</h1><div class="view-meta">${escapeHtml(sub)}</div>
        </div></div>
        <div class="browse-grid">${list.join('') || '<div class="empty-state">No songs in your library yet.</div>'}</div>
        ${moods}
      </div>`;
    mainEl.querySelectorAll('[data-browse-artist]').forEach((b) => b.addEventListener('click', () => navigateTo({ type: 'artist', name: b.dataset.browseArtist })));
    mainEl.querySelectorAll('[data-browse-album]').forEach((b) => b.addEventListener('click', () => navigateTo({ type: 'album', name: b.dataset.browseAlbum })));
    mainEl.querySelectorAll('[data-browse-genre]').forEach((b) => b.addEventListener('click', () => navigateTo({ type: 'genre', name: b.dataset.browseGenre })));
    mainEl.querySelectorAll('[data-vibe]').forEach((b) => b.addEventListener('click', () => playMood(b.dataset.vibe)));
  }

  /* ---- Artist profile bio / picture ---- */
  function artistProfileKey(name) { return String(name || '').trim().toLowerCase().replace(/\s+/g, ' '); }
  function getArtistProfile(name) {
    const m = library.artistProfiles;
    if (!m || typeof m !== 'object') return null;
    const p = m[artistProfileKey(name)];
    return p && typeof p === 'object' ? p : null;
  }
  function artistHeaderExtra(name) {
    const p = getArtistProfile(name);
    const bio = p && typeof p.about === 'string' && p.about.trim() ? `<p>${escapeHtml(p.about)}</p>` : '';
    return `<div class="cx-artist-bio">${bio}<button type="button" class="pill-btn" id="btn-edit-artist">Edit artist</button></div>`;
  }
  function editArtist(name) {
    const p = getArtistProfile(name) || { name, pfp: null, about: '' };
    const pfp = /^(https?:|data:image)/i.test(p.pfp || '') ? p.pfp : '';
    dialog(`Edit artist: ${name}`, `<label class="cx-f">About<textarea name="about" class="cx-lyrics" style="min-height:120px;">${esc(p.about || '')}</textarea></label><label class="cx-f">Picture URL<input name="pfp" type="text" value="${esc(pfp)}" placeholder="https://..."></label>`, (b) => {
      if (!library.artistProfiles || typeof library.artistProfiles !== 'object') library.artistProfiles = {};
      const key = artistProfileKey(name);
      const prof = library.artistProfiles[key] || (library.artistProfiles[key] = { name: String(name || '').trim(), pfp: null, about: '' });
      prof.about = b.querySelector('[name="about"]').value.trim();
      const u = b.querySelector('[name="pfp"]').value.trim();
      prof.pfp = /^(https?:|data:image)/i.test(u) ? u : null;
      playlistsChanged();
    });
  }

  /* ---- Radio (curated + saved stations, played outside the DSP graph) ---- */
  const CURATED_RADIO_STATIONS = [
    { id: 'cur-qmusic', name: 'Qmusic', url: 'https://audio-streaming.qmusic.nl/Qmusic_nl_live_96.mp3', genre: 'Pop & Hits', badge: '#e91e63' },
    { id: 'cur-radio538', name: 'Radio 538', url: 'https://22323.live.streamtheworld.com/RADIO538.mp3', genre: 'Pop & Hits', badge: '#ff9800' },
    { id: 'cur-slam', name: 'SLAM!', url: 'https://22713.live.streamtheworld.com/SLAM_MP3.mp3', genre: 'Pop & Hits', badge: '#ff5722' },
    { id: 'cur-npo3fm', name: 'NPO 3FM', url: 'https://icecast.omroep.nl/3fm-bb-mp3', genre: 'Pop & Hits', badge: '#2196f3' },
    { id: 'cur-funx', name: 'FunX', url: 'https://icecast.omroep.nl/funx-bb-mp3', genre: 'Pop & Hits', badge: '#9c27b0' },
    { id: 'cur-lofi', name: 'Lofi Hip Hop Radio', url: 'https://ice5.somafm.com/groovesalad-128-mp3', genre: 'Late Night, Chill & Phonk', badge: '#4caf50' },
    { id: 'cur-nightride', name: 'Nightride FM', url: 'https://radio.bitriver.tv/nightgrid', genre: 'Late Night, Chill & Phonk', badge: '#3f51b5' },
    { id: 'cur-deephouse', name: 'Deep House / Chill Lounge', url: 'https://ice5.somafm.com/lush-128-mp3', genre: 'Late Night, Chill & Phonk', badge: '#00bcd4' },
    { id: 'cur-phonk', name: 'Phonk & Bass Radio', url: 'https://s2.radio.co/s2b2b68744/listen', genre: 'Late Night, Chill & Phonk', badge: '#795548' }
  ];
  const radioAudio = new Audio();
  radioAudio.preload = 'none';
  let radioId = null;
  function getRadioStation(id) {
    return (library.radioStations || []).find((r) => r && r.id === id) || CURATED_RADIO_STATIONS.find((r) => r.id === id) || null;
  }
  function stopRadio() {
    if (!radioId) return;
    try { radioAudio.pause(); } catch {}
    radioId = null;
    if (currentView.type === 'radio') { try { renderMain(); } catch {} }
  }
  function toggleRadio() {
    if (!radioId) return;
    if (radioAudio.paused) radioAudio.play().catch(() => showToast('Cannot play this stream. Check the URL.'));
    else radioAudio.pause();
  }
  function playRadio(id) {
    const st = getRadioStation(id);
    if (!st) return;
    if (!/^https?:\/\//i.test(st.url || '')) { showToast('Station URL must start with http:// or https://'); return; }
    if (radioId === id && !radioAudio.paused) { radioAudio.pause(); return; }
    try { audio.pause(); } catch {}
    radioId = id;
    currentTrackId = null;
    queueIndex = -1;
    isPlaying = false;
    try { closeFsOverlay(); } catch {}
    try {
      if (radioAudio.dataset.url !== st.url) { radioAudio.dataset.url = st.url; radioAudio.src = st.url; radioAudio.load(); }
      radioAudio.play().then(() => { if (radioId === id) { isPlaying = true; updatePlayerUI(); } })
        .catch(() => { if (radioId === id) { isPlaying = false; updatePlayerUI(); showToast('Cannot play this stream. Check the URL.'); } });
    } catch { showToast('Cannot play this stream. Check the URL.'); }
    updatePlayerUI();
    renderNowPlaying();
    if (currentView.type === 'radio') renderMain();
  }
  radioAudio.addEventListener('play', () => { if (radioId) { isPlaying = true; updatePlayerUI(); } });
  radioAudio.addEventListener('pause', () => { if (radioId) { isPlaying = false; updatePlayerUI(); } });
  radioAudio.addEventListener('error', () => {
    if (!radioId) return;
    isPlaying = false;
    showToast('Stream error. The station may be offline or the URL is wrong.');
    updatePlayerUI();
  });
  function renderRadioView(mainEl) {
    applyHeroColorsFromImage('', '');
    const saved = library.radioStations || [];
    const groups = {};
    CURATED_RADIO_STATIONS.forEach((s) => { (groups[s.genre] = groups[s.genre] || []).push(s); });
    const card = (st, removable) => {
      const on = radioId === st.id;
      const color = st.badge || '#e11d48';
      return `<div class="radio-card${on ? ' playing' : ''}">
        <button type="button" class="radio-art" data-radio-play="${escapeHtml(st.id)}" style="background:linear-gradient(135deg, ${escapeHtml(color)}, #181818);" title="Play ${escapeHtml(st.name)}" aria-label="Play ${escapeHtml(st.name)}">
          <span class="radio-letter">${escapeHtml((st.name || '?').charAt(0))}</span>
          ${on ? '<span class="radio-live">● LIVE</span>' : ''}
          <span class="radio-play">${on && isPlaying ? '❚❚' : '▶'}</span>
        </button>
        <div class="radio-name">${escapeHtml(st.name)}</div>
        <div class="radio-genre">${escapeHtml(st.genre || 'Radio')}</div>
        ${removable ? `<button type="button" class="pill-btn radio-del" data-radio-del="${escapeHtml(st.id)}">Delete</button>` : ''}
      </div>`;
    };
    mainEl.innerHTML = `
      <div class="home-content">
        <div class="radio-hero">
          <div>
            <div class="view-type">Live streams</div>
            <h1 class="view-title">Internet Radio</h1>
            <div class="view-meta">${saved.length + CURATED_RADIO_STATIONS.length} stations • plays outside your library</div>
          </div>
          <button type="button" class="pill-btn" id="radio-toggle-add">+ Add station</button>
        </div>
        <div id="radio-add-wrap" class="radio-add hidden">
          <input type="text" id="radio-name-input" class="inline-search" placeholder="Station name" maxlength="80">
          <input type="text" id="radio-url-input" class="inline-search" placeholder="Stream URL (https://...)" spellcheck="false">
          <button type="button" class="pill-btn" id="btn-add-radio">Add</button>
        </div>
        ${saved.length ? `<div class="section-header"><h2>Your Stations</h2></div><div class="radio-grid">${saved.map((s) => card(s, true)).join('')}</div>` : ''}
        ${Object.keys(groups).map((g) => `<div class="section-header"><h2>${escapeHtml(g)}</h2></div><div class="radio-grid">${groups[g].map((s) => card(s, false)).join('')}</div>`).join('')}
      </div>`;
    safeOn('radio-toggle-add', 'click', () => document.getElementById('radio-add-wrap')?.classList.toggle('hidden'));
    const addStation = () => {
      const name = ((document.getElementById('radio-name-input') || {}).value || '').trim();
      const url = ((document.getElementById('radio-url-input') || {}).value || '').trim();
      if (!name) { showToast('Enter a station name'); return; }
      if (!/^https?:\/\//i.test(url)) { showToast('Enter a stream URL that starts with http:// or https://'); return; }
      if (!Array.isArray(library.radioStations)) library.radioStations = [];
      library.radioStations.push({ id: 'radio_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.slice(0, 80), url, genre: 'Custom', addedAt: Date.now() });
      scheduleCloudPush();
      renderMain();
      showToast(`Added station "${name}"`);
    };
    safeOn('btn-add-radio', 'click', addStation);
    safeOn('radio-url-input', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addStation(); } });
    mainEl.querySelectorAll('[data-radio-play]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.dataset.radioPlay;
      if (radioId === id) togglePlay();
      else playRadio(id);
    }));
    mainEl.querySelectorAll('[data-radio-del]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.dataset.radioDel;
      if (radioId === id) stopRadio();
      library.radioStations = (library.radioStations || []).filter((r) => r.id !== id);
      scheduleCloudPush();
      renderMain();
      showToast('Station removed');
    }));
  }

  /* ---- Crimson Wrapped (listening story + PNG recap card) ---- */
  function wrappedPersona() {
    const rv = Math.round((Number(dspReverbWet) || 0) * 100);
    const reverbOn = rv > 5 || dspProfile === 'slowed';
    const bassOn = dspProfile === 'bass';
    const avgSpeed = Math.max(0.5, Math.min(2, Number(playbackRate) || 1));
    let title, tagline;
    if (avgSpeed >= 1.08 || dspProfile === 'nightcore') {
      title = 'Nightcore Sprinter'; tagline = 'Fast, bright and full of energy. You like every song a little quicker.';
    } else if (avgSpeed <= 0.92 || dspProfile === 'slowed') {
      title = reverbOn ? 'Reverb Night Drifter' : 'Slow-Burn Romantic';
      tagline = reverbOn ? 'Slow tempo with deep reverb. Your songs sound best after dark.' : 'You let every verse take its time.';
    } else if (reverbOn || bassOn) {
      title = reverbOn && bassOn ? 'Bass & Reverb Alchemist' : (reverbOn ? 'Reverb Wanderer' : 'Bass Heavy Dreamer');
      tagline = 'You shape every track to fit your mood.';
    } else {
      title = 'Clean-Tone Classicist'; tagline = 'No extra effects. You like your music exactly as it was made.';
    }
    return { title, tagline, avgSpeed, reverbAvg: rv };
  }
  function buildWrappedData() {
    const stats = library.stats || {};
    const tracks = library.tracks || [];
    const totalSeconds = Number(stats.totalSeconds) || 0;
    const totalPlays = tracks.reduce((s, t) => s + (Number(t.playCount) || 0), 0);
    const roots = tracks.filter((t) => t && !t.isRemix);
    const topSongs = [...(roots.length ? roots : tracks)].filter((t) => (Number(t.playCount) || 0) > 0)
      .sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 5).map((t) => ({ track: t, plays: Number(t.playCount) || 0 }));
    const artistMap = new Map();
    roots.forEach((t) => {
      const name = t.artist || 'Unknown Artist';
      if (!artistMap.has(name)) artistMap.set(name, { name, plays: 0, songs: 0, cover: '' });
      const e = artistMap.get(name);
      e.plays += Number(t.playCount) || 0; e.songs++;
      if (!e.cover && t.cover) e.cover = trackCoverUrl(t);
    });
    const topArtists = [...artistMap.values()].sort((a, b) => b.plays - a.plays || b.songs - a.songs).slice(0, 5);
    const genreMap = new Map();
    roots.forEach((t) => { if (t.genre) genreMap.set(t.genre, (genreMap.get(t.genre) || 0) + (Number(t.playCount) || 0)); });
    const topGenre = [...genreMap.entries()].sort((a, b) => b[1] - a[1])[0];
    const byHour = stats.byHour || {};
    let peakHour = null, peakSec = 0;
    for (let h = 0; h < 24; h++) {
      const sec = Number(byHour[h]) || 0;
      if (sec > peakSec) { peakSec = sec; peakHour = h; }
    }
    const hourLabel = peakHour == null ? '' : ((peakHour % 12 === 0 ? 12 : peakHour % 12) + ' ' + (peakHour < 12 ? 'AM' : 'PM'));
    const hourPersona = peakHour == null ? 'Listener' : peakHour >= 5 && peakHour < 12 ? 'Morning Person' : peakHour >= 12 && peakHour < 17 ? 'Afternoon Listener' : peakHour >= 17 && peakHour < 22 ? 'Evening Listener' : 'Night Owl';
    return {
      totalSeconds, totalMinutes: Math.round(totalSeconds / 60), totalPlays,
      songsCount: tracks.length, topSongs, topArtists,
      topGenre: topGenre ? topGenre[0] : '', heroTrack: topSongs.length ? topSongs[0].track : null,
      peakHour, peakHourLabel: hourLabel, peakHourSeconds: peakSec, hourPersona, persona: wrappedPersona()
    };
  }
  function buildWrappedSlides(data) {
    const d = data || {};
    const minutes = Math.max(0, Number(d.totalMinutes) || 0);
    const plays = Number(d.totalPlays) || 0;
    const hero = d.heroTrack;
    const p = d.persona || {};
    const covStyle = (t) => {
      const u = t ? trackCoverUrl(t) : '';
      return u ? `background-image:url('${escapeHtml(u)}');background-size:cover;background-position:center;` : `background:${generateGradient(t ? t.id : 'wrapped')};`;
    };
    const artistRows = (d.topArtists || []).length ? d.topArtists.map((a, i) => `<div class="cx-w-row">
        <span class="cx-w-rank">${i + 1}</span>
        <span class="cx-w-cover" style="${a.cover ? `background-image:url('${escapeHtml(a.cover)}');background-size:cover;background-position:center;` : `background:${generateGradient(a.name)};`}">${a.cover ? '' : '🎤'}</span>
        <span class="cx-w-main"><span class="cx-w-title">${escapeHtml(a.name)}</span><span class="cx-w-subt">${a.songs} song${a.songs === 1 ? '' : 's'}</span></span>
        <span class="cx-w-val">${a.plays} play${a.plays === 1 ? '' : 's'}</span></div>`).join('') : '<div class="cx-w-hint">No plays yet. Start listening and come back.</div>';
    const songRows = (d.topSongs || []).length ? d.topSongs.map((s, i) => `<div class="cx-w-row">
        <span class="cx-w-rank">${i + 1}</span>
        <span class="cx-w-cover" style="${covStyle(s.track)}">${s.track && s.track.cover ? '' : '♪'}</span>
        <span class="cx-w-main"><span class="cx-w-title">${escapeHtml((s.track && s.track.title) || 'Unknown Title')}</span><span class="cx-w-subt">${escapeHtml((s.track && s.track.artist) || 'Unknown Artist')}</span></span>
        <span class="cx-w-val">${s.plays} play${s.plays === 1 ? '' : 's'}</span></div>`).join('') : '<div class="cx-w-hint">Play a song to start your story.</div>';
    const nav = `<div class="cx-w-nav"><button type="button" class="pill-btn" data-wprev>← Back</button><button type="button" class="pill-btn" data-wnext>Next →</button></div>`;
    const hourLine = d.peakHour != null ? `${escapeHtml(d.hourPersona)} — ${escapeHtml(d.peakHourLabel)} sessions` : 'Play a few songs to find your peak hour';
    const hourHint = d.peakHour != null ? `${formatLongTime(d.peakHourSeconds || 0)} in your top hour` : 'Listening by hour is tracked from now on';
    return [
      { id: 'intro', html: `<div class="cx-w-slide"><div class="cx-w-eyebrow">Crimson Wrapped</div><div class="cx-w-big">${minutes.toLocaleString('en-US')}</div><div class="cx-w-headline" style="font-size:clamp(20px,3.2vw,32px);">minutes listened</div><div class="cx-w-sub">${plays.toLocaleString('en-US')} play${plays === 1 ? '' : 's'} across ${d.songsCount} song${d.songsCount === 1 ? '' : 's'} in your library</div>${nav}</div>` },
      { id: 'hour', html: `<div class="cx-w-slide"><div class="cx-w-eyebrow">When you listen</div><div class="cx-w-headline">${hourLine}</div><div class="cx-w-sub">${escapeHtml(hourHint)}</div><div class="cx-w-pills"><span class="cx-w-pill">${minutes.toLocaleString('en-US')} minutes total</span><span class="cx-w-pill">${plays.toLocaleString('en-US')} plays total</span></div>${nav}</div>` },
      { id: 'artists', html: `<div class="cx-w-slide"><div class="cx-w-eyebrow">Top 5 artists</div><div class="cx-w-headline" style="font-size:clamp(26px,4.4vw,44px);">${escapeHtml((d.topArtists[0] && d.topArtists[0].name) || 'Your artists')}</div><div class="cx-w-list">${artistRows}</div>${nav}</div>` },
      { id: 'songs', html: `<div class="cx-w-slide"><div class="cx-w-eyebrow">Top 5 songs</div><div class="cx-w-headline" style="font-size:clamp(26px,4.4vw,44px);">${escapeHtml((hero && hero.title) || 'Your songs')}</div><div class="cx-w-list">${songRows}</div>${nav}</div>` },
      { id: 'aura', html: `<div class="cx-w-slide"><div class="cx-w-eyebrow">Your audio aura</div><div class="cx-w-headline">${escapeHtml(p.title || 'Listener')}</div><div class="cx-w-sub">${escapeHtml(p.tagline || '')}</div><div class="cx-w-pills"><span class="cx-w-pill">Avg speed ${Number(p.avgSpeed || 1).toFixed(2)}x</span><span class="cx-w-pill">Reverb ${Number(p.reverbAvg || 0)}%</span>${d.topGenre ? `<span class="cx-w-pill">${escapeHtml(d.topGenre)}</span>` : ''}${hero ? `<span class="cx-w-pill">#1 ${escapeHtml(hero.title || 'Unknown Title')}</span>` : ''}</div><button type="button" class="pill-btn cx-w-save" id="wrapped-save-png">Save recap card as PNG</button><div class="cx-w-nav"><button type="button" class="pill-btn" data-wprev>← Back</button><button type="button" class="pill-btn" data-wnext>Close</button></div></div>` }
    ];
  }
  function exportWrappedCard(data) {
    try {
      const d = data || buildWrappedData();
      const W = 1080, H = 1350, c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      if (!ctx) { showToast('Could not save the recap card'); return; }
      const rgb = (getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb') || '225, 29, 72').trim() || '225, 29, 72';
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, `rgb(${rgb})`); bg.addColorStop(0.55, '#2a1230'); bg.addColorStop(1, '#0a0812');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      const pad = 72; let y = 120;
      ctx.textAlign = 'left';
      ctx.font = '800 28px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.fillText('CRIMSON WRAPPED', pad, y);
      y += 150;
      ctx.fillStyle = '#ffffff'; ctx.font = '900 150px system-ui, sans-serif';
      ctx.fillText(String(Math.max(0, Number(d.totalMinutes) || 0).toLocaleString('en-US')), pad, y);
      y += 58; ctx.font = '700 40px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillText('minutes listened', pad, y);
      y += 96;
      const line = (label, value) => {
        ctx.font = '700 24px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.62)'; ctx.fillText(label, pad, y);
        ctx.font = '800 34px system-ui, sans-serif'; ctx.fillStyle = '#ffffff'; ctx.fillText(value, pad, y + 42);
        y += 112;
      };
      line('PEAK LISTENING HOUR', d.peakHour != null ? `${d.hourPersona} — ${d.peakHourLabel} sessions` : 'Not tracked yet');
      line('TOP ARTIST', d.topArtists[0] ? `${d.topArtists[0].name} (${d.topArtists[0].plays} plays)` : '—');
      line('TOP SONG', d.heroTrack ? `${d.heroTrack.title || 'Unknown Title'} — ${d.heroTrack.artist || 'Unknown Artist'}` : '—');
      line('AUDIO AURA', (d.persona && d.persona.title) || 'Listener');
      ctx.font = '700 26px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.75)';
      (d.topSongs || []).slice(0, 3).forEach((s, i) => ctx.fillText(`${i + 1}. ${(s.track && s.track.title) || 'Unknown'} — ${s.plays} plays`, pad, y + i * 38));
      ctx.font = '700 24px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.fillText(`CrimsonPlayer • ${d.totalPlays || 0} plays`, pad, H - 64);
      const a = document.createElement('a');
      a.download = 'crimson-wrapped.png'; a.href = c.toDataURL('image/png');
      document.body.appendChild(a); a.click(); a.remove();
      showToast('Recap card saved as PNG');
    } catch { showToast('Could not save the recap card'); }
  }
  let wrappedKeyHandler = null;
  function openWrapped() {
    document.getElementById('cx-wrapped')?.remove();
    const data = buildWrappedData();
    const slides = buildWrappedSlides(data);
    let idx = 0;
    const wrap = document.createElement('div');
    wrap.id = 'cx-wrapped'; wrap.className = 'cx-wrapped'; wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Crimson Wrapped');
    wrap.innerHTML = `<div class="cx-wrapped-bg"></div><div class="cx-wrapped-top">
        <div class="cx-wrapped-progress">${slides.map(() => '<span><i></i></span>').join('')}</div>
        <button type="button" class="cx-wrapped-x" data-wx aria-label="Close Wrapped">✕</button></div>
      <div class="cx-wrapped-stage"></div>`;
    document.body.appendChild(wrap);
    const stage = wrap.querySelector('.cx-wrapped-stage');
    const bars = wrap.querySelectorAll('.cx-wrapped-progress span');
    const render = () => {
      const s = slides[idx];
      stage.innerHTML = s.html;
      bars.forEach((b, i) => { b.className = i < idx ? 'done' : i === idx ? 'active' : ''; });
      stage.querySelector('[data-wprev]')?.addEventListener('click', () => { if (idx > 0) { idx--; render(); } });
      stage.querySelector('[data-wnext]')?.addEventListener('click', () => { if (idx < slides.length - 1) { idx++; render(); } else close(); });
      stage.querySelector('#wrapped-save-png')?.addEventListener('click', () => exportWrappedCard(data));
      stage.querySelector('.cx-w-slide')?.animate([{ opacity: 0, translate: '0 16px' }, { opacity: 1, translate: '0 0' }], { duration: appearance.reducedMotion ? 1 : 380, easing: 'ease-out' });
    };
    const close = () => {
      wrap.remove();
      if (wrappedKeyHandler) { document.removeEventListener('keydown', wrappedKeyHandler); wrappedKeyHandler = null; }
    };
    wrap.querySelector('[data-wx]').addEventListener('click', close);
    wrappedKeyHandler = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') { if (idx < slides.length - 1) { idx++; render(); } }
      else if (e.key === 'ArrowLeft') { if (idx > 0) { idx--; render(); } }
    };
    document.addEventListener('keydown', wrappedKeyHandler);
    render();
  }

  initExtras();
  initStudio();
  initPlaylists();
  initMore();
  initTools();
  initLook();
  initPolish();
  init();
})();