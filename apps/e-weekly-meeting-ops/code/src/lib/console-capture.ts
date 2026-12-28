/**
 * Console + runtime-error capture.
 *
 *  (1) Forwards console.log/warn/error to the Cowork parent frame via
 *      postMessage so the UX can display console output alongside the
 *      preview.
 *  (2) POSTs errors (console.error, window.onerror, unhandledrejection)
 *      to the Vite dev server at `./__dev/console`. The dev-reload SSE
 *      plugin appends them to `.browser-errors.log` in the app root so
 *      the app-builder agent can inspect runtime failures that never
 *      surface to `bun run check` — notably React's "Maximum update
 *      depth exceeded" and other re-render loops caught by ErrorBoundary.
 */

const originalConsole = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

const DEV_CONSOLE_PATH = "./__dev/console";

// Target origin for ``window.parent.postMessage``. S360 (SM03080) flags
// wildcard ``"*"`` because any cross-origin parent can read those events.
// Resolution order:
//   (1) ``VITE_COWORK_PARENT_ORIGIN`` — explicit override the orchestrator
//       can inject into ``.env.development.local`` alongside ``VITE_BASE``.
//   (2) ``window.location.ancestorOrigins[0]`` — Chromium/WebKit only, but
//       it's the actual embedding origin and can't be spoofed by the child.
//   (3) ``window.location.origin`` — last-resort same-origin guess. The
//       Cowork preview proxy serves us same-origin to the host shell, so
//       this still beats wildcard for the common case.
// Computed once at module load; the ancestor never changes for the life of
// the iframe.
const PARENT_ORIGIN: string = (() => {
  const fromEnv = import.meta.env.VITE_COWORK_PARENT_ORIGIN;
  if (typeof fromEnv === "string" && fromEnv.length > 0) {
    return fromEnv;
  }
  const ancestors = window.location.ancestorOrigins;
  if (ancestors && ancestors.length > 0 && ancestors[0]) {
    return ancestors[0];
  }
  return window.location.origin;
})();

// Dedup identical errors fired in bursts — an infinite-loop component
// can emit the same stack 1000 times per second. Keyed on (kind + first
// stack line). 500ms quiet window is short enough to still catch a
// legitimate retry and long enough to suppress render-loop spam.
const DEDUP_WINDOW_MS = 500;
let lastSignature: string | null = null;
let lastSignatureTime = 0;

function postToParent(level: string, args: unknown[]) {
  try {
    const message = args
      .map((a) => (typeof a === "object" ? JSON.stringify(a, null, 2) : String(a)))
      .join(" ");
    window.parent.postMessage(
      { type: "console", level, message, timestamp: Date.now() },
      PARENT_ORIGIN
    );
  } catch {
    /* ignore serialization errors */
  }
}

function postToDevServer(kind: string, payload: Record<string, unknown>) {
  const sig = `${kind}|${(payload.stack as string | undefined)?.split("\n", 2)[0] ?? payload.message ?? ""}`;
  const now = Date.now();
  if (sig === lastSignature && now - lastSignatureTime < DEDUP_WINDOW_MS) {
    return;
  }
  lastSignature = sig;
  lastSignatureTime = now;

  try {
    void fetch(DEV_CONSOLE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        time: now,
        url: location.href,
        ...payload,
      }),
      keepalive: true,
    }).catch(() => {
      /* dev server may be restarting — drop silently */
    });
  } catch {
    /* ignore */
  }
}

function serializeArgs(args: unknown[]): { message: string; stack: string | null } {
  let stack: string | null = null;
  const parts: string[] = [];
  for (const a of args) {
    if (a instanceof Error) {
      parts.push(a.message);
      stack = stack ?? a.stack ?? null;
    } else if (typeof a === "object" && a !== null) {
      try {
        parts.push(JSON.stringify(a));
      } catch {
        parts.push(String(a));
      }
    } else {
      parts.push(String(a));
    }
  }
  return { message: parts.join(" "), stack };
}

console.log = (...args: unknown[]) => {
  originalConsole.log(...args);
  postToParent("log", args);
};
console.warn = (...args: unknown[]) => {
  originalConsole.warn(...args);
  postToParent("warn", args);
};
console.error = (...args: unknown[]) => {
  originalConsole.error(...args);
  postToParent("error", args);
  const { message, stack } = serializeArgs(args);
  postToDevServer("console.error", { message, stack });
};

window.addEventListener("error", (ev) => {
  postToDevServer("window.error", {
    message: ev.message,
    filename: ev.filename,
    lineno: ev.lineno,
    colno: ev.colno,
    stack: ev.error?.stack ?? null,
  });
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev.reason;
  const hasMessage = typeof reason === "object" && reason !== null && "message" in reason;
  postToDevServer("unhandledrejection", {
    message: hasMessage ? String((reason as { message: unknown }).message) : String(reason),
    stack: (reason as { stack?: string } | null)?.stack ?? null,
  });
});
