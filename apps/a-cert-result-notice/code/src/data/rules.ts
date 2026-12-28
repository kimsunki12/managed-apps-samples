import { STD_FIELD_ORDER } from "../domain/fields.ts";
import { PYTHON_VIBE_TRACKS, isVibeField } from "../domain/vibeFields.ts";

export interface ScoreRules {
  rulesVersion: number;
  gradeCuts: { Expert: number; Advanced: number; Basic: number };
  weights: Record<string, number>;
  certificateBonus: number;
  scoreCap: number;
  retentionYears: number;
}
export interface RulesRecord { rules: ScoreRules; savedBy: string; savedAt: string; note: string }

export const RULES_FILE = "contoso-rules.json";
/** 바이브코딩 대상 직무의 본진단 비중 기본값 (Contoso 표: 본진단 80% + 바이브 20점) */
const VIBE_TRACK_WEIGHT = 0.8;

/** 표준 기술분야명의 본진단 가중치 기본값. 바이브 대상(vibeFields.ts가 정한다)은 0.8, 그 밖은 1이다. 변환기가 기준표 Tracks에 쓰는 값과 같다 */
export function defaultStandardWeight(field: string): number {
  return isVibeField(field) ? VIBE_TRACK_WEIGHT : 1;
}

// 처리(process_inputs.py)는 규칙의 직무 이름을 NFKC로 정규화하고 앞뒤 공백을 떼어 읽는다. 이름을 견줄 때도 같은 기준을 쓴다
function ruleKey(name: string): string {
  return name.normalize("NFKC").trim();
}

/**
 * 규칙에 본진단 가중치가 없는 표준 기술분야명 (표준명 목록 순서).
 * 처리는 규칙 파일이 붙으면 기준표 Tracks의 모든 직무 이름이 규칙에 있어야 하고, 없으면 「{직무}: 규칙에 가중치가 없습니다」(INVALID_RULES)로 멈춘다
 */
export function missingStandardFields(rules: Pick<ScoreRules, "weights">): string[] {
  const present = new Set(Object.keys(rules.weights).map(ruleKey));
  return STD_FIELD_ORDER.filter((field) => !present.has(ruleKey(field)));
}

/**
 * 없는 표준 기술분야명만 기본값으로 채운다. 저장된 값은 덮지 않고 기존 이름(SW개발·Cloud 등)도 지우지 않는다.
 * 채울 것이 없으면 같은 규칙을 그대로 돌려주므로 몇 번을 채워도 결과가 같다
 */
export function withStandardFieldWeights(rules: ScoreRules): ScoreRules {
  const missing = missingStandardFields(rules);
  if (!missing.length) return rules;
  return { ...rules, weights: { ...rules.weights, ...Object.fromEntries(missing.map((field) => [field, defaultStandardWeight(field)])) } };
}

export const DEFAULT_RULES: ScoreRules = withStandardFieldWeights({
  rulesVersion: 0,
  gradeCuts: { Expert: 90, Advanced: 75, Basic: 60 },
  // 표준 기술분야명은 모두 withStandardFieldWeights가 채운다(바이브 대상 0.8 · 그 밖 1). 여기에는 옛 표기만 둔다:
  // 처리의 바이브 대상은 SW(WEB)·SW(APP)·AA(DEFAULT_VIBE_TRACKS)이고, 옛 입력·목업이 쓰는 SW개발도 같은 대상(LEGACY_VIBE_TRACKS)으로 받는다.
  // 이름은 vibeFields.ts에서만 온다
  weights: Object.fromEntries(PYTHON_VIBE_TRACKS.map((track) => [track, VIBE_TRACK_WEIGHT])),
  certificateBonus: 5, scoreCap: 100, retentionYears: 2,
});

/**
 * 첫 저장본과 견줄 기본값. 그 버전에 있는 직무 이름만 견준다.
 * 표준 분야명 채움 이전에 저장된 버전이 기본값에만 있는 이름 수십 개를 「→ 없음」으로 내놓지 않게 한다
 */
