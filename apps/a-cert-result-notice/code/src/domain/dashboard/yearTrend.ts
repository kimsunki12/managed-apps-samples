// ⑥ 연도별 추이 계산 (3_대시보드 Ⅲ-2 ⑥ 129~136행). 화면(YearTrend.tsx)은 이 결과를 그리기만 한다
// - 카드 1 응시율 · 취득률 추이: 연도별 응시율 · 전체인원 대비 취득률(대상 기준) · 응시자 대비 취득률 (v2 지표 M4 · M12 · M13)
// - 카드 2 등급 구성 추이: 대상자 기준 100% 누적(미응시 · 무등급 · Basic · Advanced · Expert)
// - 카드 3 등급 이동(직전 → 기준): 두 연도 모두 응시하고 같은 사람으로 이어진 사람만(사번 → 이메일, years.ts personIndex)
// - 카드 4 기술분야(또는 담당 · 팀)별 추이: 연도별 전체인원 대비 취득률 · 기준 연도 Expert 비중(Expert ÷ 취득자, v2 M24)과 직전 대비 변화(M25)
// - 카드마다 [데이터 다운로드]: 표 카드는 화면 표 그대로, 그래프 카드는 그 카드가 센 사람 명단에 「구분」(선 · 막대 조각 · 칸 이름)을 붙인다(v2 D60)
// 집계 · 비율 · 변화(%p)는 모두 ⓐ aggregate.ts(statOf · byGrade · groupRows · deltaPp)를 써서 ① 전사 요약과 같은 값이 나온다.
// 위쪽 범위 필터는 연도마다 그 연도 행의 분야 · 담당 · 팀 값으로 걸어서 넘긴다(DashScreenProps.matches)
import { GRADE_ORDER, type Grade } from "../certRules.ts";
import { scaledRatio, tenthText } from "../dashboardModel.ts";
import { emailKey } from "../emailKey.ts";
import { METRIC_DEFINITIONS, byGrade, deltaPp, deltaText, groupRows, metricDefinitionLine, rate, sortKeys, statOf, type Group, type Stat } from "./aggregate.ts";
import type { MemberRow, YearRows } from "./contract.ts";
import { cardMemberColumns, type CardDownload, type CardMemberGroup, type CsvCell, type CsvColumn } from "./csv.ts";
import { personIndex } from "./years.ts";

// ── 공통 ──

/** 표 칸의 변화 글자. 공통 deltaText와 같은 표기(0은 「– 0.0%p」, 요청서 ⑥ 캡처는 ▲ 0.0%p). 비교할 값이 없으면 「-」 */
export function changeText(d: number | null): string {
  return d === null ? "-" : deltaText(d);
}

export function changeTone(d: number | null): "up" | "down" | "none" {
  return d === null || d === 0 ? "none" : d > 0 ? "up" : "down";
}

/** 막대 칸 안에 쓰는 정수 %. 대시보드 비율 규칙(RATE_ROUNDING, 반올림)을 정수 연산으로 따른다. 2/3 → 67, 1/8 → 13 */
export function pctInt(count: number, total: number): number | null {
  return scaledRatio(count, total, 100);
}

const byYearAsc = (years: readonly YearRows[]) => [...years].sort((a, b) => a.year - b.year);
/** 등급 이동에 쓰는 등급: 응시자의 최종 등급(M10 resultGrade. v2 M26 출처 S7 · M10). 직전 연도 행은 그해 결과다 */
const moveGradeOf = (r: MemberRow): Grade | null => (r.status === "응시" ? r.resultGrade ?? r.grade : null);
const isTaken = (r: MemberRow) => moveGradeOf(r) !== null;

// ── 카드 1 응시율 · 취득률 추이 ──

export type RateKey = "attendRate" | "acquireRate" | "acquireRateOfAttended";

/** 선 순서 · 이름. 점을 누르면 응시율 → 응시자, 두 취득률 → 취득자 명단 */
export const RATE_LINES: readonly { key: RateKey; label: string }[] = [
  { key: "attendRate", label: "응시율" },
  { key: "acquireRate", label: "전체인원 대비 취득률" },
  { key: "acquireRateOfAttended", label: "응시자 대비 취득률" },
];

export interface RatePoint {
  year: number;
  stat: Stat;
  rows: readonly MemberRow[];
}

export function rateTrend(years: readonly YearRows[]): RatePoint[] {
  return byYearAsc(years).map((y) => ({ year: y.year, stat: statOf(y.rows), rows: y.rows }));
}

