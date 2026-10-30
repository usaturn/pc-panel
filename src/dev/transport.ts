import type { InstanceEventContextValue } from '@xrift/world-components'
import type { Operation } from '../domain/types'
import { mergeOperations } from '../domain/operations'
import { reduceOperations } from '../domain/reduce'
import { createAssembler, decodeMessage } from '../session/protocol'
import { readJournal } from '../storage/journal'
import { storage, world } from './persistence'

const callbacks = new Map<string, Set<(value: unknown) => void>>()
const channel = new BroadcastChannel(`pc-panel-dev:${world}:${location.pathname}`)
let observed: Operation[] = []
const assembler = createAssembler(Date.now)
export const traffic: { event: string; value: unknown }[] = []
function merge(operations: Operation[]) { const result = mergeOperations(observed, operations); if (!result.ok) throw new Error(result.error); observed = result.operations }
function observe(event: string, value: unknown) {
  traffic.push({ event, value })
  if (event !== 'pc-panel.v1.events') return
  const message = decodeMessage(value)
  if (message?.type === 'operations') merge(message.operations)
  if (message?.type === 'chunk') { const batch = assembler.accept(message); if (batch) merge(batch) }
}
function receive(event: string, value: unknown) { observe(event, value); callbacks.get(event)?.forEach(callback => callback(value)) }
channel.onmessage = event => receive(event.data.event as string, event.data.value)
export const events: InstanceEventContextValue = {
  subscribe(event, callback) { let set = callbacks.get(event); if (!set) { set = new Set(); callbacks.set(event, set) } set.add(callback); return () => { set.delete(callback) } },
  emit(event, value) { receive(event, value); channel.postMessage({ event, value }) },
}
export async function readSaved() { const operations = await readJournal(storage); merge(operations); return reduceOperations(operations) }
export function observedLibrary() { return reduceOperations(observed) }
window.addEventListener('pagehide', () => channel.close())
