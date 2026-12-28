// 인사기본사항 「25년」 열로 만드는 2025년 묶음 시험. 사람 · 사번 · 점수는 모두 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeOf } from "../src/domain/certRules.ts";
import { byField, statOf } from "../src/domain/dashboard/aggregate.ts";
import type { DashData, MemberRow } from "../src/domain/dashboard/contract.ts";
import {
  FIELD25_TO_NOTICE, HR_PREV_YEAR_RULE, SW25_SUB_TO_FIELD, hasStdLevel, hrPrevFieldOf, hrPrevYearMeta, hrPrevYearRows, isSw25, notice25Of, score25Of, withHrPrevYear,
} from "../src/domain/dashboard/hrPrevYear.ts";
import { UNDECIDED_FIELD } from "../src/domain/fields.ts";
import { fakeMember } from "./fixtures/yearTrendSample.ts";

type Profile = Record<string, string>;

// 응시자는 후보 profile, 미응시자는 인사 profile에 25년 열이 실린다. track = 처리 결과의 응시 · 신청(직무) 분야
const withProfile = (empNo: string, profile: Profile, taker = true, track = ""): MemberRow => {
  const row = fakeMember({ empNo, status: taker ? "응시" : "미응시", stdField: "Cloud" });
  const source = taker
    ? ({ kind: "taker", candidate: { profile, track } } as unknown as MemberRow["source"])
    : ({ kind: "notTaken", person: { profile, track } } as unknown as MemberRow["source"]);
  return { ...row, source };
};

const p25 = (mark: string | null, field: string, grade: string, score: string, sub = ""): Profile => ({
  ...(mark === null ? {} : { "25년응시": mark }),
  "25년기술분야": field, "25년세부분야": sub, "25년점수": score, "25년등급": grade,
});

test("25년 기술분야 → 16개 분야(SW는 25년 세부분야로 SW(SE) · SW(BA)), 점수 글자 읽기", () => {
  assert.equal(Object.keys(FIELD25_TO_NOTICE).length, 14, "SW를 뺀 14개 + SW(SE) · SW(BA) = 16개");
  assert.equal(notice25Of("Data Architect"), "DA");
  assert.equal(notice25Of("DB Architect"), "DB");
  assert.equal(notice25Of("Network"), "N/W");
  assert.equal(notice25Of(" data  engineering "), "DE");
  assert.equal(notice25Of("Data Science"), "DS");
  assert.equal(notice25Of("security"), "Security");
  assert.equal(notice25Of("#N/A"), null);
  assert.equal(notice25Of(""), null);
  assert.equal(notice25Of("없는분야"), null);
  assert.equal(score25Of("81.56"), 81.5);
  assert.equal(score25Of("1,000"), 1000);
  assert.equal(score25Of("#N/A"), null);
  assert.equal(score25Of("-"), null);
  assert.equal(score25Of("abc"), null);
  assert.equal(score25Of(undefined), null);
});

test("응시여부 열이 있으면(marks): 대상 = O · X, 응시 = O, 취득 = Basic 이상", () => {
  const base = [
    withProfile("H1", p25("O", "Data Architect", "Expert", "95")),
    withProfile("H2", p25("O", "Network", "무등급", "40")),
    withProfile("H3", p25("O", "SW", "#N/A", "72.0", "WEB")), // 등급 빈 칸 → 점수로 등급, SW + WEB → SW(SE)
    withProfile("H4", p25("X", "", "", ""), false),
    withProfile("H5", p25("", "", "", ""), false), // 빈 칸 → 대상 아님
    withProfile("H6", p25("O", "모름", "Basic", "66"), false), // 세 칸 모두 못 읽으면 분야 미정
    fakeMember({ empNo: "H7" }), // 25년 열 없음 → 빠짐
  ];
  const b = hrPrevYearRows(base)!;
  assert.equal(b.year, 2025);
  assert.equal(b.meta.basis, "marks");
  assert.deepEqual(b.rows.map((r) => r.empNo), ["H1", "H2", "H3", "H4", "H6"]);
  assert.deepEqual(b.meta.counts, {
    target: 5, attended: 4, acquired: 3, fieldBy: { field25: 3, hrField: 0, applied: 0, undecided: 2 }, unreadGrade: 0, sw25Split: 1, sw25Unsplit: 0,
  });
  const s = statOf(b.rows);
  assert.equal(s.target, 5);
  assert.equal(s.attended, 4);
  assert.equal(s.acquired, 3);
  const [h1, h2, h3, h4, h6] = b.rows;
  assert.equal(h1.noticeField, "DA");
  assert.equal(h1.grade, "Expert");
  assert.equal(h1.finalScore, 95);
  assert.equal(h2.noticeField, "N/W");
  assert.equal(h2.acquired, false);
  assert.equal(h3.grade, gradeOf(72)); // 등급 빈 칸 → 점수로
  assert.equal(h4.status, "미응시");
  assert.equal(h4.grade, null);
  assert.equal(h4.notTakenKind, "결과 없음");
  assert.equal(h4.noticeField, UNDECIDED_FIELD);
  assert.equal(h6.noticeField, UNDECIDED_FIELD);
  assert.equal(h6.noticeAssumed, false);
  for (const r of b.rows) {
    assert.equal(r.year, 2025);
    assert.equal(r.stdField, "");
    assert.equal(r.fieldAssumed, true);
    assert.equal(r.key, `E:${r.empNo}`);
  }
  assert.equal(hrPrevYearMeta(b.rows), b.meta);
  assert.equal(hrPrevYearMeta([...b.rows]), null);
  assert.equal(hasStdLevel(b.rows), false);
  assert.equal(hasStdLevel(base), true);
  assert.equal(hasStdLevel([]), true);
  assert.ok(b.notes[0].includes("현재 재직자 기준"));
  assert.ok(b.notes[1].includes("O · X 5명") && b.notes[1].includes("O 4명"));
  assert.ok(b.notes.some((n) => n.includes("16개 분야까지만")));
  assert.ok(b.notes.some((n) => n.includes("25년 기술분야 3명 · 기술분야 0명 · 26년 신청 분야 0명")));
  assert.ok(b.notes.some((n) => n.includes(`2명은 「${UNDECIDED_FIELD}」`)));
  assert.ok(!b.notes.some((n) => n.includes("지금 기술분야")));
});

