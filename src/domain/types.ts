export type Vec3 = [number, number, number]
export interface ImageRef { fileId: string; url: string }
export interface StatDefinition { id: string; label: string }
export interface PcData { id: string; plName: string; pcName: string; image: ImageRef | null; values: Record<string, number> }
/** position and Euler rotation are in world coordinates; display must remove the parent transform. */
export interface PawnData { id: string; pcId: string; position: Vec3; rotation: Vec3 }
export interface Dataset {
  id: string; name: string; homeTableId: string; fields: StatDefinition[]; pcs: PcData[]
  order: string[]; pawns: PawnData[]; deleted: boolean
}
export type Command =
  | { type: 'dataset.create'; dataset: Dataset }
  | { type: 'dataset.rename'; name: string }
  | { type: 'dataset.delete' }
  | { type: 'pc.add'; pc: PcData }
  | { type: 'pc.delete'; pcId: string }
  | { type: 'pc.setText'; pcId: string; field: 'plName' | 'pcName'; value: string }
  | { type: 'pc.setImage'; pcId: string; image: ImageRef | null }
  | { type: 'field.add'; field: StatDefinition }
  | { type: 'field.delete'; fieldId: string }
  | { type: 'field.rename'; fieldId: string; label: string }
  | { type: 'value.set'; pcId: string; fieldId: string; value: number }
  | { type: 'value.increment'; pcId: string; fieldId: string; delta: 1 | -1 }
  | { type: 'order.set'; pcIds: string[] }
  | { type: 'pawn.create'; pawn: PawnData }
  | { type: 'pawn.delete'; pawnId: string }
  | { type: 'pawn.move'; pawnId: string; position: Vec3; rotation: Vec3 }
  | { type: 'table.select' }
export interface Operation {
  id: string; actorId: string; sequence: number; clock: number
  tableId: string; datasetId: string; command: Command
}
export interface LibraryState {
  datasets: Record<string, Dataset>
  selectedByTable: Record<string, string>
  /** Semantically rejected operations remain in the log and have a visible reason. */
  rejectedOperations: Record<string, string>
}
export type MergeResult = { ok: true; operations: Operation[] } | { ok: false; error: string }
export const LIMITS = { pcs: 16, fields: 12, pawns: 64, operationBytes: 64 * 1024 } as const
