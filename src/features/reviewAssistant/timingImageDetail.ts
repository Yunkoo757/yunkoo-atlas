// Coordinates refer to the supplied original. Include the field caption and leave
// the pixels around clipped digits visible. Never infer a price from the position.
export async function timingImageDetail(source: string, box: unknown, original?: Blob): Promise<string> {
  if (typeof Image === 'undefined' || !source.startsWith('data:image/')) return source
  const originalUrl=original ? URL.createObjectURL(original) : undefined
  try {
    const image = new Image()
    image.src = originalUrl ?? source
    await image.decode()
    const {naturalWidth: width, naturalHeight: height} = image
    let x = 0, y = 0, w = width, h = height
    if (Array.isArray(box) && box.length === 4 && box.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000)) {
      const [left, top, right, bottom] = box
      if (right > left && bottom > top) {
        x = Math.max(0, Math.floor((left - 130) * width / 1000))
        y = Math.max(0, Math.floor((top - 100) * height / 1000))
        w = Math.min(width, Math.ceil((right + 130) * width / 1000)) - x
        h = Math.min(height, Math.ceil((bottom + 100) * height / 1000)) - y
      }
    }
    const scale = Math.min(w < width ? 5 : 3, 1600 / w, 1200 / h)
    if (!original && scale <= 1 && w === width && h === height) return source
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const context = canvas.getContext('2d')
    if (!context) return source
    context.imageSmoothingEnabled = false
    context.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height)
    const png = canvas.toDataURL('image/png')
    if (png.length <= 2_200_000) return png
    const jpeg = canvas.toDataURL('image/jpeg', 0.92)
    return jpeg.length <= 2_200_000 ? jpeg : source
  } catch {
    return source
  } finally {
    if (originalUrl) URL.revokeObjectURL(originalUrl)
  }
}
