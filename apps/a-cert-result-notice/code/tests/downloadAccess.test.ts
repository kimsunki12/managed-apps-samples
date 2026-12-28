// 전체 구성원 결과 다운로드의 권한 · 이력 (요청서 3번 시트 Ⅳ-1 C175). 계정 ID는 가짜 값만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOWNLOAD_ADMINS_SECTION, FULL_SCOPE, MAX_DOWNLOAD_ADMINS, accountKey, accountLabel, adminListText, adminsSaveRefusal, describeAdminChanges,
  downloadAdminsFileName, downloadAdminsFileText, downloadAdminsFileVersion, downloadLogEntry, downloadLogFileName, downloadLogText,
  isDownloadAdmin, isDownloadLogFileName, newestLogNames, normalizeAccount, parseAdminList, parseDownloadAdminsFile, parseDownloadLogEntry,
  type DownloadAdmin,
} from "../src/domain/download/downloadAccess.ts";
import { ADMIN_SECTIONS } from "../src/screens/admin/adminSections.ts";

const T = "00000000-0000-4000-8000-000000000000";
const ME = `${T}:11111111-1111-4111-8111-111111111111`;
const OTHER = `${T}:22222222-2222-4222-8222-222222222222`;
const THIRD = `${T}:33333333-3333-4333-8333-333333333333`;
const admins = (...items: [string, string][]): DownloadAdmin[] => items.map(([account, label]) => ({ account, label }));
const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("계정은 「테넌트 ID:개체 ID」 소문자로 비교한다. 로그인 ID가 비면 계정이 없다", () => {
  assert.equal(normalizeAccount(` ${ME.toUpperCase()} `), ME);
  assert.equal(normalizeAccount("someone@example.com"), null);
  assert.equal(normalizeAccount("a:b:c"), null);
  assert.equal(accountKey({ tenantId: T.toUpperCase(), objectId: "11111111-1111-4111-8111-111111111111" }), ME);
  assert.equal(accountKey({ tenantId: "", objectId: "x" }), null);
  assert.equal(accountKey(null), null);
});

test("관리자 목록 입력: 한 줄에 한 명, 이름은 선택, 빈 줄 · # 줄은 건너뛰고 같은 계정은 한 번만. 읽지 못한 줄은 문제로 알린다", () => {
  const { admins: list, problems } = parseAdminList(`# 인재육성팀\n${ME} 관리자 가\n\n${OTHER}\n${ME.toUpperCase()} 중복\nnot-an-account 이름`);
  assert.deepEqual(list, admins([ME, "관리자 가"], [OTHER, ""]));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /읽지 못한 줄이 1개/);
  assert.equal(adminListText(list), `${ME} 관리자 가\n${OTHER}`);
  const many = Array.from({ length: MAX_DOWNLOAD_ADMINS + 1 }, (_, i) => `${T}:${String(i).padStart(12, "0")}`).join("\n");
  assert.match(parseAdminList(many).problems.join(), new RegExp(`${MAX_DOWNLOAD_ADMINS}명까지`));
});

test("목록에 있는 계정만 관리자다. 계정이 없으면 관리자가 아니다", () => {
  const list = admins([ME, "가"]);
  assert.equal(isDownloadAdmin(list, ME), true);
  assert.equal(isDownloadAdmin(list, OTHER), false);
  assert.equal(isDownloadAdmin(list, null), false);
  assert.equal(isDownloadAdmin(null, ME), false);
  assert.equal(accountLabel(list, ME), `가 (${ME})`);
  assert.equal(accountLabel(list, OTHER), OTHER);
});

test("바뀐 점: 추가 · 삭제 · 이름 변경", () => {
  assert.deepEqual(describeAdminChanges(admins([ME, "가"], [OTHER, "나"]), admins([ME, "가2"], [THIRD, ""])), [
    `추가 1명: ${THIRD}`, "삭제 1명: 나", "이름 변경 1명: 가2",
  ]);
  assert.deepEqual(describeAdminChanges(admins([ME, "가"]), admins([ME, "가"])), []);
});

