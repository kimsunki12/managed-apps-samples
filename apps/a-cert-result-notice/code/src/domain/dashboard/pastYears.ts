// 연도 사이 연결 · 직전 연도 결과 (3_대시보드 Ⅲ-2 ⑥ A130, ① A67, 다운로드 「직전 연도 점수 · 등급」 칸)
// - 기준 회차 = 연도. ⑥ 추이는 2025 · 2026 두 연도만(Contoso 11/9 v2 회신 I8. 2024 적재는 없다).
//   과거 연도 결과는 ⓐ의 연도 단위 로딩(memberRows.ts buildDashData → DashData.years) 한 길로만 들어온다.
//   2025 결과 회차가 앱에 없으면 hrPrevYear.ts withHrPrevYear가 인사 파일 25년 열로 만든 2025 묶음을 같은 DashData.years에 끼운다
// - 「직전 연도」는 기준 연도 − 1 하나뿐이다. 그 연도 결과가 없으면 더 앞 연도로 건너뛰지 않고 「직전 회차 없음」으로 둔다
// - MemberRow는 previousResultLookup(사번 → 이메일, years.ts personIndex)을 쓴다.
//   indexYears · previousResultOf(사번만)는 MemberRow 이전 모양(YearRowLike)을 받던 호출을 위해 남겨 둔다
import type { Grade } from "../certRules.ts";
import { emailKey } from "../emailKey.ts";
import type { MemberRow } from "./contract.ts";
import { normalizeEmpNo } from "./memberRows.ts";
import { personIndex } from "./years.ts";

/** 연도 비교에 필요한 최소 행 모양 */
export interface YearRowLike {
  /** 사번. normalizeEmpNo로 맞춰 비교한다 */
  empNo?: string | null;
  email?: string | null;
  attended: boolean;
  /** 응시자만 값이 있다 */
  grade: Grade | null;
  finalScore: number | null;
}

/** 한 연도의 결과 한 묶음(대상자 1명 = 1행, 미응시 포함) */
export interface YearBundle<R> {
  year: number;
  rows: readonly R[];
}

/** ⑥ 추이를 그리기 시작하는 연도. Contoso 11/9 v2 회신 I8: 추이는 2025 · 2026 두 연도만 */
export const TREND_FIRST_YEAR = 2025;

/** 사번 정리 규칙은 ⓐ memberRows.ts normalizeEmpNo 하나만 쓴다(MemberRow.empNo · personIndex와 같은 규칙). 예전 호출을 위해 여기서도 내보낸다 */
export { normalizeEmpNo };

const isTaken = (r: YearRowLike) => r.attended && r.grade !== null;

/** 연도별 묶음 + 사번 색인 */
export interface YearIndex<R> {
  /** 결과가 있는 연도(오름차순) */
  years: number[];
  rowsOf(year: number): readonly R[];
  /** 그 연도에서 사번이 같은 사람의 행 */
  find(year: number, empNo: unknown): R | null;
  /** 같은 연도 안에 사번이 같은 행이 둘 이상 남은 수(사번 · 이메일이 엇갈린 입력). 0이 정상 */
  empNoClashes: number;
}

/** 사번으로만 잇는 색인. 같은 연도 묶음이 두 번 이상 들어오면 행을 이어 붙이고, 사번이 겹치면 응시 행을 남긴다(empNoClashes로 센다) */
export function indexYears<R extends YearRowLike>(bundles: readonly YearBundle<R>[]): YearIndex<R> {
  const byYear = new Map<number, readonly R[]>();
  for (const b of bundles) byYear.set(b.year, [...(byYear.get(b.year) ?? []), ...b.rows]);
  const byEmp = new Map<number, Map<string, R>>();
  let empNoClashes = 0;
  for (const [y, rows] of byYear) {
    const m = new Map<string, R>();
    for (const r of rows) {
      const emp = normalizeEmpNo(r.empNo);
      if (!emp) continue;
      const prev = m.get(emp);
      if (prev) {
        empNoClashes += 1;
        if (isTaken(prev) && !isTaken(r)) continue;
      }
      m.set(emp, r);
    }
    byEmp.set(y, m);
  }
  return {
    years: [...byYear.keys()].sort((a, b) => a - b),
    rowsOf: (year) => byYear.get(year) ?? [],
    find: (year, empNo) => {
      const emp = normalizeEmpNo(empNo);
      return emp ? byEmp.get(year)?.get(emp) ?? null : null;
    },
    empNoClashes,
  };
}

