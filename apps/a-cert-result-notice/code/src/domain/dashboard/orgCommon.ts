// ③ 조직별 현황 · ④ 담당 대시보드 · ⑤ 팀 대시보드가 함께 쓰는 계산 (3_대시보드 수정 요청사항 Ⅲ-1 · Ⅲ-2)
// 행은 공통 뼈대의 1인 1행(contract.ts MemberRow)이다. 응시 상태 · 취득 · 직급 3구분 · Target 판정 · 담당 · 팀은 행에 이미 정해져 있고 여기서 다시 판정하지 않는다
// (다운로드 · 명단 팝업 · 다른 화면과 같은 값). 응시 · 등급 · 직급 · 조직 집계는 공통 뼈대 aggregate.ts(statOf · byGrade · byRankTier · groupRows)를,
// 직전 연도 같은 사람 찾기는 years.ts personIndex를 써서 ①②⑥ 화면과 같은 분모 · 같은 순서를 쓴다. 기술분야는 층위에 따라 호출하는 쪽이 fieldOf로 넘긴다
// 점수 · 비율 글자는 scoreDisplay.ts · dashboardModel.ts의 표시 함수만 쓴다
import { GRADE_ORDER, skillLevel, type SkillLevel } from "../certRules.ts";
import { dashboardGradeFloor } from "./dashboardThresholds.ts";
import { SKILL_DISPLAY_ORDER } from "../coreSkills.ts";
import { DASH_GRADES, GRADE_POINT, rateTenth, type DashGrade } from "../dashboardModel.ts";
import { dec, sub, toNumber } from "../exactDecimal.ts";
import { STD_FIELD_ORDER } from "../fields.ts";
import { scoreOfCandidate } from "../fromCandidate.ts";
import { formatAverage, formatPointsToNext, formatScore } from "../scoreDisplay.ts";
import { byGrade, byShownScoreDesc, METRIC_DEFINITIONS, rate, sortKeys } from "./aggregate.ts";
import type { MemberRow } from "./contract.ts";
import { personIndex } from "./years.ts";

export { RANK_TIERS, type RankTier } from "./contract.ts";

/** 이 화면들이 읽는 행 = 공통 계약 1인 1행 그대로 */
export type OrgRow = MemberRow;

/** 응시 여부 (공통 statOf와 같은 기준: 응시 상태) */
export const isAttended = (r: OrgRow): boolean => r.status === "응시";

/** 구성원 표의 직급 글자. 3구분을 그대로 쓰고 리더는 표시만 덧붙인다 (Ⅲ-1 5번: 리더는 Professional에 포함) */
export const rankLabelOf = (r: Pick<OrgRow, "rankTier" | "isLeader">): string => (r.isLeader ? `${r.rankTier}(리더)` : r.rankTier);

/** 백분율(0~100), 분모가 0이면 null (공통 aggregate.ts rate) */
export const pctOf = rate;

/** 카드 아래 지표 정의 글 (v2 Ⅲ-4 산식 M3 · M4 · M11 · M12 · M13 · M14 · M23, ③ 시안 r100 주석과 같은 말) */
// 공통 지표(대상 · 응시 · 취득 · 응시율 · 취득률 2종 · 최종 결과)는 ⓐ aggregate.ts METRIC_DEFINITIONS 글을 그대로 쓴다(①②⑥ 화면과 같은 말)
export const METRIC_DEF = {
  target: METRIC_DEFINITIONS.target.definition,
  attended: METRIC_DEFINITIONS.attended.definition,
  acquired: METRIC_DEFINITIONS.acquired.definition,
  attendRate: METRIC_DEFINITIONS.attendRate.definition,
  acquireRate: METRIC_DEFINITIONS.acquireRate.definition,
  acquireRateOfAttended: METRIC_DEFINITIONS.acquireRateOfAttended.definition,
  gradeMix: "등급 구성 = 등급별 인원 ÷ 대상(미응시 포함)",
  holding: METRIC_DEFINITIONS.holdingRate.definition,
  // ④ · ⑤ (M17 · M24 · M10 · M16 · M27 · M18 · M21)
  targetRate: "직급 Target 달성률 = 응시 중 직급 Target 등급 이상 비율",
  targetGrade: "직급 Target = Jr.Specialist · Specialist는 Basic 이상, Professional(리더 포함)은 Advanced 이상",
  expertShare: "취득자 중 Expert 비중 = Expert ÷ 취득",
  expertCount: "Expert 인원 = 최종 등급 Expert 인원",
  prevDelta: "직전 대비 = 기준 연도 − 직전 연도(%는 %p)",
  promotion: "등급 상승 = 직전 · 기준 연도 모두 응시(사번 연결)하고 등급이 오른 인원",
  result: METRIC_DEFINITIONS.finalResult.definition,
  targetStatus: "직급 Target = 최종 등급이 직급 Target 이상이면 양호, 미만이면 보완 필요(금년 미응시자는 판정하지 않음)",
  nextGrade: "다음 등급까지 = 다음 등급 하한(Basic 60 · Advanced 75 · Expert 90) − 최종 점수",
  fieldScore: "기술분야 평균 점수 = 그 기술분야 응시자 최종 점수 평균",
  maturity: "핵심스킬 성숙도 = 해당 핵심스킬 문항 득점 ÷ 배점의 응시자 평균(%)",
} as const;