/** 점을 눌렀을 때 명단. 인원 수는 그 점의 분자(statOf의 attended 또는 acquired)와 같다 */
export function rateMembers(rows: readonly MemberRow[], key: RateKey): MemberRow[] {
  return key === "attendRate" ? rows.filter((r) => r.status === "응시") : rows.filter((r) => r.status === "응시" && r.acquired);
}

// ── 카드 2 등급 구성 추이 ──

export type MixGrade = Grade | "미응시";

/** 아래에서 위로 쌓는 순서(범례도 같은 순서) */
export const MIX_ORDER: readonly MixGrade[] = ["미응시", ...GRADE_ORDER];

export interface MixSeg {
  grade: MixGrade;
  count: number;
  /** 대상자 대비 %(0~100). 대상자가 없으면 null */
  pct: number | null;
  /** 명단 팝업에 넘길 행(aggregate.byGrade의 Group.rows) */
  rows: readonly MemberRow[];
}

export interface GradeMixYear {
  year: number;
  target: number;
  segs: MixSeg[];
}

export function gradeMixTrend(years: readonly YearRows[]): GradeMixYear[] {
  return byYearAsc(years).map((y) => {
    const groups = new Map<string, Group>(byGrade(y.rows).map((g) => [g.key, g]));
    const target = y.rows.length;
    return {
      year: y.year,
      target,
      segs: MIX_ORDER.map((grade) => {
        const rows = groups.get(grade)?.rows ?? [];
        return { grade, count: rows.length, pct: rate(rows.length, target), rows };
      }),
    };
  });
}

/** 등급(또는 「미응시」)이 같은 행. aggregate.byGrade와 같은 기준 */
export function gradeMembers(rows: readonly MemberRow[], g: MixGrade): MemberRow[] {
  return rows.filter((r) => (r.grade ?? "미응시") === g);
}

// ── 카드 3 등급 이동 ──

/** 표의 행(직전) · 열(기준) 순서. 요청서 캡처: Expert → 무등급 */
export const MOVE_ORDER: readonly Grade[] = ["Expert", "Advanced", "Basic", "무등급"];

export type MoveKind = "up" | "same" | "down";

export function moveKindOf(prev: Grade, cur: Grade): MoveKind {
  const d = GRADE_ORDER.indexOf(cur) - GRADE_ORDER.indexOf(prev);
  return d > 0 ? "up" : d < 0 ? "down" : "same";
}

export interface MovePair {
  prev: MemberRow;
  cur: MemberRow;
  kind: MoveKind;
}

export interface GradeMoves {
  prevYear: number;
  baseYear: number;
  /** cells[직전 등급][기준 등급] */
  cells: Record<Grade, Record<Grade, MovePair[]>>;
  up: MovePair[];
  same: MovePair[];
  down: MovePair[];
  /** 두 연도 모두 응시해 표에 들어간 사람 수 */
  linked: number;
  /** linked 중 한쪽 사번이 비어 이메일로 이은 사람 수 */
  linkedByEmail: number;
  /** 기준 연도 응시자 중 표에서 빠진 사람: 사번 · 이메일 모두 없음 · 직전 연도 결과에 없음 · 직전 연도 미응시 */
  excluded: { noKey: number; notInPrev: number; prevNotTaken: number };
}

/** 기준 연도 응시자를 직전 연도 행과 잇는다(사번 → 이메일. 양쪽 사번이 다르면 다른 사람).
 *  위쪽 필터는 기준 연도 행에만 걸고(curRows), 직전 연도 행(prevRows)은 필터 전 전체를 넘긴다 — 분야 · 소속이 바뀐 사람도 잇기 위해서다 */
export function gradeMoves(prevRows: readonly MemberRow[], curRows: readonly MemberRow[], prevYear: number, baseYear: number): GradeMoves {
  const findPrev = personIndex(prevRows);
  const cells = Object.fromEntries(GRADE_ORDER.map((p) => [p, Object.fromEntries(GRADE_ORDER.map((c) => [c, [] as MovePair[]]))])) as GradeMoves["cells"];
  const out: GradeMoves = {
    prevYear, baseYear, cells, up: [], same: [], down: [], linked: 0, linkedByEmail: 0, excluded: { noKey: 0, notInPrev: 0, prevNotTaken: 0 },
  };
  for (const cur of curRows) {
    if (!isTaken(cur)) continue;
    if (!cur.empNo && !emailKey(cur.email)) {
      out.excluded.noKey += 1;
      continue;
    }
    const prev = findPrev(cur);
    if (!prev) {
      out.excluded.notInPrev += 1;
      continue;
    }
    if (!isTaken(prev)) {
      out.excluded.prevNotTaken += 1;
      continue;
    }
    const p = moveGradeOf(prev)!;
    const c = moveGradeOf(cur)!;
    const pair: MovePair = { prev, cur, kind: moveKindOf(p, c) };
    cells[p][c].push(pair);
    out[pair.kind].push(pair);
    out.linked += 1;
    if (!(cur.empNo && prev.empNo)) out.linkedByEmail += 1;
  }
  return out;
}

