// 2025년 결과를 인사기본사항 「25년」 열로 만든다 (ⓓ 소유. Contoso 11/9 v2 회신 I8: ⑥ 추이는 2025 · 2026 두 연도만, 2024 적재 없음)
// - 2025년 분야 회차 결과 파일은 앱에 없다. 대신 기준 연도(2026) 행마다 처리 결과 profile에 실린
//   「25년기술분야」 · 「25년세부분야」 · 「25년점수」 · 「25년등급」(있으면 「25년응시」)으로 2025년 1인 1행을 만든다.
// - 사람은 2026년 인사 파일에 있는 사람(현재 재직자)뿐이다. 그래서 화면에 「현재 재직자 기준」을 적는다.
// - 2025년 분야 이름(SW · Data Architect · DB Architect · Network …)은 대시보드 16개 분야로만 맞춘다. 「SW」는 「25년세부분야」(WEB · APP → SW(SE), BA → SW(BA))로 나눈다.
//   27개 표준명은 「25년세부분야」가 빈 분야(Security 등)가 있어 나눌 수 없으므로 stdField는 ""(27개 표준명 화면은 이 연도를 빼고 안내)
// - 2025년 결과 회차가 앱에 올라오면(DashData.years에 2025가 이미 있으면) 아무것도 하지 않는다.
// - 2025년 대상자(응시 O · 미응시 X 모두)의 기술분야 = 인사 「25년 기술분야」 → 「기술분야」 → 「26년 신청 분야」 순서로
//   처음 읽히는 값. 셋 다 못 읽으면 「분야 미정」(Contoso 인재육성팀 2026-11-10 회신. 순서는 가안이라 바뀔 수 있다).
// 대상 · 응시 · 취득 기준과 기술분야 순서는 HR_PREV_YEAR_RULE 한 곳에서 바꾼다.
import { GRADE_ORDER, gradeOf, type Grade } from "../certRules.ts";
import { grade25Of } from "../caseJudging.ts";
import { UNDECIDED_FIELD } from "../fields.ts";
import { scoreShown } from "../scoreDisplay.ts";
import type { DashData, FieldLevel, MemberRow, YearRows } from "./contract.ts";
import { DASH_SW_FIELDS } from "./aggregate.ts";
import { heldFieldOf, meetsGrade, readFieldName } from "./memberRows.ts";

/** 2025년 기술분야를 읽는 칸. field25 = 인사 「25년 기술분야」, hrField = 인사 「기술분야」(profile 주기술분야), applied = 인사 「26년 신청 분야」 */
export type HrPrevFieldSource = "field25" | "hrField" | "applied";

export const HR_PREV_FIELD_LABEL: Readonly<Record<HrPrevFieldSource, string>> = {
  field25: "25년 기술분야",
  hrField: "기술분야",
  applied: "26년 신청 분야",
};

export interface HrPrevYearRule {
  /** 만들 연도 */
  year: number;
  /** 재료를 읽을 연도(그 연도 행의 profile) */
  baseYear: number;
  /** profile에서 응시여부를 읽는 키(앞에 있는 것부터) */
  markKeys: readonly string[];
  /** 대상자로 보는 응시여부 값 */
  targetMarks: readonly string[];
  /** 응시자로 보는 응시여부 값 */
  attendedMarks: readonly string[];
  /** 취득으로 보는 등급 */
  acquiredGrades: readonly Grade[];
  /** 대상자 한 명의 기술분야를 읽는 칸 순서(앞에서 처음 읽히는 값). 모두 못 읽으면 「분야 미정」 */
  fieldOrder: readonly HrPrevFieldSource[];
}

/** Contoso 회신(2026-11-10): 대상 = 25년 응시여부 O · X, 응시 = O, 취득 = Basic 이상.
 *  기술분야 = 25년 기술분야 → 기술분야 → 26년 신청 분야(가안, 바뀔 가능성 큼) */
export const HR_PREV_YEAR_RULE: HrPrevYearRule = {
  year: 2025,
  baseYear: 2026,
  markKeys: ["25년응시", "25년응시여부"],
  targetMarks: ["O", "X"],
  attendedMarks: ["O"],
  acquiredGrades: ["Basic", "Advanced", "Expert"],
  fieldOrder: ["field25", "hrField", "applied"],
};

