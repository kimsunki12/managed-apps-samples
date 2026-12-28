// 결과 대시보드 연도 단위 자료(ⓐ): 기준 회차 = 연도(A50). 그해 모든 분야 · 차수 회차를 합치고, 직전 연도 · 연도별 추이를 위해 기준 연도 이하를 모두 읽는다.
// 과거 연도도 같은 길(DashData.years)로 들어온다. 모든 이름 · 이메일 · 사번은 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import type { MemberRow } from "../src/domain/dashboard/contract.ts";
import { buildDashData, buildYearRows, memberKey, normalizeEmpNo, samePerson, type YearTaker } from "../src/domain/dashboard/memberRows.ts";
import { personIndex, yearView } from "../src/domain/dashboard/years.ts";
import {
  batchSig, dashBatchesUpTo, dashYearOptions, defaultDashYear, hasResult, openBatchNotes, runLimited, sourceLabelOf,
} from "../src/domain/dashboard/yearSources.ts";

const batch = (year: number, round: number, field: string, o: Partial<BatchRound> = {}) => ({
  id: `${year}-${round}-${field}`, year, round, field, examDate: `${year}.10.17`, status: "Confirmed", activeRunId: `run-${year}-${round}-${field}`, ...o,
}) as unknown as BatchRound;

const BATCHES: BatchRound[] = [
  batch(2026, 2, "SW", { status: "Reviewing" }),
  batch(2026, 1, "PM"),
  batch(2026, 1, "DS"),
  batch(2026, 3, "AI", { activeRunId: null }), // 아직 결과 없음
  batch(2025, 1, "PM"),
  batch(2025, 2, "SW"),
  batch(2024, 1, "PM", { status: "Draft" }),
  batch(2027, 1, "PM", { activeRunId: null }),
];

test("연도 선택: 결과가 있는 연도만 최신순으로 보이고, 처음 연도는 고른 회차 연도 → 가장 최근 → 올해", () => {
  assert.deepEqual(dashYearOptions(BATCHES), [2026, 2025, 2024]);
  assert.equal(hasResult(BATCHES[3]), false);
  assert.equal(defaultDashYear(BATCHES, 2025), 2025);
  assert.equal(defaultDashYear(BATCHES, 2027), 2026, "2027 회차는 결과가 없다");
  assert.equal(defaultDashYear(BATCHES, null), 2026);
  assert.equal(defaultDashYear([], null, new Date(2030, 0, 1)), 2030);
  assert.equal(defaultDashYear([], 2026), 2026);
});

test("읽을 회차: 기준 연도 이하 · 결과 있는 회차 전부(같은 해 여러 차수 포함), 기준 연도 먼저 · 차수 → 키 순", () => {
  assert.deepEqual(dashBatchesUpTo(BATCHES, 2026).map((b) => b.id), [
    "2026-1-DS", "2026-1-PM", "2026-2-SW", "2025-1-PM", "2025-2-SW", "2024-1-PM",
  ]);
  assert.deepEqual(dashBatchesUpTo(BATCHES, 2025).map((b) => b.year), [2025, 2025, 2024], "기준 연도보다 뒤 연도는 읽지 않는다");
  assert.deepEqual(dashBatchesUpTo(BATCHES, 2023), []);
  assert.equal(batchSig(BATCHES[0]), "2026-2-SW|run-2026-2-SW");
  assert.notEqual(batchSig(BATCHES[0]), batchSig({ ...BATCHES[0], activeRunId: "run-new" }), "다시 처리 · 공개하면 다시 읽는다");
});

test("자료 설명과 검수 전 회차 안내", () => {
  assert.equal(sourceLabelOf(BATCHES, 2026), "2026년 분야 회차 3개(검수 중 1) · 2025년 2개 · 2024년 1개(검수 중 1)");
  assert.equal(sourceLabelOf(BATCHES, 2023), "2023년 결과 없음");
  assert.deepEqual(openBatchNotes(BATCHES, 2026), [
    "2026년: 검수가 끝나지 않은 분야 회차 1개는 지금 저장된 값(검수 전 점수 포함)으로 셌습니다.",
    "2024년: 검수가 끝나지 않은 분야 회차 1개는 지금 저장된 값(검수 전 점수 포함)으로 셌습니다.",
  ]);
  assert.deepEqual(openBatchNotes(BATCHES, 2025).length, 1);
});

