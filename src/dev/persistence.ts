import { WorldStorageError, type SharedWorldStorage, type SharedFileContextValue, type SharedFileInfo } from '@xrift/world-components'

if (location.pathname === '/') history.replaceState(null, '', `/instance/dev-room${location.search}`)
export const query = new URLSearchParams(location.search)
export const world = query.get('world') ?? 'local-world'
const prefix = `pc-panel-dev:${world}:`
const unsupported = async (): Promise<never> => { throw new Error('この開発ハーネスでは未対応のSDK操作です') }
async function records<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, finish: (value: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('pc-panel-dev-storage', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('records')
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('records', mode)
      let result: T
      tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error('保存処理が中断されました'))
      work(tx.objectStore('records'), value => { result = value })
    })
  } finally { db.close() }
}
export const storage: SharedWorldStorage = {
  async list() {
    return records('readonly', (store, finish) => {
      const entries: { key: string; value: unknown }[] = []
      const cursor = store.openCursor()
      cursor.onsuccess = () => { const row = cursor.result; if (!row) { finish(entries); return }; if (String(row.key).startsWith(prefix)) entries.push({ key: String(row.key).slice(prefix.length), value: JSON.parse(row.value as string) as unknown }); row.continue() }
    })
  },
  async get(key) { return records('readonly', (store, finish) => { const get = store.get(prefix + key); get.onsuccess = () => finish(get.result === undefined ? undefined : JSON.parse(get.result as string) as unknown) }) },
  async set(key, value) {
    if (query.get('guest') === '1') throw new WorldStorageError('UNAUTHORIZED', 'ゲストは保存できません')
    const text = JSON.stringify(value)
    if (new TextEncoder().encode(text).length > 100 * 1024) throw new WorldStorageError('ENTRY_TOO_LARGE', '1件の保存容量を超えました')
    await records<void>('readwrite', (store, finish) => { store.put(text, prefix + key); finish(undefined) })
    // A completed transaction is visible to other tabs before the saved event is sent.
    const saved = await storage.get(key)
    if (JSON.stringify(saved) !== text) throw new Error('保存したJSONを確認できません')
  },
  increment: unsupported, delete: unsupported,
}
export function openFiles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pc-panel-dev-files', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
export async function prepareFiles() {
  await navigator.serviceWorker.register('/src/dev/files-worker.js', { scope: '/' })
  await navigator.serviceWorker.ready
  if (!navigator.serviceWorker.controller) await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }))
}
export const files: SharedFileContextValue = {
  async uploadSharedFile(file, progress, options) {
    if (query.get('guest') === '1') throw new Error('ゲストは画像を登録できません')
    const id = crypto.randomUUID()
    const info: SharedFileInfo = { id, fileName: file.name, contentType: file.type, fileSize: file.size, publicUrl: `${location.origin}/__pc_panel_files/${id}`, locked: false, description: options?.description ?? null, metadata: options?.metadata ?? null, createdAt: new Date().toISOString() }
    progress?.(10)
    const db = await openFiles()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite')
        tx.objectStore('files').put({ blob: file, info }, id)
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error('画像の保存が中断されました'))
      })
    } finally { db.close() }
    // Confirm the actual URL and bytes the production texture loader will fetch.
    const response = await fetch(info.publicUrl)
    if (!response.ok || (await response.blob()).size !== file.size) throw new Error('保存した画像を読み出せません')
    progress?.(100)
    return info
  },
  getSharedFiles: unsupported, setSharedFileLock: unsupported, updateSharedFile: unsupported, deleteSharedFile: unsupported,
}