/** 25년 기술분야 이름(공백 빼고 대문자) → 16개 분야. 「SW」는 여기 없고 25년 세부분야(SW25_SUB_TO_FIELD)로 가른다. 여기 없는 이름은 readFieldName으로 한 번 더 읽는다 */
export const FIELD25_TO_NOTICE: Readonly<Record<string, string>> = {
  DATAARCHITECT: "DA",
  DBARCHITECT: "DB",
  NETWORK: "N/W",
  DATAENGINEERING: "DE",
  DATASCIENCE: "DS",
  AI: "AI",
  CLOUD: "Cloud",
  ERP: "ERP",
  INFRA: "Infra",
  PM: "PM",
  QA: "QA",
  SECURITY: "Security",
  TA: "TA",
  AA: "AA",
};

/** 25년 기술분야가 「SW」일 때 25년 세부분야(공백 빼고 대문자) → 16개 분야(Contoso 2026-11-10: 웹 · 앱 = SW(SE), SW(BA)는 따로).
 *  11/3 실자료의 25년 SW 세부분야는 WEB · BA · APP 세 가지뿐이다. 여기 없는 이름은 readFieldName이 SW(SE) · SW(BA)로 읽을 때만 쓴다 */
export const SW25_SUB_TO_FIELD: Readonly<Record<string, string>> = { WEB: "SW(SE)", APP: "SW(SE)", SE: "SW(SE)", BA: "SW(BA)" };

const clean = (v: string | null | undefined): string =>
  (v ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim().replace(/^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?|NULL!|NUM!)$/iu, "");
const nameKey = (v: string): string => v.replace(/\s+/gu, "").toUpperCase();

/** 25년 기술분야가 「SW」인가(세부분야로 SW(SE) · SW(BA)를 갈라야 하는 이름) */
export const isSw25 = (field: string | null | undefined): boolean => nameKey(clean(field)) === "SW";

/** 25년 기술분야(+ 「SW」면 25년 세부분야) → 16개 분야. 모르는 이름이거나 「SW」인데 세부분야로 가를 수 없으면 null */
export function notice25Of(field: string | null | undefined, sub?: string | null): string | null {
  const name = clean(field);
  if (!name) return null;
  if (isSw25(name)) {
    const s = clean(sub);
    if (!s) return null;
    const read = SW25_SUB_TO_FIELD[nameKey(s)] ?? readFieldName(s)?.notice ?? null;
    return read && DASH_SW_FIELDS.includes(read) ? read : null;
  }
  return FIELD25_TO_NOTICE[nameKey(name)] ?? readFieldName(name)?.notice ?? null;
}

/** 25년 점수 글자 → 화면 점수(소수 첫째 자리). 비었거나 숫자가 아니면 null */
export function score25Of(value: string | null | undefined): number | null {
  const v = clean(value).replace(/,/gu, "");
  if (!v || v === "-") return null;
  const n = Number(v);
  return Number.isFinite(n) ? scoreShown(n) : null;
}

const PROFILE_KEYS = ["25년기술분야", "25년세부분야", "25년점수", "25년등급"];

const profileOf = (r: MemberRow): Readonly<Record<string, string>> | null =>
  r.source?.kind === "taker" ? r.source.candidate.profile ?? null : r.source?.kind === "notTaken" ? r.source.person.profile ?? null : null;

const trackOf = (r: MemberRow): string =>
  r.source?.kind === "taker" ? r.source.candidate.track ?? "" : r.source?.kind === "notTaken" ? r.source.person.track ?? "" : "";

type Profile = Readonly<Record<string, string>>;

/** 칸마다 16개 분야를 읽는 방법. 2) · 3)은 기준 연도(2026) 대시보드와 같은 리더(heldFieldOf)로 읽는다. 「SW」로만 적힌 값은 16개 분야를 못 정해 null */
const FIELD_READERS: Readonly<Record<HrPrevFieldSource, (r: MemberRow, p: Profile) => string | null>> = {
  field25: (_r, p) => notice25Of(p["25년기술분야"], p["25년세부분야"]),
  hrField: (_r, p) => heldFieldOf(p["주기술분야"])?.notice ?? null,
  // 처리 결과의 신청 · 직무분야(응시자는 응시한 회차 분야), 못 읽으면 인사 「응시분야」 원문. 다른 분야 응시자(J72)는 둘 다 응시한 분야다
  applied: (r, p) => heldFieldOf(trackOf(r))?.notice ?? heldFieldOf(p["응시분야"])?.notice ?? null,
};

