import { describe, expect, it } from 'vitest'
import { copyDataset, createDataset, makeSortCommand, parseIntegerInput, resolveTableId } from './commands'
import { createOperation, mergeOperations } from './operations'
import { reduceOperations } from './reduce'
import type { Command, Dataset, Operation } from './types'

let serial = 0
const newId = () => `id-${++serial}`
function fixture(): Dataset {
  return {
    id: 'dataset', name: '卓一', homeTableId: 'table', deleted: false,
    fields: [{ id: 'speed', label: '速さ' }, { id: 'health', label: '体力' }],
    pcs: [
      { id: 'alice', plName: 'A', pcName: '甲', image: { fileId: 'image-a', url: 'https://example.org/a.png' }, values: { speed: 1, health: -3 } },
      { id: 'bob', plName: 'B', pcName: '乙', image: null, values: { speed: 7, health: 8 } },
      { id: 'carol', plName: 'C', pcName: '丙', image: null, values: { speed: 7, health: 4 } },
    ],
    order: ['alice', 'carol', 'bob'],
    pawns: [{ id: 'pawn-a', pcId: 'alice', position: [1, 2, 3], rotation: [0, 0.5, 0] }],
  }
}
function op(command: Command, clock: number, actorId = 'actor', datasetId = 'dataset', tableId = 'table'): Operation {
  return { id: JSON.stringify([actorId, clock]), actorId, sequence: clock, clock, datasetId, tableId, command }
}
const create = () => op({ type: 'dataset.create', dataset: fixture() }, 1)
function active(ops: Operation[]) { return reduceOperations([create(), ...ops]).datasets.dataset }

describe('operation log', () => {
  // Without commutative replay, concurrent increments or duplicated delivery silently lose or double values.
  it('preserves concurrent increments, independent edits, and idempotence across delivery order', () => {
    const a = op({ type: 'value.increment', pcId: 'alice', fieldId: 'health', delta: 1 }, 2, 'a')
    const b = op({ type: 'value.increment', pcId: 'alice', fieldId: 'health', delta: 1 }, 2, 'b')
    const c = op({ type: 'pc.setText', pcId: 'bob', field: 'pcName', value: '変更' }, 3, 'c')
    const earlier = op({ type: 'value.set', pcId: 'bob', fieldId: 'speed', value: 3 }, 3, 'z')
    const d = createOperation({ actorId: 'd', sequence: 1, observedClock: 3, tableId: 'table', datasetId: 'dataset', command: { type: 'value.set', pcId: 'bob', fieldId: 'speed', value: 9 } })
    const e = createOperation({ actorId: 'e', sequence: 1, observedClock: 3, tableId: 'table', datasetId: 'dataset', command: { type: 'value.set', pcId: 'bob', fieldId: 'speed', value: 11 } })
    const initial = create()
    const log = [initial, a, b, c, earlier, d, e]
    const before = structuredClone(log)
    const expected = reduceOperations(log)
    expect(expected.datasets.dataset.pcs[0].values.health).toBe(-1)
    expect(expected.datasets.dataset.pcs[1].pcName).toBe('変更')
    expect(expected.datasets.dataset.pcs[1].values.speed).toBe(11)
    expect(reduceOperations([e, c, d, b, initial, earlier, a, a])).toEqual(expected)
    expect(log).toEqual(before)
    expect(reduceOperations(log)).toEqual(expected)
  })

  // If same-ID conflicts are treated as duplicates, an input operation silently disappears.
  it('rejects conflicting IDs and malformed batches without partially accepting input', () => {
    const a = create()
    const conflict = { ...a, command: { type: 'dataset.delete' } }
    expect(mergeOperations([a], [a, conflict]).ok).toBe(false)
    expect(mergeOperations([a], [op({ type: 'dataset.rename', name: 'ok' }, 2), { ...a, clock: '2' }]).ok).toBe(false)
    const merged = mergeOperations([a], [structuredClone(a)])
    expect(merged.ok && merged.operations).toEqual([a])
  })

  // If updates recreate deleted targets or reuse their IDs, late async input can resurrect discarded data.
  it('keeps PC, field, pawn and dataset tombstones across late updates and attempted reuse', () => {
    const source = fixture()
    const after = active([
      op({ type: 'pc.delete', pcId: 'alice' }, 2),
      op({ type: 'pc.setText', pcId: 'alice', field: 'pcName', value: 'late' }, 3),
      op({ type: 'pc.add', pc: source.pcs[0] }, 4),
      op({ type: 'pawn.create', pawn: source.pawns[0] }, 5),
      op({ type: 'field.delete', fieldId: 'health' }, 6),
      op({ type: 'field.add', field: source.fields[1] }, 7),
      op({ type: 'value.set', pcId: 'bob', fieldId: 'health', value: 99 }, 8),
    ])
    expect(after.pcs.map(pc => pc.id)).toEqual(['bob', 'carol'])
    expect(after.pawns).toEqual([])
    expect(after.fields.map(field => field.id)).toEqual(['speed'])
    expect(after.pcs[0].values).toEqual({ speed: 7 })
    const deleted = active([op({ type: 'dataset.delete' }, 2), op({ type: 'dataset.create', dataset: source }, 3)])
    expect(deleted.deleted).toBe(true)
  })

  // A pawn-only deletion must not silently remove the PC or its other pawns.
  it('deletes pawns independently and rejects edits from another table', () => {
    const source = fixture()
    const result = active([
      op({ type: 'pawn.create', pawn: { ...source.pawns[0], id: 'second' } }, 2),
      op({ type: 'pawn.delete', pawnId: 'pawn-a' }, 3),
      op({ type: 'pc.delete', pcId: 'alice' }, 4, 'other', 'dataset', 'other-table'),
    ])
    expect(result.pcs.find(pc => pc.id === 'alice')).toBeDefined()
    expect(result.pawns.map(pawn => pawn.id)).toEqual(['second'])
  })

  // Losing a concurrently added PC during order replay would hide persisted PC data.
  it('keeps added PCs when replaying an older sort and records overflow instead of rounding', () => {
    const state = reduceOperations([create(),
      op({ type: 'pc.add', pc: { id: 'd', plName: '', pcName: '', image: null, values: { speed: 0, health: 0 } } }, 2),
      op({ type: 'order.set', pcIds: ['bob', 'alice', 'carol'] }, 3),
      op({ type: 'value.set', pcId: 'alice', fieldId: 'health', value: Number.MAX_SAFE_INTEGER }, 4),
      op({ type: 'value.increment', pcId: 'alice', fieldId: 'health', delta: 1 }, 5),
    ])
    expect(state.datasets.dataset.order).toEqual(['bob', 'alice', 'carol', 'd'])
    expect(state.datasets.dataset.pcs[0].values.health).toBe(Number.MAX_SAFE_INTEGER)
    expect(Object.keys(state.rejectedOperations)).toContain(JSON.stringify(['actor', 5]))
  })
})

