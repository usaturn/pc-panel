import type { Command, Dataset, LibraryState, Operation } from './types'
import { LIMITS } from './types'
import { mergeOperations } from './operations'
import { DomainError, requireDomain } from './validation'

/** Replay is the only mutation boundary: inputs are cloned by mergeOperations. */
export function reduceOperations(operations: readonly Operation[]): LibraryState {
  const merged = mergeOperations([], operations)
  if (!merged.ok) throw new DomainError(merged.error)
  const library: LibraryState = { datasets: Object.create(null), selectedByTable: Object.create(null), rejectedOperations: Object.create(null) }
  // IDs remain reserved for the lifetime of each dataset, including cascaded deletions.
  const reserved = new Map<string, Set<string>>()
  const knownPcIds = new Map<string, Set<string>>()
  for (const operation of merged.operations) {
    try {
      const { command, datasetId, tableId } = operation
      const dataset = library.datasets[datasetId]
      if (command.type === 'dataset.create') {
        requireDomain(!dataset, '同じデータIDは再利用できません')
        const source = command.dataset
        requireDomain(source.id === datasetId && source.homeTableId === tableId && !source.deleted, '作成先の卓またはデータIDが一致しません')
        library.datasets[datasetId] = source
        reserved.set(datasetId, new Set([source.id, ...source.fields.map(field => field.id), ...source.pcs.map(pc => pc.id), ...source.pawns.map(pawn => pawn.id)]))
        knownPcIds.set(datasetId, new Set(source.pcs.map(pc => pc.id)))
        continue
      }
      requireDomain(dataset && !dataset.deleted, '対象のデータは存在しないか削除済みです')
      requireDomain(dataset.homeTableId === tableId, '別の卓のデータは直接編集できません。複製してください')
      if (command.type === 'table.select') { library.selectedByTable[tableId] = datasetId; continue }
      if (command.type === 'dataset.delete') {
        dataset.deleted = true
        for (const [table, selected] of Object.entries(library.selectedByTable)) if (selected === datasetId) delete library.selectedByTable[table]
        continue
      }
      applyCommand(dataset, command, reserved.get(datasetId)!, knownPcIds.get(datasetId)!)
    } catch (error) {
      if (!(error instanceof DomainError)) throw error
      library.rejectedOperations[operation.id] = error.message
    }
  }
  return library
}
function applyCommand(dataset: Dataset, command: Command, reserved: Set<string>, knownPcIds: Set<string>): void {
  function pc(id: string) { const found = dataset.pcs.find(item => item.id === id); requireDomain(found, '対象のPCは削除済みです'); return found }
  function field(id: string) { const found = dataset.fields.find(item => item.id === id); requireDomain(found, '対象の項目は削除済みです'); return found }
  function pawn(id: string) { const found = dataset.pawns.find(item => item.id === id); requireDomain(found, '対象のコマは削除済みです'); return found }
  function reserve(id: string) { requireDomain(!reserved.has(id), '使用済みのIDは再利用できません'); reserved.add(id) }
  switch (command.type) {
    case 'dataset.rename': dataset.name = command.name; return
    case 'pc.add': {
      requireDomain(dataset.pcs.length < LIMITS.pcs, `PCは${LIMITS.pcs}人までです`)
      // Preserve all supplied values, and initialize fields added concurrently to zero.
      requireDomain(Object.keys(command.pc.values).every(key => dataset.fields.some(item => item.id === key)), 'PCに存在しない項目の数値があります')
      reserve(command.pc.id)
      knownPcIds.add(command.pc.id)
      dataset.pcs.push({ ...command.pc, values: Object.fromEntries(dataset.fields.map(item => [item.id, Object.prototype.hasOwnProperty.call(command.pc.values, item.id) ? command.pc.values[item.id] : 0])) })
      dataset.order.push(command.pc.id)
      return
    }
    case 'pc.delete': {
      pc(command.pcId)
      dataset.pcs = dataset.pcs.filter(item => item.id !== command.pcId)
      dataset.order = dataset.order.filter(id => id !== command.pcId)
      dataset.pawns = dataset.pawns.filter(item => item.pcId !== command.pcId)
      return
    }
    case 'pc.setText': pc(command.pcId)[command.field] = command.value; return
    case 'pc.setImage': pc(command.pcId).image = command.image; return
    case 'field.add': {
      requireDomain(dataset.fields.length < LIMITS.fields, `項目は${LIMITS.fields}行までです`)
      reserve(command.field.id)
      dataset.fields.push(command.field)
      for (const item of dataset.pcs) Object.defineProperty(item.values, command.field.id, { value: 0, writable: true, enumerable: true, configurable: true })
      return
    }
    case 'field.delete': {
      field(command.fieldId)
      requireDomain(dataset.fields[0].id !== command.fieldId, '並べ替え基準となる先頭項目は削除できません')
      dataset.fields = dataset.fields.filter(item => item.id !== command.fieldId)
      for (const item of dataset.pcs) delete item.values[command.fieldId]
      return
    }
    case 'field.rename': field(command.fieldId).label = command.label; return
    case 'value.set': field(command.fieldId); pc(command.pcId).values[command.fieldId] = command.value; return
    case 'value.increment': {
      field(command.fieldId)
      const target = pc(command.pcId)
      const value = target.values[command.fieldId] + command.delta
      requireDomain(Number.isSafeInteger(value), '増減すると安全な整数の範囲を超えます')
      target.values[command.fieldId] = value
      return
    }
    case 'order.set': {
      requireDomain(command.pcIds.every(id => knownPcIds.has(id)), '列順に不明なPCのIDがあります')
      // A concurrent add is appended; a concurrent deletion cannot reappear through an older sort.
      const ids = new Set(dataset.pcs.map(item => item.id))
      const requested = command.pcIds.filter(id => ids.has(id))
      dataset.order = [...requested, ...dataset.order.filter(id => !requested.includes(id))]
      return
    }
    case 'pawn.create':
      requireDomain(dataset.pawns.length < LIMITS.pawns, `コマは${LIMITS.pawns}個までです`)
      pc(command.pawn.pcId); reserve(command.pawn.id); dataset.pawns.push(command.pawn); return
    case 'pawn.delete': pawn(command.pawnId); dataset.pawns = dataset.pawns.filter(item => item.id !== command.pawnId); return
    case 'pawn.move': { const target = pawn(command.pawnId); target.position = command.position; target.rotation = command.rotation; return }
    case 'dataset.create': case 'dataset.delete': case 'table.select': return
  }
}
