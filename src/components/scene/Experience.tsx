import { EnvironmentController } from './EnvironmentController'
import { DimensionController } from '../world/DimensionController'
import { WorldEvents } from '../world/WorldEvents'
import { Lighting } from './Lighting'
import { PostProcessing } from './PostProcessing'
import { PerformanceManager } from './PerformanceManager'
import { Subsystem } from './Subsystem'
import { StatsOverlay } from './StatsOverlay'

/**
 * Scene composition. Core systems (time/environment, lights, post, performance) are
 * static; each creative subsystem is lazy-loaded behind its own error boundary.
 * Use `?only=atmosphere,terrain` to mount a subset while developing.
 */
export function Experience() {
  return (
    <>
      <DimensionController />
      <WorldEvents />
      <EnvironmentController />
      <Lighting />
      <Subsystem name="controls" load={() => import('../controls/CameraRig')} />
      <Subsystem name="character" load={() => import('../character/Character')} />
      <Subsystem name="atmosphere" load={() => import('../atmosphere/Atmosphere')} />
      <Subsystem name="terrain" load={() => import('../environment/Terrain')} />
      <Subsystem name="vegetation" load={() => import('../vegetation/Vegetation')} />
      <Subsystem name="tree" load={() => import('../tree/TreeOfEternity')} />
      <Subsystem name="chapel" load={() => import('../chapel/Chapel')} />
      <Subsystem name="mountain" load={() => import('../mountain/AlpineEcosystem')} />
      <Subsystem name="highlands" load={() => import('../mountain/Highlands')} />
      <Subsystem name="fireflies" load={() => import('../fireflies/Fireflies')} />
      <Subsystem name="effects" load={() => import('../effects/AmbientEffects')} />
      <Subsystem name="preview" optIn load={() => import('../vegetation/FlowerPreview')} />
      <PostProcessing />
      <PerformanceManager />
      <StatsOverlay />
    </>
  )
}
