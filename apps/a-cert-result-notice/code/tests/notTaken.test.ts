import { appSource } from "./appSource.mjs";
// 미응시자(notTaken, Wave 3 T11 · 약속 F): 처리가 normalized.json 최상위에 선택 키로 내보내는 목록을 대시보드 행으로 읽는다.
// 키가 없으면 지금까지와 똑같이 응시자만 대상(응시율 100%)이고, 있으면 응시율 = 응시 ÷ (응시 + 미응시)가 된다.
// 화면(.tsx)은 노드 시험에서 불러올 수 없어 소스 글자로 연결을 지킨다. 읽기(SharePoint)는 tests/sharepoint.test.mjs에서 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import { currentRunSource, rowsFromCandidates } from "../src/domain/dashboardRows.ts";
import { byField, byOrg, byRankGroup, fieldKeyOf, groupStats, holdingMatrix, skillMaturity, statOf, type DashRow } from "../src/domain/dashboardModel.ts";
import { emailKey } from "../src/domain/emailKey.ts";
import { UNDECIDED_FIELD } from "../src/domain/fields.ts";
import { countableNotTaken, parseNotTaken, type NotTakenPerson } from "../src/domain/notTaken.ts";
import { emailKey as emailKeyOfPreviousResult } from "../src/domain/previousResult.ts";

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const taker = (email: string, o: Record<string, unknown> = {}) => ({
  name: "응시", email, rank: "Specialist", dept: "가 담당", track: "PM (프로젝트 매니저)", mainExamRaw: 80, vibeConverted: null,
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [], ...o,
}) as unknown as CandidateRecord;
const missing = (email: string, o: Partial<NotTakenPerson> = {}): NotTakenPerson => ({
  email, name: "미응시", dept: "가 담당", rank: "Specialist", track: "PM", leader: false, reason: "NOT_APPLIED", ...o,
});
/** 처리가 내보내는 모양 그대로의 항목 (G7: 문자열 7개 키) */
const raw = (o: Record<string, unknown> = {}) => ({
  email: "m@contoso.net", name: "미응시", dept: "가 담당", rank: "Specialist", track: "PM", leader: "N", reason: "NO_RESULT", ...o,
});
const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

// ── 읽기: 형식이 틀려도 던지지 않고, 읽을 수 없는 항목은 빼되 이유를 남긴다 ──

test("notTaken 키가 없거나 비어 있으면 미응시자도 안내할 문제도 없다 (키가 없는 것이 정상: 하위 호환)", () => {
  assert.deepEqual(parseNotTaken(undefined), { people: [], issues: [] });
  assert.deepEqual(parseNotTaken([]), { people: [], issues: [] });
});

test("정상 항목: 문자열은 앞뒤 공백을 떼고, 리더는 Y(대소문자 무시)만 true, 이메일은 원래 모양을 둔다", () => {
  const { people, issues } = parseNotTaken([
    raw({ email: "  Not.Applied@contoso.net ", name: " 홍길동 ", dept: " 가 담당 ", rank: " Professional ", track: " SW개발 ", leader: " y ", reason: "NOT_APPLIED" }),
    raw({ email: "b@contoso.net", leader: "N" }),
    raw({ email: "c@contoso.net", leader: "" }),
    raw({ email: "d@contoso.net", leader: "예" }),
  ]);
  assert.deepEqual(issues, []);
  assert.deepEqual(people[0], { email: "Not.Applied@contoso.net", name: "홍길동", dept: "가 담당", rank: "Professional", track: "SW개발", leader: true, reason: "NOT_APPLIED" });
  assert.deepEqual(people.map((p) => [p.email, p.leader, p.reason]), [
    ["Not.Applied@contoso.net", true, "NOT_APPLIED"], ["b@contoso.net", false, "NO_RESULT"], ["c@contoso.net", false, "NO_RESULT"], ["d@contoso.net", false, "NO_RESULT"],
  ]);
});

test("이메일 말고는 비어 있거나 빠져 있어도 읽는다 (신청 X 명단은 부서 · 직급 · 분야 · 리더 여부가 비어 있을 수 있다)", () => {
  const { people, issues } = parseNotTaken([{ email: "only@contoso.net", reason: "NOT_APPLIED" }, raw({ email: "n@contoso.net", dept: null, rank: 3, track: undefined })]);
  assert.deepEqual(issues, []);
  assert.deepEqual(people.map((p) => [p.name, p.dept, p.rank, p.track, p.leader]), [["", "", "", "", false], ["미응시", "", "", "", false]]);
});

