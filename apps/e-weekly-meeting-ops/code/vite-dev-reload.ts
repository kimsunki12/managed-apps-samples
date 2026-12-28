/* Dev reload plugin (SSE + HMR mirror, build errors only)
 *  - AUTO-RELOAD IS OFF: the injected client no longer reloads the page or
 *    hot-swaps CSS when a build finishes. Edits are still reported over SSE;
 *    applying them is manual (`window.__devReload.forceReload()` /
 *    `window.__devReload.applyCSS(paths)`).
 *  - Mirrors all HMR websocket events
 *  - Path redaction (<cwd>)
 *  - SSE events: connected, heartbeat, build-start, build-end, build-error,
 *    hmr-update, hmr-full-reload, hmr-error, hmr-message, hmr-raw, ws-error
 *  - hmr-raw: full sanitized original HMR payload (every field, with <cwd> redaction)
 *  - CSS-only fast path (cache-bust <link> stylesheets AND swap Vite's
 *    JS-injected <style data-vite-dev-id> textContent, without a full reload) —
 *    retained, but only reachable through the manual `applyCSS` entry point
 *
 * INLINED scaffold infra (do NOT edit — see AGENTS.md). Co-located next to
 * vite.config.ts and imported relatively (`./vite-dev-reload`) rather than as a
 * `file:` workspace package, so the file travels with the app source tree as-is:
 * Vite esbuild-bundles vite.config.ts (and this relative import) at config-load
 * with no node_modules resolution, on both the dev server AND the remote
 * `ms app pack` + `vite build`. The plugin is `apply: 'serve'`, so it is fully
 * inert during `vite build` — the published bundle contains none of it.
 *
 * Originally a `@aether/vite-plugin-dev-reload-sse` workspace package
 * (templates/vite-plugins/dev-reload-sse/), itself ported from
 * PowerApps-Harvest/.../m365-copilot-app-template-v2/plugins/vite-plugin-dev-reload-sse.ts.
 *
 * DELIBERATE DIVERGENCE FROM UPSTREAM `bic/aether` (read before syncing):
 * upstream's client auto-applies a finished build — `build-end` calls
 * `applyAllCSS()` for a CSS-only build and `location.reload()` otherwise. The
 * Harvest copy does NOT: per-edit auto-reload is turned off here, so `build-end`
 * only advances the version and applying a build is manual. A sync must not
 * reinstate the auto-apply line without also revisiting that decision; the
 * behavior is pinned by `test/aether-dev-reload-no-auto-apply.spec.ts`, which
 * runs this exact client, so an accidental re-sync fails CI rather than silently
 * turning reload back on.
 */

import * as fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as path from "node:path";

import type { ModuleNode, Plugin, ViteDevServer } from "vite";

// Fixed constants
const DEBOUNCE_MS = 80;
// We need a heartbeat because some clients disconnect automatically after not receiving events for X seconds.
const HEARTBEAT_MS = 30000;
const SSE_PATH = "/__dev/reload";
// Aether/Buddy previews are proxied straight through at the origin root. Keep
// the client path absolute so nested SPA routes still connect to the same SSE
// endpoint instead of resolving to e.g. /settings/__dev/reload.
const CLIENT_SSE_PATH = SSE_PATH;
// Absolute path the reload CLIENT is served from as an external same-origin
// asset. The '-' after '__dev' (rather than a '/') keeps it from prefix-colliding
// with the SSE route: Vite/Connect `.use()` matches by prefix, so a
// '/__dev/reload…' path would be swallowed by the '/__dev/reload' SSE handler.
// The client is served EXTERNALLY (not inlined) so it runs under an enforced
// `script-src 'self'` CSP that blocks inline scripts.
const CLIENT_ASSET_PATH = "/__dev-reload-client.js";
const CSS_EXTENSIONS = [".css", ".scss", ".sass", ".less", ".styl", ".pcss"];

