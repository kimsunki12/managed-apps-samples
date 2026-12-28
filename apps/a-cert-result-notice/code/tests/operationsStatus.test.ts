// 운영 현황 테스트: 손으로 계산한 가상 6명 (실제 인물·조직 아님)
// 계산(domain/operationsStatus.ts)은 순수 함수라 입력만으로 확인하고, SharePoint 읽기(data/noticeStatusReader.ts)는 가짜 http로 요청과 변환을 확인한다
// 발송·결과안내 상태 낱말은 backend/notice_lists_schema.json과 어긋나지 않는지 같이 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BOUNCE_PREFIX, NOTICE_PHASES, REVIEW_STATES, SEND_STATES, checklist, clipText, emptySendCounts, groupOverview, isBounceMessage, isBounceRow, isReviewState, kstOrRaw, linkReadiness, orderNames, reviewProgress,
  reviewCountsText, reviewerChecklist, scheduleText, sendByGroup, sendSummary, summarizeChecklist, totalOfGroups, type OpsNotice, type OpsPerson, type OpsRecipient, type ReviewState,
} from "../src/domain/operationsStatus.ts";
import { ROUND_CONFIRM_TODO } from "../src/domain/reviewTally.ts";
import { readRecipientRows, readRoundNotices, readRoundRecipientRows } from "../src/data/noticeStatusReader.ts";
import type { NoticeHttp } from "../src/data/noticeWriter.ts";

const person = (id: string, field: string, dept: string, reviewState: ReviewState, hasMonitoLink = true): OpsPerson => ({ id, field, dept, reviewState, hasMonitoLink });
// 검수: 자동통과 2(P1·P5), 검수완료 1(P2), 검수대상 2(P3·P6), 미저장 1(P4). Monito 링크는 P3만 없음
const people: OpsPerson[] = [
  person("P1", "SW(WEB)", "A실", "자동통과"),
  person("P2", "SW(WEB)", "A실", "검수완료"),
  person("P3", "SW(WEB)", "B실", "검수대상", false),
  person("P4", "AI(언어)", "B실", "미저장"),
  person("P5", "AI(언어)", "", "자동통과"),
  person("P6", "DA", "C실", "검수대상"),
];
// 발송: P1·P2 발송완료, P3 오류, P4 확인필요, P5 상태 빈 값, P6 행 없음. P9는 명단에 없는 사람, 두 번째 P1은 겹친 행
const recipients: OpsRecipient[] = [
  { key: "P1", status: "발송완료", sentAt: "2026-11-02T01:05:00Z" },
  { key: "P2", status: "발송완료", sentAt: "2026-11-02T01:20:00Z" },
  { key: "P3", status: "오류", errorMessage: "[수신자] 주소가 올바르지 않습니다\n자세한 내용" },
  { key: "P4", status: "확인필요", errorMessage: "[전송] 응답 없음" },
  { key: "P5", status: "" },
  { key: "P9", status: "대기" },
  { key: "P1", status: "대기" },
];
const FIELD_ORDER = ["SW(WEB)", "AI(언어)", "DA"];

test("검수 진행: 상태별 사람 수, 남은 사람(검수대상+미저장), 확정한 사람(자동통과+검수완료)", () => {
  const r = reviewProgress(people, 100, false);
  assert.deepEqual(r.counts, { 자동통과: 2, 검수완료: 1, 검수대상: 2, 미저장: 1 });
  assert.equal(r.total, 6);
  assert.equal(r.remaining, 3);
  assert.equal(r.done, 3);
  assert.equal(r.limit, 100);
  assert.equal(r.held, false);
  assert.equal(reviewProgress(people, 100, true).held, true);
});

test("검수 진행: 응시자가 없으면 모두 0", () => {
  const r = reviewProgress([], 100, false);
  assert.deepEqual(r.counts, { 자동통과: 0, 검수완료: 0, 검수대상: 0, 미저장: 0 });
  assert.equal(r.total + r.remaining + r.done, 0);
});

test("검수 상태 낱말은 네 가지이고 isReviewState가 그 밖의 값을 거른다", () => {
  assert.deepEqual([...REVIEW_STATES], ["자동통과", "검수완료", "검수대상", "미저장"]);
  assert.equal(isReviewState("검수대상"), true);
  assert.equal(isReviewState("초안"), false);
  assert.equal(isReviewState(""), false);
});

test("링크 준비: Monito는 바로, PDF·해설지는 읽은 값이 있을 때만 센다", () => {
  const none = linkReadiness(people, { pdfKeys: null, explanationFields: null });
  assert.deepEqual(none.monito, { have: 5, missing: 1 });
  assert.equal(none.pdf, null);
  assert.equal(none.explanation, null);
  assert.equal(none.total, 6);
});

test("링크 준비: PDF는 명단에 있는 사람만 센다 (명단 밖 키는 무시)", () => {
  const r = linkReadiness(people, { pdfKeys: new Set(["P1", "P2", "P9"]), explanationFields: null });
  assert.deepEqual(r.pdf, { have: 2, missing: 4 });
});

test("링크 준비: 해설지는 기술분야 단위. 없는 분야와 그 분야의 사람 수를 센다", () => {
  const r = linkReadiness(people, { pdfKeys: null, explanationFields: new Set(["SW(WEB)", "NOPE"]) }, FIELD_ORDER);
  assert.ok(r.explanation);
  assert.equal(r.explanation.have, 3);
  assert.equal(r.explanation.missing, 3);
  assert.equal(r.explanation.fieldsTotal, 3);
  assert.deepEqual(r.explanation.missingFields, ["AI(언어)", "DA"]);
  const reversed = linkReadiness(people, { pdfKeys: null, explanationFields: new Set() }, ["DA", "AI(언어)", "SW(WEB)"]);
  assert.deepEqual(reversed.explanation?.missingFields, ["DA", "AI(언어)", "SW(WEB)"]);
  assert.equal(reversed.explanation?.have, 0);
});

test("발송 요약: 사람 기준 건수, 목록에 없는 사람, 명단 밖 행, 겹친 행, 가장 늦은 발송 시각", () => {
  const s = sendSummary(people, recipients);
  assert.deepEqual(s.counts, { ...emptySendCounts(), 발송완료: 2, 오류: 1, 확인필요: 1, 기타: 1, 목록없음: 1 });
  assert.equal(s.rowCount, 7);
  assert.equal(s.outsideRoster, 1);
  assert.equal(s.duplicateRows, 1);
  assert.equal(s.lastSentAt, "2026-11-02T01:20:00Z");
});

test("발송 요약: 겹친 행은 먼저 나온 행만 본다", () => {
  const s = sendSummary([person("P1", "DA", "A실", "자동통과")], [{ key: "P1", status: "발송완료" }, { key: "P1", status: "오류" }]);
  assert.equal(s.counts.발송완료, 1);
  assert.equal(s.counts.오류, 0);
  assert.equal(s.duplicateRows, 1);
});

test("발송 요약: 확인할 사람은 오류가 먼저, 그다음 확인필요. 오류 문구는 그대로", () => {
  const s = sendSummary(people, [...recipients, { key: "P6", status: "확인필요" }]);
  assert.deepEqual(s.problems.map((p) => [p.id, p.status]), [["P3", "오류"], ["P4", "확인필요"], ["P6", "확인필요"]]);
  assert.equal(s.problems[0].errorMessage, "[수신자] 주소가 올바르지 않습니다\n자세한 내용");
  assert.equal(s.problems[2].errorMessage, "");
});

