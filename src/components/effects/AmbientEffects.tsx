import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { useGardenStore } from '../../stores/useGardenStore'
import { Birds } from './Birds'
import { InvertedParticles } from './InvertedParticles'
import { Petals } from './Petals'

/**
 * Ambient life around the viewer: a few drifting petals (quality.petals × the `petals`
 * setting, mostly by day and in the golden hour) and occasional distant flocks of birds
 * by day (quality.birds). Both are GPU-animated; the CPU only schedules and sets uniforms.
 * In the Inverted World the petals rise, corrupted and torn, the birds are gone, and the
 * air fills with ash, spores, embers, dust and smoke (InvertedParticles, not drawn in the
 * garden; counts derived from quality.fireflies).
 */
export default function AmbientEffects() {
  const quality = useQuality()
  const petalsEnabled = useGardenStore((s) => s.petals)
  useSubsystemReady('effects', true)
  return (
    <>
      {quality.petals > 0 ? <Petals count={quality.petals} enabled={petalsEnabled} /> : null}
      {quality.birds ? <Birds /> : null}
      <InvertedParticles fireflies={quality.fireflies} />
    </>
  )
}
