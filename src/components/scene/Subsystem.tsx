import { Component, Suspense, lazy, useEffect, type ComponentType, type ErrorInfo, type ReactNode } from 'react'
import { expectSubsystem, forgetSubsystem, reportReady } from '../../systems/debug/debugBridge'
import { startup } from '../../config/startup'

/**
 * Lazily loads one subsystem (sky, terrain, vegetation…) behind an error boundary.
 * A failure in one subsystem (e.g. a shader that does not compile on some GPU) is
 * logged and contained — the rest of the garden keeps running.
 */
type Loader = () => Promise<{ default: ComponentType }>

const lazyCache = new Map<string, ReturnType<typeof lazy>>()

function getLazy(name: string, load: Loader) {
  let c = lazyCache.get(name)
  if (!c) {
    c = lazy(load)
    lazyCache.set(name, c)
  }
  return c
}

interface BoundaryProps {
  name: string
  children: ReactNode
}

interface BoundaryState {
  failed: boolean
}

export class SubsystemBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[garden] subsystem "${this.props.name}" failed and was disabled:`, error, info.componentStack)
    // Never block captures on a crashed subsystem.
    reportReady(this.props.name, true)
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

export function isSubsystemEnabled(name: string, optIn = false): boolean {
  if (optIn) return !!startup.only?.includes(name)
  return !startup.only || startup.only.includes(name)
}

interface SubsystemProps {
  name: string
  load: Loader
  /** development harnesses: mounted only when listed in ?only= */
  optIn?: boolean
}

export function Subsystem({ name, load, optIn = false }: SubsystemProps) {
  const enabled = isSubsystemEnabled(name, optIn)
  useEffect(() => {
    if (!enabled) return
    expectSubsystem(name)
    return () => forgetSubsystem(name)
  }, [name, enabled])
  if (!enabled) return null
  const Lazy = getLazy(name, load)
  return (
    <SubsystemBoundary name={name}>
      <Suspense fallback={null}>
        <Lazy />
      </Suspense>
    </SubsystemBoundary>
  )
}