test("발송 요약: 시각으로 읽히지 않는 SentAt은 가장 늦은 시각에 넣지 않는다", () => {
  const p = [person("P1", "DA", "A실", "자동통과"), person("P2", "DA", "A실", "자동통과")];
  assert.equal(sendSummary(p, [{ key: "P1", status: "발송완료", sentAt: "어제" }]).lastSentAt, null);
  assert.equal(sendSummary(p, [{ key: "P1", status: "발송완료", sentAt: "어제" }, { key: "P2", status: "발송완료", sentAt: "2026-11-02T01:00:00Z" }]).lastSentAt, "2026-11-02T01:00:00Z");
  assert.equal(sendSummary(p, []).lastSentAt, null);
});

test("발송 요약: 목록을 못 읽어 빈 배열이면 전원 목록없음", () => {
  const s = sendSummary(people, []);
  assert.equal(s.counts.목록없음, 6);
  assert.equal(s.rowCount, 0);
  assert.deepEqual(s.problems, []);
  assert.deepEqual(s.byCode, []);
  assert.deepEqual(s.crossNotice, []);
});

// ───── 한 회차에 안내 건이 여럿일 때 (전체 회차 안내 + 분야 안내) ─────

const ALL_CODE = "CONTOSO-2026-1";
const QA_CODE = "CONTOSO-2026-1-QA";
const DA_CODE = "CONTOSO-2026-1-DA";
const three = [person("P1", "QA", "A실", "자동통과"), person("P2", "QA", "A실", "자동통과"), person("P3", "DA", "A실", "자동통과")];
const labelOfCode = (code: string) => (code === ALL_CODE ? "전체 회차" : code === QA_CODE ? "QA 분야" : code);

test("발송 요약: 안내 코드를 모르는 행만 읽었으면 byCode는 코드 없는 한 줄이다", () => {
  const s = sendSummary(people, recipients);
  assert.equal(s.byCode.length, 1);
  assert.equal(s.byCode[0].code, undefined);
  assert.deepEqual(s.byCode[0].counts, { ...emptySendCounts(), 발송완료: 2, 오류: 1, 확인필요: 1, 기타: 1 });
});

test("발송 요약: 같은 키라도 안내 코드가 다르면 겹친 행이 아니다. 코드와 키가 모두 같을 때만 겹친 행", () => {
  const s = sendSummary(three, [
    { key: "P1", status: "대기", noticeCode: QA_CODE },
    { key: "P3", status: "대기", noticeCode: DA_CODE },
    { key: "P1", status: "대기", noticeCode: QA_CODE },
  ]);
  assert.equal(s.duplicateRows, 1);
  assert.equal(s.rowCount, 3);
  assert.deepEqual(s.crossNotice, []);
});

test("발송 요약: 안내 건마다 사람 기준 건수를 따로 센다 (byCode). 전체 건수는 사람 한 명을 한 번만 센다", () => {
  const s = sendSummary(three, [
    { key: "P1", status: "발송완료", noticeCode: QA_CODE }, { key: "P2", status: "대기", noticeCode: QA_CODE },
    { key: "P3", status: "오류", noticeCode: DA_CODE },
  ]);
  assert.deepEqual(s.byCode.map((g) => g.code), [QA_CODE, DA_CODE]);
  assert.deepEqual(s.byCode[0].counts, { ...emptySendCounts(), 발송완료: 1, 대기: 1 });
  assert.deepEqual(s.byCode[1].counts, { ...emptySendCounts(), 오류: 1 });
  assert.deepEqual(s.counts, { ...emptySendCounts(), 발송완료: 1, 대기: 1, 오류: 1 });
});

test("발송 요약: 한 사람이 안내 건 두 곳에 「제외」가 아닌 행이 있으면 crossNotice. 「제외」 행은 겹침이 아니다", () => {
  const s = sendSummary(three, [
    { key: "P1", status: "발송완료", noticeCode: ALL_CODE }, { key: "P1", status: "대기", noticeCode: QA_CODE },
    { key: "P2", status: "발송완료", noticeCode: ALL_CODE }, { key: "P2", status: "제외", noticeCode: QA_CODE },
    { key: "P3", status: "대기", noticeCode: DA_CODE },
  ]);
  assert.deepEqual(s.crossNotice, [{ id: "P1", codes: [ALL_CODE, QA_CODE] }]);
  // 사람은 한 번만 센다 (겹친 사람은 「제외」가 아닌 첫 행)
  assert.deepEqual(s.counts, { ...emptySendCounts(), 발송완료: 2, 대기: 1 });
  assert.equal(s.rowCount, 5);
});

test("발송 요약: 한 사람의 대표 행은 「제외」가 아닌 첫 행이다 (제외 뒤에 오는 행도 본다). 모두 제외면 첫 행", () => {
  const s = sendSummary(three, [
    { key: "P1", status: "제외", noticeCode: ALL_CODE }, { key: "P1", status: "발송완료", noticeCode: QA_CODE },
    { key: "P2", status: "제외", noticeCode: ALL_CODE }, { key: "P2", status: "제외", noticeCode: QA_CODE },
  ]);
  assert.deepEqual(s.counts, { ...emptySendCounts(), 발송완료: 1, 제외: 1, 목록없음: 1 });
  assert.deepEqual(s.crossNotice, []);
  assert.deepEqual(s.byCode.map((g) => g.code), [QA_CODE, ALL_CODE]);
});

test("발송 요약: 명단에 없는 사람이 안내 건 두 곳에 있어도 한 명으로 센다", () => {
  const s = sendSummary([three[0]], [
    { key: "P9", status: "대기", noticeCode: ALL_CODE }, { key: "P9", status: "대기", noticeCode: QA_CODE }, { key: "P1", status: "대기", noticeCode: ALL_CODE },
  ]);
  assert.equal(s.outsideRoster, 1);
  assert.deepEqual(s.crossNotice, []);
});

test("기술분야별 발송: 표준 순서 먼저, 같은 분야 안에서 상태별로 센다", () => {
  const g = sendByGroup(people, recipients, "field", ["DA", "AI(언어)", "SW(WEB)"]);
  assert.deepEqual(g.map((x) => [x.group, x.total]), [["DA", 1], ["AI(언어)", 2], ["SW(WEB)", 3]]);
  assert.deepEqual(g[0].counts, { ...emptySendCounts(), 목록없음: 1 });
  assert.deepEqual(g[1].counts, { ...emptySendCounts(), 확인필요: 1, 기타: 1 });
  assert.deepEqual(g[2].counts, { ...emptySendCounts(), 발송완료: 2, 오류: 1 });
});

test("조직별 발송: 조직이 빈 사람은 (미기재), 순서에 없는 이름은 뒤로", () => {
  const g = sendByGroup(people, recipients, "dept", ["A실", "B실", "C실"]);
  assert.deepEqual(g.map((x) => [x.group, x.total]), [["A실", 2], ["B실", 2], ["C실", 1], ["(미기재)", 1]]);
  assert.deepEqual(g[0].counts, { ...emptySendCounts(), 발송완료: 2 });
  assert.deepEqual(g[1].counts, { ...emptySendCounts(), 오류: 1, 확인필요: 1 });
  assert.deepEqual(g[3].counts, { ...emptySendCounts(), 기타: 1 });
});

test("그룹별 발송 합계는 전체 건수와 같다", () => {
  const all = sendSummary(people, recipients).counts;
  for (const by of ["field", "dept"] as const) {
    const sum = emptySendCounts();
    for (const g of sendByGroup(people, recipients, by)) for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += g.counts[k];
    assert.deepEqual(sum, all, by);
  }
});