// ── 카드 4 기술분야 · 담당 · 팀별 추이 ──

export interface FieldTrendRow {
  key: string;
  /** 연도 → 그 연도 그 키의 묶음(aggregate.groupRows). 그 연도에 행이 없으면 키가 없다 */
  byYear: Map<number, Group>;
  /** 취득률(대상 기준) 기준 − 직전, %p */
  acquireChange: number | null;
  /** 기준 연도 Expert ÷ 취득자 × 100 (v2 M24) */
  expertShare: number | null;
  expertShareChange: number | null;
}

/** Expert 비중 = Expert ÷ 취득자 × 100 (v2 M24. 취득자가 없으면 null) */
export const expertShareOf = (s: Stat | undefined): number | null => (s ? rate(s.grades.Expert, s.acquired) : null);

/** keyOf로 묶은 연도별 집계. 줄 순서는 aggregate.sortKeys(order 순 → 나머지 가나다순 → last).
 *  과거 연도에만 있는 키(개편 전 조직 등)도 줄로 남겨 숫자가 사라지지 않게 한다 */
export function fieldTrend(
  years: readonly YearRows[], baseYear: number, keyOf: (r: MemberRow) => string, order: readonly string[] = [], last: readonly string[] = [],
): FieldTrendRow[] {
  const prevYear = baseYear - 1;
  const perYear = new Map<number, Map<string, Group>>();
  for (const y of years) perYear.set(y.year, new Map(groupRows(y.rows, keyOf).map((g) => [g.key, g])));
  const keys = sortKeys([...perYear.values()].flatMap((m) => [...m.keys()]), order, last);
  return keys.map((key) => {
    const byYear = new Map<number, Group>();
    for (const [y, m] of perYear) {
      const g = m.get(key);
      if (g) byYear.set(y, g);
    }
    const cur = byYear.get(baseYear)?.stat;
    const prev = byYear.get(prevYear)?.stat;
    const expertShare = expertShareOf(cur);
    return {
      key,
      byYear,
      acquireChange: deltaPp(cur?.acquireRate ?? null, prev?.acquireRate ?? null),
      expertShare,
      expertShareChange: deltaPp(expertShare, expertShareOf(prev)),
    };
  });
}

const csvRate = (v: number | null | undefined) => (v === null || v === undefined ? "" : tenthText(v));
// 변화는 숫자로 넘긴다: 글자 「-16.0」은 csv.ts가 수식 막기로 앞에 ' 를 붙이기 때문
const csvChange = (d: number | null): CsvCell => (d === null ? "" : Number(d.toFixed(1)));

/** 표 카드 CSV(첫 줄 머리글). 화면 표와 같은 줄 · 칸(비율은 % 없이 소수 첫째 자리 글자, 변화는 부호 있는 %p 숫자), 끝에 연도별 대상자 수를 덧붙인다 */
export function fieldTrendCsv(rows: readonly FieldTrendRow[], shownYears: readonly number[], baseYear: number, keyLabel: string): CsvCell[][] {
  const header = [
    keyLabel,
    ...shownYears.map((y) => `전체인원 대비 취득률 ${y}년(%)`),
    "전체인원 대비 취득률 변화(%p)",
    `Expert 비중 ${baseYear}년(%)`,
    "Expert 비중 변화(%p)",
    ...shownYears.map((y) => `대상자 ${y}년(명)`),
  ];
  return [
    header,
    ...rows.map((r) => [
      r.key,
      ...shownYears.map((y) => csvRate(r.byYear.get(y)?.stat.acquireRate)),
      csvChange(r.acquireChange),
      csvRate(r.expertShare),
      csvChange(r.expertShareChange),
      ...shownYears.map((y) => r.byYear.get(y)?.stat.target ?? 0),
    ]),
  ];
}

// ── 카드 [데이터 다운로드] (v2 D60) ──

