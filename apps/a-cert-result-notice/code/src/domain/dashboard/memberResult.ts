// ④ 담당 구성원 진단 결과 · ⑤ 팀 전체 구성원 현황의 한 줄 (11/9 v2 Ⅲ-2 ④ 8 · ⑤ 6, Ⅲ-4 M6 · M7 · M8 · M9 · M10 · M16 · M27)
// 25년 · 26년 · 최종 점수 · 등급과 결정 기준은 공통 행(ⓐ MemberRow curScore · prevScore · resultScore · resultGrade · resultBasis)을 그대로 읽고,
// 직급 Target 판정(행의 targetMet, M16) · 다음 등급까지(M27) · 표 정렬 · 필터 · 다운로드만 여기서 정한다
import { GRADE_ORDER, type Grade } from "../certRules.ts";
import { dashboardGradeFloor } from "./dashboardThresholds.ts";
import { dec, sub, toNumber } from "../exactDecimal.ts";
import { formatPointsToNext, formatScore } from "../scoreDisplay.ts";
import { resultBasisLabel, type MemberRow } from "./contract.ts";
import { bonusText, isAttended, nextGradeText, type CsvTable, type OrgRow } from "./orgCommon.ts";

/** 한 사람의 결과 칸(공통 행 필드 그대로) */
export type MemberResult = Pick<MemberRow, "curScore" | "curGrade" | "prevScore" | "prevGrade" | "resultScore" | "resultGrade" | "resultBasis">;

const resultOf = (r: OrgRow): MemberResult => ({
  curScore: r.curScore, curGrade: r.curGrade, prevScore: r.prevScore, prevGrade: r.prevGrade,
  resultScore: r.resultScore, resultGrade: r.resultGrade, resultBasis: r.resultBasis,
});

const gradeIndex = (g: Grade): number => GRADE_ORDER.indexOf(g);

export type TargetStatus = "양호" | "보완 필요";

/** M16: 행의 targetMet(최종 등급 ≥ 직급 Target) → 양호 / 보완 필요. 금년 미응시자는 판정하지 않는다(null) */
export const targetStatusOf = (r: Pick<OrgRow, "targetMet">): TargetStatus | null => (r.targetMet === null ? null : r.targetMet ? "양호" : "보완 필요");

/** M27: 다음 등급 하한(점수 규칙 최신 저장본, 기본 60 · 75 · 90) − 최종 점수. Expert는 「최고 등급」, 최종 점수가 없으면 「-」.
 *  최종 = 금년 결과면 결과지 「다음 등급까지」와 같은 값(orgCommon.nextGradeText), 직전 결과면 등급표 하한으로 계산한다 */
export function nextGradeOf(r: OrgRow): string {
  const res = resultOf(r);
  if (res.resultGrade === "Expert") return "최고 등급";
  if (res.resultScore === null || res.resultGrade === null) return "-";
  if (res.resultBasis === "current" && isAttended(r)) return nextGradeText(r);
  const next = GRADE_ORDER[gradeIndex(res.resultGrade) + 1];
  if (!next) return "최고 등급";
  return `${next}까지 ${formatPointsToNext(Math.max(0, toNumber(sub(dec(dashboardGradeFloor()[next]), dec(res.resultScore)))))}`;
}

/** 구성원 표의 직급 칸 (시안: 리더는 「리더」, 그 밖은 3구분) */
export const rankCellOf = (r: Pick<OrgRow, "rankTier" | "isLeader">): string => (r.isLeader ? "리더" : r.rankTier);

export interface MemberLine<R = MemberRow> {
  member: R;
  team: string;
  field: string;
  /** 그 층위의 기술분야를 원천 값이 아닌 값으로 대신 정했다 */
  fieldAssumed: boolean;
  rank: string;
  /** 금년 응시 */
  attended: boolean;
  result: MemberResult;
  basisText: string;
  target: TargetStatus | null;
  next: string;
  bonus: string;
}

export function memberLines<R extends OrgRow>(
  rows: readonly R[], fieldOf: (r: R) => string, year: number, fieldAssumedOf: (r: R) => boolean = () => false,
): MemberLine<R>[] {
  return rows.map((member) => {
    const result = resultOf(member);
    return {
      member,
      team: member.team,
      field: fieldOf(member),
      fieldAssumed: fieldAssumedOf(member),
      rank: rankCellOf(member),
      attended: isAttended(member),
      result,
      basisText: resultBasisLabel(result.resultBasis, year),
      target: targetStatusOf(member),
      next: nextGradeOf(member),
      bonus: bonusText(member),
    };
  });
}

