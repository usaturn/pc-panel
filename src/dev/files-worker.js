// Development-only byte resolver. This source is never imported by the production Item.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/__pc_panel_files/')) return
  event.respondWith(new Promise((resolve, reject) => {
    const request = indexedDB.open('pc-panel-dev-files', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('files', 'readonly')
      const read = tx.objectStore('files').get(url.pathname.slice('/__pc_panel_files/'.length))
      read.onsuccess = () => resolve(read.result?.blob ? new Response(read.result.blob, { headers: { 'Content-Type': read.result.blob.type, 'Cache-Control': 'no-store' } }) : new Response('Image not found', { status: 404 }))
      read.onerror = () => reject(read.error)
      tx.oncomplete = () => db.close()
    }
  }))
})
