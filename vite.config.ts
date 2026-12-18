import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Keep the watcher away from generated artefacts so screenshots and caches never trigger reloads.
    watch: {
      ignored: ['**/tests/screenshots/**', '**/.tmp/**', '**/.npm-cache/**', '**/docs/**'],
    },
  },
  optimizeDeps: {
    include: [
      'three',
      'react',
      'react-dom',
      'react-dom/client',
      'zustand',
      'zustand/middleware',
      '@react-three/fiber',
      '@react-three/drei',
      '@react-three/postprocessing',
      'postprocessing',
    ],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1600,
    sourcemap: false,
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
})
