// 결과 대시보드 공통 집계 (ⓐ 소유). 모든 화면이 같은 분모 · 같은 반올림 · 같은 순서를 쓰도록 여기서만 센다.
//   지표 정의는 METRIC_DEFINITIONS 한 곳(카드 아래 「지표 정의」 줄도 이것을 쓴다). 「취득률」이라는 이름은 쓰지 않고 「전체인원 대비 취득률」(M12)로 통일한다.
//   취득 = 최종 등급(M10) Basic 이상. 금년 미응시자는 ACQUIRE_COUNTS_PREVIOUS_ONLY(memberRows.ts)가 true일 때만 직전 연도 취득을 센다.
//   27개 표준명 층위에서는 inStdLevel=false인 행(표준명이 정해지지 않는 미응시자)을 뺀다(Contoso 회신 I7).
//   비율 글자는 소수 첫째 자리에서 반올림한다(사사오입, Contoso 11/10 회신 · 결정기록 J80, dashboardModel.ts RATE_ROUNDING). 색 구간도 화면에 보이는 값으로 가른다
// 명단 팝업 인원 = 클릭한 그래프 · 표의 집계 인원(A51.3): 집계 함수가 돌려주는 Group.rows를 그대로 openRoster에 넘기면 같아진다.
import { ATTEND_BAND_EDGES, rateTenth, tenthText } from "../dashboardModel.ts";
import { STD_FIELDS, STD_FIELD_ORDER, UNDECIDED_FIELD, noticeFieldOf } from "../fields.ts";
import { FIELD_LEVEL_LABEL, GRADES_DESC, RANK_TIERS, type DashFilter, type FieldLevel, type Grade, type MemberRow } from "./contract.ts";
import { UNASSIGNED_ORG } from "./orgMapping.ts";

// ───────────── 기술분야 16개 · 순서 ─────────────
// Contoso 인재육성팀 Teams 2026-11-10: 「대시보드 상 나타낼 기술분야를 16개로」 · 「웹/앱을 SW(SE)로 묶고 SW(BA)와 같은 층위로」 · 「27개로 구분 시에는 이전과 동일」.
// 대시보드만 SW를 SW(SE) · SW(BA)로 나눈다. 변환 · 처리 · 가점표 · 결과지 · 메일의 공지 분야(fields.ts noticeFieldOf, SW = WEB · APP · BA)는 그대로다.

/** 대시보드 16개 분야에서 SW를 나누는 표준명 */
const DASH_SW_SPLIT: Readonly<Record<string, string>> = { "SW(WEB)": "SW(SE)", "SW(APP)": "SW(SE)", "SW(BA)": "SW(BA)" };
/** 표준명 → 대시보드 16개 분야(SW(WEB) · SW(APP) → SW(SE), SW(BA) → SW(BA), 나머지는 공지 분야). 목록에 없는 이름은 그대로 */
export const dashFieldOf = (std: string): string => DASH_SW_SPLIT[std] ?? noticeFieldOf(std);
/** 16개 중 SW 두 분야 */
export const DASH_SW_FIELDS: readonly string[] = ["SW(SE)", "SW(BA)"];

/** 16개 분야 표시 순서. Contoso 회신 이미지(2026-11-10)의 순서 */
export const DASH_NOTICE_ORDER: readonly string[] = ["DS", "DE", "SW(SE)", "SW(BA)", "QA", "TA", "AA", "PM", "Infra", "Security", "AI", "Cloud", "ERP", "N/W", "DB", "DA"];
/** 표준명 27개 표시 순서: 16개 분야 순서대로, 같은 분야 안에서는 표준명 표(fields.ts) 순서 */
export const DASH_STD_ORDER: readonly string[] = [...STD_FIELDS]
  .sort((a, b) => DASH_NOTICE_ORDER.indexOf(dashFieldOf(a.std)) - DASH_NOTICE_ORDER.indexOf(dashFieldOf(b.std)) || STD_FIELD_ORDER.indexOf(a.std) - STD_FIELD_ORDER.indexOf(b.std))
  .map((f) => f.std);

export const fieldOrder = (level: FieldLevel): readonly string[] => (level === "notice" ? DASH_NOTICE_ORDER : DASH_STD_ORDER);
export const fieldOf = (row: MemberRow, level: FieldLevel): string => (level === "notice" ? row.noticeField : row.stdField);
/** 그 층위의 기술분야(fieldOf)를 임시 규칙으로 정했는가. 16개 분야 → noticeAssumed, 27개 표준명 → fieldAssumed */
export const fieldAssumedAt = (row: MemberRow, level: FieldLevel): boolean => (level === "notice" ? row.noticeAssumed : row.fieldAssumed);