test("이름 정렬: 지정한 순서 먼저, 나머지는 가나다순, 중복은 한 번", () => {
  assert.deepEqual(orderNames(["다", "가", "나", "가"]), ["가", "나", "다"]);
  assert.deepEqual(orderNames(["다", "가", "나"], ["나"]), ["나", "가", "다"]);
});

// ───── 반송: SendStatus 「오류」 + ErrorMessage가 「반송:」으로 시작하는 행 (반송 처리 흐름 FL-M05가 만든다) ─────

test("반송 표지: ErrorMessage가 「반송:」으로 시작할 때만. 앞 공백 · 콜론 앞 공백 · 전각 콜론은 눈감고, 중간에 낀 반송은 아니다", () => {
  assert.equal(BOUNCE_PREFIX, "반송:");
  for (const m of ["반송: 주소 없음", "반송:", "  반송: 앞 공백", "반송 : 콜론 앞 공백", "반송：전각 콜론", "\n반송: 줄바꿈 뒤"]) assert.equal(isBounceMessage(m), true, m);
  for (const m of ["", undefined, "반송", "반송됨: 주소 없음", "[수신자] 반송: 주소 없음", "전송 실패 (반송: 중간)", "Bounce: x", "반송했습니다"]) assert.equal(isBounceMessage(m), false, String(m));
});

test("반송 행: SendStatus가 오류일 때만. 발송완료 · 확인필요 · 대기에 반송 문구가 있어도 반송이 아니다", () => {
  assert.equal(isBounceRow({ status: "오류", errorMessage: "반송: 주소 없음" }), true);
  assert.equal(isBounceRow({ status: "오류", errorMessage: "[수신자] 주소가 올바르지 않습니다" }), false);
  assert.equal(isBounceRow({ status: "오류" }), false);
  for (const status of ["발송완료", "확인필요", "대기", "발송중", "제외", ""]) assert.equal(isBounceRow({ status, errorMessage: "반송: x" }), false, status);
});

// P2·P5 반송, P3 그 밖의 오류, P4 확인필요, P1 발송완료, P6 행 없음
const bounceRows: OpsRecipient[] = [
  { key: "P1", status: "발송완료", sentAt: "2026-11-02T01:05:00Z" },
  { key: "P2", status: "오류", errorMessage: "반송: 주소 없음 (550 5.1.1)", noticeCode: ALL_CODE },
  { key: "P3", status: "오류", errorMessage: "[수신자] 주소가 올바르지 않습니다", noticeCode: ALL_CODE },
  { key: "P4", status: "확인필요", errorMessage: "[전송] 응답 없음", noticeCode: QA_CODE },
  { key: "P5", status: "오류", errorMessage: "  반송: 메일함 가득 참", noticeCode: QA_CODE },
];

test("발송 요약: 반송 N명과 그 밖의 발송 오류 N명을 나눠 센다. 합은 응시자 수", () => {
  const s = sendSummary(people, bounceRows);
  assert.deepEqual(s.counts, { ...emptySendCounts(), 발송완료: 1, 반송: 2, 오류: 1, 확인필요: 1, 목록없음: 1 });
  assert.equal(Object.values(s.counts).reduce((a, b) => a + b, 0), people.length);
  // 오류는 반송을 뺀 것만이다
  assert.equal(sendSummary(people, bounceRows.filter((r) => r.key !== "P3")).counts.오류, 0);
  assert.equal(sendSummary(people, bounceRows.filter((r) => r.key !== "P2" && r.key !== "P5")).counts.반송, 0);
});

test("발송 요약: 확인할 사람은 반송 → 그 밖의 오류 → 확인필요 순이고, 어느 안내 건의 행인지 담는다", () => {
  const s = sendSummary(people, bounceRows);
  assert.deepEqual(s.problems.map((p) => [p.id, p.status, p.noticeCode]), [["P2", "반송", ALL_CODE], ["P5", "반송", QA_CODE], ["P3", "오류", ALL_CODE], ["P4", "확인필요", QA_CODE]]);
  assert.equal(s.problems[0].errorMessage, "반송: 주소 없음 (550 5.1.1)");
  // 안내 코드를 모르는 행은 noticeCode가 없다 (재발송 준비 대상으로 고를 수 없다)
  assert.equal(sendSummary(people, [{ key: "P2", status: "오류", errorMessage: "반송: x" }]).problems[0].noticeCode, undefined);
});

test("발송 요약: 안내 건마다 · 기술분야마다 · 조직마다 세어도 반송이 그대로 따라간다", () => {
  const s = sendSummary(people, bounceRows);
  assert.deepEqual(s.byCode.find((g) => g.code === ALL_CODE)?.counts, { ...emptySendCounts(), 반송: 1, 오류: 1 });
  assert.deepEqual(s.byCode.find((g) => g.code === QA_CODE)?.counts, { ...emptySendCounts(), 반송: 1, 확인필요: 1 });
  const all = s.counts;
  for (const by of ["field", "dept"] as const) {
    const sum = emptySendCounts();
    for (const g of sendByGroup(people, bounceRows, by)) for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += g.counts[k];
    assert.deepEqual(sum, all, by);
  }
  const web = sendByGroup(people, bounceRows, "field", FIELD_ORDER).find((g) => g.group === "SW(WEB)");
  assert.deepEqual(web?.counts, { ...emptySendCounts(), 발송완료: 1, 반송: 1, 오류: 1 });
});

test("발송 요약: 한 사람의 대표 행이 반송이면 반송으로 센다 (제외가 아닌 첫 행)", () => {
  const rows: OpsRecipient[] = [{ key: "P2", status: "제외", noticeCode: ALL_CODE }, { key: "P2", status: "오류", errorMessage: "반송: x", noticeCode: QA_CODE }];
  const s = sendSummary(people, rows);
  assert.equal(s.counts.반송, 1);
  assert.deepEqual(s.problems.map((p) => [p.id, p.noticeCode]), [["P2", QA_CODE]]);
});

test("체크리스트: 발송 결과 항목은 반송을 따로 알린다 (반송 N · 오류 N · 확인필요 N)", () => {
  const review = reviewProgress(people, 100, false);
  const links = linkReadiness(people, { pdfKeys: null, explanationFields: null });
  const item = (rows: OpsRecipient[]) => checklist({ review, links, send: sendSummary(people, rows), notices: [{ status: "발송종료" }] }).find((i) => i.id === "send");
  assert.equal(item(bounceRows)?.label, "발송 결과에 반송·오류·확인필요가 없다");
  assert.equal(item(bounceRows)?.state, "todo");
  assert.equal(item(bounceRows)?.detail, "반송 2 · 오류 1 · 확인필요 1");
  assert.equal(item([{ key: "P2", status: "오류", errorMessage: "반송: x" }])?.detail, "반송 1");
  assert.equal(item([{ key: "P3", status: "오류", errorMessage: "메일 서버 거부" }])?.detail, "오류 1");
});

test("반송은 발송 상태 낱말이 아니다: 대상자 목록 SendStatus 선택지는 그대로 여섯 가지", () => {
  assert.deepEqual([...SEND_STATES], ["대기", "발송중", "발송완료", "오류", "확인필요", "제외"]);
  assert.equal((SEND_STATES as readonly string[]).includes("반송"), false);
});

// ───── 검토 체크리스트 ─────

const IDS = ["review", "hold", "pdf", "monito", "explanation", "recipients", "notice", "send"];
const stateMap = (items: ReturnType<typeof checklist>) => Object.fromEntries(items.map((i) => [i.id, i.state]));

test("체크리스트: 응시자가 없으면 빈 목록", () => {
  const review = reviewProgress([], 100, false);
  assert.deepEqual(checklist({ review, links: linkReadiness([], { pdfKeys: null, explanationFields: null }), send: null, notices: undefined }), []);
});

