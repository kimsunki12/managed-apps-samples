import { test } from "node:test";
import assert from "node:assert/strict";
import { boardRow, boardRows, boardSummary, reviewLeftOf, BOARD_STEPS } from "../src/domain/statusBoard.ts";
import { screenSource } from "./appSource.mjs";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = (extra: Partial<BatchRound> = {}): BatchRound => ({ id: "2099-1-PM", year: 2099, round: 1, examDate: "", status: "Review", totalCandidates: 0, activeRunId: "R1", ...extra });
const person = (id: string, aiStatus: "초안" | "검수완료" = "초안") => ({ id, aiStatus }) as unknown as CandidateRecord;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (status: string, extra: Record<string, unknown> = {}): any => ({ runId: "R1", status, error: "", manifest: [], step: 0, createdAt: "", ...extra });
const member = { key: "2099-1-PM", label: "PM", status: "Review" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snap = (extra: Record<string, unknown> = {}): any => ({ batch: batch(), run: run("AwaitingReview"), candidates: [person("a"), person("b", "검수완료"), person("c")], logs: [], diagnosticVersions: { c: "auto-1" }, ...extra });

test("검수 대기: 자동 통과와 검수 완료를 뺀 사람 수를 보이고 검수로 이어 준다", () => {
  assert.equal(reviewLeftOf(snap()), 1);
  const row = boardRow(member, snap(), undefined, member.key);
  assert.equal(row.state, "review");
  assert.equal(row.badge, "검수 대기 1명");
  assert.equal(row.action?.kind, "review");
  assert.equal(BOARD_STEPS[row.step], "검수");
});

test("남은 검수가 0명이어도 회차 확정 전이면 메일로 보내지 않고 「검수 완료 처리」로 이어 준다", () => {
  const row = boardRow(member, snap({ candidates: [person("a", "검수완료")] }), undefined, member.key);
  assert.equal(row.state, "confirm");
  assert.equal(row.badge, "회차 확정 전");
  assert.equal(row.action?.kind, "review");
  assert.equal(BOARD_STEPS[row.step], "검수");
  assert.match(row.detail, /자동 통과 0명 · 검수 확정 1명 · 남은 검수 0명/);
  assert.match(row.detail, /「검수 완료 처리」/);
  assert.doesNotMatch(row.detail, /모두 검수가 끝났습니다/);
});

test("자동 통과만 있는 분야(CDX smoke): 검수 끝으로 세지 않고 자동 통과 · 검수 확정 · 남은 검수를 나눠 보인다", () => {
  const ids = Array.from({ length: 94 }, (_, i) => `p${i}`);
  const all = snap({ candidates: ids.map((id) => person(id)), diagnosticVersions: Object.fromEntries(ids.map((id) => [id, "auto-1"])) });
  assert.equal(reviewLeftOf(all), 0);
  const row = boardRow(member, all, undefined, member.key);
  assert.equal(row.state, "confirm");
  assert.notEqual(row.action?.kind, "mail", "회차 확정 전에는 메일 발송으로 안내하지 않는다");
  assert.match(row.detail, /자동 통과 94명 · 검수 확정 0명 · 남은 검수 0명/);
  assert.doesNotMatch(`${row.badge} ${row.detail}`, /검수 끝|모두 검수가 끝났/);
});

test("회차가 확정되면 메일 발송으로 이어 주고, 발송 결과는 추측하지 않는다", () => {
  const row = boardRow(member, snap({ batch: batch({ status: "Confirmed" }), run: run("Completed"), candidates: [person("a", "검수완료"), person("c")] }), undefined, member.key);
  assert.equal(row.state, "reviewed");
  assert.equal(row.badge, "회차 확정됨");
  assert.equal(row.action?.kind, "mail");
  assert.equal(BOARD_STEPS[row.step], "메일");
  assert.equal(row.done, false);
  assert.match(row.detail, /자동 통과 1명 · 검수 확정 1명 · 남은 검수 0명/);
  assert.match(row.detail, /「메일 발송」에서 봅니다/);
});

test("처리 중 · 멈춤 · 실패 · 취소는 단계에 멈춘 곳과 다음 행동을 보인다", () => {
  const busy = boardRow(member, snap({ run: run("Running", { runId: "R2" }), batch: batch({ status: "Processing" }) }), undefined, member.key);
  assert.equal(busy.state, "busy");
  assert.equal(busy.action?.kind, "progress");
  assert.match(busy.detail, /이전 결과 3명은 그대로/);

  const stuck = boardRow(member, snap({ run: run("Running", { runId: "R2", error: "[CHUNK_RETRIES_EXHAUSTED] 구간 2" }) }), undefined, member.key);
  assert.equal(stuck.state, "stuck");
  assert.equal(stuck.blocked, true);

  const failed = boardRow(member, snap({ run: run("Failed", { runId: "R2", error: "UNMATCHED_EMPLOYEE_EMAIL" }) }), undefined, member.key);
  assert.equal(failed.state, "failed");
  assert.equal(failed.action?.kind, "upload");
  assert.ok(failed.failure, "실패 이유를 쉬운 말로 붙인다");
  assert.equal(failed.blocked, true);

  const cancelled = boardRow(member, snap({ run: run("Cancelled", { runId: "R2" }) }), undefined, member.key);
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.action?.kind, "upload");
});

