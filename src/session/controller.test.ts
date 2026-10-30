import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPcPanelSession, type PcPanelSession } from './controller'
import { resolveTableId } from '../domain/commands'
import { createOperation } from '../domain/operations'
import { utf8Bytes } from '../domain/validation'
import { createWriteGate } from '../storage/autosave'
import { JOURNAL_PREFIX, type StoragePort } from '../storage/journal'
import type { EventPort } from './protocol'

class Store implements StoragePort {
  values = new Map<string, unknown>()
  writes: { key: string; value: unknown; at: number }[] = []
  beforeSet?: (key: string, value: unknown) => Promise<void>
  async list() { return [...this.values].map(([key, value]) => ({ key, value: structuredClone(value) })) }
  async get(key: string) { return structuredClone(this.values.get(key)) }
  async set(key: string, value: unknown) {
    const copy = structuredClone(value)
    this.writes.push({ key, value: copy, at: Date.now() })
    await this.beforeSet?.(key, copy)
    this.values.set(key, copy)
  }
}
class Bus implements EventPort {
  listeners = new Set<(value: unknown) => void>()
  queued: unknown[] = []
  paused = false
  wrapped = false
  emit(value: unknown) {
    if (this.paused) this.queued.push(structuredClone(value))
    else this.deliver(value)
  }
  deliver(value: unknown) { for (const cb of [...this.listeners]) cb(this.wrapped ? { payload: structuredClone(value) } : structuredClone(value)) }
  subscribe(cb: (value: unknown) => void) { this.listeners.add(cb); return () => { this.listeners.delete(cb) } }
  drain() { this.paused = false; for (const value of this.queued.splice(0).reverse()) { this.deliver(value); this.deliver(value) } }
}
const sessions: PcPanelSession[] = []
let next = 0
const table = resolveTableId('room', 'panel')
function session(store: Store, events = new Bus(), actorId = `actor-${++next}`, tableId = table, editable = true) {
  const value = createPcPanelSession({ storage: store, events, actorId, tableId, editable, newId: () => `entity-${++next}`, now: Date.now, writeGate: createWriteGate() })
  sessions.push(value)
  return value
}
function active(s: PcPanelSession) { const value = s.getSnapshot().activeDataset; expect(value).not.toBeNull(); return value! }
function increment(s: PcPanelSession) { const d = active(s); return s.dispatch({ type: 'value.increment', pcId: d.pcs[0].id, fieldId: d.fields[0].id, delta: 1 }) }
function numeric(s: PcPanelSession) { const d = active(s); return d.pcs[0].values[d.fields[0].id] }
async function settleSave(s: PcPanelSession) { const promise = s.flush(); await vi.advanceTimersByTimeAsync(10000); return promise }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100000); next = 0 })
afterEach(() => { sessions.splice(0).forEach(s => s.dispose()); vi.useRealTimers() })