test("체크리스트: 아직 읽지 않은 항목은 통과가 아니라 unknown이다", () => {
  const items = checklist({
    review: reviewProgress(people, 100, false),
    links: linkReadiness(people, { pdfKeys: null, explanationFields: null }),
    send: null, notices: undefined,
  });
  assert.deepEqual(items.map((i) => i.id), IDS);
  assert.deepEqual(stateMap(items), { review: "todo", hold: "ok", pdf: "unknown", monito: "todo", explanation: "unknown", recipients: "unknown", notice: "unknown", send: "unknown" });
  const by = Object.fromEntries(items.map((i) => [i.id, i.detail]));
  assert.equal(by.review, "3명이 확정 전입니다 (검수대상 2 · 미저장 1)");
  assert.match(by.monito, /1명은 링크가 없습니다/);
});

test("체크리스트: 전부 갖추고 발송이 끝났으면 모두 ok", () => {
  const done = [person("P1", "SW(WEB)", "A실", "자동통과"), person("P2", "DA", "B실", "검수완료"), person("P3", "DA", "B실", "자동통과")];
  const rows: OpsRecipient[] = done.map((p) => ({ key: p.id, status: "발송완료", sentAt: "2026-11-02T01:00:00Z" }));
  const items = checklist({
    review: reviewProgress(done, 100, false),
    links: linkReadiness(done, { pdfKeys: new Set(["P1", "P2", "P3"]), explanationFields: new Set(["SW(WEB)", "DA"]) }),
    send: sendSummary(done, rows), notices: [{ status: "발송종료" }],
  });
  assert.ok(items.every((i) => i.state === "ok"), JSON.stringify(items));
  const by = Object.fromEntries(items.map((i) => [i.id, i.detail]));
  assert.equal(by.review, "자동 통과 2명 · 검수 확정 1명 · 남은 검수 0명");
  assert.equal(by.explanation, "2개 분야 모두 있음");
  assert.equal(by.notice, "「발송종료」 발송이 끝났습니다");
  assert.equal(by.send, "발송완료 3/3명");
});

test("체크리스트: 남은 검수가 0명이어도 회차 확정 전이면 「검수」는 할 일이다 (발송 조건과 같음)", () => {
  const auto = [person("P1", "DA", "A실", "자동통과"), person("P2", "DA", "A실", "자동통과")];
  const base = { review: reviewProgress(auto, 100, false), links: linkReadiness(auto, { pdfKeys: null, explanationFields: null }), send: null, notices: undefined };
  const open = checklist({ ...base, roundConfirmed: false }).find((i) => i.id === "review");
  assert.equal(open?.state, "todo");
  assert.equal(open?.detail, `자동 통과 2명 · 검수 확정 0명 · 남은 검수 0명 · ${ROUND_CONFIRM_TODO}`);
  assert.equal(checklist({ ...base, roundConfirmed: true }).find((i) => i.id === "review")?.state, "ok");
  assert.equal(checklist(base).find((i) => i.id === "review")?.state, "ok", "모르면(시연용) 예전처럼 사람 수만 본다");
  assert.equal(reviewCountsText(base.review), "자동 통과 2명 · 검수 확정 0명 · 남은 검수 0명");
});

test("체크리스트: 검수 상한으로 보류되면 hold가 todo", () => {
  const items = checklist({ review: reviewProgress(people, 100, true), links: linkReadiness(people, { pdfKeys: null, explanationFields: null }), send: null, notices: undefined });
  const hold = items.find((i) => i.id === "hold");
  assert.equal(hold?.state, "todo");
  assert.match(hold?.detail ?? "", /상한 100명/);
});

test("체크리스트: 해설지 링크가 없는 분야는 이름과 사람 수를 알린다", () => {
  const links = linkReadiness(people, { pdfKeys: null, explanationFields: new Set(["SW(WEB)"]) }, FIELD_ORDER);
  const ex = checklist({ review: reviewProgress(people, 100, false), links, send: null, notices: undefined }).find((i) => i.id === "explanation");
  assert.equal(ex?.state, "todo");
  assert.match(ex?.detail ?? "", /없는 분야 2개: AI\(언어\), DA/);
  assert.match(ex?.detail ?? "", /3명의 메일에서는 해설지 칸이 회색 「링크 준비 중」 상자로 나갑니다/);
});

test("체크리스트: 대상자 목록에 없는 사람이 있으면 recipients가 todo", () => {
  const s = sendSummary(people, recipients);
  const item = checklist({ review: reviewProgress(people, 100, false), links: linkReadiness(people, { pdfKeys: null, explanationFields: null }), send: s, notices: undefined }).find((i) => i.id === "recipients");
  assert.equal(item?.state, "todo");
  assert.match(item?.detail ?? "", /1명이 대상자 목록에 없습니다/);
});

test("체크리스트: 결과안내 행이 없으면 todo, 알 수 없는 상태도 todo", () => {
  const base = { review: reviewProgress(people, 100, false), links: linkReadiness(people, { pdfKeys: null, explanationFields: null }), send: null };
  // undefined: 읽지 못함 · 빈 배열: 읽었는데 행이 없음 · 하나: 안내 건 하나
  const noticeOf = (notices: readonly OpsNotice[] | undefined) => checklist({ ...base, notices }).find((i) => i.id === "notice");
  const one = (status: string) => noticeOf([{ status }]);
  assert.equal(noticeOf(undefined)?.state, "unknown");
  assert.equal(noticeOf([])?.state, "todo");
  assert.match(noticeOf([])?.detail ?? "", /결과안내 행이 없습니다/);
  assert.equal(one("constructor")?.state, "todo");
  assert.match(one("이상한값")?.detail ?? "", /「이상한값」 알 수 없는 상태입니다/);
  assert.equal(one("예약됨")?.state, "ok");
  assert.equal(one("중단")?.state, "todo");
  assert.equal(one("앱쓰기중")?.state, "todo");
});

test("체크리스트: 발송이 끝난 뒤 대기·발송중으로 남은 행과 오류·확인필요·알 수 없는 상태는 send가 todo", () => {
  const trio = [person("P1", "DA", "A실", "자동통과"), person("P2", "DA", "A실", "자동통과"), person("P3", "DA", "A실", "자동통과")];
  const review = reviewProgress(trio, 100, false);
  const links = linkReadiness(trio, { pdfKeys: null, explanationFields: null });
  const sendOf = (rows: OpsRecipient[], notice: OpsNotice) => checklist({ review, links, send: sendSummary(trio, rows), notices: [notice] }).find((i) => i.id === "send");
  const rows = (...status: string[]): OpsRecipient[] => status.map((s, i) => ({ key: `P${i + 1}`, status: s }));

  // 발송 중에는 대기가 남아 있는 것이 정상이다
  assert.equal(sendOf(rows("발송완료", "대기", "대기"), { status: "발송중" })?.state, "ok");
  assert.equal(sendOf(rows("발송완료", "발송중", "대기"), { status: "발송중" })?.state, "ok");
  // 끝난 뒤에는 남은 행이 문제다
  assert.equal(sendOf(rows("발송완료", "발송완료", "발송완료"), { status: "발송종료" })?.state, "ok");
  assert.equal(sendOf(rows("발송완료", "대기", "발송중"), { status: "발송종료" })?.detail, "대기로 남음 1 · 발송중으로 남음 1");
  assert.equal(sendOf(rows("발송완료", "대기", "발송완료"), { status: "중단" })?.state, "todo");
  // 제외는 담당자가 뺀 것이라 문제가 아니다
  assert.equal(sendOf(rows("발송완료", "발송완료", "제외"), { status: "발송종료" })?.state, "ok");
  // 오류·확인필요·기타는 언제나 문제
  assert.equal(sendOf(rows("발송완료", "오류", "확인필요"), { status: "발송중" })?.detail, "오류 1 · 확인필요 1");
  assert.equal(sendOf(rows("발송완료", "발송완료", "새상태"), { status: "발송중" })?.detail, "상태를 알 수 없음 1");
  // 목록에 없는 사람은 send가 아니라 recipients가 알린다
  assert.equal(sendOf(rows("발송완료", "발송완료"), { status: "발송종료" })?.state, "ok");
});