test("저장 거절: 목록 밖 계정은 바꾸지 못하고, 처음엔 자기 계정을 넣어야 하며, 빈 목록 · 변경 없음 · 사유 없음은 저장하지 않는다", () => {
  const ok = { current: admins([ME, "가"]), next: admins([ME, "가"], [OTHER, "나"]), note: "인재육성팀 추가", problems: [], saver: ME };
  assert.equal(adminsSaveRefusal(ok), null);
  assert.match(adminsSaveRefusal({ ...ok, problems: ["문제"] })!, /문제/);
  assert.match(adminsSaveRefusal({ ...ok, saver: null })!, /로그인 계정 ID/);
  assert.match(adminsSaveRefusal({ ...ok, saver: OTHER })!, /지금 관리자 목록에 있는 계정만/);
  assert.match(adminsSaveRefusal({ ...ok, next: [] })!, /한 명 이상/);
  assert.match(adminsSaveRefusal({ ...ok, current: null, next: admins([OTHER, "나"]) })!, /처음 지정할 때는 내 계정/);
  assert.equal(adminsSaveRefusal({ ...ok, current: null }), null);
  assert.equal(adminsSaveRefusal({ ...ok, current: [] }), null);
  assert.match(adminsSaveRefusal({ ...ok, next: ok.current })!, /바뀐 계정이 없습니다/);
  assert.match(adminsSaveRefusal({ ...ok, note: "  " })!, /변경 사유/);
  // 자기를 빼는 것은 막지 않는다 (다른 관리자가 남아 있으면)
  assert.equal(adminsSaveRefusal({ ...ok, current: admins([ME, "가"], [OTHER, "나"]), next: admins([OTHER, "나"]) }), null);
});

test("관리자 설정 파일: 버전 파일 이름 · 저장 글 되읽기 · 모양이 틀리거나 버전이 다르면 던진다", () => {
  assert.equal(downloadAdminsFileName(3), "download-admins-v3.json");
  assert.equal(downloadAdminsFileVersion("download-admins-v12.json"), 12);
  assert.equal(downloadAdminsFileVersion("judging-exceptions-v1.json"), null);
  assert.equal(downloadAdminsFileVersion("download-admins-v0.json"), null);
  const record = { version: 2, admins: admins([ME, "가"], [OTHER, ""]), savedBy: "가", savedAt: "2026-11-09T00:00:00.000Z", note: "처음 지정" };
  const text = downloadAdminsFileText(record);
  assert.deepEqual(parseDownloadAdminsFile(JSON.parse(text), 2), record);
  assert.throws(() => parseDownloadAdminsFile(JSON.parse(text), 3), /버전 값이 이름과 다릅니다/);
  assert.throws(() => parseDownloadAdminsFile({ ...record, admins: [{ account: "bad" }] }, 2), /유효하지 않습니다/);
  assert.throws(() => parseDownloadAdminsFile({ ...record, admins: [{ account: ME }, { account: ME }] }, 2), /두 번/);
  assert.throws(() => parseDownloadAdminsFile([], 2), /객체가 아닙니다/);
});

test("다운로드 이력: 일시 · 계정 · 연도 · 범위 · 행 수 · 파일 이름을 남기고, 계정 ID가 없으면 남기지 못한다", () => {
  const at = new Date("2026-11-09T01:02:03.456Z");
  const user = { tenantId: T, objectId: "11111111-1111-4111-8111-111111111111", fullName: " 관리자 가 " };
  const full = downloadLogEntry({ at, user, year: 2026, scoped: false, scopeLabel: "", rows: 964, fileName: "기술인증제_역량평가반영_20261109.xlsx" });
  assert.deepEqual(full, { at: "2026-11-09T01:02:03.456Z", account: ME, fullName: "관리자 가", year: 2026, scope: FULL_SCOPE, rows: 964, fileName: "기술인증제_역량평가반영_20261109.xlsx" });
  const scoped = downloadLogEntry({ at, user, year: 2026, scoped: true, scopeLabel: "기술분야 AA", rows: 12, fileName: "x.xlsx" });
  assert.equal(scoped.scope, "현재 범위: 기술분야 AA");
  // J89: 담당 · 팀 단위 전 구성원은 단위 이름, 그 안의 「현재 범위만」은 예전처럼 현재 범위
  assert.equal(downloadLogEntry({ at, user, year: 2026, scoped: false, scopeLabel: "가담당", unitLabel: "담당: 가담당", rows: 40, fileName: "x.xlsx" }).scope, "담당: 가담당");
  assert.equal(downloadLogEntry({ at, user, year: 2026, scoped: true, scopeLabel: "가담당 · 가팀", unitLabel: "담당: 가담당", rows: 9, fileName: "x.xlsx" }).scope, "현재 범위: 가담당 · 가팀");
  assert.equal(downloadLogEntry({ at, user, year: 2026, scoped: false, scopeLabel: "", unitLabel: null, rows: 1, fileName: "x.xlsx" }).scope, FULL_SCOPE, "전사는 「전체」");
  assert.throws(() => downloadLogEntry({ at, user: { tenantId: "", objectId: "" }, year: 2026, scoped: false, scopeLabel: "", rows: 1, fileName: "x" }), /이력을 남길 수 없습니다/);
  assert.deepEqual(parseDownloadLogEntry(JSON.parse(downloadLogText(full))), full);
  assert.throws(() => parseDownloadLogEntry({ ...full, rows: -1 }), /정수가 아닙니다/);
  assert.throws(() => parseDownloadLogEntry({ ...full, at: "어제" }), /일시가 아닙니다/);
});

