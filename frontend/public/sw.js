// Retire the legacy cache, which also stored private API responses.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil((async () => {
  await caches.delete('iris-v1')
  await self.clients.claim()
  await self.registration.unregister()
})()))
