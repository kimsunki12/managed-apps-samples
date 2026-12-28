// 「관리」 탭 테스트 모드 켜기 · 끄기(재배포 없음)와 안전장치 1~5를 점검한다. 판단은 domain/noticeMode.ts, 읽기 · 쓰기는 data/sharepoint.ts · data/noticeLists.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODE_READ_ERROR, PRODUCTION_CONFIRM_TEXT, missingTestGrants, modeSwitchBlockedText, modeSwitchBlockers, modeSwitchProblems, noticeModeState,
  pdfMadeInTestMode, pdfOwnerFolderOfUrl, pdfUsableIn, publishNoticeMode, shownModeMismatch, subscribeNoticeMode, writtenModeBlockReason,
} from "../src/domain/noticeMode.ts";
import {
  describeRecipientChanges, effectiveRecipients, normalizeRecipients, parseRecipientsFile, recipientsFileText, type NoticeRecipients,
} from "../src/domain/noticeRecipients.ts";
import { latestPdfUrls } from "../src/data/pdfSharing.ts";
import { noticeModeBanner, TEST_MODE_BANNER_TEXT } from "../src/domain/testModeBanner.ts";
import { runValidationAndApproval } from "../src/data/noticeRun.ts";
import { NOTICE_TITLE, type NoticeHttp } from "../src/data/noticeWriter.ts";
import { modeBand, unknownModeBand } from "../src/screens/mail/mailView.ts";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (...p: string[]) => readFileSync(join(srcDir, ...p), "utf8").replace(/\r\n/g, "\n");
/** 함수 하나의 본문 (다음 export 전까지) */
const fnBody = (text: string, head: string) => {
  const start = text.indexOf(head);
  assert.ok(start >= 0, `${head} 없음`);
  const next = text.indexOf("\nexport ", start + head.length);
  return text.slice(start, next < 0 ? undefined : next);
};

const DEFAULTS: NoticeRecipients = { operatorRecipient: "op@example.com", approver: "ap@example.com", senderMailbox: "send@example.com",
  testMailboxes: "t1@example.com;t2@example.com", pdfTestGrantee: "grantee@example.com", testMode: true };
const file = (extra: Record<string, unknown>) => ({ version: 3, operatorRecipient: "", approver: "", savedBy: "a", savedAt: "2026-11-01T00:00:00Z", note: "n", ...extra });

// ── 설정 파일의 testMode 칸 ──
test("설정 파일: testMode를 읽고 쓴다. 없으면 null(앱 기본값)이고, 참 · 거짓 · null이 아닌 값은 깨진 파일로 거부한다", () => {
  assert.equal(parseRecipientsFile(file({ testMode: false }), 3).testMode, false);
  assert.equal(parseRecipientsFile(file({ testMode: true }), 3).testMode, true);
  assert.equal(parseRecipientsFile(file({}), 3).testMode, null);
  assert.equal(parseRecipientsFile(file({ testMode: null }), 3).testMode, null);
  for (const bad of ["false", 0, 1, "운영", {}]) assert.throws(() => parseRecipientsFile(file({ testMode: bad }), 3), /testMode/);
  const record = parseRecipientsFile(file({ testMode: false }), 3);
  assert.equal(JSON.parse(recipientsFileText(record)).testMode, false);
  assert.equal(normalizeRecipients({ operatorRecipient: "", approver: "", testMode: false }).testMode, false);
  assert.equal(normalizeRecipients({ operatorRecipient: "", approver: "" }).testMode, null);
});

test("적용 값: 저장 값이 있으면 그 모드, 없으면 빌드 기본값. 변경 내용에 테스트 모드 줄이 나온다", () => {
  const saved = effectiveRecipients(parseRecipientsFile(file({ testMode: false }), 3), DEFAULTS);
  assert.equal(saved.testMode, false);
  assert.equal(saved.testModeSource, "saved");
  const legacy = effectiveRecipients(parseRecipientsFile(file({}), 3), { ...DEFAULTS, testMode: false });
  assert.equal(legacy.testMode, false);
  assert.equal(legacy.testModeSource, "default");
  assert.equal(effectiveRecipients(null, DEFAULTS).testMode, true);
  const lines = describeRecipientChanges(effectiveRecipients(null, DEFAULTS), { operatorRecipient: "", approver: "", testMode: false }, { ...DEFAULTS, operator: "", approver: "", sender: "", testMailboxes: "", pdfTestGrantee: "" } as never);
  assert.ok(lines.some((l) => l.startsWith("테스트 모드:") && l.includes("꺼짐")), lines.join("\n"));
});

