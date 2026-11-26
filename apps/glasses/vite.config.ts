import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: { host: '0.0.0.0', port: 5173, strictPort: true },
})
