import { getJournalBridge } from '@/storage/runtime'

const ASSET_PATTERN = /journal-asset:\/\/([a-zA-Z0-9._-]+)/g
const MAX_VISION_IMAGES = 3
const MAX_DIMENSION = 1280
const JPEG_QUALITY = 0.82

/** 从交易或案例正文中提取所有本地截图附件 ID（去重保序） */
export function extractTradeAssetIds(noteHtml: string | null | undefined): string[] {
  if (!noteHtml) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const match of noteHtml.matchAll(ASSET_PATTERN)) {
    const id = match[1]
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

async function compressImageBytesToDataUrl(bytes: Uint8Array, mime: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return null
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: mime || 'image/png' })
  const objectUrl = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('image decode failed'))
      el.src = objectUrl
    })
    const scale = Math.min(1, MAX_DIMENSION / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale))
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY)
    return dataUrl.startsWith('data:image/jpeg;base64,') ? dataUrl : null
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/** 读取并压缩当前交易/案例正文中的盘面截图（最多 3 张），用于多模态模型看图复盘 */
export async function loadTradeVisionImages(noteHtml: string | null | undefined, maxCount = MAX_VISION_IMAGES): Promise<string[]> {
  const images = await loadTradeVisionAssets(extractTradeAssetIds(noteHtml).slice(0, maxCount))
  return images.map(image => image.dataUrl)
}

export async function loadTradeVisionAssets(ids: readonly string[], isCurrent = () => true): Promise<Array<{ id: string; dataUrl: string }>> {
  const bridge = getJournalBridge()
  if (!bridge?.getAssetBytes) return []
  const results: Array<{ id: string; dataUrl: string }> = []
  for (const id of ids) {
    if (!isCurrent()) break
    try {
      const asset = await bridge.getAssetBytes(id)
      if (!asset?.bytes?.byteLength) continue
      const dataUrl = await compressImageBytesToDataUrl(asset.bytes, asset.mime)
      if (dataUrl && dataUrl.length <= 2_200_000) results.push({ id, dataUrl })
    } catch {
      // 单张读取失败跳过，不阻断整体复盘
    }
  }
  return results
}
