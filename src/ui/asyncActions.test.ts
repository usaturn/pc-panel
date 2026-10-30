import { describe, expect, it } from 'vitest'
import { createPcPanelSession } from '../session/controller'
import { createActionScope } from './asyncActions'

async function setup() {
  let id = 0
  const records = new Map<string, unknown>()
  const session = createPcPanelSession({ tableId: 'table-a', actorId: 'actor', editable: true, newId: () => `id-${++id}`, now: Date.now,
    storage: { list: async () => [...records].map(([key, value]) => ({ key, value })), get: async key => records.get(key), set: async (key, value) => { records.set(key, value) } },
    events: { emit: () => {}, subscribe: () => () => {} }, writeGate: { acquire: async () => {} } })
  await session.ready
  return session
}
describe('delayed UI actions', () => {
  // Prevent a deleted PC from being changed or resurrected when a file selection/upload/confirmation completes.
  it('drops delayed results for a removed PC while retaining another PC', async () => {
    const session = await setup(); const scope = createActionScope(session)
    try {
      const dataset = session.getSnapshot().activeDataset!, pcId = dataset.pcs[0].id
      session.dispatch({ type: 'pc.add', pc: { id: 'other', pcName: '残す', plName: '', image: null, values: Object.fromEntries(dataset.fields.map(f => [f.id, 0])) } })
      const pending = scope.begin(`image:${pcId}`, { pcId })
      session.dispatch({ type: 'pc.delete', pcId })
      expect(pending.apply({ type: 'pc.setImage', pcId, image: { fileId: 'uploaded', url: 'https://example.com/image.png' } }).ok).toBe(false)
      expect(session.getSnapshot().activeDataset!.pcs.map(pc => [pc.id, pc.pcName, pc.image])).toEqual([['other', '残す', null]])
    } finally { scope.dispose(); session.dispose() }
  })
  // Prevent old inputs from affecting a dataset after a switch away and back, or superseding a newer upload/removal.
  it('invalidates superseded actions and all actions across a dataset switch', async () => {
    const session = await setup(); const scope = createActionScope(session)
    try {
      const original = session.getSnapshot().activeDataset!, pcId = original.pcs[0].id
      const old = scope.begin(`image:${pcId}`, { pcId })
      const newer = scope.begin(`image:${pcId}`, { pcId })
      expect(old.apply({ type: 'pc.setImage', pcId, image: { fileId: 'old', url: 'https://example.com/old.png' } }).ok).toBe(false)
      expect(newer.apply({ type: 'pc.setImage', pcId, image: null }).ok).toBe(true)
      const confirmation = scope.begin(`delete:${pcId}`, { pcId })
      await session.createNamedDataset('別の保存'); await session.activateDataset(original.id)
      expect(confirmation.apply({ type: 'pc.delete', pcId }).ok).toBe(false)
      expect(session.getSnapshot().activeDataset!.pcs.some(pc => pc.id === pcId)).toBe(true)
    } finally { scope.dispose(); session.dispose() }
  })
})
