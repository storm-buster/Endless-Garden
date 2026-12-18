import { Stats } from '@react-three/drei'
import { useGardenStore } from '../../stores/useGardenStore'

/** Optional FPS / frame-time panel (Settings → Show stats, or ?debug=1). */
export function StatsOverlay() {
  const show = useGardenStore((s) => s.showStats)
  return show ? <Stats className="eg-stats" /> : null
}
