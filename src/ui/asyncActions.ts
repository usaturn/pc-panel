import type { Command } from '../domain/types'
import type { PcPanelSession, SessionResult } from '../session/controller'
export interface ActionEntity { pcId?: string; fieldId?: string; pawnId?: string }
/** Guard every async completion, including a switch away and back to the same dataset. */
export function createActionScope(session: PcPanelSession) {
  let epoch = 0, disposed = false
  let previous = session.getSnapshot()
  const versions = new Map<string, number>()
  const unsubscribe = session.subscribe(() => {
    const next = session.getSnapshot()
    if (previous.tableId !== next.tableId || previous.activeDataset?.id !== next.activeDataset?.id || previous.editable !== next.editable) epoch++
    previous = next
  })
  return {
    begin(key: string, entity: ActionEntity = {}, allowEmpty = false) {
      const initial = session.getSnapshot(), generation = epoch
      const target = { tableId: initial.tableId, datasetId: initial.activeDataset?.id ?? '' }
      const version = (versions.get(key) ?? 0) + 1
      versions.set(key, version)
      const current = () => {
        const state = session.getSnapshot(), dataset = state.activeDataset
        return !disposed && initial.editable && state.editable && !state.loading && generation === epoch && versions.get(key) === version &&
          state.tableId === target.tableId && (dataset ? dataset.id === target.datasetId && !dataset.deleted : allowEmpty && !target.datasetId) &&
          (!entity.pcId || dataset?.pcs.some(pc => pc.id === entity.pcId)) &&
          (!entity.fieldId || dataset?.fields.some(field => field.id === entity.fieldId)) &&
          (!entity.pawnId || dataset?.pawns.some(pawn => pawn.id === entity.pawnId))
      }
      return { current, apply(command: Command): SessionResult {
        return current() ? session.dispatch(command, target) : { ok: false, error: '操作対象が変更または削除されました。現在の対象からやり直してください' }
      } }
    },
    dispose() { disposed = true; unsubscribe(); versions.clear() },
  }
}
export type ActionScope = ReturnType<typeof createActionScope>
