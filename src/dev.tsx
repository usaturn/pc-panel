/** Development-only SDK bridge; the federation entry imports Item directly. */
import { createRoot } from 'react-dom/client'
import { Canvas } from '@react-three/fiber'
import { ItemProvider } from '@xrift/world-components'
import { Item } from './Item'
import { DevProviders } from './dev/providers'
import { DevGrabs, DevInteraction } from './dev/interaction'
import { query } from './dev/persistence'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')
const panelShift = Number(query.get('panelShift') ?? 0)
createRoot(root).render(<div style={{ width: '100vw', height: '100vh', background: '#182431' }}><DevProviders>
  <Canvas orthographic={query.get('view') === 'overview'} camera={{ zoom: query.get('view') === 'overview' ? 230 : 1, position: query.get('view') === 'overview' ? [1.5, 3, 6] : [0, 2.3, 6], near: .1, far: 100, fov: 45 }} onCreated={({ camera }) => camera.lookAt(0, 1.5, 0)}>
    <ambientLight intensity={1.8} /><directionalLight position={[3, 6, 5]} intensity={2} />
    <gridHelper args={[20, 40, '#385466', '#243744']} />
    <DevGrabs>
      <ItemProvider id="table-a" placedBy={null}><Item position={[-1.8 + panelShift, 2.1, 0]} scale={1} /></ItemProvider>
      <ItemProvider id="table-b" placedBy={null}><Item position={[1.8 + panelShift, 2.1, 0]} scale={1} /></ItemProvider>
      <DevInteraction />
    </DevGrabs>
  </Canvas>
</DevProviders></div>)