describe('dataset commands', () => {
  // Sorting by array index would detach the displayed image, stats or pawns from their PC.
  it('sorts stably by the first field without modifying ID relationships', () => {
    const source = fixture()
    const sort = makeSortCommand(source)
    const sorted = active([op(sort, 2)])
    expect(sorted.order).toEqual(['carol', 'bob', 'alice'])
    expect(sorted.pcs).toEqual(source.pcs)
    expect(sorted.pawns).toEqual(source.pawns)
    expect(source.order).toEqual(['alice', 'carol', 'bob'])
  })

  // Shared nested references or reused IDs would make editing a copied table silently mutate its source.
  it('copies all IDs and references while preserving relative pawn positions', () => {
    const source = fixture()
    const copied = copyDataset(source, 'copy', 'table-2', '複製', [10, 0, -2], newId)
    const oldIds = [source.id, ...source.fields.map(f => f.id), ...source.pcs.map(p => p.id), ...source.pawns.map(p => p.id)]
    const copiedIds = [copied.id, ...copied.fields.map(f => f.id), ...copied.pcs.map(p => p.id), ...copied.pawns.map(p => p.id)]
    expect(copiedIds.some(id => oldIds.includes(id))).toBe(false)
    expect(copied.pawns[0].pcId).toBe(copied.pcs[0].id)
    expect(copied.pawns[0].position).toEqual([11, 2, 1])
    expect(copied.pcs[0].values[copied.fields[1].id]).toBe(-3)
    copied.pcs[0].values[copied.fields[1].id] = 900
    copied.pcs[0].image!.url = 'changed'
    copied.pawns[0].position[0] = 99
    expect(source).toEqual(fixture())
  })

  // Parsing prefixes or coercing blanks to zero would silently save a different number than entered.
  it('accepts whole signed safe integers and rejects partial or unsafe input', () => {
    expect(parseIntegerInput(' -12 ')).toBe(-12)
    expect(parseIntegerInput('+4')).toBe(4)
    for (const text of ['', ' ', '1.2', '4x', '1e3', '0x10', '9007199254740993']) expect(parseIntegerInput(text)).toBeNull()
  })

  // Duplicate generated IDs would silently alias separate fields or PCs in the initial dataset.
  it('creates an initial PC whose values are keyed by independent field IDs', () => {
    const dataset = createDataset('initial', 'table', '卓', newId)
    expect(new Set([...dataset.fields.map(f => f.id), ...dataset.pcs.map(p => p.id)]).size).toBe(dataset.fields.length + dataset.pcs.length)
    expect(Object.keys(dataset.pcs[0].values)).toEqual(dataset.fields.map(f => f.id))
    expect(dataset.order).toEqual(dataset.pcs.map(p => p.id))
  })
})

