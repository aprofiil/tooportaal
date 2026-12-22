/* A-Profiil tööportaal: offline helper.
   Always tries the network first, so staff get every update straight away.
   The saved copy is only used when there is no connection.
   Data from Supabase is never stored here. */
const CACHE = "tooportaal-v16";
const SHELL = ["./", "index.html", "styles.css", "app.js", "config.js", "vendor/supabase.js",
  "manifest.webmanifest", "assets/logo-white.png", "assets/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const OFFLINE = `<!DOCTYPE html><html lang="et"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Ühendus puudub</title>
<style>body{font-family:Lato,Arial,sans-serif;background:#292727;color:#fff;display:flex;min-height:100vh;
align-items:center;justify-content:center;text-align:center;padding:24px;margin:0}
button{margin-top:18px;background:#c8141b;color:#fff;border:0;border-radius:8px;padding:12px 22px;font:inherit;font-weight:700}</style>
</head><body><div><h1>Ühendus puudub</h1><p>Tööportaal vajab internetti. Kontrolli ühendust ja proovi uuesti.</p>
<button onclick="location.reload()">Proovi uuesti</button></div></body></html>`;

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return; // Supabase, fonts: straight to the network
  e.respondWith(
    // "no-cache" asks the server whether the file changed, so a new version shows up at once.
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        if (req.mode === "navigate") {
          const shell = await caches.match("index.html");
          return shell || new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        }
        return Response.error();
      })
  );
});

/* Phone notifications */
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: "Tööportaal", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Tööportaal", {
    body: d.body || "",
    tag: d.tag || undefined,
    icon: "assets/icon-192.png",
    badge: "assets/icon-192.png",
    lang: "et",
    data: { url: new URL(d.url || "./", self.registration.scope).href },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); return w.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
