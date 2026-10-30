import { expect, it } from 'vitest'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import { localPoseToWorld, worldPoseToLocal, findSpawnPosition } from './placement'
import type { PawnData } from '../domain/types'

// Prevent a parent transform from silently corrupting saved world positions or coupling other pawns to a panel move.
it('round trips a dropped pawn through a translated rotated scaled parent without mutating other placements', () => {
  const parent = new Matrix4().compose(new Vector3(8, 2, -3), new Quaternion().setFromEuler(new Euler(.2, 1.1, -.3)), new Vector3(2, 2, 2))
  const saved: PawnData = { id: 'pawn-a', pcId: 'pc', position: [4, 1, -2], rotation: [0, .5, 0] }
  const untouched = { ...saved, id: 'pawn-b', position: [20, 0, 1] }
  const original = structuredClone(untouched)
  const local = worldPoseToLocal(saved, parent)
  expect(new Vector3(...local.position).distanceTo(new Vector3(...saved.position))).toBeGreaterThan(1)
  const world = localPoseToWorld(local, parent)
  world.position.forEach((value, i) => expect(value).toBeCloseTo(saved.position[i], 8))
  const expected = new Quaternion().setFromEuler(new Euler(...saved.rotation))
  expect(Math.abs(expected.dot(new Quaternion().setFromEuler(new Euler(...world.rotation))))).toBeCloseTo(1, 8)
  expect(untouched).toEqual(original)
  // Restore the same saved position against a changed panel transform.
  const nextParent = new Matrix4().makeTranslation(-13, 0, 2)
  const restored = localPoseToWorld(worldPoseToLocal(world, nextParent), nextParent)
  restored.position.forEach((value, i) => expect(value).toBeCloseTo(saved.position[i], 8))
})
// Prevent new pawns from silently occupying exactly the same saved location as an existing pawn.
it('places successive pawns in front of the viewer with separate world positions', () => {
  const camera = new Matrix4().makeTranslation(3, 1.6, 5)
  const first = findSpawnPosition(camera, [])
  const next = findSpawnPosition(camera, [{ position: first }])
  expect(new Vector3(...first).distanceTo(new Vector3(...next))).toBeGreaterThan(.3)
  expect(first[2]).toBeLessThan(5)
})
// Prevent a copied arrangement from silently occupying the original pawn locations when its center matches the destination.
it('moves a copied arrangement without overlapping its original pawns', async () => {
  const { copyOffset } = await import('./placement')
  const source = [{ position: [-.5, 0, 0] as [number, number, number] }, { position: [.5, 0, 0] as [number, number, number] }]
  const original = structuredClone(source), offset = copyOffset(source, [0, 0, 0])
  for (const pawn of source) for (const previous of source) {
    expect(new Vector3(...pawn.position).add(new Vector3(...offset)).distanceTo(new Vector3(...previous.position))).toBeGreaterThanOrEqual(.42)
  }
  expect(source).toEqual(original)
})
