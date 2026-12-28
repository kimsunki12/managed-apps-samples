// 결과 대시보드 공통 계약(ⓐ): 1인 1행 · 같은 해 중복 응시 · 미응시 분야(인사 기술분야, 빈칸은 「분야 미정」) · 담당/팀 · 직급 3구분 · 필터 · 집계 · CSV · 연도 묶음.
// 모든 이름 · 이메일 · 사번은 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import { statOf as legacyStatOf } from "../src/domain/dashboardModel.ts";
import { parseNotTaken, type NotTakenPerson } from "../src/domain/notTaken.ts";
import { defaultFilter, type MemberRow } from "../src/domain/dashboard/contract.ts";
import {
  applyFilter, byDivision, byField, byGrade, byRankTier, byTeam, deltaPp, deltaText, fieldAssumedAt, isFiltered, patchFilter, pct, resetFilter, rowMatcher,
  scopeLabel, statOf, summaryLine, teamsOf,
} from "../src/domain/dashboard/aggregate.ts";
import { buildDashData, buildYearRows, latestTakers, memberKey, rankTierOf, readFieldName, type YearTaker } from "../src/domain/dashboard/memberRows.ts";
import { UNMAPPED_DIVISION, UNMAPPED_TEAM, learnDivisions, orgOf, teamsByDivision } from "../src/domain/dashboard/orgMapping.ts";
import { ROSTER_COLUMNS, rowsCsv, tableCsv, toCsv } from "../src/domain/dashboard/csv.ts";
import { personIndex, yearView, yearsOf } from "../src/domain/dashboard/years.ts";

const batchOf = (field: string, round = 1, examDate = "2026.10.17", year = 2026) => ({ id: `${year}-${round}-${field}`, year, round, examDate, field }) as unknown as BatchRound;
const PM = batchOf("PM");
const SW = batchOf("SW", 1, "2026.10.24");
const cand = (id: string, o: Record<string, unknown> = {}): CandidateRecord => ({
  id, name: `가상${id}`, email: `p${id}@example.test`, employeeNo: `9${id.padStart(5, "0")}`, rank: "Specialist", dept: "가팀", track: "PM",
  profile: { 하위영역명: "가담당", 리더여부: "N" }, mainExamRaw: 80, vibeConverted: null, certificates: [], skills: [], ...o,
}) as unknown as CandidateRecord;
const missing = (id: string, o: Partial<NotTakenPerson> = {}): NotTakenPerson => ({
  email: `p${id}@example.test`, name: `가상${id}`, dept: "가팀", rank: "Specialist", track: "PM", leader: false, reason: "NOT_APPLIED", ...o,
});
const t = (candidate: CandidateRecord, batch: BatchRound = PM): YearTaker => ({ candidate, batch });

/** 가상 2026년: 응시 5명(한 명은 PM · SW 두 번) + 미응시 5명(응시자와 겹침 1 · 분야 회차마다 중복 1 포함) */
function sample() {
  return buildYearRows({
    year: 2026,
    takers: [
      t(cand("1", { mainExamRaw: 95 })),
      t(cand("2", { mainExamRaw: 65, dept: "나팀", profile: { 하위영역명: "나담당", 리더여부: "N" } })),
      t(cand("3", { mainExamRaw: 30, rank: "Jr.Specialist" })),
      t(cand("4", { mainExamRaw: 70, rank: "Professional", profile: { 하위영역명: "가담당", 리더여부: "Y" } })),
      t(cand("5", { mainExamRaw: 50, track: "SW(WEB)" }), SW),
      t(cand("5", { mainExamRaw: 85 }), PM), // 같은 해 두 번째(PM 10/17)는 SW(10/24)보다 이르다 → SW 결과를 남긴다
    ],
    notTaken: [
      missing("6"),
      missing("7", { track: "", dept: "나팀" }),
      missing("8", { track: "DS(Data Analyst)", reason: "NO_RESULT" }),
      missing("9", { dept: "다팀", track: "SW" }),
      missing("1"), // 응시자와 이메일이 같다 → 응시로 센다
      missing("6"), // 분야 회차마다 같은 미응시자가 다시 온다 → 한 명
    ],
  });
}

