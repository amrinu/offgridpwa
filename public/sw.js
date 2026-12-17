/* OffgridPWA — Native Atomic Service Worker (2-Build Shell History + On-Device Gemma 3 OPFS/Cache Safe) */

const CACHE_VERSION = /*__CACHE_VERSION__*/ 'v1-dev';
const SHELL_CACHE = `offgridpwa-shell-${CACHE_VERSION}`;
const META_CACHE = 'offgridpwa-meta';
const HISTORY_KEY = '/__offgridpwa/build-history';
const KEEP_BUILDS = 2;
const MODEL_CACHE = 'transformers-cache';
const PRECACHE_URLS = /*__PRECACHE_MANIFEST__*/ [
  '/',
  '/index.html',
  '/boot.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

function isValidSameOriginResponse(res) {
  return (
    res &&
    res.status === 200 &&
    !res.redirected &&
    !res.headers.get('x-goog-iap-generated-response')
  );
}

function isHtmlContentType(res) {
  const ct = (res && res.headers && res.headers.get('content-type')) || '';
  return ct.toLowerCase().includes('text/html');
}

function isCacheableAssetResponse(pathname, res) {
  if (!isValidSameOriginResponse(res)) return false;
  if (/\.(?:js|mjs|css|wasm|json|webmanifest|svg|png|webp|ico|woff2?)$/i.test(pathname)) {
    if (isHtmlContentType(res)) return false;
  }
  return true;
}

async function purgePathAcrossShellCaches(pathname) {
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('offgridpwa-shell-'))
        .map(async (k) => {
          const c = await caches.open(k);
          await c.delete(pathname).catch(() => {});
        })
    );
  } catch {
    // Ignore cache purge failure
  }
}