export function defaultsFor(rules: ScoreRules): ScoreRules {
  const kept = new Set(Object.keys(rules.weights));
  return { ...DEFAULT_RULES, weights: Object.fromEntries(Object.entries(DEFAULT_RULES.weights).filter(([name]) => kept.has(name))) };
}

/**
 * 바이브 대상 직무인데 본진단 가중치가 1(100%)인 이름. 그대로 처리하면 본진단 100%에 바이브가 더해져 점수가 부풀려지므로
 * 처리는 VIBE_WEIGHT_NOT_REDUCED로 멈추고, 규칙 화면은 새 버전 저장을 막고 저장된 규칙에 남아 있으면 알린다.
 * validateRules에 넣지 않는 까닭: 이미 저장된 버전을 읽을 때(loadRulesHistory)도 validateRules를 써서, 옛 버전이 있으면 규칙 화면 전체가 막힌다
 */
export function vibeWeightProblems(rules: Pick<ScoreRules, "weights">): string[] {
  return Object.entries(rules.weights).filter(([name, value]) => isVibeField(ruleKey(name)) && value === 1).map(([name]) => name);
}

/**
 * 바이브 대상이 아닌 직무인데 본진단 가중치가 1(100%)이 아닌 이름. 그대로 처리하면 바이브 없이 본진단 일부만 받아 점수가 깎이므로
 * 처리는 NON_VIBE_WEIGHT_REDUCED로 멈추고, 규칙 화면은 새 버전 저장을 막고 저장된 규칙에 남아 있으면 알린다.
 * 결정기록 J69: SW(BA)를 바이브 대상에서 뺐으므로 J66 때 저장한 SW(BA) 0.8이 여기에 걸린다. validateRules에 넣지 않는 까닭은 vibeWeightProblems와 같다
 */
export function nonVibeWeightProblems(rules: Pick<ScoreRules, "weights">): string[] {
  return Object.entries(rules.weights).filter(([name, value]) => !isVibeField(ruleKey(name)) && Number.isFinite(value) && value !== 1).map(([name]) => name);
}

export function validateRules(rules: ScoreRules): string[] {
  const errors: string[] = [];
  const { Expert, Advanced, Basic } = rules.gradeCuts;
  if (![Expert, Advanced, Basic].every(Number.isFinite) || !(Expert > Advanced && Advanced > Basic && Basic > 0 && Expert <= 100))
    errors.push("등급 하한은 Expert > Advanced > Basic > 0 이고 Expert는 100 이하여야 합니다.");
  const tracks = Object.entries(rules.weights);
  if (!tracks.length || tracks.some(([name, value]) => !name.trim() || !Number.isFinite(value) || value <= 0 || value > 1))
    errors.push("직무별 본진단 가중치는 0 초과 1 이하여야 합니다.");
  if (!Number.isFinite(rules.certificateBonus) || rules.certificateBonus < 0 || rules.certificateBonus > 20) errors.push("자격증 가산점은 0~20점이어야 합니다.");
  if (!Number.isFinite(rules.scoreCap) || rules.scoreCap < 1 || rules.scoreCap > 1000) errors.push("최고 점수는 1~1000이어야 합니다.");
  if (!Number.isInteger(rules.retentionYears) || rules.retentionYears < 1 || rules.retentionYears > 10) errors.push("등급 유지 기간은 1~10년의 정수여야 합니다.");
  return errors;
}

export function rulesFileText(rules: ScoreRules): string {
  const errors = validateRules(rules);
  if (errors.length || !Number.isInteger(rules.rulesVersion) || rules.rulesVersion < 1) throw new Error(errors[0] ?? "규칙 버전이 필요합니다.");
  return JSON.stringify({ rulesVersion: rules.rulesVersion, gradeCuts: rules.gradeCuts, weights: rules.weights,
    certificateBonus: rules.certificateBonus, scoreCap: rules.scoreCap, retentionYears: rules.retentionYears });
}