test("체크리스트: 안내 건이 여럿이면 안내 건마다 상태를 보이고, 겹치는 사람이 없으면 overlap이 ok", () => {
  const base = { review: reviewProgress(three, 100, false), links: linkReadiness(three, { pdfKeys: null, explanationFields: null }) };
  const send = sendSummary(three, [{ key: "P1", status: "대기", noticeCode: QA_CODE }, { key: "P2", status: "대기", noticeCode: QA_CODE }, { key: "P3", status: "발송완료", noticeCode: ALL_CODE }]);
  const items = checklist({ ...base, send, notices: [{ code: ALL_CODE, status: "발송종료" }, { code: QA_CODE, status: "예약됨" }], labelOf: labelOfCode });
  assert.deepEqual(items.map((i) => i.id), ["review", "hold", "pdf", "monito", "explanation", "recipients", "overlap", "notice", "send"]);
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(by.overlap.state, "ok");
  assert.equal(by.overlap.detail, "겹치는 사람 없음 (안내 건 2개)");
  assert.equal(by.notice.state, "ok");
  assert.equal(by.notice.detail, "안내 건 2개: 전체 회차 「발송종료」 · QA 분야 「예약됨」");
  // 진행 중인 안내 건의 대기는 정상이고, 끝난 안내 건에는 남은 행이 없다
  assert.equal(by.send.state, "ok");

  // 한 곳이라도 발송 단계에 맞지 않으면 todo. 이유는 그 안내 건 이름과 함께
  const notOk = checklist({ ...base, send, notices: [{ code: ALL_CODE, status: "발송종료" }, { code: QA_CODE, status: "작성중" }], labelOf: labelOfCode }).find((i) => i.id === "notice");
  assert.equal(notOk?.state, "todo");
  assert.equal(notOk?.detail, "안내 건 2개: 전체 회차 「발송종료」 · QA 분야 「작성중」 — QA 분야: 작성 중입니다. 데이터 검증 전입니다");

  // 이름 함수가 없으면 코드를, 코드가 없으면 그 사실을 보인다
  const plain = checklist({ ...base, send, notices: [{ code: ALL_CODE, status: "발송종료" }, { status: "예약됨" }] }).find((i) => i.id === "notice");
  assert.equal(plain?.detail, "안내 건 2개: CONTOSO-2026-1 「발송종료」 · (안내 코드 없음) 「예약됨」");
});

test("체크리스트: 한 사람이 안내 건 두 곳에 있으면 overlap이 todo, 대상자 목록을 읽지 못했으면 unknown", () => {
  const base = { review: reviewProgress(three, 100, false), links: linkReadiness(three, { pdfKeys: null, explanationFields: null }) };
  const send = sendSummary(three, [{ key: "P1", status: "발송완료", noticeCode: ALL_CODE }, { key: "P1", status: "대기", noticeCode: QA_CODE }, { key: "P2", status: "대기", noticeCode: QA_CODE }]);
  const notices = [{ code: ALL_CODE, status: "발송중" }, { code: QA_CODE, status: "검증완료" }];
  const todo = checklist({ ...base, send, notices, labelOf: labelOfCode }).find((i) => i.id === "overlap");
  assert.equal(todo?.state, "todo");
  assert.match(todo?.detail ?? "", /^1명이 안내 건 두 곳 이상에 있어 같은 결과를 두 번 받을 수 있습니다: P1\./);
  assert.match(todo?.detail ?? "", /「제외」/);
  assert.equal(checklist({ ...base, send: null, notices, labelOf: labelOfCode }).find((i) => i.id === "overlap")?.state, "unknown");
  // 결과안내 행을 읽지 못했어도 대상자 행에서 겹침이 보이면 알린다
  assert.equal(checklist({ ...base, send, notices: undefined }).find((i) => i.id === "overlap")?.state, "todo");
});

test("체크리스트: 안내 건이 하나뿐이고 겹치는 사람도 없으면 overlap 항목을 만들지 않는다 (코드가 붙은 행이어도)", () => {
  const base = { review: reviewProgress(three, 100, false), links: linkReadiness(three, { pdfKeys: null, explanationFields: null }) };
  const send = sendSummary(three, [{ key: "P1", status: "대기", noticeCode: ALL_CODE }]);
  assert.deepEqual(checklist({ ...base, send, notices: [{ code: ALL_CODE, status: "검증완료" }], labelOf: labelOfCode }).map((i) => i.id), IDS);
});

test("체크리스트: 끝난 안내 건에 남은 대기·발송중만 문제로 센다 (진행 중인 안내 건의 대기는 정상)", () => {
  const base = { review: reviewProgress(three, 100, false), links: linkReadiness(three, { pdfKeys: null, explanationFields: null }) };
  const send = sendSummary(three, [
    { key: "P1", status: "발송완료", noticeCode: ALL_CODE }, { key: "P2", status: "대기", noticeCode: ALL_CODE },
    { key: "P3", status: "대기", noticeCode: DA_CODE },
  ]);
  const sendOf = (daStatus: string) => checklist({ ...base, send, notices: [{ code: ALL_CODE, status: "발송종료" }, { code: DA_CODE, status: daStatus }], labelOf: labelOfCode }).find((i) => i.id === "send");
  assert.equal(sendOf("발송중")?.detail, "대기로 남음 1");
  assert.equal(sendOf("중단")?.detail, "대기로 남음 2");
});

test("문구 줄이기: 줄바꿈·연속 공백은 한 칸, 길면 …으로 자른다", () => {
  assert.equal(clipText("가  나\n다"), "가 나 다");
  assert.equal(clipText("  앞뒤 공백  "), "앞뒤 공백");
  assert.equal(clipText("가나다라마바사", 5), "가나다라…");
  assert.equal(clipText("가나다라마", 5), "가나다라마");
  assert.equal(clipText(""), "");
});

test("예약 시각 문구: UTC를 한국 시간으로, 비었으면 바로 발송, 읽을 수 없으면 원문과 함께 알린다", () => {
  assert.equal(scheduleText("2026-11-02T01:00:00Z"), "예약 시각 2026-11-02 10:00 KST");
  // 날짜를 넘기는 경우 (UTC 16:30 = 다음 날 KST 01:30)
  assert.equal(scheduleText("2026-12-31T16:30:00Z"), "예약 시각 2027-01-01 01:30 KST");
  assert.equal(scheduleText(undefined), "예약 시각 없음 (승인 직후 바로 발송)");
  assert.equal(scheduleText(""), "예약 시각 없음 (승인 직후 바로 발송)");
  assert.equal(scheduleText("내일 오전"), "예약 시각 내일 오전 (읽을 수 없는 값)");
  assert.equal(kstOrRaw("2026-11-02T01:05:00Z"), "2026-11-02 10:05 KST");
  assert.equal(kstOrRaw("모름"), "모름");
});

// ───── 목록 이름·선택지와 어긋나지 않는지 ─────