async function readBuildHistory() {
  try {
    const cache = await caches.open(META_CACHE);
    const res = await cache.match(HISTORY_KEY);
    if (!res) return [];
    const parsed = await res.json();
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeBuildHistory(history) {
  try {
    const cache = await caches.open(META_CACHE);
    await cache.put(
      HISTORY_KEY,
      new Response(JSON.stringify(history), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
  } catch {
    // Ignore metadata persistence error
  }
}

async function matchShellOrPrevious(requestOrPath) {
  const current = await caches.match(requestOrPath, { cacheName: SHELL_CACHE });
  if (current) return current;
  const keys = await caches.keys();
  for (const key of keys) {
    if (key !== SHELL_CACHE && key.startsWith('offgridpwa-shell-')) {
      const prev = await caches.match(requestOrPath, { cacheName: key });
      if (prev) return prev;
    }
  }
  return undefined;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      for (const url of PRECACHE_URLS) {
        try {
          const res = await fetch(url, {
            credentials: 'same-origin',
            cache: 'reload',
          });
          if (isValidSameOriginResponse(res)) {
            await cache.put(url, res.clone());
            if (url === '/index.html') {
              await cache.put('/', res.clone());
            }
          }
        } catch {
          // Ignore transient install fetch error in dev mode
        }
      }
      if (!self.registration || !self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const prevHistory = await readBuildHistory();
      const history = [
        CACHE_VERSION,
        ...prevHistory.filter((id) => id !== CACHE_VERSION),
      ].slice(0, KEEP_BUILDS);
      await writeBuildHistory(history);

      const keepCaches = new Set(history.map((id) => `offgridpwa-shell-${id}`));
      keepCaches.add(SHELL_CACHE);

      const keys = await caches.keys();
      await Promise.all(
        keys.map(async (key) => {
          // Prune old shell caches outside 2-build history; NEVER touch transformers-cache or OPFS
          if (key.startsWith('offgridpwa-shell-') && !keepCaches.has(key)) {
            return caches.delete(key);
          }
          if (key.startsWith('offgridpwa-shell-')) {
            const c = await caches.open(key);
            if (typeof c.keys === 'function') {
              const reqs = await c.keys();
              await Promise.all(
                reqs.map((r) => {
                  try {
                    const p = new URL(r.url).pathname;
                    if (
                      p.startsWith('/api/') &&
                      p !== '/api/kb/manifest' &&
                      p !== '/api/gemma-shards/manifest' &&
                      p !== '/api/workspace/state' &&
                      p !== '/api/updates/manifest'
                    ) {
                      return c.delete(r);
                    }
                  } catch {
                    // Ignore malformed cache key
                  }
                  return Promise.resolve(false);
                })
              );
            }
          }
          return Promise.resolve(false);
        })
      );

      await self.clients.claim();
      const allClients = await self.clients.matchAll({ includeUncontrolled: true });
      for (const client of allClients) {
        client.postMessage({
          type: 'SW_ACTIVATED',
          version: CACHE_VERSION,
          buildId: CACHE_VERSION,
        });
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  event.waitUntil(
    (async () => {
      // Strict same-origin verification before processing privileged SW control messages
      let sourceOrigin = null;
      if (event.source && typeof event.source.url === 'string') {
        try {
          sourceOrigin = new URL(event.source.url).origin;
        } catch {}
      }
      if (event.origin && sourceOrigin && event.origin !== sourceOrigin) return;
      const resolvedOrigin = event.origin || sourceOrigin;
      if (resolvedOrigin) {
        if (resolvedOrigin !== self.location.origin) return;
      } else if (event.source && event.source.id && self.clients && self.clients.get) {
        const known = await self.clients.get(event.source.id);
        let knownOrigin = null;
        if (known && typeof known.url === 'string') {
          try {
            knownOrigin = new URL(known.url).origin;
          } catch {}
        }
        if (!knownOrigin || knownOrigin !== self.location.origin) return;
      } else {
        return;
      }

      const data = event.data || {};
      const reply = (msg) => {
        const target = (event.ports && event.ports[0]) || event.source;
        if (target && typeof target.postMessage === 'function') {
          target.postMessage(msg);
        }
      };

      if (data.type === 'SKIP_WAITING') {
        await self.skipWaiting();
      } else if (data.type === 'GET_VERSION') {
        reply({ version: CACHE_VERSION, buildId: CACHE_VERSION });
      } else if (data.type === 'CLEAR_AUTH_CACHES') {
        const keys = await caches.keys();
        for (const key of keys) {
          if (key.startsWith('offgridpwa-shell-')) {
            const c = await caches.open(key);
            await c.delete('/api/me').catch(() => {});
            await c.delete('/api/workspace/state').catch(() => {});
            await c.delete('/api/admin/state').catch(() => {});
            await c.delete('/api/updates/manifest').catch(() => {});
            if (typeof c.keys === 'function') {
              const reqs = await c.keys();
              await Promise.all(
                reqs.map((r) => {
                  try {
                    if (new URL(r.url).pathname.startsWith('/api/')) {
                      return c.delete(r);
                    }
                  } catch {
                    // Ignore
                  }
                  return Promise.resolve(false);
                })
              );
            }
          }
        }
        reply({ ok: true });
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept health/readiness probes, auth endpoints, /api/me, OPFS pack streams, Gemma shards, or SSE
  if (
    url.pathname === '/healthz' ||
    url.pathname === '/readyz' ||
    url.pathname === '/api/me' ||
    url.pathname.startsWith('/api/auth/') ||
    url.pathname === '/api/updates/stream' ||
    url.pathname === '/api/kb/fast-pack' ||
    url.pathname.startsWith('/api/kb/shards/') ||
    /^\/api\/gemma-shards\/\d+$/.test(url.pathname) ||
    url.pathname.includes('/shards/part-')
  ) {
    return;
  }

  // Model & WASM files: Cache-First from OPFS + transformers-cache
  if (url.pathname.startsWith('/models/') || url.pathname.startsWith('/wasm/')) {
    event.respondWith(
      (async () => {
        if (
          url.pathname === '/models/gemma-3-1b-it-ONNX/onnx/model_q4.onnx_data' &&
          self.navigator &&
          self.navigator.storage &&
          typeof self.navigator.storage.getDirectory === 'function'
        ) {
          try {
            const root = await self.navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('offgridpwa-gemma3-weights', {
              create: false,
            });
            const fh = await dir.getFileHandle('gemma3_1b_model_q4.onnx_data', { create: false });
            const file = await fh.getFile();
            if (file.size >= 800000000) {
              return new Response(file, {
                status: 200,
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': String(file.size),
                  'Cross-Origin-Resource-Policy': 'same-origin',
                },
              });
            }
          } catch {
            // Fall through to Cache Storage
          }
        }

        const modelCache = await caches.open(MODEL_CACHE);
        const cached =
          (await modelCache.match(url.href)) || (await modelCache.match(url.pathname));
        if (cached) return cached;

        try {
          const res = await fetch(req, { credentials: 'same-origin' });
          if (isValidSameOriginResponse(res)) {
            await modelCache.put(url.href, res.clone());
          }
          return res;
        } catch (err) {
          const hasGemmaGraph =
            (await modelCache.match(
              `${self.location.origin}/models/gemma-3-1b-it-ONNX/config.json`
            )) || (await modelCache.match('/models/gemma-3-1b-it-ONNX/config.json'));
          if (hasGemmaGraph && url.pathname.startsWith('/models/')) {
            return new Response(JSON.stringify({ error: 'Optional model file not present' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          throw err;
        }
      })()
    );
    return;
  }

  // Lightweight JSON metadata APIs & dynamic manifest: Network-first with offline cache fallback
  // Never cache /api/admin/* responses in Service Worker caches
  if (
    url.pathname === '/api/kb/manifest' ||
    url.pathname === '/api/gemma-shards/manifest' ||
    url.pathname === '/api/workspace/state' ||
    url.pathname === '/api/updates/manifest' ||
    url.pathname === '/version.json' ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        try {
          const res = await fetch(req, { credentials: 'same-origin', cache: 'no-store' });
          if (isValidSameOriginResponse(res) && !isHtmlContentType(res)) {
            await shellCache.put(url.pathname, res.clone());
            return res;
          }
          if (
            res &&
            (res.status === 401 ||
              res.status === 403 ||
              res.headers.get('x-goog-iap-generated-response'))
          ) {
            await purgePathAcrossShellCaches(url.pathname);
            return res;
          }
        } catch {
          // Offline fallback below
        }
        const cached = await matchShellOrPrevious(url.pathname);
        if (cached) {
          const headers = new Headers(cached.headers);
          headers.set('X-OffgridPWA-SW-Cache', 'fallback');
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers,
          });
        }
        return new Response(JSON.stringify({ offline: true }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OffgridPWA-SW-Cache': 'offline-stub',
          },
        });
      })()
    );
    return;
  }

  // Never cache live Admin/Telemetry/RBAC/Backup API calls
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Navigation requests (/, /admin, /share-target): Network-first with cached App Shell fallback
  if (req.mode === 'navigate' && !url.pathname.startsWith('/api/')) {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        try {
          const fresh = await fetch(req, { credentials: 'same-origin', cache: 'no-cache' });
          if (isValidSameOriginResponse(fresh)) {
            await shellCache.put('/index.html', fresh.clone());
            await shellCache.put('/', fresh.clone());
            return fresh;
          }
          if (fresh && (fresh.type === 'opaqueredirect' || fresh.status < 500)) {
            return fresh;
          }
        } catch {
          // Offline — serve cached App Shell seamlessly
        }
        const cachedIndex =
          (await matchShellOrPrevious('/index.html')) || (await matchShellOrPrevious('/'));
        if (cachedIndex) return cachedIndex;
        return fetch(req, { credentials: 'same-origin' });
      })()
    );
    return;
  }

  // Static App Shell assets (/assets/*, /icons/*, /boot.js): Cache-first across 2-build history
  event.respondWith(
    (async () => {
      const cached = await matchShellOrPrevious(url.pathname);
      if (cached) return cached;

      const res = await fetch(req, { credentials: 'same-origin' });
      if (isCacheableAssetResponse(url.pathname, res)) {
        const shellCache = await caches.open(SHELL_CACHE);
        await shellCache.put(url.pathname, res.clone());
      }
      return res;
    })()
  );
});
