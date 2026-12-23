// Shows an alert when something new happens in Iris. The push itself is empty: this asks
// Iris what is new with the signed-in session, so nothing private passes through anyone else.
// It never stores pages or answers.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function newest() {
  try {
    const reply = await fetch("/api/notifications", { headers: { "X-Iris": "1" }, cache: "no-store" });
    const item = reply.ok && (await reply.json()).items.find((entry) => !entry.read);
    if (item) return { title: item.title, body: item.body, page: item.link || "Notifications", tag: item.id };
  } catch { /* Offline or signed out. */ }
  return { title: "Something new in Iris", body: "Open Iris to see it.", page: "Notifications", tag: "iris" };
}

self.addEventListener("push", (event) => event.waitUntil(newest().then(({ title, body, page, tag }) =>
  self.registration.showNotification(title, { body, tag, icon: "/icon-192.png", badge: "/icon-192.png", data: page }))));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const address = "/#/" + String(event.notification.data).toLowerCase();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((windows) => {
    // An exam keeps its own page open, so bring that window forward without moving it.
    const open = windows[0];
    return open ? open.focus() : self.clients.openWindow(address);
  }));
});
