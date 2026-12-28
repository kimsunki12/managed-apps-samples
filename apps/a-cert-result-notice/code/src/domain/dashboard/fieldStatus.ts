// ② 기술분야별 현황 카드 계산 (Contoso 11/9 v2 「2. 대시보드」 Ⅲ-2 ② A80~A91, Ⅲ-4 M1~M20)
// 카드 순서: 응시율 · 취득률 이중 고리 → 등급 분포 · 전체인원 대비 취득률 → 응시 · 취득 현황 표 → 핵심스킬 성숙도(skillMaturity.ts)
//          → 최저~최고점 / 응시율 × 전체인원 대비 취득률 → 점수 분포(전 분야 소형 히스토그램) → 기술분야 × 직급 Target
// 16개 분야 / 27개 표준명을 바꾸면 byField의 층위만 바뀌고 모든 카드가 그 층위로 다시 집계된다 (A81 1)
// 「분야 미정」(인사 기술분야 빈칸 미응시자)은 byField가 맨 끝 줄로 둔다. 27개 표준명 층위는 inStdLevel=false 행이 이미 빠져 있다(ⓐ inLevel).
// 인사 기술분야가 빈 응시자를 응시 분야로 센 행(fieldAssumedAt)은 인원만 따로 세어 화면 주석으로 알린다
// ③ 조직별 · ④ 담당 · ⑤ 팀 표도 fieldStatOf · fieldTableRow · FIELD_TABLE_HEAD · fieldTableCsv를 그대로 쓴다(첫 열 이름만 다름). 이름 · 시그니처를 바꾸지 않는다
import { meanOf, rateTenth } from "../dashboardModel.ts";
import { formatAverage, formatScore } from "../scoreDisplay.ts";
import { attendBand, byField, pct, statOf, type AttendBand, type Group } from "./aggregate.ts";
import { RANK_TIERS, RANK_TIER_LABEL, type FieldLevel, type MemberRow, type RankTier, type TargetGrade } from "./contract.ts";
import { dashboardGradeFloor, scoreBinEdges, tierTargetOf } from "./dashboardThresholds.ts";
import { assumedRowsAt, cellsCsv, gradeParts, isAttended, type GradePart, type Segment, type TableCell } from "./segments.ts";

export type { TableCell } from "./segments.ts";

/** 등급 분포 막대(카드 2) 순서와 이름. 왼쪽부터 미응시 → Expert */
export const FIELD_BAR_ORDER: readonly GradePart[] = ["absent", "noneAttended", "Basic", "Advanced", "Expert"];
export const FIELD_BAR_LABEL: Partial<Record<GradePart, string>> = { absent: "미응시", noneAttended: "무등급" };

export interface FieldStat extends Group {
  band: AttendBand;
  /** FIELD_BAR_ORDER 순서. share = 대상 대비 */
  bar: Segment[];
  attendedRows: MemberRow[];
  absentRows: MemberRow[];
  acquiredRows: MemberRow[];
  /** 최종점수가 있는 응시자의 점수 */
  scored: number[];
  minScore: number | null;
  maxScore: number | null;
  meanScore: number | null;
}

export const TOTAL_KEY = "전체";

export function fieldStatOf(g: Group): FieldStat {
  const attendedRows = g.rows.filter(isAttended);
  const scored = attendedRows.flatMap((r) => (r.finalScore !== null && Number.isFinite(r.finalScore) ? [r.finalScore] : []));
  return {
    ...g,
    band: attendBand(g.stat.attendRate),
    bar: gradeParts(g.rows, FIELD_BAR_ORDER, FIELD_BAR_LABEL),
    attendedRows,
    absentRows: g.rows.filter((r) => !isAttended(r)),
    acquiredRows: g.rows.filter((r) => r.acquired),
    scored,
    minScore: scored.length ? Math.min(...scored) : null,
    maxScore: scored.length ? Math.max(...scored) : null,
    meanScore: meanOf(scored),
  };
}

export interface FieldStatus {
  /** 행이 있는 분야만, 층위의 표시 순서대로 */
  fields: FieldStat[];
  /** 범위 안 행 전체(= 표의 「전체」 행). 분야 행을 더하면 이 값과 같다 */
  total: FieldStat;
  /** 지금 층위의 기술분야를 응시 분야로 대신 센 인원(인사 기술분야 빈칸 응시자). 16개 분야 → noticeAssumed, 27개 표준명 → fieldAssumed */
  assumedRows: MemberRow[];
}

