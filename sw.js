// Lets the app open without internet. Change VERSION whenever one of the CORE files changes.
const VERSION = 1, SHELL = 'lecture-shell-' + VERSION
const CORE = ['./', 'words.js', 'books.js', 'assets.json', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png']
addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => skipWaiting())))
addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('lecture-shell-') && k !== SHELL).map(k => caches.delete(k)))).then(() => clients.claim())))
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(registration.scope)) return
  e.respondWith((async () => await caches.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' && await caches.match('./')) || fetch(e.request))())
})
