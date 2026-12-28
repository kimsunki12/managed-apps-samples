// 03 성장경로 가이드 ① 분야 안에서의 성장 (2026-10-29 최종 결과지 시안)
// 개인별 값은 분야명·현재 등급·다음 목표 셋뿐이다. 등급 구간 점수와 전문가 성장 Track(Tech Master → Tech Director)은 모두 고정 문구
// Tech Master 이후는 다루지 않는다 (Contoso 확정). 현재 등급이 Expert이면 다음 목표 표시는 Tech Master 칸에 붙는다
// 본인 점수 「현재 NN점」은 결과지가 최종 점수 값으로 붙인다
import { GRADE_FLOOR, GRADE_ORDER, type Grade } from "./certRules.ts";

export type NextGoal = Exclude<Grade, "무등급"> | "Tech Master";
export type StepState = "current" | "next" | "other";

export interface GrowthStep {
  grade: Grade;
  /** 등급 구간 (고정 문구) */
  range: string;
  state: StepState;
}

export interface GrowthTrack {
  /** 계단 오른쪽 화살표 문구 */
  via: string;
  master: { title: string; sub: string };
  director: { title: string; sub: string };
}

export interface GrowthPath {
  /** 표준 기술분야명 */
  field: string;
  grade: Grade;
  nextGoal: NextGoal;
  steps: GrowthStep[];
  track: GrowthTrack;
}

export interface GrowthInput {
  /** 표준 기술분야명 (SW(WEB), PM, Cloud …) */
  field: string;
  grade: Grade;
}

export function nextGoalOf(grade: Grade): NextGoal {
  const i = GRADE_ORDER.indexOf(grade);
  return i + 1 < GRADE_ORDER.length ? (GRADE_ORDER[i + 1] as NextGoal) : "Tech Master";
}

// J109(Contoso 11/30 메일 2-②): 01-① 등급 막대와 같은 기준으로 모든 등급을 시작점만 쓴다. 무등급도 「~59점」이 아니라 「0점~」
const rangeOf = (grade: Grade) => `${GRADE_FLOOR[grade]}점~`;

export function buildGrowthPath(g: GrowthInput): GrowthPath {
  const nextGoal = nextGoalOf(g.grade);
  const steps: GrowthStep[] = GRADE_ORDER.map((grade) => ({
    grade,
    range: rangeOf(grade),
    state: grade === g.grade ? "current" : grade === nextGoal ? "next" : "other",
  }));
  return {
    field: g.field,
    grade: g.grade,
    nextGoal,
    steps,
    track: {
      via: "Expert 中 선발",
      master: { title: "Tech Master", sub: `(${g.field} 분야)` },
      director: { title: "Tech Director", sub: "(전문위원)" },
    },
  };
}
