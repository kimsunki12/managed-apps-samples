// ③ 조직별 현황 카드 계산 (11/9 v2 「2. 대시보드 수정 요청사항」 Ⅲ-2 ③ A93~A101)
//   1 담당 × 기술분야 기술보유율 → 2 등급 분포 · 전체인원 대비 취득률 → 3 응시율 · 응시자 대비 취득률
//   → 4 응시 · 취득 현황 표(② 기술분야별 표와 같은 열 · 같은 산식) → 5 응시율 × 전체인원 대비 취득률 버블
// 비교 단위(담당 / 팀)는 unitOf로 받는다(행의 division · team = 공통 매핑 값). 담당 · 팀 필터와 관계없이 전사를 비교하고,
// 기술분야 필터는 호출하는 쪽이 rows에 이미 적용한다
// 응시 · 취득 · 등급 인원은 공통 statOf · byGrade, 표 칸은 ② fieldStatOf로 세어 ①②⑥ 화면과 분모가 같다.
// 모든 칸 · 조각은 그 집계에 들어간 구성원을 함께 돌려줘 명단 팝업 · 데이터 다운로드 인원이 화면 숫자와 같다(Ⅲ-1 8 · 9)
import { holdingBand, meanOf, tenthText } from "../dashboardModel.ts";
import { groupRows, pct, statOf, type Stat } from "./aggregate.ts";
import { fieldStatOf, TOTAL_KEY, type FieldStat } from "./fieldStatus.ts";
import {
  fieldsPresent, GRADE_SEGMENT_LABEL, gradeSegments, holdingRate, isAttended,
  type CsvTable, type GradeSegment, type GroupOptions, type HoldingBase, type LabeledRows, type OrgRow,
} from "./orgCommon.ts";
import { cellsCsv, type TableCell } from "./segments.ts";

export type OrgUnit = "division" | "team";
export const ORG_UNIT_LABEL: Readonly<Record<OrgUnit, string>> = { division: "담당", team: "팀" };

export interface OrgGroup<R> {
  key: string;
  rows: R[];
  stat: Stat;
}

/** 비교 단위별 묶음 = 공통 groupRows(집계 statOf). options.order(매핑이 정한 조직 순서)를 먼저, 나머지는 가나다순, options.last(미지정)는 맨 끝 */
export function orgGroups<R extends OrgRow>(rows: readonly R[], unitOf: (r: OrgRow) => string, options: GroupOptions = {}): OrgGroup<R>[] {
  return groupRows(rows, unitOf, options).map((g) => ({ key: g.key, rows: g.rows as R[], stat: g.stat }));
}

const acquiredOf = <R extends OrgRow>(rows: readonly R[]): R[] => rows.filter((r) => r.acquired);

// ── 1. 담당 × 기술분야 기술보유율 (M23) ──
export interface HoldingCell<R> {
  rate: number | null;
  band: 0 | 1 | 2 | null;
  text: string;
  /** 분모에 들어간 인원 (대상자 전원 또는 응시자만). 셀을 누르면 이 명단 */
  members: R[];
}

export interface OrgHoldingRow<R> {
  key: string;
  cells: Record<string, HoldingCell<R>>;
  total: HoldingCell<R>;
}

export interface OrgHoldingTable<R> {
  fields: string[];
  rows: OrgHoldingRow<R>[];
  /** 마지막 '총계' 행 */
  total: OrgHoldingRow<R>;
}

function holdingCell<R extends OrgRow>(rows: readonly R[], base: HoldingBase): HoldingCell<R> {
  const members = base === "all" ? [...rows] : rows.filter(isAttended);
  const rate = holdingRate(members, base);
  return { rate, band: holdingBand(rate), text: rate === null ? "-" : tenthText(rate), members };
}

function holdingRow<R extends OrgRow>(key: string, rows: readonly R[], fields: readonly string[], fieldOf: (r: R) => string, base: HoldingBase): OrgHoldingRow<R> {
  const cells: Record<string, HoldingCell<R>> = {};
  for (const f of fields) cells[f] = holdingCell(rows.filter((r) => fieldOf(r) === f), base);
  return { key, cells, total: holdingCell(rows, base) };
}