/** 기술보유율 = 등급 점수(Expert 3 · Advanced 2 · Basic 1 · 무등급 0) 평균. base = all이면 미응시 0점으로 대상자 전원, attended면 응시자만 */
export type HoldingBase = "all" | "attended";
export function holdingRate(rows: readonly OrgRow[], base: HoldingBase): number | null {
  const used = base === "all" ? rows : rows.filter(isAttended);
  if (!used.length) return null;
  return used.reduce((a, r) => a + (isAttended(r) && r.grade ? GRADE_POINT[r.grade] : 0), 0) / used.length;
}

// ── 점수 평균: 화면 글자와 같은 값으로 비교한다 ──
export interface ScoreAverage {
  /** 응시자 수 (평균의 분모) */
  n: number;
  /** 화면에 보이는 평균값(소수 첫째 자리 버림). 응시자가 없으면 null */
  value: number | null;
  text: string;
}

export function scoreAverage(rows: readonly OrgRow[]): ScoreAverage {
  const scores = rows.filter(isAttended).map((r) => r.finalScore).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!scores.length) return { n: 0, value: null, text: "-" };
  const text = formatAverage(scores);
  return { n: scores.length, value: Number(text), text };
}

/** 소수 첫째 자리 값 두 개의 차이 (정확한 값). 둘 중 하나라도 없으면 null */
export function tenthDiff(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return toNumber(sub(dec(a), dec(b)));
}

/** 비율(%) 두 개의 %p 차이. 화면 비율 글자(pctText)와 같은 소수 첫째 자리 값끼리 뺀다 */
export function ppDiff(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return tenthDiff(rateTenth(a), rateTenth(b));
}