export function fieldStatus(rows: readonly MemberRow[], level: FieldLevel): FieldStatus {
  return {
    fields: byField(rows, level).map(fieldStatOf),
    total: fieldStatOf({ key: TOTAL_KEY, rows: [...rows], stat: statOf(rows) }),
    assumedRows: assumedRowsAt(rows, level),
  };
}

// ── 카드 3: 응시 · 취득 현황 표 + CSV (D86 열 순서) ──
export const FIELD_TABLE_HEAD = [
  "기술분야",
  "대상자",
  "응시자",
  "미응시",
  "응시율",
  "무등급",
  "Basic",
  "Advanced",
  "Expert",
  "취득자",
  "전체인원 대비 취득률",
  "응시자 대비 취득률",
] as const;

export function fieldTableRow(s: FieldStat): TableCell[] {
  const part = (k: GradePart) => s.bar.find((b) => b.key === k)?.rows ?? [];
  const n = (rows: MemberRow[]): TableCell => ({ text: rows.length.toLocaleString(), rows });
  return [
    { text: s.key, rows: s.rows },
    n(s.rows),
    n(s.attendedRows),
    n(s.absentRows),
    { text: pct(s.stat.attendRate), rows: s.attendedRows },
    n(part("noneAttended")),
    n(part("Basic")),
    n(part("Advanced")),
    n(part("Expert")),
    n(s.acquiredRows),
    { text: pct(s.stat.acquireRate), rows: s.acquiredRows },
    { text: pct(s.stat.acquireRateOfAttended), rows: s.acquiredRows },
  ];
}

/** CSV 한 벌(머리 + 분야 행 + 전체 행). 인원은 쉼표 없이, 비율은 % 없이 소수 첫째 자리 */
export const fieldTableCsv = (status: FieldStatus): string[][] => cellsCsv(FIELD_TABLE_HEAD, [...status.fields, status.total].map(fieldTableRow));

// ── 카드 5: 최저~최고점 ──
/** 등급 기준선(점수 규칙 최신 저장본의 등급 하한, dashboardThresholds.ts) */
export function gradeLines(): readonly number[] {
  const f = dashboardGradeFloor();
  return [f.Basic, f.Advanced, f.Expert];
}

export interface ScoreRange {
  key: string;
  min: number;
  max: number;
  mean: number;
  /** 「최저~최고」 글자 (점수 표시 규칙) */
  label: string;
  meanText: string;
  rows: MemberRow[];
}

export function scoreRanges(fields: readonly FieldStat[]): ScoreRange[] {
  return fields.flatMap((s) =>
    s.minScore === null || s.maxScore === null || s.meanScore === null
      ? []
      : [{ key: s.key, min: s.minScore, max: s.maxScore, mean: s.meanScore, label: `${formatScore(s.minScore)}~${formatScore(s.maxScore)}`, meanText: formatAverage(s.scored), rows: s.attendedRows }],
  );
}

// ── 카드 7: 점수 분포 (D90 20점 구간, 전 분야 소형 히스토그램) ──

export interface ScoreBin {
  label: string;
  from: number;
  to: number;
  rows: MemberRow[];
}

/** 응시자 최종점수 분포. 구간 경계는 설정값(Ⅲ-1 A61 · F169, 「관리」 탭 「대시보드 기준값」, 기본 0 · 20 · 40 · 60 · 80 · 100).
 *  경계값은 위 구간, 100점은 마지막 구간(0~19 · … · 80~100). 점수가 없는 응시자는 넣지 않는다 */
export function scoreBins(rows: readonly MemberRow[], edges: readonly number[] = scoreBinEdges()): ScoreBin[] {
  const bins: ScoreBin[] = edges.slice(0, -1).map((from, i) => {
    const to = edges[i + 1];
    const last = i === edges.length - 2;
    return { label: `${from}~${last ? to : to - 1}`, from, to, rows: [] };
  });
  for (const r of rows) {
    if (!isAttended(r) || r.finalScore === null || !Number.isFinite(r.finalScore)) continue;
    const s = Math.max(edges[0], Math.min(edges[edges.length - 1], r.finalScore));
    const i = bins.findIndex((b, j) => s >= b.from && (s < b.to || j === bins.length - 1));
    if (i >= 0) bins[i].rows.push(r);
  }
  return bins;
}