/** rule.fieldOrder 순서로 처음 읽히는 16개 분야와 그 칸. 모두 못 읽으면 「분야 미정」(from = null).
 *  25년 기술분야가 「SW」인데 25년 세부분야로 SW(SE) · SW(BA)를 가를 수 없으면(swUnsplit) 뒤 칸은 SW(SE) · SW(BA)로 읽힐 때만 쓴다
 *  — 25년에 SW였던 사람을 지금 분야(PM 등)로 옮겨 세지 않는다 */
export function hrPrevFieldOf(r: MemberRow, p: Profile, order: readonly HrPrevFieldSource[] = HR_PREV_YEAR_RULE.fieldOrder): { notice: string; from: HrPrevFieldSource | null; swUnsplit?: true } {
  let swOnly = false;
  for (const from of order) {
    const notice = FIELD_READERS[from](r, p);
    if (notice && (!swOnly || DASH_SW_FIELDS.includes(notice))) return swOnly ? { notice, from, swUnsplit: true } : { notice, from };
    if (from === "field25" && !notice && isSw25(p["25년기술분야"])) swOnly = true;
  }
  return swOnly ? { notice: UNDECIDED_FIELD, from: null, swUnsplit: true } : { notice: UNDECIDED_FIELD, from: null };
}

/** 대상 · 응시 판정 방법. marks = 응시여부 열(O · X), grade = 응시여부 열이 처리 결과에 없어 「25년 등급이 있으면 응시」 */
export type HrPrevYearBasis = "marks" | "grade";

export interface HrPrevYearMeta {
  year: number;
  baseYear: number;
  basis: HrPrevYearBasis;
  /** fieldBy = 기술분야를 정한 칸별 대상자 수(응시 · 미응시 모두), undecided = 어느 칸도 읽지 못해 「분야 미정」.
   *  sw25Split = 25년 기술분야 SW를 25년 세부분야로 SW(SE) · SW(BA)에 나눈 사람, sw25Unsplit = 25년 기술분야 SW인데 세부분야로 가르지 못한 사람 */
  counts: {
    target: number; attended: number; acquired: number; fieldBy: Record<HrPrevFieldSource | "undecided", number>; unreadGrade: number;
    sw25Split: number; sw25Unsplit: number;
  };
}

export interface HrPrevYearBuilt extends YearRows {
  rows: MemberRow[];
  meta: HrPrevYearMeta;
  notes: string[];
}

// 화면이 「이 연도 묶음은 인사 열로 만든 것」인지 알 수 있게 행 배열에 붙여 둔다(DashboardShell은 연도 묶음을 그대로 넘긴다)
const META = new WeakMap<readonly MemberRow[], HrPrevYearMeta>();

/** 인사 열로 만든 연도 묶음이면 그 정보, 아니면 null */
export const hrPrevYearMeta = (rows: readonly MemberRow[]): HrPrevYearMeta | null => META.get(rows) ?? null;

/** 27개 표준명 층위로 볼 수 있는 연도인지(인사 열로 만든 2025년은 표준명이 비어 있다) */
export const hasStdLevel = (rows: readonly MemberRow[]): boolean => rows.length === 0 || rows.some((r) => r.stdField !== "");

/** ④ 담당 · ⑤ 팀의 직전 비교 칸 안내: 27개 표준명 층위인데 직전 연도가 표준명이 빈 연도(인사 열로 만든 2025년)라 「값이 없음」이 아니라 「비교할 수 없음」일 때.
 *  ⑥ 연도별 추이 안내와 같은 말(「16개 분야까지만 나눕니다」 · 「27개 표준명 … 거를 수 없어」)을 쓴다. 비교할 수 있으면 null. prevYearRows = 직전 연도 전체 행(필터 전) */
export function noStdCompareText(level: FieldLevel, prevYear: number, prevYearRows: readonly MemberRow[] | null | undefined): string | null {
  if (level !== "std" || !prevYearRows?.length || hasStdLevel(prevYearRows)) return null;
  return `${prevYear}년은 16개 분야까지만 나눠 27개 표준명으로 거를 수 없어 비교하지 않음`;
}

