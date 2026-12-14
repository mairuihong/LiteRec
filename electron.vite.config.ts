import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()] },
  preload: { plugins: [externalizeDepsPlugin()] },
  renderer: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          selector: resolve(__dirname, 'src/renderer/selector.html'),
          settings: resolve(__dirname, 'src/renderer/settings.html'),
          picker: resolve(__dirname, 'src/renderer/picker.html'),
          confirm: resolve(__dirname, 'src/renderer/confirm.html')
        }
      }
    }
  }
})