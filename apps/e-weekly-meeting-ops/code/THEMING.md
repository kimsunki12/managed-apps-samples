# Restyle / recolor — OKLCH preset reference

Read this **only** when the user asks to restyle, recolor, or retheme an existing app (a token-level
retheme of `src/index.css`). Turn-1 builds do NOT read this — they color inline with Tailwind utilities
(see the app-builder agent's Color rule). **PASTE a preset below — do NOT derive OKLCH by hand.**

**Fonts stay bundled:** Geist is pre-bundled; CDN fonts (`@import` / `<link>`) are CSP-blocked in the
sandbox and fail silently — a restyle must not add them.

## How to retheme

One `Edit` (or one `Write`) of `src/index.css`. Set five values per block — **`--primary` /
`--primary-foreground` / `--accent` / `--accent-foreground` / `--ring`** — each wrapped in `oklch(...)`.

Paste into **all three** token blocks, or an OS-dark user keeps the old colors:
- `:root { … }` — light theme → use the **`:root` (×5)** column.
- `.dark { … }` — explicit dark toggle → use the **`.dark` (×5)** column.
- `@media (prefers-color-scheme: dark) { :root:not(.light) { … } }` — the OS-dark mirror that themes the
  first paint before any toggle wires up. Paste the **same `.dark` (×5)** values here as in `.dark` (the
  mirror and the `.dark` class must agree; skipping it leaves OS-dark users on the old grayscale primary).

## Preset table

| Hue (fits) | `:root` (×5) | `.dark` (×5) |
|---|---|---|
| **Indigo** (ops, dashboards) | `.52 .16 265` / `.99 0 0` / `.95 .03 265` / `.38 .13 265` / `.52 .16 265` | `.62 .16 265` / `.15 .01 265` / `.26 .05 265` / `.9 .03 265` / `.62 .16 265` |
| **Teal** (data, wellness) | `.56 .11 195` / `.99 0 0` / `.95 .03 195` / `.38 .09 195` / `.56 .11 195` | `.64 .11 195` / `.15 .01 195` / `.26 .04 195` / `.9 .03 195` / `.64 .11 195` |
| **Violet** (creative) | `.52 .18 300` / `.99 0 0` / `.95 .04 300` / `.4 .14 300` / `.52 .18 300` | `.62 .18 300` / `.15 .01 300` / `.27 .06 300` / `.9 .04 300` / `.62 .18 300` |
| **Green** (money, health) | `.56 .13 150` / `.99 0 0` / `.95 .04 150` / `.38 .1 150` / `.56 .13 150` | `.64 .13 150` / `.15 .01 150` / `.26 .05 150` / `.9 .04 150` / `.64 .13 150` |
| **Amber** (social, habits) | `.7 .15 70` / `.2 .04 70` / `.96 .05 70` / `.42 .12 70` / `.7 .15 70` | `.76 .15 70` / `.18 .03 70` / `.3 .06 70` / `.92 .05 70` / `.76 .15 70` |
| **Rose** (fitness, alerts) | `.56 .17 25` / `.99 0 0` / `.96 .04 25` / `.4 .14 25` / `.56 .17 25` | `.64 .17 25` / `.15 .01 25` / `.27 .06 25` / `.9 .04 25` / `.64 .17 25` |

**Charts:** set `--chart-1..5` to `oklch(.6 .13 <H>)`, `oklch(.65 .12 200)`, `oklch(.6 .14 150)`,
`oklch(.7 .13 70)`, `oklch(.6 .16 25)` (`<H>` = your primary's hue) — the `@media` OS-dark block carries its own `--chart-*` / `--sidebar-*` tokens, so set those there too for a complete non-indigo OS-dark theme. **Radius:** tune the single `--radius`.

In JSX use **semantic** utilities (`bg-primary`, `text-muted-foreground`, `border-border`, `text-chart-1`)
— never raw `oklch(...)` / hex. A restrained two-stop gradient from the brand hue
(`bg-gradient-to-br from-primary to-accent`) is welcome on ONE hero surface — never rainbow gradients or a
gradient on every card.