// ── 안전장치 1: 읽지 못하면 막는다 ──
test("안전장치 1: 설정을 읽지 못하면 상태가 error이고 쓰기 · 발송 · 권한 부여가 설정 읽기에 실패하면 멈춘다 (다른 값으로 바꾸지 않는다)", () => {
  const sp = read("data", "sharepoint.ts");
  const load = fnBody(sp, "export async function loadNoticeRecipients(");
  assert.match(load, /publishNoticeMode\(\{ kind: "error"/);
  assert.match(load, /throw new Error\(`\$\{MODE_READ_ERROR\}/);
  assert.doesNotMatch(load, /catch[^}]*return\s+DEFAULT_NOTICE_RECIPIENTS/);
  // 목록 쓰기 · 실행 요청 · 결과지 권한 부여 모두 설정을 쓰기 직전에 다시 읽는다 (실패하면 던져 멈춘다)
  const lists = read("data", "noticeLists.ts");
  assert.match(fnBody(lists, "export async function writeNoticeLists("), /await loadNoticeRecipients\(\)/);
  // 한 번에 진행(회차 하나 · 묶음)은 sendFor 하나로 간다. 실행 요청 직전 설정을 다시 읽고, 묶음이면 담은 회차마다 쓴 모드를 본다 (J112)
  assert.match(fnBody(lists, "export async function sendNoticeForApproval("), /return sendFor\(noticeCodeOf\(batch, scope\), \[batch\], /);
  assert.match(fnBody(lists, "export async function sendBundleForApproval("), /return sendFor\(bundleCodeOf\(members\), members\.map\(\(m\) => m\.batch\), /);
  assert.match(fnBody(lists, "async function sendFor("), /const beforeRequest = async \(\) => \{\n\s*const \{ testMode \} = await loadNoticeRecipients\(\);\n\s*for \(const b of batches\) \{\n\s*const refused = writtenModeBlockReason\(await readNoticeListMode\(b\.id, /);
  assert.match(sp, /return storeReviewedPdf\(source, bytes, pages, assertPdfSource, loadNoticeRecipients[,)]/);
  assert.match(fnBody(sp, "async function storeReviewedPdf("), /const settings = await recipients\(\);/);
  assert.match(fnBody(sp, "export function reviewedPdfSession("), /const promise = loadNoticeRecipients\(\);/);
  assert.match(fnBody(sp, "export async function findReviewedPdf("), /await loadNoticeRecipients\(\)/);
  assert.doesNotMatch(fnBody(sp, "async function grantOwnerFolder("), /NOTICE_TEST_MODE/);
  // 화면: 읽기 실패 · 확인 중이면 쓰기 단추가 막힌다
  const panel = read("components", "NoticeListPanel.tsx");
  assert.match(panel, /const canWrite = [^\n]*&& modeReady;/);
  assert.match(panel, /const modeReady = modeState\.kind === "ready" && recipients\.kind === "ready" && recipients\.testMode === modeState\.testMode;/);
});

test("안전장치 1: 화면에 보이던 모드와 쓰기 직전 다시 읽은 모드가 다르거나 확인 전이면 쓰지 않는다", () => {
  assert.equal(shownModeMismatch({ kind: "ready", testMode: true, source: "saved", version: 2 }, true), null);
  assert.match(shownModeMismatch({ kind: "ready", testMode: true, source: "saved", version: 2 }, false) ?? "", /테스트 모드 → 지금: 운영 모드/);
  assert.match(shownModeMismatch({ kind: "loading" }, true) ?? "", /확인하지 못한/);
  assert.match(shownModeMismatch({ kind: "error", message: "x" }, false) ?? "", /아무것도 쓰지 않았습니다/);
  const write = fnBody(read("data", "noticeLists.ts"), "export async function writeNoticeLists(");
  assert.ok(write.indexOf("noticeModeState()") < write.indexOf("await loadNoticeRecipients()"), "화면 모드는 다시 읽기 전에 잡는다");
  assert.match(write, /shownModeMismatch\(shown, testMode\)/);
});

// ── 안전장치 2: 테스트 PDF는 운영에서 쓰지 않는다 · 운영 PDF는 테스트에서 쓴다 ──
test("안전장치 2: PDF 사용 규칙. 테스트 PDF는 운영에서 「PDF 없음」, 운영 PDF는 테스트 모드에서 쓴다. 칸이 없는 예전 기록은 빌드 기본값으로 본다", () => {
  assert.equal(pdfUsableIn(true, false), false);
  assert.equal(pdfUsableIn(true, true), true);
  assert.equal(pdfUsableIn(false, true), true);
  assert.equal(pdfUsableIn(false, false), true);
  assert.equal(pdfMadeInTestMode({ testMode: false }, true), false);
  assert.equal(pdfMadeInTestMode({}, true), true);
  assert.equal(pdfMadeInTestMode({ testMode: "false" }, false), false);
});

const ROOT = "/sites/s/CONTOSO";
const pdfLog = (id: number, owner: string, testMode?: boolean) => ({ id, detail: { employeeId: "E1", serverRelativePath: `${ROOT}/결과지/${owner}/${id}/report.pdf`, diagnosticVersion: "d1", sourceHash: "h1", ...(testMode === undefined ? {} : { testMode }) } });
const current = new Map([["E1", { diagnosticVersion: "d1", sourceHash: "h1" }]]);

test("안전장치 2: 운영 모드 메일 결과지 주소에서 테스트 PDF를 뺀다 → 그 사람은 「PDF 없음」이라 발송 전 검사에서 막힌다", () => {
  const prod = { testMode: false, legacyTestMode: true };
  assert.equal(latestPdfUrls([pdfLog(5, "a@x.com", true)], "https://t", ROOT, current, prod).size, 0);
  // 예전 기록(칸 없음)은 빌드 기본값이 테스트 모드면 테스트 PDF로 본다
  assert.equal(latestPdfUrls([pdfLog(5, "a@x.com")], "https://t", ROOT, current, prod).size, 0);
  assert.equal(latestPdfUrls([pdfLog(5, "a@x.com")], "https://t", ROOT, current, { testMode: false, legacyTestMode: false }).size, 1);
  // 운영 PDF가 있으면 그 뒤에 만든 테스트 PDF가 아니라 운영 PDF를 쓴다
  const urls = latestPdfUrls([pdfLog(4, "a@x.com", false), pdfLog(5, "a@x.com", true)], "https://t", ROOT, current, prod);
  assert.match(urls.get("E1") ?? "", /\/4\/report\.pdf$/);
  // 모드를 넘기지 않으면(이전 호출) 걸러내지 않는다
  assert.equal(latestPdfUrls([pdfLog(5, "a@x.com", true)], "https://t", ROOT, current).size, 1);
  const lists = read("data", "noticeLists.ts");
  // 결과지는 회차(공개 실행)마다 지금 모드로 읽는다. 묶음이면 담은 회차마다 (J112)
  assert.match(lists, /for \(const m of members\) pdfByMember\.set\(m\.batch\.id, await loadPdfUrls\(m\.batch, testMode\)\);/);
});

test("안전장치 2: 결과지 저장 기록에 만들 때의 모드를 남기고, 재사용(findReviewedPdf)도 지금 모드에서 쓸 수 없는 것은 건너뛴다", () => {
  const sp = read("data", "sharepoint.ts");
  assert.match(fnBody(sp, "async function storeReviewedPdf("), /testMode: settings\.testMode/);
  assert.match(fnBody(sp, "async function savedPdfFrom("), /if \(!pdfUsableIn\(pdfMadeInTestMode\(value, NOTICE_TEST_MODE\), testMode\)\) continue;/);
  assert.match(fnBody(sp, "export async function findReviewedPdf("), /savedPdfFrom\(source, .*, assertPdfSource, testMode\)/);
  assert.match(fnBody(sp, "export function reviewedPdfSession("), /savedPdfFrom\(source, b\.saved, check, settings\.testMode\)/);
});

test("사용자 결정: 테스트 모드에서 운영 PDF를 쓸 때 시험 열람 계정이 열 수 없는 폴더만 골라 읽기 권한을 더한다 (응시자 권한은 그대로, 기록을 남김)", () => {
  const people = [
    { employeeId: "E1", folder: `${ROOT}/결과지/a@x.com` },
    { employeeId: "E2", folder: `${ROOT}/결과지/b@x.com` },
    { employeeId: "E3", folder: `${ROOT}/결과지/c@x.com` },
    { employeeId: "E3b", folder: `${ROOT}/결과지/C@x.com` },
  ];
  const grants = [
    { folder: `${ROOT}/결과지/a@x.com`, grantee: "a@x.com" }, // 응시자 권한: 시험 계정은 아직 못 연다
    { folder: `${ROOT}/결과지/b@x.com`, grantee: "Grantee@example.com" }, // 테스트 모드 PDF 또는 이미 더한 권한
  ];
  const missing = missingTestGrants(people, grants, "grantee@example.com");
  assert.deepEqual(missing.map((m) => m.employeeId), ["E1", "E3"]);
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/${encodeURIComponent("결과지")}/a%40x.com/9/report.pdf`, ROOT, "결과지"), "결과지/a@x.com");
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/다른폴더/a@x.com/report.pdf`, ROOT, "결과지"), null);
  assert.equal(pdfOwnerFolderOfUrl("not a url", ROOT, "결과지"), null);
  // J84 새 꼴: 결과지/<연도-차수>/<분야>/<사람>/<runId>/pdf-…/report.pdf → 사람 폴더
  const fresh = `${ROOT}/결과지/2026-2/Security(PC-서버-내부정보)/홍길동_12345678/run-1/pdf-E1-${"a".repeat(36)}/report.pdf`;
  assert.equal(pdfOwnerFolderOfUrl(new URL(fresh, "https://t").href, ROOT, "결과지"), "결과지/2026-2/Security(PC-서버-내부정보)/홍길동_12345678");
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/결과지/2026-2/TA_온라인/${encodeURIComponent("홍길동_gildong.hong")}/r/pdf-E1-1/report.pdf`, ROOT, "결과지"), "결과지/2026-2/TA_온라인/홍길동_gildong.hong");
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/결과지/2026-2/분야 구분 없음/홍길동_1/r/report.pdf`, ROOT, "결과지"), "결과지/2026-2/분야 구분 없음/홍길동_1");
  // 예전 꼴은 그대로: 둘째 마디에 @가 있으면 이메일 폴더
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/결과지/a@x.com/2026-1/r/pdf-E1-1/report.pdf`, ROOT, "결과지"), "결과지/a@x.com");
  // 사람 폴더까지 이르지 못한 주소는 권한 단위를 알 수 없어 null
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/결과지/2026-2/TA/report.pdf`, ROOT, "결과지"), null);
  assert.equal(pdfOwnerFolderOfUrl(`https://t${ROOT}/결과지/2026-2//홍길동_1/r/report.pdf`, ROOT, "결과지"), null);

  const sp = read("data", "sharepoint.ts");
  const ensure = fnBody(sp, "export async function ensureTestGranteeAccess(");
  assert.match(ensure, /missingTestGrants\(people, grants, grantee\)/);
  assert.match(ensure, /GrantAccess\([\s\S]*?\{ recipients: grantee, roleValue: READ_ROLE, sendEmail: false \}/);
  assert.match(ensure, /Code: "REVIEWED_PDF_TEST_GRANT"/);
  assert.match(ensure, /revocable: true/);
  assert.doesNotMatch(ensure, /RemoveAccess|BreakRoleInheritance|ResetRoleInheritance|removeRoleAssignment/i, "응시자 권한은 건드리지 않는다");
  const write = fnBody(read("data", "noticeLists.ts"), "export async function writeNoticeLists(");
  assert.match(write, /if \(testMode\)[\s\S]*?ensureTestGranteeAccess\(/);
  assert.ok(write.indexOf("ensureTestGranteeAccess(") < write.lastIndexOf("recordNoticeListMode("), "권한을 더한 뒤에야 목록 쓰기를 다 끝낸 것으로 남긴다");
});

