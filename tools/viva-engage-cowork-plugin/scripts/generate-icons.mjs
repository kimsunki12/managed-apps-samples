// Generates plugin/color.png (192x192) and plugin/outline.png (32x32) with no dependencies.
// Usage: node scripts/generate-icons.mjs
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function encodePng(width, height, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Coverage (0..1) of a speech-bubble glyph with three dots, in unit coordinates. */
function bubble(u, v) {
  const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
    const cx = Math.min(Math.max(x, x0 + r), x1 - r);
    const cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const body = inRoundRect(u, v, 0.18, 0.22, 0.82, 0.68, 0.12);
  // tail: triangle below-left
  const tail = v >= 0.66 && v <= 0.82 && u >= 0.3 && u <= 0.3 + (0.82 - v) * 1.0 && u <= 0.46;
  const dot = [0.34, 0.5, 0.66].some((cx) => (u - cx) ** 2 + (v - 0.45) ** 2 <= 0.055 ** 2);
  return { shape: body || tail, dot };
}

function render(size, { bg, fg, transparentBg, dotsCutout }) {
  const ss = 4; // supersampling
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const { shape, dot } = bubble((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          if (shape && !(dotsCutout && dot)) cover++;
        }
      }
      const a = cover / (ss * ss);
      const i = (y * size + x) * 4;
      if (transparentBg) {
        out.set([fg[0], fg[1], fg[2], Math.round(a * 255)], i);
      } else {
        for (let c = 0; c < 3; c++) out[i + c] = Math.round(bg[c] * (1 - a) + fg[c] * a);
        out[i + 3] = 255;
      }
    }
  }
  return encodePng(size, size, out);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(resolve(root, "plugin/color.png"), render(192, { bg: [15, 108, 189], fg: [255, 255, 255], dotsCutout: true }));
  // Outline icon: white glyph on transparent background (Teams/M365 requirement).
  writeFileSync(resolve(root, "plugin/outline.png"), render(32, { fg: [255, 255, 255], transparentBg: true, dotsCutout: true }));
  console.log("Wrote plugin/color.png (192x192) and plugin/outline.png (32x32)");
}
