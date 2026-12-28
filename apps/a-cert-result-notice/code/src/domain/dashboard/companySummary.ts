// ① 전사 요약 카드 계산 (Contoso 11/9 v2 「2. 대시보드」 Ⅲ-2 ① A68~A78, Ⅲ-4 M1~M17 · M25)
// 순서: (셸의 다운로드 바) → KPI 4종 → 지표 정의 → [전체 현황] 응시 현황 · 등급 구성 → [직급별 현황] 4카드 → [기술분야 현황] 응시율 · 취득률 이중 고리
// 대상 · 응시 · 취득 · Target 집계와 묶기는 aggregate.ts(statOf · byRankTier · byField)를 쓰고, 여기에는 이 화면에만 있는 계산을 둔다.
// 직전 연도 행이 없으면 증감 자리는 「직전 회차 없음」(M25)
import { byRankTier, deltaPp, METRIC_DEFINITIONS, pct, statOf, type Group, type MetricKey as CommonMetricKey, type Stat } from "./aggregate.ts";
import { RANK_TIERS, RANK_TIER_LABEL, type MemberRow, type RankTier, type TargetGrade } from "./contract.ts";
import { tierTargetOf } from "./dashboardThresholds.ts";
import { segmentGroups, type RowGroup } from "./cardDownload.ts";
import { cellsCsv, gradeParts, isAttended, segment, type GradePart, type Segment, type TableCell } from "./segments.ts";

// ── 지표 정의 (v2 Ⅲ-1 A55): KPI 아래 두 줄 + 카드 아래 「지표 정의」 줄 ──
// 공통 지표는 ⓐ METRIC_DEFINITIONS 한 곳의 글을 그대로 쓴다. 평균 점수 · 핵심스킬 정답률만 이 화면(② 성숙도)에 있다
const def = (k: CommonMetricKey) => METRIC_DEFINITIONS[k].definition;
export const METRIC = {
  target: def("target"),
  attended: def("attended"),
  acquired: def("acquired"),
  attendRate: def("attendRate"),
  acquireRate: def("acquireRate"),
  acquireRateOfAttended: def("acquireRateOfAttended"),
  finalScore: def("finalResult"),
  targetRate: def("targetRate"),
  meanScore: "평균 점수 = 응시자 최종 점수 평균",
  skillRate: "핵심스킬 평균 정답률 = 핵심스킬 문항 득점 ÷ 배점의 응시자 평균",
} as const;
export type SummaryMetricKey = keyof typeof METRIC;

/** KPI 아래 「지표 정의」 두 줄(시안 r47) */
export const METRIC_LINES: readonly (readonly SummaryMetricKey[])[] = [
  ["target", "attended", "acquired", "attendRate", "acquireRate", "acquireRateOfAttended"],
  ["finalScore", "targetRate"],
];

/** 카드 아래 「지표 정의」 한 줄(ⓐ metricDefinitionLine과 같은 「 · 」 잇기) */
export const metricLine = (...keys: SummaryMetricKey[]): string => keys.map((k) => METRIC[k]).join(" · ");

// ── KPI 4종 (A71) ──
export type KpiKey = "attend" | "acquire" | "acquireOfAttended" | "target";
export const KPI_LABEL: Readonly<Record<KpiKey, string>> = {
  attend: METRIC_DEFINITIONS.attendRate.label,
  acquire: METRIC_DEFINITIONS.acquireRate.label,
  acquireOfAttended: METRIC_DEFINITIONS.acquireRateOfAttended.label,
  target: "직급 Target 달성률",
};
/** 타일의 「분자 ÷ 분모」 이름 */
export const KPI_TERMS: Readonly<Record<KpiKey, readonly [string, string]>> = {
  attend: ["응시자", "대상자"],
  acquire: ["취득자", "대상자"],
  acquireOfAttended: ["취득자", "응시자"],
  target: ["Target 이상", "응시자"],
};

/** 「응시자 365명 ÷ 대상자 594명」 */
export const kpiFraction = (k: Pick<Kpi, "key" | "numerator" | "denominator">): string =>
  `${KPI_TERMS[k.key][0]} ${k.numerator.toLocaleString()}명 ÷ ${KPI_TERMS[k.key][1]} ${k.denominator.toLocaleString()}명`;

export interface Kpi {
  key: KpiKey;
  label: string;
  value: number | null;
  numerator: number;
  denominator: number;
  /** 누르면 열 명단(분자 인원) */
  rows: MemberRow[];
  /** 직전 연도 대비 %p. 직전 자료가 없으면 null(「직전 회차 없음」). compares가 false면 쓰지 않는다 */
  delta: number | null;
  /** 증감 자리를 그리는 KPI (앞 3개. Target 타일은 「Target 이상 n명 ÷ 응시자 m명」만) */
  compares: boolean;
}

