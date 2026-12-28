// 「관리」 탭 메일 받는 사람의 판단 (domain/noticeRecipients.ts). 시험용 주소는 실제로 있을 수 없는 .invalid 도메인으로 만든다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appliedRecipientLines, describeRecipientChanges, effectiveRecipients, knownTestMailboxes, MAX_TEST_MAILBOXES, normalizeRecipients, parseRecipientsFile, recipientProblems,
  recipientsFileName, recipientsFileText, recipientsFileVersion, recipientsSaveRefusal, RECIPIENTS_FOLDER, resolvePdfTestGrantee, resolveSender, resolveTestMailboxes, senderMismatchNote,
  SENDER_PERMISSION_NOTE,
} from "../src/domain/noticeRecipients.ts";
import { resolveNoticeAddresses } from "../src/domain/noticeGuards.ts";

const mailbox = (name: string) => `${name}@no-such-domain.invalid`;
// 테스트 사서함 · 결과지 시험 열람 계정은 예약 도메인을 거부하므로, 유효값 시험에는 예약 도메인이 아닌 가짜 도메인을 쓴다 (실제로 보내지 않는다)
const box = (name: string) => `${name}@contoso-sample-box.kr`;
const ok = { operatorRecipient: mailbox("operator"), approver: `${mailbox("a1")};${mailbox("a2")}` };
type Value = typeof ok & { senderMailbox?: string; testMailboxes?: string; pdfTestGrantee?: string };
const record = (version: number, value: Value = ok) => ({ version, senderMailbox: "", testMailboxes: "", pdfTestGrantee: "", testMode: null as boolean | null, ...value, savedBy: "tenant:user", savedAt: "2030-01-01T00:00:00.000Z", note: "담당자 변경" });
const NO_TEST = { testMailboxes: "", testMailboxList: [] as string[], testMailboxesSource: "default", pdfTestGrantee: "", pdfTestGranteeSource: "default", testMode: true, testModeSource: "default" };

test("파일 이름과 버전: notice-recipients-vN.json만 버전으로 읽고, 폴더 이름은 _로 시작한다 (원천 읽기 · 회차 삭제 대상 아님)", () => {
  assert.equal(RECIPIENTS_FOLDER, "_settings");
  assert.equal(recipientsFileName(3), "notice-recipients-v3.json");
  assert.equal(recipientsFileVersion("notice-recipients-v12.json"), 12);
  for (const name of ["notice-recipients-v0.json", "notice-recipients-v01.json", "notice-recipients.json", "rules-v1.json", "notice-recipients-v1.json.bak"]) {
    assert.equal(recipientsFileVersion(name), null, name);
  }
});

test("검사: 담당자 알림은 주소 1개, 승인자는 세미콜론으로 여러 명. 쓰기 검사(resolveNoticeAddresses)와 같은 규칙이다", () => {
  assert.deepEqual(recipientProblems(ok), []);
  assert.deepEqual(recipientProblems({ operatorRecipient: ` ${mailbox("x")} `, approver: ` ${mailbox("a")} ; ${mailbox("b")} ; ` }), []);
  // 비워 두면 앱 기본값이므로 저장할 수 있다 (저장 이력이 없을 때 지금 적용 중인 값 그대로 저장할 수 있어야 한다)
  assert.deepEqual(recipientProblems({ operatorRecipient: " ", approver: " ; " }), []);
  const bad: [string, typeof ok, RegExp][] = [
    ["담당자 둘", { ...ok, operatorRecipient: `${mailbox("a")};${mailbox("b")}` }, /1개만.*비워 두면 앱 기본값/],
    ["담당자 형식", { ...ok, operatorRecipient: "not-an-address" }, /1개만/],
    ["승인자 쉼표", { ...ok, approver: `${mailbox("a")},${mailbox("b")}` }, /세미콜론/],
    ["승인자 형식", { ...ok, approver: `${mailbox("a")};nobody` }, /세미콜론/],
  ];
  for (const [name, value, message] of bad) {
    const problems = recipientProblems(value);
    assert.equal(problems.length, 1, name);
    assert.match(problems[0], message, name);
    // 저장 검사를 통과하지 못하는 값은 쓰기 검사도 통과하지 못한다
    assert.throws(() => resolveNoticeAddresses({ testMode: false, testMailboxes: [mailbox("t")], productionTestRecipient: value.operatorRecipient.trim(), senderMailbox: mailbox("s"), approver: value.approver.trim() }), /설정 오류/, name);
  }
});

