// Web Push & notification click handler imported by Workbox generateSW.
self.addEventListener('push', (event) => {
  if (!event.data) return

  let payload = { title: 'Northstar Board', body: 'You have updates on your board.', icon: '/favicon.webp' }
  try {
    const parsed = event.data.json()
    if (parsed && typeof parsed === 'object') {
      payload = {
        title: typeof parsed.title === 'string' ? parsed.title : payload.title,
        body: typeof parsed.body === 'string' ? parsed.body : payload.body,
        icon: typeof parsed.icon === 'string' ? parsed.icon : payload.icon,
      }
    }
  } catch {
    const text = event.data.text()
    if (text) payload.body = text
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: payload.icon,
      badge: payload.icon,
      data: { url: '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetUrl = (event.notification.data && event.notification.data.url) || '/'

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          return client.focus()
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl)
      }
      return undefined
    }),
  )
})
