import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyStageMessage, mailEntryFilter, reportReturnFilter, sharesRosterFilter } from "../src/domain/mailFilterDefault.ts";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const app = appSource();
const fresh = () => ({ picked: false, defaulted: false });

test("메일 미리보기에 처음 들어올 때 검수 대상이 0명이고 자동 통과가 있으면 「자동 통과」를 보인다", () => {
  assert.equal(mailEntryFilter("검수대상", fresh(), 0, 6), "자동통과");
});

test("검수 대상이 있으면 기본값(검수 대상)을 그대로 둔다", () => {
  assert.equal(mailEntryFilter("검수대상", fresh(), 2, 4), "검수대상");
});

test("자동 통과도 0명이면 바꾸지 않는다(빈 탭으로 옮기지 않음)", () => {
  assert.equal(mailEntryFilter("검수대상", fresh(), 0, 0), "검수대상");
});

test("사용자가 이미 탭을 골랐거나 기본값이 아닌 탭이면 덮어쓰지 않는다", () => {
  assert.equal(mailEntryFilter("검수대상", { picked: true, defaulted: false }, 0, 6), "검수대상");
  assert.equal(mailEntryFilter("ALL", fresh(), 0, 6), "ALL");
  assert.equal(mailEntryFilter("검수완료", fresh(), 0, 6), "검수완료");
});

test("성적표 · 검수로 돌아가면 우리가 바꾼 기본값만 원래(검수 대상)로 되돌린다", () => {
  assert.equal(reportReturnFilter("자동통과", { picked: false, defaulted: true }), "검수대상");
  assert.equal(reportReturnFilter("자동통과", { picked: true, defaulted: true }), "자동통과");
  assert.equal(reportReturnFilter("자동통과", { picked: false, defaulted: false }), "자동통과");
});

test("App은 탭 클릭을 「직접 고름」으로 기록하고, 회차를 바꾸면 기록을 지우며, 두 화면이 같은 기본값 규칙을 쓴다", () => {
  assert.match(app, /useState\("검수대상"\)/);
  assert.match(app, /mailTabEntry\.current\.picked = true; setStatusFilter\(k\)/);
  assert.match(app, /mailTabEntry\.current = \{ picked: false, defaulted: false \}/);
  assert.match(app, /sharesRosterFilter\(nav\)/);
  assert.match(app, /if \(rosterScreen\)/);
  assert.ok(!app.includes('if (nav === "email") {\n      if (mailEntryHandled'));
  assert.match(app, /reportReturnFilter\(statusFilter, entry\)/);
});

test("검수와 메일 발송은 같은 목록 화면으로 보고, 다른 탭은 보지 않는다", () => {
  assert.equal(sharesRosterFilter("review"), true);
  assert.equal(sharesRosterFilter("mail"), true);
  for (const nav of ["upload", "status", "dashboard", "admin", "report", "email"]) assert.equal(sharesRosterFilter(nav), false);
});

test("성적표 · 검수에 처음 들어와도 같은 규칙이다(검수 대상 0 + 자동 통과 6 → 자동 통과, 고른 탭은 유지)", () => {
  assert.equal(mailEntryFilter("검수대상", fresh(), 0, 6), "자동통과");
  assert.equal(mailEntryFilter("검수대상", { picked: true, defaulted: false }, 0, 6), "검수대상");
  // 두 화면을 오가는 동안은 다시 정하지 않으므로, 화면을 완전히 떠나야 기본값이 원래대로 돌아간다
  assert.equal(reportReturnFilter("자동통과", { picked: false, defaulted: true }), "검수대상");
});

test("오른쪽 창 안내: 응시자가 있는데 필터만 비면 처리 실패처럼 말하지 않는다", () => {
  const filtered = emptyStageMessage(false, 6);
  assert.match(filtered, /선택한 상태/);
  assert.match(filtered, /다른 상태를 고르세요/);
  assert.ok(!/업로드|처리/.test(filtered));
  const none = emptyStageMessage(false, 0);
  assert.match(none, /공개된 응시자 결과가 없습니다/);
  assert.match(none, /저장·검증·공개/);
  assert.ok(!none.includes("Step"));
  assert.equal(emptyStageMessage(true, 0), "실제 결과 조회 중…");
  assert.equal(emptyStageMessage(true, 6), "실제 결과 조회 중…");
  assert.ok(app.includes("emptyStageMessage(loading, candidates.length)"));
  assert.ok(!app.includes("Step 4"));
});

test("왼쪽 목록 제목과 부제는 일반 사용자가 읽을 수 있는 말이다", () => {
  assert.ok(app.includes('mailTab ? "메일 미리보기 · 응시자 목록" : "응시자 · 검수"'));
  assert.ok(app.includes('"현재 처리 중인 회차의 결과만 표시"'));
  assert.ok(!app.includes("ActiveRunId 결과만"));
  assert.ok(!app.includes("메일 시각 미리보기"));
});
