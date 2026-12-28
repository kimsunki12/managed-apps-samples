import path from 'path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import devReloadSSE from './vite-dev-reload';

// Dev-only: mute Vite's HMR-failure WebSocket noise. Injected ONLY in serve
// mode (this plugin is apply:'serve'), so it is fully inert during vite build
// and NEVER reaches the published bundle -- the published app is served under
// the production CSP script-src 'self', which rejects an inline <script>, so
// this dev concern must not ship. It is a CLASSIC (non-module) script: it runs
// synchronously at parse time, BEFORE the deferred /@vite/client module that
// opens the vite-hmr WebSocket (native HMR is off -- see server.hmr:false
// below). Ported from aether's vite.config.ts (source of truth); previously
// this lived inline in index.html on the Harvest side.
const DEV_WS_MUTE_SCRIPT = `
      // Mute Vite's HMR-failure noise. Native HMR is off (vite.config.ts:
      // server.hmr=false) because the runtime preview proxy is HTTP-only.
      // Per-edit auto-reload is off as well (the SSE dev-reload plugin still
      // reports builds, but no longer applies them), so nothing reloads the
      // page on its own. @vite/client still attempts a WS connection
      // regardless of hmr:false, so two layers:
      //  1. Stub WebSocket for subprotocol 'vite-hmr' — the synthetic close
      //     skips the network entirely, so the browser never logs its native
      //     "WebSocket connection ... failed:" line (that line bypasses
      //     console.* and can't be filtered any other way). Vite's transport
      //     rejects with "closed without opened", matching its expected path.
      //  2. Filter "failed to connect to websocket" from console.warn/error,
      //     covering Vite's own diagnostic at client.mjs:861/868.
      // Must run before @vite/client loads.
      (function () {
        const RealWS = window.WebSocket;
        function StubWS(url, protocols) {
          const isHmr =
            protocols === 'vite-hmr' ||
            (Array.isArray(protocols) && protocols.includes('vite-hmr'));
          if (!isHmr) return new RealWS(url, protocols);
          const listeners = { close: [], error: [], open: [], message: [] };
          const fake = {
            readyState: 0,
            url: url,
            protocol: '',
            send: function () {},
            close: function () {},
            addEventListener: function (type, fn) {
              (listeners[type] || (listeners[type] = [])).push(fn);
            },
            removeEventListener: function (type, fn) {
              const arr = listeners[type]; if (!arr) return;
              const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1);
            },
            dispatchEvent: function () { return true; },
            onopen: null, onclose: null, onerror: null, onmessage: null,
          };
          queueMicrotask(function () {
            fake.readyState = 3;
            const ev = new CloseEvent('close', { code: 1006, reason: '', wasClean: false });
            listeners.close.forEach(function (fn) { try { fn.call(fake, ev); } catch (e) {} });
            if (typeof fake.onclose === 'function') { try { fake.onclose(ev); } catch (e) {} }
          });
          return fake;
        }
        StubWS.CONNECTING = 0;
        StubWS.OPEN = 1;
        StubWS.CLOSING = 2;
        StubWS.CLOSED = 3;
        StubWS.prototype = RealWS.prototype;
        window.WebSocket = StubWS;

        ['warn', 'error'].forEach(function (level) {
          const orig = console[level];
          console[level] = function () {
            const first = arguments[0];
            if (typeof first === 'string' && first.includes('failed to connect to websocket')) return;
            return orig.apply(console, arguments);
          };
        });
      })();
    `;

function devWsMute(): Plugin {
  return {
    name: 'aether-dev-ws-mute',
    apply: 'serve',
    transformIndexHtml(html: string) {
      return {
        html,
        tags: [
          { tag: 'script', injectTo: 'head-prepend', children: DEV_WS_MUTE_SCRIPT },
        ],
      };
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), devReloadSSE(), devWsMute()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    write: process.env.VITE_CHECK_MODE !== 'true',
    rollupOptions: {
      output: {
        // https://rollupjs.org/configuration-options/#output-inlinedynamicimports
        // will inline dynamic imports instead of creating new chunks to create a single bundle
        inlineDynamicImports: true,
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    // Native WebSocket HMR is disabled: the runtime preview proxy is HTTP-only.
    // The SSE dev-reload plugin (`./vite-dev-reload.ts`) still streams build
    // and error events over plain HTTP, but per-edit auto-reload is turned off
    // there — applying an edit to the running page is manual.
    hmr: false,
  },
  optimizeDeps: {
    include: [
      'react',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-dom',
      'react-dom/client',
      'radix-ui',
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      '@microsoft/managed-apps/data',
      '@tanstack/react-query',
      '@tanstack/react-table',
      'class-variance-authority',
      'clsx',
      'cmdk',
      'date-fns',
      'zustand',
      'lucide-react',
      'motion',
      'react-day-picker',
      'react-router-dom',
      'recharts',
      'sonner',
      'tailwind-merge',
      'unpdf',
      'xlsx',
    ],
  },
});
