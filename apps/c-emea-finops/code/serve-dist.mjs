// 의존성 없는 정적 서버: 빌드 결과(dist)를 http://localhost:4173 으로 띄운다.
// 사용: node serve-dist.mjs   (먼저 npm run build)
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { exec } from 'node:child_process'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('./dist', import.meta.url)))
const port = Number(process.env.PORT ?? 4173)

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

async function fileFor(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^([/\\])+/, '')
  const full = resolve(join(root, clean))
  if (!full.startsWith(root)) return null
  try {
    if ((await stat(full)).isFile()) return full
  } catch {
    /* fall through to index.html */
  }
  return join(root, 'index.html')
}

createServer(async (req, res) => {
  const file = await fileFor(req.url ?? '/')
  if (!file) {
    res.writeHead(403).end('Forbidden')
    return
  }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(500).end('dist/ not found — run "npm run build" first')
  }
}).listen(port, () => {
  const url = `http://localhost:${port}/`
  console.log(`Consumption Central App (static build) → ${url}  (Ctrl+C to stop)`)
  if (process.platform === 'win32' && !process.env.NO_OPEN) exec(`start "" "${url}"`)
})