export function orgHoldingTable<R extends OrgRow>(
  groups: readonly OrgGroup<R>[], rows: readonly R[], fieldOf: (r: R) => string, fieldOrder: readonly string[], base: HoldingBase,
): OrgHoldingTable<R> {
  const fields = fieldsPresent(rows, fieldOf, fieldOrder);
  return {
    fields,
    rows: groups.map((g) => holdingRow(g.key, g.rows, fields, fieldOf, base)),
    total: holdingRow("총계", rows, fields, fieldOf, base),
  };
}

/** 표 카드 다운로드 = 화면의 표 그대로 */
export function orgHoldingCsv<R>(table: OrgHoldingTable<R>, unitLabel: string): CsvTable {
  const line = (r: OrgHoldingRow<R>) => [r.key, ...table.fields.map((f) => r.cells[f].text), r.total.text];
  return { header: [unitLabel, ...table.fields, "총계"], rows: [...table.rows.map(line), line(table.total)] };
}

// ── 2. 담당별 등급 분포 · 전체인원 대비 취득률 (M14 · 왼쪽 열 M12) ──
export interface OrgGradeBar<R> {
  key: string;
  targets: number;
  /** 미응시 → 무등급 → Basic → Advanced → Expert, 분모 = 대상자 */
  segments: GradeSegment<R>[];
  /** 전체인원 대비 취득률 = 취득자 ÷ 대상자 */
  acquireRate: number | null;
  acquired: R[];
}

export function orgGradeBars<R extends OrgRow>(groups: readonly OrgGroup<R>[]): OrgGradeBar<R>[] {
  return groups.map((g) => ({
    key: g.key,
    targets: g.stat.target,
    segments: gradeSegments(g.rows),
    acquireRate: g.stat.acquireRate,
    acquired: acquiredOf(g.rows),
  }));
}

/** 카드 2 데이터 다운로드: 구분 = 「조직 · 등급 조각」. 대상자 전원이 한 번씩 */
export const orgGradeParts = <R extends OrgRow>(bars: readonly OrgGradeBar<R>[]): LabeledRows<R>[] =>
  bars.flatMap((b) => b.segments.map((s) => ({ label: `${b.key} · ${GRADE_SEGMENT_LABEL[s.grade]}`, rows: s.members })));

// ── 3. 담당별 응시율 · 응시자 대비 취득률 (M4 · M13, 가로 막대 2개 묶음) ──
export interface OrgRateBar<R> {
  key: string;
  /** 응시율 = 응시자 ÷ 대상자. 막대를 누르면 분자(응시자) 명단 */
  attendRate: number | null;
  attended: R[];
  notTaken: R[];
  /** 응시자 대비 취득률 = 취득자 ÷ 응시자. 막대를 누르면 분자(취득자) 명단 */
  acquireRateOfAttended: number | null;
  acquired: R[];
}

export function orgRateBars<R extends OrgRow>(groups: readonly OrgGroup<R>[]): OrgRateBar<R>[] {
  return groups.map((g) => ({
    key: g.key,
    attendRate: g.stat.attendRate,
    attended: g.rows.filter(isAttended),
    notTaken: g.rows.filter((r) => !isAttended(r)),
    acquireRateOfAttended: g.stat.acquireRateOfAttended,
    acquired: acquiredOf(g.rows),
  }));
}

/** 카드 3 데이터 다운로드: 구분 = 「조직 · 응시(취득) / 응시(미취득) / 미응시」. 대상자 전원이 한 번씩 */
export const orgRateParts = <R extends OrgRow>(bars: readonly OrgRateBar<R>[]): LabeledRows<R>[] =>
  bars.flatMap((b) => {
    const got = new Set(b.acquired);
    return [
      { label: `${b.key} · 응시(취득)`, rows: b.acquired },
      { label: `${b.key} · 응시(미취득)`, rows: b.attended.filter((r) => !got.has(r)) },
      { label: `${b.key} · 미응시`, rows: b.notTaken },
    ];
  });