test("1인 1행: 같은 해 중복 응시는 시험일이 늦은 1건, 미응시는 응시자와 겹치거나 중복이면 한 번만 — 대상 = 응시 + 미응시", () => {
  const built = sample();
  assert.equal(built.rows.length, 9);
  assert.deepEqual([built.counts.takers, built.counts.notTaken, built.counts.duplicatesDropped, built.counts.overlapped], [5, 4, 1, 1]);
  const five = built.rows.filter((r) => r.email === "p5@example.test");
  assert.equal(five.length, 1);
  assert.deepEqual([five[0].stdField, five[0].batchKey], ["SW(WEB)", "2026-1-SW"]);
  assert.equal(five[0].source.kind === "taker" && five[0].source.candidate.mainExamRaw, 50, "늦은 시험(SW 10/24) 결과");
  assert.equal(new Set(built.rows.map((r) => r.key)).size, built.rows.length, "사람 키가 겹치지 않는다");
  assert.ok(built.notes.some((n) => n.includes("가장 최근 1건")));
});

test("latestTakers: 시험일이 같으면 차수가 큰 쪽, 처음 나온 자리를 지킨다", () => {
  const a = t(cand("1", { mainExamRaw: 60 }), batchOf("PM", 1, "2026.10.17"));
  const b = t(cand("2"), PM);
  const c = t(cand("1", { mainExamRaw: 90 }), batchOf("PM", 2, "2026.10.17"));
  const { kept, dropped } = latestTakers([a, b, c]);
  assert.equal(dropped, 1);
  assert.deepEqual(kept.map((k) => [k.candidate.id, k.candidate.mainExamRaw]), [["1", 90], ["2", 80]]);
});

test("미응시자 분야는 인사 기술분야(없으면 신청 분야), 못 정하면 「분야 미정」 맨 끝 줄 — 16개 층위 합계 = 대상, 27개 층위는 표준명이 정해진 사람만", () => {
  const { rows, counts } = sample();
  const notice = byField(rows, "notice");
  assert.equal(notice.at(-1)?.key, "분야 미정", "「분야 미정」은 맨 끝");
  assert.equal(notice.reduce((n, g) => n + g.stat.target, 0), rows.length, "16개 분야 층위 합계 = 대상");
  for (const g of notice) assert.equal(g.rows.length, g.stat.target, `notice ${g.key}: 명단 인원 = 집계 인원`);
  const std = byField(rows, "std");
  assert.equal(std.reduce((n, g) => n + g.stat.target, 0), rows.filter((r) => r.inStdLevel).length, "27개 층위는 표준명이 정해진 사람만");
  assert.ok(std.every((g) => g.key !== ""), "빈 표준명 줄은 없다");
  const blank = rows.find((r) => r.email === "p7@example.test")!;
  assert.deepEqual([blank.noticeField, blank.stdField, blank.inStdLevel, blank.fieldAssumed], ["분야 미정", "분야 미정", true, false], "임시 최빈값 배정 없음");
  const ds = rows.find((r) => r.email === "p8@example.test")!;
  assert.deepEqual([ds.noticeField, ds.stdField, ds.inStdLevel, ds.notTakenKind], ["DS", "DS", true, "결과 없음"], "DS(Data Analyst) = DS");
  const sw = rows.find((r) => r.email === "p9@example.test")!;
  assert.deepEqual([sw.noticeField, sw.stdField, sw.inStdLevel], ["분야 미정", "", false], "「SW」로만 적힌 미응시자는 SW(SE) · SW(BA)를 몰라 16개 층위에서 「분야 미정」,   27개 층위에서는 뺀다");
  assert.equal(applyFilter(rows, { ...defaultFilter(2026), level: "std" }).length, rows.length - 1, "27개 층위 필터는 inStdLevel=false를 뺀다");
    assert.deepEqual([counts.undecided, counts.swUnsplit, counts.notInStdLevel, counts.fieldAssumed, counts.noticeAssumed], [2, 1, 1, 0, 0]);
    const { notes } = sample();
    assert.ok(notes.includes("2026년: 인사 기술분야가 비었거나 읽을 수 없는 1명은 「분야 미정」로 셌습니다."), notes.join("\n"));
    assert.ok(notes.includes("2026년: 인사 기술분야가 「SW」로만 적혀 SW(SE) · SW(BA)를 알 수 없는 미응시 1명은 「분야 미정」로 셌습니다."), notes.join("\n"));
    assert.ok(byField(rows, "notice", true).length === 16 + 1 && byField(rows, "std", true).length === 27 + 1, "includeEmpty면 16줄 · 27줄 + 「분야 미정」");
});

