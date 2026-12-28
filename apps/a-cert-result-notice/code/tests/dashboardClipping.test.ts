// J107: 결과 대시보드 글자 잘림 · 카드 밖 넘침(J106 다운로드 바 밖의 것). .css는 노드에서 그리지 않으므로 글로 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/components/dashboard/screens/orgScreens.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (sel: string) => {
  const at = css.indexOf(`${sel} {`);
  assert.ok(at >= 0, sel);
  return css.slice(at, css.indexOf("}", at));
};

test("조직별 현황 축 눈금(「100%」)은 한 줄 그대로 — 앱 공통 overflow-wrap:anywhere로 세로로 쪼개지지 않는다", () => {
  assert.match(rule(".org-axis-ticks span"), /white-space: nowrap;/);
});

test("조직별 현황(팀 단위) 막대 끝 「100.0%」 값이 막대 영역 오른쪽 여백 안에 들어간다(띄움 6px + 글자 45px)", () => {
  assert.match(rule(".org-rate-plot"), /padding-right: 52px;/);
  assert.match(rule(".org-pair em"), /transform: translate\(6px, -50%\);/, "띄움 6px이 바뀌면 여백도 다시 잰다");
});

test("팀 대시보드 직급별 Target 카드: 표 머리는 띄어쓰기에서만 줄바꿈, 머리 버튼 줄은 카드 밖으로 나가지 않고 줄바꿈", () => {
  const th = rule(".org-rank-stacked .org-table-wrap .dsh-table th");
  assert.match(th, /white-space: normal;/, "머리 글자 줄바꿈 허용");
  assert.match(th, /word-break: keep-all;/, "「달성률」 같은 낱말 안에서는 자르지 않음");
  assert.match(th, /overflow-wrap: normal;/, "앱 공통 anywhere 끔");
  assert.match(rule(".org-rank-stacked .org-table-wrap .dsh-table th, .org-rank-stacked .org-table-wrap .dsh-table td"), /padding: 7px 6px;/);
  const actions = rule(".org-rank-stacked .dsh-card-actions");
  assert.match(actions, /flex: 0 1 auto;/, "dashboard.css의 flex:none을 풀어 카드 폭 안에 둔다");
  assert.match(actions, /flex-wrap: wrap;/, "좁으면 [데이터 다운로드]가 다음 줄로");
  assert.match(rule(".org-rank-stacked .org-gauge small"), /word-break: keep-all;/, "게이지 설명이 「응 / 시」처럼 낱말 중간에서 끊기지 않음");
});
