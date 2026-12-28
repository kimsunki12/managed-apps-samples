// 대시보드 기준값 (v2 A138-2 · F157 · F169: 산식 기준값을 설정값으로). 화면 · 카드 다운로드 · 전체 구성원 다운로드가 모두 이 값을 읽는다.
// - 대시보드만의 기준값(직급 Target · 점수 분포 구간)은 「관리」 탭 「대시보드 기준값」에서 고친다. 기본값은 코드 상수(DEFAULT_DASHBOARD_THRESHOLDS),
//   저장할 때마다 CONTOSO/_settings에 dashboard-thresholds-vN.json 새 버전(특수 직급 사번 excludedEmployees.ts와 같은 방식). 읽기 · 저장은 data/sharepoint.ts
//   적용 규칙: 저장본 없음 → 기본값 / 저장본 있음 → 저장본 / 읽기 실패 → 기본값 + 대시보드 안내 줄
// - 등급 하한 · 바이브 반영 비율은 대시보드에서 고치지 않는다. 결과지 · 처리와 값이 달라지면 안 되므로 「점수 규칙」(data/rules.ts, 관리 탭 「점수 규칙」)
//   최신 저장본을 읽어 그대로 쓰고(없으면 규칙 기본값), 「관리」 탭에는 읽기 전용으로 보여 준다.
// - 결과지의 Target(certRules.ts targetGrade)과 처리 값은 바꾸지 않는다. 여기 Target을 바꾸면 대시보드 · 다운로드의 Target만 바뀐다.
import { DEFAULT_RULES, type ScoreRules } from "../../data/rules.ts";
import type { Grade } from "../certRules.ts";
import { isVibeField, vibeEnabledInYear } from "../vibeFields.ts";
import { RANK_TIERS, type RankTier, type TargetGrade } from "./contract.ts";

export const TARGET_GRADES: readonly TargetGrade[] = ["Basic", "Advanced", "Expert"];

/** 대시보드에서 고칠 수 있는 기준값 */
export interface DashboardThresholdValues {
  /** 직급 3구분별 Target 등급 */
  tierTargets: Record<RankTier, TargetGrade>;
  /** 점수 분포 구간 경계(0 … 100, 오름차순). 구간은 [앞, 뒤)이고 마지막 구간만 100을 포함한다 */
  scoreBinEdges: number[];
}

/** 코드 기본값: Jr.Specialist · Specialist → Basic, Professional(리더 포함) → Advanced / 20점 단위 5구간(v2 D90 · M20) */
export const DEFAULT_DASHBOARD_THRESHOLDS: Readonly<DashboardThresholdValues> = Object.freeze({
  tierTargets: Object.freeze({ "Jr.Specialist": "Basic", Specialist: "Basic", Professional: "Advanced" }) as Record<RankTier, TargetGrade>,
  scoreBinEdges: Object.freeze([0, 20, 40, 60, 80, 100]) as number[],
});

