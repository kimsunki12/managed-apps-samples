// 기술인증제 점수·등급·역량평가 규칙 (2026-10-22·10-23 Contoso 인재육성팀 확정 기준)
// 근거: 19_Contoso_기술인증제/01_요구사항.md 6.2·6.6·6.7절

import { add, cmp, dec, mul, roundHalfUp, sub, toNumber, type Dec } from "./exactDecimal.ts";
import { isVibeField } from "./vibeFields.ts";

// 바이브 대상 분야의 표기는 vibeFields.ts 한 곳에서만 정한다 (Contoso 표 SW(SE)·AA ↔ 처리 쪽 기본 SW(WEB)·SW(APP)·AA와 옛 이름 SW개발)
export { VIBE_FIELDS, isVibeField } from "./vibeFields.ts";

export type Grade = "무등급" | "Basic" | "Advanced" | "Expert";
export type SkillLevel = "강점" | "보완" | "집중 보완";
export type RankGroup = "junior" | "professional" | "leader";

export const GRADE_ORDER: Grade[] = ["무등급", "Basic", "Advanced", "Expert"];

/** 등급 하한 (이상·미만). 최종점수(소수 첫째 자리에서 반올림한 정수, J113)로 판정한다 (74.5 → 75 → Advanced, 74.45 → 74 → Basic) */
export const GRADE_FLOOR: Record<Grade, number> = { 무등급: 0, Basic: 60, Advanced: 75, Expert: 90 };

export const MAIN_WEIGHT_VIBE = 0.8;
export const CERT_BONUS = 5;
export const SCORE_CAP = 100;
/** 핵심스킬 수준 경계(이상): 정답률 75 이상 강점, 50 이상 보완, 그 아래 집중 보완 (명세 S-6, Contoso 확인 대기) */
export const SKILL_STRENGTH_MIN = 75;
export const SKILL_COMPLEMENT_MIN = 50;

export function gradeOf(score: number, floor: Record<Grade, number> = GRADE_FLOOR): Grade {
  if (score >= floor.Expert) return "Expert";
  if (score >= floor.Advanced) return "Advanced";
  if (score >= floor.Basic) return "Basic";
  return "무등급";
}

export interface ScoreInput {
  stdField: string;
  /** 본진단 원점수 (100점 만점) */
  mainRaw: number;
  /** 인사 정보 파일의 바이브코딩 점수 (이미 20점 만점 환산). 미응시는 null */
  vibeConverted: number | null;
  /** 직무별 가점 자격증을 1개 이상 보유 */
  hasBonusCert: boolean;
  /** 바이브 대상 여부. 생략하면 분야 이름으로 정한다(isVibeField). 바이브를 반영하지 않는 연도(결정기록 J73)는
   *  처리가 내보낸 isVibeTrack이나 isVibeFieldInYear(분야, 연도)를 넘긴다 */
  isVibe?: boolean;
}

/** 본진단 · 종합 · 가점 · 상한 전 합계는 반올림·버림 없는 정확한 값이다. 글자로 바꿀 때만 scoreDisplay.ts가 소수 첫째 자리로 줄인다.
 *  최종점수만 소수 첫째 자리에서 반올림한 정수다 (J113) */
export interface ScoreResult {
  isVibe: boolean;
  /** 본진단 원점수 × 가중치 (비대상 분야도 같은 순서) */
  mainWeighted: number;
  vibe: number;
  /** 가중 점수 + 바이브 (가점 전). 결과지·메일의 「종합점수」 */
  combined: number;
  certBonus: number;
  /** 가중 점수 + 바이브 + 가점 (상한 적용 전) */
  rawTotal: number;
  /** 상한을 적용한 합계를 소수 첫째 자리에서 반올림한 정수 (J113) */
  finalScore: number;
  grade: Grade;
  nextGrade: Grade | null;
  /** 다음 등급 하한 - 최종 점수. 화면·메일에는 scoreDisplay.ts가 소수 첫째 자리로 올려 쓴다 */
  pointsToNext: number | null;
}