export interface FieldHistogram {
  key: string;
  /** 오른쪽 위 「응시 n명」 */
  attended: number;
  bins: ScoreBin[];
}

/** 분야마다 히스토그램. 응시자가 없는 분야도 칸은 둔다(막대 0) */
export const fieldHistograms = (fields: readonly FieldStat[]): FieldHistogram[] =>
  fields.map((s) => ({ key: s.key, attended: s.attendedRows.length, bins: scoreBins(s.attendedRows) }));

// ── 카드 6: 응시율 × 전체인원 대비 취득률 버블 ──
export interface BubbleDatum {
  key: string;
  x: number;
  y: number;
  /** 버블 크기 = 응시 인원 */
  size: number;
  /** 누르면 그 분야 대상 전원 */
  rows: MemberRow[];
}

export function bubbleData(fields: readonly FieldStat[]): { points: BubbleDatum[]; meanX: number | null; meanY: number | null } {
  const points = fields.flatMap((s) =>
    s.stat.attendRate === null || s.stat.acquireRate === null ? [] : [{ key: s.key, x: s.stat.attendRate, y: s.stat.acquireRate, size: s.stat.attended, rows: s.rows }],
  );
  // 점선 = 기술분야 값의 단순 평균 (가중 평균 아님)
  return { points, meanX: meanOf(points.map((p) => p.x)), meanY: meanOf(points.map((p) => p.y)) };
}

// ── 카드 8: 기술분야 × 직급 Target 달성률 ──
export type MatrixBand = "high" | "mid" | "low";
export const MATRIX_EDGES = { high: 75, mid: 50 } as const;

/** Target 달성률 색 구간. 화면에 보이는 값(rateTenth)으로 가른다: 74.96%는 「75.0%」라 high (J80) */
export function matrixBand(rate: number | null): MatrixBand | null {
  if (rate === null) return null;
  const shown = rateTenth(rate);
  return shown >= MATRIX_EDGES.high ? "high" : shown >= MATRIX_EDGES.mid ? "mid" : "low";
}

export interface MatrixCell {
  tier: RankTier;
  /** 괄호 안 숫자 = 응시자 수. 누르면 이 응시자 명단 */
  attendedRows: MemberRow[];
  metRows: MemberRow[];
  rate: number | null;
  band: MatrixBand | null;
}

export interface MatrixRow {
  key: string;
  cells: MatrixCell[];
}

/** 직급 열과 Target(대시보드 기준값). 설정을 바꾸면 다음 그리기부터 바뀌므로 함수로 읽는다 */
export const matrixColumns = (): readonly { key: RankTier; label: string; target: TargetGrade }[] => RANK_TIERS.map((k) => ({ key: k, label: RANK_TIER_LABEL[k], target: tierTargetOf(k) }));

export function targetMatrix(fields: readonly FieldStat[]): MatrixRow[] {
  return fields.map((s) => ({
    key: s.key,
    cells: RANK_TIERS.map((tier) => {
      const attendedRows = s.attendedRows.filter((r) => r.rankTier === tier);
      const metRows = attendedRows.filter((r) => r.targetMet === true);
      const rate = attendedRows.length ? (metRows.length / attendedRows.length) * 100 : null;
      return { tier, attendedRows, metRows, rate, band: matrixBand(rate) };
    }),
  }));
}

/** 데이터 다운로드: 분야마다 직급별 Target 달성률(%) · 응시자 · 달성자 */
export function matrixCsv(rows: readonly MatrixRow[]): string[][] {
  return [
    ["기술분야", ...matrixColumns().flatMap((c) => [`${c.key} Target 달성률(%)`, `${c.key} 응시자`, `${c.key} 달성자`])],
    ...rows.map((m) => [m.key, ...m.cells.flatMap((c) => [c.rate === null ? "" : pct(c.rate).replace("%", ""), String(c.attendedRows.length), String(c.metRows.length)])]),
  ];
}
