import type { Command, Dataset, Vec3 } from './types'
import { requireDomain, validateDataset } from './validation'

export function createDataset(id: string, tableId: string, name: string, newId: () => string): Dataset {
  const fields = ['Initiative', 'HP', 'MP', 'SAN'].map(label => ({ id: newId(), label }))
  const pcId = newId()
  return validateDataset({ id, name, homeTableId: tableId, fields, pcs: [{ id: pcId, plName: '', pcName: '', image: null, values: Object.fromEntries(fields.map(field => [field.id, 0])) }], order: [pcId], pawns: [], deleted: false })
}
export function copyDataset(source: Dataset, id: string, tableId: string, name: string, offset: Vec3, newId: () => string): Dataset {
  const original = validateDataset(source)
  requireDomain(offset.length === 3 && offset.every(Number.isFinite), '複製先のオフセットが不正です')
  const sourceIds = new Set([original.id, ...original.fields.map(f => f.id), ...original.pcs.map(p => p.id), ...original.pawns.map(p => p.id)])
  requireDomain(!sourceIds.has(id), '複製先には新しいIDが必要です')
  const fieldIds = new Map(original.fields.map(field => [field.id, newId()]))
  const pcIds = new Map(original.pcs.map(pc => [pc.id, newId()]))
  const result: Dataset = {
    id, name, homeTableId: tableId, deleted: false,
    fields: original.fields.map(field => ({ ...field, id: fieldIds.get(field.id)! })),
    pcs: original.pcs.map(pc => ({ ...pc, id: pcIds.get(pc.id)!, values: Object.fromEntries(Object.entries(pc.values).map(([key, value]) => [fieldIds.get(key)!, value])) })),
    order: original.order.map(key => pcIds.get(key)!),
    pawns: original.pawns.map(pawn => ({ ...pawn, id: newId(), pcId: pcIds.get(pawn.pcId)!, position: pawn.position.map((value, index) => value + offset[index]) as Vec3 })),
  }
  requireDomain([...result.fields, ...result.pcs, ...result.pawns].every(item => !sourceIds.has(item.id)), '複製した要素には新しいIDが必要です')
  return validateDataset(result)
}
export function makeSortCommand(dataset: Dataset): Command {
  const source = validateDataset(dataset)
  const first = source.fields[0].id
  const values = new Map(source.pcs.map(pc => [pc.id, pc.values[first]]))
  return { type: 'order.set', pcIds: source.order.slice().sort((a, b) => {
    const av = values.get(a)!, bv = values.get(b)!
    return av > bv ? -1 : av < bv ? 1 : 0
  }) }
}
export function parseIntegerInput(text: string): number | null {
  const trimmed = text.trim()
  if (!/^[+-]?\d+$/.test(trimmed)) return null
  const number = Number(trimmed)
  return Number.isSafeInteger(number) ? number : null
}
/** Room identity and placement identity remain distinct even if either contains separators. */
export function resolveTableId(instanceId: string, placementId: string): string {
  requireDomain(instanceId.trim().length > 0 && placementId.trim().length > 0, '部屋と配置のIDを特定できません')
  return JSON.stringify([instanceId, placementId])
}