test("쓰기 검사의 오류 문구는 담당자 알림 · 승인자 · 발신 메일함 · 테스트 사서함을 「관리」 탭에서 고치라고 알려 준다", () => {
  const settings = { testMode: false, testMailboxes: [mailbox("t")], productionTestRecipient: mailbox("o"), senderMailbox: mailbox("s"), approver: mailbox("a") };
  assert.throws(() => resolveNoticeAddresses({ ...settings, productionTestRecipient: "" }), /PRODUCTION_TEST_RECIPIENT.*「관리」 탭의 「메일 받는 사람 · 발신 메일함」/s);
  assert.throws(() => resolveNoticeAddresses({ ...settings, approver: "" }), /APPROVER.*「관리」 탭/s);
  assert.throws(() => resolveNoticeAddresses({ ...settings, testMode: true, testMailboxes: [] }), /TEST_MAILBOXES.*「관리」 탭의 「메일 받는 사람 · 발신 메일함」/s);
  assert.throws(() => resolveNoticeAddresses({ ...settings, senderMailbox: "" }), /SENDER_MAILBOX.*「관리」 탭/s);
  assert.throws(() => resolveNoticeAddresses({ ...settings, senderMailbox: "hr-notice" }), /SENDER_MAILBOX.*「관리」 탭/s);
});

test("정리: 앞뒤 공백을 빼고 승인자는 세미콜론 사이 공백 · 빈 칸을 지운다", () => {
  assert.deepEqual(normalizeRecipients({ operatorRecipient: `  ${mailbox("o")} `, approver: ` ${mailbox("a")} ;; ${mailbox("b")} ; ` }),
    { operatorRecipient: mailbox("o"), approver: `${mailbox("a")};${mailbox("b")}`, senderMailbox: "", testMailboxes: "", pdfTestGrantee: "", testMode: null });
  assert.equal(normalizeRecipients({ ...ok, senderMailbox: ` ${mailbox("s")} ` }).senderMailbox, mailbox("s"));
});

test("적용 값: 저장된 최신 값이 있으면 그것, 없으면 environment.ts 기본값", () => {
  const defaults = { operatorRecipient: ` ${mailbox("d")} `, approver: mailbox("da"), senderMailbox: mailbox("ds") };
  assert.deepEqual(effectiveRecipients(null, defaults),
    { operatorRecipient: mailbox("d"), operatorSource: "default", approver: mailbox("da"), approverSource: "default", senderMailbox: mailbox("ds"), senderSource: "default", ...NO_TEST, source: "default", version: null });
  const SAVED = { operatorSource: "saved", approverSource: "saved" };
  assert.deepEqual(effectiveRecipients(record(4), defaults), { ...ok, ...SAVED, senderMailbox: mailbox("ds"), senderSource: "default", ...NO_TEST, source: "saved", version: 4 }, "발신 메일함이 빈 저장 값은 기본값");
  assert.deepEqual(effectiveRecipients(record(5, { ...ok, senderMailbox: mailbox("hr") }), defaults), { ...ok, ...SAVED, senderMailbox: mailbox("hr"), senderSource: "saved", ...NO_TEST, source: "saved", version: 5 });
  assert.equal(resolveSender({ ...ok, senderMailbox: " " }, mailbox("ds")), mailbox("ds"));
});

test("발신 메일함 검사: 비워 두면 문제 없음(앱 기본값), 적으면 주소 1개만. 쓰기 검사와 같은 규칙이다", () => {
  assert.deepEqual(recipientProblems({ ...ok, senderMailbox: "" }), []);
  assert.deepEqual(recipientProblems({ ...ok, senderMailbox: ` ${mailbox("hr")} ` }), []);
  for (const bad of ["hr-notice", `${mailbox("a")};${mailbox("b")}`, `${mailbox("a")}, ${mailbox("b")}`, "a b@x.invalid"]) {
    const problems = recipientProblems({ ...ok, senderMailbox: bad });
    assert.equal(problems.length, 1, bad);
    assert.match(problems[0], /^발신 메일함\(보내는 주소\)은 메일 주소 1개만/, bad);
    assert.throws(() => resolveNoticeAddresses({ testMode: false, testMailboxes: [], productionTestRecipient: mailbox("o"), senderMailbox: bad.trim(), approver: mailbox("a") }), /SENDER_MAILBOX/, bad);
  }
  assert.match(SENDER_PERMISSION_NOTE, /흐름 연결 계정에 이 공유 메일함의 Send As\(대신 보내기\) 권한이 있어야 합니다/);
});