/** 점수 계산의 기준값. 처리(Python)는 운영 기준표(Settings·Tracks·Grades)나 규칙 파일에서 읽는다.
 *  앱은 그 값을 알지 못하므로(규칙 파일의 rulesVersion만 안다) 생략하면 확정 기준(Contoso 2026-10-22·23)의 기본값을 쓴다.
 *  처리 값이 이 기본 규칙과 다르게 나온 후보자는 fromCandidate.ts가 처리 값을 그대로 보여 주고, 이 함수는 원점수에서 다시 계산할 때 쓴다 */
export interface ScoreMethod {
  /** 본진단 가중치. 생략하면 바이브 대상 분야 0.8, 그 밖은 1 */
  weight?: number;
  /** 인정 자격증 1개 이상일 때 더하는 가산점. 생략하면 5 */
  bonus?: number;
  /** 최종 점수 상한. 생략하면 100 */
  cap?: number;
  /** 바이브 대상자의 바이브 점수가 없을 때 더하는 값. 생략하면 0 (A6) */
  missingVibe?: number;
  /** 등급 하한. 생략하면 60·75·90 */
  gradeFloor?: Record<Grade, number>;
}

/** 처리(process_inputs.py)와 같은 순서로 계산하되 중간에 반올림하지 않는다 (D6 「A2」, 점수 규칙 명세 S-1).
 *  1) 원점수 × 가중치  2) + 바이브(대상자만) = 종합  3) + 가점 = 합계  4) 상한으로 자름  5) 소수 첫째 자리에서 반올림(J113)  6) 하한 이상이면 그 등급
 *  7) 다음 등급까지의 점수 = 다음 하한 - 최종 점수.
 *  JS 숫자를 십진수로 풀어 BigInt로 계산하므로 부동소수점 오차가 없다 (tests/scoreParity.test.ts가 고정 입력으로 확인한다) */
export function computeScore(input: ScoreInput, method: ScoreMethod = {}): ScoreResult {
  const isVibe = input.isVibe ?? isVibeField(input.stdField);
  const weight = method.weight ?? (isVibe ? MAIN_WEIGHT_VIBE : 1);
  const bonus = input.hasBonusCert ? method.bonus ?? CERT_BONUS : 0; // 개수와 무관
  const cap = method.cap ?? SCORE_CAP;
  const floor = method.gradeFloor ?? GRADE_FLOOR;
  const vibe = isVibe ? input.vibeConverted ?? method.missingVibe ?? 0 : 0;
  const measurable = [input.mainRaw, weight, bonus, cap, vibe, ...GRADE_ORDER.map((grade) => floor[grade])].every(Number.isFinite);
  if (!measurable) {
    // 숫자가 아닌 값이 섞이면 정확한 계산을 할 수 없다. 던지지 않고 일반 계산으로 화면이 깨지지 않게 한다
    const mainWeighted = input.mainRaw * weight;
    const combined = mainWeighted + vibe;
    const rawTotal = combined + bonus;
    const finalScore = Math.min(rawTotal, cap);
    const nextGrade = GRADE_ORDER.find((grade) => floor[grade] > finalScore) ?? null;
    return { isVibe, mainWeighted, vibe, combined, certBonus: bonus, rawTotal, finalScore, grade: gradeOf(finalScore, floor), nextGrade,
      pointsToNext: nextGrade ? floor[nextGrade] - finalScore : null };
  }
  const weighted = mul(dec(input.mainRaw), dec(weight));
  const combined = add(weighted, dec(vibe));
  const total = add(combined, dec(bonus));
  // J113(Contoso 12/2): 최종점수는 상한을 적용한 합계를 소수 첫째 자리에서 반올림(0.5 이상 올림)한 정수다. 등급 · 다음 등급까지 남은 점수도 이 값으로 정한다
  const final: Dec = roundHalfUp(cmp(total, dec(cap)) > 0 ? dec(cap) : total, 0);
  const grade = [...GRADE_ORDER].reverse().find((name) => cmp(final, dec(floor[name])) >= 0) ?? "무등급";
  const nextGrade = GRADE_ORDER.find((name) => cmp(dec(floor[name]), final) > 0) ?? null;
  return {
    isVibe, mainWeighted: toNumber(weighted), vibe, combined: toNumber(combined), certBonus: bonus, rawTotal: toNumber(total),
    finalScore: toNumber(final), grade, nextGrade, pointsToNext: nextGrade ? toNumber(sub(dec(floor[nextGrade]), final)) : null,
  };
}