// Inherited object properties must never become PC values or hide datasets/selections with unusual IDs.
it('treats external IDs as data even when they match prototype property names', () => {
  const dataset: Dataset = { id: '__proto__', name: '', homeTableId: 'constructor', fields: [{ id: 'constructor', label: '' }], pcs: [], order: [], pawns: [], deleted: false }
  const log = [
    op({ type: 'dataset.create', dataset }, 1, 'a', dataset.id, dataset.homeTableId),
    op({ type: 'pc.add', pc: { id: 'toString', plName: '', pcName: '', image: null, values: {} } }, 2, 'a', dataset.id, dataset.homeTableId),
    op({ type: 'value.increment', pcId: 'toString', fieldId: 'constructor', delta: 1 }, 3, 'a', dataset.id, dataset.homeTableId),
    op({ type: 'table.select' }, 4, 'a', dataset.id, dataset.homeTableId),
  ]
  const state = reduceOperations(log)
  expect(state.datasets.__proto__.pcs[0].values.constructor).toBe(1)
  expect(state.selectedByTable.constructor).toBe(dataset.id)
  expect(Object.keys(state.datasets)).toEqual([dataset.id])
})

// Ambiguous concatenation could merge independent rooms and placements into the same editable table.
it('forms independent table IDs even when room/placement delimiters overlap', () => {
  const first = resolveTableId('部屋:a', 'b')
  const second = resolveTableId('部屋', 'a:b')
  expect(first).not.toBe(second)
  expect(resolveTableId('部屋:a', 'b')).toBe(first)
})

// An unknown PC in persisted order must be diagnosed rather than silently discarded as a deleted PC.
it('distinguishes invalid sort references from intentionally deleted PC IDs', () => {
  const invalid = op({ type: 'order.set', pcIds: ['not-a-pc', 'alice'] }, 2)
  const state = reduceOperations([create(), invalid])
  expect(state.rejectedOperations[invalid.id]).toBeDefined()
  expect(state.datasets.dataset.order).toEqual(fixture().order)
  const afterDelete = reduceOperations([create(), op({ type: 'pc.delete', pcId: 'alice' }, 2), op({ type: 'order.set', pcIds: ['alice', 'bob', 'carol'] }, 3)])
  expect(afterDelete.datasets.dataset.order).toEqual(['bob', 'carol'])
  expect(Object.keys(afterDelete.rejectedOperations)).toHaveLength(0)
})

// Shared input objects must not let an operation for one PC silently rewrite a different PC's values.
it('separates shared values at the replay and copied-dataset acceptance boundaries', () => {
  const source = fixture()
  source.pcs[1].values = source.pcs[0].values
  const log = [
    op({ type: 'dataset.create', dataset: source }, 1),
    op({ type: 'value.set', pcId: 'alice', fieldId: 'health', value: 9 }, 2),
    op({ type: 'value.increment', pcId: 'alice', fieldId: 'health', delta: 1 }, 3),
  ]
  const state = reduceOperations(log)
  expect(state.datasets.dataset.pcs[0].values.health).toBe(10)
  expect(state.datasets.dataset.pcs[1].values.health).toBe(-3)
  expect(Object.keys(state.rejectedOperations)).toHaveLength(0)
  expect(source.pcs[0].values.health).toBe(-3)
  const copied = copyDataset(source, 'copy-shared', 'table-2', '複製', [0, 0, 0], newId)
  copied.pcs[0].values[copied.fields[1].id] = 100
  expect(copied.pcs[1].values[copied.fields[1].id]).toBe(-3)
})