export interface KpiSet {
  items: Kpi[];
  /** 직전 연도 결과가 있는지 */
  hasPrev: boolean;
}

/** KPI 타일 아래 「지표 정의」 (D60: 모든 카드) */
export const KPI_DEFS: Readonly<Record<KpiKey, readonly SummaryMetricKey[]>> = {
  attend: ["attended", "attendRate"],
  acquire: ["acquired", "acquireRate"],
  acquireOfAttended: ["acquired", "acquireRateOfAttended"],
  target: ["targetRate"],
};
/** 분모 중 분자에 들지 않은 사람의 「구분」 */
const KPI_REST: Readonly<Record<KpiKey, string>> = { attend: "미응시", acquire: "미취득", acquireOfAttended: "미취득", target: "Target 미달" };

/** KPI 타일 [데이터 다운로드] 명단: 분모 전원을 분자(타일 숫자) · 나머지로 나눈다. 첫 묶음 인원 = 분자, 합 = 분모 */
export function kpiGroups(k: Pick<Kpi, "key" | "rows">, rows: readonly MemberRow[]): RowGroup[] {
  const base = k.key === "acquireOfAttended" || k.key === "target" ? rows.filter(isAttended) : rows;
  const hit = new Set(k.rows);
  return [
    { label: KPI_TERMS[k.key][0], rows: k.rows },
    { label: KPI_REST[k.key], rows: base.filter((r) => !hit.has(r)) },
  ];
}

/** 직전 연도 행이 null이거나 비었으면 직전 회차 없음 */
const prevStatOf = (prevRows: readonly MemberRow[] | null): Stat | null => (prevRows && prevRows.length ? statOf(prevRows) : null);

export function summaryKpis(rows: readonly MemberRow[], prevRows: readonly MemberRow[] | null): KpiSet {
  const s = statOf(rows);
  const p = prevStatOf(prevRows);
  const attended = rows.filter(isAttended);
  const acquired = rows.filter((r) => r.acquired);
  const met = rows.filter((r) => isAttended(r) && r.targetMet === true);
  return {
    hasPrev: p !== null,
    items: [
      { key: "attend", label: KPI_LABEL.attend, value: s.attendRate, numerator: s.attended, denominator: s.target, rows: attended, delta: deltaPp(s.attendRate, p?.attendRate ?? null), compares: true },
      { key: "acquire", label: KPI_LABEL.acquire, value: s.acquireRate, numerator: s.acquired, denominator: s.target, rows: acquired, delta: deltaPp(s.acquireRate, p?.acquireRate ?? null), compares: true },
      { key: "acquireOfAttended", label: KPI_LABEL.acquireOfAttended, value: s.acquireRateOfAttended, numerator: s.acquired, denominator: s.attended, rows: acquired, delta: deltaPp(s.acquireRateOfAttended, p?.acquireRateOfAttended ?? null), compares: true },
      { key: "target", label: KPI_LABEL.target, value: s.targetRate, numerator: s.targetMet, denominator: s.attended, rows: met, delta: null, compares: false },
    ],
  };
}

// ── [전체 현황] 응시 현황 · 등급 구성 (A72 · A73) ──
export function attendParts(rows: readonly MemberRow[]): Segment[] {
  return [
    segment("attended", "응시", rows.filter(isAttended), rows.length),
    segment("absent", "미응시", rows.filter((r) => !isAttended(r)), rows.length),
  ];
}

export const SUMMARY_GRADE_ORDER: readonly GradePart[] = ["Expert", "Advanced", "Basic", "noneAttended", "absent"];

export const summaryGradeParts = (rows: readonly MemberRow[]): Segment[] => gradeParts(rows, SUMMARY_GRADE_ORDER);

// ── [직급별 현황] (A74~A77) ──
/** 직급 Target 등급은 MemberRow.targetGrade와 같은 대시보드 기준값(dashboardThresholds.ts tierTargetOf, 「관리」 탭 「대시보드 기준값」)을 읽는다 */
/** 카드 오른쪽 위 「Target 등급」 상자 줄(① 직급별 Target · ② 기술분야 × 직급, 시안 r77 · r91). Target이 같은 직급을 한 줄로 묶는다 */
export function targetBoxLines(): string[] {
  const by = new Map<string, string[]>();
  for (const t of RANK_TIERS) by.set(tierTargetOf(t), [...(by.get(tierTargetOf(t)) ?? []), RANK_TIER_LABEL[t].replace(" (", "(")]);
  return [...by].map(([grade, tiers]) => `${tiers.join(" · ")} = ${grade}`);
}