const markOf = (profile: Readonly<Record<string, string>>, keys: readonly string[]): string | null => {
  for (const k of keys) if (Object.hasOwn(profile, k)) return clean(profile[k]).toUpperCase();
  return null;
};

/** 기준 연도 행(baseRows)의 profile로 rule.year 행을 만든다. 재료(25년 열)가 하나도 없거나 대상자가 0명이면 null */
export function hrPrevYearRows(baseRows: readonly MemberRow[], rule: HrPrevYearRule = HR_PREV_YEAR_RULE): HrPrevYearBuilt | null {
  const withProfile = baseRows.flatMap((m) => {
    const p = profileOf(m);
    return p && PROFILE_KEYS.some((k) => Object.hasOwn(p, k)) ? [{ m, p }] : [];
  });
  if (withProfile.length === 0) return null;
  const basis: HrPrevYearBasis = withProfile.some(({ p }) => markOf(p, rule.markKeys) !== null) ? "marks" : "grade";
  const targetMarks = new Set(rule.targetMarks.map((v) => v.toUpperCase()));
  const attendedMarks = new Set(rule.attendedMarks.map((v) => v.toUpperCase()));
  let unreadGrade = 0;
  let sw25Split = 0, sw25Unsplit = 0;
  const fieldBy: Record<HrPrevFieldSource | "undecided", number> = { field25: 0, hrField: 0, applied: 0, undecided: 0 };

  const rows: MemberRow[] = [];
  for (const { m, p } of withProfile) {
    const g25 = grade25Of(p["25년등급"]);
    const score = score25Of(p["25년점수"]);
    let attended: boolean;
    if (basis === "marks") {
      const mark = markOf(p, rule.markKeys) ?? "";
      if (!targetMarks.has(mark)) continue;
      attended = attendedMarks.has(mark);
    } else {
      attended = (g25 !== null && !g25.missing) || score !== null;
    }
    if (g25 === null && clean(p["25년등급"])) unreadGrade += 1;
    const grade: Grade | null = !attended ? null : g25 && !g25.missing ? g25.grade : score !== null ? gradeOf(score) : "무등급";
    const field = hrPrevFieldOf(m, p, rule.fieldOrder);
    fieldBy[field.from ?? "undecided"] += 1;
    if (field.swUnsplit) sw25Unsplit += 1;
    else if (field.from === "field25" && isSw25(p["25년기술분야"])) sw25Split += 1;
    rows.push({
      key: m.key, year: rule.year, empNo: m.empNo, name: m.name, email: m.email, dept: m.dept,
      division: m.division, team: m.team, org: m.org, orgAssumed: m.orgAssumed,
      rank: m.rank, rankTier: m.rankTier, isLeader: m.isLeader,
      // 응시 · 미응시 모두 rule.fieldOrder로 정한 값. Contoso가 정한 순서라 「응시 분야로 대신 셈」(noticeAssumed)으로 표시하지 않고, 칸별 인원은 안내 문구로 남긴다
      noticeField: field.notice, stdField: "", inStdLevel: false, fieldAssumed: true, noticeAssumed: false,
      status: attended ? "응시" : "미응시", attended, notTakenKind: attended ? null : "결과 없음",
      finalScore: attended ? score : null, grade, acquired: grade !== null && rule.acquiredGrades.includes(grade),
      // 2024 결과가 없으므로 직전 결과는 비우고, 그해 결과가 곧 최종 결과(M10)다
      curScore: attended ? score : null, curGrade: grade, prevScore: null, prevGrade: null,
      resultScore: attended ? score : null, resultGrade: grade, resultBasis: attended ? "current" : null, offField: null,
      targetGrade: m.targetGrade, targetMet: grade === null ? null : meetsGrade(grade, m.targetGrade), bonus: 0,
      batchKey: null, examDate: null, judgment: null,
    });
  }
  if (rows.length === 0) return null;
  const attendedCount = rows.filter((r) => r.attended).length;
  const meta: HrPrevYearMeta = {
    year: rule.year, baseYear: rule.baseYear, basis,
    counts: {
      target: rows.length, attended: attendedCount, acquired: rows.filter((r) => r.acquired).length,
      fieldBy, unreadGrade, sw25Split, sw25Unsplit,
    },
  };
  META.set(rows, meta);
  return { year: rule.year, rows, meta, notes: hrPrevYearNotes(meta, rule) };
}

