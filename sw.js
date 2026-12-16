/*
 * Service worker de la calculadora.
 *
 * Estrategia: primero la red (con un tiempo límite corto) y, si no hay
 * cobertura, la copia guardada. Cada respuesta buena renueva la copia, así
 * que una versión nueva publicada en GitHub Pages llega sola a la siguiente
 * apertura: ya no hace falta subir el nombre de la caché a mano.
 *
 * Si la app lleva tiempo abierta (iOS la deja en segundo plano), la página
 * pide «check-update» al volver a primer plano: el service worker descarga
 * los archivos, los compara con la copia y avisa si algo ha cambiado.
 */
const CACHE_NAME = "calculadora-ciclismo";
const NETWORK_TIMEOUT_MS = 3000;

const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./physics.js",
  "./storage.js",
  "./manifest.json",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
];

/** Archivos de código: si cambian, hay versión nueva. */
const CODE_ASSETS = ["./index.html", "./styles.css", "./app.js", "./physics.js", "./storage.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const network = fetch(request, { cache: "no-cache" }).then(async (fresh) => {
        if (fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      });
      // Si la red tarda, se responde con la copia pero la descarga sigue y renueva la caché.
      event.waitUntil(network.catch(() => {}));
      try {
        return await withTimeout(network, NETWORK_TIMEOUT_MS);
      } catch (error) {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === "navigate") {
          const fallback = await cache.match("./index.html");
          if (fallback) return fallback;
        }
        try {
          return await network;
        } catch {
          return Response.error();
        }
      }
    })(),
  );
});

async function checkForUpdate() {
  const cache = await caches.open(CACHE_NAME);
  let changed = false;
  for (const url of CODE_ASSETS) {
    try {
      const fresh = await fetch(url, { cache: "no-cache" });
      if (!fresh.ok) continue;
      const cached = await cache.match(url);
      const freshText = await fresh.clone().text();
      const cachedText = cached ? await cached.text() : null;
      if (freshText !== cachedText) {
        changed = true;
        await cache.put(url, fresh);
        if (url === "./index.html") await cache.put("./", new Response(freshText, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
      }
    } catch {
      return false; // Sin red: nada que comparar.
    }
  }
  return changed;
}

self.addEventListener("message", (event) => {
  if (event.data?.type !== "check-update") return;
  event.waitUntil(
    checkForUpdate().then((changed) => {
      if (changed) event.source?.postMessage({ type: "update-available" });
    }),
  );
});