// ── 4. 담당별 응시 · 취득 현황 표 (신설, ② 기술분야별 응시 · 취득 현황 표와 같은 열 D86 · D100) ──
/** 첫 열(담당 / 팀) 다음 열. 순서 · 이름은 v2 D86(② 표)과 같다 */
export const ORG_STATUS_COLUMNS = [
  "대상자", "응시자", "미응시", "응시율", "무등급", "Basic", "Advanced", "Expert", "취득자", "전체인원 대비 취득률", "응시자 대비 취득률",
] as const;

/** 표 맨 아래 「전체」 행 이름(② 표와 같음) */
export const ORG_TOTAL_KEY = TOTAL_KEY;

/** 표 한 줄. 인원 칸은 그 인원, 비율 칸은 분자 인원을 명단으로 (② fieldTableRow와 같은 규칙) */
export function orgStatusRow(s: FieldStat): TableCell[] {
  const part = (k: string) => s.bar.find((b) => b.key === k)?.rows ?? [];
  const n = (rows: TableCell["rows"]): TableCell => ({ text: rows.length.toLocaleString(), rows });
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

export interface OrgStatusTable {
  head: string[];
  rows: TableCell[][];
  /** 「전체」 행 = 범위 전체에 같은 산식(조직 행의 단순 평균 아님) */
  total: TableCell[];
}

export function orgStatusTable(groups: readonly OrgGroup<OrgRow>[], rows: readonly OrgRow[], unitLabel: string): OrgStatusTable {
  return {
    head: [unitLabel, ...ORG_STATUS_COLUMNS],
    rows: groups.map((g) => orgStatusRow(fieldStatOf(g))),
    total: orgStatusRow(fieldStatOf({ key: ORG_TOTAL_KEY, rows: [...rows], stat: statOf(rows) })),
  };
}

/** 표 카드 다운로드 = 화면의 표 그대로(머리 + 조직 행 + 전체 행). 인원은 쉼표 없이, 비율은 % 없이 */
export const orgStatusCsv = (t: OrgStatusTable): string[][] => cellsCsv(t.head, [...t.rows, t.total]);

// ── 5. 응시율 × 전체인원 대비 취득률 버블 (x = M4 · y = M12 · 크기 = M3) ──
export interface OrgBubble<R> {
  key: string;
  /** 응시율 */
  x: number;
  /** 전체인원 대비 취득률 (취득자 ÷ 대상자) */
  y: number;
  /** 응시 인원 (버블 크기) */
  size: number;
  members: R[];
}

export function orgBubbles<R extends OrgRow>(groups: readonly OrgGroup<R>[]): { points: OrgBubble<R>[]; meanX: number | null; meanY: number | null } {
  const points = groups
    .filter((g) => g.stat.attendRate !== null && g.stat.acquireRate !== null)
    .map((g) => ({ key: g.key, x: g.stat.attendRate as number, y: g.stat.acquireRate as number, size: g.stat.attended, members: g.rows }));
  // 점선 = 조직 값의 단순 평균 (가중 평균 아님, D101)
  return { points, meanX: meanOf(points.map((p) => p.x)), meanY: meanOf(points.map((p) => p.y)) };
}

/** 카드 5 데이터 다운로드: 구분 = 버블(조직) 이름 */
export const orgBubbleParts = <R extends OrgRow>(points: readonly OrgBubble<R>[]): LabeledRows<R>[] =>
  points.map((p) => ({ label: p.key, rows: p.members }));

export interface BubbleAxis {
  lo: number;
  hi: number;
  /** 눈금 5개(구간 4칸, 시안과 같이 등간격) */
  ticks: { value: number; text: string }[];
}

/** 버블 축 범위: 값의 최소 ~ 최대에 양쪽 여유(퍼짐의 12%, 최소 1%p)를 더한다(0~100 안). 눈금 글자는 소수 첫째 자리 % */
export function bubbleAxis(values: readonly number[]): BubbleAxis {
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 100;
  const pad = Math.max((max - min) * 0.12, 1);
  let lo = Math.max(0, min - pad);
  let hi = Math.min(100, max + pad);
  if (hi - lo < 4) {
    hi = Math.min(100, lo + 4);
    lo = Math.max(0, hi - 4);
  }
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4).map((value) => ({ value, text: pct(value) }));
  return { lo, hi, ticks };
}
