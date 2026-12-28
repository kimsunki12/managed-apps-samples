import { test } from "node:test";
import assert from "node:assert/strict";
import { FLOW_BODY_PLACEHOLDERS, FLOW_SUBJECT_PLACEHOLDERS, assertNoUnresolvedPlaceholders, resolveNoticeAddresses, unresolvedPlaceholders, type NoticeAddressSettings } from "../src/domain/noticeGuards.ts";
import { EXPLANATION_URL, PLACEHOLDER_HREFS, noticeBodyHtml, noticeSubject } from "../src/domain/noticeMail.ts";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import { buildReportModel, type ReportInput } from "../src/domain/reportModel.ts";

// 시험용 주소는 실제로 있을 수 없는 .invalid 도메인으로 그때그때 만든다
const mailbox = (name: string) => `${name}@no-such-domain.invalid`;
const settings: NoticeAddressSettings = {
  testMode: true,
  testMailboxes: [mailbox("tester1"), mailbox("tester2")],
  productionTestRecipient: mailbox("operator"),
  senderMailbox: mailbox("sender"),
  approver: `${mailbox("approver1")};${mailbox("approver2")}`,
};
const message = (fn: () => unknown): string => {
  try { fn(); } catch (e) { return e instanceof Error ? e.message : String(e); }
  assert.fail("오류가 나야 한다");
};

test("테스트 모드 켬: TestRecipient는 테스트 사서함 첫 번째다. 운영 테스트 수신자가 채워져 있어도 쓰지 않는다", () => {
  assert.deepEqual(resolveNoticeAddresses(settings), { SenderMailbox: mailbox("sender"), TestRecipient: mailbox("tester1"), ApproverEmails: settings.approver });
  assert.equal(resolveNoticeAddresses({ ...settings, productionTestRecipient: "" }).TestRecipient, mailbox("tester1"));
});

test("테스트 모드 끔(운영): TestRecipient는 운영 테스트 수신자이고, 테스트 사서함은 쓰지 않는다", () => {
  const a = resolveNoticeAddresses({ ...settings, testMode: false });
  assert.equal(a.TestRecipient, mailbox("operator"));
  assert.notEqual(a.TestRecipient, settings.testMailboxes[0]);
  // 앞뒤 공백은 지운다
  assert.equal(resolveNoticeAddresses({ ...settings, testMode: false, productionTestRecipient: ` ${mailbox("operator")} ` }).TestRecipient, mailbox("operator"));
});

test("테스트 모드 끔 + 운영 테스트 수신자가 비어 있으면 테스트 사서함으로 대신하지 않고 오류로 멈춘다", () => {
  for (const empty of ["", "   "]) {
    const text = message(() => resolveNoticeAddresses({ ...settings, testMode: false, productionTestRecipient: empty }));
    assert.match(text, /PRODUCTION_TEST_RECIPIENT/);
    assert.match(text, /src\/data\/environment\.ts/);
    assert.match(text, /쓰지 않았습니다/);
    assert.ok(!text.includes("tester1"), "오류 문장에 사서함 값을 적지 않는다");
  }
});

test("테스트 모드 켬 + 테스트 사서함이 비어 있으면 오류로 멈춘다 (운영 테스트 수신자로 대신하지 않는다)", () => {
  for (const empty of [[], [""], ["  "]]) {
    const text = message(() => resolveNoticeAddresses({ ...settings, testMailboxes: empty }));
    assert.match(text, /TEST_MAILBOXES/);
    assert.ok(!text.includes("operator"));
  }
});

test("메일 주소 형식이 아니면 오류이고, 오류 문장에 그 값을 적지 않는다", () => {
  const cases: [string, NoticeAddressSettings, RegExp][] = [
    ["운영 테스트 수신자", { ...settings, testMode: false, productionTestRecipient: "not-an-address" }, /PRODUCTION_TEST_RECIPIENT/],
    ["운영 테스트 수신자 둘", { ...settings, testMode: false, productionTestRecipient: `${mailbox("a")};${mailbox("b")}` }, /PRODUCTION_TEST_RECIPIENT/],
    ["테스트 사서함", { ...settings, testMailboxes: ["tester1"] }, /TEST_MAILBOXES/],
    ["발신 사서함", { ...settings, senderMailbox: mailbox("a b") }, /SENDER_MAILBOX/],
    ["발신 사서함 비어 있음", { ...settings, senderMailbox: "" }, /SENDER_MAILBOX/],
    ["발신 사서함 둘", { ...settings, senderMailbox: `${mailbox("a")};${mailbox("b")}` }, /SENDER_MAILBOX/],
    ["승인자 한 명이 틀림", { ...settings, approver: `${mailbox("a")};oops` }, /APPROVER/],
    ["승인자 비어 있음", { ...settings, approver: " " }, /APPROVER/],
  ];
  for (const [name, bad, expected] of cases) {
    const text = message(() => resolveNoticeAddresses(bad));
    assert.match(text, expected, name);
    for (const value of [bad.senderMailbox, bad.approver, bad.productionTestRecipient, ...bad.testMailboxes].filter((v) => v.trim() !== "")) {
      assert.ok(!text.includes(value), `${name}: 오류 문장에 값을 적지 않는다`);
    }
  }
});

