import type { Operation } from '../domain/types'
import { mergeOperations } from '../domain/operations'
import { DomainError, requireDomain, utf8Bytes } from '../domain/validation'
import { wait, type WriteGate } from './autosave'

export const JOURNAL_PREFIX = 'pc-panel.v1:'
export const SEGMENT_BYTES = 64 * 1024
export interface StoragePort {
  list(): Promise<{ key: string; value: unknown }[]>
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}
export interface JournalSegment { version: 1; writerId: string; segmentId: number; operations: Operation[] }
export function journalKey(segment: Pick<JournalSegment, 'writerId' | 'segmentId'>): string {
  const key = `${JOURNAL_PREFIX}${segment.writerId}:${segment.segmentId.toString(36)}`
  requireDomain(/^[A-Za-z0-9_.\-:]{1,128}$/.test(key), '保存キーの形式が不正です')
  return key
}
function envelope(writerId: string, segmentId: number, operations: readonly Operation[]): JournalSegment {
  return { version: 1, writerId, segmentId, operations: [...operations] }
}
/** Include the complete envelope and worst-case sequence width in preflight, before sharing. */
export function assertOperationFits(operation: Operation): void {
  requireDomain(utf8Bytes(envelope('0'.repeat(36), Number.MAX_SAFE_INTEGER, [operation])) <= SEGMENT_BYTES, '1操作が保存容量を超えています。入力を短くしてください')
}
export function decodeSegment(key: string, value: unknown): JournalSegment {
  requireDomain(value !== null && typeof value === 'object' && !Array.isArray(value), `保存記録が壊れています: ${key}`)
  const v = value as Record<string, unknown>
  requireDomain(Object.keys(v).length === 4 && v.version === 1 && typeof v.writerId === 'string' && Number.isSafeInteger(v.segmentId) && (v.segmentId as number) >= 0, `未対応または不正な保存記録です: ${key}`)
  const merged = mergeOperations([], v.operations)
  requireDomain(merged.ok, merged.ok ? '' : merged.error)
  const segment = envelope(v.writerId as string, v.segmentId as number, merged.operations)
  requireDomain(journalKey(segment) === key && utf8Bytes(value) <= SEGMENT_BYTES, `保存記録のキーまたは容量が不正です: ${key}`)
  return segment
}
export async function readJournal(storage: StoragePort): Promise<Operation[]> {
  const entries = await storage.list()
  let operations: Operation[] = []
  for (const { key, value } of entries) {
    if (!key.startsWith(JOURNAL_PREFIX)) continue
    const merged = mergeOperations(operations, decodeSegment(key, value).operations)
    requireDomain(merged.ok, merged.ok ? '' : merged.error)
    operations = merged.operations
  }
  return operations
}
export function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function code(error: unknown): string { return error !== null && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN' }
async function confirmedSet(storage: StoragePort, key: string, segment: JournalSegment, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error('接続を終了しました')
  const timeout = new AbortController()
  const cancelled = () => timeout.abort()
  signal.addEventListener('abort', cancelled, { once: true })
  try {
    await Promise.race([
      storage.set(key, segment),
      wait(20000, timeout.signal).then(() => { throw new Error('保存結果を確認できませんでした。別の保存先で再試行してください') }),
    ])
  } finally { timeout.abort(); signal.removeEventListener('abort', cancelled) }
}
/** Owns one mutable append segment. Unknown outcomes permanently retire its key. */
export function createJournalWriter(storage: StoragePort, gate: WriteGate, now: () => number, signal: AbortSignal) {
  // This is a writer-instance identity, independent of user IDs, table IDs, and operation authors.
  const writerId = crypto.randomUUID()
  let segmentId = 0
  let current: Operation[] = []
  const seal = () => { current = []; segmentId++ }
  return { async persist(operations: readonly Operation[], saved: (key: string, operations: Operation[]) => void, canWrite: () => void): Promise<void> {
    for (const operation of operations) assertOperationFits(operation)
    let remaining = [...operations]
    while (remaining.length) {
      if (signal.aborted) throw new Error('接続を終了しました')
      const candidate = [...current]
      let count = 0
      for (const operation of remaining) {
        if (utf8Bytes(envelope(writerId, segmentId, [...candidate, operation])) > SEGMENT_BYTES) break
        candidate.push(operation); count++
      }
      if (!count) { seal(); continue }
      const segment = envelope(writerId, segmentId, candidate), key = journalKey(segment)
      let attempt = 0
      for (;;) {
        canWrite()
        await gate.acquire(now, signal)
        canWrite()
        try { await confirmedSet(storage, key, segment, signal); break }
        catch (error) {
          // An explicit rate rejection did not write. All other errors conservatively seal the key.
          if (code(error) === 'RATE_LIMITED' && attempt++ < 2) { await wait(3000 * attempt, signal); continue }
          if (code(error) !== 'RATE_LIMITED') seal()
          throw new DomainError(`保存できませんでした (${code(error)}): ${errorMessage(error)}`)
        }
      }
      if (signal.aborted) throw new Error('接続を終了しました')
      current = candidate
      saved(key, candidate)
      remaining = remaining.slice(count)
      if (remaining.length) seal()
    }
  } }
}
