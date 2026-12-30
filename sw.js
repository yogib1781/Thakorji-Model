// The app's offline helper (a "service worker").
// It keeps copies of every file the app needs, so the installed app still opens with no internet.
// Our own files: always try the internet first (so you get the newest version), and use the saved copy if offline.
// Library files from the CDN never change (their address includes the version), so the saved copy is used first.
const VERSION = 'v10';
const SHELL = `thakorji-shell-${VERSION}`;
const FIREBASE_LIB = 'https://www.gstatic.com/firebasejs/'; // the online-saving library, kept after its first use
const LIBS = 'thakorji-libs-v1';

const SHELL_FILES = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/main.js', './js/model.js', './js/viewport.js', './js/editor.js', './js/shapes.js', './js/csg.js',
  './js/printers.js', './js/slice-ui.js', './js/slicer-worker.js', './js/sun.js',
  './js/imagetrace.js', './js/meshstore.js', './js/ai.js', './js/ai-ui.js',
  './js/online-config.js', './js/cloud.js', './js/online-ui.js', './js/linkpage.js', './js/library.js', './js/home.js',
  './js/sculpt.js', './js/cutout.js', './js/carve.js', './js/photos.js', './js/phototalk.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-32.png',
];
const CDN = 'https://cdn.jsdelivr.net/npm/';
const LIB_FILES = [
  'three@0.187.0/build/three.module.js', 'three@0.187.0/build/three.core.js',
  'three@0.187.0/examples/jsm/controls/OrbitControls.js', 'three@0.187.0/examples/jsm/geometries/RoundedBoxGeometry.js',
  'three@0.187.0/examples/jsm/geometries/TextGeometry.js', 'three@0.187.0/examples/jsm/loaders/FontLoader.js',
  'three@0.187.0/examples/jsm/lines/LineSegmentsGeometry.js', 'three@0.187.0/examples/jsm/lines/LineSegments2.js',
  'three@0.187.0/examples/jsm/lines/LineMaterial.js', 'three@0.170.0/examples/fonts/helvetiker_bold.typeface.json',
  'three-mesh-bvh@0.10.1/build/index.module.js', 'three-bvh-csg@0.0.19/build/index.module.js',
  'clipper-lib@6.4.2/+esm',
].map(f => CDN + f);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' })));
    // Libraries: save what we can now; anything missed is saved the first time it's used.
    const libs = await caches.open(LIBS);
    await Promise.allSettled(LIB_FILES.map(async u => { if (!(await libs.match(u))) await libs.add(u); }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('thakorji-') && key !== SHELL && key !== LIBS) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) event.respondWith(ownFile(req, url));
  else if (req.url.startsWith(CDN) || req.url.startsWith(FIREBASE_LIB)) event.respondWith(libraryFile(req));
  // Anything else (like the town search) goes straight to the internet.
});

async function ownFile(req, url) {
  const cache = await caches.open(SHELL);
  try {
    const res = await withTimeout(fetch(req, { cache: 'no-cache' }), 6000);
    if (res.ok && url.search === '') cache.put(req, res.clone());
    return res;
  } catch {
    const saved = await cache.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
    if (saved) return saved;
    return new Response('Offline, and this file was not saved yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

async function libraryFile(req) {
  const cache = await caches.open(LIBS);
  const saved = await cache.match(req.url);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok) cache.put(req.url, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}
