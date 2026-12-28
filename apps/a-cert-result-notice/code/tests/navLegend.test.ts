import { appSource, screenSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { processingStageActors, WORKFLOW_ACTOR_LABEL, WORKFLOW_LEGEND } from "../src/domain/workflowLegend.ts";
import { PROCESSING_STAGES } from "../src/data/processingProgress.ts";
import { AUTO_PROCESS_ENABLED } from "../src/domain/intakeStart.ts";
import { ADMIN_CODE } from "../src/domain/adminUnlock.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = appSource();
const css = read("styles.css");
const legendSource = read("domain/workflowLegend.ts") + read("components/WorkflowLegend.tsx");

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const rule = (selector: string) => {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `${selector} 규칙이 있어야 한다`);
  return m[1];
};
const color = (block: string, prop: string) => {
  const m = block.match(new RegExp(`(?:^|[\\s;])${prop}:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(m, `${prop} 색`);
  return m[1];
};

test("상단 메뉴: 업무 순서 5개(자료 올리기 → 처리 현황 → 검수 → 메일 발송 → 결과 대시보드)와 오른쪽 끝 관리, 줄바꿈 없이 한 줄(좁으면 가로 스크롤)", () => {
  const nav = screenSource("App").match(/<nav className="main-nav[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav);
  assert.match(nav[1], /WORK_TABS\.map\(/);
  assert.match(nav[1], /ADMIN_TAB\.label/);
  const contract = screenSource("contract");
  const labels = [...contract.slice(contract.indexOf("WORK_TABS"), contract.indexOf("];")).matchAll(/label: "([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(labels, ["자료 올리기", "처리 현황", "검수", "메일 발송", "결과 대시보드"]);
  assert.match(contract, /ADMIN_TAB = \{ key: "admin", label: "관리" \}/, "메뉴 이름은 「관리」");
  assert.ok(!contract.includes("규칙 관리") && !contract.includes("운영 현황"), "「운영 현황」 탭은 처리 현황 · 메일 발송으로 나눠 옮겼다");
  const navCss = rule(".main-nav");
  assert.match(navCss, /display:\s*flex/);
  assert.match(navCss, /flex-wrap:\s*nowrap/);
  assert.match(navCss, /overflow-x:\s*auto/);
  assert.doesNotMatch(navCss, /grid/);
  assert.match(rule(".nav-item"), /white-space:\s*nowrap/);
  assert.doesNotMatch(css, /\.main-nav\s*\{[^}]*grid-template-columns/);
});

test("메뉴 색: Contoso 주황 계열이고 글자 대비가 일반 글자 기준(4.5:1) 이상이다", () => {
  assert.match(css, /--contoso-orange:\s*#FF9700/i);
  const bar = color(rule(".main-nav"), "background");
  assert.ok(contrast(color(rule(".nav-item"), "color"), bar) >= 4.5, "메뉴 글자 / 메뉴 바");
  assert.ok(contrast(color(rule(".nav-item:hover"), "color"), color(rule(".nav-item:hover"), "background")) >= 4.5, "마우스 올림");
  assert.ok(contrast(color(rule(".nav-item.on"), "color"), "#FF9700") >= 4.5, "선택 메뉴(주황 위 글자)");
  assert.ok(contrast(color(rule(".step-num"), "color"), color(rule(".step-num"), "background")) >= 4.5, "번호 칩");
  assert.ok(contrast("#FFFFFF", color(rule(".nav-item.on .step-num"), "background")) >= 4.5, "선택 번호 칩");
});

test("자동·직접 범례: 배지 글자 대비 4.5:1 이상, 두 배지 모두 글자로 구분한다", () => {
  assert.ok(contrast("#111827", "#FF9700") >= 4.5, "직접 배지");
  assert.ok(contrast("#FFFFFF", "#006ECD") >= 4.5, "자동 배지");
  assert.deepEqual(WORKFLOW_ACTOR_LABEL, { manual: "직접", auto: "자동" });
});

test("범례 내용은 현재 앱 동작과 맞다: 처리 시작·검수·PDF·발송 승인은 직접, 검증·채점·AI 진단·승인 뒤 발송은 자동", () => {
  const of = (text: string) => WORKFLOW_LEGEND.find(s => s.text.includes(text))?.actor;
  assert.equal(AUTO_PROCESS_ENABLED, false, "자동 처리 시작이 꺼져 있는 동안에만 「처리 시작」을 직접으로 적는다");
  assert.equal(of("원본 올리기"), "manual");
  assert.equal(of("처리 시작"), "manual");
  assert.equal(of("검수 · PDF · 메일 승인"), "manual");
  assert.equal(of("새 파일 감지"), "auto");
  assert.equal(of("검증·채점·AI 진단"), "auto");
  assert.equal(of("승인 뒤 발송"), "auto");
  assert.ok(!/WORKFLOW_ADMIN_ITEM|wl-admin/.test(legendSource), "「관리」 메뉴 별도 배지 항목은 뺐다");
});

test("범례는 화살표 흐름을 두고 한 줄로 고정한다 (줄바꿈 · 가로 넘침 없음)", () => {
  assert.match(read("components/WorkflowLegend.tsx"), /wl-steps/);
  assert.match(css, /\.wl-step \+ \.wl-step::before \{ content: "→"/);
  const box = rule(".workflow-legend");
  assert.match(box, /flex-wrap:\s*nowrap/);
  assert.match(box, /white-space:\s*nowrap/);
  assert.match(box, /overflow:\s*hidden/);
  assert.match(rule(".wl-steps"), /flex-wrap:\s*nowrap/);
  assert.doesNotMatch(css, /\.workflow-legend\s*\{[^}]*flex-wrap:\s*wrap/);
});

test("처리 결과 6단계 카드마다 직접 · 자동 배지(글자)가 있고, 처리 시작은 자동 시작 설정을 따른다", () => {
  assert.deepEqual(PROCESSING_STAGES, ["원본 업로드", "처리 시작", "추출·검증·채점", "AI 진단 작성", "저장·검증·공개", "담당자 검수"]);
  assert.deepEqual(processingStageActors(false), ["manual", "manual", "auto", "auto", "auto", "manual"]);
  assert.deepEqual(processingStageActors(), processingStageActors(AUTO_PROCESS_ENABLED));
  assert.equal(processingStageActors(true)[1], "auto", "자동 시작이 켜지면 처리 시작 카드는 자동");
  const card = read("components/ProcessingStatus.tsx");
  assert.match(card, /wl-\$\{actors\[index\]\}[^>]*>\{WORKFLOW_ACTOR_LABEL\[actors\[index\]\]\}/);
  assert.ok(!read("data/processingProgress.ts").includes('"자동 처리 시작"'), "카드 이름에 「자동 처리 시작」을 쓰지 않는다");
  assert.ok(!read("data/processingProgress.ts").includes("자동 처리 시작 "), "진행 안내 문구에도 「자동 처리 시작」을 쓰지 않는다");
});

test("범례는 위쪽 띠를 줄이려고 「처리 현황」 안에 접어 한 번만 그리고, 인쇄 때는 숨기며, 활성화 코드를 쓰지 않는다", () => {
  assert.equal([...app.matchAll(/<WorkflowLegend \/>/g)].length, 1);
  assert.ok(!screenSource("App").includes("<WorkflowLegend"), "모든 화면 공통 띠에는 두지 않는다");
  assert.match(screenSource("StatusScreen"), /<details className="panel-card status-help"><summary>[^<]+<\/summary><WorkflowLegend \/><\/details>/);
  assert.ok(read("components/WorkflowLegend.tsx").includes("no-print"));
  assert.ok(!legendSource.includes(ADMIN_CODE));
  for (const banned of ["Contoso_Demo", "CONS", "Sunki", "PwC"]) assert.ok(!legendSource.includes(banned), banned);
});
