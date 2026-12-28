// 버블 차트 이름표 배치. 이름표끼리, 이름표와 다른 버블이 겹치지 않는 자리를 8곳 중에서 고른다
// 자리가 없으면 그 이름표는 그리지 않는다 (마우스를 올리면 툴팁으로 보인다)
export interface LabelBox { x0: number; y0: number; x1: number; y1: number }
export interface BubblePoint { key: string; cx: number; cy: number; r: number }
export interface LabelSpot { x: number; y: number; anchor: "start" | "middle" | "end" }

const FONT_H = 11;

/** 10px 글꼴 기준 대략 너비. 한글 10px, 그 밖 6px */
export function textWidth(s: string): number {
  return [...s].reduce((a, ch) => a + (/[가-힣ㄱ-ㅎ]/.test(ch) ? 10 : 6), 0);
}

function boxOf(spot: LabelSpot, w: number): LabelBox {
  const x0 = spot.anchor === "middle" ? spot.x - w / 2 : spot.anchor === "start" ? spot.x : spot.x - w;
  return { x0, y0: spot.y - FONT_H + 2, x1: x0 + w, y1: spot.y + 2 };
}

const overlaps = (a: LabelBox, b: LabelBox) => !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);

function hitsCircle(b: LabelBox, c: BubblePoint): boolean {
  const nx = Math.max(b.x0, Math.min(c.cx, b.x1));
  const ny = Math.max(b.y0, Math.min(c.cy, b.y1));
  return (nx - c.cx) ** 2 + (ny - c.cy) ** 2 < c.r ** 2;
}

export function placeBubbleLabels(points: BubblePoint[], bounds: LabelBox): Map<string, LabelSpot> {
  const placed: LabelBox[] = [];
  const out = new Map<string, LabelSpot>();
  // 큰 버블부터 자리를 잡는다
  for (const p of [...points].sort((a, b) => b.r - a.r)) {
    const w = textWidth(p.key);
    const d = p.r * 0.72;
    const spots: LabelSpot[] = [
      { x: p.cx, y: p.cy - p.r - 3, anchor: "middle" },
      { x: p.cx + p.r + 3, y: p.cy + 4, anchor: "start" },
      { x: p.cx - p.r - 3, y: p.cy + 4, anchor: "end" },
      { x: p.cx, y: p.cy + p.r + FONT_H, anchor: "middle" },
      { x: p.cx + d + 2, y: p.cy - d - 2, anchor: "start" },
      { x: p.cx - d - 2, y: p.cy - d - 2, anchor: "end" },
      { x: p.cx + d + 2, y: p.cy + d + FONT_H, anchor: "start" },
      { x: p.cx - d - 2, y: p.cy + d + FONT_H, anchor: "end" },
    ];
    for (const s of spots) {
      const b = boxOf(s, w);
      if (b.x0 < bounds.x0 || b.x1 > bounds.x1 || b.y0 < bounds.y0 || b.y1 > bounds.y1) continue;
      if (placed.some((q) => overlaps(b, q))) continue;
      if (points.some((o) => o.key !== p.key && hitsCircle(b, o))) continue;
      placed.push(b);
      out.set(p.key, s);
      break;
    }
  }
  return out;
}

/** 산점도 축 범위: 데이터 최소·최대에 여백을 두고 10 단위로 맞춘다 (0~100 안). 눈금은 범위가 좁으면 5, 아니면 10 간격 */
export function niceDomain(values: number[]): { lo: number; hi: number; ticks: number[] } {
  if (!values.length) return { lo: 0, hi: 100, ticks: [0, 25, 50, 75, 100] };
  let lo = Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10);
  let hi = Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10);
  if (hi - lo < 20) {
    const mid = (lo + hi) / 2;
    lo = Math.max(0, Math.floor((mid - 10) / 10) * 10);
    hi = Math.min(100, lo + 20);
  }
  const step = hi - lo <= 30 ? 5 : 10;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + 1e-9; t += step) ticks.push(t);
  return { lo, hi, ticks };
}

/** 방사형 축 이름표 줄바꿈: max 글자 이하면 한 줄, 넘으면 두 줄 중 긴 줄이 가장 짧아지는 자리에서 한 번 나눈다
 *  (같으면 첫 줄을 길게). 나누는 자리는 띄어쓰기(「 /」 앞은 빼고), 「·」「/」 뒤, 붙어 있는 「(」 앞이다.
 *  한 줄이 max+3 글자를 넘으면 … 로 줄인다 */
