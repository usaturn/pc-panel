import { LIMITS, type Command, type Dataset, type Operation } from './types'

export class DomainError extends Error {
  constructor(message: string) { super(message); this.name = 'DomainError' }
}
export function requireDomain(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DomainError(message)
}
/** Schema-validated JSON is a tree: copy each occurrence, without retaining internal aliases. */
function cloneValidatedJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(child => cloneValidatedJson(child)) as T
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneValidatedJson(child)])) as T
  }
  return value
}
type Check = (value: unknown, path: string) => void
const text: Check = (value, path) => requireDomain(typeof value === 'string', `${path}: 文字列が必要です`)
const id: Check = (value, path) => { text(value, path); requireDomain((value as string).length > 0, `${path}: IDが空です`) }
const integer: Check = (value, path) => requireDomain(Number.isSafeInteger(value), `${path}: 安全な整数が必要です`)
const finite: Check = (value, path) => requireDomain(typeof value === 'number' && Number.isFinite(value), `${path}: 有限の座標が必要です`)
const boolean: Check = (value, path) => requireDomain(typeof value === 'boolean', `${path}: 真偽値が必要です`)
function object(shape: Record<string, Check>): Check {
  return (value, path) => {
    requireDomain(value !== null && typeof value === 'object' && !Array.isArray(value), `${path}: オブジェクトが必要です`)
    requireDomain(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, `${path}: JSONオブジェクトが必要です`)
    const record = value as Record<string, unknown>
    requireDomain(Object.keys(record).length === Object.keys(shape).length && Object.keys(record).every(key => Object.prototype.hasOwnProperty.call(shape, key)), `${path}: 不明または不足している属性があります`)
    for (const [key, check] of Object.entries(shape)) {
      requireDomain(Object.prototype.hasOwnProperty.call(record, key), `${path}.${key}: 属性がありません`)
      check(record[key], `${path}.${key}`)
    }
  }
}
function array(check: Check, maximum = Infinity, minimum = 0): Check {
  return (value, path) => {
    requireDomain(Array.isArray(value) && value.length <= maximum && value.length >= minimum, `${path}: 件数が範囲外です`)
    for (let index = 0; index < value.length; index++) check(value[index], `${path}[${index}]`)
  }
}
const vec3: Check = (value, path) => array(finite, 3, 3)(value, path)
const image: Check = (value, path) => { if (value !== null) object({ fileId: id, url: id })(value, path) }
const stat = object({ id, label: text })
const values: Check = (value, path) => {
  requireDomain(value !== null && typeof value === 'object' && !Array.isArray(value), `${path}: 数値一覧が必要です`)
  requireDomain(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, `${path}: JSONオブジェクトが必要です`)
  for (const [key, item] of Object.entries(value)) { id(key, path); integer(item, `${path}.${key}`) }
}
const pc = object({ id, plName: text, pcName: text, image, values })
const pawn = object({ id, pcId: id, position: vec3, rotation: vec3 })
const dataset = object({ id, name: text, homeTableId: id, fields: array(stat, LIMITS.fields, 1), pcs: array(pc, LIMITS.pcs), order: array(id, LIMITS.pcs), pawns: array(pawn, LIMITS.pawns), deleted: boolean })
function unique(ids: string[], path: string) { requireDomain(new Set(ids).size === ids.length, `${path}: IDが重複しています`) }
export function validateDataset(value: unknown): Dataset {
  dataset(value, 'dataset')
  const result = value as Dataset
  const fields = result.fields.map(field => field.id)
  const pcs = result.pcs.map(item => item.id)
  unique([result.id, ...fields, ...pcs, ...result.pawns.map(item => item.id)], 'dataset')
  unique(result.order, 'dataset.order')
  requireDomain(result.order.length === pcs.length && result.order.every(key => pcs.includes(key)), 'dataset.order: PCとの対応が一致しません')
  for (const item of result.pcs) requireDomain(Object.keys(item.values).length === fields.length && fields.every(key => Object.prototype.hasOwnProperty.call(item.values, key)), 'dataset.values: 項目との対応が一致しません')
  for (const item of result.pawns) requireDomain(pcs.includes(item.pcId), 'dataset.pawns: PCが見つかりません')
  return cloneValidatedJson(result)
}
const datasetCheck: Check = value => { validateDataset(value) }
const schemas: Record<Command['type'], Check> = {
  'dataset.create': object({ type: text, dataset: datasetCheck }),
  'dataset.rename': object({ type: text, name: text }),
  'dataset.delete': object({ type: text }),
  'pc.add': object({ type: text, pc }),
  'pc.delete': object({ type: text, pcId: id }),
  'pc.setText': object({ type: text, pcId: id, field: (v, p) => requireDomain(v === 'plName' || v === 'pcName', `${p}: 名前欄が不正です`), value: text }),
  'pc.setImage': object({ type: text, pcId: id, image }),
  'field.add': object({ type: text, field: stat }),
  'field.delete': object({ type: text, fieldId: id }),
  'field.rename': object({ type: text, fieldId: id, label: text }),
  'value.set': object({ type: text, pcId: id, fieldId: id, value: integer }),
  'value.increment': object({ type: text, pcId: id, fieldId: id, delta: (v, p) => requireDomain(v === 1 || v === -1, `${p}: 増減は1です`) }),
  'order.set': object({ type: text, pcIds: (v, p) => { array(id, LIMITS.pcs)(v, p); unique(v as string[], p) } }),
  'pawn.create': object({ type: text, pawn }),
  'pawn.delete': object({ type: text, pawnId: id }),
  'pawn.move': object({ type: text, pawnId: id, position: vec3, rotation: vec3 }),
  'table.select': object({ type: text }),
}
export function validateCommand(value: unknown): Command {
  requireDomain(value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string' && Object.prototype.hasOwnProperty.call(schemas, value.type), '不明な操作です')
  schemas[value.type as Command['type']](value, 'command')
  return cloneValidatedJson(value) as Command
}
/** JSON's array framing avoids ambiguous actor/sequence concatenation. */
export function operationId(actorId: string, sequence: number): string { return JSON.stringify([actorId, sequence]) }
export function validateOperation(value: unknown): Operation {
  object({ id, actorId: id, sequence: integer, clock: integer, tableId: id, datasetId: id, command: v => { validateCommand(v) } })(value, 'operation')
  const result = value as Operation
  requireDomain(result.sequence > 0 && result.clock > 0, '操作の連番と論理時計は正の安全な整数が必要です')
  requireDomain(result.id === operationId(result.actorId, result.sequence), '操作IDが書き込み元と連番に一致しません')
  requireDomain(utf8Bytes(result) <= LIMITS.operationBytes, '1操作が保存セグメントの容量を超えています')
  return cloneValidatedJson(result)
}
/** Canonical JSON supports semantic comparison despite property insertion order. Validated JSON only. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`
  const json = JSON.stringify(value)
  requireDomain(json !== undefined, 'JSONに保存できない値です')
  return json
}
export function utf8Bytes(value: unknown): number { return new TextEncoder().encode(canonicalJson(value)).byteLength }
