import type { Command, Dataset, LibraryState, Operation, Vec3 } from '../domain/types'
import { copyDataset, createDataset } from '../domain/commands'
import { createOperation, mergeOperations } from '../domain/operations'
import { reduceOperations } from '../domain/reduce'
import { requireDomain } from '../domain/validation'
import { assertOperationFits, createJournalWriter, decodeSegment, errorMessage, readJournal, type StoragePort } from '../storage/journal'
import { browserWriteGate, createAutosave, type WriteGate } from '../storage/autosave'
import { createAssembler, decodeMessage, operationMessages, savedMessage, syncMessage, type EventPort } from './protocol'

export type SessionResult<T = void> = { ok: true; value: T } | { ok: false; error: string }
/** Resolve dynamic placement after switch flush, synchronously against the actual copy source. */
export type CopyPlacement = Vec3 | ((source: Dataset) => Vec3)
export interface SessionTarget { tableId: string; datasetId: string }
export interface SessionSnapshot {
  tableId: string
  library: LibraryState
  activeDataset: Dataset | null
  status: 'loading' | 'saved' | 'pending' | 'saving' | 'error'
  error: string | null
  editable: boolean
  loading: boolean
}
export interface PcPanelSession {
  readonly ready: Promise<SessionResult>
  getSnapshot(): SessionSnapshot
  subscribe(listener: () => void): () => void
  /** Capture target before asynchronous UI input/upload; stale completions are rejected. */
  dispatch(command: Command, target?: SessionTarget): SessionResult
  activateDataset(id: string, offset?: CopyPlacement): Promise<SessionResult<string>>
  createNamedDataset(name: string): Promise<SessionResult<string>>
  duplicateDataset(id: string, name: string, offset: CopyPlacement): Promise<SessionResult<string>>
  flush(): Promise<SessionResult>
  retrySave(): Promise<SessionResult>
  sync(): Promise<SessionResult>
  dispose(): void
}
export interface SessionOptions {
  tableId: string; actorId: string; editable: boolean; storage: StoragePort; events: EventPort
  newId: () => string; now: () => number
  /** Tests and dev clients can model separate browsers; production shares the module gate. */
  writeGate?: WriteGate
}
const success = <T>(value: T): SessionResult<T> => ({ ok: true, value })
const failure = (error: unknown): SessionResult<never> => ({ ok: false, error: errorMessage(error) })
export function emptySnapshot(tableId: string, editable: boolean, error: string | null = null): SessionSnapshot {
  return { tableId, library: reduceOperations([]), activeDataset: null, status: error ? 'error' : 'loading', error, editable, loading: !error }
}