/** 핵심스킬 정답률(%) = 득점 ÷ 배점 × 100. 배점이 0이면(문항 없음) null → 방사형 축에서 뺀다.
 *  차트 그리기용 실수 값이다. 수준 판정과 글자 표시는 skillLevelOf·scoreDisplay.ts의 formatSkillRate가 정확한 값으로 한다 */
export function skillRate(earned: number, max: number): number | null {
  if (max <= 0) return null;
  return (earned / max) * 100;
}

export function skillLevel(rate: number): SkillLevel {
  if (rate >= SKILL_STRENGTH_MIN) return "강점";
  if (rate >= SKILL_COMPLEMENT_MIN) return "보완";
  return "집중 보완";
}

/** 득점·배점으로 수준을 정확히 판정한다 (정답률을 먼저 나누지 않아 부동소수점 오차가 끼지 않는다). 배점이 0 이하이거나 숫자가 아니면 null.
 *  결과지·화면의 스킬 수준 이름은 이 함수 하나에서 나온다. 처리(Python)의 level(강점·집중 보완·최우선 보완)과는 이름 체계가 달라 그대로 쓰지 않는다 (D7) */
export function skillLevelOf(earned: number, max: number): SkillLevel | null {
  if (!Number.isFinite(earned) || !Number.isFinite(max) || max <= 0) return null;
  const scaled = mul(dec(earned), dec(100));
  if (cmp(scaled, mul(dec(max), dec(SKILL_STRENGTH_MIN))) >= 0) return "강점";
  if (cmp(scaled, mul(dec(max), dec(SKILL_COMPLEMENT_MIN))) >= 0) return "보완";
  return "집중 보완";
}

/** 내부 직급 코드는 세 번째 글자가 직급이다. KGS 이하는 Jr.Specialist·Specialist에 포함 (02 E3, 2026-10-28 고객 담당자) */
const INTERNAL_RANK: Record<string, string> = { KGP: "Professional", KGS: "Specialist", KGJ: "Jr.Specialist", KGA: "Associate" };
const KNOWN_RANK = /professional|specialist|associate/i;

export function normalizeRank(rank: string): string {
  return INTERNAL_RANK[rank.trim().toUpperCase()] ?? rank;
}

/** 직급 구분. 리더 여부가 우선한다 */
export function rankGroupOf(rank: string, isLeader: boolean): RankGroup {
  if (isLeader) return "leader";
  return /professional/i.test(normalizeRank(rank)) ? "professional" : "junior";
}

/** 직급 구분에 쓴 가정 (09 M2 D4). 리더 여부가 없거나(null) 직급이 표에 없는 값이면 기본 구분으로 보고 그 사실을 남긴다 */
export function rankAssumptions(rank: string, isLeader: boolean | null): string[] {
  const notes: string[] = [];
  if (isLeader === null) notes.push("리더 여부 자료 없음 → 리더 아님으로 봄");
  if (!isLeader && !KNOWN_RANK.test(normalizeRank(rank))) notes.push(`직급 「${rank}」 → Jr.Specialist·Specialist 기준으로 봄`);
  return notes;
}

export const RANK_GROUP_LABEL: Record<RankGroup, string> = {
  junior: "Jr.Specialist · Specialist",
  professional: "Professional",
  leader: "리더(팀장·담당)",
};

