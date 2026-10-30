// @vitest-environment jsdom
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InstanceEventProvider, ItemProvider, UsersProvider, WorldStorageProvider, createDefaultWorldStorageImplementation, type InstanceEventContextValue } from '@xrift/world-components'
import { usePcPanelSession } from './usePcPanelSession'
import type { SessionSnapshot } from './controller'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const roots: Root[] = []
let current!: ReturnType<typeof usePcPanelSession>
const Probe = () => { current = usePcPanelSession(); return h('span', {}, current.state.status) }
const movement = { position: { x: 0, y: 0, z: 0 }, direction: { x: 0, z: 0 }, horizontalSpeed: 0, verticalSpeed: 0, rotation: { yaw: 0, pitch: 0 }, isGrounded: true, isJumping: false }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100000); window.history.replaceState({}, '', '/instance/test-room') })
afterEach(() => { act(() => roots.splice(0).forEach(root => root.unmount())); vi.useRealTimers() })

// Protects StrictMode replay and provider rerenders from creating extra data, leaking subscriptions or dropping edits.
it('uses real SDK providers, survives StrictMode and provider replacement, then unsubscribes', async () => {
  const storage = createDefaultWorldStorageImplementation()
  const callbacks = new Map<string, Set<(data: unknown) => void>>()
  const events: InstanceEventContextValue = {
    emit: (name, data) => callbacks.get(name)?.forEach(callback => callback({ payload: data })),
    subscribe: (name, callback) => {
      if (!callbacks.has(name)) callbacks.set(name, new Set())
      callbacks.get(name)!.add(callback)
      return () => { callbacks.get(name)!.delete(callback) }
    },
  }
  const user = { id: 'user', displayName: '利用者', avatarUrl: null, isGuest: false }
  const app = () => h(StrictMode, {}, h(ItemProvider, { id: 'placement', children:
    h(WorldStorageProvider, { value: { ...storage }, children:
      h(InstanceEventProvider, { value: { ...events }, children:
        h(UsersProvider, { implementation: { localUser: { ...user }, remoteUsers: [], getMovement: () => undefined, getLocalMovement: () => movement }, children: h(Probe) }) }) }) }))
  const root = createRoot(document.createElement('div')); roots.push(root)
  await act(async () => { root.render(app()) })
  const session = current.session
  expect(Object.keys(current.state.library.datasets)).toHaveLength(1)
  const id = current.state.activeDataset!.id
  await act(async () => { root.render(app()) })
  expect(current.session).toBe(session)
  act(() => { current.session.dispatch({ type: 'dataset.rename', name: '未保存の変更' }) })
  expect(current.state.activeDataset?.name).toBe('未保存の変更')
  let saved!: Awaited<ReturnType<typeof session.flush>>
  await act(async () => { const saving = session.flush(); await vi.advanceTimersByTimeAsync(5000); saved = await saving })
  expect(saved.ok).toBe(true)
  const state: SessionSnapshot = current.state
  act(() => root.unmount()); roots.pop()
  expect([...callbacks.values()].every(set => set.size === 0)).toBe(true)
  expect(session.dispatch({ type: 'dataset.rename', name: 'unmounted' }).ok).toBe(false)
  const second = createRoot(document.createElement('div')); roots.push(second)
  await act(async () => second.render(app()))
  expect(current.state.activeDataset?.id).toBe(id)
  expect(current.state.activeDataset).toEqual(state.activeDataset)
})

// Protects unknown URL context from writing every placement into a shared fallback room.
it('does not create or write data when the room identity is missing', async () => {
  window.history.replaceState({}, '', '/preview')
  const storage = createDefaultWorldStorageImplementation(), set = vi.spyOn(storage.shared, 'set')
  const root = createRoot(document.createElement('div')); roots.push(root)
  const user = { id: 'user', displayName: '利用者', avatarUrl: null, isGuest: false }
  await act(async () => root.render(h(ItemProvider, { id: 'panel', children:
    h(WorldStorageProvider, { value: storage, children:
      h(InstanceEventProvider, { value: { emit: () => {}, subscribe: () => () => {} }, children:
        h(UsersProvider, { implementation: { localUser: user, remoteUsers: [], getMovement: () => undefined, getLocalMovement: () => movement }, children: h(Probe) }) }) }) })))
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(current.state.status).toBe('error'); expect(current.state.activeDataset).toBeNull()
  expect((await current.session.createNamedDataset('x')).ok).toBe(false); expect(set).not.toHaveBeenCalled()
})