/** 카드 아래 지표 정의(v2 D55 · Ⅲ-4 지표 정의). 공통 정의는 ⓐ METRIC_DEFINITIONS에서 가져온다 */
export const RATE_DEFINITION = `${metricDefinitionLine("attendRate", "acquireRate", "acquireRateOfAttended")} · ${METRIC_DEFINITIONS.acquired.definition}(M10)`;
export const MIX_DEFINITION = `등급 구성 = 연도별 대상 중 미응시 · 무등급 · Basic · Advanced · Expert 비율(합계 100%) · 등급 = 최종 등급(M10)`;
export const MOVE_DEFINITION = "등급 이동 = 두 연도 모두 응시하고 사번(없으면 이메일)으로 이어진 사람의 직전 연도 등급 → 기준 연도 등급 · 직전 연도 = 그해 결과 등급 · 기준 연도 = 최종 등급(M10)";
export const FIELD_DEFINITION = `${METRIC_DEFINITIONS.acquireRate.definition} · Expert 비중 = Expert ÷ 취득(M24)`;

type CardGroup = CardMemberGroup;

/** 카드 1: 연도마다 대상자를 취득 · 응시(미취득) · 미응시로 한 번씩만 나눈다(세 선의 분자 · 분모가 모두 이 명단에서 나온다) */
export function rateGroups(years: readonly YearRows[]): CardGroup[] {
  return byYearAsc(years).flatMap((y) => [
    { label: `${y.year}년 취득`, rows: y.rows.filter((r) => r.status === "응시" && r.acquired) },
    { label: `${y.year}년 응시 · 미취득`, rows: y.rows.filter((r) => r.status === "응시" && !r.acquired) },
    { label: `${y.year}년 미응시`, rows: y.rows.filter((r) => r.status !== "응시") },
  ]);
}

/** 카드 2: 연도 × 막대 조각(미응시 · 무등급 · Basic · Advanced · Expert) */
export function mixGroups(years: readonly YearRows[]): CardGroup[] {
  return gradeMixTrend(years).flatMap((m) => m.segs.map((s) => ({ label: `${m.year}년 ${s.grade}`, rows: s.rows })));
}

/** 카드 3: 표 칸(직전 등급 → 기준 등급, 상승 · 유지 · 하락). 사람은 기준 연도 행 */
export function moveGroups(mv: GradeMoves): CardGroup[] {
  const label: Record<MoveKind, string> = { up: "상승", same: "유지", down: "하락" };
  return MOVE_ORDER.flatMap((p) =>
    MOVE_ORDER.flatMap((c) => {
      const pairs = mv.cells[p][c];
      return pairs.length ? [{ label: `${mv.prevYear}년 ${p} → ${mv.baseYear}년 ${c} (${label[moveKindOf(p, c)]})`, rows: pairs.map((x) => x.cur) }] : [];
    }),
  );
}

/** ⑥ 카드 명단 열 = ⓐ cardMemberColumns(기준 연도) + 앞에 「연도」. 한 파일에 직전 연도 행이 섞이므로
 *  응시 상태는 그 행 연도의 상태로, 직전 연도 행은 그해 결과를 직전 연도 점수 · 등급 칸에 쓰고 기준 연도 칸은 비운다 */
export function trendMemberColumns(baseYear: number): CsvColumn[] {
  const yy = (y: number) => `${String(((y % 100) + 100) % 100).padStart(2, "0")}년`;
  const cur = yy(baseYear), prev = yy(baseYear - 1);
  const isPrev = (r: MemberRow) => r.year < baseYear;
  const prevScore = (r: MemberRow) => (isPrev(r) ? r.curScore : r.prevScore);
  const prevGrade = (r: MemberRow) => (isPrev(r) ? r.curGrade : r.prevGrade) ?? "";
  return [
    { label: "연도", value: (r) => r.year },
    ...cardMemberColumns(baseYear).map((c): CsvColumn => {
      if (c.label === `${cur} 응시 상태`) return { label: "응시 상태", value: (r) => r.status };
      if (c.label === `${prev} 점수`) return { label: c.label, value: prevScore };
      if (c.label === `${prev} 등급`) return { label: c.label, value: prevGrade };
      if (c.label.startsWith(cur)) return { label: c.label, value: (r) => (isPrev(r) ? null : c.value(r)) };
      return c;
    }),
  ];
}

/** 그래프 카드 [데이터 다운로드] 내용(ⓐ Card download). 구분 + trendMemberColumns. 명단은 누를 때 만든다 */
export const trendDownload = (fileName: string, groups: () => readonly CardMemberGroup[], baseYear: number): CardDownload =>
  ({ fileName, table: () => trendTable(groups(), baseYear) });

/** 구분 + trendMemberColumns 표(첫 줄 머리글) */
export function trendTable(groups: readonly CardMemberGroup[], baseYear: number): CsvCell[][] {
  const cols = trendMemberColumns(baseYear);
  return [["구분", ...cols.map((c) => c.label)], ...groups.flatMap((g) => g.rows.map((r) => [g.label, ...cols.map((c) => c.value(r))]))];
}