/** Target 등급: 직급별 일괄 (Jr.Specialist·Specialist → Basic, Professional·리더 → Advanced) */
export function targetGrade(group: RankGroup): Grade {
  return group === "junior" ? "Basic" : "Advanced";
}

export function targetAchieved(grade: Grade, group: RankGroup): boolean {
  return GRADE_ORDER.indexOf(grade) >= GRADE_ORDER.indexOf(targetGrade(group));
}

export type CompetencyLevel = "미흡" | "개선필요" | "양호" | "우수" | "탁월";
export const COMPETENCY_SCALE: CompetencyLevel[] = ["미흡", "개선필요", "양호", "우수", "탁월"];

/** 역량평가 반영 표 (기술전문성 행): 등급 × 직급 → 척도. 요청서 1-2 A표 「기본 점수」 열 (Contoso 2026-11-09) */
const COMPETENCY_TABLE: Record<RankGroup, Record<Grade, CompetencyLevel>> = {
  junior: { 무등급: "개선필요", Basic: "양호", Advanced: "우수", Expert: "탁월" },
  professional: { 무등급: "미흡", Basic: "개선필요", Advanced: "양호", Expert: "탁월" },
  leader: { 무등급: "미흡", Basic: "개선필요", Advanced: "양호", Expert: "탁월" },
};

/** 멀티스킬 가점 (요청서 1-2 B). 주 기술분야 Target 달성 + 26년 타 기술분야 Advanced 이상이면 +1, 최대 5점.
 *  J113(Contoso 고객 담당자 12/2 요청 5): 타 기술분야 기준을 Basic 이상에서 Advanced 이상으로 올렸다. Basic · 무등급은 B1-2(가점 없음) */
export const MULTISKILL_BONUS = 1;
export const MULTISKILL_MIN_GRADE: Grade = "Advanced";
export const COMPETENCY_MAX_POINTS = 5;

export function competencyOf(grade: Grade, group: RankGroup): { level: CompetencyLevel; points: number } {
  const level = COMPETENCY_TABLE[group][grade];
  return { level, points: COMPETENCY_SCALE.indexOf(level) + 1 };
}

/** 요청서 1-2 A표 「멀티스킬 취득 시」 열: 기본 점수 + 1(최대 5점). 주 기술분야 Target 미달 등급은 가점이 없어 null */
export function multiskillCompetencyOf(grade: Grade, group: RankGroup): { level: CompetencyLevel; points: number } | null {
  if (!targetAchieved(grade, group)) return null;
  const points = Math.min(COMPETENCY_MAX_POINTS, competencyOf(grade, group).points + MULTISKILL_BONUS);
  return { level: COMPETENCY_SCALE[points - 1], points };
}

/** 직급 구분 한 줄의 점수표 (기본 점수 + 멀티스킬 취득 시 점수. Target 미달 등급의 multiskill은 null) */
export function competencyRow(group: RankGroup): {
  grade: Grade; level: CompetencyLevel; points: number; multiskill: { level: CompetencyLevel; points: number } | null;
}[] {
  return GRADE_ORDER.map((g) => ({ grade: g, ...competencyOf(g, group), multiskill: multiskillCompetencyOf(g, group) }));
}

/** 역량평가 반영 연도 (2026-10-28 고객 담당자, 01_요구사항 6.2.1): 직전년도와 올해 최종등급 중 높은 쪽.
 *  같으면 올해, 직전년도(year - 1) 기록이 없으면 올해. 그보다 오래된 기록은 반영하지 않는다 */
export function reflectedGrade(
  year: number, grade: Grade, lastYear: { year: number; grade: Grade } | null,
): { year: number; grade: Grade } {
  if (lastYear && lastYear.year === year - 1 && GRADE_ORDER.indexOf(lastYear.grade) > GRADE_ORDER.indexOf(grade)) {
    return { year: lastYear.year, grade: lastYear.grade };
  }
  return { year, grade };
}

/** 가중치는 표시만 한다 (계산에 쓰지 않음) */
export function techWeightPct(group: RankGroup): number {
  return group === "leader" ? 10 : 16;
}