const ko = (a: string, b: string) => a.localeCompare(b, "ko");
/** order에 있는 키는 그 순서로 앞에, 나머지는 가나다순 뒤에. last에 든 키는 맨 끝 */
export function sortKeys(keys: Iterable<string>, order: readonly string[] = [], last: readonly string[] = []): string[] {
  const rank = (k: string) => (last.includes(k) ? 2 : order.includes(k) ? 0 : 1);
  return [...new Set(keys)].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? order.indexOf(a) - order.indexOf(b) : ko(a, b)));
}

// ───────────── 비율 · 글자 ─────────────

/** 백분율(0~100). 분모가 0이면 null */
export const rate = (n: number, d: number): number | null => (d > 0 ? (n / d) * 100 : null);
/** 「61.4%」. null이면 「-」 */
export const pct = (v: number | null): string => (v === null ? "-" : `${tenthText(v)}%`);
/** 직전 연도 대비 %p 차이(화면에 보이는 반올림된 소수 첫째 자리 값끼리 뺀다. 화면의 두 비율 차와 늘 같다, J80). 어느 한쪽이 없으면 null */
export function deltaPp(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null) return null;
  return Math.round((rateTenth(current) - rateTenth(previous)) * 10) / 10;
}
export const NO_PREV_TEXT = "직전 회차 없음";
/** 「▲ 3.2%p」 · 「▼ 1.0%p」 · 「– 0.0%p」. 직전 값이 없으면 「직전 회차 없음」(A67) */
export function deltaText(delta: number | null): string {
  if (delta === null) return NO_PREV_TEXT;
  if (delta > 0) return `▲ ${delta.toFixed(1)}%p`;
  if (delta < 0) return `▼ ${Math.abs(delta).toFixed(1)}%p`;
  return "– 0.0%p";
}
export type AttendBand = "high" | "mid" | "low";
/** 응시율 색 구간: 90% 이상 high(녹색) · 60% 이상 mid(주황) · 그 아래 low(빨강). 화면에 보이는 값(rateTenth)으로 가른다(J80) */
export function attendBand(v: number | null): AttendBand {
  const shown = v === null ? null : rateTenth(v);
  if (shown !== null && shown >= ATTEND_BAND_EDGES.high) return "high";
  if (shown !== null && shown >= ATTEND_BAND_EDGES.mid) return "mid";
  return "low";
}

// ───────────── 집계 ─────────────

export interface Stat {
  /** 대상 = 행 수 */
  target: number;
  attended: number;
  notAttended: number;
  /** 취득 = 최종 등급 Basic 이상(MemberRow.acquired) */
  acquired: number;
  grades: Readonly<Record<Grade, number>>;
  /** Target 이상인 응시자 수 */
  targetMet: number;
  leaders: number;
  /** 응시자 최종점수 평균(반올림 전). 응시자가 없으면 null */
  avgScore: number | null;
  attendRate: number | null;
  /** 전체인원 대비 취득률 = 취득 ÷ 대상(M12) */
  acquireRate: number | null;
  /** 응시자 대비 취득률 = 취득 ÷ 응시(M13) */
  acquireRateOfAttended: number | null;
  targetRate: number | null;
}

export function statOf(rows: readonly MemberRow[]): Stat {
  const grades: Record<Grade, number> = { Expert: 0, Advanced: 0, Basic: 0, 무등급: 0 };
  let attended = 0, acquired = 0, targetMet = 0, leaders = 0, scoreSum = 0, scored = 0;
  for (const r of rows) {
    if (r.isLeader) leaders += 1;
    if (r.acquired) acquired += 1;
    if (r.status !== "응시") continue;
    attended += 1;
    if (r.grade) grades[r.grade] += 1;
    if (r.targetMet) targetMet += 1;
    if (r.finalScore !== null) { scoreSum += r.finalScore; scored += 1; }
  }
  const target = rows.length;
  return {
    target, attended, notAttended: target - attended, acquired, grades, targetMet, leaders,
    avgScore: scored ? scoreSum / scored : null,
    attendRate: rate(attended, target), acquireRate: rate(acquired, target),
    acquireRateOfAttended: rate(acquired, attended), targetRate: rate(targetMet, attended),
  };
}

export interface Group {
  key: string;
  rows: MemberRow[];
  stat: Stat;
}

/** keyOf로 묶어 집계한다. order에 있는 키가 앞(그 순서), 나머지는 가나다순, last는 맨 끝.
 *  includeEmpty면 order의 키 중 행이 없는 것도 0명 줄로 넣는다(표의 줄 수를 고정할 때) */