test("같은 이메일(대소문자 · 공백 무시)은 먼저 나온 항목만 남기고 문제로 보지 않는다", () => {
  const { people, issues } = parseNotTaken([raw({ email: "Dup@contoso.net", dept: "먼저" }), raw({ email: " dup@Contoso.net", dept: "나중" }), raw({ email: "other@contoso.net" })]);
  assert.deepEqual(people.map((p) => [p.email, p.dept]), [["Dup@contoso.net", "먼저"], ["other@contoso.net", "가 담당"]]);
  assert.deepEqual(issues, []);
});

test("이메일이 없거나 사유(reason)를 모르는 항목은 빼고, 빼면서 건수와 위치를 한 줄로 알린다 (조용히 빼면 응시율이 높게 나온다)", () => {
  const { people, issues } = parseNotTaken([
    raw({ email: "ok@contoso.net" }), raw({ email: "" }), raw({ email: "   " }), { name: "이메일 키 없음", reason: "NO_RESULT" },
    raw({ email: "weird@contoso.net", reason: "UNKNOWN" }), raw({ email: "lower@contoso.net", reason: "no_result" }), raw({ email: "ok2@contoso.net", reason: "NOT_APPLIED" }),
  ]);
  assert.deepEqual(people.map((p) => p.email), ["ok@contoso.net", "ok2@contoso.net"]);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /이메일이 없는 3건\(2, 3, 4번째\)/);
  assert.match(issues[0], /사유\(reason\)가 NOT_APPLIED·NO_RESULT가 아닌 2건\(5, 6번째\)/);
  assert.match(issues[0], /응시율이 실제보다 높게 나올 수 있/);
});

test("목록이 아니거나 항목이 객체가 아니면 던지지 않고 문제로 알린다", () => {
  for (const bad of [null, {}, "미응시", 3, true]) {
    const parsed = parseNotTaken(bad);
    assert.deepEqual(parsed.people, []);
    assert.equal(parsed.issues.length, 1, String(bad));
    assert.match(parsed.issues[0], /notTaken이 목록이 아니어서/);
  }
  const { people, issues } = parseNotTaken([null, "x", 3, [], raw({ email: "ok@contoso.net" })]);
  assert.deepEqual(people.map((p) => p.email), ["ok@contoso.net"]);
  assert.match(issues[0], /항목 형식이 잘못된 4건\(1, 2, 3, 4번째\)/);
});

test("읽을 수 없는 항목이 많아도 위치는 다섯 개까지만 적는다", () => {
  const { issues } = parseNotTaken(Array.from({ length: 8 }, () => raw({ email: "" })));
  assert.match(issues[0], /이메일이 없는 8건\(1, 2, 3, 4, 5번째 등\)/);
});

// ── 대상자에 더하기: 중복 · 응시자와 겹침 ──

test("countableNotTaken: 응시자와 이메일이 겹치면 버리고(대소문자 · 공백 무시) 몇 명인지 센다, 같은 이메일은 먼저 나온 것만 남긴다", () => {
  const { people, overlapped } = countableNotTaken([
    missing(" gildong.hong@Contoso.net "), missing("dup@contoso.net", { dept: "먼저" }), missing("DUP@contoso.net", { dept: "나중" }), missing("other@contoso.net"),
  ], [taker("Gildong.Hong@contoso.net")]);
  assert.deepEqual(people.map((p) => [p.email, p.dept]), [["dup@contoso.net", "먼저"], ["other@contoso.net", "가 담당"]]);
  assert.equal(overlapped, 1);
});

test("countableNotTaken: 이메일이 없는 항목은 중복을 가릴 수 없어 넣지 않고, 이미 거른 목록을 다시 걸러도 그대로다", () => {
  const first = countableNotTaken([missing(""), missing("  "), missing("a@contoso.net"), missing("b@contoso.net")], [taker("b@contoso.net")]);
  assert.deepEqual(first.people.map((p) => p.email), ["a@contoso.net"]);
  assert.deepEqual(countableNotTaken(first.people, [taker("b@contoso.net")]), { people: first.people, overlapped: 0 });
});