export const DASHBOARD_THRESHOLDS_SECTION = "대시보드 기준값";
export const dashboardThresholdsFileName = (version: number) => `dashboard-thresholds-v${version}.json`;
const FILE_NAME = /^dashboard-thresholds-v([1-9]\d*)\.json$/;
/** 파일 이름의 버전. 이 모양이 아니면 null (같은 폴더의 다른 설정 파일은 무시한다) */
export function dashboardThresholdsFileVersion(name: string): number | null {
  const m = FILE_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

export interface DashboardThresholdsRecord extends DashboardThresholdValues {
  version: number;
  savedBy: string;
  savedAt: string;
  note: string;
}

const MAX_BINS = 20;

/** 입력 검사. 구간: 정수, 0으로 시작해 100으로 끝나는 엄격한 오름차순, 구간 1~20개. Target: Basic · Advanced · Expert 중 하나 */
export function thresholdProblems(values: { tierTargets?: unknown; scoreBinEdges?: unknown }): string[] {
  const problems: string[] = [];
  const edges = values.scoreBinEdges;
  if (!Array.isArray(edges) || edges.some((e) => typeof e !== "number" || !Number.isFinite(e))) problems.push("점수 분포 구간 경계는 숫자 목록이어야 합니다.");
  else {
    if (edges.length < 2) problems.push("점수 분포 구간 경계는 0과 100을 포함해 2개 이상이어야 합니다.");
    else if (edges.length - 1 > MAX_BINS) problems.push(`점수 분포 구간은 ${MAX_BINS}개 이하여야 합니다.`);
    if (edges.some((e) => !Number.isInteger(e))) problems.push("점수 분포 구간 경계는 정수여야 합니다.");
    if (edges.length && (edges[0] !== 0 || edges[edges.length - 1] !== 100)) problems.push("점수 분포 구간은 0에서 시작해 100에서 끝나야 합니다.");
    if (edges.some((e, i) => i > 0 && e <= edges[i - 1])) problems.push("점수 분포 구간 경계는 작은 값부터 겹치지 않게 적어야 합니다(오름차순).");
  }
  const targets = values.tierTargets;
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) problems.push("직급 Target이 없습니다.");
  else for (const tier of RANK_TIERS) {
    const v = (targets as Record<string, unknown>)[tier];
    if (!TARGET_GRADES.includes(v as TargetGrade)) problems.push(`${tier} Target은 ${TARGET_GRADES.join(" · ")} 중 하나여야 합니다.`);
  }
  return problems;
}

/** 「0, 20, 40, 60, 80, 100」 같은 글 → 경계 목록. 쉼표 · 공백 · 가운뎃점 · 줄바꿈으로 나눈다 */
export function parseScoreBinEdges(text: string): { edges: number[]; problems: string[] } {
  const tokens = text.split(/[\s,·]+/).filter(Boolean);
  const bad = tokens.filter((t) => !/^-?\d+(\.\d+)?$/.test(t));
  if (bad.length) return { edges: [], problems: [`숫자가 아닌 값이 있습니다: ${bad.slice(0, 3).join(", ")}`] };
  const edges = tokens.map(Number);
  return { edges, problems: thresholdProblems({ tierTargets: DEFAULT_DASHBOARD_THRESHOLDS.tierTargets, scoreBinEdges: edges }) };
}
export const scoreBinEdgesText = (edges: readonly number[]): string => edges.join(", ");

/** 바뀐 점 (화면 미리 보기 · 변경 이력) */
export function describeThresholdChanges(before: DashboardThresholdValues, after: DashboardThresholdValues): string[] {
  const changes: string[] = [];
  for (const tier of RANK_TIERS)
    if (before.tierTargets[tier] !== after.tierTargets[tier]) changes.push(`${tier} Target ${before.tierTargets[tier]} → ${after.tierTargets[tier]}`);
  if (scoreBinEdgesText(before.scoreBinEdges) !== scoreBinEdgesText(after.scoreBinEdges))
    changes.push(`점수 분포 구간 ${before.scoreBinEdges.join("·")} → ${after.scoreBinEdges.join("·")}`);
  return changes;
}

/** 저장을 막는 이유. 처음 저장(v1)은 기본값과 같아도 저장할 수 있다(기본값을 확정) */
export function dashboardThresholdsSaveRefusal(hasLatest: boolean, changes: readonly string[], note: string, problems: readonly string[]): string | null {
  if (problems.length) return problems[0];
  if (hasLatest && !changes.length) return "바뀐 값이 없습니다.";
  if (!note.trim()) return "변경 사유를 적어 주세요.";
  return null;
}

const str = (value: unknown, label: string, version: number): string => {
  if (typeof value !== "string") throw new Error(`대시보드 기준값 설정 v${version}: ${label}이(가) 문자열이 아닙니다`);
  return value;
};

