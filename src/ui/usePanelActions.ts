import { useEffect, useRef, useState } from 'react'
import { useConfirm, useFileInput, useSharedFile, useTextInputContext } from '@xrift/world-components'
import type { Command, Dataset, PcData } from '../domain/types'
import { parseIntegerInput } from '../domain/commands'
import type { CopyPlacement, PcPanelSession, SessionResult } from '../session/controller'
import { validateImageFile } from './imageFile'
import { createActionScope, type ActionEntity, type ActionScope } from './asyncActions'

export function usePanelActions(session: PcPanelSession) {
  const { requestTextInput } = useTextInputContext(), { requestConfirm } = useConfirm()
  const { requestFileInput } = useFileInput(), { uploadSharedFile } = useSharedFile()
  const scope = useRef<ActionScope | null>(null)
  const [message, setMessage] = useState(''), [uploading, setUploading] = useState<Record<string, string>>({})
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true; scope.current = createActionScope(session)
    return () => { mounted.current = false; scope.current?.dispose(); scope.current = null }
  }, [session])
  useEffect(() => {
    let previous = session.getSnapshot().activeDataset?.id
    return session.subscribe(() => { const next = session.getSnapshot().activeDataset?.id; if (next !== previous) { setUploading({}); setMessage(''); previous = next } })
  }, [session])
  const notify = (text: string) => { if (mounted.current) setMessage(text) }
  const result = (value: SessionResult<unknown>) => { notify(value.ok ? '' : value.error); return value.ok }
  const run = async (task: Promise<SessionResult<unknown>>) => { try { result(await task) } catch (error) { notify(error instanceof Error ? error.message : String(error)) } }
  const begin = (key: string, entity?: ActionEntity, allowEmpty = false) => scope.current?.begin(key, entity, allowEmpty)
  const dispatch = (command: Command) => result(session.dispatch(command))
  const text = (key: string, initialValue: string, entity: ActionEntity, make: (value: string) => Command | null, placeholder: string) => {
    const pending = begin(key, entity); if (!pending?.current()) return
    requestTextInput({ id: `${session.getSnapshot().tableId}:${key}`, initialValue, placeholder, onSubmit: value => {
      if (!pending.current()) { notify('入力先が変更または削除されました。入力し直してください'); return }
      const command = make(value)
      if (command) result(pending.apply(command))
    } })
  }
  const confirm = async (key: string, entity: ActionEntity, message: string, command: Command, stillValid?: (dataset: Dataset) => boolean) => {
    const pending = begin(key, entity); if (!pending?.current()) return
    try {
      if (!await requestConfirm({ title: '削除の確認', message, confirmLabel: '削除する', cancelLabel: '戻る' })) return
      const dataset = session.getSnapshot().activeDataset
      if (!pending.current() || !dataset || stillValid && !stillValid(dataset)) { notify('確認中に対象が変わりました。内容を確認してやり直してください'); return }
      result(pending.apply(command))
    } catch (error) { notify(error instanceof Error ? error.message : String(error)) }
  }
  const image = (pc: PcData) => {
    const key = `image:${pc.id}`, pending = begin(key, { pcId: pc.id }); if (!pending?.current()) return
    const clearProgress = () => { if (mounted.current && pending.current()) setUploading(previous => { const next = { ...previous }; delete next[pc.id]; return next }) }
    clearProgress()
    requestFileInput({ id: `${session.getSnapshot().tableId}:${key}`, accept: '.png,.jpg,.jpeg,.webp', maxSize: 10 * 1024 * 1024, multiple: false,
      onCancel: clearProgress,
      onError: error => { clearProgress(); if (pending.current()) notify(error.message) },
      onSelect: files => { void (async () => {
        if (!pending.current() || !files[0]) return
        const file = files[0]
        try {
          await validateImageFile(file)
          if (!pending.current()) return
          if (mounted.current) setUploading(previous => ({ ...previous, [pc.id]: '登録中…' }))
          const registered = await uploadSharedFile(file, progress => { if (mounted.current && pending.current()) setUploading(previous => ({ ...previous, [pc.id]: `${Math.round(progress)}%` })) })
          result(pending.apply({ type: 'pc.setImage', pcId: pc.id, image: { fileId: registered.id, url: registered.publicUrl } }))
        } catch (error) { if (pending.current()) notify(`画像登録に失敗しました。前の画像は保持しています。${error instanceof Error ? error.message : String(error)}`) }
        finally { clearProgress() }
      })() },
    })
  }
  const removeImage = (pcId: string) => { const pending = begin(`image:${pcId}`, { pcId }); if (pending) result(pending.apply({ type: 'pc.setImage', pcId, image: null })); setUploading(previous => { const next = { ...previous }; delete next[pcId]; return next }) }
  const editValue = (pcId: string, fieldId: string, value: number) => text(`value:${pcId}:${fieldId}`, String(value), { pcId, fieldId }, next => {
    const number = parseIntegerInput(next)
    if (number === null) { notify('符号付きの整数を入力してください。空欄・小数・安全な整数の範囲外は保存できません'); return null }
    return { type: 'value.set', pcId, fieldId, value: number }
  }, '整数（例: -2、+10）')
  const datasetName = (kind: 'create' | 'duplicate', source: Dataset | null, offset: CopyPlacement) => {
    const initial = session.getSnapshot(), pending = begin(`dataset:${kind}`, {}, true)
    if (!initial.editable || initial.loading) return
    requestTextInput({ id: `${initial.tableId}:dataset:${kind}`, initialValue: kind === 'duplicate' && source ? `${source.name} のコピー` : '', placeholder: '保存データの名前', onSubmit: value => {
      const current = session.getSnapshot()
      if (current.tableId !== initial.tableId || !pending?.current() || current.activeDataset?.id !== initial.activeDataset?.id) { notify('保存データが切り替わりました。もう一度操作してください'); return }
      if (!value.trim()) { notify('保存データの名前を入力してください'); return }
      void run(kind === 'create' ? session.createNamedDataset(value) : session.duplicateDataset(source!.id, value, offset))
    } })
  }
  return { message, uploading, notify, result, run, dispatch, begin, text, confirm, image, removeImage, editValue, datasetName }
}
export type PanelActions = ReturnType<typeof usePanelActions>
