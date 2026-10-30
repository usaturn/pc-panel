import { useEffect, useState } from 'react'
import { DoubleSide, SRGBColorSpace, Texture, TextureLoader } from 'three'

interface LoadedImage { texture: Texture; aspect: number }
interface ImageEntry { users: number; promise: Promise<LoadedImage> }
const images = new Map<string, ImageEntry>()
/** The panel and up to 64 linked pawns share one GPU texture per image URL. */
function acquireImage(url: string) {
  let entry = images.get(url)
  if (!entry) {
    const promise = new Promise<LoadedImage>((resolve, reject) => {
      new TextureLoader().load(url, texture => {
        texture.colorSpace = SRGBColorSpace
        const image = texture.image as { width: number; height: number }
        resolve({ texture, aspect: image.width / image.height })
      }, undefined, reject)
    })
    entry = { users: 0, promise }; images.set(url, entry)
  }
  entry.users++
  const acquired = entry
  return { promise: acquired.promise, release() {
    if (--acquired.users === 0) {
      if (images.get(url) === acquired) images.delete(url)
      void acquired.promise.then(image => image.texture.dispose(), () => {})
    }
  } }
}
/** No Suspense boundary: a missing image never removes character text or stats. */
export function ImagePlane({ url, width, height, onError, onLoad }: { url: string; width: number; height: number; onError?: () => void; onLoad?: () => void }) {
  const [loaded, setLoaded] = useState<(LoadedImage & { url: string }) | null>(null)
  useEffect(() => {
    let cancelled = false
    const image = acquireImage(url)
    void image.promise.then(result => {
      if (!cancelled) { setLoaded({ ...result, url }); onLoad?.() }
    }, () => { if (!cancelled) { setLoaded(null); onError?.() } })
    return () => { cancelled = true; image.release() }
  }, [url, onError, onLoad])
  if (!loaded || loaded.url !== url) return null
  const w = Math.min(width, height * loaded.aspect), h = Math.min(height, width / loaded.aspect)
  return <mesh><planeGeometry args={[w, h]} /><meshBasicMaterial map={loaded.texture} transparent side={DoubleSide} toneMapped={false} depthWrite={false} /></mesh>
}