export function createPcPanelSession(options: SessionOptions): PcPanelSession {
  const { tableId, actorId, editable, storage, events, newId, now } = options
  requireDomain(tableId.length > 0 && actorId.length > 0, '卓と書き込み元のIDが必要です')
  let operations: Operation[] = []
  const durable = new Set<string>()
  let sequence = 0, clock = 0
  let loading = true, disposed = false, saving = false, blocked = false
  let error: string | null = null
  let saveError: string | null = null
  let snapshot = emptySnapshot(tableId, editable)
  const listeners = new Set<() => void>()
  const abort = new AbortController()
  const writer = createJournalWriter(storage, options.writeGate ?? browserWriteGate, now, abort.signal)
  const assembler = createAssembler(now)
  let syncTask: Promise<SessionResult> | null = null
  let saveTask: Promise<SessionResult> | null = null
  let switchTask = false
  const pending = () => operations.filter(op => op.tableId === tableId && !durable.has(op.id))
  function publish() {
    if (disposed) return
    const library = reduceOperations(operations)
    const selected = library.datasets[library.selectedByTable[tableId]]
    const rejected = Object.values(library.rejectedOperations)
    snapshot = { tableId, library, activeDataset: selected && !selected.deleted ? selected : null, editable, loading,
      status: loading ? 'loading' : error || blocked ? 'error' : saving ? 'saving' : pending().length ? 'pending' : 'saved',
      error: error ?? (rejected.length ? `一部の共有操作を適用できませんでした: ${rejected[0]}` : null) }
    listeners.forEach(listener => listener())
  }
  function announce(value: unknown) {
    try { events.emit(value) } catch (cause) { error = `共有に失敗しました: ${errorMessage(cause)}`; publish() }
  }
  function share(incoming: readonly Operation[]) {
    try { for (const message of operationMessages(tableId, incoming, newId)) announce(message) }
    catch (cause) { error = `共有に失敗しました: ${errorMessage(cause)}`; publish() }
  }
  const autosave = createAutosave(() => flush())
  function schedule() { if (!loading && !disposed && !blocked && !error && editable && pending().length) autosave.schedule() }
  function accept(incoming: readonly Operation[], persisted: boolean) {
    const merged = mergeOperations(operations, incoming)
    requireDomain(merged.ok, merged.ok ? '' : merged.error)
    operations = merged.operations
    for (const operation of incoming) {
      clock = Math.max(clock, operation.clock)
      if (operation.actorId === actorId) sequence = Math.max(sequence, operation.sequence)
      if (persisted) durable.add(operation.id)
    }
    publish(); schedule()
  }
  function guard(): void {
    requireDomain(!disposed, '接続を終了しました')
    requireDomain(!loading, '保存データを読み込み中です')
    requireDomain(!blocked, error ?? '保存記録を確認できません。再読込してください')
    requireDomain(editable, 'ゲストは閲覧のみです')
  }
  function commit(command: Command, datasetId: string): SessionResult {
    try {
      guard()
      const operation = createOperation({ actorId, sequence: sequence + 1, observedClock: clock, tableId, datasetId, command })
      assertOperationFits(operation)
      const library = reduceOperations([...operations, operation])
      requireDomain(!library.rejectedOperations[operation.id], library.rejectedOperations[operation.id])
      accept([operation], false)
      share([operation])
      return success(undefined)
    } catch (cause) { return failure(cause) }
  }
  function dispatch(command: Command, target?: SessionTarget): SessionResult {
    try {
      guard()
      const active = snapshot.activeDataset
      if (target) requireDomain(target.tableId === tableId && target.datasetId === active?.id, '入力開始後にデータが切り替わりました。もう一度操作してください')
      // Dataset creation/selection are coordinated by the async methods below.
      requireDomain(command.type !== 'dataset.create' && command.type !== 'table.select', 'データの作成・切替には専用の操作を使ってください')
      requireDomain(active, '対象のデータがありません')
      return commit(command, active.id)
    } catch (cause) { return failure(cause) }
  }
  async function fetchSaved(key: string): Promise<void> {
    try {
      const value = await storage.get(key)
      if (disposed) return
      // A success notification is only a hint: the actual record is the persistence evidence.
      requireDomain(value !== undefined, '通知された保存記録を取得できません。再同期してください')
      accept(decodeSegment(key, value).operations, true)
    } catch (cause) { if (!disposed) { blocked = true; error = errorMessage(cause); publish() } }
  }
  const unsubscribe = events.subscribe(value => {
    if (disposed) return
    try {
      const message = decodeMessage(value)
      if (!message || message.tableId !== tableId) return
      switch (message.type) {
        case 'sync': if (message.sender !== actorId) share(pending()); break
        case 'saved': void fetchSaved(message.key); break
        case 'operations': accept(message.operations, false); break
        case 'chunk': { const batch = assembler.accept(message); if (batch) accept(batch, false); break }
      }
    } catch (cause) { error = `共有データを読み込めません: ${errorMessage(cause)}`; publish() }
  })
  function seedIfEmpty() {
    if (!editable || operations.some(op => op.tableId === tableId)) return
    // Identical defaults across simultaneous starts and StrictMode remounts. Never use wall time.
    const seedActor = `initial:${tableId}`, datasetId = `initial-dataset:${tableId}`
    let n = 0
    const dataset = createDataset(datasetId, tableId, '新しい卓', () => `initial-entity:${tableId}:${++n}`)
    const create = createOperation({ actorId: seedActor, sequence: 1, observedClock: 0, tableId, datasetId, command: { type: 'dataset.create', dataset } })
    const select = createOperation({ actorId: seedActor, sequence: 2, observedClock: 1, tableId, datasetId, command: { type: 'table.select' } })
    assertOperationFits(create); assertOperationFits(select)
    accept([create, select], false); share([create, select])
  }
  function sync(): Promise<SessionResult> {
    if (disposed) return Promise.resolve(failure('接続を終了しました'))
    if (syncTask) return syncTask
    syncTask = (async () => {
      try {
        const stored = await readJournal(storage)
        if (disposed) return failure('接続を終了しました')
        // Batch validation completes before replacing the library or marking anything durable.
        const recovering = blocked || loading
        accept(stored, true)
        blocked = false; loading = false
        // Save failures remain visible until retrySave; successful sync only clears a load failure.
        if (recovering) error = null
        announce(syncMessage(tableId, actorId))
        seedIfEmpty()
        publish(); schedule()
        return success(undefined)
      } catch (cause) {
        if (!disposed) { blocked = true; loading = false; error = `保存データを読み込めません: ${errorMessage(cause)}`; publish() }
        return failure(cause)
      } finally { syncTask = null }
    })()
    return syncTask
  }
  async function flush(): Promise<SessionResult> {
    autosave.cancel()
    if (loading) { const loaded = await ready; if (!loaded.ok) return loaded }
    try { guard() } catch (cause) { return failure(cause) }
    const wanted = new Set(pending().map(op => op.id))
    // A caller entering during a write waits, then persists its own captured barrier if needed.
    while (saveTask) { const prior = await saveTask; if (!prior.ok) return prior }
    try { guard() } catch (cause) { return failure(cause) }
    const batch = pending().filter(op => wanted.has(op.id))
    if (!batch.length) { publish(); return success(undefined) }
    saving = true
    // Publish only after reserving the queue; subscribers may synchronously request another flush.
    saveTask = Promise.resolve().then(async () => {
      try {
        await writer.persist(batch, (key, saved) => {
          if (disposed) return
          for (const operation of saved) durable.add(operation.id)
          publish(); announce(savedMessage(tableId, key))
        }, guard)
        if (error === saveError) error = null
        saveError = null
        return success(undefined)
      } catch (cause) {
        if (!disposed) { saveError = errorMessage(cause); if (!blocked) error = saveError }
        return failure(cause)
      }
      finally { saving = false; saveTask = null; publish(); schedule() }
    })
    publish()
    return saveTask
  }
  async function beforeSwitch(action: () => SessionResult<string>): Promise<SessionResult<string>> {
    try { guard(); requireDomain(!switchTask, '別のデータ切替が進行中です') } catch (cause) { return failure(cause) }
    switchTask = true
    try {
      const result = await flush()
      if (!result.ok) return result
      guard()
      return action()
    } catch (cause) { return failure(cause) }
    finally { switchTask = false }
  }
  function createAndSelect(dataset: Dataset): SessionResult<string> {
    const created = commit({ type: 'dataset.create', dataset }, dataset.id)
    if (!created.ok) return created
    const selected = commit({ type: 'table.select' }, dataset.id)
    return selected.ok ? success(dataset.id) : selected
  }
  const ready = sync()
  const periodic = setInterval(() => { void sync() }, 30000)
  return {
    ready, getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispatch, flush, sync,
    async retrySave() {
      if (blocked) { const result = await sync(); if (!result.ok) return result }
      error = null; saveError = null; publish(); return flush()
    },
    activateDataset(id, offset = [1, 0, 1]) {
      return beforeSwitch(() => {
        const source = snapshot.library.datasets[id]
        requireDomain(source && !source.deleted, '対象の保存データがありません')
        if (source.homeTableId !== tableId) return createAndSelect(copyDataset(source, newId(), tableId, source.name, typeof offset === 'function' ? offset(source) : offset, newId))
        const selected = commit({ type: 'table.select' }, id)
        return selected.ok ? success(id) : selected
      })
    },
    createNamedDataset(name) { return beforeSwitch(() => createAndSelect(createDataset(newId(), tableId, name, newId))) },
    duplicateDataset(id, name, offset) {
      return beforeSwitch(() => {
        const source = snapshot.library.datasets[id]
        requireDomain(source && !source.deleted, '対象の保存データがありません')
        return createAndSelect(copyDataset(source, newId(), tableId, name, typeof offset === 'function' ? offset(source) : offset, newId))
      })
    },
    dispose() {
      if (disposed) return
      disposed = true; autosave.cancel(); clearInterval(periodic); abort.abort(); unsubscribe(); listeners.clear()
    },
  }
}
