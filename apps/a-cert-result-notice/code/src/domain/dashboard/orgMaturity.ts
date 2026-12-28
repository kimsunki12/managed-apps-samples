// ④ 담당 · ⑤ 팀 「핵심스킬 성숙도」 카드 계산 (11/9 v2 Ⅲ-2 ④ 7 · ⑤ 5, Ⅲ-4 M18 · M21 · M22)
// · 레이더 위 = 범위 응시자의 그 기술분야 평균 점수(M18), 괄호 = 같은 기술분야 전사 M18
// · 꼭짓점 = 범위 응시자의 핵심스킬 정답률 평균(M21), 점선 = 같은 기술분야 전사 M21
// · 범위 안에 응시자가 있는 기술분야만, 분야 간 합산 · 비교는 하지 않는다. 문항이 없는(미매핑) 스킬은 skillRates에 없어 축에서 빠진다
// ② 화면(ⓑ skillMaturity.ts)과 같은 산식이다. ⓑ 파일이 공용으로 들어오면 그 함수로 바꿀 수 있다(전사 비교만 여기서 더한다)
import { SKILL_COMPLEMENT_MIN, SKILL_STRENGTH_MIN, skillLevel, type SkillLevel } from "../certRules.ts";
import { tenthText } from "../dashboardModel.ts";
import {
  hasSkill, isAttended, scoreAverage, skillAverage, skillsOf, type CsvTable, type OrgRow, type ScoreAverage, type SkillValue,
} from "./orgCommon.ts";

/** 핵심스킬이 이 수보다 적으면 레이더 대신 가로 막대(v2 D87 「2개 이하」, ⓑ RADAR_MIN_SKILLS와 같은 값) */
export const RADAR_MIN_SKILLS = 3;

export interface MaturityAxis<R> {
  skill: string;
  /** 범위 응시자 평균 */
  value: SkillValue;
  /** 꼭짓점 글자(소수 첫째 자리) */
  text: string;
  /** 같은 기술분야 전사 응시자 평균 (점선) */
  company: SkillValue;
  companyText: string;
  /** 이 스킬 정답률이 있는 범위 응시자 */
  members: R[];
  /** 수준 인원(M22): 강점 75 이상 · 보완 50~75 · 집중 보완 50 미만 */
  levels: Record<SkillLevel, R[]>;
}

export interface FieldMaturity<R> {
  field: string;
  /** 범위 안 그 분야 응시자 (④ 레이더 제목을 누르면 이 명단) */
  attended: R[];
  /** 범위 안 그 분야 대상자 전원(미응시 포함). ⑤ 팀 상세에서 레이더 타일을 누르면 이 명단(v2 787행 「해당 기술분야 팀원 명단」, J77) */
  members: R[];
  avg: ScoreAverage;
  companyAvg: ScoreAverage;
  axes: MaturityAxis<R>[];
  shape: "radar" | "bars" | "none";
}

const axisText = (v: SkillValue): string => (v.rate === null ? "-" : tenthText(v.rate));

/** rows = 범위(담당 · 팀) 행, companyRows = 담당 · 팀 필터만 뺀 같은 연도 전사 행. fieldOf · companyFieldOf는 같은 층위.
 *  순서 = 응시 인원 내림차순, 같으면 분야 순서 */
export function fieldMaturities<R extends OrgRow, C extends OrgRow>(
  rows: readonly R[], companyRows: readonly C[], fieldOf: (r: R) => string, companyFieldOf: (r: C) => string, fieldOrder: readonly string[],
): FieldMaturity<R>[] {
  const attended = rows.filter(isAttended);
  const fields = [...new Set(attended.map(fieldOf).filter((f) => f))];
  const idx = (f: string) => (fieldOrder.includes(f) ? fieldOrder.indexOf(f) : Number.MAX_SAFE_INTEGER);
  return fields
    .map((field) => {
      const mine = attended.filter((r) => fieldOf(r) === field);
      const company = companyRows.filter((r) => isAttended(r) && companyFieldOf(r) === field);
      const axes = skillsOf(mine).map((skill) => {
        const value = skillAverage(mine, skill);
        const comp = skillAverage(company, skill);
        const members = mine.filter((r) => hasSkill(r, skill));
        const levels: Record<SkillLevel, R[]> = { 강점: [], 보완: [], "집중 보완": [] };
        for (const r of members) levels[skillLevel(r.skillRates![skill])].push(r);
        return { skill, value, text: axisText(value), company: comp, companyText: axisText(comp), members, levels };
      });
      const shape: FieldMaturity<R>["shape"] = axes.length === 0 ? "none" : axes.length < RADAR_MIN_SKILLS ? "bars" : "radar";
      return { field, attended: mine, members: rows.filter((r) => fieldOf(r) === field), avg: scoreAverage(mine), companyAvg: scoreAverage(company), axes, shape };
    })
    .sort((a, b) => b.attended.length - a.attended.length || idx(a.field) - idx(b.field) || a.field.localeCompare(b.field, "ko"));
}

export const MATURITY_HEADER = [
  "기술분야", "응시자", "평균 점수", "전사 평균 점수", "핵심스킬", "성숙도(%)", "전사 성숙도(%)", "정답률 있는 응시자",
  `강점(${SKILL_STRENGTH_MIN} 이상)`, `보완(${SKILL_COMPLEMENT_MIN}~${SKILL_STRENGTH_MIN})`, `집중 보완(${SKILL_COMPLEMENT_MIN} 미만)`,
];

/** 카드 다운로드: 화면의 분야 · 축 값 그대로 + 수준 인원(M22) */
export function maturityCsv<R>(list: readonly FieldMaturity<R>[]): CsvTable {
  return {
    header: MATURITY_HEADER,
    rows: list.flatMap((f) => {
      const head = [f.field, String(f.attended.length), f.avg.text, f.companyAvg.text];
      if (!f.axes.length) return [[...head, "-", "-", "-", "0", "0", "0", "0"]];
      return f.axes.map((a) => [
        ...head, a.skill, a.text, a.companyText, String(a.members.length),
        String(a.levels.강점.length), String(a.levels.보완.length), String(a.levels["집중 보완"].length),
      ]);
    }),
  };
}
