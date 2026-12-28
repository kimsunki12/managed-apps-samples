// 연도별 행 묶음 (ⓐ 소유). 화면은 「선택 연도」와 「직전 연도」를 함께 받는다. 직전 연도 자료가 없으면 prevRows = null → 「직전 회차 없음」(A67).
import { emailKey } from "../emailKey.ts";
import type { DashData, MemberRow } from "./contract.ts";
import { normalizeEmpNo } from "./memberRows.ts";

export interface YearView {
  year: number;
  rows: readonly MemberRow[];
  /** 그해 대시보드에서 뺀 사람(YearRows.excluded). 전체 구성원 다운로드만 쓴다 */
  excluded: readonly MemberRow[];
  prevYear: number;
  /** 직전 연도(year - 1) 행. 자료가 없으면 null */
  prevRows: readonly MemberRow[] | null;
  /** 직전 연도에 뺀 사람 */
  prevExcluded: readonly MemberRow[];
}

/** 자료에 있는 연도(최신이 앞) */
export const yearsOf = (data: DashData): number[] => data.years.map((y) => y.year).sort((a, b) => b - a);
/** 가장 최근 연도. 자료가 없으면 올해 */
export const latestYear = (data: DashData): number => yearsOf(data)[0] ?? new Date().getFullYear();
export const rowsOfYear = (data: DashData, year: number): readonly MemberRow[] | null => data.years.find((y) => y.year === year)?.rows ?? null;
const excludedOfYear = (data: DashData, year: number): readonly MemberRow[] => data.years.find((y) => y.year === year)?.excluded ?? [];

export function yearView(data: DashData, year: number): YearView {
  return {
    year, rows: rowsOfYear(data, year) ?? [], excluded: excludedOfYear(data, year),
    prevYear: year - 1, prevRows: rowsOfYear(data, year - 1), prevExcluded: excludedOfYear(data, year - 1),
  };
}

/** 전체 구성원 다운로드(Ⅳ)용: 대상자 + 뺀 사람(excludedReason이 있다) */
export const allMembersOf = (rows: readonly MemberRow[], excluded: readonly MemberRow[]): MemberRow[] => [...rows, ...excluded];

/** 같은 사람의 다른 연도 행 찾기: 사번 → 이메일 순 (A130 사번으로 연도 간 연결). 찾는 쪽 행을 미리 색인해 둔다.
 *  양쪽 사번이 다 있는데 서로 다르면 이메일이 같아도 다른 사람으로 본다(samePerson과 같은 규칙) */
export function personIndex(rows: readonly MemberRow[]): (row: Pick<MemberRow, "empNo" | "email">) => MemberRow | null {
  const byEmp = new Map<string, MemberRow>();
  const byMail = new Map<string, MemberRow>();
  for (const r of rows) {
    if (r.empNo) byEmp.set(r.empNo, r);
    const mail = emailKey(r.email);
    if (mail) byMail.set(mail, r);
  }
  return (row) => {
    const empNo = normalizeEmpNo(row.empNo);
    const byNo = empNo ? byEmp.get(empNo) : undefined;
    if (byNo) return byNo;
    const mail = emailKey(row.email);
    const found = mail ? byMail.get(mail) : undefined;
    if (!found) return null;
    return empNo && found.empNo && found.empNo !== empNo ? null : found;
  };
}
