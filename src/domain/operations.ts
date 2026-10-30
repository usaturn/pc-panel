import type { Command, MergeResult, Operation } from './types'
import { canonicalJson, DomainError, operationId, validateCommand, validateOperation } from './validation'

export function compareOperations(a: Operation, b: Operation): number {
  return a.clock - b.clock || (a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0) || a.sequence - b.sequence
}
/** Validates the entire batch before returning a new log; callers retain current on failure. */
export function mergeOperations(current: readonly Operation[], incoming: unknown): MergeResult {
  try {
    if (!Array.isArray(incoming)) throw new DomainError('操作の配列が必要です')
    const merged = new Map<string, Operation>()
    for (const value of [...current, ...incoming]) {
      const operation = validateOperation(value)
      const prior = merged.get(operation.id)
      if (prior && canonicalJson(prior) !== canonicalJson(operation)) throw new DomainError(`操作IDが衝突しました: ${operation.id}`)
      merged.set(operation.id, operation)
    }
    return { ok: true, operations: [...merged.values()].sort(compareOperations) }
  } catch (error) {
    if (error instanceof DomainError) return { ok: false, error: error.message }
    throw error
  }
}
export interface OperationInput {
  actorId: string; sequence: number; observedClock: number; tableId: string; datasetId: string; command: Command
}
/** The session owns sequence/observedClock and persists the returned immutable-by-copy operation. */
export function createOperation(input: OperationInput): Operation {
  return validateOperation({ id: operationId(input.actorId, input.sequence), actorId: input.actorId, sequence: input.sequence, clock: input.observedClock + 1, tableId: input.tableId, datasetId: input.datasetId, command: validateCommand(input.command) })
}
