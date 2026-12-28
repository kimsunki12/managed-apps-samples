import path from 'node:path';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';

// Clean typographic poster generated from the movie title alone, so any future movie gets one.
// The same title always gives the same poster (the color comes from a hash of the title).

const W = 240;
const H = 336;
// Drawn on a 240x336 layout grid, exported smaller: cards show it at 84px and the whole card must stay under ~28KB
const OUT_SCALE = 0.75;
const MARGIN = 22;
const FONT = 'NotoKRExtraBold';

GlobalFonts.registerFromPath(path.resolve(process.cwd(), 'assets', 'fonts', 'NotoSansKR-ExtraBold.ttf'), FONT);

interface Palette {
  bg: string;
  accent: string;
}

const PALETTES: Palette[] = [
  { bg: '#1f2a44', accent: '#8fb4ff' },
  { bg: '#2a2b31', accent: '#f2c14e' },
  { bg: '#5a2233', accent: '#ff9fae' },
  { bg: '#1f4538', accent: '#9be3b0' },
  { bg: '#41305e', accent: '#c9a8ff' },
  { bg: '#8a3b22', accent: '#ffd29a' },
  { bg: '#1d4e5f', accent: '#8fe3e0' },
];

function hashTitle(title: string): number {
  let h = 0x811c9dc5;
  for (const ch of title.normalize('NFC').toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function mixWhite(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(v + (255 - v) * amount);
  return `rgb(${ch((n >> 16) & 255)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

// Wraps on spaces. A word wider than the box is split by character and reported as `broken`.
function wrap(ctx: SKRSContext2D, text: string, maxW: number): { lines: string[]; broken: boolean } {
  const lines: string[] = [];
  let cur = '';
  let broken = false;
  for (const word of text.split(' ')) {
    const joined = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(joined).width <= maxW) {
      cur = joined;
      continue;
    }
    if (cur) {
      lines.push(cur);
      cur = '';
    }
    if (ctx.measureText(word).width <= maxW) {
      cur = word;
      continue;
    }
    broken = true;
    for (const ch of Array.from(word)) {
      if (cur && ctx.measureText(cur + ch).width > maxW) {
        lines.push(cur);
        cur = ch;
      } else cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return { lines, broken };
}

const LINE_GAP = 1.12;
const MAX_BLOCK_HEIGHT = 170;

// Largest size that fits without cutting a word, leaving a one-character last line, or growing taller than the block limit.
// Numbers stay with the word before them ("주토피아 2"), and a one-character word stays with the word after it ("더 무비").
function layoutTitle(ctx: SKRSContext2D, rawText: string, maxW: number) {
  const text = rawText.replace(/(^| )([^\s\d]) (?=\S)/g, '$1$2\u00A0').replace(/ (\d+)(?= |$)/g, '\u00A0$1');
  const MAX_LINES = 4;
  const passes = [
    (r: { broken: boolean }, widow: boolean) => !r.broken && !widow,
    (r: { broken: boolean }) => !r.broken,
    () => true,
  ];
  for (const ok of passes) {
    for (let s = 76; s >= 20; s -= 2) {
      ctx.font = `${s}px ${FONT}`;
      const r = wrap(ctx, text, maxW);
      const widow = r.lines.length > 1 && Array.from(r.lines[r.lines.length - 1]).length < 2;
      const tooTall = r.lines.length * s * LINE_GAP > MAX_BLOCK_HEIGHT;
      if (r.lines.length <= MAX_LINES && !tooTall && ok(r, widow)) return { size: s, lines: r.lines };
    }
  }
  ctx.font = `20px ${FONT}`;
  const lines = wrap(ctx, text, maxW).lines.slice(0, MAX_LINES);
  lines[lines.length - 1] = lines[lines.length - 1].replace(/.$/, '…');
  return { size: 20, lines };
}

function render(title: string): Buffer {
  const p = PALETTES[hashTitle(title) % PALETTES.length];
  const canvas = createCanvas(Math.round(W * OUT_SCALE), Math.round(H * OUT_SCALE));
  const ctx = canvas.getContext('2d');
  ctx.scale(OUT_SCALE, OUT_SCALE);

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, mixWhite(p.bg, 0.07));
  bg.addColorStop(1, p.bg);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  ctx.font = `12px ${FONT}`;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  let x = MARGIN;
  for (const ch of 'Fabrikam') {
    ctx.fillText(ch, x, 36);
    x += ctx.measureText(ch).width + 3.5;
  }

  const { size, lines } = layoutTitle(ctx, title || 'Fabrikam', W - MARGIN * 2);
  const step = size * LINE_GAP;
  const lastBaseline = H - MARGIN - size * 0.06;
  const firstBaseline = lastBaseline - (lines.length - 1) * step;

  ctx.fillStyle = p.accent;
  ctx.fillRect(MARGIN, firstBaseline - size * 0.86 - 16, 28, 3);

  ctx.font = `${size}px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  lines.forEach((line, i) => ctx.fillText(line, MARGIN, firstBaseline + i * step));

  return canvas.toBuffer('image/jpeg', 88);
}

const cache = new Map<string, Buffer>();

export function posterBuffer(title: string): Buffer {
  const key = title.trim();
  let buf = cache.get(key);
  if (!buf) {
    buf = render(key);
    cache.set(key, buf);
  }
  return buf;
}

export function posterFor(title: string): string {
  return `data:image/jpeg;base64,${posterBuffer(title).toString('base64')}`;
}
