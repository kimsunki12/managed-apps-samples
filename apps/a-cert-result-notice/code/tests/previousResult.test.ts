import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIRMED_BATCH_STATUS, CONFIRMED_RUN_STATUS, PREVIOUS_RESULT_FROM_YEAR, emailKey, isConfirmed, withPreviousYear } from "../src/domain/previousResult.ts";
import type { PreviousBatchResults } from "../src/domain/previousResult.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const candidate = (email: string, yearlyTrend: CandidateRecord["yearlyTrend"], extra: Record<string, unknown> = {}) => ({
  id: `P-${email}`, name: "가", email, rank: "Specialist", track: "AA (애플리케이션 아키텍트)", mainExamRaw: 80, vibeConverted: 0,
  certificates: [], yearlyTrend, aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [], ...extra,
}) as unknown as CandidateRecord;
const prev = (year: number, round: number, ...results: [string, number, "Expert" | "Advanced" | "Basic" | "무등급"][]): PreviousBatchResults =>
  ({ year, round, results: results.map(([email, score, grade]) => ({ email, score, grade })) });
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

test("2027년 이후: History에 직전 등급이 없으면 직전년도 확정 회차에서 이메일로 찾아 yearlyTrend에 같은 모양으로 넣는다 (올해 항목 앞)", () => {
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }])];
  const [out] = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.net", 91.2, "Expert"])]);
  assert.deepEqual(clone(out.yearlyTrend), [{ year: 2026, score: 91.2, grade: "Expert" }, { year: 2027, score: 80, grade: "Advanced" }]);
  assert.deepEqual(Object.keys(out.yearlyTrend[0]).sort(), ["grade", "score", "year"]);
});

test("직전년도 확정 회차가 없으면 아무것도 바뀌지 않는다 (같은 배열 참조)", () => {
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }])];
  assert.equal(withPreviousYear(input, 2027, []), input);
  assert.equal(withPreviousYear(input, 2027, [prev(2026, 1)]), input);
});

test("직전년도 결과에 없는 응시자는 그대로다 (같은 객체 참조)", () => {
  const a = candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }]);
  const b = candidate("b@contoso.net", [{ year: 2027, score: 70, grade: "Basic" }]);
  const out = withPreviousYear([a, b], 2027, [prev(2026, 1, ["a@contoso.net", 91, "Expert"])]);
  assert.notEqual(out[0], a);
  assert.equal(out[1], b);
  assert.equal(withPreviousYear([b], 2027, [prev(2026, 1, ["a@contoso.net", 91, "Expert"])])[0], b);
});

test("History에 직전년도 항목이 이미 있으면 History가 이긴다 (같은 객체 참조, 직전년도 결과로 덮지 않는다)", () => {
  const withHistory = candidate("a@contoso.net", [{ year: 2026, score: 61, grade: "Basic" }, { year: 2027, score: 80, grade: "Advanced" }]);
  const input = [withHistory];
  const out = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.net", 99, "Expert"])]);
  assert.equal(out, input);
  assert.equal(out[0], withHistory);
  assert.deepEqual(clone(out[0].yearlyTrend[0]), { year: 2026, score: 61, grade: "Basic" });
});

test("2026년 이하 회차는 직전년도 결과가 있어도 바뀌지 않는다 (2026은 인사기본사항 「25년 등급」만 쓴다)", () => {
  assert.equal(PREVIOUS_RESULT_FROM_YEAR, 2027);
  const input = [candidate("a@contoso.net", [{ year: 2026, score: 80, grade: "Advanced" }])];
  assert.equal(withPreviousYear(input, 2026, [prev(2025, 1, ["a@contoso.net", 91, "Expert"])]), input);
  assert.equal(withPreviousYear(input, 2025, [prev(2024, 1, ["a@contoso.net", 91, "Expert"])]), input);
  assert.deepEqual(clone(input[0].yearlyTrend), [{ year: 2026, score: 80, grade: "Advanced" }]);
});

test("직전년도 1·2회차에 모두 있으면 나중 회차를 쓴다 (배열 순서와 무관)", () => {
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }])];
  const first = prev(2026, 1, ["a@contoso.net", 70, "Basic"]);
  const second = prev(2026, 2, ["a@contoso.net", 85, "Advanced"]);
  for (const order of [[first, second], [second, first]]) {
    assert.deepEqual(clone(withPreviousYear(input, 2027, order)[0].yearlyTrend[0]), { year: 2026, score: 85, grade: "Advanced" });
  }
});