/** 저장된 파일 하나를 읽는다. 모양이 틀리거나 이름의 버전과 다르거나 값이 검사에 맞지 않으면 던진다 */
export function parseDashboardThresholdsFile(value: unknown, version: number): DashboardThresholdsRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`대시보드 기준값 설정 v${version}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  if (row.version !== version) throw new Error(`대시보드 기준값 설정 v${version}: 파일 안의 버전 값이 이름과 다릅니다`);
  const problems = thresholdProblems({ tierTargets: row.tierTargets, scoreBinEdges: row.scoreBinEdges });
  if (problems.length) throw new Error(`대시보드 기준값 설정 v${version}이(가) 유효하지 않습니다: ${problems[0]}`);
  const targets = row.tierTargets as Record<RankTier, TargetGrade>;
  return {
    version,
    tierTargets: Object.fromEntries(RANK_TIERS.map((t) => [t, targets[t]])) as Record<RankTier, TargetGrade>,
    scoreBinEdges: [...(row.scoreBinEdges as number[])],
    savedBy: str(row.savedBy, "savedBy", version),
    savedAt: str(row.savedAt, "savedAt", version),
    note: typeof row.note === "string" ? row.note : "",
  };
}

/** 파일에 쓰는 글. 읽어 되돌린 값과 비교할 때도 쓴다 */
export function dashboardThresholdsFileText(record: DashboardThresholdsRecord): string {
  const { version, tierTargets, scoreBinEdges, savedBy, savedAt, note } = record;
  return JSON.stringify({ version, tierTargets: Object.fromEntries(RANK_TIERS.map((t) => [t, tierTargets[t]])), scoreBinEdges, savedBy, savedAt, note });
}

// ── 처리 기준표 값(읽기 전용): 「점수 규칙」 최신 저장본 ──
/** 등급 하한과 바이브 대상 분야의 본진단 반영 비율. source: 규칙 저장본(saved) / 규칙 기본값(default). error는 읽기 실패로 기본값을 쓴 까닭 */
export interface ProcessingThresholds {
  gradeFloor: Readonly<Record<Grade, number>>;
  /** 바이브 대상 분야의 본진단 가중치(0.8 = 본진단 80% + 바이브 20점) */
  vibeWeights: readonly { field: string; weight: number }[];
  rulesVersion: number;
  source: "default" | "saved";
  error?: string;
}

export function processingThresholdsOf(rules: ScoreRules | null): ProcessingThresholds {
  const r = rules ?? DEFAULT_RULES;
  return {
    gradeFloor: Object.freeze({ 무등급: 0, Basic: r.gradeCuts.Basic, Advanced: r.gradeCuts.Advanced, Expert: r.gradeCuts.Expert }),
    vibeWeights: Object.entries(r.weights).filter(([name]) => isVibeField(name.normalize("NFKC").trim())).map(([field, weight]) => ({ field, weight })),
    rulesVersion: r.rulesVersion,
    source: rules ? "saved" : "default",
  };
}
export const processingThresholdsOnError = (message: string): ProcessingThresholds => ({ ...processingThresholdsOf(null), error: message });

// ── 지금 적용 값 ──
export interface DashboardThresholds extends DashboardThresholdValues {
  source: "default" | "saved";
  version: number | null;
  /** 대시보드 기준값 읽기 실패로 기본값을 쓴 까닭 */
  error?: string;
  processing: ProcessingThresholds;
}

/** 저장본(최신 1개)과 처리 기준표 값으로 적용값을 정한다. 저장본이 없으면(null) 코드 기본값 */
export function dashboardThresholdsOf(latest: DashboardThresholdsRecord | null, processing: ProcessingThresholds = processingThresholdsOf(null)): DashboardThresholds {
  return latest
    ? { tierTargets: latest.tierTargets, scoreBinEdges: latest.scoreBinEdges, source: "saved", version: latest.version, processing }
    : { tierTargets: DEFAULT_DASHBOARD_THRESHOLDS.tierTargets, scoreBinEdges: DEFAULT_DASHBOARD_THRESHOLDS.scoreBinEdges, source: "default", version: null, processing };
}
export function dashboardThresholdsOnError(message: string, processing: ProcessingThresholds = processingThresholdsOf(null)): DashboardThresholds {
  return { ...dashboardThresholdsOf(null, processing), error: message };
}

/** 「지금 적용: 코드 기본값」 / 「지금 적용: 저장본 vN」 */
export function dashboardThresholdsLabel(t: DashboardThresholds): string {
  return t.source === "saved" ? `지금 적용: 저장본 v${t.version}` : "지금 적용: 코드 기본값";
}
/** 기준 연도에 바이브를 반영하는가(결정기록 J73). 연도를 모르면(undefined) 반영으로 본다 */
export const vibeShownInYear = (year?: number): boolean => year === undefined || vibeEnabledInYear(year);

/** 처리 기준표 값 한 줄: 「점수 규칙 v3 · 등급 하한 Basic 60 · Advanced 75 · Expert 90 · 바이브 대상 분야 본진단 반영 80%」.
 *  기준 연도가 바이브를 반영하지 않는 해(VIBE_OFF_YEARS)면 끝을 「2026년 바이브 미적용(본진단 100%)」으로 쓴다 */
export function processingThresholdsLabel(p: ProcessingThresholds, year?: number): string {
  const f = p.gradeFloor;
  const ratios = [...new Set(p.vibeWeights.map((v) => v.weight))].map((w) => `${Math.round(w * 1000) / 10}%`);
  const from = p.source === "saved" ? `점수 규칙 v${p.rulesVersion}` : "점수 규칙 기본값";
  const vibe = vibeShownInYear(year) ? `바이브 대상 분야 본진단 반영 ${ratios.join(" / ") || "-"}` : `${year}년 바이브 미적용(본진단 100%)`;
  return `${from} · 등급 하한 Basic ${f.Basic} · Advanced ${f.Advanced} · Expert ${f.Expert} · ${vibe}`;
}
/** 대시보드 안내 줄. 읽기 실패일 때만 */
export function dashboardThresholdsNotes(t: DashboardThresholds): string[] {
  const notes: string[] = [];
  if (t.error) notes.push(`대시보드 기준값 설정을 읽지 못해 코드 기본값(직급 Target · 점수 분포 구간)을 씁니다. 「관리」 탭에서 확인하세요. 원인: ${t.error}`);
  if (t.processing.error) notes.push(`점수 규칙을 읽지 못해 등급 하한 기본값(Basic ${t.processing.gradeFloor.Basic} · Advanced ${t.processing.gradeFloor.Advanced} · Expert ${t.processing.gradeFloor.Expert})으로 그립니다. 원인: ${t.processing.error}`);
  return notes;
}

// ── 실행 중 값 (화면이 「관리」 탭 설정과 점수 규칙을 한 번 읽어 둔다) ──
export type DashboardThresholdsState =
  | { kind: "loading" }
  | { kind: "ready"; thresholds: DashboardThresholds };

let state: DashboardThresholdsState = { kind: "loading" };
const listeners = new Set<() => void>();
const DEFAULT_APPLIED: DashboardThresholds = Object.freeze(dashboardThresholdsOf(null));

export const dashboardThresholdsState = (): DashboardThresholdsState => state;
/** 지금 적용값. 읽기 전이면 코드 기본값 + 규칙 기본값 */
export const currentDashboardThresholds = (): DashboardThresholds => (state.kind === "ready" ? state.thresholds : DEFAULT_APPLIED);
export function subscribeDashboardThresholds(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishDashboardThresholds(next: DashboardThresholdsState): void {
  const same = JSON.stringify(next) === JSON.stringify(state);
  state = next;
  if (!same) listeners.forEach((l) => l());
}

/** 대시보드가 쓰는 등급 하한(점수 규칙 최신 저장본) */
export const dashboardGradeFloor = (): Readonly<Record<Grade, number>> => currentDashboardThresholds().processing.gradeFloor;
/** 직급 3구분의 Target 등급(설정값) */
export const tierTargetOf = (tier: RankTier): TargetGrade => currentDashboardThresholds().tierTargets[tier] ?? DEFAULT_DASHBOARD_THRESHOLDS.tierTargets[tier];
/** 점수 분포 구간 경계(설정값) */
export const scoreBinEdges = (): readonly number[] => currentDashboardThresholds().scoreBinEdges;
/** 점수 분포 「설정 구간」 단추 글자: 폭이 모두 같으면 「N점 단위」, 아니면 「설정 구간」 */
export function scoreBinModeLabel(edges: readonly number[] = scoreBinEdges()): string {
  const widths = new Set(edges.slice(1).map((e, i) => e - edges[i]));
  return widths.size === 1 ? `${[...widths][0]}점 단위` : "설정 구간";
}