test("이메일 비교 키는 처리(normalize_email)처럼 모든 공백을 지우고 소문자로 만들며, 전년도 결과 찾기와 같은 함수 하나다", () => {
  assert.equal(emailKey(" Gil Dong.Hong@Contoso.net\t"), "gildong.hong@contoso.net");
  assert.equal(emailKeyOfPreviousResult, emailKey);
  const definitions = (readdirSync(fileURLToPath(new URL("../src/domain/", import.meta.url)), { recursive: true }) as string[])
    .map((name) => name.replaceAll("\\", "/")).filter((name) => /\.tsx?$/.test(name) && /(?:const|function)\s+emailKey\b/.test(read(`domain/${name}`)));
  assert.deepEqual(definitions, ["emailKey.ts"]);
});

// ── 행 만들기 ──

test("notTaken이 없거나 비어 있으면 행은 응시자만이고 응시율은 100%다 (지금까지와 같다)", () => {
  const takers = [taker("a@contoso.net"), taker("b@contoso.net")];
  const plain = rowsFromCandidates(takers, batch);
  assert.deepEqual(rowsFromCandidates(takers, batch, []), plain);
  assert.deepEqual(rowsFromCandidates(takers, batch, undefined), plain);
  assert.ok(plain.every((r) => r.attended));
  const s = statOf("전체", plain);
  assert.deepEqual([s.targets, s.attendRate, s.grades.미응시], [2, 100, 0]);
});

test("notTaken이 없으면 응시자의 이메일은 보지도 않아, 이메일이 비어 있는 후보 기록도 예전처럼 행이 된다 (하위 호환)", () => {
  const noEmail = [{ ...taker("x@contoso.net"), email: undefined }, { ...taker("y@contoso.net"), email: "" }] as unknown as CandidateRecord[];
  assert.equal(rowsFromCandidates(noEmail, batch).length, 2);
  assert.equal(rowsFromCandidates(noEmail, batch, []).length, 2);
  assert.deepEqual(countableNotTaken([], noEmail), { people: [], overlapped: 0 });
  assert.equal(currentRunSource(noEmail, batch).rows.length, 2);
});

test("미응시자가 있어도 이메일이 없는 응시자가 섞여 있다고 던지지 않고, 그 응시자는 겹침 판단에서만 빠진다", () => {
  const noEmail = [{ ...taker("x@contoso.net"), email: undefined }, taker("same@contoso.net")] as unknown as CandidateRecord[];
  const { people, overlapped } = countableNotTaken([missing("same@contoso.net"), missing("other@contoso.net")], noEmail);
  assert.deepEqual([people.map((p) => p.email), overlapped], [["other@contoso.net"], 1]);
  assert.equal(rowsFromCandidates(noEmail, batch, [missing("other@contoso.net")]).length, 3);
});

test("미응시자를 더하면 응시율 = 응시 ÷ (응시 + 미응시)이고, 미응시 행에는 점수 · 등급 · 스킬이 없다 (신청 X · 신청했지만 결과 없음 모두)", () => {
  const takers = [taker("a@contoso.net"), taker("b@contoso.net"), taker("c@contoso.net")];
  const rows = rowsFromCandidates(takers, batch, [missing("x@contoso.net"), missing("y@contoso.net", { reason: "NO_RESULT" })]);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.attended), [true, true, true]);
  for (const r of rows.slice(3)) {
    assert.deepEqual([r.attended, r.finalScore, r.grade], [false, null, null]);
    assert.equal("skillRates" in r, false);
  }
  const s = statOf("전체", rows);
  assert.deepEqual([s.targets, s.attended, s.grades.미응시, s.acquired], [5, 3, 2, 3]);
  assert.ok(Math.abs((s.attendRate as number) - 60) < 1e-9);
  assert.equal(s.acquireRateOfAttended, 100);
});

test("신청 X 명단이 응시자를 하나도 포함하지 않아도(전원 미응시) 계산이 깨지지 않는다", () => {
  const rows = rowsFromCandidates([], batch, [missing("x@contoso.net"), missing("y@contoso.net")]);
  const s = statOf("전체", rows);
  assert.deepEqual([s.targets, s.attended, s.attendRate, s.acquireRateOfAttended, s.minScore], [2, 0, 0, null, null]);
});

test("응시자와 이메일이 겹치는 미응시자는 행으로 더하지 않아 한 사람이 두 번 세어지지 않는다 (대소문자 · 공백 무시), 같은 이메일의 미응시도 한 명이다", () => {
  const rows = rowsFromCandidates([taker("Gildong.Hong@contoso.net")], batch, [
    missing(" gildong.hong@Contoso.net "), missing("dup@contoso.net"), missing("DUP@contoso.net", { dept: "다른 담당" }), missing("other@contoso.net"),
  ]);
  assert.deepEqual(rows.map((r) => r.attended), [true, false, false]);
  assert.equal(rows.length, 3);
});