test("응시여부 열이 없으면(grade): 기준 연도 행 전부가 대상, 25년 등급 · 점수가 있으면 응시", () => {
  const base = [
    withProfile("G1", p25(null, "AI", "Advanced", "88")),
    withProfile("G2", p25(null, "Cloud", "무등급", "30")),
    withProfile("G3", p25(null, "", "#N/A", ""), false),
    withProfile("G4", p25(null, "", "", ""), false),
    withProfile("G5", p25(null, "PM", "엉뚱", "77")), // 등급 글자를 못 읽음 → 점수로
  ];
  const b = hrPrevYearRows(base)!;
  assert.equal(b.meta.basis, "grade");
  assert.deepEqual(b.meta.counts, {
    target: 5, attended: 3, acquired: 2, fieldBy: { field25: 3, hrField: 0, applied: 0, undecided: 2 }, unreadGrade: 1, sw25Split: 0, sw25Unsplit: 0,
  });
  assert.equal(b.rows[4].grade, gradeOf(77));
  assert.ok(b.notes[1].includes("응시여부 열이 없어"));
  assert.ok(b.notes.some((n) => n.includes("등급 글자를 읽지 못한 1명")));
});

test("Contoso 회신(2026-11-10) 기준: 대상 O · X, 응시 O, 취득 Basic 이상, 기술분야 25년 기술분야 → 기술분야 → 26년 신청 분야", () => {
  assert.deepEqual(HR_PREV_YEAR_RULE.targetMarks, ["O", "X"]);
  assert.deepEqual(HR_PREV_YEAR_RULE.attendedMarks, ["O"]);
  assert.deepEqual(HR_PREV_YEAR_RULE.acquiredGrades, ["Basic", "Advanced", "Expert"]);
  assert.deepEqual(HR_PREV_YEAR_RULE.fieldOrder, ["field25", "hrField", "applied"]);
});

// 사람 한 명의 25년 열 + 인사 기술분야(주기술분야) + 인사 응시분야(신청분야 원문)
const pField = (mark: string, field25: string, hr: string, applied: string, grade = "", score = "", sub = ""): Profile => ({
  ...p25(mark, field25, grade, score, sub), 주기술분야: hr, 응시분야: applied,
});