test("발신 메일함 바뀐 칸 설명: 실제로 쓸 주소로 비교한다 (빈 칸 = 앱 기본값, 대소문자 무시)", () => {
  const def = mailbox("hr-notice");
  assert.deepEqual(describeRecipientChanges({ ...ok, senderMailbox: "" }, { ...ok, senderMailbox: def.toUpperCase() }, def), []);
  assert.deepEqual(describeRecipientChanges(ok, { ...ok, senderMailbox: "" }, def), [], "칸이 없던 예전 값과 빈 칸은 같다");
  const [change] = describeRecipientChanges(ok, { ...ok, senderMailbox: mailbox("hr") }, def);
  assert.equal(change, `발신 메일함(보내는 주소): ${def} (앱 기본값) → ${mailbox("hr")}`);
  assert.equal(describeRecipientChanges({ ...ok, senderMailbox: mailbox("hr") }, ok, def)[0], `발신 메일함(보내는 주소): ${mailbox("hr")} → ${def} (앱 기본값)`);
});

test("발신 메일함 차이 안내: 이미 쓴 결과안내 행의 주소가 지금 설정과 다를 때만, 승인요청 · 예약됨 · 발송중이면 그 발송은 행의 주소로 나간다고 알린다", () => {
  const row = (status: string, senderMailbox: string, found = true) => ({ found, status, senderMailbox });
  assert.equal(senderMismatchNote(row("작성중", mailbox("a")), mailbox("A")), null, "대소문자만 다르면 같은 주소");
  assert.equal(senderMismatchNote(row("", "", false), mailbox("b")), null, "행이 없으면 안내 없음");
  assert.equal(senderMismatchNote(row("작성중", ""), mailbox("b")), null, "행에 주소가 없으면 안내 없음");
  for (const status of ["승인요청", "예약됨", "발송중"]) {
    const note = senderMismatchNote(row(status, mailbox("old")), mailbox("new"));
    assert.ok(note, status);
    assert.match(note!, new RegExp(`「${status}」`));
    assert.match(note!, /이 발송은 old@no-such-domain\.invalid에서 나갑니다/);
  }
  for (const status of ["작성중", "검증완료", "발송완료", "발송실패"]) {
    const note = senderMismatchNote(row(status, mailbox("old")), mailbox("new"));
    assert.match(note!, /목록을 다시 쓰면 new@no-such-domain\.invalid로 바뀌고 검증 · 승인부터 다시/, status);
    assert.match(note!, /재발송은 old@no-such-domain\.invalid에서/, status);
  }
});

test("파일 읽기: 모양 · 버전 · 주소가 틀리면 던진다 (틀린 값을 조용히 쓰지 않는다)", () => {
  assert.deepEqual(parseRecipientsFile(JSON.parse(recipientsFileText(record(2))), 2), record(2));
  assert.throws(() => parseRecipientsFile(record(2), 3), /버전 값이 이름과 다릅니다/);
  assert.throws(() => parseRecipientsFile([], 1), /객체가 아닙니다/);
  assert.throws(() => parseRecipientsFile({ ...record(1), approver: 5 }, 1), /approver/);
  assert.throws(() => parseRecipientsFile({ ...record(1), savedBy: undefined }, 1), /savedBy/);
  assert.throws(() => parseRecipientsFile(record(1, { ...ok, operatorRecipient: "nope" }), 1), /유효하지 않습니다/);
  assert.equal(parseRecipientsFile({ ...record(1), note: undefined }, 1).note, "");
});

test("바뀐 칸 설명과 저장 거부 이유: 사유 필수, 저장 이력이 있으면 바뀐 값이 있어야 한다 (처음 저장은 기본값 그대로도 된다)", () => {
  const next = { ...ok, approver: mailbox("new") };
  const changes = describeRecipientChanges(ok, next);
  assert.equal(changes.length, 1);
  assert.match(changes[0], /^발송 승인 요청\(Approvals\) 받는 주소: .* → new@/);
  assert.deepEqual(describeRecipientChanges(ok, { operatorRecipient: ` ${ok.operatorRecipient}`, approver: ok.approver.replace(";", " ; ") }), [], "공백만 다르면 바뀐 것이 아니다");
  assert.match(describeRecipientChanges({ operatorRecipient: "", approver: ok.approver }, ok)[0], /\(비어 있음\) \(앱 기본값\) →/);
  assert.equal(recipientsSaveRefusal(false, [], "처음 저장", []), null);
  assert.equal(recipientsSaveRefusal(true, [], "사유", []), "바뀐 값이 없습니다.");
  assert.equal(recipientsSaveRefusal(true, changes, "  ", []), "변경 사유를 입력하세요.");
  assert.equal(recipientsSaveRefusal(true, changes, "사유", ["문제"]), "문제");
  assert.equal(recipientsSaveRefusal(true, changes, "사유", []), null);
});