test("미응시자의 분야는 응시자와 같은 이름 정리를 거친다 (SW개발 · SW(SE) → SW(WEB), BA → SW(BA), 괄호 설명은 뗀다)", () => {
  const tracks = ["SW개발", "SW(SE)", "BA", "PM (프로젝트 매니저)", "AA", "Cloud"];
  const rows = rowsFromCandidates([], batch, tracks.map((track, i) => missing(`m${i}@contoso.net`, { track })));
  assert.deepEqual(rows.map((r) => r.stdField), ["SW(WEB)", "SW(WEB)", "SW(BA)", "PM", "AA", "Cloud"]);
  assert.deepEqual(byField(rows, "notice").map((s) => s.key), ["SW", "PM", "AA", "Cloud"]);
});

test("미응시자의 조직 · 직급 · 리더 여부는 항목 값 그대로이고, 리더는 직급 구분에서 리더로 센다", () => {
  const rows = rowsFromCandidates([], batch, [
    missing("a@contoso.net", { dept: "다 담당", rank: "Professional", leader: true }),
    missing("b@contoso.net", { dept: "다 담당", rank: "Professional" }),
    missing("c@contoso.net", { dept: "", rank: "Jr.Specialist" }),
  ]);
  assert.deepEqual(rows.map((r) => [r.org, r.rank, r.isLeader]), [["다 담당", "Professional", true], ["다 담당", "Professional", false], ["", "Jr.Specialist", false]]);
  assert.deepEqual(byRankGroup(rows).map((s) => [s.key, s.targets]), [["junior", 1], ["professional", 1], ["leader", 1]]);
  assert.deepEqual(byOrg(rows).map((s) => [s.key, s.targets]), [["다 담당", 2], ["(조직 없음)", 1]]);
});

// ── 분야를 알 수 없는 미응시자 ──

const withUndecided = (): DashRow[] => rowsFromCandidates([taker("a@contoso.net", { track: "AA (애플리케이션 아키텍트)", dept: "나 담당" }), taker("b@contoso.net")], batch, [
  missing("u1@contoso.net", { track: "", dept: "나 담당" }),
  missing("u2@contoso.net", { track: "  ", dept: "나 담당", rank: "Professional" }),
  missing("u3@contoso.net", { track: "", dept: "다 담당", leader: true }),
  missing("n1@contoso.net", { track: "새 분야" }),
  missing("c1@contoso.net", { track: "Cloud" }),
]);

test("분야를 모르는 미응시자는 조직 · 직급 · 리더 집계에는 그대로 들어간다 (대상자가 하나도 빠지지 않는다)", () => {
  const rows = withUndecided();
  assert.equal(rows.length, 7);
  assert.equal(byOrg(rows).reduce((n, s) => n + s.targets, 0), 7);
  assert.equal(byRankGroup(rows).reduce((n, s) => n + s.targets, 0), 7);
  assert.deepEqual(byOrg(rows).find((s) => s.key === "나 담당")?.targets, 3);
  assert.equal(byRankGroup(rows).find((s) => s.key === "leader")?.targets, 1);
});

test("기술분야 집계에서는 「분야 미정」 한 줄로 묶어 맨 끝에 둔다 (16개 분야 · 표준명 27개 단위 모두, 다른 목록 밖 이름이 더 적어도)", () => {
  const rows = withUndecided();
  for (const level of ["notice", "std"] as const) {
    const fields = byField(rows, level);
    assert.equal(fields.filter((s) => s.key === UNDECIDED_FIELD).length, 1, level);
    assert.equal(fields.at(-1)?.key, UNDECIDED_FIELD, `${level}: 맨 끝`);
    assert.equal(fields.at(-2)?.key, "새 분야", `${level}: 목록에 없는 이름보다도 뒤`);
    const undecided = fields.at(-1)!;
    assert.deepEqual([undecided.targets, undecided.attended, undecided.attendRate, undecided.grades.미응시], [3, 0, 0, 3]);
    assert.equal(fields.reduce((n, s) => n + s.targets, 0), rows.length, `${level}: 모든 대상자가 어느 한 줄에 있다`);
  }
  // 공통 정렬 도구만으로는 목록 밖 이름 중 대상자가 많은 쪽이 앞이라, 맨 끝은 byField가 따로 보장한다
  assert.equal(groupStats(rows, (r) => fieldKeyOf(r, "std"), []).at(0)?.key, UNDECIDED_FIELD);
});