test("기술분야 순서: 응시자 · 미응시자 모두 1) 25년 기술분야 → 2) 기술분야 → 3) 26년 신청 분야 → 분야 미정", () => {
  const steps = (taker: boolean, mark: "O" | "X", prefix: string, grade = "", score = ""): MemberRow[] => [
    withProfile(`${prefix}1`, pField(mark, "Data Architect", "Cloud", "AI", grade, score), taker, "PM"), // 1) 25년 기술분야
    withProfile(`${prefix}2`, pField(mark, "", "SW(SE)", "AI", grade, score), taker, "PM"), // 2) 25년 빈칸 → 기술분야(별칭)
    withProfile(`${prefix}3`, pField(mark, "#N/A", "-", "AI", grade, score), taker, "PM"), // 3) 신청 · 직무분야(track)
    withProfile(`${prefix}4`, pField(mark, "모름", "", "Security", grade, score), taker, ""), // 3) track이 없으면 인사 응시분야
    withProfile(`${prefix}5`, pField(mark, "모름", "#N/A", "", grade, score), taker, "없는분야"), // 모두 못 읽음 → 분야 미정
  ];
  const base = [...steps(true, "O", "A", "Basic", "66"), ...steps(false, "X", "B")];
  const b = hrPrevYearRows(base)!;
  const fieldOf = Object.fromEntries(b.rows.map((r) => [r.empNo, r.noticeField]));
  for (const p of ["A", "B"]) {
    assert.equal(fieldOf[`${p}1`], "DA");
    assert.equal(fieldOf[`${p}2`], "SW(SE)");
    assert.equal(fieldOf[`${p}3`], "PM");
    assert.equal(fieldOf[`${p}4`], "Security");
    assert.equal(fieldOf[`${p}5`], UNDECIDED_FIELD);
  }
  assert.deepEqual(b.meta.counts, {
    target: 10, attended: 5, acquired: 5, fieldBy: { field25: 2, hrField: 2, applied: 4, undecided: 2 }, unreadGrade: 0, sw25Split: 0, sw25Unsplit: 0,
  });
  for (const r of b.rows) {
    const taker = r.empNo.startsWith("A");
    assert.equal(r.attended, taker);
    assert.equal(r.status, taker ? "응시" : "미응시");
    assert.equal(r.grade, taker ? "Basic" : null);
    assert.equal(r.acquired, taker);
    assert.equal(r.stdField, "");
    assert.equal(r.inStdLevel, false);
    assert.equal(r.noticeAssumed, false);
  }
  assert.equal(hasStdLevel(b.rows), false);
  assert.ok(b.notes.some((n) => n.includes("응시 · 미응시 모두 인사 25년 기술분야 → 기술분야 → 26년 신청 분야 순서")));
  assert.ok(b.notes.some((n) => n.includes("25년 기술분야 2명 · 기술분야 2명 · 26년 신청 분야 4명")));
  assert.ok(b.notes.some((n) => n.includes(`2명은 「${UNDECIDED_FIELD}」`)));
});

test("기술분야 순서는 HR_PREV_YEAR_RULE.fieldOrder 한 곳에서 바꾼다", () => {
  const all = withProfile("F1", pField("X", "Network", "Cloud", ""), false, "AI");
  const only25 = withProfile("F2", pField("O", "Network", "", "", "Basic", "65"), true, "");
  const p1 = all.source?.kind === "notTaken" ? all.source.person.profile! : {};
  assert.deepEqual(hrPrevFieldOf(all, p1), { notice: "N/W", from: "field25" });
  assert.deepEqual(hrPrevFieldOf(all, p1, ["applied", "hrField", "field25"]), { notice: "AI", from: "applied" });
  assert.deepEqual(hrPrevFieldOf(all, p1, ["hrField"]), { notice: "Cloud", from: "hrField" });
  assert.deepEqual(hrPrevFieldOf(all, p1, []), { notice: UNDECIDED_FIELD, from: null });

  const rule = { ...HR_PREV_YEAR_RULE, fieldOrder: ["applied", "hrField"] as const };
  const b = hrPrevYearRows([all, only25], rule)!;
  assert.deepEqual(b.rows.map((r) => r.noticeField), ["AI", UNDECIDED_FIELD]);
  assert.deepEqual(b.meta.counts.fieldBy, { field25: 0, hrField: 0, applied: 1, undecided: 1 });
  assert.ok(b.notes.some((n) => n.includes("인사 26년 신청 분야 → 기술분야 순서") && n.includes("26년 신청 분야 1명 · 기술분야 0명")));
  assert.ok(b.notes.some((n) => n.includes(`26년 신청 분야 · 기술분야 어느 칸으로도 읽지 못한 1명은 「${UNDECIDED_FIELD}」`)));
});