test("임시 표시는 인사 기술분야가 빈 응시자만: 응시 분야를 본인 분야로 보고 fieldAssumed · CSV 비고", () => {
  const built = buildYearRows({
    year: 2026,
    takers: [t(cand("1", { profile: { 하위영역명: "가담당", 주기술분야: "" } })), t(cand("2", { profile: { 하위영역명: "가담당", 주기술분야: "PM" } }))],
    notTaken: [missing("3", { track: "", profile: { 주기술분야: "" } })],
  });
  const of = (id: string) => built.rows.find((r) => r.email === `p${id}@example.test`)!;
  assert.deepEqual([of("1").status, of("1").noticeField, of("1").fieldAssumed, of("1").noticeAssumed], ["응시", "PM", true, true]);
  assert.deepEqual([of("2").fieldAssumed, of("3").fieldAssumed, of("3").noticeField], [false, false, "분야 미정"]);
  assert.deepEqual([built.counts.blankFieldTakers, built.counts.fieldAssumed, built.counts.undecided], [1, 1, 1]);
  assert.equal(fieldAssumedAt(of("1"), "notice"), true);
  assert.ok(built.notes.some((n) => n.includes("인사 기술분야가 빈 응시자 1명")));
  const note = (id: string) => rowsCsv([of(id)]).trimEnd().split("\r\n")[1].split(",").at(-1);
  assert.ok(note("1")?.includes("인사 기술분야 빈칸"));
  assert.ok(!note("2")?.includes("기술분야"));
});

test("미응시자 분야: 인사 「주기술분야」(profile)가 신청 분야(track)보다 먼저, 빈칸이면 「분야 미정」 — 처리 단계 NotApplied 모양", () => {
  const built = buildYearRows({
    year: 2026,
    takers: [t(cand("1")), t(cand("2", { track: "SW(WEB)" }), SW)],
    notTaken: [
      missing("3", { track: "", profile: { 주기술분야: "PM" } }),
      missing("4", { track: "", profile: { 주기술분야: "SW" } }),
      missing("5", { track: "PM", profile: { 주기술분야: "" } }),
      missing("6", { track: "모르는 분야", profile: { 주기술분야: "SW(WEB)" } }),
      missing("7", { track: "PM", profile: { 주기술분야: "SW(WEB)" } }),
      missing("8", { track: "", profile: { 주기술분야: "SW(SE)" } }),
      missing("9", { track: "", profile: { 주기술분야: "SW(BA)" } }),
    ],
  });
  const at = (id: string) => { const r = built.rows.find((x) => x.email === `p${id}@example.test`)!; return [r.noticeField, r.stdField, r.inStdLevel, r.fieldAssumed]; };
  assert.deepEqual(at("3"), ["PM", "PM", true, false]);
  assert.deepEqual(at("4"), ["분야 미정", "", false, false], "「SW」로만 적히면 SW(SE) · SW(BA)를 몰라 「분야 미정」, 27개 층위에서도 뺀다");
  assert.deepEqual(at("5"), ["분야 미정", "분야 미정", true, false], "인사 열이 있는데 빈칸이면 신청 분야로 대신하지 않는다(회신 I6)");
  assert.deepEqual(at("6"), ["SW(SE)", "SW(WEB)", true, false]);
  assert.deepEqual(at("7"), ["SW(SE)", "SW(WEB)", true, false], "인사 기술분야가 먼저");
  assert.deepEqual(at("8"), ["SW(SE)", "", false, false], "SW(SE)는 SW(WEB · APP) — 16개 분야만 정해지면 27개 층위에서 뺀다(회신 I7)");
  assert.deepEqual(at("9"), ["SW(BA)", "SW(BA)", true, false], "SW(BA)는 SW(SE)와 같은 층위의 다른 분야");
  assert.deepEqual([built.counts.noticeAssumed, built.counts.fieldAssumed, built.counts.undecided, built.counts.swUnsplit, built.counts.notInStdLevel], [0, 0, 2, 1, 2]);
});

