import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ command }) => ({
  plugins: [vue()],
  publicDir: command === 'build' ? false : 'public',
  resolve: {
    alias: {
      '#shelf-data': fileURLToPath(new URL(command === 'build' ? './data/public-catalog.json' : './data/media.json', import.meta.url)),
    },
  },
  server: { port: 4317, strictPort: true, watch: { usePolling: process.platform === 'win32', interval: 350 }, fs: { deny: ['.env', '.env.*', '**/.git/**', '**/output/**', '**/tools/**', '**/*.{epub,pdf,mobi,azw,azw3}'] } },
  preview: { port: 4317, strictPort: true },
  build: {
    outDir: 'dist', emptyOutDir: false, sourcemap: false,
    assetsInlineLimit(filePath) { if (filePath.includes('pdfjs-dist')) return false },
    rolldownOptions: {
      output: {
        assetFileNames(asset) {
          const name = asset.names[0] || ''
          if (name.startsWith('public-') && name.endsWith('.webp')) return 'assets/public-covers/[name]-[hash][extname]'
          if (name.endsWith('.bcmap')) return 'assets/pdf/cmaps/[name][extname]'
          if (/\.(pfb|ttf)$/.test(name)) return 'assets/pdf/standard_fonts/[name][extname]'
          if (name.endsWith('.wasm') || /^(jbig2_nowasm_fallback|openjpeg_nowasm_fallback|quickjs-eval)\.js$/.test(name)) return 'assets/pdf/wasm/[name][extname]'
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
  },
}))
