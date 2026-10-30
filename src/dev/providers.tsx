import { useEffect, useState, type ReactNode } from 'react'
import { ConfirmContext, FileInputContext, InstanceEventContext, SharedFileContext, TextInputContext, UsersContext, WorldStorageContext, XRiftContext,
  type ConfirmOptions, type FileInputRequest, type TextInputRequest, type UsersContextValue, type XRiftContextValue } from '@xrift/world-components'
import type { Object3D } from 'three'
import { files, prepareFiles, query, storage } from './persistence'
import { events, readSaved } from './transport'

export const registeredObjects = new Set<Object3D>()
const xr: XRiftContextValue = { baseUrl: '/', interactableObjects: registeredObjects, registerInteractable: object => { registeredObjects.add(object) }, unregisterInteractable: object => { registeredObjects.delete(object) } }
const user = query.get('user') ?? 'alice'
const localUser = { id: user, displayName: user, avatarUrl: null, isGuest: query.get('guest') === '1' }
const users: UsersContextValue = { localUser, remoteUsers: [], getMovement: () => undefined, getLocalMovement: () => ({ position: { x: 0, y: 2, z: 5 }, direction: { x: 0, z: -1 }, horizontalSpeed: 0, verticalSpeed: 0, rotation: { yaw: 0, pitch: 0 }, isGrounded: true, isJumping: false }) }
const worldStorage = { shared: storage, player: storage }
export function DevProviders({ children }: { children: ReactNode }) {
  const [booted, setBooted] = useState(false), [error, setError] = useState('')
  const [input, setInput] = useState<TextInputRequest | null>(null)
  const [file, setFile] = useState<FileInputRequest | null>(null)
  const [confirm, setConfirm] = useState<{ options: ConfirmOptions; resolve: (yes: boolean) => void } | null>(null)
  useEffect(() => { void Promise.all([prepareFiles(), readSaved()]).then(() => setBooted(true)).catch(error => setError(String(error))) }, [])
  return <>
    <div style={{ position: 'absolute', top: 8, left: 8, zIndex: 5, color: 'white', background: '#111c', padding: 8 }}>
      ローカル検証 / {user}{localUser.isGuest ? '（閲覧のみ）' : ''} · クリック: 編集 / コマをドラッグ: 移動 / Esc: 移動を取消<br />
      左: table-a · 右: table-b / 保存: このブラウザー・ポート内 {error}
    </div>
    {booted && <XRiftContext.Provider value={xr}><UsersContext.Provider value={users}><WorldStorageContext.Provider value={worldStorage}><InstanceEventContext.Provider value={events}>
      <TextInputContext.Provider value={{ requestTextInput: setInput, isActive: Boolean(input) }}><ConfirmContext.Provider value={{ requestConfirm: options => new Promise(resolve => setConfirm({ options, resolve })) }}>
      <FileInputContext.Provider value={{ requestFileInput: setFile, isActive: Boolean(file) }}><SharedFileContext.Provider value={files}>{children}</SharedFileContext.Provider></FileInputContext.Provider>
      </ConfirmContext.Provider></TextInputContext.Provider>
    </InstanceEventContext.Provider></WorldStorageContext.Provider></UsersContext.Provider></XRiftContext.Provider>}
    {input && <div role="dialog" aria-label="テキスト入力" style={overlay}><form key={input.id} onSubmit={event => { event.preventDefault(); const value = new FormData(event.currentTarget).get('value'); setInput(null); if (typeof value === 'string') input.onSubmit(value) }}>
      <p>{input.placeholder}</p><input autoFocus aria-label="入力" name="value" defaultValue={input.initialValue} maxLength={input.maxLength} style={{ width: 420 }} />
      <p><button type="submit">確定</button> <button type="button" onClick={() => { setInput(null); input.onCancel?.() }}>キャンセル</button></p>
    </form></div>}
    {file && <div role="dialog" aria-label="画像ファイル" style={overlay}><input aria-label="画像" type="file" accept={file.accept} multiple={file.multiple} onChange={event => { const selected = Array.from(event.currentTarget.files ?? []); setFile(null); if (selected.length) file.onSelect(selected); else file.onCancel?.() }} /><button onClick={() => { setFile(null); file.onCancel?.() }}>キャンセル</button></div>}
    {confirm && <div role="dialog" aria-label="確認" style={overlay}><p>{confirm.options.message}</p><button onClick={() => { setConfirm(null); confirm.resolve(true) }}>確認する</button> <button onClick={() => { setConfirm(null); confirm.resolve(false) }}>キャンセル</button></div>}
  </>
}
const overlay = { position: 'absolute' as const, top: '25%', left: '30%', padding: 24, background: 'white', color: '#111', zIndex: 10 }