test("결과가 없는 분야는 자료 올리기로, 읽지 못한 분야는 추측 없이 「읽지 못함」으로 둔다", () => {
  const empty = boardRow(member, snap({ batch: batch({ activeRunId: undefined, status: "Empty" }), run: null, candidates: [] }), undefined, member.key);
  assert.equal(empty.state, "empty");
  assert.equal(empty.action?.kind, "upload");
  const unread = boardRow(member, undefined, "권한 없음", member.key);
  assert.equal(unread.state, "unreadable");
  assert.equal(unread.people, null);
  assert.equal(unread.action?.kind, "refresh");
  const loading = boardRow(member, undefined, undefined, "다른-분야");
  assert.equal(loading.state, "loading");
  assert.equal(loading.active, false);
  assert.equal(boardRow({ ...member, status: "Processing" }, undefined, undefined, member.key).state, "busy");
});

test("요약: 분야 순서를 지키고 처리 끝 · 검수 남은 사람 · 문제 분야를 센다", () => {
  const members = [member, { key: "2099-1-AA", label: "AA", status: "Failed" }, { key: "2099-1-SW", label: "SW", status: "Review" }];
  const rows = boardRows({ members, snaps: { [member.key]: snap() }, failures: { "2099-1-AA": "읽기 실패" }, activeKey: member.key });
  assert.deepEqual(rows.map(r => r.label), ["PM", "AA", "SW"]);
  assert.deepEqual(boardSummary(rows), { fields: 3, processed: 1, reviewLeft: 1, counting: 0, problems: 1, busy: 0 });
  const confirmRows = boardRows({ members: [member], snaps: { [member.key]: snap({ candidates: [person("a", "검수완료")] }) }, failures: {}, activeKey: member.key });
  assert.equal(boardSummary(confirmRows).processed, 1, "회차 확정 전도 처리는 끝난 분야로 센다");
});

test("세 화면이 같은 셈을 쓴다: 처리 현황 · 검수 · 메일 발송", () => {
  assert.match(screenSource("StatusScreen"), /tallyOf\(candidates\.map\(statusOf\)\)/);
  const review = screenSource("ReviewScreen");
  assert.match(review, /tallyText\(tally\)/);
  assert.match(review, /!roundConfirmed && <MessageBar intent="warning"/);
  assert.match(review, /onClick=\{askConfirmAll\}>검수 완료 처리</);
  assert.match(screenSource("MailScreen"), /roundConfirmed: preview \|\| !activeBatch \? undefined : isRoundConfirmed\(activeBatch\.status\)/);
});

test("처리 현황 화면은 분야별 표 · 다음 할 일 버튼 · 진행 자세히를 그리고, 기술 정보와 결과 자료는 접어 둔다", () => {
  const screen = screenSource("StatusScreen");
  assert.match(screen, /boardRows\(\{ members, snaps, failures: groupFailures, activeKey: batchId, summaries: roundSummary\.summaries, summaryFailures: roundSummary\.failures \}\)/);
  assert.match(screen, /className="status-board"/);
  assert.match(screen, /onClick=\{\(\) => act\(row\)\}/);
  assert.match(screen, /<details className="panel-card tech-details">/);
  assert.match(screen, /<details className="panel-card ops-aggregate">/);
  assert.doesNotMatch(screen, /파일 지문|서버 로그|정합성 검증/, "개발자 말은 쓰지 않는다");
});

