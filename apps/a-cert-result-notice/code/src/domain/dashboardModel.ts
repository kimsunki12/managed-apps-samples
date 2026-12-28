// 결과 대시보드 집계 (05_대시보드_요건_검토.md 「가능」 13개 항목)
// 원천은 대상자 1명 = 1행. 미응시자도 행으로 들어와야 응시율이 나온다
// 용어
//   응시율 = 응시자 ÷ 대상자 × 100
//   취득율 = 취득자(Basic 이상) ÷ 대상자 × 100
//   응시인원 대비 취득율 = 취득자 ÷ 응시자 × 100
// 가정 (고객 확인 전)
//   - 미응시자는 등급 「미응시」로 센다. 유효기간(2년) 상위 등급 유지는 반영하지 않는다
//   - 응시율 색 구간 경계는 「이상」: 90% 이상 high, 60% 이상 mid
//   - 분야를 알 수 없는 대상자(신청분야가 빈 미응시자)는 조직 · 직급 · 리더 집계에는 그대로 넣고, 기술분야 집계에는 「분야 미정」 한 줄로 묶는다
// 결정을 기다리는 값(비율 표시 방식 · Q3 기술보유율 분모 · Q5 응시율 색 경계)은 아래 「결정 대기 값」 한 곳에 모았다
import { GRADE_ORDER, rankGroupOf, type Grade, type RankGroup } from "./certRules.ts";
import { NOTICE_FIELD_ORDER, STD_FIELD_ORDER, UNDECIDED_FIELD, noticeFieldOf } from "./fields.ts";

export type DashGrade = "미응시" | Grade;
export const DASH_GRADES: DashGrade[] = ["미응시", ...GRADE_ORDER];

export interface DashRow {
  stdField: string;
  org: string;
  rank: string;
  isLeader: boolean;
  attended: boolean;
  /** 응시자만 값이 있다 */
  finalScore: number | null;
  grade: Grade | null;
  /** 핵심스킬별 정답률(0~100). 문항이 없는 스킬은 키가 없다 */
  skillRates?: Record<string, number>;
}

/** 대시보드가 고를 수 있는 데이터 한 벌. warnings는 집계에 영향을 주는 입력 문제로, 화면 위에 경고로 보인다 */
export interface DashboardSource {
  id: string;
  label: string;
  rows: DashRow[];
  note: string;
  warnings?: string[];
}

export interface GroupStat {
  key: string;
  targets: number;
  attended: number;
  acquired: number;
  attendRate: number | null;
  acquireRate: number | null;
  acquireRateOfAttended: number | null;
  grades: Record<DashGrade, number>;
  minScore: number | null;
  maxScore: number | null;
}

export type FieldLevel = "notice" | "std";
export type AttendBand = "high" | "mid" | "low";

// ── 결정 값 모음: 결정이 나거나 바뀌면 여기만 고친다 (RATE_ROUNDING은 Contoso 11/10 회신으로 확정, J80) ──
export type RateRounding = "floor" | "round";
/** 대시보드 비율(응시율 · 취득률 · 달성률 · 비중 · 기술보유율 등)을 맞추는 방식. Contoso 11/10 회신 「반올림 해주십시오」에 따라
 *  소수 첫째 자리 반올림(사사오입, 0.05는 올림. 8/12 = 66.7%)이다(결정기록 J80). 결과지 점수 표시(scoreDisplay.ts, 버림)와는 다른 규칙이다 */
