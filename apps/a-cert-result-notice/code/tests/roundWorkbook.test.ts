// 회차 엑셀 다운로드: 열 · 줄(roundWorkbook.ts), 시트 하나짜리 xlsx(simpleXlsx.ts), 분야 읽기(roundWorkbookRead.ts). 가상의 사람만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CANDIDATES, type BatchRound, type CandidateRecord, type SkillDiag } from "../src/data/store.ts";
import { ROUND_WORKBOOK_HEADERS, reviewStateOf, roundWorkbookTable } from "../src/domain/roundWorkbook.ts";
import { columnName, safeSheetName, singleSheetXlsx } from "../src/domain/simpleXlsx.ts";
import { WORKBOOK_READ_FAILED, readWorkbookFields } from "../src/data/roundWorkbookRead.ts";
import { scoreViewOf } from "../src/domain/fromCandidate.ts";
import { scoreShown } from "../src/domain/scoreDisplay.ts";
import { loadWorkbook } from "../src/engine/convert/xlsxRead.ts";
import { readZip } from "../src/engine/convert/zipWrite.ts";

const base = DEFAULT_CANDIDATES["2026-1"][0];
const skill = (title: string, rate: number): SkillDiag => ({ ...base.skills[0], title, rate });
const person = (id: string, name: string, extra: Partial<CandidateRecord> = {}): CandidateRecord =>
  ({ ...base, id, name, email: `${id}@example.invalid`, employeeNo: `E${id}`, dept: "가상팀", aiStatus: "초안", ...extra });

test("열: 고정 12열 뒤에 스킬 이름 · 정답률 짝을 가장 많은 분야만큼 붙인다", () => {
  const a = person("P1", "가나", { skills: [skill("설계", 80), skill("구현", 40)] });
  const b = person("P2", "다라", { skills: [skill("분석", 100), skill("모델", 50), skill("배포", 0)] });
  const { headers, rows } = roundWorkbookTable([{ label: "가상A", people: [a] }, { label: "가상B", people: [b] }]);
  assert.deepEqual(headers, [...ROUND_WORKBOOK_HEADERS, "스킬1 이름", "스킬1 정답률(%)", "스킬2 이름", "스킬2 정답률(%)", "스킬3 이름", "스킬3 정답률(%)"]);
  assert.deepEqual(rows[0].slice(12), ["설계", 80, "구현", 40, "", ""]);
  assert.deepEqual(rows[1].slice(12), ["분석", 100, "모델", 50, "배포", 0]);
  assert.ok(rows.every(r => r.length === headers.length));
});

test("점수 · 등급은 화면 · 결과지와 같은 값이고, 분야 안에서는 이름 순이다", () => {
  const people = [person("P2", "하늘", { targetAchieved: false }), person("P1", "가람", { targetAchieved: true }), person("P3", "나래", { targetAchieved: undefined })];
  const { rows } = roundWorkbookTable([{ label: "가상A", people }]);
  assert.deepEqual(rows.map(r => r[1]), ["가람", "나래", "하늘"]);
  const view = scoreViewOf(people[1]).score;
  const row = rows[0];
  assert.equal(row[0], "가상A");
  assert.equal(row[2], "EP1");
  assert.equal(row[3], "가상팀");
  assert.equal(row[4], people[1].mainExamRaw);
  assert.equal(row[5], scoreShown(view.mainWeighted));
  assert.equal(row[6], view.isVibe ? scoreShown(view.vibe) : "");
  assert.equal(row[7], scoreShown(view.certBonus));
  assert.equal(row[8], scoreShown(view.finalScore));
  assert.equal(row[9], view.grade);
  assert.deepEqual(rows.map(r => r[10]), ["달성", "", "미달성"]);
});

test("검수 상태: 진단 버전 auto-는 자동 통과, 검수완료는 검수 확정, 나머지는 검수 대기", () => {
  const versions = { A: "auto-R1", B: '"etag-1"' };
  assert.equal(reviewStateOf(person("A", "x"), versions), "자동 통과");
  assert.equal(reviewStateOf(person("B", "y", { aiStatus: "검수완료" }), versions), "검수 확정");
  assert.equal(reviewStateOf(person("C", "z"), versions), "검수 대기");
  const { rows } = roundWorkbookTable([{ label: "가상A", people: [person("A", "가"), person("C", "나")], diagnosticVersions: versions }]);
  assert.deepEqual(rows.map(r => r[11]), ["자동 통과", "검수 대기"]);
});