export function groupRows(rows: readonly MemberRow[], keyOf: (r: MemberRow) => string, options: { order?: readonly string[]; last?: readonly string[]; includeEmpty?: boolean } = {}): Group[] {
  const buckets = new Map<string, MemberRow[]>();
  if (options.includeEmpty) for (const k of options.order ?? []) buckets.set(k, []);
  for (const r of rows) {
    const k = keyOf(r);
    const list = buckets.get(k);
    if (list) list.push(r); else buckets.set(k, [r]);
  }
  return sortKeys(buckets.keys(), options.order, options.last).map((key) => {
    const list = buckets.get(key) ?? [];
    return { key, rows: list, stat: statOf(list) };
  });
}

const ORG_LAST = [UNASSIGNED_ORG];
/** 그 층위에서 세는 행인가: 27개 표준명 층위는 표준명이 정해지지 않는 미응시자(inStdLevel=false)를 뺀다 */
export const inLevel = (row: MemberRow, level: FieldLevel): boolean => level === "notice" || row.inStdLevel !== false;
/** 기술분야별 묶음. 「분야 미정」은 맨 끝. 27개 표준명 층위는 inLevel이 아닌 행을 뺀다 */
export const byField = (rows: readonly MemberRow[], level: FieldLevel, includeEmpty = false): Group[] =>
  groupRows(rows.filter((r) => inLevel(r, level)), (r) => fieldOf(r, level), { order: fieldOrder(level), last: [UNDECIDED_FIELD], includeEmpty });
export const byDivision = (rows: readonly MemberRow[]): Group[] => groupRows(rows, (r) => r.division, { last: ORG_LAST });
export const byTeam = (rows: readonly MemberRow[]): Group[] => groupRows(rows, (r) => r.team, { last: ORG_LAST });
export const byRankTier = (rows: readonly MemberRow[]): Group[] => groupRows(rows, (r) => r.rankTier, { order: RANK_TIERS, includeEmpty: true });
/** 등급별(Expert → 무등급) 응시자 묶음 + 맨 끝 「미응시」 */
export const byGrade = (rows: readonly MemberRow[]): Group[] =>
  groupRows(rows, (r) => r.grade ?? "미응시", { order: [...GRADES_DESC, "미응시"], includeEmpty: true });

// ───────────── 필터 ─────────────

/** 필터 걸기 함수(행 → 맞는지). 연도는 보지 않는다. ignore.org면 담당 · 팀을, ignore.field면 기술분야를 보지 않는다.
 *  27개 표준명 층위면 표준명이 정해지지 않는 미응시자(inStdLevel=false)는 늘 뺀다(I7) */
export function rowMatcher(filter: DashFilter, ignore: { org?: boolean; field?: boolean } = {}): (r: MemberRow) => boolean {
  return (r) =>
    inLevel(r, filter.level) &&
    (ignore.field || filter.field === null || fieldOf(r, filter.level) === filter.field) &&
    (ignore.org || filter.division === null || r.division === filter.division) &&
    (ignore.org || filter.team === null || r.team === filter.team);
}

/** 필터에 맞는 행. ignore.org면 담당 · 팀을, ignore.field면 기술분야를 보지 않는다(③ 조직별 현황은 담당 · 팀 필터를 숨긴다) */
export function applyFilter(rows: readonly MemberRow[], filter: DashFilter, ignore: { org?: boolean; field?: boolean } = {}): MemberRow[] {
  return rows.filter(rowMatcher(filter, ignore));
}

export const isFiltered = (filter: DashFilter, ignore: { org?: boolean } = {}): boolean =>
  filter.field !== null || (!ignore.org && (filter.division !== null || filter.team !== null));

/** 담당 목록(가나다순, 「소속 미지정」은 맨 끝) */
export const divisionsOf = (rows: readonly MemberRow[]): string[] => sortKeys(rows.map((r) => r.division), [], ORG_LAST);
/** 팀 목록. 담당을 고르면 그 담당 소속 팀만 */
export const teamsOf = (rows: readonly MemberRow[], division: string | null): string[] =>
  sortKeys(rows.filter((r) => division === null || r.division === division).map((r) => r.team), [], ORG_LAST);

/** 필터를 고친다. 층위를 바꾸면 기술분야를, 담당을 바꾸면 팀을 비운다. 담당 없이 팀만 고르면 그 팀의 담당을 채운다(rows에서 찾는다) */
export function patchFilter(filter: DashFilter, patch: Partial<DashFilter>, rows: readonly MemberRow[] = []): DashFilter {
  const next = { ...filter, ...patch };
  if (patch.level !== undefined && patch.level !== filter.level && patch.field === undefined) next.field = null;
  if (patch.division !== undefined && patch.division !== filter.division && patch.team === undefined) next.team = null;
  if (patch.team != null && patch.division === undefined) {
    const owner = rows.find((r) => r.team === patch.team);
    if (owner) next.division = owner.division;
  }
  return next;
}

/** 필터 초기화: 연도 · 층위는 두고 기술분야 · 담당 · 팀을 전체로 */
export const resetFilter = (filter: DashFilter): DashFilter => ({ ...filter, field: null, division: null, team: null });