describe('shared session and durable journal', () => {
  // Protects independent increments and fields from whole-snapshot lost updates and duplicate delivery.
  it('merges independent sessions, reverse duplicate delivery, and actual stored reload', async () => {
    const store = new Store(), bus = new Bus()
    const a = session(store, bus, 'same-user-tab-a'), b = session(store, bus, 'same-user-tab-b')
    await Promise.all([a.ready, b.ready])
    expect(Object.keys(a.getSnapshot().library.datasets)).toHaveLength(1)
    bus.paused = true
    expect(increment(a).ok).toBe(true); expect(increment(b).ok).toBe(true)
    const d = active(a)
    a.dispatch({ type: 'pc.setText', pcId: d.pcs[0].id, field: 'pcName', value: '日本語の名前' })
    b.dispatch({ type: 'value.set', pcId: d.pcs[0].id, fieldId: d.fields[1].id, value: -12 })
    bus.drain()
    expect(numeric(a)).toBe(2); expect(active(a)).toEqual(active(b))
    expect(a.getSnapshot().status).not.toBe('saved')
    await settleSave(a); await settleSave(b)
    a.dispose(); b.dispose()
    const reload = session(store)
    await reload.ready
    expect(active(reload)).toEqual(active(a)); expect(reload.getSnapshot().status).toBe('saved')
  })
  // Protects received unsaved work when its original editor leaves before persistence.
  it('hydrates a late participant from live operations and lets that participant persist after departure', async () => {
    const store = new Store(), bus = new Bus(); bus.wrapped = true
    const author = session(store, bus); await author.ready
    increment(author)
    const survivor = session(store, bus); await survivor.ready
    expect(numeric(survivor)).toBe(1); author.dispose()
    expect((await settleSave(survivor)).ok).toBe(true)
    const reload = session(store); await reload.ready
    expect(numeric(reload)).toBe(1)
  })
  // Protects newer saved operations from a timed-out older set that completes after retry.
  it('seals an uncertain key and preserves both edits when the old write completes last', async () => {
    const store = new Store(), a = session(store); await a.ready
    let release!: () => void
    store.beforeSet = async () => new Promise<void>(resolve => { release = resolve })
    increment(a)
    const first = a.flush(); await vi.advanceTimersByTimeAsync(21000)
    expect((await first).ok).toBe(false); expect(a.getSnapshot().status).toBe('error')
    increment(a); store.beforeSet = undefined
    const retry = a.retrySave(); await vi.advanceTimersByTimeAsync(10000)
    expect((await retry).ok).toBe(true)
    expect(store.writes[0].key).not.toBe(store.writes[1].key)
    release(); await Promise.resolve(); await Promise.resolve()
    const reload = session(store); await reload.ready
    expect(numeric(reload)).toBe(2)
  })
  // Protects the current selection and unsaved edits when a switch flush fails.
  it('does not switch on failed save and rejects stale asynchronous UI completions', async () => {
    const store = new Store(), a = session(store); await a.ready
    const original = active(a).id
    const create = a.createNamedDataset('別データ'); await vi.advanceTimersByTimeAsync(10000); const created = await create
    expect(created.ok).toBe(true)
    const target = { tableId: table, datasetId: active(a).id }
    increment(a)
    store.beforeSet = async () => { throw Object.assign(new Error('quota'), { code: 'QUOTA_EXCEEDED' }) }
    const failed = a.activateDataset(original); await vi.advanceTimersByTimeAsync(10000)
    expect((await failed).ok).toBe(false); expect(active(a).id).toBe(target.datasetId)
    store.beforeSet = undefined
    const retry = a.retrySave(); await vi.advanceTimersByTimeAsync(10000); await retry
    const switched = a.activateDataset(original); await vi.advanceTimersByTimeAsync(10000); expect((await switched).ok).toBe(true)
    expect(a.dispatch({ type: 'dataset.rename', name: '遅れて完了' }, target).ok).toBe(false)
    expect(active(a).name).not.toBe('遅れて完了')
  })
  // Protects originals from copies opened at a different placement or room, even with identical names.
  it('copies foreign-table datasets with new identity and leaves original edits isolated', async () => {
    const store = new Store(), a = session(store); await a.ready
    increment(a)
    a.dispatch({ type: 'pawn.create', pawn: { id: 'original-pawn', pcId: active(a).pcs[0].id, position: [2, 1, 3], rotation: [0, 0, 0] } })
    await settleSave(a)
    const original = active(a)
    for (const otherTable of [resolveTableId('room', 'second-panel'), resolveTableId('other-room', 'panel')]) {
      const b = session(store, new Bus(), undefined, otherTable); await b.ready
      const result = b.activateDataset(original.id, [4, 0, -2]); await vi.advanceTimersByTimeAsync(10000); expect((await result).ok).toBe(true)
      expect(active(b).id).not.toBe(original.id); expect(active(b).homeTableId).toBe(otherTable)
      expect(active(b).pcs[0].id).not.toBe(original.pcs[0].id)
      expect(active(b).pawns[0].position).toEqual([6, 1, 1])
      increment(b); await settleSave(b)
    }
    await a.sync(); expect(numeric(a)).toBe(1)
  })
  // Protects corrupt saved records from silently becoming a new empty dataset or overwritten storage.
  it('blocks writes after malformed owned storage and ignores unrelated storage', async () => {
    const store = new Store()
    store.values.set('another-item', { arbitrary: true })
    store.values.set(`${JOURNAL_PREFIX}broken:0`, { bad: true })
    const a = session(store); expect((await a.ready).ok).toBe(false)
    expect(a.getSnapshot().activeDataset).toBeNull(); expect(a.getSnapshot().status).toBe('error')
    expect((await a.flush()).ok).toBe(false); expect((await a.createNamedDataset('x')).ok).toBe(false)
    expect(store.writes).toHaveLength(0); expect(store.values.get('another-item')).toEqual({ arbitrary: true })
  })
  // Protects guests from writing received changes while still allowing persisted and live viewing.
  it('keeps guests read-only and does not count live receipt as durable confirmation', async () => {
    const store = new Store(), bus = new Bus(), a = session(store, bus); await a.ready
    const guest = session(store, bus, 'guest', table, false); await guest.ready
    increment(a); expect(numeric(guest)).toBe(1)
    expect(increment(guest).ok).toBe(false); expect((await guest.flush()).ok).toBe(false)
    expect(store.writes).toHaveLength(0); expect(guest.getSnapshot().status).toBe('pending')
    await settleSave(a); await guest.sync(); expect(guest.getSnapshot().status).toBe('saved')
  })
  // Protects operations larger than an event or a segment from truncation and false persistence.
  it('fragments large live operations and splits byte-bounded journal records without lost text', async () => {
    const store = new Store(), bus = new Bus(), a = session(store, bus), b = session(store, bus)
    await Promise.all([a.ready, b.ready])
    const text = '日本語😀'.repeat(2500), pc = active(a).pcs[0].id
    expect(a.dispatch({ type: 'pc.setText', pcId: pc, field: 'pcName', value: text }).ok).toBe(true)
    expect(a.dispatch({ type: 'pc.setText', pcId: pc, field: 'plName', value: text }).ok).toBe(true)
    expect(active(b).pcs[0].pcName).toBe(text)
    await settleSave(a)
    expect(store.writes.length).toBeGreaterThan(1)
    for (const write of store.writes) {
      expect(new TextEncoder().encode(JSON.stringify(write.value)).length).toBeLessThanOrEqual(64 * 1024)
      expect(write.key).toMatch(/^[A-Za-z0-9_.\-:]{1,128}$/)
    }
    const reload = session(store); await reload.ready; expect(active(reload).pcs[0].plName).toBe(text)
    expect(a.dispatch({ type: 'pc.setText', pcId: pc, field: 'pcName', value: text.repeat(3) }).ok).toBe(false)
    expect(active(a).pcs[0].pcName).toBe(text)
  })
  // Protects write pacing across panels and retries from silently exceeding the per-user write budget.
  it('paces writes across a shared browser gate and retries rate-limit errors without claiming success', async () => {
    const store = new Store(), gate = createWriteGate()
    const options = { storage: store, editable: true, events: new Bus(), newId: () => `id-${++next}`, now: Date.now, writeGate: gate }
    const a = createPcPanelSession({ ...options, actorId: 'a', tableId: table })
    const b = createPcPanelSession({ ...options, actorId: 'b', tableId: resolveTableId('room', 'b') }); sessions.push(a, b)
    await Promise.all([a.ready, b.ready])
    let failed = false
    store.beforeSet = async () => { if (!failed) { failed = true; throw Object.assign(new Error('rate'), { code: 'RATE_LIMITED' }) } }
    const saves = Promise.all([a.flush(), b.flush()]); await vi.advanceTimersByTimeAsync(20000)
    expect((await saves).every(result => result.ok)).toBe(true)
    for (let i = 1; i < store.writes.length; i++) expect(store.writes[i].at - store.writes[i - 1].at).toBeGreaterThanOrEqual(3000)
    const reload = session(store); await reload.ready; expect(active(reload).id).toBe(active(a).id)
  })
  // Protects a late queued flush from overwriting a newer flush on the same append key.
  it('serializes every waiter when multiple flush callers arrive during a pending set', async () => {
    const store = new Store(), a = session(store); await a.ready
    const releases: (() => void)[] = []
    store.beforeSet = async () => { if (releases.length < 2) await new Promise<void>(resolve => releases.push(resolve)) }
    increment(a)
    const first = a.flush(); await vi.advanceTimersByTimeAsync(1)
    increment(a); const second = a.flush()
    increment(a); const third = a.flush()
    releases[0](); await vi.advanceTimersByTimeAsync(7000)
    expect(store.writes).toHaveLength(2)
    releases[1](); await vi.advanceTimersByTimeAsync(5000)
    expect((await Promise.all([first, second, third])).every(result => result.ok)).toBe(true)
    const reload = session(store); await reload.ready
    expect(numeric(reload)).toBe(3)
  })

  // Protects a good existing dataset from staying unsavable after a transient read failure recovers.
  it('recovers from a failed periodic read without losing edits or leaving autosave disabled', async () => {
    const store = new Store(), a = session(store); await a.ready; await settleSave(a)
    const list = store.list.bind(store)
    store.list = async () => { throw new Error('offline') }
    expect((await a.sync()).ok).toBe(false)
    store.list = list
    expect((await a.sync()).ok).toBe(true)
    expect(a.getSnapshot().status).toBe('saved')
    increment(a); await vi.advanceTimersByTimeAsync(5000)
    const reload = session(store); await reload.ready
    expect(numeric(reload)).toBe(1)
  })

  // Protects a rejected remote edit from being mistaken for successful application or losing prior data.
  it('surfaces a remote semantic rejection and preserves previous valid values', async () => {
    const store = new Store(), bus = new Bus(), a = session(store, bus); await a.ready
    await settleSave(a)
    const d = active(a)
    const op = { id: JSON.stringify(['remote', 1]), actorId: 'remote', sequence: 1, clock: 100, tableId: table, datasetId: d.id,
      command: { type: 'value.set', pcId: 'deleted-pc', fieldId: d.fields[0].id, value: 12 } }
    bus.deliver({ protocol: 'pc-panel.v1', type: 'operations', tableId: table, operations: [op] })
    expect(numeric(a)).toBe(0)
    expect(a.getSnapshot().error).not.toBeNull()
    expect(Object.keys(a.getSnapshot().library.rejectedOperations)).toContain(op.id)
  })

  // Protects near-capacity input from being shared locally but impossible to persist with its envelope.
  it('rejects an operation that fits by itself but cannot fit a complete journal segment', async () => {
    const store = new Store(), bus = new Bus(), a = session(store, bus, 'local'); await a.ready
    const d = active(a)
    const command = { type: 'pc.setText' as const, pcId: d.pcs[0].id, field: 'pcName' as const, value: '' }
    const base = createOperation({ actorId: 'local', sequence: 1, observedClock: 2, tableId: table, datasetId: d.id, command })
    command.value = 'x'.repeat(64 * 1024 - utf8Bytes(base) - 10)
    bus.paused = true
    expect(a.dispatch(command).ok).toBe(false)
    expect(active(a).pcs[0].pcName).toBe(''); expect(bus.queued).toHaveLength(0)
  })

  // Protects a concurrent read error from being hidden by an older save success.
  it('retains the reason for a blocked read even when an in-flight save succeeds', async () => {
    const store = new Store(), a = session(store); await a.ready
    let release!: () => void
    store.beforeSet = () => new Promise<void>(resolve => { release = resolve })
    increment(a); const saving = a.flush(); await vi.advanceTimersByTimeAsync(1)
    store.list = async () => { throw new Error('read disconnected') }
    expect((await a.sync()).ok).toBe(false)
    release(); await vi.advanceTimersByTimeAsync(1); await saving
    expect(a.getSnapshot().status).toBe('error')
    expect(a.getSnapshot().error).not.toBeNull()
    expect((await a.flush()).ok).toBe(false)
  })

  // Protects corrupted storage from further queued writes after a read detects corruption mid-save.
  it('stops every remaining segment and flush waiter when corruption is detected during a write', async () => {
    const store = new Store(), a = session(store); await a.ready
    const pcId = active(a).pcs[0].id
    a.dispatch({ type: 'pc.setText', pcId, field: 'pcName', value: '日'.repeat(12000) })
    a.dispatch({ type: 'pc.setText', pcId, field: 'plName', value: '本'.repeat(12000) })
    let release!: () => void
    store.beforeSet = async () => { if (store.writes.length === 1) await new Promise<void>(resolve => { release = resolve }) }
    const first = a.flush(); await vi.advanceTimersByTimeAsync(1)
    increment(a); const waiting = a.flush()
    store.values.set(`${JOURNAL_PREFIX}broken:0`, { bad: true })
    expect((await a.sync()).ok).toBe(false)
    release(); await vi.advanceTimersByTimeAsync(10000)
    expect((await first).ok).toBe(false); expect((await waiting).ok).toBe(false)
    expect(store.writes).toHaveLength(1)
    expect(a.getSnapshot().error).not.toBeNull()
  })

  // Protects the write lock when a subscriber requests a second flush during the saving notification.
  it('owns the save queue before notifying subscribers', async () => {
    const store = new Store(), a = session(store); await a.ready
    let release!: () => void
    store.beforeSet = async () => { if (store.writes.length === 1) await new Promise<void>(resolve => { release = resolve }) }
    let requested = false
    let nested!: ReturnType<PcPanelSession['flush']>
    a.subscribe(() => {
      if (!requested && a.getSnapshot().status === 'saving') {
        requested = true; increment(a); nested = a.flush()
      }
    })
    increment(a); const first = a.flush(); await vi.advanceTimersByTimeAsync(7000)
    expect(store.writes).toHaveLength(1)
    release(); await vi.advanceTimersByTimeAsync(5000)
    expect((await first).ok).toBe(true); expect((await nested).ok).toBe(true)
    const reload = session(store); await reload.ready; expect(numeric(reload)).toBe(2)
  })

})
