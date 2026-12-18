/**
 * The nine flower species of the meadow — the single source of truth shared by
 * placement (scatter worker), the GLSL meadow field (terrain colour), geometry
 * builders and materials. All colours are authored in sRGB hex.
 *
 * Climate space (see meadowField.ts): `moist` −1 dry … +1 moist, `warm` −1 cool … +1 warm.
 * Each species prefers a point in that space; its weight falls off as a Gaussian of
 * width `spread`, which produces regional colour gradients across the landscape.
 */
export const SPECIES_COUNT = 9

export const SPECIES_INDEX = {
  lavender: 0,
  poppy: 1,
  daisy: 2,
  cosmos: 3,
  cornflower: 4,
  buttercup: 5,
  chamomile: 6,
  lupine: 7,
  lace: 8,
} as const

export type SpeciesName = keyof typeof SPECIES_INDEX

export interface SpeciesDef {
  id: number
  name: SpeciesName
  /** preferred climate (moisture, warmth) */
  moist: number
  warm: number
  /** Gaussian width in climate space */
  spread: number
  /** relative abundance */
  weight: number
  /** plants per m² at full meadow density (one plant = one instance, may be a clump) */
  density: number
  /** plant height range in metres (instance scale picks within it) */
  height: [number, number]
  /** bloom colours (variants) */
  petals: [string, string, string]
  /** probability weights of the three petal variants */
  variantWeights: [number, number, number]
  centre: string
  stem: string
  leaf: string
  /** colour the species paints into the distant meadow (terrain field) */
  far: string
  /** fraction of ground the blooms cover seen from afar at full density (0..1) */
  coverage: number
  /** LOD2 head size (width, height) in metres */
  farHead: [number, number]
  /** wind: stem flexibility 0..1 */
  flex: number
  /** wind: extra fast jitter amplitude (buttercup, cosmos flutter) */
  jitter: number
  /** back-light translucency of the petals (0..1.5) */
  translucency: number
  /** roughness of the bloom (glossy buttercup ≈ 0.3) */
  roughness: number
}

