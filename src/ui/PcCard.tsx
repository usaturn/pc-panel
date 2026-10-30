import { useCallback, useState } from 'react'
import { Container, Content, Text } from '@react-three/uikit'
import { Interactable } from '@xrift/world-components'
import type { Dataset, PcData } from '../domain/types'
import type { PanelActions } from './usePanelActions'
import { PanelButton, colors, shortLabel } from './PanelButton'
import { ImagePlane } from './ImagePlane'

export function PcCard({ dataset, pc, index, tableId, enabled, actions, onPawn }: {
  dataset: Dataset; pc: PcData; index: number; tableId: string; enabled: boolean; actions: PanelActions; onPawn: () => void
}) {
  const [imageReady, setImageReady] = useState(''), [imageFailed, setImageFailed] = useState('')
  const loadedImage = useCallback(() => setImageReady(pc.image?.url ?? ''), [pc.image?.url])
  const failedImage = useCallback(() => setImageFailed(pc.image?.url ?? ''), [pc.image?.url])
  const id = (action: string) => `${tableId}:pc:${pc.id}:${action}`
  const removePc = () => {
    const pawns = dataset.pawns.filter(pawn => pawn.pcId === pc.id).map(pawn => pawn.id).sort()
    void actions.confirm(`delete:${pc.id}`, { pcId: pc.id }, `「${pc.pcName || '未設定のPC'}」と連動するコマ${pawns.length}個を削除しますか？`, { type: 'pc.delete', pcId: pc.id }, current => {
      const now = current.pawns.filter(pawn => pawn.pcId === pc.id).map(pawn => pawn.id).sort()
      return pawns.length === now.length && pawns.every((pawn, i) => pawn === now[i])
    })
  }
  return <Container width={304} flexDirection="column" gap={4} flexShrink={0}>
    <Container flexDirection="row" gap={4} height={108}>
      <Container width={104} height={108} backgroundColor={colors.cell} alignItems="center" justifyContent="center">
        {(actions.uploading[pc.id] || !pc.image || imageReady !== pc.image.url) && <Text fontFamily="ja" fontSize={12} color={colors.muted}>{actions.uploading[pc.id] ?? (pc.image ? imageFailed === pc.image.url ? '画像を再登録' : '画像を読込中' : '画像を登録')}</Text>}
        <Content width={100} height={100} positionType="absolute" depthWrite={false} opacity={0}>
          <Interactable id={id('image')} enabled={enabled} interactionText="PNG・JPEG・WebP画像を登録" onInteract={() => { if (enabled) actions.image(pc) }}>
            <mesh><planeGeometry args={[1, 1]} /><meshBasicMaterial transparent opacity={0} depthWrite={false} /></mesh>
          </Interactable>
        </Content>
        {pc.image && <Content width={100} height={100} positionType="absolute" depthWrite={false}>
          <mesh visible={false}><planeGeometry args={[1, 1]} /><meshBasicMaterial /></mesh><ImagePlane url={pc.image.url} width={1} height={1} onLoad={loadedImage} onError={failedImage} />
        </Content>}
        <Container positionType="absolute" positionTop={2} positionRight={2}>
          <PanelButton id={id('image-remove')} label="×" hint="画像を外す（共有ファイルは削除しません）" width={22} height={22} color={colors.red} enabled={enabled && Boolean(pc.image || actions.uploading[pc.id])} onPress={() => actions.removeImage(pc.id)} />
        </Container>
      </Container>
      <Container width={196} flexDirection="column" gap={4}>
        <Container flexDirection="row" gap={4}>
          <Container width={24} height={40} justifyContent="center" alignItems="center" backgroundColor={colors.cell}><Text fontFamily="ja" fontSize={16} color={colors.text}>{index + 1}</Text></Container>
          <PanelButton id={id('plName')} label={shortLabel(pc.plName, 'PLName', 14)} width={124} height={40} enabled={enabled} onPress={() => actions.text(`text:${pc.id}:plName`, pc.plName, { pcId: pc.id }, value => ({ type: 'pc.setText', pcId: pc.id, field: 'plName', value }), 'PL名')} />
          <PanelButton id={id('delete')} label="×" hint="PCと連動するコマを削除" width={40} height={40} color={colors.red} fontSize={24} enabled={enabled} onPress={removePc} />
        </Container>
        <PanelButton id={id('pcName')} label={shortLabel(pc.pcName, 'PCName', 24)} width={196} height={64} fontSize={19} enabled={enabled} onPress={() => actions.text(`text:${pc.id}:pcName`, pc.pcName, { pcId: pc.id }, value => ({ type: 'pc.setText', pcId: pc.id, field: 'pcName', value }), 'PC名')} />
      </Container>
    </Container>
    {dataset.fields.map(field => <Container key={field.id} height={44} flexDirection="row" gap={4}>
      <PanelButton id={id(`field:${field.id}`)} label={shortLabel(field.label, '項目名', 14)} width={104} height={44} enabled={enabled} onPress={() => actions.text(`field:${field.id}`, field.label, { fieldId: field.id }, label => ({ type: 'field.rename', fieldId: field.id, label }), '全PCに共通の項目名')} />
      <PanelButton id={id(`minus:${field.id}`)} label="−" width={40} height={44} color={colors.blue} fontSize={25} enabled={enabled} onPress={() => actions.dispatch({ type: 'value.increment', pcId: pc.id, fieldId: field.id, delta: -1 })} />
      <PanelButton id={id(`value:${field.id}`)} label={String(pc.values[field.id])} width={72} height={44} fontSize={String(pc.values[field.id]).length > 9 ? 12 : 16} enabled={enabled} onPress={() => actions.editValue(pc.id, field.id, pc.values[field.id])} />
      <PanelButton id={id(`plus:${field.id}`)} label="＋" width={76} height={44} color={colors.blue} fontSize={25} enabled={enabled} onPress={() => actions.dispatch({ type: 'value.increment', pcId: pc.id, fieldId: field.id, delta: 1 })} />
    </Container>)}
    <PanelButton id={id('pawn-create')} label={`コマを作成 · ${dataset.pawns.filter(pawn => pawn.pcId === pc.id).length}個`} width={304} height={32} color="#30556a" enabled={enabled} onPress={onPawn} />
  </Container>
}
