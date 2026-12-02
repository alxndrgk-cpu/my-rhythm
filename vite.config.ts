import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const publicFiles = ['manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'splash/iphone-16-pro-dark.png', 'splash/iphone-16-pro-light.png']
const read = (name: string) => readFileSync(new URL(name, import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const base = env.VITE_BASE_PATH || '/'
  return {
    base,
    plugins: [react(), tailwind(), {
      name: 'my-rhythm-offline',
      apply: 'build',
      generateBundle(_, bundle) {
        const files = Object.keys(bundle).filter(name => !name.endsWith('.map'))
        const entry = Object.values(bundle).find(file => file.type === 'chunk' && file.isEntry)?.fileName
        if (!entry) throw new Error('Не найден основной модуль PWA.')
        const shell = ['./', ...new Set(['index.html', ...files, ...publicFiles].map(name => './' + name))]
        const required = [entry, ...files.filter(name => name.endsWith('.css'))].map(name => './' + name)
        const source = read('./scripts/pwa-worker.js')
        const hash = createHash('sha256').update(source).update(JSON.stringify({ base, shell, required }))
        for (const name of ['index.html', ...publicFiles.map(file => 'public/' + file)]) hash.update(read('./' + name))
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.toString('utf8')
          .replace('__RHYTHM_VERSION__', JSON.stringify(hash.digest('hex').slice(0, 12)))
          .replace('__RHYTHM_ENTRY__', JSON.stringify('./' + entry))
          .replace('__RHYTHM_SHELL__', JSON.stringify(shell))
          .replace('__RHYTHM_REQUIRED__', JSON.stringify(required)) })
      },
    }],
    server: { strictPort: true },
  }
})