test("readFieldName: 표준명 · 16개 분야 이름 · 괄호 붙은 이름을 읽고, 빈 값 · 「SW」만 적힌 값은 null", () => {
  assert.deepEqual(readFieldName("SW(WEB)"), { notice: "SW(SE)", std: "SW(WEB)" });
  assert.deepEqual(readFieldName("SW(APP)"), { notice: "SW(SE)", std: "SW(APP)" });
  assert.deepEqual(readFieldName("SW(BA)"), { notice: "SW(BA)", std: "SW(BA)" });
  assert.deepEqual(readFieldName("DS(Data Analyst)"), { notice: "DS", std: "DS" });
  assert.equal(readFieldName("SW"), null, "SW(SE) · SW(BA) 중 어느 것인지 모른다");
  assert.deepEqual(readFieldName("NW"), { notice: "N/W", std: "N/W" });
  assert.equal(readFieldName(""), null);
  assert.equal(readFieldName("모르는 분야"), null);
});

test("담당 · 팀: 담당 = 하위영역명, 팀 = 부서. 미응시자는 같은 부서 응시자에게서 담당을 배우고, 모르면 「소속 미지정」", () => {
  const { rows } = sample();
  const of = (id: string) => rows.find((r) => r.email === `p${id}@example.test`)!;
  assert.deepEqual([of("1").division, of("1").team, of("1").orgAssumed, of("1").org], ["가담당", "가팀", false, "가팀"]);
  assert.deepEqual([of("6").division, of("6").team, of("6").orgAssumed], ["가담당", "가팀", true]);
  assert.deepEqual([of("7").division, of("7").team], ["나담당", "나팀"]);
  assert.deepEqual([of("9").division, of("9").team], [UNMAPPED_DIVISION, "다팀"]);
  assert.deepEqual(orgOf({ dept: "#N/A", subArea: "" }), { division: UNMAPPED_DIVISION, team: UNMAPPED_TEAM, assumed: true });
  assert.deepEqual([UNMAPPED_DIVISION, UNMAPPED_TEAM], ["소속 미지정", "소속 미지정"], "Contoso 회신: 소속 #N/A → 「소속 미지정」");
  const learned = learnDivisions([{ dept: "가팀", subArea: "가담당" }, { dept: "가팀", subArea: "가담당" }, { dept: "가팀", subArea: "다른담당" }]);
  assert.equal(learned.get("가팀"), "가담당", "여러 값이면 최다");
  assert.deepEqual(byDivision(rows).at(-1)?.key, UNMAPPED_DIVISION, "미지정은 맨 끝");
  assert.deepEqual(teamsByDivision(rows).get("가담당"), ["가팀"]);
  assert.equal(byTeam(rows).reduce((n, g) => n + g.stat.target, 0), rows.length);
});

test("직급 3구분과 Target: 리더 → Professional(Advanced), Jr.Specialist · Specialist → Basic, 모르는 직급은 Specialist(known=false)", () => {
  assert.deepEqual(rankTierOf("Specialist", true), { tier: "Professional", known: true });
  assert.deepEqual(rankTierOf("Professional", false), { tier: "Professional", known: true });
  assert.deepEqual(rankTierOf("Jr.Specialist", false), { tier: "Jr.Specialist", known: true });
  assert.deepEqual(rankTierOf("Specialist", false), { tier: "Specialist", known: true });
  assert.equal(rankTierOf("모름", false).known, false);
  const { rows } = sample();
  const leader = rows.find((r) => r.email === "p4@example.test")!;
  assert.deepEqual([leader.rankTier, leader.isLeader, leader.targetGrade, leader.grade, leader.targetMet], ["Professional", true, "Advanced", "Basic", false]);
  const jr = rows.find((r) => r.email === "p3@example.test")!;
  assert.deepEqual([jr.rankTier, jr.targetGrade, jr.grade, jr.acquired, jr.targetMet], ["Jr.Specialist", "Basic", "무등급", false, false]);
  const tiers = byRankTier(rows);
  assert.deepEqual(tiers.map((g) => g.key), ["Jr.Specialist", "Specialist", "Professional"]);
  assert.equal(tiers.reduce((n, g) => n + g.stat.target, 0), rows.length);
  assert.ok(rows.every((r) => r.judgment === null), "판정 재료가 없는 자료면 judgment = null, 리더는 인사 「리더여부」");
});