export const RATE_ROUNDING: RateRounding = "round";
/** Q3: 기술보유율 분모의 기본 선택. 화면에서는 두 방식을 모두 고를 수 있다 */
export const DEFAULT_HOLDING_BASE: HoldingBase = "all";
/** Q5: 응시율 색 구간 경계(「이상」). high 이상이면 high, mid 이상이면 mid, 그 아래는 low */
export const ATTEND_BAND_EDGES = { high: 90, mid: 60 } as const;
/** 화면에 적는 구간 설명. 경계 상수에서 만들어 글자와 계산이 어긋나지 않게 한다 */
export const ATTEND_BAND_LABEL: Record<AttendBand, string> = {
  high: `${ATTEND_BAND_EDGES.high}% 이상`,
  mid: `${ATTEND_BAND_EDGES.mid}% 이상 ${ATTEND_BAND_EDGES.high}% 미만`,
  low: `${ATTEND_BAND_EDGES.mid}% 미만`,
};

const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null);

export function statOf(key: string, rows: DashRow[]): GroupStat {
  const grades = Object.fromEntries(DASH_GRADES.map((g) => [g, 0])) as Record<DashGrade, number>;
  let attended = 0;
  let acquired = 0;
  let minScore: number | null = null;
  let maxScore: number | null = null;
  for (const r of rows) {
    if (!r.attended || r.grade === null) {
      grades.미응시 += 1;
      continue;
    }
    attended += 1;
    grades[r.grade] += 1;
    if (r.grade !== "무등급") acquired += 1;
    if (r.finalScore !== null) {
      minScore = minScore === null ? r.finalScore : Math.min(minScore, r.finalScore);
      maxScore = maxScore === null ? r.finalScore : Math.max(maxScore, r.finalScore);
    }
  }
  return {
    key,
    targets: rows.length,
    attended,
    acquired,
    attendRate: pct(attended, rows.length),
    acquireRate: pct(acquired, rows.length),
    acquireRateOfAttended: pct(acquired, attended),
    grades,
    minScore,
    maxScore,
  };
}

/** order에 있는 키를 그 순서로 먼저 두고, 나머지는 대상자 수 내림차순 */
export function groupStats(rows: DashRow[], keyOf: (r: DashRow) => string, order: string[] = []): GroupStat[] {
  const groups = new Map<string, DashRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = groups.get(k);
    if (list) list.push(r);
    else groups.set(k, [r]);
  }
  const stats = [...groups].map(([k, list]) => statOf(k, list));
  const rank = (k: string) => {
    const i = order.indexOf(k);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return stats.sort((a, b) => rank(a.key) - rank(b.key) || b.targets - a.targets || a.key.localeCompare(b.key));
}

/** 행이 속한 기술분야 집계 키. 분야가 비어 있으면(신청분야를 모르는 미응시자) 「분야 미정」이다.
 *  기술분야 집계(byField · 기술보유율 표 · 스킬 성숙도 · 분포 필터)는 모두 이 함수로 키를 만들어 서로 어긋나지 않는다 */
export function fieldKeyOf(r: DashRow, level: FieldLevel): string {
  if (!r.stdField.trim()) return UNDECIDED_FIELD;
  return level === "std" ? r.stdField : noticeFieldOf(r.stdField);
}

export function byField(rows: DashRow[], level: FieldLevel): GroupStat[] {
  const stats = groupStats(rows, (r) => fieldKeyOf(r, level), level === "std" ? STD_FIELD_ORDER : NOTICE_FIELD_ORDER);
  // 「분야 미정」은 실제 분야가 아니라서 대상자가 더 많아도 맨 끝에 둔다
  return [...stats.filter((s) => s.key !== UNDECIDED_FIELD), ...stats.filter((s) => s.key === UNDECIDED_FIELD)];
}

export const RANK_GROUP_ORDER: RankGroup[] = ["junior", "professional", "leader"];

export function byRankGroup(rows: DashRow[]): GroupStat[] {
  return groupStats(rows, (r) => rankGroupOf(r.rank, r.isLeader), RANK_GROUP_ORDER);
}

export function byOrg(rows: DashRow[]): GroupStat[] {
  return groupStats(rows, (r) => r.org || "(조직 없음)");
}

