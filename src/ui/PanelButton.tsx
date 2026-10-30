import { Container, Content, Text } from '@react-three/uikit'
import { Interactable } from '@xrift/world-components'
export const colors = { board: '#111820', cell: '#2b3038', blue: '#244c62', red: '#ed686e', green: '#3ba866', text: '#eef3f5', muted: '#a3b0bb' }
/** Visible UIKit cell and SDK host raycast target share exactly the same layout box. */
export function PanelButton({ id, label, enabled = true, onPress, width = 90, height = 34, color = colors.cell, fontSize = 14, hint }: {
  id: string; label: string; enabled?: boolean; onPress: () => void; width?: number; height?: number; color?: string; fontSize?: number; hint?: string
}) {
  return <Container width={width} height={height} flexShrink={0} alignItems="center" justifyContent="center" paddingX={4}>
    <Content depthWrite={false} width={width} height={height} positionType="absolute">
      <Interactable id={id} enabled={enabled} interactionText={hint ?? label} onInteract={() => { if (enabled) onPress() }}>
        <mesh><boxGeometry args={[width / 100, height / 100, .025]} /><meshBasicMaterial color={enabled ? color : '#202a34'} /></mesh>
      </Interactable>
    </Content>
    {['＋', '−', '×', '▣'].includes(label) ? <ButtonIcon symbol={label} size={fontSize} color={enabled ? colors.text : '#637582'} /> :
      <Text fontFamily="ja" fontSize={fontSize} color={enabled ? colors.text : '#637582'} textAlign="center" maxWidth={width - 8}>{label}</Text>}
  </Container>
}
export function shortLabel(value: string, fallback: string, max = 20): string {
  const characters = Array.from(value)
  return value ? characters.slice(0, max).join('') + (characters.length > max ? '…' : '') : fallback
}

/** The platform Japanese atlas omits these symbols; geometry keeps controls legible. */
function ButtonIcon({ symbol, size, color }: { symbol: string; size: number; color: string }) {
  const stroke = (key: string, x: number, y: number, width: number, height: number, angle = 0) => <mesh key={key} position={[x, y, .02]} rotation={[0, 0, angle]}><planeGeometry args={[width, height]} /><meshBasicMaterial color={color} depthWrite={false} /></mesh>
  const strokes = symbol === '▣' ? [stroke('t', 0, .42, 1, .12), stroke('b', 0, -.42, 1, .12), stroke('l', -.42, 0, .12, 1), stroke('r', .42, 0, .12, 1), stroke('c', 0, 0, .3, .3)] :
    symbol === '×' ? [stroke('a', 0, 0, 1, .14, Math.PI / 4), stroke('b', 0, 0, 1, .14, -Math.PI / 4)] :
      [stroke('h', 0, 0, 1, .14), ...(symbol === '＋' ? [stroke('v', 0, 0, .14, 1)] : [])]
  return <Content width={size} height={size} depthWrite={false} color={color}><group><mesh visible={false}><planeGeometry args={[1, 1]} /><meshBasicMaterial /></mesh>{strokes}</group></Content>
}