test("나중 회차에 없는 사람은 이른 회차 결과를 쓴다", () => {
  const input = [candidate("c@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }])];
  const [out] = withPreviousYear(input, 2027, [prev(2026, 1, ["c@contoso.net", 70, "Basic"]), prev(2026, 2, ["z@contoso.net", 85, "Advanced"])]);
  assert.deepEqual(clone(out.yearlyTrend[0]), { year: 2026, score: 70, grade: "Basic" });
});

test("이메일은 처리와 같게 공백을 모두 지우고 소문자로 맞춰 비교한다", () => {
  assert.equal(emailKey("  Kim.Test@Contoso.net \t"), "kim.test@contoso.net");
  assert.equal(emailKey("kim. test@contoso .net"), "kim.test@contoso.net");
  const input = [candidate(" A@Contoso.net ", [{ year: 2027, score: 80, grade: "Advanced" }])];
  const [out] = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.NET", 91, "Expert"])]);
  assert.equal(out.yearlyTrend.length, 2);
  assert.equal(out.email, " A@Contoso.net ");
});

test("빈 이메일끼리는 같은 사람으로 보지 않는다", () => {
  const input = [candidate("", [{ year: 2027, score: 80, grade: "Advanced" }])];
  assert.equal(withPreviousYear(input, 2027, [prev(2026, 1, ["", 91, "Expert"])]), input);
});

test("직전년도(회차 연도 - 1)가 아닌 회차는 쓰지 않는다 (2년 전·미래·같은 해)", () => {
  const input = [candidate("a@contoso.net", [{ year: 2028, score: 80, grade: "Advanced" }])];
  assert.equal(withPreviousYear(input, 2028, [prev(2026, 1, ["a@contoso.net", 91, "Expert"])]), input);
  assert.equal(withPreviousYear(input, 2028, [prev(2028, 1, ["a@contoso.net", 91, "Expert"]), prev(2029, 1, ["a@contoso.net", 91, "Expert"])]), input);
  const [out] = withPreviousYear(input, 2028, [prev(2026, 1, ["a@contoso.net", 50, "Basic"]), prev(2027, 2, ["a@contoso.net", 91, "Expert"])]);
  assert.deepEqual(clone(out.yearlyTrend), [{ year: 2027, score: 91, grade: "Expert" }, { year: 2028, score: 80, grade: "Advanced" }]);
});

test("분야가 달라도 이메일로 찾는다 (직무분야는 비교하지 않는다는 가정)", () => {
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }], { track: "DA (데이터 분석가)" })];
  const [out] = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.net", 91, "Expert"])]);
  assert.equal(out.yearlyTrend[0].grade, "Expert");
});

test("더 오래된 History 항목 사이에서도 연도 순서를 지킨다", () => {
  const input = [candidate("a@contoso.net", [{ year: 2025, score: 55, grade: "무등급" }, { year: 2027, score: 80, grade: "Advanced" }])];
  const [out] = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.net", 91, "Expert"])]);
  assert.deepEqual(out.yearlyTrend.map(t => t.year), [2025, 2026, 2027]);
});

test("입력 응시자·직전년도 결과를 바꾸지 않고, 보탠 항목은 결과와 같은 객체를 공유하지 않는다", () => {
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 80, grade: "Advanced" }])];
  const before = clone(input);
  const previous = [prev(2026, 1, ["a@contoso.net", 91, "Expert"])];
  const previousBefore = clone(previous);
  const [out] = withPreviousYear(input, 2027, previous);
  assert.deepEqual(clone(input), before);
  assert.deepEqual(clone(previous), previousBefore);
  out.yearlyTrend[0].score = 0;
  assert.equal(previous[0].results[0].score, 91);
  assert.equal(withPreviousYear(input, 2027, previous)[0].yearlyTrend[0].score, 91);
});

test("「확정」은 회차 Confirmed + 공개 실행 Completed 둘 다일 때만이다", () => {
  assert.equal(CONFIRMED_BATCH_STATUS, "Confirmed");
  assert.equal(CONFIRMED_RUN_STATUS, "Completed");
  assert.equal(isConfirmed("Confirmed", "Completed"), true);
  for (const [batch, run] of [["Review", "AwaitingReview"], ["Confirmed", "AwaitingReview"], ["Review", "Completed"], ["Processing", "Running"],
    ["Empty", "Uploaded"], ["Cancelled", "Cancelled"], ["Confirmed", "Failed"]]) assert.equal(isConfirmed(batch, run), false, `${batch}/${run}`);
});

test("채워진 직전년도 항목이 결과지 모델의 추이·역량평가 반영 연도에 그대로 나타난다", () => {
  const batch = { year: 2027, round: 1, examDate: "2027.10.16" } as BatchRound;
  const input = [candidate("a@contoso.net", [{ year: 2027, score: 64, grade: "Basic" }])];
  const [filled] = withPreviousYear(input, 2027, [prev(2026, 1, ["a@contoso.net", 91.2, "Expert"])]);
  const model = buildReportModel(reportInputFromCandidate(filled, batch));
  assert.deepEqual(model.trend.map(t => [t.year, t.scoreText, t.grade]), [[2026, "91.2", "Expert"], [2027, model.trend[1].scoreText, model.grade]]);
  assert.deepEqual({ ...model.reflected }, { year: 2026, grade: "Expert" });
  const plain = buildReportModel(reportInputFromCandidate(input[0], batch));
  assert.equal(plain.trend.length, 1);
  assert.deepEqual({ ...plain.reflected }, { year: 2027, grade: plain.grade });
});

test("화면은 전년도 조회 경고를 숨기지 않고 보여 준다 (결과지 PDF가 막혀 있다는 안내와 함께)", () => {
  const app = appSource();
  assert.match(app, /const previousWarnings = Array\.from\(new Set\(shownSnaps\.flatMap\(s => s\.previousYearWarnings \?\? \[\]\)\)\)/);
  assert.match(app, /previousWarnings\.map\(/);
  assert.match(app, /결과지 PDF 만들기를 막았습니다/);
});
