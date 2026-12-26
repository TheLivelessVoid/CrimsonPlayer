const CACHE_NAME = 'crimson-web-v28';
const SHELL_ASSETS = [
  './',
  './web.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(SHELL_ASSETS.map((asset) =>
        cache.add(asset).catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'claim') event.waitUntil(self.clients.claim());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('crimson-web-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isAppShell(req, url) {
  if (req.mode === 'navigate') return true;
  const p = url.pathname;
  // endsWith: GitHub Pages serves the app from a sub-folder.
  return p.endsWith('/') || /\/(web\.html|app\.js|styles\.css|sw\.js)$/.test(p);
}

// Instant start: play the saved first part of a song while the rest streams from the PC.
const HEAD_CACHE = 'crimson-head-v1';
async function serveTrack(req, url, start) {
  const key = '/__crimson_head/' + url.pathname.split('/stream/track/')[1];
  let cache, head, total = 0, type = '';
  try {
    cache = await caches.open(HEAD_CACHE);
    const hit = await cache.match(key);
    if (hit) {
      head = new Uint8Array(await hit.arrayBuffer());
      total = Number(hit.headers.get('X-Total'));
      type = hit.headers.get('Content-Type');
    }
  } catch {}
  // Every media response is rebuilt here, so the browser never sees a mix of sources.
  if (!head || !total || start >= head.length) {
    const res = await fetch(req);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  }
  const abort = new AbortController();
  const tail = head.length >= total ? null : fetch(req.url, {
    headers: { Range: `bytes=${head.length}-` }, signal: abort.signal, cache: 'no-store'
  });
  if (tail) tail.catch(() => {});
  let reader = null;
  const body = new ReadableStream({
    start(c) { c.enqueue(head.subarray(start)); if (!tail) c.close(); },
    async pull(c) {
      if (!tail) return;
      if (!reader) {
        const res = await tail;
        const expected = `bytes ${head.length}-${total - 1}/${total}`;
        if (res.status !== 206 || res.headers.get('Content-Range') !== expected) {
          // The file changed on the PC: drop the saved part; the player's retry streams it fresh.
          if (res.status === 206 || res.status === 200 || res.status === 416) await cache.delete(key);
          abort.abort();
          throw new Error('Saved start does not match');
        }
        reader = res.body.getReader();
      }
      const step = await reader.read();
      if (step.done) c.close(); else c.enqueue(step.value);
    },
    cancel() { abort.abort(); }
  });
  return new Response(body, { status: 206, headers: {
    'Content-Type': type, 'Accept-Ranges': 'bytes',
    'Content-Length': String(total - start), 'Content-Range': `bytes ${start}-${total - 1}/${total}`
  } });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }

  // The audio player asks for "bytes=N-". Other requests (downloads, preloads) pass through.
  const open = /^bytes=(\d+)-$/.exec(req.headers.get('range') || '');
  if (open && url.pathname.includes('/stream/track/')) {
    event.respondWith(serveTrack(req, url, Number(open[1])));
    return;
  }

  // Never intercept Supabase cloud, API calls, or media/audio/canvas streams
  if (
    url.hostname.endsWith('supabase.co') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/stream/') ||
    url.pathname.startsWith('/media') ||
    url.pathname.startsWith('/cover') ||
    url.pathname.startsWith('/canvas')
  ) {
    return;
  }

  // App shell (page, script, styles): network first so updates show at once, cache fallback offline.
  if (isAppShell(req, url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          // Always ask the server whether the file changed, so updates are not stuck in the browser cache.
          const res = await fetch(req, req.mode === 'navigate' ? undefined : { cache: 'no-cache' });
          if (res && res.status === 200) cache.put(req, res.clone()).catch(() => {});
          if (res) return res;
        } catch {}
        const cached = await cache.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const fallback = (await cache.match('./web.html')) || (await cache.match('./'));
          if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // Stale-While-Revalidate for icons, manifest and other static files.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);

      const fetchPromise = fetch(req).then((res) => {
        if (res && res.status === 200) {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }).catch(() => null);

      if (cached) return cached;

      const networkRes = await fetchPromise;
      if (networkRes) return networkRes;

      return new Response('Offline', { status: 503, statusText: 'Offline' });
    })
  );
});