test("fieldKeyOf: 빈 분야 · 공백뿐인 분야는 「분야 미정」, 나머지는 단위에 맞는 이름", () => {
  const row = { stdField: "SW(WEB)", org: "", rank: "", isLeader: false, attended: false, finalScore: null, grade: null } satisfies DashRow;
  assert.equal(fieldKeyOf({ ...row, stdField: "" }, "std"), UNDECIDED_FIELD);
  assert.equal(fieldKeyOf({ ...row, stdField: "  " }, "notice"), UNDECIDED_FIELD);
  assert.equal(fieldKeyOf(row, "std"), "SW(WEB)");
  assert.equal(fieldKeyOf(row, "notice"), "SW");
});

test("기술보유율 표와 스킬 성숙도도 같은 분야 키를 쓴다: 「분야 미정」은 마지막 열 하나이고, 응시자가 없으니 스킬 값은 없다", () => {
  const rows = withUndecided();
  for (const level of ["notice", "std"] as const) {
    const all = holdingMatrix(rows, level, "all");
    assert.equal(all.fields.filter((f) => f === UNDECIDED_FIELD).length, 1);
    assert.equal(all.fields.at(-1), UNDECIDED_FIELD);
    assert.equal(all.cells["나 담당"][UNDECIDED_FIELD].targets, 2);
    assert.equal(all.fieldTotal[UNDECIDED_FIELD], 0, "분모가 대상자 전원이면 미응시 0점");
    assert.equal(holdingMatrix(rows, level, "attended").fieldTotal[UNDECIDED_FIELD], null, "응시자만이면 값이 없다");
    assert.deepEqual(skillMaturity(rows, UNDECIDED_FIELD, level), []);
  }
});

// ── 현재 회차 데이터 한 벌 (대시보드에 보이는 이름 · 안내) ──

test("currentRunSource: 미응시자 정보가 없으면 응시자만 대상이라 100%임을 그대로 알린다 (이름은 예전과 같다)", () => {
  const source = currentRunSource([taker("a@contoso.net"), taker("b@contoso.net")], batch);
  assert.deepEqual([source.id, source.label, source.warnings], ["run", "현재 회차 결과 (2명)", []]);
  assert.equal(source.rows.length, 2);
  assert.match(source.note, /미응시자 정보\(notTaken\)가 없어 응시자만 대상으로 응시율이 모두 100%/);
  assert.match(source.note, /NotApplied 시트/);
});

test("currentRunSource: 미응시자가 있으면 인원 구성과 응시율 정의를 적는다", () => {
  const source = currentRunSource([taker("a@contoso.net"), taker("b@contoso.net"), taker("c@contoso.net")], batch, [
    missing("x@contoso.net"), missing("y@contoso.net", { reason: "NO_RESULT" }), missing("z@contoso.net", { reason: "NO_RESULT" }),
  ]);
  assert.equal(source.label, "현재 회차 결과 (응시 3명 + 미응시 3명)");
  assert.equal(source.rows.length, 6);
  assert.ok(source.note.includes("응시 3명 + 미응시 3명(신청 X 1명 · 신청했지만 결과 없음 2명) = 대상 6명. 응시율 = 응시 ÷ 대상."), source.note);
  assert.doesNotMatch(source.note, /분야 미정/);
  assert.doesNotMatch(source.note, /겹쳐/);
  assert.doesNotMatch(source.note, /100%/);
  assert.deepEqual(source.warnings, []);
});

test("currentRunSource: 분야를 모르는 미응시자 수 · 응시자와 겹쳐 뺀 수 · 읽지 못한 항목 사유를 숨기지 않는다", () => {
  const source = currentRunSource([taker("a@contoso.net")], batch, [missing("u@contoso.net", { track: "" }), missing("a@contoso.net"), missing("p@contoso.net")], ["notTaken 형식 문제"]);
  assert.equal(source.label, "현재 회차 결과 (응시 1명 + 미응시 2명)");
  assert.match(source.note, /기술분야를 알 수 없는 미응시 1명은 기술분야 집계에서 「분야 미정」 한 줄로 묶고/);
  assert.match(source.note, /응시자와 이메일이 겹쳐 미응시에서 뺀 사람이 1명/);
  assert.deepEqual(source.warnings, ["notTaken 형식 문제"]);
});

