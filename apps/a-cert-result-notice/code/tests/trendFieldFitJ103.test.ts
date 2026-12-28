// 01-③ 카드의 분야명이 카드 밖으로 나가지 않게 한다 (J103, Contoso 고객 담당자 11-23 09:39 「Security … 박스내부 내에 모두 들어오게 … 슬래시(/) 기준으로 줄바꿈」).
//   · 줄바꿈은 CSS가 한다: 괄호 앞, 그래도 넓으면 괄호 안 「/」 뒤(FieldBreak). 분야명은 카드 폭을 늘리지 않는다(contain:inline-size)
//   · 그래도 한 조각이 카드보다 넓으면 그 줄(ghost 포함) 글자를 함께 줄인다(최소 7px)
// 폭은 가상 값이다. 실제 794 · 1040px · PDF 경로 수치와 캡처는 세션 files/captures/j103-before2 · j103-after · j103-zoom에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FIELD_MIN_FONT, fitTrendField } from "../src/components/trendFieldFit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/** 조각(9px에서의 폭)이 한 줄씩 왼쪽부터 놓이는 가짜 분야명. 조각 폭은 글자 크기에 비례한다 */
function row(boxWidth: number, ...fieldPieces: number[][]) {
  const fields = fieldPieces.map((pieces) => {
    const style = { fontSize: "" };
    const font = () => (style.fontSize ? parseFloat(style.fontSize) : 9);
    return {
      style,
      getBoundingClientRect: () => ({ left: 10, right: 10 + boxWidth }),
      ownerDocument: {
        createRange: () => ({
          selectNodeContents: () => {},
          getClientRects: () => pieces.map((w) => ({ width: (w * font()) / 9, left: 10, right: 10 + (w * font()) / 9 })),
        }),
      },
    };
  });
  const trend = {
    classList: { add: () => {}, remove: () => {} },
    querySelectorAll: () => fields,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ fontSize: "9px" }) } },
  };
  return { trend: trend as unknown as HTMLElement, fonts: () => fields.map((f) => f.style.fontSize) };
}

test("J103: 「/」 뒤에서 나눈 조각이 카드에 들어가면 글자는 9px 그대로다 (화면 794 · Security(개인정보/ / 컴플라이언스))", () => {
  const r = row(72.5, [38, 46, 60], [38, 46, 60]);
  assert.deepEqual(fitTrendField(r.trend), { font: 9, fits: true });
  assert.deepEqual(r.fonts(), ["", ""]);
});

test("J103: 한 조각이 카드보다 넓으면 그 줄의 카드(ghost 포함)를 같은 크기로 줄인다", () => {
  const r = row(50, [38, 60], [30]);
  const got = fitTrendField(r.trend);
  assert.ok(got.fits && got.font < 9 && got.font >= FIELD_MIN_FONT, JSON.stringify(got));
  assert.ok((60 * got.font) / 9 <= 50 + 0.25);
  assert.deepEqual(r.fonts(), [`${got.font}px`, `${got.font}px`]);
  // 다시 재면 처음(9px)부터 맞춘다
  const wide = row(200, [38, 60]);
  assert.deepEqual(fitTrendField(wide.trend), { font: 9, fits: true });
});

test("J103: 7px로도 안 들어가면 7px에서 멈추고 알린다 (말줄임 · 낱말 자르기 없음)", () => {
  const r = row(20, [60]);
  assert.deepEqual(fitTrendField(r.trend), { font: FIELD_MIN_FONT, fits: false, loose: true });
});

test("J103: 01-③ 분야명도 「/」 뒤에서 나누고, 카드 폭을 늘리지 않으며, PDF는 알약 → 분야명 → 인라인 스타일 복사 순서로 맞춘다", () => {
  const parts = read("src/components/ReportCaseParts.tsx");
  assert.doesNotMatch(parts, /slash=\{false\}/);
  assert.match(parts, /fitTrendFlags\(trend\);\s*fitTrendField\(trend\);/);
  const css = read("src/components/resultReport.css");
  assert.match(css, /\.rr-trend-field, \.rr-trend-fields \{ contain:inline-size; \}/);
  assert.doesNotMatch(css, /\.rr-trend-field \.rr-fb \{[^}]*nowrap/);
  const pdf = read("src/data/renderReportPdf.tsx");
  const flags = pdf.indexOf("fitTrendFlags(report);");
  const fields = pdf.indexOf("fitTrendFields(report);");
  assert.ok(flags > 0 && flags < fields && fields < pdf.indexOf("copyComputedStyles("), "알약 → 분야명 → copyComputedStyles");
});
