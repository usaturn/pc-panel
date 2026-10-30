import { useEffect, useState } from 'react'
import { Container, Text, type FontFamilies } from '@react-three/uikit'
import { useThree } from '@react-three/fiber'
import { makeSortCommand } from '../domain/commands'
import type { Dataset, Vec3 } from '../domain/types'
import { LIMITS } from '../domain/types'
import type { PcPanelSession, SessionSnapshot } from '../session/controller'
import { copyOffset, findSpawnPosition } from '../pawns/placement'
import { PanelButton, colors, shortLabel } from './PanelButton'
import { PcCard } from './PcCard'
import type { PanelActions } from './usePanelActions'

const statusLabels = { loading: '読込中', saved: '保存済み', pending: '未保存 · 共有中', saving: '保存中…', error: '保存・読込に失敗' }
export function PcPanel({ session, state, fonts, actions }: { session: PcPanelSession; state: SessionSnapshot; fonts: FontFamilies | undefined; actions: PanelActions }) {
  const camera = useThree(s => s.camera), scene = useThree(s => s.scene)
  const [page, setPage] = useState(0), [showLibrary, setShowLibrary] = useState(false), [libraryPage, setLibraryPage] = useState(0)
  const [fontTimedOut, setFontTimedOut] = useState(false)
  useEffect(() => { const timer = setTimeout(() => setFontTimedOut(true), 15000); return () => clearTimeout(timer) }, [])
  useEffect(() => { setPage(0) }, [state.activeDataset?.id])
  const dataset = state.activeDataset, enabled = Boolean(fonts && state.editable && !state.loading)
  const pageCount = Math.max(1, Math.ceil((dataset?.pcs.length ?? 0) / 3)), safePage = Math.min(page, pageCount - 1)
  const visibleIds = dataset?.order.slice(safePage * 3, safePage * 3 + 3) ?? []
  const width = Math.max(380, visibleIds.length * 312 + 68)
  const id = (action: string) => `${state.tableId}:panel:${action}`
  const visiblePawns = () => {
    const positions: { position: Vec3 }[] = []
    scene.traverse(object => { const position: unknown = object.userData.pcPanelPawnPosition; if (Array.isArray(position) && position.length === 3 && position.every(value => typeof value === 'number' && Number.isFinite(value))) positions.push({ position: position as Vec3 }) })
    return positions
  }
  const spawn = () => { camera.updateWorldMatrix(true, false); return findSpawnPosition(camera.matrixWorld, [...(session.getSnapshot().activeDataset?.pawns ?? []), ...visiblePawns()]) }
  const offset = (source: Dataset) => copyOffset(source.pawns, spawn(), [...(session.getSnapshot().activeDataset?.pawns ?? []), ...visiblePawns()])
  const button = (action: string, label: string, onPress: () => void, available = enabled, color = colors.cell, buttonWidth = 68) => <PanelButton key={action} id={id(action)} label={label} width={buttonWidth} height={29} fontSize={12} color={color} enabled={available} onPress={onPress} />
  if (!fonts) return <Container pixelSize={.003} width={376} height={150} overflow="hidden"><Container width={376} height={150} backgroundColor={colors.board} padding={20} alignItems="center" justifyContent="center">
    <Text fontSize={15} color={fontTimedOut ? '#ff9393' : '#dce9ef'}>{fontTimedOut ? 'Japanese font unavailable. Reload to retry.\nControls are disabled.' : 'Loading Japanese font…\nControls will appear when ready.'}</Text>
  </Container></Container>
  const saves = Object.values(state.library.datasets).filter(save => !save.deleted).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const savePageCount = Math.max(1, Math.ceil(saves.length / 5)), savePage = Math.min(libraryPage, savePageCount - 1)
  const addPc = () => {
    if (!dataset) return
    if (dataset.pcs.length >= LIMITS.pcs) { actions.notify(`PCは${LIMITS.pcs}人までです`); return }
    actions.dispatch({ type: 'pc.add', pc: { id: crypto.randomUUID(), plName: '', pcName: '', image: null, values: Object.fromEntries(dataset.fields.map(field => [field.id, 0])) } })
    setPage(Math.floor(dataset.pcs.length / 3))
  }
  const addField = () => {
    if (!dataset) return
    if (dataset.fields.length >= LIMITS.fields) { actions.notify(`項目は${LIMITS.fields}行までです`); return }
    actions.dispatch({ type: 'field.add', field: { id: crypto.randomUUID(), label: '' } })
  }
  const deleteField = () => {
    if (!dataset || dataset.fields.length <= 1) { actions.notify('並べ替え基準の先頭項目は残します'); return }
    const field = dataset.fields[dataset.fields.length - 1]
    void actions.confirm(`field-delete:${field.id}`, { fieldId: field.id }, `末尾の項目「${field.label || '未設定'}」と全PCのこの値を削除しますか？`, { type: 'field.delete', fieldId: field.id }, current => current.fields[current.fields.length - 1]?.id === field.id)
  }
  // A finite parent clip avoids the UIKit shader's huge unbounded-plane sentinel.
  return <Container pixelSize={.003} width={width} overflow="hidden"><Container width={width} flexDirection="column" gap={8} backgroundColor={colors.board} padding={10} fontFamilies={fonts}>
    <Container flexDirection="row" gap={8} alignItems="center" justifyContent="space-between">
      <Text fontFamily="ja" fontSize={17} color={colors.text}>PC PANEL</Text>
      <Text fontFamily="ja" fontSize={12} color={state.status === 'saved' ? '#82d4a4' : '#f2c37f'}>{statusLabels[state.status]}</Text>
    </Container>
    <Container flexDirection="row" flexWrap="wrap" gap={4}>
      {button('dataset-new', '新規', () => actions.datasetName('create', dataset, [1, 0, 1]))}
      {button('dataset-list', showLibrary ? '一覧を閉じる' : '保存一覧', () => setShowLibrary(!showLibrary), !state.loading, colors.cell, 82)}
      {button('dataset-rename', '名前変更', () => { if (dataset) actions.text('dataset-name', dataset.name, {}, name => ({ type: 'dataset.rename', name }), '保存データの名前') }, enabled && Boolean(dataset))}
      {button('dataset-copy', '別名で複製', () => { if (dataset) actions.datasetName('duplicate', dataset, offset) }, enabled && Boolean(dataset), colors.cell, 82)}
      {button('dataset-delete', '削除', () => { if (dataset) void actions.confirm('dataset-delete', {}, `保存データ「${dataset.name}」を削除しますか？`, { type: 'dataset.delete' }, current => current.name === dataset.name) }, enabled && Boolean(dataset), colors.red)}
      {button('save', state.status === 'error' ? '再試行' : '今すぐ保存', () => { void actions.run(state.status === 'error' ? session.retrySave() : session.flush()) }, enabled, colors.blue, 82)}
    </Container>
    <Text fontFamily="ja" fontSize={12} color={colors.muted}>{dataset ? `${shortLabel(dataset.name, '無題', 40)}  ·  ${dataset.pcs.length}/${LIMITS.pcs} PC  ·  ${dataset.pawns.length}/${LIMITS.pawns} コマ` : '保存一覧から復元するか、新しいデータを作成してください'}</Text>
    {showLibrary && <Container flexDirection="column" gap={4} backgroundColor="#1c2732" padding={6}>
      <Text fontFamily="ja" fontSize={11} color={colors.muted}>別の卓のデータは独立したコピーとして開きます</Text>
      {saves.slice(savePage * 5, savePage * 5 + 5).map(save => button(`open:${save.id}`, `${shortLabel(save.name, '無題', 35)} · ${save.id.slice(-6)}${save.id === dataset?.id ? '（選択中）' : save.homeTableId === state.tableId ? '' : '（複製して復元）'}`, () => { void actions.run(session.activateDataset(save.id, offset)) }, enabled, save.id === dataset?.id ? colors.blue : colors.cell, width - 32))}
      <Container flexDirection="row" gap={4}>
        {button('list-prev', '前へ', () => setLibraryPage(savePage - 1), savePage > 0)}
        <Text fontFamily="ja" fontSize={12} color={colors.text}>{savePage + 1} / {savePageCount}</Text>
        {button('list-next', '次へ', () => setLibraryPage(savePage + 1), savePage + 1 < savePageCount)}
      </Container>
    </Container>}
    {dataset && <Container flexDirection="row" gap={8}>
      <Container width={48} flexDirection="column" gap={4}>
        <PanelButton id={id('pc-add')} label="▣" hint="新しいPCを追加" width={48} height={48} color={colors.green} fontSize={26} enabled={enabled} onPress={addPc} />
        <PanelButton id={id('sort')} label=">>" hint="先頭項目の降順で並べ替え（同値は順序維持）" width={48} height={42} color="#284c3d" fontSize={22} enabled={enabled} onPress={() => actions.dispatch(makeSortCommand(dataset))} />
        <PanelButton id={id('field-remove')} label="−" hint="末尾の共通項目を削除" width={48} height={42} color={colors.blue} fontSize={24} enabled={enabled} onPress={deleteField} />
        <PanelButton id={id('field-add')} label="＋" hint="共通項目を末尾に追加" width={48} height={42} color={colors.blue} fontSize={24} enabled={enabled} onPress={addField} />
        <Text fontFamily="ja" fontSize={10} color={colors.muted}>{`${dataset.fields.length}\n/ ${LIMITS.fields}行`}</Text>
      </Container>
      {visibleIds.map((pcId, index) => {
        const pc = dataset.pcs.find(candidate => candidate.id === pcId)!
        return <PcCard key={pc.id} tableId={state.tableId} dataset={dataset} pc={pc} index={safePage * 3 + index} enabled={enabled} actions={actions} onPawn={() => {
          if (dataset.pawns.length >= LIMITS.pawns) { actions.notify(`コマは${LIMITS.pawns}個までです`); return }
          actions.dispatch({ type: 'pawn.create', pawn: { id: crypto.randomUUID(), pcId: pc.id, position: spawn(), rotation: [0, 0, 0] } })
        }} />
      })}
      {!visibleIds.length && <Container width={304} height={180} justifyContent="center" alignItems="center"><Text fontFamily="ja" fontSize={15} color={colors.muted}>左上の緑のボタンでPCを追加</Text></Container>}
    </Container>}
    {dataset && <Container flexDirection="row" gap={6} alignItems="center">
      {button('pc-prev', '前のPC', () => setPage(safePage - 1), safePage > 0)}
      <Text fontFamily="ja" fontSize={11} color={colors.muted}>{`${safePage + 1} / ${pageCount} ページ · コマは G で移動`}</Text>
      {button('pc-next', '次のPC', () => setPage(safePage + 1), safePage + 1 < pageCount)}
    </Container>}
    {!state.editable && <Text fontFamily="ja" fontSize={12} color="#efc888">ゲストは閲覧のみです。ログイン済みの参加者が編集できます。</Text>}
    <Text fontFamily="ja" fontSize={10} color={colors.muted}>保存データ・画像は公開読み取りです。「保存済み」を確認して退出してください。</Text>
    {(actions.message || state.error) && <Text fontFamily="ja" fontSize={12} color="#ffadb0" maxWidth={width - 20}>{[actions.message, state.error].filter(Boolean).join('\n')}</Text>}
  </Container></Container>
}