/** 응시율 색 구간. 화면에 보이는 값(rateTenth)으로 가른다: 89.96%는 「90.0%」로 보이므로 high (J80) */
export function attendBand(rate: number | null): AttendBand {
  if (rate === null) return "low";
  const shown = rateTenth(rate);
  if (shown >= ATTEND_BAND_EDGES.high) return "high";
  if (shown >= ATTEND_BAND_EDGES.mid) return "mid";
  return "low";
}

/** 버블 차트의 평균선: 그룹 값의 단순 평균 (가중 평균 아님) */
export function meanOf(values: (number | null)[]): number | null {
  const xs = values.filter((v): v is number => v !== null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** 비율을 소수 첫째 자리로 맞춘 값(RATE_ROUNDING, 지금은 반올림). 대시보드의 모든 비율 표시가 이 함수를 지난다.
 *  1e-9는 부동소수점 오차 보정: n/d×100의 오차(1e-12 안팎)로 66.65 같은 경계값이 한 칸 내려가지 않게 한다.
 *  정수 n · d(d < 약 5억)이면 참값과 경계의 거리는 0이거나 1/(2d) 이상이라 1e-9가 다른 값을 넘기지 않는다.
 *  정수 연산 기준값은 rateTenthOf이고, 시험(rateRounding.test.ts)이 n ≤ d ≤ 2000 전부에서 두 값이 같은지 본다 */
export function rateTenth(v: number, mode: RateRounding = RATE_ROUNDING): number {
  return mode === "floor" ? Math.floor(v * 10 + 1e-9) / 10 : Math.round(v * 10 + 1e-9) / 10;
}

/** 정수 n ÷ d × scale을 정수로 맞춘 값(mode: 버림 또는 사사오입). 정수끼리만 나눠 부동소수점 오차가 없다. d가 0 이하이면 null */
export function scaledRatio(n: number, d: number, scale: number, mode: RateRounding = RATE_ROUNDING): number | null {
  if (!(d > 0)) return null;
  const num = mode === "floor" ? scale * n : 2 * scale * n + d;
  const den = mode === "floor" ? d : 2 * d;
  return (num - (num % den)) / den;
}

/** 정수 n ÷ d의 백분율을 소수 첫째 자리로 맞춘 값(정수 연산). 8/12 → 66.7. 분모가 0이면 null */
export function rateTenthOf(n: number, d: number, mode: RateRounding = RATE_ROUNDING): number | null {
  const k = scaledRatio(n, d, 1000, mode);
  return k === null ? null : k / 10;
}

/** 소수 첫째 자리 글자(% 없음). 표의 칸에 쓴다 */
export function tenthText(v: number, mode: RateRounding = RATE_ROUNDING): string {
  return rateTenth(v, mode).toFixed(1);
}

/** 표시용. 소수 첫째 자리 반올림(RATE_ROUNDING) 글자. null이면 「-」 */
export function pctText(v: number | null): string {
  return v === null ? "-" : `${tenthText(v)}%`;
}

// ── 1번 기술보유율: 등급 점수(Expert 3·Advanced 2·Basic 1·무등급 0)의 평균 ──
// 분모는 고객 확인 전이다(2025 보고서 3쪽과 29쪽 값이 다름). 두 방식을 모두 계산해 화면에서 고른다
//   all      : 대상자 전원. 미응시자는 0점
//   attended : 응시자만
export type HoldingBase = "all" | "attended";
export const GRADE_POINT: Record<Grade, number> = { 무등급: 0, Basic: 1, Advanced: 2, Expert: 3 };

export function holdingRate(rows: DashRow[], base: HoldingBase): number | null {
  const used = base === "all" ? rows : rows.filter((r) => r.attended && r.grade !== null);
  if (!used.length) return null;
  const sum = used.reduce((a, r) => a + (r.attended && r.grade ? GRADE_POINT[r.grade] : 0), 0);
  return sum / used.length;
}

export interface HoldingMatrix {
  orgs: string[];
  fields: string[];
  /** cells[org][field] = { rate, targets } */
  cells: Record<string, Record<string, { rate: number | null; targets: number }>>;
  orgTotal: Record<string, number | null>;
  fieldTotal: Record<string, number | null>;
  total: number | null;
}

export function holdingMatrix(rows: DashRow[], level: FieldLevel, base: HoldingBase): HoldingMatrix {
  const fieldOf = (r: DashRow) => fieldKeyOf(r, level);
  const fields = byField(rows, level).map((s) => s.key);
  const orgs = byOrg(rows).map((s) => s.key);
  const cells: HoldingMatrix["cells"] = {};
  const orgTotal: HoldingMatrix["orgTotal"] = {};
  for (const o of orgs) {
    const inOrg = rows.filter((r) => (r.org || "(조직 없음)") === o);
    cells[o] = {};
    for (const f of fields) {
      const list = inOrg.filter((r) => fieldOf(r) === f);
      cells[o][f] = { rate: holdingRate(list, base), targets: list.length };
    }
    orgTotal[o] = holdingRate(inOrg, base);
  }
  const fieldTotal = Object.fromEntries(fields.map((f) => [f, holdingRate(rows.filter((r) => fieldOf(r) === f), base)]));
  return { orgs, fields, cells, orgTotal, fieldTotal, total: holdingRate(rows, base) };
}

/** 색 구간: 0~1 / 1~2 / 2~3. 경계값은 위 구간 (1.0은 1~2). 화면 글자(tenthText)와 같은 값으로 가른다: 1.96은 「2.0」이라 2 (J80) */
export function holdingBand(rate: number | null): 0 | 1 | 2 | null {
  if (rate === null) return null;
  const shown = rateTenth(rate);
  return shown >= 2 ? 2 : shown >= 1 ? 1 : 0;
}

// ── 12번 점수 분포: 응시자 최종점수의 구간별 인원 ──
// 구간 폭은 고객 확인 전이라 10점 단위와 등급 구간 둘 다 낸다. 구간은 [from, to) 이고 마지막 구간만 100을 포함한다
export type HistBins = "ten" | "grade";

export function scoreHistogram(rows: DashRow[], bins: HistBins): { label: string; from: number; to: number; count: number }[] {
  const edges = bins === "ten" ? [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] : [0, 60, 75, 90, 100];
  const out = edges.slice(0, -1).map((from, i) => {
    const to = edges[i + 1];
    const last = i === edges.length - 2;
    return { label: bins === "ten" ? `${from}~${last ? 100 : to - 1}` : `${from}~${last ? 100 : to - 1}`, from, to, count: 0 };
  });
  for (const r of rows) {
    if (!r.attended || r.finalScore === null) continue;
    const idx = out.findIndex((b, i) => r.finalScore! >= b.from && (r.finalScore! < b.to || (i === out.length - 1 && r.finalScore! <= 100)));
    if (idx >= 0) out[idx].count += 1;
  }
  return out;
}

// ── 11번 핵심스킬 성숙도: 스킬별 평균 정답률(100점 환산) ──
// 응시자 중 그 스킬 값이 있는 사람만 평균한다. 특화 스킬은 그 특화영역 응시자만 갖는다
export function skillMaturity(rows: DashRow[], fieldKey: string, level: FieldLevel): { name: string; rate: number; n: number }[] {
  const fieldOf = (r: DashRow) => fieldKeyOf(r, level);
  const acc = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    if (!r.attended || !r.skillRates || fieldOf(r) !== fieldKey) continue;
    for (const [name, rate] of Object.entries(r.skillRates)) {
      const a = acc.get(name) ?? { sum: 0, n: 0 };
      a.sum += rate;
      a.n += 1;
      acc.set(name, a);
    }
  }
  return [...acc].map(([name, a]) => ({ name, rate: a.sum / a.n, n: a.n }));
}