/** 범위 이름: 「전사」 · 「담당」 · 「담당 · 팀」 */
export function scopeLabel(filter: Pick<DashFilter, "division" | "team">): string {
  if (filter.team !== null) return filter.division !== null ? `${filter.division} · ${filter.team}` : filter.team;
  return filter.division ?? "전사";
}

/** 요약 줄(A53): 「2026년 · 조직 전사 · 기술분야 전체 16개 분야 · 대상 594명 · 응시 365명 (61.4%) · 취득 258명 (43.4%)」 */
export function summaryLine(filter: DashFilter, rows: readonly MemberRow[], ignore: { org?: boolean } = {}): string {
  const s = statOf(rows);
  const org = ignore.org ? "전사" : scopeLabel(filter);
  const field = filter.field === null ? `전체 ${FIELD_LEVEL_LABEL[filter.level]}` : filter.field;
  return `${filter.year}년 · 조직 ${org} · 기술분야 ${field} · 대상 ${s.target.toLocaleString()}명 · 응시 ${s.attended.toLocaleString()}명 (${pct(s.attendRate)}) · 취득 ${s.acquired.toLocaleString()}명 (${pct(s.acquireRate)})`;
}

// ───────────── 명단 ─────────────

/** 명단 순서(A59 ③ 「최종점수 순」): 명단 「최종점수」 칸에 보이는 점수(resultScore — 금년 미응시면 직전 연도 결과) 내림차순.
 *  점수가 없으면 맨 뒤, 같은 점수는 이름 → 키 순. 명단 CSV도 이 순서다 */
export function sortRoster(rows: readonly MemberRow[]): MemberRow[] {
  return [...rows].sort((a, b) => byShownScoreDesc(a.resultScore, b.resultScore) || ko(a.name, b.name) || ko(a.key, b.key));
}
/** 점수 내림차순, 없는 점수(null)는 맨 뒤 */
export const byShownScoreDesc = (a: number | null, b: number | null): number =>
  a === null || b === null ? (a === null ? 1 : 0) - (b === null ? 1 : 0) : b - a;

/** 명단 검색: 이름 · 사번 · 팀 · 기술분야(두 층위 모두)에 글자가 들어 있으면 */
export function matchRoster(row: MemberRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [row.name, row.empNo, row.team, row.division, row.noticeField, row.stdField].some((v) => v.toLowerCase().includes(q));
}

// ───────────── 지표 정의 (카드 아래 「지표 정의」 줄 · 다운로드 설명) ─────────────

export type MetricKey = "target" | "attended" | "acquired" | "attendRate" | "acquireRate" | "acquireRateOfAttended" | "targetRate" | "holdingRate" | "finalResult";
/** 지표 이름과 정의 한 줄. 화면 이름은 여기 label을 그대로 쓴다(「전체인원 대비 취득률」 통일, M12) */
export const METRIC_DEFINITIONS: Readonly<Record<MetricKey, { label: string; definition: string }>> = {
  target: { label: "대상", definition: "대상 = 인사기본사항 기술분야 기준 구성원(특수 직급 KGA · KGP · KGS, 평가 비대상, 다른 분야 응시자 제외)" },
  attended: { label: "응시", definition: "응시 = 본인 기술분야로 응시한 인원(다른 분야로 응시한 사람은 대상에서 뺌)" },
  acquired: { label: "취득", definition: "취득 = 최종 등급 Basic 이상" },
  attendRate: { label: "응시율", definition: "응시율 = 응시 ÷ 대상" },
  acquireRate: { label: "전체인원 대비 취득률", definition: "전체인원 대비 취득률 = 취득 ÷ 대상" },
  acquireRateOfAttended: { label: "응시자 대비 취득률", definition: "응시자 대비 취득률 = 취득 ÷ 응시 (응시 0명이면 –)" },
  targetRate: { label: "Target 달성률", definition: "Target 달성률 = 직급별 Target 등급 이상 ÷ 응시 (Jr.Specialist · Specialist Basic, Professional Advanced)" },
  holdingRate: { label: "기술보유율", definition: "기술보유율 = Σ 등급 점수 ÷ 대상자 (Expert 3 · Advanced 2 · Basic 1 · 무등급 · 미응시 0)" },
  finalResult: { label: "최종 점수 · 등급", definition: "최종 = 금년 · 직전 연도 중 높은 결과(금년 미응시면 직전 연도 결과)" },
};
/** 여러 지표의 정의를 한 줄로(「응시율 = 응시 ÷ 대상 · 전체인원 대비 취득률 = 취득 ÷ 대상」) */
export const metricDefinitionLine = (...keys: MetricKey[]): string => keys.map((k) => METRIC_DEFINITIONS[k].definition).join(" · ");