test("runLimited: 동시에 limit개를 넘지 않고, 하나가 실패해도 나머지를 끝까지 처리한다", async () => {
  let running = 0, peak = 0;
  const done: number[] = [];
  await runLimited([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async (n) => {
    running += 1; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 2 + (n % 3)));
    running -= 1;
    if (n === 4) throw new Error("가상 실패");
    done.push(n);
  });
  assert.equal(peak, 3);
  assert.deepEqual(done.sort((a, b) => a - b), [1, 2, 3, 5, 6, 7, 8, 9, 10]);
  await runLimited([], 6, async () => { throw new Error("부르지 않는다"); });
  let calls = 0;
  await runLimited([1], 0, async () => { calls += 1; });
  assert.equal(calls, 1, "limit이 0이어도 1개씩은 처리한다");
});

// ── 연도 사이 연결(ⓓ ⑥ · ⓔ 30번) ──

const cand = (id: string, employeeNo: unknown, o: Record<string, unknown> = {}): CandidateRecord => ({
  id, name: `가상${id}`, email: `p${id}@example.test`, employeeNo, rank: "Specialist", dept: "가팀", track: "PM",
  profile: { 하위영역명: "가담당", 리더여부: "N" }, mainExamRaw: 80, vibeConverted: null, certificates: [], skills: [], ...o,
}) as unknown as CandidateRecord;
const taker = (c: CandidateRecord, year: number): YearTaker => ({ candidate: c, batch: batch(year, 1, "PM") });

test("사번 정리: 엑셀 숫자 「12345.0」 · 앞자리 0 · 공백 · 소문자 · #N/A를 맞춘다(ⓓ normalizeEmpNo와 같은 규칙)", () => {
  assert.equal(normalizeEmpNo("012345"), "12345");
  assert.equal(normalizeEmpNo("12345.0"), "12345");
  assert.equal(normalizeEmpNo(12345), "12345");
  assert.equal(normalizeEmpNo(12345.0), "12345");
  assert.equal(normalizeEmpNo(" 12 345 "), "12345");
  assert.equal(normalizeEmpNo("contoso0123"), "CONTOSO0123", "영문이 섞이면 앞자리 0을 떼지 않는다");
  for (const empty of [null, undefined, "", " ", "-", "#N/A", "n/a", "NULL", "none", 0, Number.NaN]) assert.equal(normalizeEmpNo(empty), null, String(empty));
  assert.equal(memberKey("012345", "p@example.test"), memberKey("12345.0", "q@example.test"));
  assert.equal(memberKey("#N/A", "P@Example.test"), memberKey("", "p@example.test"));
});

test("행의 사번은 정리한 값이고, 연도마다 모양이 달라도 personIndex · samePerson이 같은 사람으로 잇는다", () => {
  const data = buildDashData([
    { year: 2025, takers: [taker(cand("1", 12345, { mainExamRaw: 60 }), 2025)], notTaken: [] },
    { year: 2026, takers: [taker(cand("1", "012345"), 2026)], notTaken: [] },
  ]);
  const view = yearView(data, 2026);
  assert.equal(view.rows[0].empNo, "12345");
  assert.equal(view.prevRows![0].empNo, "12345");
  assert.equal(personIndex(view.prevRows!)(view.rows[0])?.finalScore, 60);
  assert.equal(samePerson({ empNo: "012345", email: "" }, { empNo: "12345.0", email: "" }), true);
});

test("personIndex: 양쪽 사번이 다 있는데 다르면 이메일이 같아도 다른 사람이다. 한쪽에만 사번이 있으면 이메일로 잇는다", () => {
  const prev = buildYearRows({ year: 2025, takers: [taker(cand("1", "900001"), 2025), taker(cand("2", null), 2025)], notTaken: [] }).rows;
  const find = personIndex(prev);
  const ask = (empNo: string, email: string) => find({ empNo, email } as Pick<MemberRow, "empNo" | "email">);
  assert.equal(ask("900001", "other@example.test")?.email, "p1@example.test", "사번이 같으면 이메일이 달라도 같은 사람");
  assert.equal(ask("900099", "p1@example.test"), null, "사번이 서로 다르면 이메일이 같아도 잇지 않는다");
  assert.equal(ask("", "P1@example.test")?.empNo, "900001", "찾는 쪽에 사번이 없으면 이메일로");
  assert.equal(ask("900002", "p2@example.test")?.email, "p2@example.test", "찾은 쪽에 사번이 없으면 이메일로");
  assert.equal(ask("", ""), null);
});

test("buildDashData: 행이 0개인 연도는 years에 넣지 않는다(⑥은 없는 연도를 「미적재」로 안내)", () => {
  const data = buildDashData([
    { year: 2024, takers: [], notTaken: [] },
    { year: 2025, takers: [taker(cand("1", "900001"), 2025)], notTaken: [] },
    { year: 2026, takers: [taker(cand("1", "900001"), 2026)], notTaken: [] },
  ]);
  assert.deepEqual(data.years.map((y) => y.year), [2026, 2025]);
  assert.equal(yearView(data, 2025).prevRows, null, "2024는 「직전 회차 없음」");
});
