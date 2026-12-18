import { QUALITY_PRESETS, type QualityLevel, type QualityPreset } from '../config/quality'
import { startup } from '../config/startup'
import { useGardenStore } from '../stores/useGardenStore'

const cache = new Map<QualityLevel, QualityPreset>()

/**
 * The preset for a level with debug overrides (`?fxoff=ao,shafts,bloom,dof,shadows,msaa`)
 * applied. Use this instead of reading QUALITY_PRESETS directly.
 */
export function effectivePreset(level: QualityLevel): QualityPreset {
  let p = cache.get(level)
  if (!p) {
    const off = new Set(startup.fxOff)
    const base = QUALITY_PRESETS[level]
    p = {
      ...base,
      ambientOcclusion: base.ambientOcclusion && !off.has('ao'),
      godRays: base.godRays && !off.has('shafts'),
      bloom: base.bloom && !off.has('bloom'),
      depthOfField: base.depthOfField && !off.has('dof'),
      shadows: base.shadows && !off.has('shadows'),
      msaa: off.has('msaa') ? 0 : off.has('msaa2') ? Math.min(2, base.msaa) : base.msaa,
    }
    cache.set(level, p)
  }
  return p
}

/**
 * The active graphics preset. Inside the canvas the preset is constant for the
 * component's lifetime (changing it remounts the canvas).
 */
export function useQuality(): QualityPreset {
  const level = useGardenStore((s) => s.quality)
  return effectivePreset(level)
}
