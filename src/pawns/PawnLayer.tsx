import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal, useFrame, useThree } from '@react-three/fiber'
import { Container, Text, type FontFamilies } from '@react-three/uikit'
import { Grabbable, type GrabResultTransform } from '@xrift/world-components'
import { Euler, Group, Matrix4, Quaternion, Vector3 } from 'three'
import type { Dataset, PawnData } from '../domain/types'
import type { PcPanelSession, SessionSnapshot } from '../session/controller'
import type { ActionScope } from '../ui/asyncActions'
import type { PanelActions } from '../ui/usePanelActions'
import { ImagePlane } from '../ui/ImagePlane'
import { PanelButton, colors, shortLabel } from '../ui/PanelButton'
import { localPoseToWorld, worldPoseToLocal } from './placement'

/** Cancel every parent rotation, then apply only world Y rotation toward this viewer. */
function UprightBillboard({ children }: { children: ReactNode }) {
  const ref = useRef<Group>(null)
  const scratch = useRef({ world: new Vector3(), camera: new Vector3(), parent: new Quaternion(), desired: new Quaternion() })
  useFrame(({ camera }) => {
    const object = ref.current; if (!object) return
    const s = scratch.current
    object.getWorldPosition(s.world); camera.getWorldPosition(s.camera)
    const dx = s.camera.x - s.world.x, dz = s.camera.z - s.world.z
    if (dx * dx + dz * dz < .0001) return
    s.desired.setFromEuler(new Euler(0, Math.atan2(dx, dz), 0))
    if (object.parent) { object.parent.getWorldQuaternion(s.parent); s.desired.premultiply(s.parent.invert()) }
    object.quaternion.copy(s.desired)
  })
  return <group ref={ref}>{children}</group>
}
function PawnVisual({ dataset, pawn, tableId, enabled, fonts, actions, ghost = false }: {
  dataset: Dataset; pawn: PawnData; tableId: string; enabled: boolean; fonts: FontFamilies; actions: PanelActions; ghost?: boolean
}) {
  const pc = dataset.pcs.find(candidate => candidate.id === pawn.pcId)
  const [imageReady, setImageReady] = useState('')
  const loadedImage = useCallback(() => setImageReady(pc?.image?.url ?? ''), [pc?.image?.url])
  if (!pc) return null
  return <>
    <mesh position={[0, .035, 0]}><cylinderGeometry args={[.21, .23, .07, 40]} /><meshStandardMaterial color="#25475a" roughness={.55} metalness={.2} /></mesh>
    <mesh position={[0, .074, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[.16, .195, 40]} /><meshBasicMaterial color="#6eb3d2" /></mesh>
    <UprightBillboard>
      <group position={[0, .47, 0]}>
        <mesh position={[0, 0, -.008]}><planeGeometry args={[.54, .62]} /><meshBasicMaterial color="#25313b" transparent opacity={.65} /></mesh>
        {(!pc.image || imageReady !== pc.image.url) && <mesh><circleGeometry args={[.12, 32]} /><meshBasicMaterial color="#718a9a" /></mesh>}
        {pc.image && <group position={[0, 0, .003]}><ImagePlane url={pc.image.url} width={.52} height={.6} onLoad={loadedImage} /></group>}
      </group>
      <group position={[0, .86 + dataset.fields.length * .0175, .018]}>
        <Container pixelSize={.0025} width={220} overflow="hidden"><Container width={220} padding={6} gap={3} backgroundColor="#14202a" flexDirection="column" fontFamilies={fonts}>
          <Container flexDirection="row" alignItems="center" justifyContent="space-between">
            <Text fontFamily="ja" fontSize={15} color={colors.text} maxWidth={175}>{shortLabel(pc.pcName, 'PCName', 24)}</Text>
            {!ghost && <PanelButton id={`${tableId}:pawn:${pawn.id}:delete`} label="×" width={24} height={24} color={colors.red} enabled={enabled} onPress={() => { void actions.confirm(`pawn-delete:${pawn.id}`, { pawnId: pawn.id }, `「${pc.pcName || '未設定のPC'}」のこのコマだけを削除しますか？`, { type: 'pawn.delete', pawnId: pawn.id }) }} />}
          </Container>
          {dataset.fields.map(field => <Container key={field.id} flexDirection="row" justifyContent="space-between" gap={4}>
            <Text fontFamily="ja" fontSize={11} color="#b9cedb" maxWidth={142}>{shortLabel(field.label, '項目', 16)}</Text>
            <Text fontFamily="ja" fontSize={12} color={colors.text}>{pc.values[field.id]}</Text>
          </Container>)}
        </Container></Container>
      </group>
    </UprightBillboard>
  </>
}
function Pawn({ pawn, dataset, state, session, fonts, actions }: {
  pawn: PawnData; dataset: Dataset; state: SessionSnapshot; session: PcPanelSession; fonts: FontFamilies; actions: PanelActions
}) {
  const parent = useRef<Group>(null), [parentMatrix, setParentMatrix] = useState(() => new Matrix4())
  useEffect(() => {
    if (parent.current) { parent.current.updateWorldMatrix(true, false); setParentMatrix(parent.current.matrixWorld.clone()) }
  }, [])
  const moveGuard = useRef<ReturnType<ActionScope['begin']> | undefined>(undefined)
  useEffect(() => { moveGuard.current = actions.begin(`pawn-move:${pawn.id}`, { pawnId: pawn.id }); return () => { moveGuard.current = undefined } }, [session, dataset.id, pawn.id])
  const local = worldPoseToLocal(pawn, parentMatrix)
  const toObject = ([x, y, z]: [number, number, number]) => ({ x, y, z })
  // A grab begun on an old dataset must never target the new selection or resurrect a deleted pawn.
  const onMove = (pose: GrabResultTransform) => {
    const group = parent.current; if (!group) return
    group.updateWorldMatrix(true, false)
    const world = localPoseToWorld({ position: [pose.position.x, pose.position.y, pose.position.z], rotation: [pose.rotation.x, pose.rotation.y, pose.rotation.z] }, group.matrixWorld)
    const guard = moveGuard.current
    if (guard) actions.result(guard.apply({ type: 'pawn.move', pawnId: pawn.id, ...world }))
  }
  const enabled = state.editable && !state.loading
  return <group ref={parent} userData={{ pcPanelPawnPosition: pawn.position }}>
    <Grabbable id={`${state.tableId}:pawn:${pawn.id}:grab`} transform={{ position: toObject(local.position), rotation: toObject(local.rotation), scale: 1 }} enabled={enabled} onMove={onMove} renderGhost={() => <PawnVisual dataset={dataset} pawn={pawn} tableId={state.tableId} enabled={false} fonts={fonts} actions={actions} ghost />}>
      <PawnVisual dataset={dataset} pawn={pawn} tableId={state.tableId} enabled={enabled} fonts={fonts} actions={actions} />
    </Grabbable>
  </group>
}
/** Scene portal removes the item placement transform: moving the panel never moves its pawns. */
export function PawnLayer({ session, state, fonts, actions }: { session: PcPanelSession; state: SessionSnapshot; fonts: FontFamilies | undefined; actions: PanelActions }) {
  const scene = useThree(s => s.scene), dataset = state.activeDataset
  if (!dataset || !fonts) return null
  return createPortal(<group name={`pc-panel-pawns:${state.tableId}`}>
    {dataset.pawns.map(pawn => <Pawn key={`${dataset.id}:${pawn.id}`} dataset={dataset} pawn={pawn} state={state} session={session} fonts={fonts} actions={actions} />)}
  </group>, scene)
}
