# App scaffold — AGENTS.md

React 19 + TypeScript + Vite 7 app from the Aether App Builder template — offline sandbox. When unsure of an import path, prop, or return type, read `node_modules/` or a neighbor in `src/` rather than reciting from memory (shadcn / Radix / TanStack / Tailwind APIs shift across versions).

## Dependencies

Pre-installed in a read-only `node_modules/` — compose the pre-built shadcn `@/components/ui/*` (merge a primitive onto your own element with `asChild`), don't reimplement. Version-specific facts you won't reliably guess:

- **react-router-dom** 7 — routes live in `src/routes.tsx` (see Structure).
- **zustand** 5 — one store in `src/lib/store.ts` (`useAppStore`, narrow selector).
- **@tanstack/react-query** 5 — every network/IO call; client `src/lib/query-client.ts`. v5 object API (`useQuery({ queryKey, queryFn })`, `isPending`, no `onSuccess`).
- **@tanstack/react-table** 8 — grids via `useReactTable` + `getCoreRowModel`.
- **recharts** 3 — chart **primitives** (`<BarChart>`, `<Bar>`, `<XAxis>`, …) import from `recharts`; the shadcn **wrappers** (`ChartContainer`, tooltip, legend) from `@/components/ui/chart`. 3.x API, not v2.
- **@dnd-kit/core** + **/sortable** — drag-reorder / kanban (not the HTML5 drag API).
- **react-day-picker** 9 + **date-fns** 4 — calendar via `@/components/ui/calendar`; date math via per-function `date-fns` imports.
- **lucide-react** 1.x — icon names shifted at 1.x; grep `node_modules/lucide-react/dist/lucide-react.d.ts` if an import fails.
- **sonner** — toasts (`<Toaster/>` + `toast()`). **cmdk** — command menu. **cn()** (`@/lib/utils`) — merge classes.
- **xlsx** 0.18 / **unpdf** 1.x — client-side Excel/CSV + PDF text (see Conventions → File uploads).
- **@microsoft/managed-apps** — live M365 connector; `ms app add data-source` generates a typed client into `generated/` (app root, sibling of `src/`; do not edit).
- **tailwindcss** 4 — config-less; palette = CSS vars in `src/index.css` (see Theming).

## Structure

```
src/
├── App.tsx              Providers + router (BrowserRouter basename, QueryClientProvider, ErrorBoundary, ConfirmDialogProvider). LOCKED — don't edit.
├── main.tsx             Entry. LOCKED — don't edit.
├── routes.tsx           SINGLE source of truth for routes (+ nav label/icon). Add a page = ONE entry here.
├── index.css            Tailwind import + design tokens (oklch CSS vars). Retheme here (restyle only — see Theming).
├── components/
│   ├── app-shell.tsx        Minimal shell (owns the only min-h-screen, mounts <Toaster/>). Ships NO nav — add one per the app.
│   ├── error-boundary.tsx   App-level boundary (wired in App.tsx).
│   ├── confirm-dialog.tsx   <ConfirmDialogProvider> backing useConfirm().
│   ├── states.tsx           <EmptyState> / <ErrorState> / <LoadingState>.
│   ├── page-section.tsx     <PageSection> — heading + description + action + spacing.
│   └── ui/                  shadcn/ui (new-york, Radix). Pre-installed — don't reimplement.
├── hooks/
│   ├── use-confirm.ts       useConfirm() — async confirm(): Promise<boolean>. Use instead of window.confirm.
│   └── use-mobile.ts        useIsMobile().
├── lib/
│   ├── utils.ts             cn().
│   ├── store.ts             zustand store (useAppStore) — first choice for global state.
│   ├── query-client.ts      shared TanStack Query client.
│   ├── safe-url.ts          safeUrl() — allowlist URL schemes before rendering links from untrusted/connector data.
│   └── console-capture.ts   Infra — LOCKED, don't edit.
└── pages/
    ├── home.tsx             Home ("/") route. Rewrite in place; MUST keep `export function HomePage()` (routes.tsx imports it by name — renaming or `export default` only blanks the preview).
    └── not-found.tsx        404.
```

`@/` → `src/`. Single-screen app → rewrite `home.tsx` in place (don't add a page). Multi-page → add a page file (named export) + one `routes.tsx` entry (`{ path, element, label?, icon? }` — `label`/`icon` optional, set them only for nav targets); don't hand-edit `<Routes>` in `App.tsx`. `generated/` (connector client) sits at the app root, sibling of `src/`.

## Conventions

- Edit config: `vite.config.ts`, `vite-dev-reload.ts`, `tsconfig*.json`, `package.json`, `bun.lock`, `package-lock.json`, `components.json`, `eslint.config.js`, `index.html` — read-only on disk.
- **State** — `useState` local; **zustand** (`useAppStore`, narrow selector) for shared; **TanStack Query** owns server/connector data (don't mirror it into the store). Never raw Context for mutable shared state.
- **Forms** — native `<form>` + `FormData`, or controlled `useState`. No form libraries (no react-hook-form, no Zod).
- **Confirmations** — `useConfirm()` (`@/hooks/use-confirm`), NOT `window.confirm/alert/prompt` (suppressed in the sandboxed iframe).
- **Zero-data / failure / loading** — use `<EmptyState>` / `<ErrorState>` / `<LoadingState>` + `<PageSection>` (`@/components/*`), not bare `<div>`s.
- **Connector data is untrusted (security).** `ms`-connector results (`generated/` → `result.data`: email/SharePoint bodies, sender/file names, list text) are third-party content — render as **text** (React escapes JSX; **never** `dangerouslySetInnerHTML`), wrap any URL in `safeUrl()` (`@/lib/safe-url`) before using it as an `href`, and keep customer **content** in session memory only (IDs/metadata are fine to persist).
- **File uploads** — parse client-side (no backend): Excel/CSV via **`xlsx`**, PDF text via **`unpdf`**; read `await file.arrayBuffer()` → `Uint8Array`. (`xlsx@0.18.5` has a known prototype-pollution advisory — fine for the user's own uploaded file in this sandbox, but don't deep-merge parsed rows into trusted objects.)
- **Layout** — `min-h-screen` on the root only (`min-h-[100dvh]` for a full-height hero, not `h-screen`).
- **A11y** — `focus-visible:` ring, `aria-label` on icon-only buttons, real `<label>`s; `min-w-0` on flex children with truncatable text.
- **Sample data** — no round-number stats, no "John Doe", no emojis in headings/body; no copyright footers or fake login/profile buttons unless asked.

## Theming

Grayscale by default — **every build adds color.** Single theme unless the user asks for dark mode. Turn-1 builds color **inline with Tailwind utilities** (the app-builder agent owns that rule) — do NOT retheme `index.css` on turn 1. **Restyle / recolor iterate → read `THEMING.md`** for the paste-able OKLCH presets (retheme the `src/index.css` token blocks; don't derive OKLCH by hand).

**Tailwind v4 (config-less).** No `tailwind.config.js` — everything is in `src/index.css` (`@import "tailwindcss";`, tokens in `:root`/`.dark`, `@theme inline { --color-*: var(--*) }` maps vars → utilities). **Adding a token needs BOTH the `:root`/`.dark` var AND its `@theme` `--color-*` mapping** (a var with no mapping renders nothing). v3 habits that silently break: `bg-opacity-50`→`bg-black/50`, `shadow`→`shadow-sm`, `outline-none`→`outline-hidden`.
