// 기술분야별 핵심스킬 성숙도 (v2 Ⅲ-2 ② 4 · ④ 담당 · ⑤ 팀 같은 산식, Ⅲ-4 M18 · M21 · M22)
// · 레이더 위 = 기술분야 평균 점수(M18): 그 분야 응시자 최종 점수 평균. 여러 분야를 합친 평균은 내지 않는다
// · 꼭짓점 = 핵심스킬 성숙도(M21): 범위 안 그 분야 응시자의 스킬 정답률(skillRates) 평균. 문항이 없는(미매핑) 스킬은 skillRates에 없어 축에서 빠진다
// · 다운로드 = M21 + 수준 인원(M22): 구성원별 정답률 ≥ 75 강점 · 50~75 보완 · < 50 집중 보완
// 분야마다 핵심스킬이 달라 분야 간 합산 · 비교는 하지 않는다
import { SKILL_COMPLEMENT_MIN, SKILL_STRENGTH_MIN, skillLevel, type SkillLevel } from "../certRules.ts";
import { meanOf } from "../dashboardModel.ts";
import { formatAverage } from "../scoreDisplay.ts";
import { byField, pct } from "./aggregate.ts";
import type { FieldLevel, MemberRow } from "./contract.ts";
import { isAttended } from "./segments.ts";

/** 핵심스킬이 이 수보다 적으면 레이더 대신 가로 막대(v2 D87 「2개 이하」) */
export const RADAR_MIN_SKILLS = 3;
export const SKILL_LEVELS: readonly SkillLevel[] = ["강점", "보완", "집중 보완"];
/** 수준 구간 글자(다운로드 머리 · 화면 주석) */
export const SKILL_LEVEL_RANGE: Readonly<Record<SkillLevel, string>> = {
  강점: `${SKILL_STRENGTH_MIN} 이상`,
  보완: `${SKILL_COMPLEMENT_MIN}~${SKILL_STRENGTH_MIN}`,
  "집중 보완": `${SKILL_COMPLEMENT_MIN} 미만`,
};

export interface SkillMaturity {
  skill: string;
  /** 정답률 평균(0~100). 정답률이 있는 응시자가 없으면 null */
  rate: number | null;
  /** 이 스킬 정답률이 있는 응시자 */
  measuredRows: MemberRow[];
  levels: Record<SkillLevel, MemberRow[]>;
}

export interface FieldMaturity {
  key: string;
  /** 그 분야 응시자(레이더를 누르면 이 명단) */
  attendedRows: MemberRow[];
  /** 평균 점수(M18). 점수가 있는 응시자가 없으면 null */
  meanScore: number | null;
  /** 「65.3」 (점수 표시 규칙, 버림) */
  meanText: string;
  /** 처음 나온 순서. 분야 안에서 늘 같은 축 순서 */
  skills: SkillMaturity[];
  shape: "radar" | "bars" | "none";
}

const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

export function fieldMaturity(key: string, rows: readonly MemberRow[]): FieldMaturity {
  const attendedRows = rows.filter(isAttended);
  const scores = attendedRows.flatMap((r) => (finite(r.finalScore) ? [r.finalScore] : []));
  const acc = new Map<string, { values: number[]; measuredRows: MemberRow[]; levels: Record<SkillLevel, MemberRow[]> }>();
  for (const r of attendedRows) {
    for (const [skill, v] of Object.entries(r.skillRates ?? {})) {
      if (!finite(v)) continue;
      const a = acc.get(skill) ?? { values: [], measuredRows: [], levels: { 강점: [], 보완: [], "집중 보완": [] } };
      a.values.push(v);
      a.measuredRows.push(r);
      a.levels[skillLevel(v)].push(r);
      acc.set(skill, a);
    }
  }
  const skills = [...acc].map(([skill, a]) => ({ skill, rate: meanOf(a.values), measuredRows: a.measuredRows, levels: a.levels }));
  return {
    key,
    attendedRows,
    meanScore: meanOf(scores),
    meanText: oneDecimal(formatAverage(scores)),
    skills,
    shape: !skills.length ? "none" : skills.length < RADAR_MIN_SKILLS ? "bars" : "radar",
  };
}

/** v2 「소수점 한 자리」: 63 → 63.0 (formatAverage는 끝 0을 뺀다) */
export const oneDecimal = (text: string): string => (/^-?\d+$/.test(text) ? `${text}.0` : text);

/** 범위 안 기술분야마다(층위 순서). 응시자가 없는 분야도 카드는 둔다(「응시자 없음」) */
export const skillMaturity = (rows: readonly MemberRow[], level: FieldLevel): FieldMaturity[] => byField(rows, level).map((g) => fieldMaturity(g.key, g.rows));

/** 꼭짓점 · 막대 숫자(소수 한 자리, % 없음) */
export const maturityText = (v: number | null): string => pct(v).replace("%", "");

export const MATURITY_TABLE_HEAD = [
  "기술분야",
  "핵심스킬",
  "응시자 수",
  "평균 정답률(%)",
  `강점(${SKILL_LEVEL_RANGE.강점})`,
  `보완(${SKILL_LEVEL_RANGE.보완})`,
  `집중 보완(${SKILL_LEVEL_RANGE["집중 보완"]})`,
] as const;

/** 데이터 다운로드: 기술분야 · 핵심스킬 · 응시자 수 · 평균 정답률 · 강점 / 보완 / 집중 보완 인원 (v2 D60). 스킬이 없는 분야는 넣지 않는다 */
export function maturityTable(fields: readonly FieldMaturity[]): string[][] {
  return [
    [...MATURITY_TABLE_HEAD],
    ...fields.flatMap((f) =>
      f.skills.map((s) => [f.key, s.skill, String(s.measuredRows.length), s.rate === null ? "" : maturityText(s.rate), ...SKILL_LEVELS.map((l) => String(s.levels[l].length))]),
    ),
  ];
}
