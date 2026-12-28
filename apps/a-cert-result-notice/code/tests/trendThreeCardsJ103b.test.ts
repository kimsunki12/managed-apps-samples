// 01-③ 카드가 3장 이상일 때 (J103 보완, CDX 모의 23-000 · 21-000: 카드 폭 37.9 / 37.9 / 74, 「Advanc / ed」, 「컴플라이언스)」 5.7px 넘침).
//   · 카드 폭은 똑같이 나눈다(앱 화면 .app-shell * { min-width:0 }에서도 같게). 7px로도 한 줄에 안 들어가는 알약은 카드를 넓히지 않고 띄어쓰기 자리에서 줄을 바꾼다
//   · 줄을 바꾼 알약이 글을 가리지 않게 그 줄의 모든 카드 윗 여백을 함께 늘린다. 1 · 2장은 예전(J103)처럼 카드를 넓힌다
// 폭은 가상 값이다. 실제 794 · 앱 화면 · 1040 · PDF 경로 수치와 캡처는 세션 files/captures/j103b-before · j103b-after · j103b-zoom에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FLAG_WRAP, fitTrendFlag, fitTrendFlags } from "../src/components/trendFlagFit.ts";
import { fitTrendField } from "../src/components/trendFieldFit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/** 「2293년 역량평가 반영」(9px에서 낱말 폭 30 · 36 · 18, 띄어쓰기 2.5)을 단 가짜 알약과, 폭 50px 카드 n장의 줄 */
function row(cards: number, ring?: (wrapped: boolean) => string) {
  const words = [30, 36, 18], space = 2.5, top = 100;
  const classes = new Set<string>();
  const flagStyle = { fontSize: "", width: "" };
  const font = () => (flagStyle.fontSize ? parseFloat(flagStyle.fontSize) : 9);
  const pads = () => (classes.has("tight") ? 8 : 16);
  const lines = (box: number) => {
    const out: number[] = [];
    for (const w of words.map((x) => (x * font()) / 9)) {
      const last = out.length - 1;
      if (last >= 0 && out[last] + (space * font()) / 9 + w <= box) out[last] += (space * font()) / 9 + w;
      else out.push(w);
    }
    return out;
  };
  const cols = Array.from({ length: cards }, () => ({
    style: { minWidth: "", paddingTop: "" },
    classList: { contains: (c: string) => c === "rr-trend-col" },
    getBoundingClientRect: () => ({ width: 50, top }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({ boxSizing: "border-box", borderTopWidth: "2px", paddingTop: "9px" }) } },
    parentElement: null as unknown,
  }));
  const parent = { children: cols, firstElementChild: cols[0] };
  for (const col of cols) col.parentElement = parent;
  const shape = () => {
    const wrap = classes.has(FLAG_WRAP);
    const ls = wrap ? lines(parseFloat(flagStyle.width) - pads()) : [words.reduce((a, b) => a + b, 0) * font() / 9 + (2 * space * font()) / 9];
    const width = wrap ? parseFloat(flagStyle.width) : ls[0] + pads();
    return { ls, width, height: ls.length * font() * 1.4 + 2 };
  };
  const view = { getComputedStyle: () => ({ fontSize: `${font()}px`, boxShadow: ring ? ring(classes.has(FLAG_WRAP)) : "none", paddingLeft: `${pads() / 2}px`, paddingRight: `${pads() / 2}px`, borderLeftWidth: "0", borderRightWidth: "0" }) };
  const flag = {
    style: flagStyle,
    classList: { add: (c: string) => classes.add(c), remove: (...c: string[]) => c.forEach((x) => classes.delete(x)), contains: (c: string) => classes.has(c) },
    closest: () => cols[cards - 1],
    childNodes: [{ nodeType: 3, textContent: "2293년 역량평가 반영" }],
    getBoundingClientRect: () => { const s = shape(); return { width: s.width, left: 25 - s.width / 2, right: 25 + s.width / 2, top: top - 8, bottom: top - 8 + s.height }; },
    ownerDocument: {
      defaultView: view,
      createRange: () => ({ selectNodeContents: () => {}, getClientRects: () => shape().ls.map((w, i) => ({ width: w, left: 25 - w / 2, right: 25 + w / 2, top: top + i * 12 })) }),
    },
  };
  return { flag: flag as unknown as HTMLElement, cols, lines: () => shape().ls.length };
}

test("J103 보완: 카드 3장이면 7px 한 줄로도 안 들어가는 알약은 카드를 넓히지 않고 띄어쓰기 자리에서 줄을 바꾼다(줄 수가 같으면 큰 글자)", () => {
  const r = row(3);
  const got = fitTrendFlag(r.flag);
  assert.deepEqual(got, { font: 9, tight: true, fits: true, wrapped: true });
  assert.equal(r.flag.style.width, "48px");
  assert.equal(r.lines(), 3);
  assert.deepEqual(r.cols.map((c) => c.style.minWidth), ["", "", ""]);
});