test("저장 이력이 없을 때(CDX smoke 결함): 담당자 알림 주소 · 승인자를 비운 채 처음 저장할 수 있고, 저장 뒤에도 지금 적용 중인 앱 기본값을 그대로 쓴다", () => {
  const blank = { operatorRecipient: "", approver: "" };
  const defaults = { operatorRecipient: mailbox("d"), approver: ` ${mailbox("a1")} ; ${mailbox("a2")} ` };
  const named = { operator: defaults.operatorRecipient, approver: defaults.approver };
  assert.deepEqual(recipientProblems(blank), [], "빈 칸 = 앱 기본값이라 저장 버튼이 꺼지지 않는다");
  assert.equal(recipientsSaveRefusal(false, describeRecipientChanges(blank, blank, named), "처음 저장", recipientProblems(blank)), null);
  const before = effectiveRecipients(null, defaults), after = effectiveRecipients(record(1, blank), defaults);
  assert.deepEqual([after.operatorRecipient, after.operatorSource, after.approver, after.approverSource], [mailbox("d"), "default", `${mailbox("a1")};${mailbox("a2")}`, "default"]);
  assert.deepEqual({ ...after, source: "default", version: null }, before, "빈 칸 저장 전후로 실제로 쓰는 주소가 같다");
  // 쓰기 검사도 저장 전과 똑같이 통과한다
  const write = (e: typeof after) => resolveNoticeAddresses({ testMode: false, testMailboxes: [mailbox("t")], productionTestRecipient: e.operatorRecipient, senderMailbox: mailbox("s"), approver: e.approver });
  assert.deepEqual(write(after), write(before));
  const lines = appliedRecipientLines(after, false);
  assert.equal(lines.operator, `${mailbox("d")} (앱 기본값)`);
  assert.equal(lines.approver, `${mailbox("a1")}, ${mailbox("a2")} (앱 기본값)`);
  // 기본값과 같은 주소를 적거나 지우는 것은 바뀐 것이 아니고, 다른 주소에서 빈 칸으로 돌아가면 기본값 주소로 보여 준다
  assert.deepEqual(describeRecipientChanges(blank, { operatorRecipient: mailbox("d"), approver: `${mailbox("a1")};${mailbox("a2")}` }, named), []);
  assert.deepEqual(describeRecipientChanges(ok, blank, named), [`검증 요약 · 샘플 테스트 메일 받는 주소: ${mailbox("operator")} → ${mailbox("d")} (앱 기본값)`],
    "승인자는 기본값과 같은 주소라 바뀐 것이 아니다");
  // 기본값마저 비어 있으면 적용 값도 비고, 운영 쓰기는 개발용 사서함으로 대신 보내지 않고 멈춘다
  const none = effectiveRecipients(record(1, blank), blank);
  assert.deepEqual([none.operatorRecipient, none.approver], ["", ""]);
  assert.throws(() => write(none), /PRODUCTION_TEST_RECIPIENT/);
  assert.match(appliedRecipientLines(none, false).operator, /비어 있음 · 쓰기가 멈춥니다/);
});