export function wrapLabel(name: string, max = 9): string[] {
  const clip = (l: string) => ([...l].length > max + 3 ? `${[...l].slice(0, max + 2).join("")}…` : l);
  const text = name.trim().replace(/\s+/g, " ");
  if ([...text].length <= max) return [text];
  // 붙은 괄호(「개발자(SQL)」)는 앞부분이 한 줄에 들어가면 괄호 앞에서 나눈다 (원본 시안 「웹 기반 개발자 / (SQL)」)
  const paren = text.search(/[^ ]\(/) + 1;
  if (paren > 0 && [...text.slice(0, paren)].length <= max) return [text.slice(0, paren), text.slice(paren)].map(clip);
  let best: string[] | null = null;
  let bestW = Infinity;
  for (let i = 1; i < text.length; i++) {
    const prev = text[i - 1];
    const ch = text[i];
    let cut: string[] | null = null;
    if (ch === " " && text[i + 1] !== "/") cut = [text.slice(0, i), text.slice(i + 1)];
    else if ((prev === "·" || prev === "/") && ch !== " ") cut = [text.slice(0, i), text.slice(i)];
    else if (ch === "(" && prev !== " ") cut = [text.slice(0, i), text.slice(i)];
    if (!cut || !cut[0] || !cut[1]) continue;
    const w = Math.max(labelWidth(cut[0]), labelWidth(cut[1]));
    if (w <= bestW + 1e-9) { best = cut; bestW = w; }
  }
  return (best ?? [text]).map(clip);
}

/** 방사형 축 이름표 글자 크기 · 줄 높이(그림 단위). resultReport.css의 .rr-radar-label 글자 크기와 같아야 한다 */
export const RADAR_FONT = 11.5;
export const RADAR_LINE = 13.5;

/** 이름표 글자 너비 추정(그림 단위). Brand Sans 600 실측(1em 기준 한글 .91 · 대문자 .65~.82 · 소문자 .53 · 숫자 .62 ·
 *  공백 .23 · 「·」 .37 · 「/」 .43 · 「()」 .3)보다 조금 넉넉하게 잡고, 굵게 보이려고 두른 테두리만큼 3%를 더한다 */
export function labelWidth(s: string, font = RADAR_FONT): number {
  let em = 0;
  for (const ch of s) {
    em += /[가-힣ㄱ-ㅎ]/.test(ch) ? 0.92 : /[A-Z]/.test(ch) ? 0.74 : /[0-9]/.test(ch) ? 0.63 : /[a-z]/.test(ch) ? 0.58
      : ch === " " ? 0.25 : /[·/(),.]/.test(ch) ? 0.42 : 0.7;
  }
  return em * font * 1.03;
}

/** 축 이름표에 쓰는 이름: 괄호 설명(「 (」 뒤)은 빼고, 「 및 」은 「·」로 줄인다(원본 시안 표기). 전체 이름은 옆 카드에 있다 */
export function radarLabelLines(name: string): string[] {
  return wrapLabel(name.split(" (")[0].replace(/\s*및\s*/g, "·"));
}

export interface RadarLabel { lines: string[]; x: number; y: number; box: LabelBox }
export interface RadarLayout { width: number; top: number; height: number; cx: number; cy: number; r: number; labels: RadarLabel[] }

const RADAR_GAP = 4; // 이름표와 바깥 다각형 사이 최소 여백
const LABEL_GAP = 8; // 이름표끼리 최소 여백 (붙으면 한 이름처럼 읽힌다)

function insidePoly(x: number, y: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segHitsBox(a: [number, number], b: [number, number], q: LabelBox): boolean {
  // 선분을 상자에 맞춰 자른다 (Liang–Barsky)
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const [p, d] of [[-dx, a[0] - q.x0], [dx, q.x1 - a[0]], [-dy, a[1] - q.y0], [dy, q.y1 - a[1]]] as const) {
    if (p === 0) { if (d < 0) return false; continue; }
    const t = d / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

/** 상자가 볼록 다각형(꼭짓점 pts)과 겹치는가 */
export function boxHitsPolygon(q: LabelBox, pts: [number, number][]): boolean {
  if (insidePoly((q.x0 + q.x1) / 2, (q.y0 + q.y1) / 2, pts)) return true;
  return pts.some((p, i) => segHitsBox(p, pts[(i + 1) % pts.length], q));
}

const boxesOverlap = (a: LabelBox, b: LabelBox, pad: number) =>
  !(a.x1 + pad <= b.x0 || b.x1 + pad <= a.x0 || a.y1 + pad <= b.y0 || b.y1 + pad <= a.y0);

/**
 * 방사형 차트 배치. 가로 width 안에서 축 이름표(lines)가 바깥 다각형 · 서로와 겹치지 않는 가장 큰 반지름 r을 찾는다.
 * 축은 12시에서 시계 방향이다. 이름표는 꼭짓점에 가장 가까우면서 다각형에 닿지 않는 자리에 둔다(위·아래 꼭짓점은 바깥쪽,
 * 옆 꼭짓점은 위나 아래로 비켜 바깥쪽으로). 세로 범위(top · height)는 차트와 이름표를 모두 담도록 계산한다
 */
export function layoutRadar(axes: string[][], width = 270): RadarLayout {
  const n = axes.length;
  const cx = width / 2;
  const cy = 0;
  const dims = axes.map((lines) => ({ w: Math.max(...lines.map((l) => labelWidth(l))), h: lines.length * RADAR_LINE }));
  const angle = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  // 큰 이름표부터 자리를 잡는다
  const order = dims.map((_, i) => i).sort((a, b) => dims[b].w * dims[b].h - dims[a].w * dims[a].h);
  // 이름표 가운데를 꼭짓점에서 얼마나 옮길지 후보: 가까울수록, 바깥쪽일수록 먼저 본다
  const offsets = dims.map(({ w, h }, i) => {
    const [ux, uy] = [Math.cos(angle(i)), Math.sin(angle(i))];
    const list: [number, number, number][] = [];
    for (let dx = -(w / 2 + 24); dx <= w / 2 + 24; dx += 1.5) {
      for (let dy = -(h / 2 + 24); dy <= h / 2 + 24; dy += 1.5) list.push([dx, dy, dx * dx + dy * dy - 0.5 * (dx * ux + dy * uy)]);
    }
    return list.sort((a, b) => a[2] - b[2]);
  });

  const tryPlace = (r: number): LabelBox[] | null => {
    const outer = axes.map((_, i) => [cx + (r + RADAR_GAP) * Math.cos(angle(i)), cy + (r + RADAR_GAP) * Math.sin(angle(i))] as [number, number]);
    const placed: LabelBox[] = [];
    for (const i of order) {
      const { w, h } = dims[i];
      const [vx, vy] = [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))];
      let best: LabelBox | null = null;
      for (const [dx, dy] of offsets[i]) {
        const q = { x0: vx + dx - w / 2, x1: vx + dx + w / 2, y0: vy + dy - h / 2, y1: vy + dy + h / 2 };
        if (q.x0 < 0 || q.x1 > width) continue;
        if (placed.some((p) => p && boxesOverlap(p, q, LABEL_GAP))) continue;
        if (boxHitsPolygon(q, outer)) continue;
        best = q;
        break;
      }
      if (!best) return null;
      placed[i] = best;
    }
    return placed;
  };

  const rMax = Math.round(width * 0.26);
  const rMin = Math.round(width * 0.12);
  let r = rMax;
  let boxes = tryPlace(r);
  while (!boxes && r > rMin) { r -= 2; boxes = tryPlace(r); }
  // 그래도 자리가 없으면(이름이 아주 긴 경우) 가장 작은 반지름에서 꼭짓점 바깥 방향에 그대로 둔다
  const final = boxes ?? axes.map((_, i) => {
    const { w, h } = dims[i];
    const k = r + RADAR_GAP + Math.max(w, h) / 2;
    const x = Math.min(width - w / 2, Math.max(w / 2, cx + k * Math.cos(angle(i))));
    const y = cy + k * Math.sin(angle(i));
    return { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 };
  });
  const labels = final.map((box, i) => ({
    lines: axes[i],
    x: (box.x0 + box.x1) / 2,
    // 첫 줄 글자 바닥선: 줄 높이 가운데에 글자를 둔다
    y: box.y0 + (RADAR_LINE - RADAR_FONT) / 2 + RADAR_FONT * 0.86,
    box,
  }));
  const ys = axes.map((_, i) => cy + r * Math.sin(angle(i)));
  const top = Math.floor(Math.min(...ys, ...final.map((b) => b.y0)) - 4);
  const bottom = Math.ceil(Math.max(...ys, ...final.map((b) => b.y1)) + 4);
  return { width, top, height: bottom - top, cx, cy, r, labels };
}
