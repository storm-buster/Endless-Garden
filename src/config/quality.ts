/**
 * Graphics presets. Every subsystem reads its budget from here (via `useQuality()`),
 * so adding or tuning a preset never requires touching subsystem code.
 *
 * Changing the preset at runtime remounts the WebGL canvas (see GardenCanvas), so
 * subsystems may treat the preset as constant for their lifetime.
 */
export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra'

export const QUALITY_LEVELS: readonly QualityLevel[] = ['low', 'medium', 'high', 'ultra']

export interface QualityPreset {
  level: QualityLevel
  label: string
  /** Device-pixel-ratio range used by the adaptive resolution controller. */
  dpr: [min: number, max: number]
  /** MSAA samples on the post-processing composer (0 = off). */
  msaa: number

  // --- terrain & vegetation (owned by the Nature workstream) ---
  /** Radius, in chunks, of the streamed vegetation grid around the camera. */
  vegetationChunkRadius: number
  /** Radius, in chunks, of the detailed terrain grid (beyond it the far terrain ring takes over). */
  terrainChunkRadius: number
  /** Maximum flower draw distance in metres (instances fade out before it). */
  flowerDistance: number
  /** Maximum grass draw distance in metres. */
  grassDistance: number
  /** Flower density multiplier (1 = reference density). */
  flowerDensity: number
  /** Grass density multiplier (1 = reference density). */
  grassDensity: number
  /** Chunks generated per frame budget, in milliseconds of main-thread time. */
  streamingBudgetMs: number

  // --- particles & life (owned by the Animation/Effects workstream) ---
  /** Number of firefly particles at full night activity. */
  fireflies: number
  /** Number of nearby fireflies that softly illuminate vegetation (0..WORLD.maxFireflyLights). */
  fireflyLights: number
  /** Drifting petals around the camera (0 disables). */
  petals: number
  /** Distant birds during the day. */
  birds: boolean

  // --- sky (owned by the Atmosphere workstream) ---
  /** Cloud ray-march steps. 0 = cheap single layer. */
  cloudSteps: number
  /** Star field detail (0 = basic, 1 = full with Milky Way). */
  starDetail: 0 | 1

  // --- lighting & post (owned by the Core Graphics workstream) ---
  shadows: boolean
  /** Shadow map size per cascade. */
  shadowMapSize: number
  /** Distance (m) covered by sun/moon shadows. */
  shadowDistance: number
  /** Re-render the shadow cascades every N frames (1 = every frame). */
  shadowUpdateInterval: number
  bloom: boolean
  ambientOcclusion: boolean
  godRays: boolean
  /** Depth of field allowed in cinematic mode. */
  depthOfField: boolean
}

export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: {
    level: 'low',
    label: 'Low',
    dpr: [0.6, 1],
    msaa: 0,
    vegetationChunkRadius: 3,
    terrainChunkRadius: 4,
    flowerDistance: 70,
    grassDistance: 26,
    flowerDensity: 0.35,
    grassDensity: 0.35,
    streamingBudgetMs: 3,
    fireflies: 2500,
    fireflyLights: 0,
    petals: 0,
    birds: true,
    cloudSteps: 0,
    starDetail: 0,
    shadows: false,
    shadowMapSize: 512,
    shadowDistance: 0,
    shadowUpdateInterval: 2,
    bloom: true,
    ambientOcclusion: false,
    godRays: false,
    depthOfField: false,
  },
  medium: {
    level: 'medium',
    label: 'Medium',
    dpr: [0.75, 1.25],
    msaa: 2,
    vegetationChunkRadius: 4,
    terrainChunkRadius: 5,
    flowerDistance: 100,
    grassDistance: 36,
    flowerDensity: 0.6,
    grassDensity: 0.6,
    streamingBudgetMs: 4,
    fireflies: 5000,
    fireflyLights: 4,
    petals: 60,
    birds: true,
    cloudSteps: 6,
    starDetail: 1,
    shadows: true,
    shadowMapSize: 1024,
    shadowDistance: 70,
    shadowUpdateInterval: 2,
    bloom: true,
    ambientOcclusion: false,
    godRays: true,
    depthOfField: true,
  },
  high: {
    level: 'high',
    label: 'High',
    dpr: [1, 1.5],
    msaa: 4,
    vegetationChunkRadius: 5,
    terrainChunkRadius: 6,
    flowerDistance: 140,
    grassDistance: 48,
    flowerDensity: 1,
    grassDensity: 1,
    streamingBudgetMs: 5,
    fireflies: 9000,
    fireflyLights: 6,
    petals: 120,
    birds: true,
    cloudSteps: 10,
    starDetail: 1,
    shadows: true,
    shadowMapSize: 2048,
    shadowDistance: 110,
    shadowUpdateInterval: 1,
    bloom: true,
    ambientOcclusion: true,
    godRays: true,
    depthOfField: true,
  },
  ultra: {
    level: 'ultra',
    label: 'Ultra',
    dpr: [1, 2],
    msaa: 4,
    vegetationChunkRadius: 7,
    terrainChunkRadius: 8,
    flowerDistance: 200,
    grassDistance: 66,
    flowerDensity: 1.4,
    grassDensity: 1.35,
    streamingBudgetMs: 6,
    fireflies: 15000,
    fireflyLights: 8,
    petals: 200,
    birds: true,
    cloudSteps: 14,
    starDetail: 1,
    shadows: true,
    shadowMapSize: 2048,
    shadowDistance: 160,
    shadowUpdateInterval: 1,
    bloom: true,
    ambientOcclusion: true,
    godRays: true,
    depthOfField: true,
  },
}

export function isQualityLevel(value: unknown): value is QualityLevel {
  return typeof value === 'string' && (QUALITY_LEVELS as readonly string[]).includes(value)
}

/**
 * Heuristic default preset. Deliberately avoids remote GPU databases: the experience
 * must run fully offline.
 */
export function detectDefaultQuality(): QualityLevel {
  if (typeof window === 'undefined') return 'high'
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const small = Math.min(window.screen?.width ?? 1920, window.screen?.height ?? 1080) < 820
  const cores = navigator.hardwareConcurrency ?? 4
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8
  if (coarse && small) return memory <= 3 || cores <= 4 ? 'low' : 'medium'
  if (coarse) return 'medium'
  if (cores <= 4 || memory <= 4) return 'medium'
  return 'high'
}