test("승인자는 세미콜론으로 여러 명을 줄 수 있고 그대로 쓴다", () => {
  assert.equal(resolveNoticeAddresses({ ...settings, approver: `${mailbox("a")}; ${mailbox("b")}` }).ApproverEmails, `${mailbox("a")}; ${mailbox("b")}`);
});

test("남은 자리 찾기: 허용한 자리만 빼고 돌려준다. 띄어 쓴 자리나 모르는 이름은 남은 것이다", () => {
  assert.deepEqual(unresolvedPlaceholders("<p>{{Name}}</p>{{ResultTable}}{{Name}}", FLOW_BODY_PLACEHOLDERS), []);
  assert.deepEqual(unresolvedPlaceholders("{{Foo}} {{Foo}} {{ Name }} {{Name}}", FLOW_BODY_PLACEHOLDERS), ["{{Foo}}", "{{ Name }}"]);
  assert.deepEqual(unresolvedPlaceholders("{{ResultTable}}", FLOW_SUBJECT_PLACEHOLDERS), ["{{ResultTable}}"]);
  assert.deepEqual(unresolvedPlaceholders("{{Name}}", []), ["{{Name}}"]);
  assert.deepEqual(unresolvedPlaceholders("<p>중괄호 { 하나 } 는 자리가 아니다</p>", []), []);
  assert.deepEqual(unresolvedPlaceholders("<p>{{Name}</p>", FLOW_BODY_PLACEHOLDERS), ["{{"], "닫히지 않은 자리도 남은 것이다");
  assert.deepEqual(unresolvedPlaceholders("{{Foo}} {{Name}", FLOW_BODY_PLACEHOLDERS), ["{{Foo}}", "{{"]);
});

test("확정 전 문구(이전 이의신청 자리)가 남아 있으면 막는다", () => {
  assert.deepEqual(unresolvedPlaceholders("<p>(기간·방법 확정 후 입력)</p>", FLOW_BODY_PLACEHOLDERS), ["확정 후 입력"]);
  assert.throws(() => assertNoUnresolvedPlaceholders("공통 본문(BodyHtml)", "<p>(기간·방법 확정 후 입력)</p>", FLOW_BODY_PLACEHOLDERS), /확정 후 입력/);
});

test("남은 자리 오류는 어느 칸인지와 남은 자리를 알리고 결과안내는 쓰지 않았다고 적는다", () => {
  const text = message(() => assertNoUnresolvedPlaceholders("대상자 7의 개인별 본문(PersonalBodyHtml)", "<p>{{Name}}님 {{Oops}}</p>", []));
  assert.match(text, /대상자 7의 개인별 본문\(PersonalBodyHtml\)/);
  assert.match(text, /\{\{Name\}\}/);
  assert.match(text, /\{\{Oops\}\}/);
  assert.match(text, /쓰지 않았습니다/);
  assert.doesNotThrow(() => assertNoUnresolvedPlaceholders("제목", "[기술인증제] {{Name}} 님", FLOW_SUBJECT_PLACEHOLDERS));
});

const input: ReportInput = {
  name: "김민수", rank: "Professional", isLeader: false, stdField: "SW(WEB)", roundLabel: "1차 (26.10.21)",
  mainRaw: 82, vibeConverted: 15, bonusCerts: [{ name: "PCCP Lv.3", points: 5 }],
  lastYear: null, year: 2026, skills: [], overallComment: "", strengths: [], improvements: [],
};

test("앱이 쓰는 제목·공통 본문·개인별 본문은 이 검사를 통과한다", () => {
  const model = buildReportModel(input);
  assert.deepEqual(unresolvedPlaceholders(noticeSubject(2026, 1, true), FLOW_SUBJECT_PLACEHOLDERS), []);
  assert.deepEqual(unresolvedPlaceholders(noticeBodyHtml(2026, { ResultPdfUrl: "", MonitoUrl: "", ExplanationUrl: EXPLANATION_URL }), FLOW_BODY_PLACEHOLDERS), []);
  const link = (name: string) => `${["https:", "", "no-such-domain.invalid"].join("/")}/${name}`;
  const links = { ResultPdfUrl: link("pdf"), MonitoUrl: link("monito"), ExplanationUrl: link("explain") };
  assert.deepEqual(unresolvedPlaceholders(personalBodyHtml(model, links), []), []);
  assert.deepEqual(unresolvedPlaceholders(personalBodyHtml(model, { ResultPdfUrl: "", MonitoUrl: "", ExplanationUrl: "" }), []), []);
});

test("링크 자리({{ResultPdfUrl}} 등)를 둔 공통 본문은 흐름이 그 자리를 바꾸지 않아 그대로 나가므로 막는다", () => {
  assert.deepEqual(unresolvedPlaceholders(noticeBodyHtml(2026, PLACEHOLDER_HREFS), FLOW_BODY_PLACEHOLDERS), ["{{ResultPdfUrl}}", "{{MonitoUrl}}", "{{ExplanationUrl}}"]);
  assert.deepEqual(FLOW_BODY_PLACEHOLDERS, ["Name", "ResultTable"]);
  assert.deepEqual(FLOW_SUBJECT_PLACEHOLDERS, ["Name"]);
});