export const SPECIES: readonly SpeciesDef[] = [
  {
    id: 0,
    name: 'lavender',
    moist: -0.62,
    warm: 0.38,
    spread: 0.42,
    weight: 1.0,
    density: 1.25,
    height: [0.45, 0.7],
    petals: ['#8e7cc3', '#7b68c9', '#9f8fd6'],
    variantWeights: [0.45, 0.35, 0.2],
    centre: '#5b4a8c',
    stem: '#7d8f6a',
    leaf: '#71866a',
    far: '#8574c0',
    coverage: 0.62,
    farHead: [0.38, 0.32],
    flex: 0.32,
    jitter: 0.5,
    translucency: 0.45,
    roughness: 0.75,
  },
  {
    id: 1,
    name: 'poppy',
    moist: -0.12,
    warm: 0.6,
    spread: 0.44,
    weight: 1.15,
    density: 8,
    height: [0.45, 0.75],
    petals: ['#d7261e', '#e8402a', '#c41e17'],
    variantWeights: [0.45, 0.3, 0.25],
    centre: '#5d6b40',
    stem: '#55742e',
    leaf: '#4c6e2a',
    far: '#d3301f',
    coverage: 0.5,
    farHead: [0.16, 0.12],
    flex: 0.95,
    jitter: 0.12,
    translucency: 1.35,
    roughness: 0.55,
  },
  {
    id: 2,
    name: 'daisy',
    moist: 0.32,
    warm: -0.22,
    spread: 0.48,
    weight: 1.0,
    density: 13,
    height: [0.25, 0.45],
    petals: ['#f2efe6', '#f3e6c8', '#f1dfe3'],
    variantWeights: [0.6, 0.25, 0.15],
    centre: '#f4c430',
    stem: '#4f7a2f',
    leaf: '#40692a',
    far: '#ece9df',
    coverage: 0.42,
    farHead: [0.12, 0.07],
    flex: 0.55,
    jitter: 0.2,
    translucency: 0.8,
    roughness: 0.6,
  },
  {
    id: 3,
    name: 'cosmos',
    moist: 0.28,
    warm: 0.55,
    spread: 0.44,
    weight: 0.9,
    density: 4.2,
    height: [0.7, 1.1],
    petals: ['#f497b6', '#e75480', '#f7c6d9'],
    variantWeights: [0.42, 0.33, 0.25],
    centre: '#e2b23a',
    stem: '#4f8034',
    leaf: '#4c8a36',
    far: '#ee86aa',
    coverage: 0.4,
    farHead: [0.18, 0.12],
    flex: 0.9,
    jitter: 0.55,
    translucency: 1.1,
    roughness: 0.55,
  },
  {
    id: 4,
    name: 'cornflower',
    moist: 0.04,
    warm: 0.22,
    spread: 0.5,
    weight: 0.95,
    density: 8,
    height: [0.4, 0.7],
    petals: ['#4f6fd6', '#6495ed', '#5a7be0'],
    variantWeights: [0.4, 0.3, 0.3],
    centre: '#2d3a80',
    stem: '#6c8964',
    leaf: '#647f5c',
    far: '#5878dc',
    coverage: 0.36,
    farHead: [0.13, 0.1],
    flex: 0.6,
    jitter: 0.2,
    translucency: 0.75,
    roughness: 0.6,
  },
  {
    id: 5,
    name: 'buttercup',
    moist: 0.62,
    warm: 0.06,
    spread: 0.44,
    weight: 0.9,
    density: 13,
    height: [0.2, 0.4],
    petals: ['#f7d23e', '#f5c518', '#f9dc5c'],
    variantWeights: [0.5, 0.3, 0.2],
    centre: '#d9a514',
    stem: '#56802f',
    leaf: '#3f6e2a',
    far: '#f4cd34',
    coverage: 0.4,
    farHead: [0.1, 0.07],
    flex: 0.5,
    jitter: 0.85,
    translucency: 0.7,
    roughness: 0.3,
  },
  {
    id: 6,
    name: 'chamomile',
    moist: -0.38,
    warm: -0.34,
    spread: 0.45,
    weight: 0.85,
    density: 5,
    height: [0.2, 0.35],
    petals: ['#f6f4ec', '#f4f0e2', '#f7f3ea'],
    variantWeights: [0.5, 0.3, 0.2],
    centre: '#f0bf2c',
    stem: '#6a8f3c',
    leaf: '#668c3a',
    far: '#ebe6d0',
    coverage: 0.48,
    farHead: [0.2, 0.08],
    flex: 0.4,
    jitter: 0.25,
    translucency: 0.75,
    roughness: 0.6,
  },
  {
    id: 7,
    name: 'lupine',
    moist: 0.46,
    warm: -0.56,
    spread: 0.44,
    weight: 0.85,
    density: 3.2,
    height: [0.6, 1.0],
    petals: ['#7b5ea7', '#9370db', '#d48bb5'],
    variantWeights: [0.48, 0.37, 0.15],
    centre: '#efe8f4',
    stem: '#567b3a',
    leaf: '#4c7a3a',
    far: '#8466b8',
    coverage: 0.42,
    farHead: [0.1, 0.3],
    flex: 0.42,
    jitter: 0.1,
    translucency: 0.7,
    roughness: 0.6,
  },
  {
    id: 8,
    name: 'lace',
    moist: 0.0,
    warm: -0.12,
    spread: 0.62,
    weight: 0.6,
    density: 3.6,
    height: [0.5, 0.9],
    petals: ['#f3f1e8', '#ece8d6', '#f1efe6'],
    variantWeights: [0.55, 0.3, 0.15],
    centre: '#4a2a3a',
    stem: '#5d7f3e',
    leaf: '#567d36',
    far: '#e8e6da',
    coverage: 0.34,
    farHead: [0.2, 0.06],
    flex: 0.85,
    jitter: 0.3,
    translucency: 0.8,
    roughness: 0.62,
  },
]

/** Grass palette (sRGB). Blades and the painted terrain share it. */
export const GRASS_PALETTE = {
  fresh: '#6a9a35',
  deep: '#3a6626',
  olive: '#7d8a3c',
  straw: '#b9a865',
  base: '#26401a',
  soil: '#3b3322',
}