test("J104 보완: 빗금 알약은 줄을 바꾼 뒤의 얇은 회색 테두리(1.5px)로 폭을 다시 잰다(3px로 재면 3px 좁아져 실제 794에서 3줄이 됨)", () => {
  const r = row(3, (wrapped) => `rgb(213, 217, 224) 0px 0px 0px ${wrapped ? 1.5 : 3}px`);
  const got = fitTrendFlag(r.flag);
  assert.equal(got.wrapped, true);
  // 카드 50 - 틈 1×2 - 테두리 1.5×2
  assert.equal(r.flag.style.width, "45px");
});

test("J103 보완: 줄을 바꾼 알약 아래로 그 줄의 모든 카드 윗 여백을 함께 늘린다(등급 · 점수 · 막대 높이 유지)", () => {
  const r = row(3);
  fitTrendFlags({ querySelectorAll: () => [r.flag] } as unknown as ParentNode);
  // 알약 아래(카드 위 -8 + 3줄 높이 39.8) - 카드 위 - 윗 테두리 2 + 틈 2.4 = 32.2px (원래 9px보다 크다). 0.1px 올림이라 소수 오차로 32.3px까지 된다
  const pads = r.cols.map((c) => c.style.paddingTop);
  assert.ok(pads.every((p) => p === pads[0]) && parseFloat(pads[0]) >= 32.2 && parseFloat(pads[0]) <= 32.3, pads.join());
});

test("J103 보완: 카드 2장은 예전(J103)처럼 7px 한 줄로 두고 카드 최소 폭을 넓힌다", () => {
  const r = row(2);
  const got = fitTrendFlag(r.flag);
  assert.equal(got.widened, true);
  assert.equal(got.wrapped, undefined);
  assert.equal(r.lines(), 1);
  assert.notEqual(r.cols[1].style.minWidth, "");
});

test("J103 보완: 분야명이 7px로도 넘치면 괄호 조각 안 띄어쓰기 자리에서도 줄을 바꾸고(loose) 처음 크기부터 다시 맞춘다", () => {
  const classes = new Set<string>();
  const style = { fontSize: "" };
  const font = () => (style.fontSize ? parseFloat(style.fontSize) : 9);
  // 「(Data Analyst)」: 한 조각 60px(9px), loose면 「(Data」 25 · 「Analyst)」 35
  const pieces = () => (classes.has("loose") ? [25, 35] : [60]).map((w) => (w * font()) / 9);
  const field = {
    style,
    getBoundingClientRect: () => ({ left: 0, right: 40 }),
    ownerDocument: { createRange: () => ({ selectNodeContents: () => {}, getClientRects: () => pieces().map((w) => ({ width: w, left: 0, right: w })) }) },
  };
  const trend = {
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    querySelectorAll: () => [field],
    ownerDocument: { defaultView: { getComputedStyle: () => ({ fontSize: "9px" }) } },
  } as unknown as HTMLElement;
  assert.deepEqual(fitTrendField(trend), { font: 9, fits: true, loose: true });
  assert.ok(classes.has("loose"));
});

test("J103 보완: 3장 이상 카드 폭은 똑같이 나누고, 카드 안 글은 낱말 중간에서 자르지 않으며, PDF도 화면과 같은 순서(알약 → 분야명 → 등급)로 맞춘다", () => {
  const css = read("src/components/resultReport.css");
  assert.match(css, /\.rr-trend > \.rr-trend-col:first-child:nth-last-child\(n\+3\), \.rr-trend > \.rr-trend-col:first-child:nth-last-child\(n\+3\) ~ \.rr-trend-col \{ min-width:0; \}/);
  assert.match(css, /\.rr-sheet \.rr-trend-col, \.rr-sheet \.rr-trend-col \* \{ overflow-wrap:normal; \}/);
  assert.match(css, /\.rr-trend-col > small \{ white-space:nowrap; \}/);
  assert.match(read("src/components/ReportCaseParts.tsx"), /fitTrendFlags\(trend\);\s*fitTrendField\(trend\);\s*fitTrendGrades\(trend\);/);
  const pdf = read("src/data/renderReportPdf.tsx");
  const at = ["fitTrendFlags(report);", "fitTrendFields(report);", "fitTrendGrades(report);", "copyComputedStyles("].map((s) => pdf.indexOf(s));
  assert.ok(at[0] > 0 && at.every((x, i) => i === 0 || x > at[i - 1]), "알약 → 분야명 → 등급 → copyComputedStyles");
});