/** 기준 연도까지 그릴 연도와 비어 있는 연도. firstYear(TREND_FIRST_YEAR)부터 기준 연도까지 결과가 있는 연도만 그리고(그보다 앞 연도는 그리지 않는다), 빠진 연도는 안내한다 */
export function trendYears(available: readonly number[], baseYear: number, firstYear = TREND_FIRST_YEAR): { shown: number[]; missing: number[] } {
  const have = new Set(available);
  const from = Math.min(firstYear, baseYear);
  const shown = [...have].filter((y) => y >= from && y <= baseYear).sort((a, b) => a - b);
  const missing: number[] = [];
  for (let y = Math.min(firstYear, baseYear); y <= baseYear; y++) if (!have.has(y)) missing.push(y);
  return { shown, missing };
}

/** 직전 연도(기준 − 1)의 결과 묶음. 없으면 null — ① KPI는 이때 증감 자리에 「직전 회차 없음」을 쓴다 */
export function previousYearRows<R extends YearRowLike>(index: YearIndex<R>, baseYear: number): YearBundle<R> | null {
  const year = baseYear - 1;
  return index.years.includes(year) ? { year, rows: index.rowsOf(year) } : null;
}

export type PreviousResult =
  | { status: "found"; year: number; finalScore: number | null; grade: Grade }
  | { status: "notTaken" | "noPreviousYear" | "notFound" | "noEmpNo"; year: number };

/** 한 사람의 직전 연도 결과(다운로드 · 명단의 「직전 연도 점수 · 등급」. v1 Ⅳ 30번 컬럼은 v2에서 빠졌다). 사번으로만 찾는다.
 *  - noPreviousYear: 직전 연도 결과 자체가 없다
 *  - noEmpNo: 이 사람의 사번이 비었다
 *  - notFound: 직전 연도 결과에 그 사번이 없다(입사 · 대상 아님)
 *  - notTaken: 직전 연도 대상이었지만 미응시 */
export function previousResultOf<R extends YearRowLike>(index: YearIndex<R>, empNo: unknown, baseYear: number): PreviousResult {
  const year = baseYear - 1;
  if (!index.years.includes(year)) return { status: "noPreviousYear", year };
  if (!normalizeEmpNo(empNo)) return { status: "noEmpNo", year };
  const r = index.find(year, empNo);
  if (!r) return { status: "notFound", year };
  if (!isTaken(r)) return { status: "notTaken", year };
  return { status: "found", year, finalScore: r.finalScore, grade: r.grade! };
}

/** MemberRow용 직전 연도 결과 찾기(전체 구성원 다운로드의 직전 연도 칸 · 개인 비교). 사번 → 이메일 순(years.ts personIndex)이고, 양쪽 사번이 다르면 personIndex가 다른 사람으로 본다.
 *  prevRows는 직전 연도(prevYear) 필터 전 전체 행(DashScreenProps.upToYear 또는 DashData.years). 자료가 없으면 null → 모두 noPreviousYear.
 *  noEmpNo는 여기서 「사번 · 이메일이 모두 없음」을 뜻한다 */
export function previousResultLookup(prevRows: readonly MemberRow[] | null, prevYear: number): (row: Pick<MemberRow, "empNo" | "email">) => PreviousResult {
  if (!prevRows) return () => ({ status: "noPreviousYear", year: prevYear });
  const find = personIndex(prevRows);
  return (row) => {
    if (!row.empNo && !emailKey(row.email)) return { status: "noEmpNo", year: prevYear };
    const r = find(row);
    if (!r) return { status: "notFound", year: prevYear };
    if (r.status !== "응시" || r.grade === null) return { status: "notTaken", year: prevYear };
    return { status: "found", year: prevYear, finalScore: r.finalScore, grade: r.grade };
  };
}

/** 다운로드 직전 연도 칸 값. 직전 연도 응시 결과가 없으면(found가 아니면) 공란 */
export function previousResultCell(p: PreviousResult, scoreText: (n: number) => string = (n) => n.toFixed(1)): { score: string; grade: string } {
  if (p.status !== "found") return { score: "", grade: "" };
  return { score: p.finalScore === null ? "" : scoreText(p.finalScore), grade: p.grade };
}
