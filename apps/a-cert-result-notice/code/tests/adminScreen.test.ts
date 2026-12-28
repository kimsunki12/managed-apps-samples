import { screenSource } from "./appSource.mjs";
// ⚙ 관리 화면 틀: 왼쪽 설정 목록 + 오른쪽 설정 하나, 「메일 주소」 묶음, 빨간 「위험 작업」 묶음
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADMIN_GROUPS, ADMIN_SECTIONS, FIRST_ADMIN_SECTION, adminSection, sectionsOf } from "../src/screens/admin/adminSections.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("설정 목록: 키는 겹치지 않고, 모든 설정은 있는 묶음에 속하며, 처음에는 자동 처리를 보여 준다", () => {
  const keys = ADMIN_SECTIONS.map(s => s.key);
  assert.equal(new Set(keys).size, keys.length);
  const groups = new Set(ADMIN_GROUPS.map(g => g.key));
  for (const s of ADMIN_SECTIONS) {
    assert.ok(groups.has(s.group), s.key);
    assert.ok(s.label.trim() && s.hint.trim(), `${s.key}: 이름과 한 줄 설명`);
  }
  for (const g of ADMIN_GROUPS) assert.ok(sectionsOf(g.key).length > 0, `${g.key} 묶음이 비어 있지 않다`);
  assert.equal(FIRST_ADMIN_SECTION, "auto");
  assert.equal(adminSection("mail").label, "메일 주소");
});

test("위험 작업 묶음은 맨 끝이고 회차 삭제만 들어 있다", () => {
  assert.equal(ADMIN_GROUPS.at(-1)?.key, "danger");
  assert.equal(ADMIN_GROUPS.at(-1)?.label, "위험 작업");
  assert.deepEqual(sectionsOf("danger").map(s => s.key), ["round-delete"]);
  const layout = read("src/screens/admin/AdminLayout.tsx");
  assert.match(layout, /danger \? " admin-danger" : ""/, "위험 작업 칸은 빨간 테두리");
  assert.match(layout, /<MessageBar intent="error" title="위험 작업">/);
  assert.match(read("src/screens/admin/adminScreen.css"), /\.admin-danger \{[^}]*border: 2px solid #B10E1C/);
});

test("메일 주소 칸: 주소 정하기 카드는 한 열 전체 너비, 입력 칸은 480px까지 (이 칸에서만 덮어씀)", () => {
  const css = read("src/screens/admin/adminScreen.css");
  assert.match(css, /#admin-pane-mail \.split-grid \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /#admin-pane-mail \.modal-form \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /#admin-pane-mail \.modal-form label \{ max-width: 480px;/);
  assert.match(read("src/screens/admin/AdminLayout.tsx"), /id=\{`admin-pane-\$\{id\}`\}/);
});

test("「메일 주소」 묶음에 주소 5가지를 모으고, 입력 칸은 NoticeRecipientsEditor를 그대로 쓴다", () => {
  assert.deepEqual(sectionsOf("mail").map(s => s.key), ["mail"]);
  for (const word of ["발신 메일함", "승인 요청 받는 주소", "검증 요약 받는 주소", "테스트 모드 수신 주소", "결과지 시험 열람 계정"])
    assert.ok(adminSection("mail").hint.includes(word), word);
  const page = screenSource("AdminScreen");
  assert.match(page, /<AdminPane id="mail" current=\{section\}><NoticeRecipientsEditor disabled=\{busy\} \/><\/AdminPane>/);
  assert.equal((page.match(/<NoticeRecipientsEditor/g) ?? []).length, 1);
});

test("목록의 설정마다 오른쪽 칸이 정확히 하나 있고, 고른 칸만 보인다(나머지는 숨겨 입력하던 값이 남는다)", () => {
  const page = screenSource("AdminScreen");
  for (const s of ADMIN_SECTIONS) assert.equal((page.match(new RegExp(`<AdminPane id="${s.key}" current=\\{section\\}>`, "g")) ?? []).length, 1, s.key);
  assert.equal((page.match(/<AdminPane /g) ?? []).length, ADMIN_SECTIONS.length);
  assert.match(page, /useState<AdminSectionKey>\(FIRST_ADMIN_SECTION\)/);
  assert.match(page, /<AdminNav current=\{section\} onPick=\{setSection\} \/>/);
  const layout = read("src/screens/admin/AdminLayout.tsx");
  assert.match(layout, /hidden=\{id !== current\}/);
  assert.match(layout, /aria-current=\{s\.key === current \? "true" : undefined\}/);
});

test("회차 삭제 확인 절차는 RoundDeletePanel 그대로이고, 지금 보고 있는 회차를 미리 체크해 둔다는 것을 위에 보여 준다 (J87 여러 회차)", () => {
  const page = screenSource("AdminScreen");
  assert.match(page, /지금 보고 있는 회차 <b>\{batchKeyLabel\(activeBatch\.id\)\}<\/b>/);
  assert.ok(!/위쪽 회차 목록에서 고른 회차/.test(page), "한 회차만 지우던 때의 안내는 없앴다");
  assert.match(page, /<RoundDeletePanel rounds=\{batches\} batchKey=/);
  assert.match(page, /survey=\{surveyRoundLive\} remove=\{deleteRoundLive\}/);
  assert.match(read("src/components/RoundDeletePanel.tsx"), /되돌릴 수 없습니다\. 지우려면 회차 키/);
});
