import { appSource, screenSource } from "./appSource.mjs";
// 관리 기능 잠금 (J44) 시험: 코드 틀림 → 잠금 유지, 맞음 → 활성, 비활성화 → 다시 잠금, 이 탭 동안만 유지, 주소 문(?delete=1)은 더 이상 없음
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADMIN_CODE, ADMIN_UNLOCK_KEY, WRONG_CODE_MESSAGE, codeMatches, lock, readUnlocked, tryUnlock, type AdminStorage } from "../src/domain/adminUnlock.ts";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function memoryStorage(): AdminStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
}

test("코드가 정확히 같을 때만 맞다 (대소문자 · 앞뒤 글자 · 빈 값은 틀림)", () => {
  assert.equal(codeMatches(ADMIN_CODE), true);
  for (const wrong of ["", ` ${ADMIN_CODE}`, `${ADMIN_CODE} `, ADMIN_CODE.toUpperCase(), `${ADMIN_CODE}x`, ADMIN_CODE.slice(1)]) assert.equal(codeMatches(wrong), false, JSON.stringify(wrong));
});

test("코드가 틀리면 잠금이 그대로이고 안내 문구가 나온다", () => {
  const storage = memoryStorage();
  const outcome = tryUnlock(`${ADMIN_CODE}x`, storage);
  assert.deepEqual(outcome, { unlocked: false, message: WRONG_CODE_MESSAGE });
  assert.ok(WRONG_CODE_MESSAGE.includes("코드가 맞지 않습니다"));
  assert.equal(readUnlocked(storage), false);
  assert.equal(storage.map.size, 0);
});

test("코드가 맞으면 활성화되고 같은 탭에서 다시 열어도 유지된다, 비활성화하면 다시 잠긴다", () => {
  const storage = memoryStorage();
  assert.equal(readUnlocked(storage), false, "처음에는 잠김");
  assert.deepEqual(tryUnlock(ADMIN_CODE, storage), { unlocked: true, message: "" });
  assert.equal(readUnlocked(storage), true);
  lock(storage);
  assert.equal(readUnlocked(storage), false);
  assert.equal(storage.map.has(ADMIN_UNLOCK_KEY), false);
});

test("저장소를 못 쓰거나 없어도 멈추지 않는다 (활성은 이 화면 안에서만, 못 읽으면 잠김)", () => {
  const broken: AdminStorage = { getItem: () => { throw new Error("막힘"); }, setItem: () => { throw new Error("막힘"); }, removeItem: () => { throw new Error("막힘"); } };
  assert.equal(readUnlocked(broken), false);
  assert.equal(tryUnlock(ADMIN_CODE, broken).unlocked, true);
  assert.doesNotThrow(() => lock(broken));
  assert.equal(readUnlocked(null), false);
  assert.equal(tryUnlock(ADMIN_CODE, null).unlocked, true);
  assert.equal(tryUnlock("틀림", null).unlocked, false);
});

test("활성 상태는 sessionStorage에만 두고 영구 저장(localStorage)하지 않는다", () => {
  const logic = source("src/domain/adminUnlock.ts");
  assert.match(logic, /window\.sessionStorage/);
  assert.ok(!/localStorage/.test(logic));
});

test("코드 값은 상수 한 곳에만 있고 화면 문구 · 문서에는 쓰지 않는다", () => {
  const logic = source("src/domain/adminUnlock.ts");
  assert.equal(logic.split(ADMIN_CODE).length - 1, 1, "상수 정의 한 곳");
  const others = ["src/components/AdminToolsSection.tsx", "src/App.tsx", "src/screens/AdminScreen.tsx", "src/screens/admin/AdminLayout.tsx", "src/screens/admin/adminSections.ts", "src/components/RulesPage.tsx", "src/components/RoundDeletePanel.tsx", "src/data/roundDelete.ts", "src/domain/roundDelete.ts", "docs/결정기록.md", "docs/회차_삭제_설계.md", "docs/HANDOVER.md", "docs/라이브_반영_절차.md"];
  for (const file of others) assert.ok(!new RegExp(`(?<![A-Za-z가-힣])${ADMIN_CODE}(?![A-Za-z가-힣])`).test(source(file)), file);
});