// ── 안전장치 3: 진행 중이면 모드를 바꾸지 않는다 · 목록 모드와 다르면 실행 요청을 쓰지 않는다 ──
test("안전장치 3: 승인 대기 · 예약 · 발송 중 · 실행 요청 · 쓰는 중 · 이 화면 진행 중이면 모드를 바꾸지 않는다", () => {
  const now = Date.parse("2026-11-05T10:00:00Z");
  const row = (code: string, status: string, runRequest = "", modified = "2026-11-05T09:59:00Z") => ({ code, status, runRequest, modified });
  assert.deepEqual(modeSwitchBlockers([row("A", "작성중"), row("B", "검증완료"), row("C", "발송종료")], [], now), []);
  for (const busy of ["승인요청", "예약됨", "발송중"]) assert.equal(modeSwitchBlockers([row("A", busy)], [], now).length, 1, busy);
  assert.equal(modeSwitchBlockers([row("A", "작성중", "검증요청")], [], now).length, 1);
  assert.equal(modeSwitchBlockers([row("A", "앱쓰기중")], [], now).length, 1);
  assert.equal(modeSwitchBlockers([row("A", "앱쓰기중", "", "2026-11-05T08:00:00Z")], [], now).length, 0, "오래된 앱쓰기중은 멈춘 것");
  assert.equal(modeSwitchBlockers([], ["CONTOSO-2026-1"], now).length, 1);
  assert.equal(modeSwitchBlockers([], [], now, true).length, 1, "다 읽지 못하면 모르는 채로 바꾸지 않는다");
  assert.match(modeSwitchBlockedText(["x"]), /끝나지 않은 메일 안내가 있어/);
  const sp = read("data", "sharepoint.ts");
  const save = fnBody(sp, "export async function saveNoticeRecipients(");
  assert.match(save, /modeSwitchCheck/);
  assert.match(save, /modeSwitchBlockedText\(/);
  const lists = read("data", "noticeLists.ts");
  assert.match(fnBody(lists, "export async function loadModeSwitchBlockers("), /isNoticeRunActive|activeRuns|writing/);
});

test("안전장치 3: 목록을 쓸 때의 모드를 남기고, 실행 요청 직전 지금 모드와 다르거나 쓰기가 끝나지 않았으면 막는다", () => {
  assert.equal(writtenModeBlockReason({ testMode: true, complete: true }, true), null);
  assert.match(writtenModeBlockReason({ testMode: true, complete: true }, false) ?? "", /테스트 모드로 썼는데 지금은 운영 모드/);
  assert.match(writtenModeBlockReason({ testMode: false, complete: false }, false) ?? "", /끝나지 않았습니다/);
  assert.match(writtenModeBlockReason(null, false) ?? "", /기록이 없습니다/);
  const write = fnBody(read("data", "noticeLists.ts"), "export async function writeNoticeLists(");
  // 기록은 회차(공개 실행)마다 남긴다. 묶음이면 담은 회차마다 (J112)
  assert.match(write, /const beforeWrite = async \(\) => \{\n\s*wrote = true;\n\s*for \(const m of members\) await recordNoticeListMode\(m\.batch\.id, runIdOf\(m\), noticeCode, testMode, recipients\.version, false\);\n\s*\};/);
  assert.match(write, /writeNotice\(http, \{[^}]*beforeWrite \}\)/);
  assert.match(write, /await recordNoticeListMode\(m\.batch\.id, runIdOf\(m\), noticeCode, testMode, recipients\.version, true\)/);
});

