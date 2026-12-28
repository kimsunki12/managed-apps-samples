// ④ 메일 발송 화면의 표시 계산: 받는 주소 미리 점검 · 모드 띠 · 받는 사람 표 칸 · 단계 표시
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addressCheckText, precheckAddresses } from "../src/screens/mail/addressCheck.ts";
import { checkCell, fixTarget, indexRows, isProblem, linkFlag, modeBand, passes, sendCell, stepStates, AFTER_WRITE_IDS, PRE_IDS, type PersonView } from "../src/screens/mail/mailView.ts";

test("주소 미리 점검: 빈 주소 · 형식 오류 · 중복(대소문자 · 공백 무시)을 한 가지씩 센다", () => {
  const c = precheckAddresses([
    { id: "a", email: "kim@contoso.net" },
    { id: "b", email: " KIM@contoso.net " },
    { id: "c", email: "" },
    { id: "d", email: "not-an-address" },
    { id: "e", email: "lee@contoso.net" },
    { id: "f" },
  ]);
  assert.equal(c.problems.get("a"), "중복");
  assert.equal(c.problems.get("b"), "중복");
  assert.equal(c.problems.get("c"), "빈 주소");
  assert.equal(c.problems.get("f"), "빈 주소");
  assert.equal(c.problems.get("d"), "형식 오류");
  assert.equal(c.problems.has("e"), false);
  assert.deepEqual([c.empty, c.invalid, c.duplicate, c.ok, c.total], [2, 1, 2, 1, 6]);
  assert.match(addressCheckText(c), /빈 주소 2명 · 형식 오류 1명 · 중복 2명 \(정상 1\/6명\)/);
  assert.match(addressCheckText(precheckAddresses([{ id: "x", email: "x@contoso.net" }])), /1명 모두 주소 형식 정상/);
  assert.equal(addressCheckText(precheckAddresses([])), "받는 사람이 없습니다");
});

test("모드 띠: 시험 모드는 실제 응시자에게 가지 않는다고, 운영 모드는 실제 인원을 크게 알린다", () => {
  const t = modeBand(true, ["box@contoso.net"], 120);
  assert.equal(t.tone, "test");
  assert.match(t.title, /실제 응시자에게는 가지 않고 box@contoso\.net 주소로만 갑니다/);
  assert.match(modeBand(true, ["a@x", "b@x"], 5).title, /a@x 등 시험 사서함 2곳/);
  const p = modeBand(false, ["box@contoso.net"], 120);
  assert.equal(p.tone, "prod");
  assert.match(p.title, /실제 응시자 120명에게 발송됩니다/);
});

test("받는 사람 표: 검증 전에는 「확인 전」, OK는 OK, 오류 글은 그대로 (잘라서)", () => {
  assert.equal(checkCell(undefined, false).text, "확인 전");
  assert.equal(checkCell(undefined, true).text, "확인 전");
  assert.equal(checkCell({ key: "a", status: "대기", check: "" }, true).text, "확인 전");
  assert.equal(checkCell({ key: "a", status: "대기" }, true).text, "확인 불가");
  assert.deepEqual(checkCell({ key: "a", status: "대기", check: "OK" }, true), { text: "OK", tone: "ok" });
  const err = checkCell({ key: "a", status: "대기", check: "수신 주소 형식 오류" }, true);
  assert.equal(err.tone, "err");
  assert.equal(err.text, "수신 주소 형식 오류");
});

test("발송 상태 칸: 반송은 오류 중 「반송:」 사유, 목록에 없으면 「목록 쓰기 전」", () => {
  assert.equal(sendCell({ key: "a", status: "오류", errorMessage: "반송: 없는 주소" }, true).text, "반송");
  assert.equal(sendCell({ key: "a", status: "오류", errorMessage: "시간 초과" }, true).text, "실패");
  assert.equal(sendCell({ key: "a", status: "발송완료" }, true).tone, "ok");
  assert.equal(sendCell(undefined, true).text, "목록 쓰기 전");
  assert.equal(sendCell(undefined, false).text, "—");
});

test("사람마다 「제외」가 아닌 첫 행을 쓴다", () => {
  const m = indexRows([{ key: "a", status: "제외" }, { key: "a", status: "대기" }, { key: "a", status: "오류" }, { key: "b", status: "발송완료" }]);
  assert.equal(m.get("a")?.status, "대기");
  assert.equal(m.get("b")?.status, "발송완료");
  assert.equal(indexRows(null).size, 0);
});

test("문제 있는 사람만 · 실패만 필터", () => {
  const base: PersonView = { address: null, check: { text: "OK", tone: "ok" }, send: { text: "대기", tone: "none" }, pdf: true, explanation: true };
  assert.equal(isProblem(base), false);
  assert.equal(isProblem({ ...base, address: "중복" }), true);
  assert.equal(isProblem({ ...base, pdf: false }), true);
  assert.equal(isProblem({ ...base, pdf: null }), false);
  assert.equal(passes("failed", { ...base, send: { text: "반송", tone: "err" } }), true);
  assert.equal(passes("failed", { ...base, check: { text: "x", tone: "err" } }), false);
  assert.equal(passes("all", base), true);
  assert.equal(linkFlag(undefined, null), null);
  assert.equal(linkFlag(false, true), false);
  assert.equal(linkFlag(undefined, true), true);
});

test("단계 표시와 고치러 가기", () => {
  assert.deepEqual(stepStates({ preOk: false, chosen: false, requested: false, sent: false }), ["now", "todo", "todo", "todo"]);
  assert.deepEqual(stepStates({ preOk: true, chosen: true, requested: false, sent: false }), ["done", "done", "now", "todo"]);
  assert.equal(fixTarget("review").to, "review");
  assert.equal(fixTarget("explanation").to, "explanation");
  assert.equal(fixTarget("run").to, "status");
  assert.equal(fixTarget("check").to, "step3");
  for (const id of PRE_IDS) assert.equal(AFTER_WRITE_IDS.includes(id), false);
});

test("메일 발송 화면: 4단계 순서이고 보호 동작은 기존 패널을 그대로 쓴다", () => {
  const src = readFileSync(new URL("../src/screens/MailScreen.tsx", import.meta.url), "utf8");
  const at = (s: string) => src.indexOf(s);
  assert.ok(at('id="mail-step-1"') > 0);
  assert.ok(at('id="mail-step-1"') < at('id="mail-step-2"') && at('id="mail-step-2"') < at('id="mail-step-4"'));
  assert.ok(at("mail-sendsum") < at('id="mail-step-1"'));
  // 승인 요청 단추 · 다시 보내기 준비는 기존 패널 그대로
  assert.match(src, /<NoticeListPanel key=\{batchId\} batch=\{activeBatch\} candidates=\{activePlain\}/);
  assert.match(src, /<OperationsStatusPanel [^>]*layout="mail"/);
  assert.doesNotMatch(src, /sendNoticeForApproval|writeNoticeLists|prepareRecipientResend/);
});