test("메일 미리보기 표시: 테스트 모드면 담당자 알림은 테스트 사서함(동작 그대로), 승인자는 저장 값", () => {
  const saved = effectiveRecipients(record(3), ok);
  const test = appliedRecipientLines(effectiveRecipients(record(3), { ...ok, testMailboxes: `${mailbox("t1")};${mailbox("t2")}` }), true);
  assert.equal(test.operator, `${mailbox("t1")} (테스트 모드: 테스트 사서함, 앱 기본값)`);
  assert.equal(appliedRecipientLines(effectiveRecipients(record(3, { ...ok, testMailboxes: box("s1") }), ok), true).operator, `${box("s1")} (테스트 모드: 테스트 사서함)`, "저장한 테스트 사서함");
  assert.equal(test.approver, `${mailbox("a1")}, ${mailbox("a2")}`);
  assert.match(test.source, /설정 v3/);
  assert.equal(appliedRecipientLines(effectiveRecipients(record(3), { ...ok, senderMailbox: mailbox("ds") }), true).sender, `${mailbox("ds")} (앱 기본값)`, "발신 메일함을 정하지 않으면 앱 기본값");
  const prod = appliedRecipientLines(saved, false);
  assert.equal(prod.operator, mailbox("operator"));
  assert.equal(appliedRecipientLines(effectiveRecipients(record(4, { ...ok, senderMailbox: mailbox("hr") }), ok), false).sender, mailbox("hr"));
  const empty = appliedRecipientLines(effectiveRecipients(null, { operatorRecipient: "", approver: "" }), false);
  assert.match(empty.sender, /비어 있음 · 쓰기가 멈춥니다/);
  assert.match(empty.operator, /비어 있음 · 쓰기가 멈춥니다/);
  assert.match(empty.approver, /비어 있음/);
  assert.match(empty.source, /앱 기본값/);
});

test("화면 연결: 메일 받는 사람 편집은 관리 기능 잠금 안에 있고, 공통 확인 창을 거쳐 저장한다. 브라우저 저장소는 쓰지 않는다", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const page = read("src/screens/AdminScreen.tsx");
  const inside = page.match(/<AdminToolsSection>([\s\S]*?)<\/AdminToolsSection>/);
  assert.ok(inside);
  assert.match(inside[1], /<NoticeRecipientsEditor /);
  assert.equal(page.replace(inside[1], "").includes("<NoticeRecipientsEditor"), false);
  const editor = read("src/components/NoticeRecipientsEditor.tsx");
  assert.match(editor, /onClick=\{\(\) => setAsking\(true\)\}/);
  assert.match(editor, /onConfirm=\{\(\) => \{ setAsking\(false\); if \(toProduction\) setAskingProduction\(true\); else void save\(\); \}\}/);
  assert.match(editor, /saveNoticeSettings\(\{ \.\.\.draft, testMode: draftMode \}, note, latest\?\.version \?\? 0\)/);
  assert.doesNotMatch(editor, /localStorage|sessionStorage/);
  const panel = read("src/components/NoticeListPanel.tsx");
  assert.match(panel, /loadNoticeRecipients\(\)/);
  assert.match(panel, /appliedRecipientLines\(r, r\.testMode\)/);
  assert.doesNotMatch(panel, /TEST_MAILBOXES/, "테스트 사서함 수는 「관리」 탭 설정에서 읽는다");
  assert.match(panel, /senderMismatchNote\(rowSender, recipients\.sender\)/);
  assert.match(editor, /\{SENDER_PERMISSION_NOTE\}/, "발신 메일함 칸 아래에 Send As 권한 안내가 늘 보인다");
  assert.match(editor, /describeRecipientChanges\(current, draft, RECIPIENT_DEFAULTS\)/);
  assert.match(editor, /describeRecipientChanges\(before, r, RECIPIENT_DEFAULTS\)/, "변경 이력도 테스트 사서함 · 결과지 시험 열람 계정 변경을 보여 준다");
  assert.match(editor, /\{TEST_MAILBOXES_LABEL\}/);
  assert.match(editor, /\{PDF_TEST_GRANTEE_LABEL\}/);
  assert.match(editor, /실제 응시자 주소를 넣지 마세요/);
  assert.match(editor, /이미 준 폴더 권한은 그대로 남습니다/);
});

