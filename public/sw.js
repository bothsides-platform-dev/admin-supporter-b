import { appPath } from './app-path.js';
import { shareStore } from './share-store.js';

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) =>
  event.waitUntil(
    (async () => {
      let data;
      try {
        data = event.data?.json();
      } catch {
        return;
      }
      if (!data?.user || !data.workspace || !['inbox', 'engagement', 'posts'].includes(data.view))
        return;
      try {
        const r = await fetch(appPath('/api/session'), { cache: 'no-store', credentials: 'same-origin' });
        const session = await r.json();
        const membership = session.workspaces?.find((w) => w.id === data.workspace);
        if (
          session.user?.id !== data.user ||
          !membership ||
          (data.view === 'engagement' && membership.role === 'client')
        )
          return;
        await self.registration.showNotification(String(data.title), {
          body: String(data.body),
          tag: String(data.tag),
          icon: appPath('/icon-192.png'),
          data: {
            path: appPath('/?notificationWorkspace=') + encodeURIComponent(data.workspace) + '#' + data.view,
          },
        });
      } catch {
        await self.registration.showNotification('워크스페이스 알림', {
          icon: appPath('/icon-192.png'),
          data: { path: appPath('/') },
        });
      }
    })(),
  ),
);
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.path || appPath('/'), self.location.origin);
  if (target.origin === self.location.origin) event.waitUntil(self.clients.openWindow(target.href));
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'POST' ||
    url.origin !== self.location.origin ||
    url.pathname !== appPath('/share-target')
  )
    return;
  event.respondWith(
    (async () => {
      const form = await event.request.formData(),
        key = crypto.randomUUID();
      await shareStore('put', key, {
        title: String(form.get('title') || ''),
        text: String(form.get('text') || ''),
        url: String(form.get('url') || ''),
        files: form.getAll('media').filter((f) => typeof f !== 'string'),
      });
      return Response.redirect(url.origin + appPath('/#share/') + key, 303);
    })(),
  );
});