const schema = JSON.parse(readFileSync(new URL("../backend/notice_lists_schema.json", import.meta.url), "utf8")) as {
  lists: { title: string; fields: { name: string; choices?: string[] }[] }[];
};
const choicesOf = (listTitle: string, field: string) => schema.lists.find((l) => l.title === listTitle)?.fields.find((f) => f.name === field)?.choices;

test("발송 상태 낱말은 대상자 목록 SendStatus 선택지와 같다 (순서까지)", () => {
  assert.deepEqual([...SEND_STATES], choicesOf("[HR] Assessment Result Recipients", "SendStatus"));
});

test("결과안내 상태 설명은 NoticeStatus 선택지를 빠짐없이, 더 보태지 않고 다룬다", () => {
  const choices = choicesOf("[HR] Assessment Result Notice", "NoticeStatus");
  assert.ok(choices && choices.length > 0);
  assert.deepEqual(Object.keys(NOTICE_PHASES).sort(), [...choices].sort());
});

// ───── SharePoint 읽기 (가짜 http) ─────

type Req = Parameters<NoticeHttp>[0];
const fakeHttp = (...replies: (Record<string, unknown> | Error)[]) => {
  const calls: Req[] = [];
  const http: NoticeHttp = async (req) => {
    calls.push(req);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next ?? {};
  };
  return { http, calls };
};
const filterOf = (uri: string) => decodeURIComponent(/\$filter=([^&]*)/.exec(uri)?.[1] ?? "");

test("대상자 읽기: 이 회차의 발송 상태 열만 읽고, 한 번에 5000행까지 요청한다", async () => {
  const { http, calls } = fakeHttp({ value: [] });
  await readRecipientRows(http, "CONTOSO-2026-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.match(calls[0].uri, /getbytitle\('\[HR\] Assessment Result Recipients'\)\/items/);
  assert.match(calls[0].uri, /\$select=EmployeeId,SendStatus,SentAt,ErrorMessage,CheckResult,ResultPdfUrl,MonitoUrl,ExplanationUrl&/);
  assert.match(calls[0].uri, /\$top=5000&/);
  assert.equal(filterOf(calls[0].uri), "NoticeCode eq 'CONTOSO-2026-1'");
  assert.match(calls[0].headers.Accept, /odata=minimalmetadata/);
});

test("대상자 읽기: 작은따옴표는 두 개로 써서 필터가 깨지지 않게 한다", async () => {
  const { http, calls } = fakeHttp({ value: [] });
  await readRecipientRows(http, "CONTOSO-O'Brien");
  assert.equal(filterOf(calls[0].uri), "NoticeCode eq 'CONTOSO-O''Brien'");
});

test("대상자 읽기: 행을 발송 상태로 바꾸고 빈 값·null은 없는 값으로 둔다", async () => {
  const { http } = fakeHttp({ value: [
    { EmployeeId: "P1", SendStatus: "발송완료", SentAt: "2026-11-02T01:05:00Z", ErrorMessage: null },
    { EmployeeId: "P2", SendStatus: "오류", SentAt: null, ErrorMessage: "[전송] 실패" },
    { EmployeeId: "P3", SendStatus: null },
  ] });
  const r = await readRecipientRows(http, "CONTOSO-2026-1");
  assert.equal(r.truncated, false);
  // 읽은 행에는 요청한 안내 코드를 붙인다 (한 회차의 안내 건이 여럿일 때 어느 건의 행인지 알려면)
  assert.deepEqual(r.rows, [
    { key: "P1", status: "발송완료", sentAt: "2026-11-02T01:05:00Z", errorMessage: undefined, noticeCode: "CONTOSO-2026-1" },
    { key: "P2", status: "오류", sentAt: undefined, errorMessage: "[전송] 실패", noticeCode: "CONTOSO-2026-1" },
    { key: "P3", status: "", sentAt: undefined, errorMessage: undefined, noticeCode: "CONTOSO-2026-1" },
  ]);
});

test("대상자 읽기: 다음 쪽이 있다고 답하면 truncated로 알린다 (두 가지 표기 모두)", async () => {
  assert.equal((await readRecipientRows(fakeHttp({ value: [], "odata.nextLink": "https://example.com/next" }).http, "X")).truncated, true);
  assert.equal((await readRecipientRows(fakeHttp({ value: [], "@odata.nextLink": "https://example.com/next" }).http, "X")).truncated, true);
});

test("대상자 읽기: 오류는 삼키지 않고 그대로 던진다", async () => {
  const { http } = fakeHttp(new Error("SharePoint HTTP 500: {}"));
  await assert.rejects(readRecipientRows(http, "X"), /HTTP 500/);
});

test("대상자 읽기(회차 전체): 안내 코드마다 정확히 그 코드의 행만 읽어 합친다. 읽은 행에는 안내 코드가 붙는다", async () => {
  const { http, calls } = fakeHttp(
    { value: [{ EmployeeId: "P1", SendStatus: "발송완료" }] },
    { value: [{ EmployeeId: "P2", SendStatus: "대기" }, { EmployeeId: "P3", SendStatus: "오류", ErrorMessage: "반송: 주소 없음" }] },
  );
  const r = await readRoundRecipientRows(http, ["CONTOSO-2026-1", "CONTOSO-2026-1-QA"]);
  assert.deepEqual(calls.map((c) => filterOf(c.uri)), ["NoticeCode eq 'CONTOSO-2026-1'", "NoticeCode eq 'CONTOSO-2026-1-QA'"]);
  assert.deepEqual(r.rows.map((x) => [x.key, x.status, x.noticeCode]), [["P1", "발송완료", "CONTOSO-2026-1"], ["P2", "대기", "CONTOSO-2026-1-QA"], ["P3", "오류", "CONTOSO-2026-1-QA"]]);
  assert.equal(r.truncated, false);
});

test("대상자 읽기(회차 전체): 안내 코드가 없으면 요청하지 않고, 한 곳이라도 잘렸으면 truncated, 한 곳이라도 실패하면 던진다", async () => {
  const none = fakeHttp();
  assert.deepEqual(await readRoundRecipientRows(none.http, []), { rows: [], truncated: false });
  assert.equal(none.calls.length, 0);

  const cut = await readRoundRecipientRows(fakeHttp({ value: [] }, { value: [], "odata.nextLink": "https://example.com/next" }).http, ["A", "B"]);
  assert.equal(cut.truncated, true);

  const failing = fakeHttp({ value: [] }, new Error("SharePoint HTTP 500: {}"));
  await assert.rejects(readRoundRecipientRows(failing.http, ["A", "B"]), /HTTP 500/);
});

test("대상자 읽기(회차 전체): 안내 건이 많아도 4개씩 나눠 읽고 순서를 지킨다", async () => {
  const codes = Array.from({ length: 9 }, (_, i) => `CONTOSO-2026-1-X${i}`);
  let running = 0;
  let peak = 0;
  const seen: string[] = [];
  const http: NoticeHttp = async (req) => {
    running++; peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    running--;
    const code = /NoticeCode eq '([^']*)'/.exec(decodeURIComponent(req.uri))?.[1] ?? "";
    seen.push(code);
    return { value: [{ EmployeeId: `P-${code}`, SendStatus: "대기" }] };
  };
  const r = await readRoundRecipientRows(http, codes);
  assert.equal(seen.length, 9);
  assert.ok(peak <= 4, `동시에 ${peak}개를 읽었습니다`);
  assert.deepEqual(r.rows.map((x) => x.noticeCode), codes);
});