test("테스트 사서함 검사: 비워 두면 앱 기본값, 적으면 세미콜론 주소 목록 · 중복 없음 · 50개까지 · 예약 도메인 거부", () => {
  assert.deepEqual(recipientProblems({ ...ok, testMailboxes: "" }), []);
  assert.deepEqual(recipientProblems({ ...ok, testMailboxes: ` ${box("t1")} ;; ${box("t2")} ; ` }), []);
  assert.equal(normalizeRecipients({ ...ok, testMailboxes: ` ${box("t1")} ;; ${box("t2")} ; ` }).testMailboxes, `${box("t1")};${box("t2")}`);
  const many = Array.from({ length: MAX_TEST_MAILBOXES }, (_, i) => box(`t${i}`));
  assert.deepEqual(recipientProblems({ ...ok, testMailboxes: many.join(";") }), [], "50개까지는 된다");
  const bad: [string, string, RegExp][] = [
    ["쉼표", `${box("a")},${box("b")}`, /메일 주소 형식이 아닙니다/],
    ["형식", `${box("a")};nobody`, /메일 주소 형식이 아닙니다/],
    ["중복(대소문자 무시)", `${box("a")};${box("A").toUpperCase()}`, /같은 주소가 두 번/],
    ["51개", [...many, box("t50")].join(";"), /50개까지/],
    ["예약 도메인", `${box("a")};${mailbox("b")}`, /예약 도메인/],
    ["example.com", `${box("a")};x@example.com`, /예약 도메인/],
  ];
  for (const [name, value, message] of bad) {
    const problems = recipientProblems({ ...ok, testMailboxes: value });
    assert.equal(problems.length, 1, name);
    assert.match(problems[0], /^테스트 모드 수신 주소\(테스트 사서함\)/, name);
    assert.match(problems[0], message, name);
  }
  assert.deepEqual(resolveTestMailboxes({ ...ok, testMailboxes: " " }, `${box("d1")};${box("d2")}`), [box("d1"), box("d2")]);
  assert.deepEqual(resolveTestMailboxes({ ...ok, testMailboxes: box("s") }, box("d1")), [box("s")]);
});

test("결과지 시험 열람 계정 검사: 비워 두면 앱 기본값, 적으면 실제 계정 주소 1개", () => {
  assert.deepEqual(recipientProblems({ ...ok, pdfTestGrantee: "" }), []);
  assert.deepEqual(recipientProblems({ ...ok, pdfTestGrantee: ` ${box("viewer")} ` }), []);
  for (const [value, message] of [[`${box("a")};${box("b")}`, /1개만/], ["nobody", /1개만/], [mailbox("v"), /예약 도메인/], ["v@example.org", /예약 도메인/]] as const) {
    const problems = recipientProblems({ ...ok, pdfTestGrantee: value });
    assert.equal(problems.length, 1, value);
    assert.match(problems[0], /^결과지 시험 열람 계정은/, value);
    assert.match(problems[0], message, value);
  }
  assert.equal(resolvePdfTestGrantee({ ...ok, pdfTestGrantee: " " }, box("d")), box("d"));
  assert.equal(resolvePdfTestGrantee({ ...ok, pdfTestGrantee: box("s") }, box("d")), box("s"));
});

test("적용 값: 테스트 사서함 · 결과지 시험 열람 계정은 저장 값이 비면 앱 기본값, 출처를 따로 남긴다", () => {
  const defaults = { ...ok, testMailboxes: `${box("d1")};${box("d2")}`, pdfTestGrantee: box("dv") };
  const fromDefault = effectiveRecipients(record(2), defaults);
  assert.deepEqual([fromDefault.testMailboxList, fromDefault.testMailboxes, fromDefault.testMailboxesSource], [[box("d1"), box("d2")], `${box("d1")};${box("d2")}`, "default"]);
  assert.deepEqual([fromDefault.pdfTestGrantee, fromDefault.pdfTestGranteeSource], [box("dv"), "default"]);
  const saved = effectiveRecipients(record(3, { ...ok, testMailboxes: `${box("s1")};${box("s2")};${box("s3")}`, pdfTestGrantee: box("sv") }), defaults);
  assert.deepEqual([saved.testMailboxList, saved.testMailboxesSource, saved.pdfTestGrantee, saved.pdfTestGranteeSource], [[box("s1"), box("s2"), box("s3")], "saved", box("sv"), "saved"]);
  assert.deepEqual(effectiveRecipients(null, defaults).testMailboxList, [box("d1"), box("d2")], "저장한 적 없으면 기본값");
});

