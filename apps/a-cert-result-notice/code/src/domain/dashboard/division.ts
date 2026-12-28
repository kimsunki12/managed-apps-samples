// ④ 담당 대시보드 · ⑤ 팀 대시보드 카드 계산 (11/9 v2 Ⅲ-2 ④ 카드 8개 · ⑤ 카드 6개, Ⅲ-4 M3 · M4 · M11 · M12 · M17 · M24 · M25 · M26)
//   ④ 1 KPI 4종 → 2 담당 등급 구성 → 3 직급별 Target 달성 → 4 팀별 등급 분포 → 5 팀별 응시 · 취득 현황 → 6 연도별 등급 구성 추이
//     → 7 핵심스킬 성숙도(orgMaturity.ts) → 8 구성원 진단 결과(memberResult.ts)
// rows = 고른 담당 · 팀 하나의 구성원(상단 기술분야 필터 적용 후). 응시 · 취득 · Target · 등급 집계는 공통 aggregate.ts statOf · byGrade와
// ① 화면 rankStats(직급 3구분)를 그대로 써서 다른 화면과 분모 · 인원이 같다. 팀은 행의 team(공통 매핑 값)
import { GRADE_ORDER, type Grade } from "../certRules.ts";
import { pct, rate, statOf } from "./aggregate.ts";
import { rankTableRow, type RankStat } from "./companySummary.ts";
import type { MemberRow, YearRows } from "./contract.ts";
import { gradeSegments, isAttended, ppDiff, type GradeSegment, type OrgRow } from "./orgCommon.ts";
import { cellsCsv } from "./segments.ts";
import { gradeMoves, type MovePair } from "./yearTrend.ts";

// ── KPI 4종 (④ · ⑤ 같은 분자 · 분모) ──
export interface ScopeKpis<R> {
  /** M4 응시율 = 응시자 ÷ 대상자 */
  attend: { rate: number | null; targets: number; attended: R[]; notTaken: R[] };
  /** M17 직급 Target 달성률 = 직급 Target 등급 이상 ÷ 응시자 */
  target: { rate: number | null; met: R[]; unmet: R[]; attended: number };
  /** M24 취득자 중 Expert 비중 = Expert ÷ 취득자(Basic 이상), M25 직전 대비 */
  expert: {
    members: R[];
    acquired: number;
    share: number | null;
    /** 직전 연도 같은 범위. 직전 연도 자료가 없으면 null */
    prevShare: number | null;
    prevCount: number | null;
    /** 화면 %끼리의 차이(%p) */
    deltaPp: number | null;
    deltaCount: number | null;
  };
  /** M12 전체인원 대비 취득률 = 취득자 ÷ 대상자 */
  acquire: { rate: number | null; acquired: R[]; targets: number };
}

const expertOf = <R extends OrgRow>(rows: readonly R[]): R[] => rows.filter((r) => isAttended(r) && r.grade === "Expert");
const acquiredOf = <R extends OrgRow>(rows: readonly R[]): R[] => rows.filter((r) => r.acquired);

/** prevRows = 직전 연도에 같은 필터(담당 · 팀 · 기술분야)를 건 행, 자료가 없으면 null */
export function scopeKpis<R extends OrgRow>(rows: readonly R[], prevRows: readonly OrgRow[] | null): ScopeKpis<R> {
  const s = statOf(rows);
  const attended = rows.filter(isAttended);
  const acquired = acquiredOf(rows);
  const share = rate(s.grades.Expert, s.acquired);
  const prev = prevRows ? statOf(prevRows) : null;
  const prevShare = prev ? rate(prev.grades.Expert, prev.acquired) : null;
  return {
    attend: { rate: s.attendRate, targets: s.target, attended, notTaken: rows.filter((r) => !isAttended(r)) },
    target: { rate: s.targetRate, met: attended.filter((r) => r.targetMet === true), unmet: attended.filter((r) => r.targetMet === false), attended: s.attended },
    expert: {
      members: expertOf(rows),
      acquired: s.acquired,
      share,
      prevShare,
      prevCount: prev ? prev.grades.Expert : null,
      deltaPp: ppDiff(share, prevShare),
      deltaCount: prev ? s.grades.Expert - prev.grades.Expert : null,
    },
    acquire: { rate: s.acquireRate, acquired, targets: s.target },
  };
}

/** KPI 타일 [데이터 다운로드] 구분 (D60). 구분 인원 합 = 그 지표의 분모, 첫 구분 = 분자(타일 숫자) */
export interface KpiGroup<R> { label: string; rows: R[] }
export function kpiDownloadGroups<R extends OrgRow>(kpi: ScopeKpis<R>, rows: readonly R[]): {
  attend: KpiGroup<R>[]; target: KpiGroup<R>[]; expert: KpiGroup<R>[]; acquire: KpiGroup<R>[];
} {
  const undecided = kpi.attend.attended.filter((r) => r.targetMet !== true && r.targetMet !== false);
  const experts = new Set<R>(kpi.expert.members);
  return {
    attend: [{ label: "응시", rows: kpi.attend.attended }, { label: "미응시", rows: kpi.attend.notTaken }],
    target: [
      { label: "달성", rows: kpi.target.met },
      { label: "미달", rows: kpi.target.unmet },
      ...(undecided.length ? [{ label: "판정 불가", rows: undecided }] : []),
    ],
    expert: [{ label: "Expert", rows: kpi.expert.members }, { label: "취득자(Expert 외)", rows: kpi.acquire.acquired.filter((r) => !experts.has(r)) }],
    acquire: [{ label: "취득", rows: kpi.acquire.acquired }, { label: "미취득", rows: rows.filter((r) => !r.acquired) }],
  };
}

