import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const rule = (selector: string, from = 0) => {
  const at = css.indexOf(`${selector} {`, from);
  assert.ok(at >= 0, `${selector} 규칙이 없습니다`);
  return css.slice(at, css.indexOf("}", at));
};

test("분야 칩이 많아도(26개 이상) 왼쪽 목록 위쪽은 줄어들고 칩 줄은 제 안에서 스크롤된다", () => {
  const top = rule(".roster-top");
  assert.match(top, /flex: 0 1 auto;/);
  assert.match(top, /min-height: 0;/);
  assert.match(top, /overflow-y: auto;/);
  const chips = rule(".roster-top .group-summary");
  assert.match(chips, /max-height: \d+px;/);
  assert.match(chips, /overflow-y: auto;/);
});

test("응시자 목록은 몇 줄은 늘 보이고, 쪽 넘김 · 확정 · 일괄 PDF 버튼 줄은 줄어들지 않아 화면 안에 남는다", () => {
  const items = rule(".roster-items");
  assert.match(items, /flex: 1 1 0;/);
  assert.match(items, /min-height: 1[2-9]\dpx;/);
  assert.match(css, /\.roster-pager, \.roster-bottom \{ flex-shrink: 0; \}/);
});

test("좁은 화면에서는 목록이 예전처럼 내용 높이(최대 240px)를 쓴다", () => {
  const narrow = css.slice(css.indexOf("@media (max-width: 1100px)"));
  const items = rule(".roster-items", css.length - narrow.length);
  assert.match(items, /flex: none;/);
  assert.match(items, /max-height: 240px;/);
});

test("필터 세 칸은 목록 폭 300px(칸 합 267px)에서도 「기술분야: 전체」 · 「등급: 전체」 · 「점수 높은순」이 잘리지 않는 최소 폭을 갖는다(J85)", () => {
  const cols = rule(".filter-row-3").match(/grid-template-columns: minmax\((\d+)px, [\d.]+fr\) minmax\((\d+)px, [\d.]+fr\) minmax\((\d+)px, [\d.]+fr\);/);
  assert.ok(cols, "칸마다 minmax(최소 폭, 비율)");
  const [tech, grade, sort] = cols.slice(1).map(Number);
  // Edge(Chromium) · Pretendard 11.5px · 오른쪽 여백 1px로 잰 글자 폭: 93 · 73 · 80px
  assert.ok(tech >= 93 && grade >= 73 && sort >= 80);
  assert.ok(tech + grade + sort + 2 * 4 <= 267, "세 칸이 한 줄에 들어간다");
  assert.match(rule(".filter-row-3 select"), /padding: 0 1px 0 4px;/);
});