test("판정 재료가 있으면 리더 · 직급 구분은 판정 값(경력경로 Manager 우선)을 따른다 — 응시자 · 미응시자 모두", () => {
  const facts = (o: Record<string, string>) => ({ 주직무신청여부: "YES", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "PM", ...o });
  const settings = { jobChangeEmployeeNos: [], version: null, loaded: true };
  const built = buildYearRows({
    year: 2026, settings,
    takers: [
      t(cand("1", { rank: "Specialist", profile: facts({ 경력경로: "Manager", 리더여부: "N", 하위영역명: "가담당" }) })),
      t(cand("2", { rank: "Specialist", profile: facts({ 경력경로: "Specialist", 리더여부: "Y", 하위영역명: "가담당" }) })),
      t(cand("3", { rank: "Jr.Specialist", profile: { 하위영역명: "가담당", 리더여부: "Y" } })),
    ],
    notTaken: [
      missing("4", { rank: "Jr.Specialist", leader: false, employeeNo: "900004", profile: facts({ 경력경로: "Manager" }) }),
      missing("5", { rank: "Jr.Specialist", leader: true, employeeNo: "900005", profile: facts({ 경력경로: "Jr.Specialist" }) }),
    ],
  });
  const of = (id: string) => built.rows.find((r) => r.email === `p${id}@example.test`)!;
  assert.deepEqual([of("1").isLeader, of("1").rankTier, of("1").targetGrade, of("1").judgment?.isLeader], [true, "Professional", "Advanced", true]);
  assert.deepEqual([of("2").isLeader, of("2").rankTier, of("2").targetGrade], [false, "Specialist", "Basic"], "리더여부 Y여도 경력경로가 Manager가 아니면 리더 아님");
  assert.deepEqual([of("3").isLeader, of("3").rankTier, of("3").judgment], [true, "Professional", null], "판정 재료가 없으면 리더여부");
  assert.deepEqual([of("4").isLeader, of("4").rankTier, of("4").empNo], [true, "Professional", "900004"]);
  assert.deepEqual([of("5").isLeader, of("5").rankTier, of("5").judgment?.rankGroup], [false, "Jr.Specialist", "junior"]);
  for (const r of built.rows) if (r.judgment) assert.equal(r.targetGrade, r.judgment.targetGrade, "Target = 판정 Target");
});

test("statOf: 응시율 = 응시 ÷ 대상, 취득률 = Basic 이상 ÷ 대상, 응시자 대비 · Target 달성률 = ÷ 응시. 예전 DashRow 집계와 같은 값", () => {
  const { rows } = sample();
  const s = statOf(rows);
  assert.deepEqual([s.target, s.attended, s.notAttended, s.acquired, s.leaders], [9, 5, 4, 3, 1]);
  assert.deepEqual(s.grades, { Expert: 1, Advanced: 0, Basic: 2, 무등급: 2 });
  assert.equal(pct(s.attendRate), "55.6%", "5 ÷ 9 = 55.55…% → 소수 첫째 자리 반올림(RATE_ROUNDING = round, J80)");
  assert.equal(pct(s.acquireRateOfAttended), "60.0%");
  const legacy = legacyStatOf("전사", [...rows]);
  assert.deepEqual([legacy.targets, legacy.attended], [s.target, s.attended], "MemberRow는 예전 DashRow로도 읽힌다");
  const grades = byGrade(rows);
  assert.deepEqual(grades.map((g) => [g.key, g.rows.length]), [["Expert", 1], ["Advanced", 0], ["Basic", 2], ["무등급", 2], ["미응시", 4]]);
});

test("필터: 층위를 바꾸면 분야, 담당을 바꾸면 팀을 비우고, 팀만 고르면 담당을 채운다. 초기화는 연도 · 층위를 둔다", () => {
  const { rows } = sample();
  let f = defaultFilter(2026);
  f = patchFilter(f, { field: "PM" });
  f = patchFilter(f, { level: "std" });
  assert.equal(f.field, null);
  f = patchFilter(f, { team: "나팀" }, rows);
  assert.deepEqual([f.division, f.team], ["나담당", "나팀"]);
  f = patchFilter(f, { division: "가담당" });
  assert.equal(f.team, null);
  assert.deepEqual(teamsOf(rows, "나담당"), ["나팀"]);
  f = patchFilter(f, { field: "PM" });
  assert.ok(isFiltered(f));
  assert.equal(applyFilter(rows, f).length, rows.filter((r) => r.division === "가담당" && r.stdField === "PM").length);
  assert.equal(applyFilter(rows, f, { org: true }).length, rows.filter((r) => r.stdField === "PM").length, "③ 조직별은 담당 · 팀을 보지 않는다");
  assert.equal(rows.filter(rowMatcher(f)).length, applyFilter(rows, f).length);
  const reset = resetFilter(f);
  assert.deepEqual(reset, { ...defaultFilter(2026), level: "std" });
  assert.equal(scopeLabel({ division: "가담당", team: "가팀" }), "가담당 · 가팀");
  assert.match(summaryLine(defaultFilter(2026), rows), /^2026년 · 조직 전사 · 기술분야 전체 16개 분야 · 대상 9명 · 응시 5명 \(55\.6%\) · 취득 3명 \(33\.3%\)$/);
});

