import * as T from 'three'
import {
  compressTexture, prewarmCompressTexture, releaseSharedGpuResources,
  type TextureHint
} from 'gputex/three'
import { yieldPage } from './startup'

type MaterialSlot = 'map' | 'emissiveMap' | 'roughnessMap' | 'metalnessMap' | 'aoMap' | 'alphaMap'
const SLOTS: readonly MaterialSlot[] = ['map', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap']

export type ExtraCanvasTarget = {
  texture: T.CanvasTexture
  hint: TextureHint
  colorSpace: 'srgb' | 'linear'
  apply: (texture: T.Texture) => void
}

type Pending = {
  texture: T.CanvasTexture
  refs: { material: T.MeshStandardMaterial, slot: MaterialSlot }[]
  appliers: ((texture: T.Texture) => void)[]
  needsAlpha: boolean
  explicitHint?: TextureHint
  explicitColorSpace?: 'srgb' | 'linear'
}

// Compile gputex compute pipelines while KTX2 assets and probes load.
export function prewarmCompression() {
  return prewarmCompressTexture([
    { hint: 'color', quality: 'high', colorSpace: 'srgb', mipmaps: true },
    { hint: 'colorWithAlpha', quality: 'high', colorSpace: 'srgb', mipmaps: true },
    { hint: 'singleChannel', mipmaps: true }
  ]).catch(() => null)
}

function copySamplerProps(src: T.CanvasTexture, dst: T.Texture) {
  dst.wrapS = src.wrapS
  dst.wrapT = src.wrapT
  dst.anisotropy = src.anisotropy
  dst.repeat.copy(src.repeat)
  dst.offset.copy(src.offset)
  dst.center.copy(src.center)
  dst.rotation = src.rotation
  dst.matrixAutoUpdate = src.matrixAutoUpdate
  dst.name = src.name
}

export function releaseCompression() {
  releaseSharedGpuResources()
}

export async function compressCanvases(roots: T.Object3D[], extras: ExtraCanvasTarget[] = []) {
  const targets = new Map<T.CanvasTexture, Pending>()
  const ensure = (texture: T.CanvasTexture) => {
    let entry = targets.get(texture)
    if (!entry) {
      entry = { texture, refs: [], appliers: [], needsAlpha: false }
      targets.set(texture, entry)
    }
    return entry
  }

  for (const root of roots) {
    root.traverse(o => {
      if (!(o instanceof T.Mesh)) return
      const materials = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of materials) {
        if (!(m instanceof T.MeshStandardMaterial)) continue
        for (const slot of SLOTS) {
          const tex = m[slot]
          if (!(tex instanceof T.CanvasTexture)) continue
          const entry = ensure(tex)
          entry.refs.push({ material: m, slot })
          if (
            slot === 'alphaMap' ||
            (slot === 'map' && (m.transparent || m.alphaTest > 0 || m.alphaToCoverage || m.aoMap === tex))
          ) {
            entry.needsAlpha = true
          }
        }
      }
    })
  }

  for (const extra of extras) {
    const entry = ensure(extra.texture)
    entry.explicitHint = extra.hint
    entry.explicitColorSpace = extra.colorSpace
    entry.appliers.push(extra.apply)
  }

  let pixelsSinceYield = 0
  for (const entry of targets.values()) {
    const src = entry.texture
    const canvas = src.image as HTMLCanvasElement | undefined
    if (!canvas || typeof canvas.width !== 'number' || typeof canvas.height !== 'number') continue
    const { width, height } = canvas
    // Skip tiny or non-block-aligned canvases so UVs are never skewed by padding.
    if (width < 16 || height < 16 || width % 4 !== 0 || height % 4 !== 0) continue

    const hint: TextureHint = entry.explicitHint ?? (entry.needsAlpha ? 'colorWithAlpha' : 'color')
    const colorSpace: 'srgb' | 'linear' =
      entry.explicitColorSpace ?? (src.colorSpace === T.SRGBColorSpace ? 'srgb' : 'linear')

    let res
    try {
      res = await compressTexture(canvas, {
        hint,
        quality: 'high',
        colorSpace,
        flipY: src.flipY,
        mipmaps: src.generateMipmaps !== false
      })
    } catch (err) {
      console.warn('[compress] Failed to compress canvas texture, keeping RGBA8:', err)
      continue
    }

    if (res.fallbackUncompressed) {
      res.texture.dispose()
      continue
    }

    const dst = res.texture
    copySamplerProps(src, dst)
    dst.userData.gputexFormat = res.format

    for (const { material, slot } of entry.refs) {
      material[slot] = dst
    }
    for (const apply of entry.appliers) {
      apply(dst)
    }

    src.dispose()
    // Release 2D canvas backing storage immediately after GPU compression.
    canvas.width = 0
    canvas.height = 0

    pixelsSinceYield += width * height
    if (pixelsSinceYield >= 1024 * 1024) {
      pixelsSinceYield = 0
      await yieldPage()
    }
  }
}