// Browser runtime errors (console.error / window.onerror /
// unhandledrejection) land here; the plugin appends them to
// ``.browser-errors.log`` at the project root. app-builder's verify
// step reads that file before committing — TypeScript can't catch
// React infinite-loop bugs, but the log will.
//
// Every entry carries a monotonic ``seq`` counter (1-based, starts at
// 1 per dev-server process). The agent tracks ``last_seen_seq`` in
// ``.browser-errors.seq`` so it can read only new entries on each turn
// instead of truncating the log (which races with concurrent browser
// POSTs). If the dev server restarts, ``seq`` resets to 1 — the agent
// treats a seq < last_seen_seq as a restart signal and re-reads from
// 1 (the log is capped at 64 KiB anyway, so there is no large backlog).
const CONSOLE_PATH = "/__dev/console";
const BROWSER_ERRORS_LOG = ".browser-errors.log";
const BROWSER_ERRORS_LOG_CAP_BYTES = 64 * 1024;

interface PendingChange {
  file: string;
  isCSS: boolean;
  modules?: ModuleNode[];
}

function buildClientScript(version: number): string {
  const script = `
(() => {
  const SSE_PATH = '${CLIENT_SSE_PATH}';
  let currentVersion = ${version};
  // Route-stable base for the '?direct' CSS re-fetch. The iframe is served
  // through the runtime dev-proxy under a token route (/v1/preview/{token}/dev/),
  // NOT the Vite base (/v1/dev/{sid}/{aid}/ — deleted as a runtime route
  // 2026-04-27). The runtime rewrites every emitted asset URL onto the token
  // route, so the '@vite/client' (already-rewritten) src carries it: its parent
  // dir is the correct base on ANY SPA route depth. Fall back to document.baseURI
  // (correct at the served root / single-level routes) if the client tag is absent.
  const CSS_BASE = (() => {
    const s = document.querySelector('script[src*="/@vite/client"]');
    if (s) {
      try { return new URL('.', s.src).href; }
      catch (e) { console.warn('[dev-reload]', 'CSS_BASE derivation failed, using document.baseURI', e); }
    } else {
      console.warn('[dev-reload]', 'CSS_BASE: no @vite/client tag, using document.baseURI');
    }
    return document.baseURI;
  })();
  /**
   * Hot-apply a CSS-only build without a full reload. Handles both <link>
   * stylesheets (cache-bust clone+swap) and Vite's JS-injected
   * <style data-vite-dev-id> (this template imports CSS, so there is no <link>):
   * re-fetch the compiled CSS via '?direct' and swap textContent in place.
   * A stale-version guard drops CSS from a superseded build, and any change
   * that can't be hot-applied falls back to location.reload(), so a CSS edit
   * never silently no-ops.
   */
  async function applyAllCSS(v, changedCss) {
    let linkRefreshed = 0;
    document.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
      const url = new URL(link.href, location.origin);
      url.searchParams.set('v', v);
      const clone = link.cloneNode();
      clone.href = url.toString();
      clone.addEventListener('load', () => link.remove(), { once: true });
      link.after(clone);
      linkRefreshed++;
    });
    // changedCss paths are server-redacted as '<cwd>/src/foo.css'; normalize
    // backslashes (Windows dev servers emit '<cwd>\\src\\foo.css') to forward
    // slashes, strip the '<cwd>/' prefix, and force a leading '/'. The leading
    // slash anchors the data-vite-dev-id suffix match to a path-segment boundary.
    const norm = (s) => s.split(String.fromCharCode(92)).join('/');
    const rels = (changedCss || []).map((f) => {
      const n = norm(f);
      const rel = n.indexOf('<cwd>/') === 0 ? n.slice(6) : n;
      return rel.charAt(0) === '/' ? rel : '/' + rel;
    });
    const styles = Array.prototype.slice.call(document.querySelectorAll('style[data-vite-dev-id]'));
    // Account for each changed target individually: 'missed' records any change
    // we could not hot-apply, so one failed target can't hide behind another
    // that succeeded (a single global success count would mask it).
    let missed = false;
    for (const rel of rels) {
      const el = styles.find(s => {
        const devId = norm(s.getAttribute('data-vite-dev-id') || '');
        return devId === rel || devId.endsWith(rel);
      });
      if (!el) { missed = true; continue; }
      try {
        // Resolve the '?direct' re-fetch against CSS_BASE (the token route the
        // iframe is served under), NOT the Vite base (/v1/dev/... — a dead runtime
        // route) or location.origin (drops the proxy prefix) — both 404 and force
        // a full reload. Strip the matching leading slash so the rel is base-relative.
        const fetchRel = rel.charAt(0) === '/' ? rel.slice(1) : rel;
        const res = await fetch(new URL(fetchRel + '?direct&v=' + v, CSS_BASE).href, { cache: 'no-store' });
        if (!res.ok) {
          console.warn('[dev-reload]', 'CSS fetch failed', rel, res.status);
          missed = true;
          continue;
        }
        // Stale-build guard BEFORE the content-type check: an older in-flight
        // fetch (v) may resolve after a newer build (currentVersion) has already
        // applied its CSS. Such a superseded response must be dropped, not turned
        // into a reload — otherwise a stale fetch that happens to land on the SPA
        // fallback (non-CSS) would set missed=true below and force a full reload
        // of the already-current page. Returning here preserves the original
        // "drop stale, don't reload" behavior. A second stale check after
        // res.text() still covers races during the body read.
        if (v !== currentVersion) return;
        // Content-type guard: when CSS_BASE resolves slightly off (SPA route
        // depth, proxy timing, or a missing '@vite/client' tag -> baseURI
        // fallback), the '?direct' fetch lands on the dev server's SPA
        // fallback and returns a 200 with the index.html DOCUMENT instead of
        // the compiled CSS. Assigning that HTML to a <style>'s textContent
        // wipes every rule and renders the whole app unstyled — and because
        // res.ok is true it would otherwise count as a success and skip the
        // reload fallback. Require a CSS content-type; anything else is a miss
        // that falls through to location.reload() (which re-imports index.css
        // and re-injects valid compiled CSS).
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.indexOf('text/css') === -1) {
          console.warn('[dev-reload]', 'CSS fetch returned non-CSS content-type, forcing reload', rel, ct);
          missed = true;
          continue;
        }
        const text = await res.text();
        if (v !== currentVersion) return; // a newer build superseded this one — drop stale CSS
        el.textContent = text;
      } catch (e) {
        console.warn('[dev-reload]', 'CSS fetch error', rel, e);
        missed = true;
      }
    }
    if (v !== currentVersion) return; // superseded before the reload decision
    // Fail-safe: reload whenever a change could not be hot-applied ('missed'),
    // regardless of any <link> cache-bust — a refreshed <link> must not mask a
    // missed <style> target. An empty change set with no <link> also reloads,
    // preserving the original never-silently-no-op guarantee.
    if (missed || (linkRefreshed === 0 && rels.length === 0)) location.reload();
  }
  function connect() {
    const es = new EventSource(SSE_PATH);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        switch (msg.type) {
          case 'build-end':
            // Auto-apply is OFF: a finished build no longer reloads the page or
            // hot-swaps CSS. Only the version pointer moves, so the SSE stream
            // (build-start/build-end, build errors, browser-error ingest) keeps
            // reporting edits to any consumer while the preview stays put.
            // Manual escape hatches remain on window.__devReload below.
            currentVersion = msg.version;
            break;
          case 'build-error':
          case 'hmr-error':
            console.error('[dev-reload][' + msg.type + ']', msg.error);
            break;
        }
      } catch {}
    };
    es.onerror = () => {
      console.warn('[dev-reload]', 'EventSource failed, retrying...');
      es.close();
      setTimeout(connect, 1000);
    };
  }
  if (window.EventSource) connect();
  // Manual-only triggers now that build-end no longer acts on its own.
  (window).__devReload = {
    version: () => currentVersion,
    forceReload: () => location.reload(),
    applyCSS: (changedCss) => applyAllCSS(currentVersion, changedCss)
  };
})();`;
  return script;
}

