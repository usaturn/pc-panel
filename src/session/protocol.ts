import type { Operation } from '../domain/types'
import { mergeOperations } from '../domain/operations'
import { DomainError, requireDomain, utf8Bytes } from '../domain/validation'
import { JOURNAL_PREFIX } from '../storage/journal'

export interface EventPort { emit(value: unknown): void; subscribe(listener: (value: unknown) => void): () => void }
export const EVENT_BYTES = 12 * 1024
const protocol = 'pc-panel.v1'
export type Message =
  | { protocol: typeof protocol; type: 'sync'; tableId: string; sender: string }
  | { protocol: typeof protocol; type: 'saved'; tableId: string; key: string }
  | { protocol: typeof protocol; type: 'operations'; tableId: string; operations: Operation[] }
  | { protocol: typeof protocol; type: 'chunk'; tableId: string; transfer: string; index: number; count: number; text: string }
export const syncMessage = (tableId: string, sender: string): Message => ({ protocol, type: 'sync', tableId, sender })
export const savedMessage = (tableId: string, key: string): Message => ({ protocol, type: 'saved', tableId, key })
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** Accept only the body or exactly one SDK payload envelope. */
export function decodeMessage(value: unknown): Message | null {
  const body = record(value) && 'payload' in value ? value.payload : value
  if (!record(body) || body.protocol !== protocol) return null
  requireDomain(typeof body.tableId === 'string' && body.tableId.length > 0 && utf8Bytes(body) <= EVENT_BYTES, '共有イベントの卓または容量が不正です')
  switch (body.type) {
    case 'sync': requireDomain(typeof body.sender === 'string', '同期要求が不正です'); break
    case 'saved': requireDomain(typeof body.key === 'string' && body.key.startsWith(JOURNAL_PREFIX) && /^[A-Za-z0-9_.\-:]{1,128}$/.test(body.key), '保存通知が不正です'); break
    case 'operations': {
      const merged = mergeOperations([], body.operations)
      requireDomain(merged.ok, merged.ok ? '' : merged.error)
      requireDomain(merged.operations.every(op => op.tableId === body.tableId), '別の卓の操作が混在しています')
      return { protocol, type: 'operations', tableId: body.tableId as string, operations: merged.operations }
    }
    case 'chunk':
      requireDomain(typeof body.transfer === 'string' && typeof body.text === 'string' && Number.isSafeInteger(body.index) && Number.isSafeInteger(body.count) && (body.count as number) > 0 && (body.count as number) <= 128 && (body.index as number) >= 0 && (body.index as number) < (body.count as number), '共有データの分割情報が不正です')
      break
    default: throw new DomainError('未対応の共有イベントです')
  }
  return body as Message
}
/** One operation per transfer keeps fragmentation bounded and independent of log length. */
export function operationMessages(tableId: string, operations: readonly Operation[], newId: () => string): Message[] {
  return operations.flatMap(operation => {
    const direct: Message = { protocol, type: 'operations', tableId, operations: [operation] }
    if (utf8Bytes(direct) <= EVENT_BYTES) return [direct]
    const text = JSON.stringify([operation]), transfer = newId(), parts: string[] = []
    let offset = 0
    while (offset < text.length) {
      let end = Math.min(offset + 2048, text.length)
      const part = (text: string): Message => ({ protocol, type: 'chunk', tableId, transfer, index: 127, count: 128, text })
      while (end > offset && utf8Bytes(part(text.slice(offset, end))) > EVENT_BYTES) end--
      requireDomain(end > offset && parts.length < 128, '共有データを分割できません')
      parts.push(text.slice(offset, end)); offset = end
    }
    return parts.map((text, index): Message => ({ protocol, type: 'chunk', tableId, transfer, index, count: parts.length, text }))
  })
}
export function createAssembler(now: () => number) {
  const transfers = new Map<string, { at: number; count: number; pieces: Map<number, string> }>()
  return { accept(message: Extract<Message, { type: 'chunk' }>): Operation[] | null {
    for (const [key, value] of transfers) if (now() - value.at > 60000) transfers.delete(key)
    const key = JSON.stringify([message.tableId, message.transfer])
    let entry = transfers.get(key)
    if (!entry) {
      requireDomain(transfers.size < 128, '受信中の共有データが多すぎます。再同期してください')
      entry = { at: now(), count: message.count, pieces: new Map() }; transfers.set(key, entry)
    }
    requireDomain(entry.count === message.count && (!entry.pieces.has(message.index) || entry.pieces.get(message.index) === message.text), '共有データの分割IDが衝突しました')
    entry.pieces.set(message.index, message.text)
    if (entry.pieces.size !== entry.count) return null
    transfers.delete(key)
    const text = Array.from({ length: entry.count }, (_, index) => entry!.pieces.get(index)).join('')
    const merged = mergeOperations([], JSON.parse(text) as unknown)
    requireDomain(merged.ok, merged.ok ? '' : merged.error)
    requireDomain(merged.operations.every(op => op.tableId === message.tableId), '別の卓の操作が混在しています')
    return merged.operations
  } }
}
/** The URL is read-only; missing identity must never fall back to a shared default table. */
export function instanceIdFromPath(pathname: string): string | null {
  const match = /^\/instance\/([^/]+)\/?$/.exec(pathname)
  if (!match) return null
  try { const value = decodeURIComponent(match[1]); return value.trim() && !value.includes('/') ? value : null } catch { return null }
}
