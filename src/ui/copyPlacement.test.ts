import { expect, it } from 'vitest'
import { copyOffset } from '../pawns/placement'
import { createPcPanelSession, type PcPanelSession } from '../session/controller'
import type { Dataset, Vec3 } from '../domain/types'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
function setup() {
  const records = new Map<string, unknown>(), sessions: PcPanelSession[] = []
  let count = 0, beforeSet: (() => Promise<void>) | undefined
  const storage = { list: async () => [...records].map(([key, value]) => ({ key, value: structuredClone(value) })), get: async (key: string) => structuredClone(records.get(key)), set: async (key: string, value: unknown) => { await beforeSet?.(); records.set(key, structuredClone(value)) } }
  const session = (tableId: string) => {
    const current = createPcPanelSession({ tableId, actorId: `actor-${++count}`, editable: true, storage, events: { emit: () => {}, subscribe: () => () => {} }, newId: () => `id-${++count}`, now: Date.now, writeGate: { acquire: async () => {} } })
    sessions.push(current); return current
  }
  return { session, setBeforeSet: (callback?: () => Promise<void>) => { beforeSet = callback }, dispose: () => sessions.forEach(session => session.dispose()) }
}
function addPawn(session: PcPanelSession, id: string, position: Vec3) {
  const dataset = session.getSnapshot().activeDataset!
  expect(session.dispatch({ type: 'pawn.create', pawn: { id, pcId: dataset.pcs[0].id, position, rotation: [0, 0, 0] } }).ok).toBe(true)
}

// Prevent stale dialog-time translations from permanently copying the latest source pawns far from the viewer.
it('resolves duplicate placement from the actual source after name input and the flush boundary, then persists that placement', async () => {
  const fixture = setup(), session = fixture.session('table-a')
  try {
    await session.ready; addPawn(session, 'source-pawn', [0, 0, 0])
    const sourceId = session.getSnapshot().activeDataset!.id
    let destination: Vec3 = [2, 0, 0]
    const placement = (source: Dataset) => copyOffset(source.pawns, destination)
    // Equivalent to moving while the actual standard name dialog remains open.
    expect(session.dispatch({ type: 'pawn.move', pawnId: 'source-pawn', position: [100, 0, 0], rotation: [0, 0, 0] }).ok).toBe(true)
    const entered = deferred(), release = deferred()
    fixture.setBeforeSet(async () => { entered.resolve(); await release.promise })
    const copying = session.duplicateDataset(sourceId, '別名で保存', placement)
    await entered.promise
    // Viewer and source may move again while flush is waiting; resolve both at actual copy time.
    destination = [4, 0, 0]
    expect(session.dispatch({ type: 'pawn.move', pawnId: 'source-pawn', position: [200, 0, 0], rotation: [0, 0, 0] }).ok).toBe(true)
    release.resolve(); expect((await copying).ok).toBe(true)
    const copied = session.getSnapshot().activeDataset!
    expect(copied.pawns[0].position).toEqual(destination)
    expect(session.getSnapshot().library.datasets[sourceId].pawns[0].position).toEqual([200, 0, 0])
    fixture.setBeforeSet(); expect((await session.flush()).ok).toBe(true)
    const reloaded = fixture.session('table-a'); await reloaded.ready
    expect(reloaded.getSnapshot().activeDataset!.pawns[0].position).toEqual(destination)
  } finally { fixture.dispose() }
})

// Prevent foreign-table restoration from persisting a stale translation when the source changes during destination flush.
it('resolves foreign restore against the refreshed source and current obstacles after flush', async () => {
  const fixture = setup(), source = fixture.session('foreign-table')
  try {
    await source.ready; addPawn(source, 'foreign-pawn', [0, 0, 0]); await source.flush()
    const sourceId = source.getSnapshot().activeDataset!.id
    const destination = fixture.session('destination-table'); await destination.ready
    const entered = deferred(), release = deferred()
    fixture.setBeforeSet(async () => { entered.resolve(); await release.promise })
    let obstacles: { position: Vec3 }[] = []
    const placement = (latest: Dataset) => copyOffset(latest.pawns, [2, 0, 0], obstacles)
    const opening = destination.activateDataset(sourceId, placement)
    await entered.promise
    fixture.setBeforeSet()
    expect(source.dispatch({ type: 'pawn.move', pawnId: 'foreign-pawn', position: [100, 0, 0], rotation: [0, 0, 0] }).ok).toBe(true)
    await source.flush(); expect((await destination.sync()).ok).toBe(true)
    obstacles = [{ position: [2, 0, 0] }]
    release.resolve(); expect((await opening).ok).toBe(true)
    const copied = destination.getSnapshot().activeDataset!
    expect(copied.homeTableId).toBe('destination-table')
    expect(copied.pawns[0].position[0]).toBeGreaterThan(2)
    expect(copied.pawns[0].position[0]).toBeLessThan(3)
    expect(destination.getSnapshot().library.datasets[sourceId].pawns[0].position).toEqual([100, 0, 0])
    expect((await destination.flush()).ok).toBe(true)
    const reloaded = fixture.session('destination-table'); await reloaded.ready
    expect(reloaded.getSnapshot().activeDataset!.pawns).toEqual(copied.pawns)
  } finally { fixture.dispose() }
})
