// Service worker : permet d'ouvrir l'appli sans réseau.
// Les données des recettes sont mises en cache séparément par Firestore.
// Change VERSION à chaque mise à jour importante pour forcer le rafraîchissement.
// Courses est publiée sur le même domaine : on ne supprime que nos propres caches (préfixe « recettes- »).
const VERSION = "v1";
const CACHE = `recettes-${VERSION}`;
const SDK = "https://www.gstatic.com/firebasejs/";
const ASSETS = [
  "./", "index.html", "css/style.css", "js/app.js", "js/firebase-config.js",
  "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("recettes-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // SDK Firebase : URL versionnée, donc cache d'abord.
  if (req.url.startsWith(SDK)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      }))
    );
    return;
  }

  // Fichiers de l'appli : réseau d'abord (pour avoir la dernière version), cache si hors ligne.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match("index.html")))
    );
  }
});