test("이력 파일 이름은 일시가 앞이라 이름 순서 = 시간 순서. 최근 것부터 고른다", () => {
  const a = downloadLogFileName({ at: "2026-11-09T01:02:03.456Z" }, "AB-c9");
  assert.equal(a, "download-20261109T010203456Z-abc9.json");
  assert.ok(isDownloadLogFileName(a));
  assert.equal(downloadLogFileName({ at: "2026-11-09T01:02:03.456Z" }, "!!"), "download-20261109T010203456Z-0.json");
  const b = downloadLogFileName({ at: "2026-11-10T00:00:00.000Z" }, "x1");
  const c = downloadLogFileName({ at: "2026-11-08T23:59:59.999Z" }, "x2");
  assert.deepEqual(newestLogNames([a, "download-admins-v1.json", b, c], 2), [b, a]);
  assert.deepEqual(newestLogNames([a], 0), []);
});

test("화면 연결: 관리자가 아니면 버튼을 그리지 않고, 이력을 남긴 뒤에만 파일을 내려주며, 누를 때 권한 · 판정 예외를 다시 읽는다", () => {
  const bar = src("components/dashboard/DownloadBar.tsx");
  assert.match(bar, /if \(!state\.access\.isAdmin\) return null;/);
  const body = bar.slice(bar.indexOf("async function download"));
  const order = ["loadDownloadAccess()", "refreshJudgingSettings()", "allMembersXlsx(", "await recordDownload(", "saveBytes(bytes"].map((s) => body.indexOf(s));
  assert.ok(order.every((i) => i >= 0), String(order));
  assert.deepEqual([...order].sort((x, y) => x - y), order);
  assert.match(body, /settings: currentJudgingSettings\(\)/);
  assert.match(bar, /"전체 구성원 결과 다운로드"/);
  assert.match(bar, /`\$\{title\} \(Excel\)`/);
  assert.match(bar, /\{filtered && <button [^\n]*\}>현재 범위만 \(/);
  // J89: 전사 · 담당 · 팀이 같은 관리자 조건(Contoso 회신으로 확정) — 단위별 다른 권한 분기가 없다
  assert.equal(bar.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").match(/isAdmin/g)?.length, 2, "그릴 때 한 번 · 누를 때 한 번");
  assert.doesNotMatch(bar, /unit\.kind[^\n]*isAdmin|isAdmin[^\n]*unit\.kind/);
  assert.match(body, /allMembersFileName\(at, scoped, unit\)/);
  assert.match(body, /unitLabel: unitScopeLabel\(unit\)/);
});

test("관리 탭: 「결과 다운로드 관리자」 칸이 판정 예외 바로 다음에 있고 편집기가 붙어 있다", () => {
  const keys = ADMIN_SECTIONS.map((s) => s.key);
  assert.equal(keys[keys.indexOf("judging") + 1], "download-admins");
  assert.equal(ADMIN_SECTIONS.find((s) => s.key === "download-admins")?.label, DOWNLOAD_ADMINS_SECTION);
  assert.match(src("screens/AdminScreen.tsx"), /<AdminPane id="download-admins" current=\{section\}><DownloadAdminsEditor disabled=\{busy\} \/><\/AdminPane>/);
});
