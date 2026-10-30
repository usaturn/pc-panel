import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { Vec3 } from '../domain/types'
export interface Pose { position: Vec3; rotation: Vec3 }
function poseMatrix(pose: Pose): Matrix4 {
  return new Matrix4().compose(new Vector3(...pose.position), new Quaternion().setFromEuler(new Euler(...pose.rotation)), new Vector3(1, 1, 1))
}
function decompose(matrix: Matrix4): Pose {
  const position = new Vector3(), quaternion = new Quaternion(), scale = new Vector3()
  matrix.decompose(position, quaternion, scale)
  const rotation = new Euler().setFromQuaternion(quaternion)
  return { position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] }
}
/** SDK Grabbable onMove is parent-local; the journal always stores world coordinates. */
export function localPoseToWorld(pose: Pose, parent: Matrix4): Pose { return decompose(parent.clone().multiply(poseMatrix(pose))) }
export function worldPoseToLocal(pose: Pose, parent: Matrix4): Pose { return decompose(parent.clone().invert().multiply(poseMatrix(pose))) }
/** Placement policy stays separate from rendering so a future map adapter can replace it. */
export function findSpawnPosition(camera: Matrix4, pawns: readonly { position: Vec3 }[]): Vec3 {
  const origin = new Vector3().setFromMatrixPosition(camera)
  const forward = new Vector3(0, 0, -1).transformDirection(camera); forward.y = 0
  if (forward.lengthSq() < .01) forward.set(0, 0, -1)
  forward.normalize()
  const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0))
  const center = origin.addScaledVector(forward, 1.7); center.y = Math.max(.05, center.y - 1.3)
  for (let row = 0; ; row++) {
    for (let column = -row; column <= row; column++) {
      const candidate = center.clone().addScaledVector(right, column * .5).addScaledVector(forward, row * .5)
      if (pawns.every(pawn => candidate.distanceTo(new Vector3(...pawn.position)) >= .42)) return candidate.toArray()
    }
  }
}
export function copyOffset(pawns: readonly { position: Vec3 }[], destination: Vec3, visible: readonly { position: Vec3 }[] = []): Vec3 {
  if (!pawns.length) return [1, 0, 1]
  const center = pawns.reduce((sum, pawn) => sum.add(new Vector3(...pawn.position)), new Vector3()).multiplyScalar(1 / pawns.length)
  const offset = new Vector3(...destination).sub(center)
  const obstacles = [...pawns, ...visible]
  while (pawns.some(pawn => obstacles.some(previous => new Vector3(...pawn.position).add(offset).distanceTo(new Vector3(...previous.position)) < .42))) offset.x += .55
  return offset.toArray()
}
