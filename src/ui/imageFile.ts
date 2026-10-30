/** Validate the selected bytes before upload; filename and browser MIME alone are insufficient. */
export async function validateImageFile(file: File): Promise<void> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size === 0 || file.size > 10 * 1024 * 1024) throw new Error('10 MiB以下のPNG・JPEG・WebP画像を選んでください')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))
  if (file.type === 'image/png') {
    if (ascii(1, 3) !== 'PNG' || bytes[0] !== 137) throw new Error('PNG画像の形式を確認できません')
    const view = new DataView(bytes.buffer)
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = view.getUint32(offset), tag = ascii(offset + 4, 4)
      if (tag === 'acTL') throw new Error('アニメーション画像は使えません。静止画像を選んでください')
      offset += length + 12
    }
  } else if (file.type === 'image/webp') {
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WEBP') throw new Error('WebP画像の形式を確認できません')
    const view = new DataView(bytes.buffer)
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const length = view.getUint32(offset + 4, true), tag = ascii(offset, 4)
      if (tag === 'ANIM' || tag === 'ANMF' || tag === 'VP8X' && Boolean(bytes[offset + 8] & 2)) throw new Error('アニメーション画像は使えません。静止画像を選んでください')
      offset += length + 8 + length % 2
    }
  } else if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw new Error('JPEG画像の形式を確認できません')
  const bitmap = await createImageBitmap(file)
  const valid = bitmap.width > 0 && bitmap.height > 0 && bitmap.width <= 8192 && bitmap.height <= 8192 && bitmap.width * bitmap.height <= 32 * 1024 * 1024
  bitmap.close()
  if (!valid) throw new Error('画像は各辺8192px以下、合計3200万画素以下にしてください')
}
