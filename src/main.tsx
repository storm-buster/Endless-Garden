import { createRoot } from 'react-dom/client'
import './styles/global.css'
import App from './App'

function supportsWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return !!canvas.getContext('webgl2')
  } catch {
    return false
  }
}

const root = document.getElementById('root')!

if (!supportsWebGL2()) {
  root.innerHTML = `
    <div class="eg-fallback">
      <h1>The Endless Garden</h1>
      <p>This garden needs WebGL&nbsp;2 to bloom. Please open it in a recent version of Chrome, Edge, Firefox or Safari with hardware acceleration enabled.</p>
    </div>`
} else {
  // StrictMode is intentionally not used: it double-mounts the WebGL scene in
  // development, doubling GPU allocations and shader compilation.
  createRoot(root).render(<App />)
}