test("읽지 못한 분야: SharePoint 원문 대신 쉬운 말을 보이고, 원문은 짧게 줄여 「자세히」에만 둔다", () => {
  const raw = 'SharePoint HTTP: {"status":404,"message":"{\\"odata.error\\":{\\"message\\":{\\"value\\":\\"The file /sites/X/CONTOSO/2099-1-PM/02af2cfa-0000/diagnostics.json does not exist.\\"}}}"}';
  const missing = boardRow(member, undefined, raw, member.key);
  assert.equal(missing.state, "unreadable");
  assert.match(missing.detail, /처리 결과 파일을 찾을 수 없습니다/);
  assert.doesNotMatch(missing.detail, /SharePoint|HTTP|odata|\/sites\//);
  assert.equal(missing.technical, "HTTP 404 · diagnostics.json");
  assert.equal(missing.action?.kind, "upload", "결과 파일이 없으면 다시 읽어도 같으니 자료 다시 올리기로 이어 준다");

  const cases: [string, RegExp][] = [
    ["SharePoint HTTP 403: {}", /권한이 없습니다/],
    ["SharePoint HTTP 401: {}", /권한이 없습니다/],
    ["SharePoint HTTP 429: {}", /잠시 바빠/],
    ["SharePoint HTTP 503: {}", /잠시 바빠/],
    ["알 수 없는 오류 ".repeat(20), /읽지 못했습니다\. 「다시 읽기」/],
  ];
  for (const [text, expected] of cases) {
    const row = boardRow(member, undefined, text, member.key);
    assert.match(row.detail, expected, text);
    assert.doesNotMatch(row.detail, /SharePoint HTTP|\{/, text);
    assert.equal(row.action?.kind, "refresh", text);
    assert.ok((row.technical ?? "").length <= 101, "원문은 짧게 줄인다");
  }
  assert.equal(boardRow(member, undefined, "SharePoint HTTP 503: {}", member.key).technical, "HTTP 503");
});

test("화면: 읽지 못한 원문은 본문이 아니라 접힌 「자세히」와 title에만 둔다", () => {
  const status = screenSource("StatusScreen");
  assert.match(status, /row\.technical && <details className="sb-tech"><summary>자세히<\/summary>/);
  const app = screenSource("App");
  assert.doesNotMatch(app, /분야를 읽지 못했습니다: \{groupFailures/);
  assert.match(app, /explainReadFailure\(groupFailures\[m\.key\]\)\.text/);
});

test("요약(처리 현황의 가벼운 읽기): 지금 분야는 전체 조회를 먼저 쓰고, 다른 분야는 요약 · 요약 실패를 오래된 전체 조회보다 먼저 쓴다", () => {
  const other = { key: "2099-1-SW", label: "SW", status: "Review" };
  const summary = { batch: batch({ id: other.key }), run: run("AwaitingReview"), logs: [], people: 7, tally: { total: 7, auto: 5, confirmed: 0, left: 2, unsaved: 0 } };
  const rows = boardRows({ members: [member, other], snaps: { [member.key]: snap(), [other.key]: snap() }, failures: {}, activeKey: member.key,
    summaries: { [member.key]: { ...summary, batch: batch(), tally: null }, [other.key]: summary }, summaryFailures: {} });
  assert.equal(rows[0].state, "review", "지금 분야는 5초마다 읽는 전체 조회");
  assert.equal(rows[0].badge, "검수 대기 1명");
  assert.equal(rows[1].badge, "검수 대기 2명");
  assert.equal(rows[1].people, 7);
  const failed = boardRows({ members: [member, other], snaps: { [other.key]: snap() }, failures: {}, activeKey: member.key, summaries: { [other.key]: summary }, summaryFailures: { [other.key]: "SharePoint HTTP: 500" } });
  assert.equal(failed[1].state, "unreadable");
  const counting = boardRows({ members: [other], snaps: {}, failures: {}, activeKey: "", summaries: { [other.key]: { ...summary, tally: null } } });
  assert.equal(counting[0].state, "counting");
  assert.equal(counting[0].reviewLeft, 0);
  assert.equal(counting[0].action, null, "숫자를 세기 전에는 검수 · 메일로 이어 주지 않는다");
  assert.doesNotMatch(counting[0].detail, /\d+명/);
  const s = boardSummary(counting);
  assert.equal(s.counting, 1);
  assert.equal(s.processed, 1);
});