/** 「▲1명」 · 「▼2명」 · 「–0명」 */
export function countDeltaText(d: number): string {
  return `${d > 0 ? "▲" : d < 0 ? "▼" : "–"}${Math.abs(d).toLocaleString()}명`;
}

// ── 직급별 Target 달성 (① 같은 카드를 담당 · 팀 범위로: ⓑ rankStats · rankTableRow) ──
/** 표 머리 (시안 r109 · r122) */
export const RANK_TARGET_HEAD = ["직급", "대상자", "응시율", "전체인원 대비 취득률", "Target", "Target 달성률"] as const;
export const rankTargetCsv = (ranks: readonly RankStat[]): string[][] => cellsCsv(RANK_TARGET_HEAD, ranks.map(rankTableRow));
/** 「Target Basic · 달성 11 / 응시 16명」 */
export const gaugeCaption = (r: Pick<RankStat, "target" | "metRows" | "attendedRows">): string =>
  `Target ${r.target} · 달성 ${r.metRows.length.toLocaleString()} / 응시 ${r.attendedRows.length.toLocaleString()}명`;

// ── 연도별 등급 구성 추이 (자료가 있는 연도만, Contoso 회신) ──
export interface YearMix<R> {
  year: number;
  targets: number;
  segments: GradeSegment<R>[];
}

/** years = 기준 연도 이하 연도 묶음(필터 전), matches = 범위 필터. 범위 대상자가 있는 연도만, 오래된 연도부터 */
export function yearGradeMix(years: readonly YearRows[], matches: (r: MemberRow) => boolean): YearMix<MemberRow>[] {
  return [...years]
    .map((y) => ({ year: y.year, rows: y.rows.filter(matches) }))
    .filter((y) => y.rows.length > 0)
    .sort((a, b) => a.year - b.year)
    .map((y) => ({ year: y.year, targets: y.rows.length, segments: gradeSegments(y.rows) }));
}

/** 카드 다운로드: 연도 × 등급(인원 · 비율). 화면 막대와 같은 인원 */
export function yearMixCsv(years: readonly YearMix<unknown>[]): string[][] {
  const labels = years[0]?.segments.map((s) => s.label) ?? [];
  return [
    ["연도", "대상자", ...labels.flatMap((l) => [`${l}(명)`, `${l}(%)`])],
    ...years.map((y) => [`${y.year}`, String(y.targets), ...y.segments.flatMap((s) => [String(s.count), pct(s.share)])]),
  ];
}

// ── ⑤ 직전 회차 대비 등급 상승 (M26: 두 해 모두 응시한 사람, ⑥ 등급 이동과 같은 연결 · ⓓ gradeMoves) ──
export interface GradeRise {
  from: Grade;
  to: Grade;
  pairs: MovePair[];
}

export interface Promotion {
  /** 직전 연도 자료가 없으면 false (「직전 회차 없음」) */
  available: boolean;
  /** 올라간 사람(기준 연도 행) */
  members: MemberRow[];
  rises: GradeRise[];
}

/** prevAll = 직전 연도 필터 전 전체 행(분야 · 소속이 바뀐 사람도 잇는다), rows = 기준 연도 범위 행 */
export function promotionOf(prevAll: readonly MemberRow[] | null, rows: readonly MemberRow[], prevYear: number, year: number): Promotion {
  if (!prevAll) return { available: false, members: [], rises: [] };
  const up = gradeMoves(prevAll, rows, prevYear, year).up;
  const map = new Map<string, GradeRise>();
  for (const p of up) {
    const from = p.prev.grade!;
    const to = p.cur.grade!;
    const key = `${from}>${to}`;
    const g = map.get(key) ?? { from, to, pairs: [] };
    g.pairs.push(p);
    map.set(key, g);
  }
  const gi = (g: Grade) => GRADE_ORDER.indexOf(g);
  const rises = [...map.values()].sort((a, b) => gi(a.from) - gi(b.from) || gi(a.to) - gi(b.to));
  return { available: true, members: up.map((p) => p.cur), rises };
}

/** 「무등급→Advanced 1 · Advanced→Expert 1 · Basic→Advanced 1」 */
export const promotionText = (rises: readonly GradeRise[]): string => rises.map((r) => `${r.from}→${r.to} ${r.pairs.length}`).join(" · ");

// ── 표 페이지 (15명씩) ──
export interface Page<T> {
  items: T[];
  page: number;
  pages: number;
  total: number;
  /** 화면 글자용 1부터 시작하는 범위. 비면 0–0 */
  from: number;
  to: number;
}

export const PAGE_SIZE = 15;

export function pageOf<T>(list: readonly T[], page: number, size = PAGE_SIZE): Page<T> {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(1, page), pages);
  const start = (p - 1) * size;
  const items = list.slice(start, start + size);
  return { items, page: p, pages, total: list.length, from: items.length ? start + 1 : 0, to: start + items.length };
}