test("관리 탭의 접이식 관리 기능 영역: 코드 입력칸 · 활성화 · 비활성화 · 활성일 때만 규칙 편집 · 변경 이력 · 삭제 화면", () => {
  const section = source("src/components/AdminToolsSection.tsx");
  assert.match(section, /<details[^>]*admin-tools/);
  assert.match(section, /관리 기능/);
  assert.match(section, />활성화<\/button>/);
  assert.match(section, />비활성화<\/button>/);
  assert.match(section, /unlocked \? <>[\s\S]*\{children\}[\s\S]*<\/> : <form/, "잠겨 있으면 children을 그리지 않음");
  const page = screenSource("AdminScreen");
  assert.match(page, /<h1>관리<\/h1>\s*<p>[^<]*<\/p><\/div><\/div>\s*<AdminToolsSection>/, "코드 입력 전에는 제목과 입력 칸만 보인다");
  const inside = page.match(/<AdminToolsSection>([\s\S]*?)<\/AdminToolsSection>\s*<\/main>/);
  assert.ok(inside, "관리 기능 영역");
  for (const part of [/<AutoProcessSwitch \/>/, /<RulesEditor [^>]*\/>/, /<NoticeRecipientsEditor [^>]*\/>/, /cloneElement\(manualUploadCard/, /cloneElement\(testHelp/, /<RoundDeletePanel /])
    assert.match(inside[1], part, `잠금 안: ${part}`);
  assert.doesNotMatch(page.replace(inside[1], ""), /<AutoProcessSwitch|<RulesEditor|<NoticeRecipientsEditor|<RoundDeletePanel|\{manualUploadCard\}|\{testHelp\}|cloneElement\(/, "잠금 밖에는 설정 · 보조 도구 · 삭제가 없다");
  const rules = source("src/components/RulesPage.tsx");
  assert.ok(!/ExplanationLinksEditor/.test(rules), "해설지 링크 표는 관리 탭에 없다 (1번 메뉴로 이동)");
  assert.ok(!/<main/.test(rules), "편집기는 잠금 안에서만 그려진다");
  assert.match(rules, /export function RulesEditor/);
  assert.match(rules, /loadRulesHistory/);
  assert.ok(!/loadRulesHistory/.test(page), "잠겨 있는 동안 규칙 이력을 읽지 않는다");
  assert.match(section, /<details className="panel-card admin-tools" open>/, "잠긴 동안에도 코드 입력 칸이 바로 보인다");
  assert.ok(!/localStorage/.test(section) && /readUnlocked|tabStorage/.test(section), "J44 저장 방식 재사용");
});

test("해설지 링크 표는 「메일 발송」 화면에 있고 관리 탭에는 없다", () => {
  const app = appSource();
  assert.match(screenSource("MailScreen"), /<ExplanationLinksEditor batch=\{activeBatch\} fields=\{/);
  assert.equal((app.match(/<ExplanationLinksEditor/g) ?? []).length, 1);
  assert.ok(!/ExplanationLinksEditor|stdField/.test(screenSource("AdminScreen")));
});

test("주소 끝 ?delete=1만으로는 열리지 않는다 (앱이 delete 값을 읽지 않음)", () => {
  const app = appSource();
  assert.ok(!/["']delete["']/.test(app) && !/\bDELETE_ENABLED\b/.test(app));
});

test("?intake=1 문은 그대로이고 같은 코드로 intake가 열리지도 않는다", () => {
  const app = appSource();
  assert.match(app, /INTAKE_ENABLED = typeof window !== "undefined" && new URLSearchParams\(window\.location\.search\)\.get\("intake"\) === "1"/);
  assert.ok(!/adminUnlock/.test(app), "App은 잠금 로직을 직접 쓰지 않는다");
});

test("읽기 전용 샘플을 고르면 미리 체크할 회차를 주지 않고, 샘플 회차는 삭제 목록에 오르지 않는다", () => {
  assert.match(appSource(), /batchKey=\{preview \? null : activeBatch\?\.id \?\? null\}/);
  assert.match(source("src/components/RoundDeletePanel.tsx"), /roundDeleteGroups\(rounds\)/, "목록은 형식 키만 (샘플 키 제외)");
});