test("예전 설정 파일: 테스트 사서함 · 결과지 시험 열람 계정 칸이 없어도 빈 칸(앱 기본값)으로 읽고, 새 파일에는 두 칸을 쓴다", () => {
  const { testMailboxes: _t, pdfTestGrantee: _p, ...old } = record(1, { ...ok, senderMailbox: mailbox("hr") });
  const parsed = parseRecipientsFile(old, 1);
  assert.equal(parsed.testMailboxes, "");
  assert.equal(parsed.pdfTestGrantee, "");
  const { senderMailbox: _s, ...older } = old;
  assert.equal(parseRecipientsFile(older, 1).senderMailbox, "", "발신 메일함 칸이 없던 더 예전 파일도 그대로 읽힌다");
  const full = record(2, { ...ok, testMailboxes: `${box("s1")};${box("s2")}`, pdfTestGrantee: box("sv") });
  const text = recipientsFileText(full);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["version", "operatorRecipient", "approver", "senderMailbox", "testMailboxes", "pdfTestGrantee", "testMode", "savedBy", "savedAt", "note"]);
  assert.deepEqual(parseRecipientsFile(JSON.parse(text), 2), full);
  assert.throws(() => parseRecipientsFile({ ...full, testMailboxes: 3 }, 2), /testMailboxes/);
  assert.throws(() => parseRecipientsFile({ ...full, pdfTestGrantee: mailbox("v") }, 2), /유효하지 않습니다.*결과지 시험 열람 계정/);
  assert.throws(() => parseRecipientsFile({ ...full, testMailboxes: `${box("a")};${box("a")}` }, 2), /유효하지 않습니다.*같은 주소/);
});

test("바뀐 칸 설명: 테스트 사서함 · 결과지 시험 열람 계정은 실제로 쓸 값으로 비교한다 (빈 칸 = 앱 기본값, 대소문자 · 공백 무시)", () => {
  const defaults = { sender: mailbox("ds"), testMailboxes: `${box("d1")};${box("d2")}`, pdfTestGrantee: box("dv") };
  assert.deepEqual(describeRecipientChanges(ok, { ...ok, testMailboxes: ` ${box("D1").toUpperCase()} ; ${box("d2")}`, pdfTestGrantee: box("DV").toUpperCase() }, defaults), [], "기본값과 같은 값을 적으면 바뀐 것이 아니다");
  assert.deepEqual(describeRecipientChanges(ok, { ...ok, testMailboxes: `${box("d1")};${box("d2")};${box("d3")}` }, defaults),
    [`테스트 모드 수신 주소(테스트 사서함): ${box("d1")};${box("d2")} (앱 기본값) → ${box("d1")};${box("d2")};${box("d3")}`]);
  assert.deepEqual(describeRecipientChanges(ok, { ...ok, testMailboxes: `${box("d2")};${box("d1")}` }, defaults).length, 1, "순서가 바뀌면 배정이 바뀌므로 바뀐 것");
  assert.deepEqual(describeRecipientChanges({ ...ok, pdfTestGrantee: box("sv") }, ok, defaults), [`결과지 시험 열람 계정: ${box("sv")} → ${box("dv")} (앱 기본값)`]);
  assert.deepEqual(describeRecipientChanges(ok, { ...ok, senderMailbox: mailbox("ds") }, mailbox("ds")), [], "예전처럼 글로 넘기면 발신 메일함 기본값");
});

test("회차 삭제의 테스트 사서함: 앱 기본값과 저장 이력의 모든 테스트 사서함을 대소문자 무시로 중복 없이 합친다", () => {
  const defaults = { ...ok, testMailboxes: `${box("d1")};${box("d2")}` };
  const history = [record(3, { ...ok, testMailboxes: `${box("n1")};${box("D1").toUpperCase()}` }), record(2), record(1, { ...ok, testMailboxes: box("o1") })];
  assert.deepEqual(knownTestMailboxes(history, defaults), [box("d1"), box("d2"), box("n1"), box("o1")]);
  assert.deepEqual(knownTestMailboxes([], defaults), [box("d1"), box("d2")]);
});

test("연결: 목록 쓰기 · 결과지 권한 · 회차 삭제가 environment.ts 대신 「관리」 탭 설정의 테스트 주소를 쓴다", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const lists = read("src/data/noticeLists.ts");
  assert.match(lists, /testMailboxes: recipients\.testMailboxList/);
  assert.match(lists, /targets\.map\(\(c\) => c\.id\), recipients\.testMailboxList\)/);
  const sp = read("src/data/sharepoint.ts");
  assert.match(sp, /pdfGrantTarget\(source\.candidate\.id, source\.candidate\.email, testMode, testGrantee\)/);
  assert.match(sp, /testMailboxes: TEST_MAILBOXES\.join\(";"\), pdfTestGrantee: PDF_TEST_GRANTEE/);
  const live = read("src/data/roundDeleteLive.ts");
  assert.match(live, /testMailboxes: await loadKnownTestMailboxes\(\)/);
  assert.doesNotMatch(live, /TEST_MAILBOXES/);
});