test("25년 기술분야 SW는 25년 세부분야로 SW(SE) · SW(BA)에 나누고, 못 가르면 뒤 칸이 SW(SE) · SW(BA)일 때만 쓰고 아니면 분야 미정(Contoso 11/10 16개 분야)", () => {
  const sw = (empNo: string, sub: string, hr: string, track: string, mark: "O" | "X"): MemberRow =>
    withProfile(empNo, pField(mark, "SW", hr, "", mark === "O" ? "Basic" : "", mark === "O" ? "66" : "", sub), mark === "O", track);
  const base = [
    sw("S1", "WEB", "PM", "PM", "O"), // 25년 세부분야가 먼저: 지금 PM이어도 2025년은 SW(SE)
    sw("S2", "APP", "", "", "O"),
    sw("S3", "BA", "SW(SE)", "SW(WEB)", "O"),
    sw("S4", "", "SW(BA)", "", "X"), // 세부분야 빈칸 → 기술분야 SW(BA)
    sw("S5", "", "PM", "SW(WEB)", "X"), // 기술분야 PM은 SW가 아니라 건너뛰고 신청 분야 SW(WEB) → SW(SE)
    sw("S6", "", "PM", "PM", "X"), // 뒤 칸이 모두 SW가 아님 → 분야 미정(지금 분야로 옮겨 세지 않는다)
    sw("S7", "", "SW", "", "X"), // 기술분야도 「SW」만 → 분야 미정
  ];
  const b = hrPrevYearRows(base)!;
  const fieldOf = Object.fromEntries(b.rows.map((r) => [r.empNo, r.noticeField]));
  assert.deepEqual(fieldOf, { S1: "SW(SE)", S2: "SW(SE)", S3: "SW(BA)", S4: "SW(BA)", S5: "SW(SE)", S6: UNDECIDED_FIELD, S7: UNDECIDED_FIELD });
  assert.deepEqual(b.meta.counts.fieldBy, { field25: 3, hrField: 1, applied: 1, undecided: 2 });
  assert.deepEqual([b.meta.counts.sw25Split, b.meta.counts.sw25Unsplit], [3, 4]);
  assert.deepEqual(byField(b.rows, "notice").map((g) => [g.key, g.stat.target, g.stat.attended]), [["SW(SE)", 3, 2], ["SW(BA)", 2, 1], [UNDECIDED_FIELD, 2, 0]]);
  const p4 = base[3].source?.kind === "notTaken" ? base[3].source.person.profile! : {};
  assert.deepEqual(hrPrevFieldOf(base[3], p4), { notice: "SW(BA)", from: "hrField", swUnsplit: true });
  assert.ok(b.notes.includes("2025년 25년 기술분야 SW 3명은 25년 세부분야로 나눴습니다(WEB · APP → SW(SE), BA → SW(BA))."), b.notes.join("\n"));
  assert.ok(b.notes.includes(`2025년 25년 기술분야가 SW인데 25년 세부분야로 SW(SE) · SW(BA)를 가를 수 없는 4명은 뒤 칸(기술분야 · 26년 신청 분야)이 SW(SE) · SW(BA)일 때만 그 값으로, 아니면 「${UNDECIDED_FIELD}」으로 셌습니다.`), b.notes.join("\n"));
});

test("기준 한 곳에서 바꾸기 · 재료가 없거나 대상이 0명이면 null", () => {
  const base = [withProfile("R1", p25("O", "SW", "Basic", "65")), withProfile("R2", p25("X", "", "", ""), false)];
  const onlyO = hrPrevYearRows(base, { ...HR_PREV_YEAR_RULE, targetMarks: ["O"] })!;
  assert.equal(onlyO.meta.counts.target, 1);
  const strict = hrPrevYearRows(base, { ...HR_PREV_YEAR_RULE, acquiredGrades: ["Advanced", "Expert"] })!;
  assert.equal(strict.meta.counts.acquired, 0);
  assert.equal(hrPrevYearRows([fakeMember({ empNo: "R3" })]), null);
  assert.equal(hrPrevYearRows([]), null);
  assert.equal(hrPrevYearRows(base, { ...HR_PREV_YEAR_RULE, targetMarks: ["Y"] }), null);
});

test("withHrPrevYear: 2026만 있을 때만 2025를 끼운다(최신이 앞), 2025가 이미 있거나 2026이 없으면 그대로", () => {
  const rows26 = [withProfile("W1", p25("O", "SW", "Basic", "65")), withProfile("W2", p25("X", "", "", ""), false)];
  const data: DashData = { years: [{ year: 2026, rows: rows26 }], notes: ["기존"] };
  const out = withHrPrevYear(data);
  assert.deepEqual(out.years.map((y) => y.year), [2026, 2025]);
  assert.equal(out.years[0].rows, rows26);
  assert.equal(out.years[1].rows.length, 2);
  assert.ok(hrPrevYearMeta(out.years[1].rows));
  assert.equal(out.notes[0], "기존");
  assert.ok(out.notes.length > 1);

  const has25: DashData = { years: [{ year: 2026, rows: rows26 }, { year: 2025, rows: [fakeMember({ empNo: "W1", year: 2025 })] }], notes: [] };
  assert.equal(withHrPrevYear(has25), has25);
  const no26: DashData = { years: [{ year: 2027, rows: rows26 }], notes: [] };
  assert.equal(withHrPrevYear(no26), no26);
  const noMaterial: DashData = { years: [{ year: 2026, rows: [fakeMember({ empNo: "W3" })] }], notes: [] };
  assert.equal(withHrPrevYear(noMaterial), noMaterial);
});
