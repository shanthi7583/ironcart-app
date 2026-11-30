// Deliberately minimal.
//
// Chrome will not offer to install a site that has no service worker with a fetch
// handler, and that offer is the only way a customer gets PressGo onto their home
// screen without an app store. This exists to satisfy that, and to do nothing else.
//
// It caches nothing on purpose. A service worker that caches is a service worker that
// can serve a stale copy of the app forever, and a shop whose prices and catalogue are
// edited from a database cannot afford a customer stuck on last month's version because
// their phone kept its own. Every request goes to the network exactly as it would
// without this file; the handler below observes and never intercepts.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// No respondWith: the request proceeds untouched. Present so the app is installable.
self.addEventListener('fetch', () => {});