export default function devReload(): Plugin {
  let server: ViteDevServer;
  let version = 1;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastBuildStart = 0;
  let lastBuildDuration = 0;

  const pending = new Map<string, PendingChange>();
  const clients = new Set<ServerResponse>();
  let heartbeatStarted = false;
  let errorHooksInstalled = false;
  const cwd = process.cwd();
  // De-dupe consecutive identical HMR error payloads (Vite can emit several frames
  // for the same parse error in rapid succession: overlay update, plugin chain, etc.)
  let lastHmrErrorSig: string | null = null;
  let lastHmrErrorTime = 0;
  const HMR_ERROR_DEDUPE_WINDOW_MS = 400;

  // Monotonic counter for browser-error entries. Starts at 1 per
  // dev-server boot; the agent reads ``.browser-errors.seq`` to know
  // which entries it has already seen (see BROWSER_ERRORS_LOG comment
  // block for the protocol).
  let browserErrorSeq = 0;

  const isCSS = (file: string) =>
    CSS_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext));

  function broadcast(obj: any) {
    const data = `data: ${JSON.stringify(obj)}\n\n`;
    clients.forEach((res) => {
      try {
        res.write(data);
      } catch {
        clients.delete(res);
      }
    });
  }

  function flushChanges() {
    debounceTimer = null;
    if (!pending.size) return;
    const changes = Array.from(pending.values());
    const cssOnly = changes.every((c) => c.isCSS);
    const files = changes.map((c) => c.file);
    const cssFiles = changes.filter((c) => c.isCSS).map((c) => c.file);
    const otherFiles = changes.filter((c) => !c.isCSS).map((c) => c.file);
    const end = Date.now();
    lastBuildDuration = end - lastBuildStart;
    version++;
    const redact = (p: string) => p.replaceAll(cwd, "<cwd>");
    broadcast({
      type: "build-end",
      time: end,
      version,
      cssOnly,
      files: files.map(redact),
      changed: { css: cssFiles.map(redact), other: otherFiles.map(redact) },
      durationMs: lastBuildDuration,
    });
    pending.clear();
  }

  function normalizeBuildError(err: any) {
    return {
      message: (err?.message || String(err)).replaceAll(cwd, "<cwd>"),
      stack: (err?.stack || "")
        .split("\n")
        .map((line: string) => line.replaceAll(cwd, "<cwd>"))
        .join("\n"),
      plugin: err?.plugin,
      id: err?.id ? err.id.replaceAll(cwd, "<cwd>") : undefined,
    };
  }

  function recordBuildError(err: any) {
    broadcast({ type: "build-error", error: normalizeBuildError(err) });
  }

  function interceptHMR() {
    const ws: any = (server as any).ws;
    if (!ws || ws.__devReloadPatched) return;
    ws.__devReloadPatched = true;
    const originalSend = ws.send.bind(ws);
    ws.send = (payload: any, clientsArg?: any) => {
      try {
        originalSend(payload, clientsArg);
      } catch {}
      try {
        if (!payload || !payload.type) return;
        switch (payload.type) {
          case "update":
            broadcast({
              type: "hmr-update",
              time: Date.now(),
              updates: (payload.updates || []).map((u: any) => ({
                type: u.type,
                path: u.path ? u.path.replaceAll(cwd, "<cwd>") : undefined,
                accepted: u.acceptedPath ?? u.acceptedPaths ?? undefined,
                timestamp: u.timestamp,
              })),
            });
            break;
          case "full-reload":
            broadcast({
              type: "hmr-full-reload",
              time: Date.now(),
              path: payload.path ? payload.path.replaceAll(cwd, "<cwd>") : undefined,
            });
            break;
          case "error": {
            const now = Date.now();
            const norm = normalizeBuildError(payload.err || payload.error || payload);
            const sig = `${norm.plugin || ""}|${norm.id || ""}|${norm.message}`;
            if (sig !== lastHmrErrorSig || now - lastHmrErrorTime > HMR_ERROR_DEDUPE_WINDOW_MS) {
              lastHmrErrorSig = sig;
              lastHmrErrorTime = now;
              broadcast({
                type: "hmr-error",
                time: now,
                error: norm,
              });
            }
            break;
          }
          default:
            broadcast({ type: "hmr-message", time: Date.now(), message: payload.type });
        }
      } catch (e: any) {
        broadcast({ type: "ws-error", time: Date.now(), error: { message: e?.message || String(e) } });
      }
    };
  }

  return {
    name: "dev-reload-sse-build",
    apply: "serve",

    configureServer(_server: ViteDevServer) {
      server = _server;
      if (!errorHooksInstalled) {
        errorHooksInstalled = true;
        try {
          process.on("uncaughtException", recordBuildError);
          process.on("unhandledRejection", recordBuildError);
        } catch {}
      }
      // Vite's Connect-style middlewares see the RAW request URL — its base
      // middleware does not strip `config.base` for user-registered paths.
      // Register at the base-prefixed path so `/v1/dev/{sid}/__dev/reload`
      // (what the browser actually sends) matches. Also keep the bare path
      // registered for parity when base is "/" or unset.
      const base = (server.config.base || "/").replace(/\/$/, "");
      const prefixedSsePath = `${base}${SSE_PATH}`;
      const sseHandler = (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });
        clients.add(res);
        res.write(
          `data: ${JSON.stringify({
            type: "connected",
            time: Date.now(),
            version,
            heartbeatMs: HEARTBEAT_MS,
            hmr: true,
          })}\n\n`,
        );
        _req.on("close", () => {
          clients.delete(res);
        });
        if (!heartbeatStarted) {
          heartbeatStarted = true;
          setInterval(() => broadcast({ type: "heartbeat", time: Date.now() }), HEARTBEAT_MS);
        }
      };
      server.middlewares.use(SSE_PATH, sseHandler);
      if (prefixedSsePath !== SSE_PATH) {
        server.middlewares.use(prefixedSsePath, sseHandler);
      }

      // Serve the reload CLIENT as an external same-origin asset (see
      // CLIENT_ASSET_PATH). An inline <script> — even type="module" — is blocked
      // under an enforced `script-src 'self'` CSP (no 'unsafe-inline'); a
      // same-origin external script is allowed. Aether/Buddy serves the preview
      // straight through at base "/", so expose and inject one root-absolute,
      // non-colliding path.
      const clientAssetHandler = (
        req: IncomingMessage,
        res: ServerResponse,
        next: () => void,
      ) => {
        const requestPath = req.url?.split("?", 1)[0];
        if (requestPath !== CLIENT_ASSET_PATH) {
          next();
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { Allow: "GET, HEAD" });
          res.end();
          return;
        }

        // Build on demand so direct/early requests are always complete and each
        // response starts from the server's current reload version. This avoids
        // coupling asset availability to a prior transformIndexHtml invocation.
        const clientScript = buildClientScript(version);
        res.writeHead(200, {
          "Content-Type": "application/javascript",
          "Cache-Control": "no-store",
          "Content-Length": Buffer.byteLength(clientScript),
        });
        res.end(req.method === "HEAD" ? undefined : clientScript);
      };
      server.middlewares.use(clientAssetHandler);

      // Browser-error ingest. `console-capture.ts` POSTs runtime
      // exceptions here; we persist them so the app-builder agent's
      // verify step can spot bugs that `bun run check` misses.
      const browserErrorsLogPath = path.resolve(cwd, BROWSER_ERRORS_LOG);
      const prefixedConsolePath = `${base}${CONSOLE_PATH}`;
      // Hard cap on the in-memory POST body. Without this, an unbounded
      // ``body += chunk.toString('utf-8')`` would let a runaway browser
      // tab (or any cross-origin caller — `Access-Control-Allow-Origin`
      // is `*` for the response) exhaust the dev-server process memory
      // before the on-disk 64 KiB cap below ever engages. 256 KiB is
      // ~4× the disk cap — plenty of headroom for a legitimate stack
      // trace, hard ceiling for everything else.
      const POST_BODY_CAP_BYTES = 256 * 1024;
      const consoleHandler = (req: IncomingMessage, res: ServerResponse) => {
        let body = "";
        let aborted = false;
        req.on("data", (chunk: Buffer) => {
          if (aborted) return;
          body += chunk.toString("utf-8");
          if (body.length > POST_BODY_CAP_BYTES) {
            aborted = true;
            res.writeHead(413, { "Access-Control-Allow-Origin": "*" });
            res.end();
            req.destroy();
          }
        });
        req.on("end", () => {
          if (aborted) return;
          try {
            const entry = JSON.parse(body);
            browserErrorSeq += 1;
            const stamped = { ...entry, seq: browserErrorSeq, server_time: Date.now() };
            const line = JSON.stringify(stamped) + "\n";
            try {
              const size = fs.statSync(browserErrorsLogPath).size;
              if (size > BROWSER_ERRORS_LOG_CAP_BYTES) {
                // Newline-aligned truncation: a byte-offset slice almost
                // always lands mid-line, leaving a partial JSON fragment
                // that the agent's Python reader silently drops on parse
                // failure (one entry lost per truncation, exactly when the
                // log is most active). Drop the leading partial line so
                // every surviving line round-trips through ``JSON.parse``.
                const existing = fs.readFileSync(browserErrorsLogPath, "utf-8");
                const tail = existing.slice(-Math.floor(BROWSER_ERRORS_LOG_CAP_BYTES / 2));
                const nl = tail.indexOf("\n");
                fs.writeFileSync(browserErrorsLogPath, nl >= 0 ? tail.slice(nl + 1) : "");
              }
            } catch {
              /* file doesn't exist yet */
            }
            fs.appendFileSync(browserErrorsLogPath, line);
            // SSE consumers (Cowork live-error panel) also get the seq so
            // they can show "5 new errors since last turn" without reading
            // the file.
            broadcast({ type: "browser-error", time: Date.now(), error: stamped });
          } catch {
            /* malformed body — drop */
          }
          res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
          res.end();
        });
      };
      server.middlewares.use(CONSOLE_PATH, consoleHandler);
      if (prefixedConsolePath !== CONSOLE_PATH) {
        server.middlewares.use(prefixedConsolePath, consoleHandler);
      }

      // Drive reload broadcasts directly off chokidar. The `handleHotUpdate`
      // plugin hook only fires when Vite's HMR system is active, but this
      // template runs with `hmr: false` — SSE is the reload channel, there
      // is no WebSocket. Listening to `server.watcher` works regardless of
      // HMR state and pairs with `server.watch.usePolling: true` so FUSE
      // mounts (which drop inotify) still wake the plugin.
      const queueChange = (file: string): void => {
        if (!pending.size) {
          lastBuildStart = Date.now();
          broadcast({ type: "build-start", time: lastBuildStart, version });
        }
        pending.set(file, { file, isCSS: isCSS(file) });
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(flushChanges, DEBOUNCE_MS);
      };
      server.watcher.on("change", queueChange);
      server.watcher.on("add", queueChange);
      server.watcher.on("unlink", queueChange);

      interceptHMR();
    },

    transformIndexHtml(html: string) {
      return {
        html,
        tags: [
          {
            // External classic <script src> — NOT an inline type="module".
            // Inline scripts (incl. inline modules) are blocked under an enforced
            // `script-src 'self'` CSP; a same-origin external script is allowed,
            // so per-edit refresh keeps working under CSP.
            tag: "script",
            injectTo: "head",
            attrs: {
              src: CLIENT_ASSET_PATH,
              defer: true,
              "data-dev-reload-client": true,
            },
          },
        ],
      };
    },
  };
}
