// Service worker: shows space notifications and focuses the space on click.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Agent Space", body: event.data?.text() ?? "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? "Agent Space", {
      body: data.body ?? "",
      tag: data.tag,
      renotify: Boolean(data.tag),
      icon: "/icon.svg",
      badge: "/icon.svg",
      // A photo's thumbnail (same-origin, sent with the session cookie). Browsers without image support ignore it.
      ...(data.image ? { image: new URL(data.image, self.location.origin).href } : {}),
      data: { url: data.url ?? "/spaces" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/spaces", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((w) => w.url === url);
      if (existing) return existing.focus();
      return self.clients.openWindow(url);
    })(),
  );
});
