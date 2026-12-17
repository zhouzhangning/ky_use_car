import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig(({ mode }) => ({
  plugins: [
    vue(),
    mode === 'cloud' && {
      name: 'workbench-preload',
      apply: 'build',
      transformIndexHtml(html, { bundle }) {
        // Only the Worker serving a DingTalk navigation enables these hints.
        const bridge = Object.values(bundle ?? {}).find(
          (file) => file.type === 'chunk' && file.name === 'dingBridge'
        )
        if (!bridge || bridge.type !== 'chunk') return html
        const files = [bridge.fileName, ...bridge.imports].join(',')
        return html.replace('</head>', `<!--fleet-preload:${files}--></head>`)
      },
    },
  ],
  build: { target: 'es2020' },
  server: { host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:18853' } },
}))