/** 부호가 붙은 차이 글자: +0.7 · -4.1 · 0 */
export function signedText(v: number | null, unit = ""): string {
  if (v === null) return "-";
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${formatScore(Math.abs(v))}${unit}`;
}

// ── 등급 구성 (100% 누적 막대 · 도넛) ──
export interface GradeSegment<R> {
  grade: DashGrade;
  label: string;
  count: number;
  /** 대상자 대비 비율(%) */
  share: number | null;
  members: R[];
}

/** 누적 막대 순서 (Ⅲ-2 ③ 2번 · 시안): 미응시 → 무등급 → Basic → Advanced → Expert */
export const STACK_ORDER: readonly DashGrade[] = DASH_GRADES;
/** 도넛 범례 순서 (시안): Expert → Advanced → Basic → 무등급(응시) → 무등급(미응시) */
export const DONUT_ORDER: readonly DashGrade[] = ["Expert", "Advanced", "Basic", "무등급", "미응시"];

export const GRADE_SEGMENT_LABEL: Readonly<Record<DashGrade, string>> = {
  Expert: "Expert", Advanced: "Advanced", Basic: "Basic", 무등급: "무등급(응시)", 미응시: "무등급(미응시)",
};

/** 행의 등급 칸 (공통 byGrade와 같은 키: 등급이 없으면 미응시) */
export const gradeOfRow = (r: OrgRow): DashGrade => r.grade ?? "미응시";

/** 등급 조각. 인원 · 명단은 공통 byGrade 묶음 그대로 (명단 인원 = 조각 숫자) */
export function gradeSegments<R extends OrgRow>(rows: readonly R[], order: readonly DashGrade[] = STACK_ORDER): GradeSegment<R>[] {
  const groups = new Map(byGrade(rows).map((g) => [g.key, g.rows as R[]]));
  return order.map((grade) => {
    const members = groups.get(grade) ?? [];
    return { grade, label: GRADE_SEGMENT_LABEL[grade], count: members.length, share: pctOf(members.length, rows.length), members };
  });
}

// ── 직전 연도 대비 ──
/** 직전 연도에서 같은 사람을 찾는다. 직전 연도 자료가 없으면 null (화면에는 '직전 회차 없음') */
export interface PrevLookup {
  find(r: OrgRow): OrgRow | undefined;
}
export type PrevIndex = PrevLookup | null;

/** 같은 사람 = 공통 years.ts personIndex (사번 → 이메일 순, A130 사번으로 연도 간 연결) */
export function prevIndexOf(prevRows: readonly OrgRow[] | null): PrevIndex {
  if (!prevRows) return null;
  const find = personIndex(prevRows);
  return { find: (r) => find(r) ?? undefined };
}

export type PrevDelta =
  | { kind: "noPrevYear"; text: string }
  | { kind: "notAttended"; text: string }
  | { kind: "new"; text: string }
  | { kind: "delta"; value: number; text: string; up: boolean };

export const NO_PREV_YEAR_TEXT = "직전 회차 없음";

/** 구성원 한 명의 최종점수 직전 대비. 직전 연도 자료가 없거나 올해 미응시면 '-', 직전 연도에 응시 기록이 없으면 '신규' */
export function prevDeltaOf(r: OrgRow, prev: PrevIndex): PrevDelta {
  if (!prev) return { kind: "noPrevYear", text: "-" };
  if (!isAttended(r) || r.finalScore === null) return { kind: "notAttended", text: "-" };
  const before = prev.find(r);
  if (!before || !isAttended(before) || before.finalScore === null) return { kind: "new", text: "신규" };
  const value = tenthDiff(r.finalScore, before.finalScore) ?? 0;
  return { kind: "delta", value, up: value >= 0, text: `${value >= 0 ? "▲" : "▼"}${formatScore(Math.abs(value))}` };
}

/** 다음 등급까지 남은 점수 글자 (⑤ 7번): Expert는 '최고 등급', 미응시는 '-' */
export function nextGradeText(r: OrgRow): string {
  if (!isAttended(r) || r.finalScore === null) return "-";
  if (r.source?.kind === "taker") {
    // 결과지 「다음 등급까지」와 같은 값: 행의 점수 · 등급을 만든 scoreOfCandidate 한 벌(처리가 내보낸 운영 등급 기준 포함)
    const s = scoreOfCandidate(r.source.candidate);
    return s.nextGrade ? `${s.nextGrade}까지 ${formatPointsToNext(s.pointsToNext)}` : "최고 등급";
  }
  // 원천 기록이 없으면 행의 등급 바로 위 등급의 하한(점수 규칙 최신 저장본, dashboardThresholds.ts)까지
  const score = r.finalScore;
  const floor = dashboardGradeFloor();
  const current = r.grade ?? [...GRADE_ORDER].reverse().find((g) => floor[g] <= score) ?? "무등급";
  const next = GRADE_ORDER[GRADE_ORDER.indexOf(current) + 1];
  if (!next) return "최고 등급";
  return `${next}까지 ${formatPointsToNext(Math.max(0, toNumber(sub(dec(floor[next]), dec(score)))))}`;
}

export const scoreText = (r: OrgRow): string => (isAttended(r) && r.finalScore !== null ? formatScore(r.finalScore) : "-");
export const bonusText = (r: OrgRow): string => (r.bonus > 0 ? `+${formatScore(r.bonus)}` : "-");

// ── 핵심스킬 정답률 ──
export interface SkillValue {
  /** 평균 정답률(0~100). 값이 있는 응시자가 없으면 null */
  rate: number | null;
  /** 화면 글자(정수 버림) */
  text: string;
  level: SkillLevel | null;
  /** 평균에 들어간 응시자 수 */
  n: number;
}

export function skillValueOf(rates: readonly number[]): SkillValue {
  if (!rates.length) return { rate: null, text: "-", level: null, n: 0 };
  const rate = rates.reduce((a, b) => a + b, 0) / rates.length;
  return { rate, text: String(Math.floor(rate + 1e-9)), level: skillLevel(rate), n: rates.length };
}

const skillOf = (r: OrgRow, skill: string): number | undefined => {
  const v = r.skillRates?.[skill];
  return v !== undefined && Number.isFinite(v) ? v : undefined;
};

/** 한 명의 정답률 한 칸 */
export function memberSkillValue(r: OrgRow, skill: string): SkillValue {
  const v = skillOf(r, skill);
  return skillValueOf(v === undefined ? [] : [v]);
}

/** 여러 명의 스킬 평균 (응시자 중 값이 있는 사람만) */
export function skillAverage(rows: readonly OrgRow[], skill: string): SkillValue {
  return skillValueOf(rows.filter(isAttended).map((r) => skillOf(r, skill)).filter((v): v is number => v !== undefined));
}

export const hasSkill = (r: OrgRow, skill: string): boolean => isAttended(r) && skillOf(r, skill) !== undefined;

/** 행들이 실제로 가진 핵심스킬 이름. 순서는 핵심스킬 정의(표준명 순서 → 정의 안 순서), 정의에 없는 이름은 뒤에 붙인다 */
export function skillsOf(rows: readonly OrgRow[]): string[] {
  const present = new Set<string>();
  for (const r of rows) if (isAttended(r)) for (const name of Object.keys(r.skillRates ?? {})) if (skillOf(r, name) !== undefined) present.add(name);
  const stdFields = new Set(rows.map((r) => r.stdField));
  const ordered: string[] = [];
  for (const std of STD_FIELD_ORDER) {
    if (!stdFields.has(std)) continue;
    for (const name of SKILL_DISPLAY_ORDER[std] ?? []) if (present.has(name) && !ordered.includes(name)) ordered.push(name);
  }
  for (const name of present) if (!ordered.includes(name)) ordered.push(name);
  return ordered;
}

/** 정수 글자끼리의 차이 (괄호 = 전사 평균 대비 %p) */
export function skillDiffText(a: SkillValue, b: SkillValue): string {
  if (a.rate === null || b.rate === null) return "";
  const d = Number(a.text) - Number(b.text);
  return `${d > 0 ? "+" : ""}${d}`;
}

// ── 묶기 · 순서 ──
export interface GroupOptions {
  /** 이 순서를 먼저 (매핑이 정한 조직 순서 · 분야 순서) */
  order?: readonly string[];
  /** 맨 끝에 둘 키 (담당 미지정 · 팀 미지정) */
  last?: readonly string[];
}

/** 키별로 묶는다. 순서는 공통 sortKeys(order 먼저 → 가나다순 → last 맨 끝) — 공통 groupRows와 같다. 조직 묶음은 groupRows를 직접 쓴다 */
export function groupBy<R>(rows: readonly R[], keyOf: (r: R) => string, options: GroupOptions = {}): { key: string; rows: R[] }[] {
  const map = new Map<string, R[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return sortKeys(map.keys(), options.order, options.last).map((key) => ({ key, rows: map.get(key) ?? [] }));
}

const indexOr = (list: readonly string[], key: string): number => (list.includes(key) ? list.indexOf(key) : Number.MAX_SAFE_INTEGER);

/** 기술분야 구성 (예: 「Cloud 58 · Infra 23」). 인원 내림차순, 같으면 분야 순서 */
export function fieldMix<R>(rows: readonly R[], fieldOf: (r: R) => string, fieldOrder: readonly string[]): { field: string; count: number }[] {
  return groupBy(rows, (r) => fieldOf(r) || "-", { order: fieldOrder })
    .map((g) => ({ field: g.key, count: g.rows.length }))
    .sort((a, b) => b.count - a.count || indexOr(fieldOrder, a.field) - indexOr(fieldOrder, b.field));
}

export const fieldMixText = (mix: readonly { field: string; count: number }[]): string => mix.map((m) => `${m.field} ${m.count}`).join(" · ");

/** 행들에 있는 기술분야를 분야 순서대로 (순서에 없는 값은 뒤에 가나다순) */
export function fieldsPresent<R>(rows: readonly R[], fieldOf: (r: R) => string, fieldOrder: readonly string[]): string[] {
  const present = new Set(rows.map(fieldOf).filter((f) => f));
  return [...fieldOrder.filter((f) => present.has(f)), ...[...present].filter((f) => !fieldOrder.includes(f)).sort((a, b) => a.localeCompare(b, "ko"))];
}

/** 명단에 보이는 최종점수(resultScore) 내림차순, 점수 없으면 맨 뒤, 같으면 이름 · 키 순 (공통 명단 정렬 sortRoster와 같다) */
export function byScoreDesc(a: OrgRow, b: OrgRow): number {
  return byShownScoreDesc(a.resultScore, b.resultScore) || a.name.localeCompare(b.name, "ko") || a.key.localeCompare(b.key);
}

/** 표 한 벌 (CSV 저장용). 값은 화면 글자와 같다 */
export interface CsvTable {
  header: string[];
  rows: string[][];
}

// ── 그래프 카드 데이터 다운로드 (Ⅲ-1 9번 A60) ──
/** 그래프의 막대 · 조각 하나와 그 인원 = ⓐ csv.ts CardMemberGroup(Card download의 groups). 다운로드 「구분」 열 = label */
export type LabeledRows<R = OrgRow> = { label: string; rows: readonly R[] };