test("안전장치 3: 실행 요청(검증 · 테스트승인)을 쓰기 직전 beforeRequest가 이유를 돌려주면 아무것도 쓰지 않고 멈춘다", async () => {
  const writes: unknown[] = [];
  const http: NoticeHttp = async (req) => {
    if (req.method === "GET") return { value: [{ Id: 7, NoticeCode: "C", NoticeStatus: req.uri.includes(NOTICE_TITLE) ? "작성중" : "작성중", RunRequest: null, "odata.etag": "\"1\"" }] };
    writes.push(req.body);
    return {};
  };
  let asked = 0;
  const outcome = await runValidationAndApproval(http, "C", { beforeRequest: async () => { asked++; return "모드가 바뀌었습니다"; }, sleep: async () => {}, now: () => 0 });
  assert.deepEqual(outcome, { kind: "blocked", reason: "모드가 바뀌었습니다" });
  assert.equal(asked, 1);
  assert.deepEqual(writes, []);
});

// ── 안전장치 4: 저장 조건 ──
test("안전장치 4: 운영으로는 담당자 주소가, 테스트 모드로는 테스트 사서함 · 시험 열람 계정이 있어야 한다. 모드를 안 바꾸면 보지 않는다", () => {
  const after = { testMailboxList: ["t@x.com"], pdfTestGrantee: "g@x.com", operatorRecipient: "op@x.com" };
  assert.deepEqual(modeSwitchProblems(true, { ...after, testMode: false }), []);
  assert.equal(modeSwitchProblems(true, { ...after, testMode: false, operatorRecipient: " " }).length, 1);
  assert.deepEqual(modeSwitchProblems(false, { ...after, testMode: true }), []);
  assert.equal(modeSwitchProblems(false, { ...after, testMode: true, testMailboxList: [], pdfTestGrantee: "" }).length, 2);
  assert.deepEqual(modeSwitchProblems(true, { ...after, testMode: true, testMailboxList: [], pdfTestGrantee: "" }), []);
  assert.equal(PRODUCTION_CONFIRM_TEXT, "실제 응시자에게 메일과 열람 권한이 갑니다");
  const editor = read("components", "NoticeRecipientsEditor.tsx");
  assert.match(editor, /modeSwitchProblems\(currentMode,/);
  assert.match(editor, /recipientsSaveRefusal\(!!latest, changes, note, problems\)/, "사유가 없으면 저장하지 않는다");
  assert.match(editor, /if \(toProduction\) setAskingProduction\(true\); else void save\(\);/, "운영으로 바꿀 때는 확인 창을 한 번 더 띄운다");
  assert.match(editor, /askingProduction && <ConfirmDialog[\s\S]*?\{PRODUCTION_CONFIRM_TEXT\}/);
  assert.match(editor, /saveNoticeSettings\(/);
  assert.doesNotMatch(editor, /NOTICE_TEST_MODE/);
  // 서버 쪽 저장도 같은 조건과 사유를 다시 확인한다
  const save = fnBody(read("data", "sharepoint.ts"), "export async function saveNoticeRecipients(");
  assert.match(save, /modeSwitchProblems\(/);
  assert.match(save, /recipientsSaveRefusal\(/);
});

// ── 안전장치 5: 배너는 실행 중 값을 따른다 ──
test("안전장치 5: 배너와 메일 화면 띠는 실행 중 모드를 따르고, 저장하면 publish로 바로 바뀐다", () => {
  assert.deepEqual(noticeModeBanner({ kind: "ready", testMode: true, source: "saved", version: 1 }), { text: TEST_MODE_BANNER_TEXT, kind: "test" });
  assert.equal(noticeModeBanner({ kind: "ready", testMode: false, source: "saved", version: 1 }), null);
  assert.deepEqual(noticeModeBanner({ kind: "error", message: "x" }), { text: MODE_READ_ERROR, kind: "error" });
  assert.equal(noticeModeBanner({ kind: "loading" })?.kind, "loading");
  assert.equal(unknownModeBand(null).tone, "unknown");
  assert.equal(unknownModeBand("읽지 못함").title, "읽지 못함");
  assert.equal(modeBand(false, [], 3).tone, "prod");

  const seen: string[] = [];
  const stop = subscribeNoticeMode(() => seen.push(JSON.stringify(noticeModeState())));
  publishNoticeMode({ kind: "ready", testMode: true, source: "saved", version: 1 });
  publishNoticeMode({ kind: "ready", testMode: true, source: "saved", version: 1 });
  publishNoticeMode({ kind: "ready", testMode: false, source: "saved", version: 2 });
  stop();
  publishNoticeMode({ kind: "error", message: "x" });
  assert.equal(seen.length, 2, "같은 값은 알리지 않고, 구독을 끊으면 알리지 않는다");
  assert.match(seen[1], /"testMode":false/);

  const banner = read("components", "TestModeBanner.tsx");
  assert.match(banner, /noticeModeBanner\(useNoticeMode\(\)\)/);
  assert.doesNotMatch(banner, /NOTICE_TEST_MODE/);
  const save = fnBody(read("data", "sharepoint.ts"), "export async function saveNoticeRecipients(");
  assert.match(save, /await loadNoticeRecipients\(\)/, "저장한 뒤 다시 읽어 publish한다");
  const hook = read("data", "useNoticeMode.ts");
  assert.match(hook, /useSyncExternalStore\(subscribeNoticeMode, noticeModeState/);
  for (const f of [["screens", "MailScreen.tsx"], ["components", "NoticeListPanel.tsx"]]) assert.doesNotMatch(read(...f), /NOTICE_TEST_MODE/, f.join("/"));
});
