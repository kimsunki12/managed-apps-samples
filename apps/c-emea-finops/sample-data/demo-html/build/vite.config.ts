import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = '<PATH_TO_CODE_FOLDER>'

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
const REPO_N = norm(REPO)

/** Swap the SharePoint data source and the Setup tab for demo-only modules (repo files are untouched). */
function demoRedirects(): Plugin {
  const swaps: Record<string, string> = {
    [`${REPO_N}/src/data/index.ts`]: path.join(HERE, 'mockIndex.ts'),
    [`${REPO_N}/src/tabs/setuptab.tsx`]: path.join(HERE, 'SetupStub.tsx'),
  }
  return {
    name: 'demo-redirects',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !norm(importer).startsWith(REPO_N)) return null
      const r = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!r) return null
      const swap = swaps[norm(r.id)]
      return swap ?? null
    },
  }
}

/** Remove CDX tenant identifiers from bundled source constants (they are never shown, but must not ship in the file). */
const SCRUB: [RegExp, string][] = [
  [/contoso\.onmicrosoft\.com/gi, 'contoso-demo.example.com'],
  [/contoso/gi, 'contoso-demo'],
  [/onmicrosoft/gi, 'example'],
  [/<REDACTED_ID_1>/gi, '00000000-0000-4000-8000-0000000000a1'],
  [/<REDACTED_ID_2>/gi, '00000000-0000-4000-8000-0000000000a2'],
  [/<REDACTED_ID_3>/gi, '00000000-0000-4000-8000-0000000000a3'],
  [/<REDACTED_NAME_1>/gi, 'demo'],
  [/<REDACTED_NAME_2>/gi, 'demo'],
  [/quinnc@/gi, 'user1@'],
  [/omarb@/gi, 'user2@'],
  [/quinn/gi, 'User1'],
  [/omar/gi, 'User2'],
  [/CDX/g, 'Test'],
  [/MOD Administrator/gi, 'Sample Admin'],
  [/<REDACTED_USER>/gi, 'demo'],
  [/<REDACTED_USER_2>/gi, 'demo'],
  [/<REDACTED_USER_3>/gi, 'demo'],
  [/<REDACTED_DOMAIN>/gi, 'example.com'],
  [/finops-cost/gi, 'consumption-demo'],
]
function scrub(): Plugin {
  return {
    name: 'demo-scrub',
    enforce: 'pre',
    transform(code, id) {
      if (!norm(id).startsWith(REPO_N)) return null
      let out = code
      for (const [re, to] of SCRUB) out = out.replace(re, to)
      return out === code ? null : { code: out, map: null }
    },
  }
}

export default defineConfig({
  root: HERE,
  base: './',
  plugins: [demoRedirects(), scrub(), react()],
  resolve: { alias: { '@repo': REPO } },
  build: {
    outDir: path.join(HERE, 'dist'),
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 100_000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