test("안내 건 읽기: 한 회차의 결과안내 행을 전부 읽는다. 전체 회차가 먼저, 분야는 표준 기술분야 순서", async () => {
  const hit = fakeHttp({ value: [
    { Id: 3, NoticeCode: "CONTOSO-2026-1-QA", NoticeStatus: "작성중", ScheduledAt: null },
    { Id: 1, NoticeCode: "CONTOSO-2026-1", NoticeStatus: "예약됨", ScheduledAt: "2026-11-03T01:00:00Z" },
    { Id: 2, NoticeCode: "CONTOSO-2026-1-SW_WEB", NoticeStatus: "검증완료", ScheduledAt: null },
  ] });
  const r = await readRoundNotices(hit.http, "CONTOSO-2026-1");
  assert.deepEqual(r.notices, [
    { code: "CONTOSO-2026-1", status: "예약됨", scheduledAt: "2026-11-03T01:00:00Z" },
    { code: "CONTOSO-2026-1-SW_WEB", status: "검증완료", scheduledAt: undefined },
    { code: "CONTOSO-2026-1-QA", status: "작성중", scheduledAt: undefined },
  ]);
  assert.equal(r.column, true);
  assert.equal(r.truncated, false);
  assert.equal(hit.calls.length, 1);
  assert.match(hit.calls[0].uri, /getbytitle\('\[HR\] Assessment Result Notice'\)\/items\?\$select=Id,NoticeCode,NoticeStatus,ScheduledAt&\$top=200&/);
  assert.equal(filterOf(hit.calls[0].uri), "NoticeCode eq 'CONTOSO-2026-1' or startswith(NoticeCode,'CONTOSO-2026-1-')");
});

test("안내 건 읽기: 다른 회차 코드(CONTOSO-2026-10)와 접미사 모양이 아닌 코드는 거르고, 같은 코드가 겹치면 첫 행만 본다. 표에 없는 접미사는 뒤에 둔다", async () => {
  const { http } = fakeHttp({ value: [
    { NoticeCode: "CONTOSO-2026-1-NEWFIELD", NoticeStatus: "작성중" },
    { NoticeCode: "CONTOSO-2026-1", NoticeStatus: "작성중" },
    { NoticeCode: "CONTOSO-2026-1", NoticeStatus: "발송종료" },
    { NoticeCode: "CONTOSO-2026-10", NoticeStatus: "작성중" },
    { NoticeCode: "CONTOSO-2026-1-sw web", NoticeStatus: "작성중" },
    { NoticeCode: "CONTOSO-2026-1-X-Y", NoticeStatus: "작성중" },
    { NoticeCode: "CONTOSO-2026-1-DS", NoticeStatus: "작성중" },
  ] });
  const r = await readRoundNotices(http, "CONTOSO-2026-1");
  assert.deepEqual(r.notices.map((n) => [n.code, n.status]), [["CONTOSO-2026-1", "작성중"], ["CONTOSO-2026-1-DS", "작성중"], ["CONTOSO-2026-1-NEWFIELD", "작성중"]]);
});

test("안내 건 읽기: 행이 없으면 빈 목록, 다음 쪽이 있다고 답하면 truncated", async () => {
  assert.deepEqual(await readRoundNotices(fakeHttp({ value: [] }).http, "CONTOSO-2026-1"), { notices: [], column: true, truncated: false });
  assert.equal((await readRoundNotices(fakeHttp({ value: [], "odata.nextLink": "https://example.com/next" }).http, "CONTOSO-2026-1")).truncated, true);
  assert.equal((await readRoundNotices(fakeHttp({ value: [], "@odata.nextLink": "https://example.com/next" }).http, "CONTOSO-2026-1")).truncated, true);
});

test("안내 건 읽기: 코드의 작은따옴표는 두 개로 써서 필터가 깨지지 않게 한다", async () => {
  const { http, calls } = fakeHttp({ value: [] });
  await readRoundNotices(http, "CONTOSO-O'Brien");
  assert.equal(filterOf(calls[0].uri), "NoticeCode eq 'CONTOSO-O''Brien' or startswith(NoticeCode,'CONTOSO-O''Brien-')");
});

test("안내 건 읽기: 예약 시각 열이 아직 없는 목록이면 열 없이 다시 읽고 column=false로 알린다", async () => {
  const { http, calls } = fakeHttp(new Error("SharePoint HTTP 400: The field or property 'ScheduledAt' does not exist."), { value: [{ Id: 1, NoticeCode: "CONTOSO-2026-1", NoticeStatus: "검증완료" }] });
  const r = await readRoundNotices(http, "CONTOSO-2026-1");
  assert.equal(r.column, false);
  assert.deepEqual(r.notices, [{ code: "CONTOSO-2026-1", status: "검증완료", scheduledAt: undefined }]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].uri, /\$select=Id,NoticeCode,NoticeStatus,ScheduledAt&/);
  assert.match(calls[1].uri, /\$select=Id,NoticeCode,NoticeStatus&/);
});

test("안내 건 읽기: 예약 시각 열과 관계없는 오류는 다시 읽지 않고 던진다", async () => {
  const { http, calls } = fakeHttp(new Error("SharePoint HTTP 500: {}"));
  await assert.rejects(readRoundNotices(http, "X"), /HTTP 500/);
  assert.equal(calls.length, 1);
});

test("대상자 읽기: 검증 결과와 링크 칸은 채워졌는지만 남기고, 응답에 없는 열은 읽지 않음으로 둔다", async () => {
  const { http } = fakeHttp({ value: [
    { EmployeeId: "P1", SendStatus: "발송완료", CheckResult: "OK", ResultPdfUrl: "https://example.invalid/a", MonitoUrl: "  ", ExplanationUrl: null },
    { EmployeeId: "P2", SendStatus: "대기" },
  ] });
  const r = await readRecipientRows(http, "CONTOSO-2026-1");
  assert.equal(r.rows[0].check, "OK");
  assert.equal(r.rows[0].hasPdfLink, true);
  assert.equal(r.rows[0].hasMonitoLink, false);
  assert.equal(r.rows[0].hasExplanationLink, false);
  assert.equal(JSON.stringify(r.rows).includes("example.invalid"), false);
  assert.equal(r.rows[1].check, undefined);
  assert.equal(r.rows[1].hasPdfLink, undefined);
});

// ───── 기술분야 · 조직별 발송 · 링크 · PDF 묶음, 담당자 검토 체크리스트 ─────

const flags = (pdf: boolean, monito: boolean, explanation: boolean) => ({ hasPdfLink: pdf, hasMonitoLink: monito, hasExplanationLink: explanation });
const detailed: OpsRecipient[] = [
  { key: "P1", status: "발송완료", sentAt: "2026-11-02T01:05:00Z", check: "OK", ...flags(true, true, true) },
  { key: "P2", status: "발송완료", sentAt: "2026-11-02T01:20:00Z", check: "OK", ...flags(true, true, true) },
  { key: "P3", status: "오류", errorMessage: "반송: 주소 없음", check: "OK", ...flags(false, false, true) },
  { key: "P4", status: "확인필요", errorMessage: "[전송] 응답 없음", check: "수신자 주소 오류", ...flags(true, true, true) },
  { key: "P5", status: "대기", check: "", ...flags(true, true, true) },
];
const groupInput = { people, recipients: detailed, pdfKeys: new Set(["P1", "P2"]), explanationFields: new Set(["SW(WEB)", "DA"]) };

