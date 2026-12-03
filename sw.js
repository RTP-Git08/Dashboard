// Daily Digest service worker: shows the notifications the engine sends (morning edition, new Questions on Notice)
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Daily Dashboard", {
    body: d.body || "", icon: "/img/icon-180.png", badge: "/img/icon-32.png",
    tag: d.tag || undefined, renotify: !!d.tag, data: { url: d.url || "/" }
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin);
  e.waitUntil((async () => {
    if (target.origin === self.location.origin) {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) {
        if (new URL(c.url).origin !== self.location.origin) continue;
        try { if ("navigate" in c) await c.navigate(target.href); } catch (err) { }
        return c.focus();
      }
    }
    return self.clients.openWindow(target.href);
  })());
});