test("직전 연도: 자료가 없으면 prevRows = null이고 증감 글자는 「직전 회차 없음」", () => {
  const data = buildDashData([{ year: 2026, takers: [t(cand("1"))], notTaken: [] }]);
  assert.deepEqual(yearsOf(data), [2026]);
  const view = yearView(data, 2026);
  assert.equal(view.prevRows, null);
  assert.equal(deltaText(deltaPp(50, null)), "직전 회차 없음");
  assert.equal(deltaText(deltaPp(61.44, 58.26)), "▲ 3.1%p", "화면에 보이는 61.4 − 58.3 (원래 값 차 3.18을 반올림한 3.2가 아니다, J80)");
  assert.equal(deltaText(deltaPp(40, 41)), "▼ 1.0%p");
  const two = buildDashData([
    { year: 2025, takers: [t(cand("1", { mainExamRaw: 60 }), batchOf("PM", 1, "2025.10.18", 2025))], notTaken: [] },
    { year: 2026, takers: [t(cand("1"))], notTaken: [] },
  ]);
  assert.deepEqual(two.years.map((y) => y.year), [2026, 2025]);
  const prev = yearView(two, 2026).prevRows!;
  const find = personIndex(prev);
  assert.equal(find(yearView(two, 2026).rows[0])?.finalScore, 60, "사번으로 직전 연도 행을 찾는다");
});

test("사번: 응시자는 결과의 사번, 미응시자는 notTaken의 선택 키 employeeNo가 있을 때만(없으면 빈 값 · 이메일 키)", () => {
  const parsed = parseNotTaken([
    { email: "q1@example.test", name: "가상", dept: "가팀", rank: "Specialist", track: "PM", leader: "N", reason: "NOT_APPLIED", employeeNo: "912345" },
    { email: "q2@example.test", name: "가상", dept: "가팀", rank: "Specialist", track: "PM", leader: "N", reason: "NOT_APPLIED" },
  ]);
  assert.equal(parsed.people[0].employeeNo, "912345");
  assert.equal("employeeNo" in parsed.people[1], false, "키가 없으면 예전 7개 키 그대로");
  const built = buildYearRows({ year: 2026, takers: [t(cand("1"))], notTaken: parsed.people });
  assert.deepEqual(built.rows.map((r) => r.key), ["E:900001", "E:912345", "M:q2@example.test"]);
  assert.equal(memberKey("", "Q2@Example.test "), "M:q2@example.test");
  assert.equal(built.counts.noEmpNo, 1);
});

test("CSV: BOM · CRLF, 쉼표 · 따옴표 · 줄바꿈은 따옴표로 감싸고, 수식으로 읽힐 글자는 앞에 '를 붙인다", () => {
  const csv = toCsv(["a", "b"], [["=1+1", 'x,"y"'], [null, 3.5], [true, "-2"]]);
  assert.equal(csv, '\uFEFFa,b\r\n\'=1+1,"x,""y"""\r\n,3.5\r\nY,\'-2\r\n');
  assert.equal(tableCsv([["연도", "응시율"], [2026, "61.4%"]]), "\uFEFF연도,응시율\r\n2026,61.4%\r\n");
  const { rows } = sample();
  const lines = rowsCsv(rows).trimEnd().split("\r\n");
  assert.equal(lines.length, rows.length + 1, "명단 CSV 줄 수 = 명단 인원 + 머리글");
  assert.equal(lines[0].replace("\uFEFF", "").split(",").length, ROSTER_COLUMNS.length);
});

test("MemberRow에는 빈 15개 분야 · 빈 조직이 없고, 빈 27개 표준명은 27개 층위 밖(inStdLevel=false)인 행뿐이다", () => {
  const { rows } = sample();
  const bad = rows.filter((r: MemberRow) => !r.noticeField || !r.division || !r.team || (!r.stdField && r.inStdLevel));
  assert.deepEqual(bad, []);
});
