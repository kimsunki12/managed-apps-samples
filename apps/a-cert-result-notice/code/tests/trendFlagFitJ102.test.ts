// 01-③ 카드 위 알약이 자기 카드 밖으로 나가 옆 카드 · 알약과 겹치지 않게 한다 (J102, Contoso 고객 담당자 11-20 18:00 「노란색 박스 상단 곡선 소제목이 옆 박스와 겹치지 않게 폭 조정」).
//   · 카드에 들어가면 그대로(9px · 여백 8px). 넘치면 여백을 줄이고(tight), 그래도 넘치면 글자를 줄인다(최소 7px). 문구 · 한 줄은 그대로
//   · 빗금 알약의 회색 테두리(box-shadow 3px)도 폭으로 친다
//   · 화면은 TrendTag의 layout effect, PDF는 renderReportPdf가 인라인 스타일을 복사하기 전에 같은 함수로 잰다
// 폭은 가상 값이다. 실제 794 · 1040px · PDF 경로 수치와 캡처는 세션 files/captures/j102-before · j102-after에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FLAG_MIN_FONT, FLAG_TIGHT, fitTrendFlag, fitTrendFlags } from "../src/components/trendFlagFit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/** 가짜 카드(border-box). J103부터 7px로도 안 들어가면 최소 폭을 넓히므로 style.minWidth를 폭에 반영한다 */
function fakeCol(colWidth: number) {
  const style = { minWidth: "" };
  return {
    style,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ boxSizing: "border-box" }) } },
    getBoundingClientRect: () => ({ width: Math.max(colWidth, parseFloat(style.minWidth) || 0) }),
  };
}

/** 글 폭이 글자 크기에 비례하는 가짜 알약. 「2026년 역량평가 반영」은 9px에서 약 81.7px이다 */
function flag(textAt9: number, colWidth: number, hatched = false) {
  const classes = new Set<string>(hatched ? ["hatched"] : []);
  const style = { fontSize: "" };
  const pad = () => (classes.has(FLAG_TIGHT) ? (hatched ? 2 : 4) : 8);
  const font = () => (style.fontSize ? parseFloat(style.fontSize) : 9);
  const col = fakeCol(colWidth);
  const el = {
    style,
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    closest: () => col,
    getBoundingClientRect: () => ({ width: (textAt9 * font()) / 9 + 2 * pad() }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({
      fontSize: `${font()}px`, paddingLeft: `${pad()}px`, paddingRight: `${pad()}px`, borderLeftWidth: "0px", borderRightWidth: "0px",
      boxShadow: hatched ? "rgb(213, 217, 224) 0px 0px 0px 3px" : "none",
    }) } },
  };
  return { el: el as unknown as HTMLElement, classes, width: () => el.getBoundingClientRect().width };
}

test("J102: 카드에 들어가는 알약은 그대로 둔다 (PDF 1040 두 칸 109.5px)", () => {
  const f = flag(81.7, 109.5);
  assert.deepEqual(fitTrendFlag(f.el), { font: 9, tight: false, fits: true });
  assert.equal(f.el.style.fontSize, "");
  assert.ok(!f.classes.has(FLAG_TIGHT));
});

test("J102: Contoso 그림처럼 좁은 카드(화면 794, 76.5px)에서는 여백 · 글자를 줄여 카드 안 양끝 1px씩 남긴다", () => {
  const f = flag(81.7, 76.5);
  const r = fitTrendFlag(f.el);
  assert.ok(r.tight && r.fits && r.font >= FLAG_MIN_FONT && r.font < 9, JSON.stringify(r));
  assert.ok(f.width() <= 76.5 - 2, `알약 ${f.width()}`);
  // 다시 재면(폭이 바뀐 뒤) 처음 상태에서 시작한다
  const wide = flag(81.7, 76.5);
  fitTrendFlag(wide.el);
  (wide.el as unknown as { closest: () => unknown }).closest = () => fakeCol(120);
  assert.deepEqual(fitTrendFlag(wide.el), { font: 9, tight: false, fits: true });
});

test("J102: 빗금 알약은 회색 테두리 3px까지 카드 안에 넣는다", () => {
  const f = flag(81.7, 76.5, true);
  const r = fitTrendFlag(f.el);
  assert.ok(r.fits && r.font >= FLAG_MIN_FONT, JSON.stringify(r));
  assert.ok(f.width() + 6 <= 76.5 - 2, `알약 ${f.width()} + 테두리 6`);
});

test("J102 · J103: 7px로도 안 들어가면 7px에서 멈추고 카드 최소 폭을 알약만큼 넓힌다 (말줄임 · 줄바꿈 없음)", () => {
  const f = flag(81.7, 40);
  const col = (f.el as unknown as { closest: () => ReturnType<typeof fakeCol> }).closest();
  assert.deepEqual(fitTrendFlag(f.el), { font: FLAG_MIN_FONT, tight: true, fits: true, widened: true });
  assert.equal(col.style.minWidth, `${Math.ceil(f.width() + 2)}px`);
  // 다시 재면 넓힌 폭을 지우고 처음부터 맞춘다
  col.style.minWidth = "999px";
  fitTrendFlag(f.el);
  assert.equal(col.style.minWidth, `${Math.ceil(f.width() + 2)}px`);
});

test("J102: 화면 TrendTag와 PDF가 같은 함수로 맞추고, PDF는 인라인 스타일 복사 전에 부른다", () => {
  const parts = read("src/components/ReportCaseParts.tsx");
  assert.match(parts, /fitTrendFlag\(flag\)/);
  const pdf = read("src/data/renderReportPdf.tsx");
  const fit = pdf.indexOf("fitTrendFlags(report);");
  assert.ok(fit > 0 && fit < pdf.indexOf("copyComputedStyles("), "fitTrendFlags는 copyComputedStyles 앞");
  const css = read("src/components/resultReport.css");
  assert.match(css, /\.rr-trend-flag \{[^}]*white-space:nowrap/);
  assert.match(css, /\.rr-trend-flag\.tight \{/);
  assert.equal(typeof fitTrendFlags, "function");
});
