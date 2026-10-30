import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useInstanceEventContext, useItem, useUsers, useWorldStorage } from '@xrift/world-components'
import { resolveTableId } from '../domain/commands'
import { createPcPanelSession, emptySnapshot, type PcPanelSession, type SessionResult, type SessionSnapshot } from './controller'
import { instanceIdFromPath, type EventPort } from './protocol'

const newId = () => crypto.randomUUID()
const unavailable = (): SessionResult<never> => ({ ok: false, error: '卓の接続を確認できません。部屋を開いてから操作してください' })

/** All external subscriptions, timers and storage writes begin inside effects, never during render. */
export function usePcPanelSession(): { session: PcPanelSession; state: SessionSnapshot } {
  const { id: placementId } = useItem()
  const { localUser } = useUsers()
  const storageContext = useWorldStorage()
  const eventContext = useInstanceEventContext()
  const instanceId = typeof window === 'undefined' ? null : instanceIdFromPath(window.location.pathname)
  const tableId = instanceId && placementId ? resolveTableId(instanceId, placementId) : null
  const editable = Boolean(localUser && !localUser.isGuest)
  const latest = useRef({ storageContext, eventContext })
  latest.current = { storageContext, eventContext }
  const eventName = 'pc-panel.v1.events'
  const bridge = useMemo(() => {
    const callbacks = new Set<(value: unknown) => void>()
    const events: EventPort = {
      emit: value => latest.current.eventContext.emit(eventName, value),
      subscribe: listener => { callbacks.add(listener); return () => { callbacks.delete(listener) } },
    }
    return { events, callbacks }
  }, [])
  // A side-effect-free facade gives consumers a stable reference across SDK context rerenders.
  const shell = useMemo(() => {
    let delegate: PcPanelSession | null = null
    let snapshot = emptySnapshot(tableId ?? '', editable, tableId ? null : '部屋のIDを確認できません。/instance/<id> の部屋で開いてください')
    const callbacks = new Set<() => void>()
    const session: PcPanelSession = {
      get ready() { return delegate?.ready ?? Promise.resolve(unavailable()) },
      getSnapshot: () => delegate?.getSnapshot() ?? snapshot,
      subscribe: listener => { callbacks.add(listener); return () => { callbacks.delete(listener) } },
      dispatch: (command, target) => delegate?.dispatch(command, target) ?? unavailable(),
      activateDataset: (id, offset) => delegate?.activateDataset(id, offset) ?? Promise.resolve(unavailable()),
      createNamedDataset: name => delegate?.createNamedDataset(name) ?? Promise.resolve(unavailable()),
      duplicateDataset: (id, name, offset) => delegate?.duplicateDataset(id, name, offset) ?? Promise.resolve(unavailable()),
      flush: () => delegate?.flush() ?? Promise.resolve(unavailable()),
      retrySave: () => delegate?.retrySave() ?? Promise.resolve(unavailable()),
      sync: () => delegate?.sync() ?? Promise.resolve(unavailable()),
      dispose: () => delegate?.dispose(),
    }
    return { session, notify: () => callbacks.forEach(callback => callback()), attach(next: PcPanelSession | null) {
      if (delegate) snapshot = delegate.getSnapshot()
      delegate = next
    } }
  }, [tableId, editable, localUser?.id])
  useEffect(() => eventContext.subscribe(eventName, value => bridge.callbacks.forEach(callback => callback(value))), [eventContext.subscribe, bridge])
  useEffect(() => {
    if (!tableId) return
    const session = createPcPanelSession({
      tableId, actorId: newId(), editable, newId, now: Date.now, events: bridge.events,
      storage: {
        list: () => latest.current.storageContext.shared.list(),
        get: key => latest.current.storageContext.shared.get(key),
        set: (key, value) => latest.current.storageContext.shared.set(key, value),
      },
    })
    shell.attach(session)
    const unsubscribe = session.subscribe(shell.notify)
    shell.notify()
    const reconnect = () => { void session.sync() }
    const visible = () => { if (document.visibilityState === 'visible') reconnect() }
    window.addEventListener('online', reconnect)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('online', reconnect); document.removeEventListener('visibilitychange', visible)
      unsubscribe(); session.dispose(); shell.attach(null)
    }
  }, [shell, tableId, editable, bridge])
  // Participant arrival and SDK reconnects also solicit in-room unsaved operations.
  useEffect(() => eventContext.subscribe('user-joined', () => { void shell.session.sync() }), [eventContext.subscribe, shell])
  const state = useSyncExternalStore(shell.session.subscribe, shell.session.getSnapshot, shell.session.getSnapshot)
  return { session: shell.session, state }
}