export function describeRuleChanges(before: ScoreRules, after: ScoreRules): string[] {
  const changes: string[] = [];
  for (const grade of ["Expert", "Advanced", "Basic"] as const)
    if (before.gradeCuts[grade] !== after.gradeCuts[grade]) changes.push(`${grade} 하한 ${before.gradeCuts[grade]} → ${after.gradeCuts[grade]}`);
  for (const track of new Set([...Object.keys(before.weights), ...Object.keys(after.weights)]))
    if (before.weights[track] !== after.weights[track]) changes.push(`${track} 가중치 ${before.weights[track] ?? "없음"} → ${after.weights[track] ?? "없음"}`);
  if (before.certificateBonus !== after.certificateBonus) changes.push(`자격증 가산점 ${before.certificateBonus} → ${after.certificateBonus}`);
  if (before.scoreCap !== after.scoreCap) changes.push(`최고 점수 ${before.scoreCap} → ${after.scoreCap}`);
  if (before.retentionYears !== after.retentionYears) changes.push(`등급 유지 ${before.retentionYears}년 → ${after.retentionYears}년`);
  return changes;
}

/** 규칙을 저장하지 않는 이유(없으면 null). 저장 이력이 없으면 값을 바꾸지 않아도 기본값을 v1로 저장할 수 있다.
 * 처리는 저장된(고정된) 규칙이 있어야 시작하며, 처리 중에 기본값으로 넘어가지 않는다. 이력이 있으면 변경 없는 새 버전은 막는다 */
export function rulesSaveRefusal(hasHistory: boolean, changes: readonly string[]): string | null {
  return hasHistory && !changes.length ? "변경된 값이 없습니다." : null;
}

/** 규칙 화면의 입력 초안. 칸마다 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export interface RulesDraft {
  Expert: string; Advanced: string; Basic: string;
  certificateBonus: string; scoreCap: string; retentionYears: string;
  weights: Record<string, string>;
}

/** 규칙 → 입력 초안. 규칙에 없는 표준 분야명은 기본값으로 채워서 입력칸이 모두 나오게 한다(저장된 값은 그대로) */
export function toRulesDraft(rules: ScoreRules): RulesDraft {
  const filled = withStandardFieldWeights(rules);
  return {
    Expert: String(filled.gradeCuts.Expert), Advanced: String(filled.gradeCuts.Advanced), Basic: String(filled.gradeCuts.Basic),
    certificateBonus: String(filled.certificateBonus), scoreCap: String(filled.scoreCap), retentionYears: String(filled.retentionYears),
    weights: Object.fromEntries(Object.entries(filled.weights).map(([name, value]) => [name, String(value)])),
  };
}

export function fromRulesDraft(draft: RulesDraft, version: number): ScoreRules {
  return {
    rulesVersion: version,
    gradeCuts: { Expert: Number(draft.Expert), Advanced: Number(draft.Advanced), Basic: Number(draft.Basic) },
    weights: Object.fromEntries(Object.entries(draft.weights).map(([name, value]) => [name, Number(value)])),
    certificateBonus: Number(draft.certificateBonus), scoreCap: Number(draft.scoreCap), retentionYears: Number(draft.retentionYears),
  };
}

/** 입력칸 순서: 표준 분야명은 표준명 목록 순서로, 표준명이 아닌 이름(SW개발 같은 옛 표기)은 들어 있던 순서로 뒤에 둔다 */
export function weightNamesInOrder(weights: Record<string, unknown>): { standard: string[]; other: string[] } {
  const standard = STD_FIELD_ORDER.filter((field) => Object.hasOwn(weights, field));
  const known = new Set(standard);
  return { standard, other: Object.keys(weights).filter((name) => !known.has(name)) };
}
