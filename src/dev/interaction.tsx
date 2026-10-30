import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useThree } from '@react-three/fiber'
import { GrabbableContext, LAYERS, type GrabbableContextValue, type GrabbableEntry } from '@xrift/world-components'
import { Text as VanillaText } from '@pmndrs/uikit'
import { Box3, Group, Mesh, Plane, Raycaster, Vector2, Vector3, type Object3D } from 'three'
import { registeredObjects } from './providers'
import { observedLibrary, readSaved, traffic } from './transport'

const entries = new Map<string, GrabbableEntry>(), listeners = new Set<() => void>()
let grabbed: string | null = null
function setGrabbed(id: string | null) { grabbed = id; listeners.forEach(listener => listener()) }
const grabs: GrabbableContextValue = { registerGrabbable: (id, entry) => { entries.set(id, entry) }, unregisterGrabbable: id => { entries.delete(id); if (grabbed === id) setGrabbed(null) }, getGrabbedId: () => grabbed, subscribeGrabbedId: listener => { listeners.add(listener); return () => { listeners.delete(listener) } } }
export function DevGrabs({ children }: { children: ReactNode }) { return <GrabbableContext.Provider value={grabs}>{children}</GrabbableContext.Provider> }
function visible(object: Object3D) { for (let current: Object3D | null = object; current; current = current.parent) if (!current.visible) return false; return true }
export function DevInteraction() {
  const { camera, scene, gl } = useThree()
  const [ghost, setGhost] = useState<{ entry: GrabbableEntry; pose: ReturnType<GrabbableEntry['getTransform']> } | null>(null)
  const ghostGroup = useRef<Group>(null)
  useEffect(() => {
    const ray = new Raycaster(), plane = new Plane(), start = new Vector3(), delta = new Vector3()
    let held: { id: string; entry: GrabbableEntry; pose: ReturnType<GrabbableEntry['getTransform']>; moved: boolean } | null = null
    let suppressClick = false
    const aim = (x: number, y: number) => { const rect = gl.domElement.getBoundingClientRect(); ray.setFromCamera(new Vector2((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1), camera) }
    const targetAt = (x: number, y: number) => {
      aim(x, y); ray.layers.enableAll()
      for (const hit of ray.intersectObjects([...registeredObjects], true)) {
        let object: Object3D | null = hit.object
        while (object && !registeredObjects.has(object)) object = object.parent
        if (object && visible(object)) return object
      }
      return null
    }
    const project = (position: Vector3) => { const rect = gl.domElement.getBoundingClientRect(); position.project(camera); return { x: rect.left + (position.x + 1) / 2 * rect.width, y: rect.top + (1 - position.y) / 2 * rect.height, z: position.z } }
    const targets = () => { scene.updateMatrixWorld(true); return [...registeredObjects].map(object => { const point = project(new Box3().setFromObject(object).getCenter(new Vector3())); return { id: String(object.userData.id), label: String(object.userData.interactionText), enabled: object.userData.enabled === true, ...point, visible: point.z >= -1 && point.z <= 1 && targetAt(point.x, point.y) === object } }) }
    const snapshot = () => {
      const texts: string[] = [], images: { url: string; width: number; height: number }[] = [], pawns: number[][] = []
      scene.traverse(object => {
        if (object instanceof VanillaText) texts.push(String(object.properties.value.text ?? ''))
        if (Array.isArray(object.userData.pcPanelPawnPosition)) pawns.push([...object.userData.pcPanelPawnPosition])
        if (object instanceof Mesh) for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          if ('map' in material && material.map && typeof material.map === 'object' && 'image' in material.map) { const image = material.map.image as HTMLImageElement; if (image?.src?.includes('/__pc_panel_files/')) images.push({ url: image.src, width: image.width, height: image.height }) }
        }
      })
      return { library: observedLibrary(), texts, images, pawns, trafficCount: traffic.length, grabbed }
    }
    const probe = { targets, snapshot, saved: readSaved, grabs: () => [...entries].map(([id, entry]) => { const pose = entry.getTransform(); return { id, pose, ...project(new Vector3(pose.position.x, pose.position.y + .47, pose.position.z)) } }) }
    window.__PC_PANEL_DEV__ = probe
    const click = (event: MouseEvent) => { if (suppressClick) { suppressClick = false; return } const target = targetAt(event.clientX, event.clientY); if (target?.userData.enabled === true && typeof target.userData.onInteract === 'function') target.userData.onInteract(String(target.userData.id)) }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || targetAt(event.clientX, event.clientY)) return
      aim(event.clientX, event.clientY); ray.layers.set(LAYERS.GRABBABLE)
      for (const hit of ray.intersectObjects(scene.children, true)) {
        if (!visible(hit.object)) continue
        let object: Object3D | null = hit.object
        while (object && typeof object.userData.__xriftGrabbableId !== 'string') object = object.parent
        const id = object?.userData.__xriftGrabbableId as string | undefined, entry = id ? entries.get(id) : undefined
        if (!id || !entry) continue
        const pose = entry.getTransform()
        held = { id, entry, pose, moved: false }
        plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), hit.point)
        ray.ray.intersectPlane(plane, start)
        delta.set(0, 0, 0); setGrabbed(id); setGhost({ entry, pose }); gl.domElement.setPointerCapture(event.pointerId)
        return
      }
    }
    const move = (event: PointerEvent) => {
      if (!held) return
      aim(event.clientX, event.clientY)
      const hit = ray.ray.intersectPlane(plane, new Vector3()); if (!hit) return
      delta.copy(hit).sub(start); if (delta.length() > .01) held.moved = true
      ghostGroup.current?.position.set(held.pose.position.x + delta.x, held.pose.position.y + delta.y, held.pose.position.z + delta.z)
    }
    const finish = (commit: boolean) => {
      const previous = held; held = null; setGrabbed(null); setGhost(null)
      if (!previous) return
      suppressClick = true
      if (commit && previous.moved && entries.get(previous.id) === previous.entry) previous.entry.onMove({ position: { x: previous.pose.position.x + delta.x, y: previous.pose.position.y + delta.y, z: previous.pose.position.z + delta.z }, rotation: previous.pose.rotation })
    }
    const up = () => finish(true), cancel = () => finish(false), key = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel() }
    gl.domElement.addEventListener('click', click); gl.domElement.addEventListener('pointerdown', down); gl.domElement.addEventListener('pointermove', move); gl.domElement.addEventListener('pointerup', up); gl.domElement.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key)
    return () => { cancel(); delete window.__PC_PANEL_DEV__; gl.domElement.removeEventListener('click', click); gl.domElement.removeEventListener('pointerdown', down); gl.domElement.removeEventListener('pointermove', move); gl.domElement.removeEventListener('pointerup', up); gl.domElement.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key) }
  }, [camera, scene, gl])
  return ghost && <group ref={ghostGroup} position={[ghost.pose.position.x, ghost.pose.position.y, ghost.pose.position.z]} rotation={[ghost.pose.rotation.x, ghost.pose.rotation.y, ghost.pose.rotation.z]} scale={ghost.pose.scale}>{ghost.entry.renderGhost()}</group>
}
declare global { interface Window { __PC_PANEL_DEV__?: { targets(): { id: string; label: string; enabled: boolean; visible: boolean; x: number; y: number }[]; snapshot(): unknown; saved(): Promise<unknown>; grabs(): unknown[] } } }