/** 화면 · 다운로드 아래 주석 */
export function hrPrevYearNotes(meta: HrPrevYearMeta, rule: HrPrevYearRule = HR_PREV_YEAR_RULE): string[] {
  const y = `${meta.year}년`;
  const acquired = GRADE_ORDER.filter((g) => rule.acquiredGrades.includes(g)).join(" · ");
  const fieldBy = meta.counts.fieldBy;
  const order = rule.fieldOrder.map((f) => HR_PREV_FIELD_LABEL[f]);
  const notes = [
    `${y} 결과는 인사기본사항의 25년 열(응시여부 · 점수 · 등급)과 기술분야 열로 만들었습니다. ${meta.baseYear}년 인사 파일에 있는 현재 재직자 기준입니다.`,
    meta.basis === "marks"
      ? `${y} 대상 = 25년 응시여부 ${rule.targetMarks.join(" · ")} ${meta.counts.target}명, 응시 = ${rule.attendedMarks.join(" · ")} ${meta.counts.attended}명, 취득 = ${acquired}.`
      : `${y} 처리 결과에 25년 응시여부 열이 없어 ${meta.baseYear}년 대상자 ${meta.counts.target}명을 대상으로, 25년 등급(또는 점수)이 있는 ${meta.counts.attended}명을 응시로 셌습니다. 취득 = ${acquired}.`,
    `${y} 기술분야는 응시 · 미응시 모두 인사 ${order.join(" → ")} 순서로 처음 읽히는 값입니다(Contoso 가안): ${rule.fieldOrder.map((f) => `${HR_PREV_FIELD_LABEL[f]} ${fieldBy[f]}명`).join(" · ")}.`,
    `${y}은 25년 세부분야가 빈 분야가 있어 16개 분야까지만 나눕니다(27개 표준명 화면에서는 ${y}을 빼고 그립니다).`,
  ];
  if (meta.counts.sw25Split) notes.push(`${y} 25년 기술분야 SW ${meta.counts.sw25Split}명은 25년 세부분야로 나눴습니다(WEB · APP → SW(SE), BA → SW(BA)).`);
  if (meta.counts.sw25Unsplit) notes.push(`${y} 25년 기술분야가 SW인데 25년 세부분야로 SW(SE) · SW(BA)를 가를 수 없는 ${meta.counts.sw25Unsplit}명은 뒤 칸(${rule.fieldOrder.slice(rule.fieldOrder.indexOf("field25") + 1).map((f) => HR_PREV_FIELD_LABEL[f]).join(" · ")})이 SW(SE) · SW(BA)일 때만 그 값으로, 아니면 「${UNDECIDED_FIELD}」으로 셌습니다.`);
  if (fieldBy.undecided) notes.push(`${y} 기술분야를 ${order.join(" · ")} 어느 칸으로도 읽지 못한 ${fieldBy.undecided}명은 「${UNDECIDED_FIELD}」으로 셌습니다.`);
  if (meta.counts.unreadGrade) notes.push(`${y} 등급 글자를 읽지 못한 ${meta.counts.unreadGrade}명은 25년 점수로 등급을 정했습니다(점수도 없으면 무등급).`);
  return notes;
}

/** 기준 연도는 있고 rule.year 결과 회차가 없을 때만 인사 열로 만든 rule.year 묶음을 끼운다(최신 연도가 앞) */
export function withHrPrevYear(data: DashData, rule: HrPrevYearRule = HR_PREV_YEAR_RULE): DashData {
  if (data.years.some((y) => y.year === rule.year)) return data;
  const base = data.years.find((y) => y.year === rule.baseYear);
  if (!base) return data;
  // 기준 연도에 다른 분야로 응시해 대시보드에서 뺀 사람(J77)도 직전 연도에는 그 해 결과대로 대상자다. 특수 직급 · 평가 비대상은 그대로 뺀다
  const people = [...base.rows, ...(base.excluded ?? []).filter((r) => r.excludedReason === "offField")];
  const built = hrPrevYearRows(people, rule);
  if (!built) return data;
  const years = [...data.years, { year: built.year, rows: built.rows }].sort((a, b) => b.year - a.year);
  return { years, notes: [...data.notes, ...built.notes] };
}
