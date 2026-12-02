import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnv } from 'vite'

const env = loadEnv('production', process.cwd(), 'VITE_')
const base = env.VITE_BASE_PATH || '/'
const output = resolve(process.argv[2] ?? 'dist')

function check(condition, message) {
  if (!condition) throw new Error(message)
}

check(/^\/(?:[a-z0-9_.-]+\/)*$/i.test(base) && !base.split('/').some(segment => segment === '.' || segment === '..'),
  'VITE_BASE_PATH должен быть путём со слешем в начале и конце.')

const api = URL.parse(env.VITE_SUPABASE_URL || '')
check(api?.protocol === 'https:' && api.href === api.origin + '/', 'Укажите HTTPS-адрес проекта в VITE_SUPABASE_URL.')
check(/^sb_publishable_[A-Za-z0-9_-]+$/.test(env.VITE_SUPABASE_PUBLISHABLE_KEY || ''),
  'Для публикации укажите только Supabase Publishable Key в VITE_SUPABASE_PUBLISHABLE_KEY.')
const vapid = env.VITE_VAPID_PUBLIC_KEY
if (vapid) {
  check(/^B[A-Za-z0-9_-]{86}$/.test(vapid) && Buffer.from(vapid, 'base64url').toString('base64url') === vapid,
    'VITE_VAPID_PUBLIC_KEY должен содержать публичный ключ VAPID в формате base64url.')
}

function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name
    if (entry.isDirectory()) return listFiles(resolve(dir, entry.name), name + '/')
    check(entry.isFile(), 'В сборке обнаружен нестандартный файл.')
    return [name]
  })
}

const files = listFiles(output)
const startupImages = ['splash/iphone-16-pro-dark.png', 'splash/iphone-16-pro-light.png']
const fixed = ['index.html', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', ...startupImages]
for (const file of files) {
  check(fixed.includes(file) || /^assets\/[a-z0-9._-]+\.(?:js|css|jpe?g|png|webp|avif|svg|woff2?)$/i.test(file),
    'В сборке обнаружен файл вне списка публикуемых ресурсов.')
}
for (const file of fixed) check(files.includes(file), 'В сборке отсутствует ' + file + '.')

const read = file => readFileSync(resolve(output, file), 'utf8')
const html = read('index.html')
const htmlPaths = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(match => match[1])
const requiredLinks = ['manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png', ...startupImages]
check(requiredLinks.every(file => htmlPaths.includes(base + file)), 'Иконки или манифест имеют неверный путь.')
check(htmlPaths.some(path => path.endsWith('.js')) && htmlPaths.some(path => path.endsWith('.css')),
  'В index.html отсутствует модуль приложения или таблица стилей.')
for (const path of htmlPaths) {
  check(path.startsWith(base) && files.includes(path.slice(base.length)), 'Путь к ресурсу в index.html не соответствует сборке.')
}
for (const image of startupImages) {
  const png = readFileSync(resolve(output, image))
  check(png.length >= 24 && png.toString('ascii', 12, 16) === 'IHDR' && png.readUInt32BE(16) === 1206 && png.readUInt32BE(20) === 2622,
    'Системная заставка iPhone должна быть портретным PNG 1206 × 2622.')
}

const manifest = JSON.parse(read('manifest.webmanifest'))
check(manifest.id === './' && manifest.start_url === './' && manifest.scope === './' && manifest.display === 'standalone',
  'Манифест должен запускать PWA из подкаталога в отдельном окне.')
check(manifest.icons?.some(icon => icon.src === './icons/icon-192.png') && manifest.icons?.some(icon => icon.src === './icons/icon-512.png'),
  'В манифесте отсутствуют иконки PWA.')

const shell = read('sw.js').match(/^const SHELL = (\[[^\n]+\])\.map\(scoped\);$/m)
check(shell, 'Service Worker не содержит список ресурсов для автономного режима.')
const cached = new Set(JSON.parse(shell[1]))
check(cached.has('./') && files.filter(file => file !== 'sw.js').every(file => cached.has('./' + file)),
  'Service Worker не кэширует всю сборку для автономного режима.')

const chunks = files.filter(file => file.endsWith('.js')).map(read)
check(chunks.some(chunk => chunk.includes(api.origin)) && chunks.some(chunk => chunk.includes(env.VITE_SUPABASE_PUBLISHABLE_KEY)),
  'В сборке отсутствует конфигурация Supabase.')
if (vapid) check(chunks.some(chunk => chunk.includes(vapid)), 'В сборке отсутствует публичный ключ VAPID.')
check(!chunks.some(chunk => /\bsb_secret_[a-z0-9_-]{20,}\b|postgres(?:ql)?:\/\/[^"'\s]+@/i.test(chunk)),
  'Сборка содержит строку, похожую на закрытый ключ или адрес базы данных.')

console.log('GitHub Pages: проверены конфигурация Supabase, подкаталог, манифест и ' + files.length + ' файлов сборки.')