/** 게이지 아래 「Target Basic · 달성 66 / 응시 94명」 */
export const gaugeCaption = (r: Pick<RankStat, "target" | "metRows" | "attendedRows">): string =>
  `Target ${r.target} · 달성 ${r.metRows.length.toLocaleString()} / 응시 ${r.attendedRows.length.toLocaleString()}명`;

export interface RankStat extends Group {
  tier: RankTier;
  target: TargetGrade;
  /** 전체인원 대비 누적: Expert · Advanced · Basic · 무등급(미응시 포함). share = 대상 대비 */
  stack: Segment[];
  attendedRows: MemberRow[];
  absentRows: MemberRow[];
  acquiredRows: MemberRow[];
  /** 응시했고 Target 이상 */
  metRows: MemberRow[];
  /** 응시했지만 Target 미만 (게이지를 누르면 이 명단). 달성 + 미달 = 응시 */
  unmetRows: MemberRow[];
}

export const RANK_STACK_NONE_LABEL = "무등급(미응시 포함)";

export function rankStats(rows: readonly MemberRow[]): RankStat[] {
  return byRankTier(rows).map((g) => {
    const tier = g.key as RankTier;
    const attendedRows = g.rows.filter(isAttended);
    const [expert, advanced, basic, noneAttended, absent] = gradeParts(g.rows, SUMMARY_GRADE_ORDER);
    return {
      ...g,
      tier,
      target: tierTargetOf(tier),
      stack: [expert, advanced, basic, segment("none", RANK_STACK_NONE_LABEL, [...noneAttended.rows, ...absent.rows], g.rows.length)],
      attendedRows,
      absentRows: absent.rows,
      acquiredRows: g.rows.filter((r) => r.acquired),
      metRows: attendedRows.filter((r) => r.targetMet === true),
      unmetRows: attendedRows.filter((r) => r.targetMet !== true),
    };
  });
}

/** 직급 Target 달성 표 (A77). 등급별 인원은 두지 않는다 */
export const RANK_TABLE_HEAD = ["직급", "대상자", "응시율", "전체인원 대비 취득률", "Target", "Target 달성률"] as const;

export function rankTableRow(r: RankStat): TableCell[] {
  return [
    { text: r.tier, rows: r.rows },
    { text: r.stat.target.toLocaleString(), rows: r.rows },
    { text: pct(r.stat.attendRate), rows: r.attendedRows },
    { text: pct(r.stat.acquireRate), rows: r.acquiredRows },
    { text: `${r.target} 이상`, rows: [] },
    { text: pct(r.stat.targetRate), rows: r.metRows },
  ];
}

export const rankTableCsv = (ranks: readonly RankStat[]): string[][] => cellsCsv(RANK_TABLE_HEAD, ranks.map(rankTableRow));

// ── 그래프 카드 [데이터 다운로드] 구분 (v2 Ⅲ-1 A60: 구분 + 구성원 열). 구분을 합치면 그 카드의 분모 인원 ──
/** 직급별 응시율: 직급마다 응시 · 미응시 (합 = 대상자) */
export const rankAttendGroups = (ranks: readonly RankStat[]): RowGroup[] =>
  ranks.flatMap((r) => [{ label: `${r.tier} · 응시`, rows: r.attendedRows }, { label: `${r.tier} · 미응시`, rows: r.absentRows }]);

/** 직급별 응시자 대비 취득률: 직급마다 취득 · 미취득 (합 = 응시자) */
export const rankAcquireGroups = (ranks: readonly RankStat[]): RowGroup[] =>
  ranks.flatMap((r) => [{ label: `${r.tier} · 취득`, rows: r.acquiredRows }, { label: `${r.tier} · 미취득`, rows: r.attendedRows.filter((x) => !x.acquired) }]);

/** 직급별 전체인원 대비 취득률: 직급마다 누적 칸 (합 = 대상자) */
export const rankStackGroups = (ranks: readonly RankStat[]): RowGroup[] => ranks.flatMap((r) => segmentGroups(r.stack, r.tier));

/** 직급별 Target 달성: 직급마다 달성 · 미달 · 미응시 (합 = 대상자, 표의 대상자 · 응시율도 같은 행) */
export const rankTargetGroups = (ranks: readonly RankStat[]): RowGroup[] =>
  ranks.flatMap((r) => [
    { label: `${r.tier} · Target 달성`, rows: r.metRows },
    { label: `${r.tier} · Target 미달`, rows: r.unmetRows },
    { label: `${r.tier} · 미응시`, rows: r.absentRows },
  ]);