/** 최종 점수 내림차순. 점수가 없으면 등급 순, 결과가 없으면 맨 아래. 같으면 이름 · 키 순 */
export function byResultDesc(a: MemberLine<OrgRow>, b: MemberLine<OrgRow>): number {
  const sa = a.result.resultScore;
  const sb = b.result.resultScore;
  if (sa !== null && sb !== null && sa !== sb) return sb - sa;
  if ((sa === null) !== (sb === null)) return sa === null ? 1 : -1;
  const ga = a.result.resultGrade === null ? -1 : gradeIndex(a.result.resultGrade);
  const gb = b.result.resultGrade === null ? -1 : gradeIndex(b.result.resultGrade);
  if (ga !== gb) return gb - ga;
  return a.member.name.localeCompare(b.member.name, "ko") || a.member.key.localeCompare(b.member.key);
}

/** ⑤ 정렬: 기술분야 순(층위 순서) → 최종 점수 순 */
export function byFieldThenResult(fieldOrder: readonly string[]) {
  const idx = (f: string) => (fieldOrder.includes(f) ? fieldOrder.indexOf(f) : Number.MAX_SAFE_INTEGER);
  return (a: MemberLine<OrgRow>, b: MemberLine<OrgRow>): number => idx(a.field) - idx(b.field) || a.field.localeCompare(b.field, "ko") || byResultDesc(a, b);
}

export const scoreCell = (v: number | null): string => (v === null ? "-" : formatScore(v));

/** 「결과 없음」 = 금년 · 직전 모두 결과가 없는 사람(최종 등급 필터용) */
export const NO_RESULT = "결과 없음";
export type ResultGradeKey = Grade | typeof NO_RESULT;
export const RESULT_GRADE_OPTIONS: readonly ResultGradeKey[] = ["Expert", "Advanced", "Basic", "무등급", NO_RESULT];
export const resultGradeKey = (l: MemberLine<OrgRow>): ResultGradeKey => l.result.resultGrade ?? NO_RESULT;

export interface LineFilter {
  team?: string;
  field?: string;
  grade?: ResultGradeKey;
  /** 이름 · 사번 검색 */
  query?: string;
}

export function filterLines<R extends OrgRow>(list: readonly MemberLine<R>[], f: LineFilter): MemberLine<R>[] {
  const q = (f.query ?? "").trim().toLowerCase();
  return list.filter((l) =>
    (!f.team || l.team === f.team) &&
    (!f.field || l.field === f.field) &&
    (!f.grade || resultGradeKey(l) === f.grade) &&
    (!q || l.member.name.toLowerCase().includes(q) || l.member.empNo.toLowerCase().includes(q)));
}

export interface LineColumns {
  /** ④에만 팀 열 */
  team: boolean;
  /** ⑤에만 다음 등급까지 열 */
  next: boolean;
}

/** 화면 열 머리(시안 r114 · r125). 다운로드는 사번 · 결정 기준을 따로 덧붙인다 */
export function lineHead(year: number, cols: LineColumns): string[] {
  const p = year - 1;
  return [
    "이름", ...(cols.team ? ["팀"] : []), "기술분야", "직급", `${year}년 응시`, `${p}년 점수`, `${p}년 등급`, `${year}년 점수`, `${year}년 등급`,
    "최종 점수", "최종 등급", "직급 Target", ...(cols.next ? ["다음 등급까지"] : []), "가점",
  ];
}

export function linesCsv<R extends OrgRow>(list: readonly MemberLine<R>[], year: number, cols: LineColumns): CsvTable {
  const p = year - 1;
  return {
    header: [
      "이름", "사번", ...(cols.team ? ["팀"] : []), "기술분야", "직급", `${year}년 응시`, `${p}년 점수`, `${p}년 등급`, `${year}년 점수`, `${year}년 등급`,
      "최종 점수", "최종 등급", "결정 기준", "직급 Target", ...(cols.next ? ["다음 등급까지"] : []), "가점",
    ],
    rows: list.map((l) => [
      l.member.name, l.member.empNo, ...(cols.team ? [l.team] : []), l.fieldAssumed ? `${l.field} (임시 배정)` : l.field, l.rank, l.attended ? "응시" : "미응시",
      scoreCell(l.result.prevScore), l.result.prevGrade ?? "-", scoreCell(l.result.curScore), l.result.curGrade ?? "-",
      scoreCell(l.result.resultScore), l.result.resultGrade ?? "-", l.basisText || "-",
      l.target ? `${l.target} (${l.member.targetGrade} 이상)` : "-", ...(cols.next ? [l.next] : []), l.bonus,
    ]),
  };
}
