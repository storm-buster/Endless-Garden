import { Suspense, lazy } from 'react'
import { GardenCanvas } from './components/scene/GardenCanvas'
import { SubsystemBoundary } from './components/scene/Subsystem'

// DOM-side modules load lazily and are isolated: a UI or audio failure never takes
// the garden down with it.
const Interface = lazy(() => import('./components/ui/Interface'))
const Soundscape = lazy(() => import('./components/audio/Soundscape'))

export default function App() {
  return (
    <div className="eg-root">
      <GardenCanvas />
      <SubsystemBoundary name="interface">
        <Suspense fallback={null}>
          <Interface />
        </Suspense>
      </SubsystemBoundary>
      <SubsystemBoundary name="audio">
        <Suspense fallback={null}>
          <Soundscape />
        </Suspense>
      </SubsystemBoundary>
    </div>
  )
}
