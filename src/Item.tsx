import { useDefaultFont } from '@xrift/world-components'
import { usePcPanelSession } from './session/usePcPanelSession'
import { PcPanel } from './ui/PcPanel'
import { usePanelActions } from './ui/usePanelActions'
import { PawnLayer } from './pawns/PawnLayer'

export interface ItemProps { position?: [number, number, number]; scale?: number }
/** Production entry uses only standard platform contexts; development connects those same contexts. */
export function Item({ position = [0, 1.5, 0], scale = 1 }: ItemProps) {
  const { session, state } = usePcPanelSession()
  const fonts = useDefaultFont(['ja'])
  const actions = usePanelActions(session)
  return <>
    <group position={position} scale={scale} name="pc-panel">
      <PcPanel session={session} state={state} fonts={fonts} actions={actions} />
    </group>
    <PawnLayer session={session} state={state} fonts={fonts} actions={actions} />
  </>
}
