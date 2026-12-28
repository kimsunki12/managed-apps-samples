// Inline the Vite build (JS + CSS) into one self-contained HTML file that opens offline by double-click.
import fs from 'node:fs'
import path from 'node:path'

const [dist, out] = process.argv.slice(2)
let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
html = html.replace(/<script type="module"[^>]*\ssrc="([^"]+)"[^>]*><\/script>/g, (_, src) => {
  const js = fs.readFileSync(path.join(dist, src), 'utf8').replace(/<\/script/gi, '<\\/script')
  return `<script type="module">${js}</script>`
})
html = html.replace(/<link rel="stylesheet"[^>]*\shref="([^"]+)"[^>]*>/g, (_, href) => `<style>${fs.readFileSync(path.join(dist, href), 'utf8')}</style>`)
html = html.replace(/<link rel="modulepreload"[^>]*>/g, '')
const leftovers = html.match(/(src|href)="\.?\/?assets\/[^"]+"/g)
if (leftovers) throw new Error(`Not inlined: ${leftovers.join(', ')}`)
const extraChunks = fs.readdirSync(path.join(dist, 'assets')).filter((f) => f.endsWith('.js'))
if (extraChunks.length > 1) throw new Error(`Expected one JS chunk, got: ${extraChunks.join(', ')}`)
fs.writeFileSync(out, html)
console.log(`Wrote ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`)