test("currentRunSource: 넘어온 미응시자가 모두 응시자와 겹치면 「정보가 없다」고 하지 않고 그 사실을 적는다", () => {
  const source = currentRunSource([taker("a@contoso.net")], batch, [missing("A@contoso.net")]);
  assert.equal(source.label, "현재 회차 결과 (1명)");
  assert.match(source.note, /미응시자로 넘어온 1명이 모두 응시자와 이메일이 겹쳐 대상에서 뺐으므로/);
  assert.doesNotMatch(source.note, /정보\(notTaken\)가 없어/);
});

// ── 화면 연결 (소스 글자로 지킴) ──

test("앱 본체는 SharePoint에서 읽은 notTaken · 읽기 문제를 연도 단위 대시보드 데이터로 넘기고, 예시(preview) 화면에는 섞지 않는다", () => {
  const app = appSource();
  assert.match(app, /entry\.notTaken\.push\(\.\.\.\(s\.notTaken \?\? \[\]\)\)/);
  assert.match(app, /loaded\.snaps\.flatMap\(\(s\) => s\.notTakenIssues \?\? \[\]\)/);
  assert.match(app, /if \(preview\) return \[\];/);
  assert.match(app, /buildDashData\(/);
  assert.match(app, /<DashboardShell /);
  // 3_대시보드 TO-BE: 회차 단위 '데이터' 선택(예시 데이터 · 현재 회차)은 없앴다
  assert.doesNotMatch(app, /<ResultDashboard /);
  assert.doesNotMatch(app, /sampleRows/);
  assert.doesNotMatch(app, /rowsFromCandidates/);
  assert.doesNotMatch(app, /현재 결과에는 응시자만 있어 응시율이 모두 100%로 나옵니다/);
});

test("대시보드 TO-BE: 예전 화면(ResultDashboard · 예전 자리의 AI 질문 패널)은 없고, 새 셸에는 '데이터' 선택이 없으며 「분야 미정」은 기술분야 목록 맨 끝에만 둔다", () => {
  // AI 질문 패널은 새 셸에 다시 붙였다(components/dashboard/DashboardChat.tsx, J74). 시험은 tests/dashboardChat.test.ts
  for (const old of ["components/ResultDashboard.tsx", "components/resultDashboard.css", "components/DashboardChat.tsx"]) {
    assert.ok(!existsSync(new URL(`../src/${old}`, import.meta.url)), old);
  }
  const shell = read("components/dashboard/DashboardShell.tsx");
  assert.match(shell, /sortKeys\([^;]*\[UNDECIDED_FIELD\]\)/, "Contoso 회신 I6: 「분야 미정」은 임시 표시, 맨 끝");
  assert.doesNotMatch(shell, /<label>데이터|>데이터</);
  for (const file of ["domain/dashboard/aggregate.ts", "domain/dashboard/memberRows.ts", "domain/dashboard/contract.ts"]) {
    assert.doesNotMatch(read(file).replace(/\/\/.*$/gm, ""), /"분야 미정"/, file);
  }
});

test("업로드 안내(InputChecklist)는 응시율이 미응시자 목록(notTaken) 유무에 달렸다고 적는다", () => {
  const checklist = read("components/InputChecklist.tsx");
  assert.match(checklist, /NotApplied 시트/);
  assert.match(checklist, /normalized\.json의 notTaken/);
  assert.doesNotMatch(checklist, /대시보드 응시율을 내려면 26년 신청여부 X인 대상자도 들어와야 한다/);
});

test("읽기: 활성 실행의 normalized.json에서만 notTaken을 읽고 후보(candidates)에는 섞지 않는다", () => {
  const sharepoint = read("data/sharepoint.ts");
  assert.match(sharepoint, /parseNotTaken\(\(files\.normalized as Row\)\.notTaken\)/);
  assert.match(sharepoint, /\.\.\.\(notTaken\?\.people\.length \? \{ notTaken: notTaken\.people \} : \{\}\)/);
  assert.match(sharepoint, /\.\.\.\(notTaken\?\.issues\.length \? \{ notTakenIssues: notTaken\.issues \} : \{\}\)/);
  // 처리의 warnings(NOT_APPLIED_OVERLAP 등)는 앱이 읽지 않는다 — 미응시 인원은 목록에서 직접 센다
  assert.doesNotMatch(sharepoint, /normalized as Row\)\.warnings/);
  assert.doesNotMatch(read("domain/notTaken.ts"), /\.warnings/);
});