test("분야별 묶음: 발송 성공 · 반송 · 실패 · 아직 안 나감과 PDF · 링크 수를 센다", () => {
  const rows = groupOverview(groupInput, "field", FIELD_ORDER);
  assert.deepEqual(rows.map((r) => r.group), FIELD_ORDER);
  assert.deepEqual(rows[0], { group: "SW(WEB)", total: 3, sent: 2, bounce: 1, failed: 0, pending: 0, notSent: 0, pdfSaved: 2, monito: 2, explanation: 3, mailLinks: 2 });
  assert.deepEqual(rows[1], { group: "AI(언어)", total: 2, sent: 0, bounce: 0, failed: 1, pending: 1, notSent: 0, pdfSaved: 0, monito: 2, explanation: 0, mailLinks: 2 });
  assert.deepEqual(rows[2], { group: "DA", total: 1, sent: 0, bounce: 0, failed: 0, pending: 0, notSent: 1, pdfSaved: 0, monito: 1, explanation: 1, mailLinks: 0 });
  assert.deepEqual(totalOfGroups(rows), { group: "합계", total: 6, sent: 2, bounce: 1, failed: 1, pending: 1, notSent: 1, pdfSaved: 2, monito: 5, explanation: 4, mailLinks: 4 });
});

test("조직별 묶음: 소속이 비면 (미기재) 한 묶음으로 센다", () => {
  const rows = groupOverview(groupInput, "dept");
  assert.equal(rows.length, 4);
  assert.equal(rows.reduce((a, r) => a + r.total, 0), 6);
  const blank = rows.find((r) => r.group.includes("미기재"));
  assert.equal(blank?.total, 1);
  assert.equal(blank?.pending, 1);
});

test("묶음: 읽지 못한 항목은 0이 아니라 null이고 합계도 null이다 (확인 불가)", () => {
  const rows = groupOverview({ people, recipients: null, pdfKeys: null, explanationFields: null }, "field", FIELD_ORDER);
  assert.ok(rows.every((r) => r.pdfSaved === null && r.explanation === null && r.mailLinks === null));
  const total = totalOfGroups(rows);
  assert.equal(total.pdfSaved, null);
  assert.equal(total.explanation, null);
  assert.equal(total.mailLinks, null);
  assert.equal(total.total, 6);
  // 링크 칸을 읽지 않은 행(구버전 읽기)도 메일 링크 칸 수는 null
  const noFlags = groupOverview({ ...groupInput, recipients: recipients }, "field", FIELD_ORDER);
  assert.ok(noFlags.every((r) => r.mailLinks === null));
});

test("묶음: 대상자 행이 하나도 없으면 읽은 것이고 전원 안 나감이다", () => {
  const rows = groupOverview({ ...groupInput, recipients: [] }, "field", FIELD_ORDER);
  assert.ok(rows.every((r) => r.mailLinks === 0 && r.notSent === r.total));
});

test("발송 요약: 링크 칸을 읽은 행이 있으면 검증 결과 · 링크 칸 현황(detail)이 생기고, 없으면 null", () => {
  assert.equal(sendSummary(people, recipients).detail, null);
  const d = sendSummary(people, detailed).detail;
  assert.deepEqual(d, { rows: 5, checkOk: 3, checkPending: 1, checkProblem: 1, reasons: ["수신자 주소 오류"], missingPdf: 1, missingMonito: 1, missingExplanation: 0 });
});

const reviewerInput = (over: Partial<Parameters<typeof reviewerChecklist>[0]> = {}) => ({
  review: reviewProgress(people, 100, false),
  links: linkReadiness(people, { pdfKeys: new Set(["P1", "P2"]), explanationFields: new Set(["SW(WEB)", "DA"]) }),
  send: sendSummary(people, detailed), notices: [{ status: "검증완료" }], ...over,
});

test("검토 체크리스트: run을 넘기지 않으면 처리 실행 항목이 없고, 검증 · 메일 링크 칸 항목이 recipients 뒤에 들어간다", () => {
  const ids = reviewerChecklist(reviewerInput()).map((i) => i.id);
  assert.deepEqual(ids, ["review", "hold", "pdf", "monito", "explanation", "recipients", "check", "mailLinks", "notice", "send"]);
});

test("검토 체크리스트: 처리 실행 상태별 판정", () => {
  const state = (run: { status: string; error: string } | null) => reviewerChecklist(reviewerInput({ run }))[0];
  assert.equal(state({ status: "AwaitingReview", error: "" }).id, "run");
  assert.equal(state({ status: "AwaitingReview", error: "" }).state, "ok");
  assert.equal(state({ status: "Completed", error: "" }).state, "ok");
  for (const s of ["Uploaded", "Queued", "Running", "CancelRequested", "Failed", "Cancelled"]) assert.equal(state({ status: s, error: "" }).state, "todo", s);
  assert.equal(state({ status: "Failed", error: "[AI] 시간 초과" }).detail.includes("시간 초과"), true);
  assert.equal(state({ status: "Weird", error: "" }).state, "unknown");
  assert.equal(state(null).state, "unknown");
});

test("검토 체크리스트: 검증 오류 · 검증 전 · 빈 링크 칸은 todo이고 사유를 적는다", () => {
  const by = Object.fromEntries(reviewerChecklist(reviewerInput()).map((i) => [i.id, i]));
  assert.equal(by.check.state, "todo");
  assert.match(by.check.detail, /1명에 검증 오류/);
  assert.match(by.check.detail, /수신자 주소 오류/);
  assert.match(by.check.detail, /1명은 아직 검증 전/);
  assert.equal(by.mailLinks.state, "todo");
  assert.match(by.mailLinks.detail, /결과지 1명/);
  assert.match(by.mailLinks.detail, /정오답 1명/);
});

test("검토 체크리스트: 전부 OK · 링크 칸 모두 채워졌으면 ok", () => {
  const done = [person("P1", "DA", "A실", "자동통과"), person("P2", "DA", "A실", "검수완료")];
  const rows: OpsRecipient[] = done.map((p) => ({ key: p.id, status: "발송완료", sentAt: "2026-11-02T01:00:00Z", check: "OK", ...flags(true, true, true) }));
  const items = reviewerChecklist({ review: reviewProgress(done, 100, false), links: linkReadiness(done, { pdfKeys: new Set(["P1", "P2"]), explanationFields: new Set(["DA"]) }), send: sendSummary(done, rows), notices: [{ status: "발송종료" }], run: { status: "Completed", error: "" } });
  assert.ok(items.every((i) => i.state === "ok"), JSON.stringify(items));
  assert.equal(items.find((i) => i.id === "check")?.detail, "2/2명 모두 OK");
});

test("검토 체크리스트: 읽지 못했으면 통과로 치지 않고 unknown이다", () => {
  const items = reviewerChecklist(reviewerInput({ send: null, notices: undefined }));
  const by = Object.fromEntries(items.map((i) => [i.id, i.state]));
  assert.equal(by.check, "unknown");
  assert.equal(by.mailLinks, "unknown");
  // 링크 칸 열이 없는 구버전 읽기도 모름
  const noDetail = Object.fromEntries(reviewerChecklist(reviewerInput({ send: sendSummary(people, recipients) })).map((i) => [i.id, i.state]));
  assert.equal(noDetail.check, "unknown");
  assert.equal(reviewerChecklist({ ...reviewerInput(), review: reviewProgress([], 100, false), links: linkReadiness([], { pdfKeys: null, explanationFields: null }), send: null, notices: undefined }).length, 0);
});

test("검토 체크리스트 요약: 할 일 · 확인됨 · 모름 개수", () => {
  const items = reviewerChecklist(reviewerInput({ run: { status: "AwaitingReview", error: "" } }));
  const s = summarizeChecklist(items);
  assert.equal(s.todo + s.ok + s.unknown, items.length);
  assert.ok(s.todo >= 2);
});