test("결과가 없는 분야는 사람 줄 없이 사유 한 줄만 둔다", () => {
  const { headers, rows } = roundWorkbookTable([
    { label: "가상A", people: [person("P1", "가")] },
    { label: "가상B", excluded: "처리 중", people: [person("P9", "숨김")] },
    { label: "가상C", people: [] },
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(0, 3), ["가상B", "결과 없음 · 처리 중", ""]);
  assert.deepEqual(rows[2].slice(0, 2), ["가상C", "결과 없음 · 응시자 없음"]);
  assert.ok(!rows.some(r => r[1] === "숨김"));
  assert.ok(rows.every(r => r.length === headers.length));
});

test("xlsx: 시트 하나 · 머리글 고정 · 자동 필터 · 열 너비, 다시 읽으면 같은 값이다", () => {
  const headers = ["분야", "이름", "점수", "비고"];
  const rows = [["가상A", "=SUM(1,2)", 87.5, ""], ["가상B", "<a & b>", 0, "줄\u0001바꿈"]];
  const bytes = singleSheetXlsx("응시자 결과", headers, rows);
  const names = readZip(bytes).map(e => e.name);
  assert.ok(!names.some(n => /sheet2/.test(n)), "Meta 같은 다른 시트가 없다");
  const sheet = new TextDecoder().decode(readZip(bytes).find(e => e.name === "xl/worksheets/sheet1.xml")!.data);
  assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(sheet, /<autoFilter ref="A1:D3"\/>/);
  assert.match(sheet, /<col min="1" max="1" width="\d+" customWidth="1"\/>/);
  assert.ok(!sheet.includes("<f>"), "글자는 수식이 되지 않는다");
  const wb = loadWorkbook({ name: "a.xlsx", bytes }, { readOnly: false, dataOnly: true });
  assert.deepEqual(wb.sheetnames, ["응시자 결과"]);
  const plain = wb.sheet("응시자 결과").iterRows().map(row => row.map(v => (v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v)));
  assert.deepEqual(plain, [headers, ["가상A", "=SUM(1,2)", 87.5, null], ["가상B", "<a & b>", 0, "줄바꿈"]]);
});

test("xlsx 도우미: 열 이름 · 시트 이름", () => {
  assert.deepEqual([0, 25, 26, 27, 51, 52, 701, 702].map(columnName), ["A", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  assert.equal(safeSheetName("a/b:c"), "a b c");
  assert.equal(safeSheetName("가".repeat(40)).length, 31);
});

const batch = (id: string, status = "Review", activeRunId = "R1"): BatchRound => {
  const [year, round] = id.split("-");
  return { id, year: Number(year), round: Number(round) as 1, examDate: "", status, totalCandidates: 0, activeRunId };
};
const snapOf = (b: BatchRound, people: CandidateRecord[]) => ({ batch: b, run: { runId: b.activeRunId ?? "", status: "AwaitingReview" }, candidates: people, diagnosticVersions: {} as Record<string, string> });

test("분야 읽기: 결과 없는 분야는 읽지 않고, 맞는 캐시는 다시 쓰고, 실패는 사유 줄로 남는다", async () => {
  const keys = ["2099-1-PM", "2099-1-SW_BA", "2099-1-AA", "2099-1-DS", "2099-1-CL", "2099-1-SE", "2099-1-NW"];
  const batches = keys.map(k => batch(k));
  const cached = {
    "2099-1-SW_BA": snapOf(batch("2099-1-SW_BA"), [person("C1", "캐시")]),
    "2099-1-AA": snapOf(batch("2099-1-AA", "Review", "OLD"), [person("C2", "옛것")]),
  };
  const loaded: string[] = [];
  let running = 0, peak = 0;
  const progress: number[] = [];
  const fields = await readWorkbookFields("2099-1", [
    { key: "2099-1-PM", label: "PM", excluded: "처리 중" },
    ...keys.slice(1).map(k => ({ key: k, label: k.split("-")[2] })),
  ], {
    batches, cached,
    load: async key => {
      loaded.push(key); running++; peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 5));
      running--;
      if (key === "2099-1-DS") throw new Error("SharePoint HTTP 429");
      return snapOf(batches.find(b => b.id === key)!, [person(`N-${key}`, "새것")]);
    },
  }, done => progress.push(done));
  assert.ok(!loaded.includes("2099-1-PM"), "처리 중인 분야는 읽지 않는다");
  assert.ok(!loaded.includes("2099-1-SW_BA"), "공개 실행 · 상태가 같은 캐시는 다시 읽지 않는다");
  assert.ok(loaded.includes("2099-1-AA"), "공개 실행이 바뀐 캐시는 새로 읽는다");
  assert.ok(peak <= 6, `동시에 6개까지만 읽는다 (${peak})`);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(fields.map(f => f.label), ["PM", "SW_BA", "AA", "DS", "CL", "SE", "NW"]);
  assert.equal(fields[0].excluded, "처리 중");
  assert.equal(fields[1].people?.[0].name, "캐시");
  assert.equal(fields[2].people?.[0].name, "새것");
  assert.equal(fields[3].excluded, WORKBOOK_READ_FAILED);
  assert.ok(fields.slice(4).every(f => f.people?.length === 1));
});

test("분야 읽기: 모두 결과가 없으면 아무것도 읽지 않는다", async () => {
  let calls = 0;
  const fields = await readWorkbookFields("2099-1", [{ key: "2099-1-PM", label: "PM", excluded: "처리 실패" }], {
    batches: [batch("2099-1-PM")], cached: {}, load: async () => { calls++; throw new Error("no"); },
  });
  assert.equal(calls, 0);
  assert.deepEqual(fields, [{ label: "PM", excluded: "처리 실패" }]);
});
