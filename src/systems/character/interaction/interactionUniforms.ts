import type { IUniform } from 'three'

/**
 * EXTENSION POINT - owned by the interaction workstream: global uniforms (merged into
 * every garden material through globalUniforms()) that let vegetation react to the
 * playable character. Declare their GLSL counterparts where they are used (wind.glsl).
 */
export const interactionUniforms: Record<string, IUniform> = {}