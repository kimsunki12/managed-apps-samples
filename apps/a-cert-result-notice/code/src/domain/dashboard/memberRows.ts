// 대시보드 1인 1행 만들기 (ⓐ 소유). 한 연도의 모든 분야 · 차수 회차 결과(응시자)와 미응시자(notTaken)를 합쳐 MemberRow로 만든다.
// 규칙 (v2 요청 + 팀즈 18:00 · 19:44 + Contoso 20:00 회신)
//   - 대상자 = 인사 「기술분야」(profile 주기술분야) 기준. 빈칸은 「분야 미정」(I6), 「DS(Data Analyst)」 = DS. 미응시자 분야도 인사 기술분야(M5).
//     특수 직급(관리 탭 제외 사번 목록 excludedEmployees.ts, 보조로 직급 코드 EXCLUDED_RANK_CODES)과 6·7 평가 대상 · 기술분야가 모두 빈칸인 사람(I11)은 대시보드에서 빼 excluded로 둔다.
//   - 응시자 = 본인 기술분야로 응시한 사람. 다른 분야로 응시한 사람은 대시보드에서 빼 excluded(사유 offField)에 응시 결과대로 둔다
//     (Contoso 팀즈 11/9 19:44 「대시보드에서는 제외하지만 시험응시는 하였으므로 정상적으로 레포트 진행」, J77. OFF_FIELD_POLICY: 비교 단위 · 처리 방식).
//   - 같은 연도에 두 번 이상 응시한 사람은 본인 분야 응시 중 가장 최근 1건만(A51.2): 시험일 → 차수 → 넘겨준 순서(뒤가 최근).
//   - 미응시자는 응시자와 이메일이 겹치면 버리고 같은 이메일은 한 명(notTaken.ts countableNotTaken).
//   - 최종 점수 · 등급 · 결정 기준 = M10(finalResultOf). 직전 연도 값은 인사 「25년점수」 · 「25년등급」(previousResultOfProfile).
//   - 27개 표준명이 정해지지 않는 미응시자(인사 기술분야 ERP · Security · SW(SE) · AI · DBA 등)는 inStdLevel=false — 16개 분야 층위에서만 센다(I7).
//   - 기술분야 층위는 대시보드 16개 분야(SW(SE) = SW(WEB) · SW(APP), SW(BA) 따로, Contoso 2026-11-10)와 27개 표준명이다(aggregate.ts dashFieldOf).
//   - 담당 · 팀은 orgMapping.ts, 직급 3구분 · 리더는 tierOf(Case 판정이 있으면 판정의 isLeader · rankGroup — 경력경로 Manager 우선), Target은 targetGradeOf.
//   - 인사 「기술분야」 열이 없는 예전 자료: 응시자는 응시 분야를 본인 분야로, 미응시자는 신청 · 직무분야(track)를 읽고 못 읽으면 「분야 미정」.
import type { BatchRound, CandidateRecord, YearlyTrendItem } from "../../data/store.ts";
import type { CaseJudgment, JudgingSettings } from "../caseJudging.ts";
import { GRADE_ORDER, normalizeRank, type Grade } from "../certRules.ts";
import { emailKey } from "../emailKey.ts";
import { STD_FIELDS, UNDECIDED_FIELD } from "../fields.ts";
import { judgmentOfCandidate, judgmentOfNotTaken, leaderOf, scoreOfCandidate, stdFieldOf } from "../fromCandidate.ts";
import { countableNotTaken, type NotTakenPerson } from "../notTaken.ts";
import { currentDashboardExclusions, excludedEmployeeMatcher } from "./excludedEmployees.ts";
import { tierTargetOf } from "./dashboardThresholds.ts";
import { scoreShown } from "../scoreDisplay.ts";
import { DASH_NOTICE_ORDER, DASH_STD_ORDER, DASH_SW_FIELDS, dashFieldOf } from "./aggregate.ts";
import type { DashData, ExcludeReason, FieldLevel, MemberRow, RankTier, ResultBasis, TargetGrade, YearRows } from "./contract.ts";
import type { DashRow } from "../dashboardModel.ts";
import { UNASSIGNED_ORG, learnDivisions, orgOf, type OrgInput } from "./orgMapping.ts";

/** MemberRow는 예전 DashRow를 받는 함수(dashboardModel.ts statOf 등)에 그대로 넘길 수 있다. 어긋나면 타입 검사가 실패한다 */
export const MEMBER_ROW_IS_DASH_ROW: MemberRow extends DashRow ? true : false = true;

// ───────────── 직급 · Target ─────────────

/** 직급 3구분. 리더는 Professional. KGS 이하(Associate 포함)는 Jr.Specialist · Specialist 쪽(certRules.ts normalizeRank). 모르는 직급은 Specialist로 보고 known=false */
export function rankTierOf(rank: string, isLeader: boolean): { tier: RankTier; known: boolean } {
  const name = normalizeRank(rank);
  if (isLeader || /professional/i.test(name)) return { tier: "Professional", known: true };
  if (/jr\.?\s*specialist|associate/i.test(name)) return { tier: "Jr.Specialist", known: true };
  if (/specialist/i.test(name)) return { tier: "Specialist", known: true };
  return { tier: "Specialist", known: false };
}

/** Target: 「관리」 탭 「대시보드 기준값」(dashboardThresholds.ts). 기본 Jr.Specialist · Specialist → Basic, Professional(리더 포함) → Advanced */
export const targetGradeOf = (tier: RankTier): TargetGrade => tierTargetOf(tier);
export const meetsGrade = (grade: Grade, target: Grade): boolean => GRADE_ORDER.indexOf(grade) >= GRADE_ORDER.indexOf(target);

/** 직급 3구분 · 리더. 판정이 있으면 판정 값(경력경로 Manager 우선, 1-1 시트)을 따라 결과지 · 다운로드 판정 열과 어긋나지 않게 하고,
 *  판정 재료가 없는 자료면 인사 「리더여부」(leaderFlag)와 직급명으로 정한다 */
export function tierOf(rank: string, judgment: CaseJudgment | null, leaderFlag: boolean | null): { tier: RankTier; isLeader: boolean; known: boolean } {
  if (judgment) {
    if (judgment.rankGroup !== "junior") return { tier: "Professional", isLeader: judgment.isLeader, known: true };
    const { tier, known } = rankTierOf(rank, false);
    return { tier: tier === "Professional" ? "Specialist" : tier, isLeader: judgment.isLeader, known };
  }
  const isLeader = leaderFlag ?? false;
  return { ...rankTierOf(rank, isLeader), isLeader };
}

// ───────────── 기술분야 ─────────────
// 대시보드 「16개 분야」 층위(notice)의 이름은 aggregate.ts dashFieldOf로 정한다: SW(WEB) · SW(APP) → SW(SE), SW(BA) → SW(BA).
// 인사 기술분야가 「SW」로만 적혀 있으면 16개 중 어느 것인지 알 수 없다(notice null): 응시자는 SW 세 표준명 어디에 응시해도 본인 분야, 미응시자는 「분야 미정」

const STD_NAMES = new Set(STD_FIELDS.map((f) => f.std));
const NOTICE_NAMES = new Set(DASH_NOTICE_ORDER);
/** 16개 분야 이름의 다른 표기 → 16개 분야 이름 */
const NOTICE_ALIAS: Readonly<Record<string, string>> = { NW: "N/W", "N-W": "N/W", SECU: "Security", SEC: "Security", DBA: "DB", SWE: "SW(SE)", ERP: "ERP" };
const stdsOfNotice = (notice: string): string[] => DASH_STD_ORDER.filter((std) => dashFieldOf(std) === notice);
/** 「SW」만 적힌 값이 가리킬 수 있는 표준명 */
const SW_STDS: readonly string[] = DASH_STD_ORDER.filter((std) => DASH_SW_FIELDS.includes(dashFieldOf(std)));

/** 이름 → (16개 분야 이름, 표준명 | null). 표준명을 모르면 std는 null. 둘 다 모르면(「SW」만 적힌 값 포함) null */
export function readFieldName(track: string): { notice: string; std: string | null } | null {
  const std = stdFieldOf(track.trim()).trim();
  if (!std) return null;
  if (STD_NAMES.has(std)) return { notice: dashFieldOf(std), std };
  for (const candidate of [std, std.split("(")[0].trim()]) {
    const upper = candidate.toUpperCase();
    const notice = [...NOTICE_NAMES].find((n) => n.toUpperCase() === upper) ?? NOTICE_ALIAS[upper];
    if (notice) {
      const stds = stdsOfNotice(notice);
      return { notice, std: stds.length === 1 ? stds[0] : null };
    }
  }
  return null;
}

/** 인사 「기술분야」에만 쓰는 이름 → (16개 분야, 그 사람이 응시할 수 있는 표준명들). 「SW(SE)」는 SW 개발(WEB · APP)이다 — stdFieldOf는 SW(WEB)로 바꾸므로 먼저 본다 */
const HELD_FIELD_ALIAS: Readonly<Record<string, { notice: string; stds: readonly string[] }>> = {
  "SW(SE)": { notice: "SW(SE)", stds: ["SW(WEB)", "SW(APP)"] },
  SW개발: { notice: "SW(SE)", stds: ["SW(WEB)", "SW(APP)"] },
};

/** 인사 「기술분야」 한 칸을 읽은 값. notice = 16개 분야(「SW」만 적혀 SW(SE) · SW(BA)를 알 수 없으면 null).
 *  std = 27개 표준명이 하나로 정해지면 그 이름, 아니면 null. stds = 그 분야로 볼 수 있는 표준명들 */
export interface HeldField {
  notice: string | null;
  std: string | null;
  stds: readonly string[];
}

const BLANK_FIELD = /^(|-|#N\/A|#REF!|#VALUE!|N\/A|NONE|NULL)$/i;
export const isBlankField = (value: string | null | undefined): boolean => BLANK_FIELD.test((value ?? "").trim());

/** 인사 「기술분야」 → HeldField. 빈칸이거나 읽을 수 없으면 null */
export function heldFieldOf(value: string | null | undefined): HeldField | null {
  const text = (value ?? "").trim();
  if (isBlankField(text)) return null;
  const alias = HELD_FIELD_ALIAS[text] ?? HELD_FIELD_ALIAS[text.toUpperCase()];
  if (alias) return { notice: alias.notice, std: alias.stds.length === 1 ? alias.stds[0] : null, stds: alias.stds };
  const read = readFieldName(text);
  if (read) return { notice: read.notice, std: read.std, stds: read.std ? [read.std] : stdsOfNotice(read.notice) };
  // 「SW」 · 「SW(기타)」처럼 SW인 것만 알 수 있는 값
  if (text.split("(")[0].trim().toUpperCase() === "SW") return { notice: null, std: null, stds: SW_STDS };
  return null;
}

/** 한 사람의 본인 기술분야: 인사 열이 없는 자료(noColumn) / 빈칸(blank) / 읽을 수 없는 값(unknown) / 읽은 값(field) */
type Held = { kind: "noColumn" } | { kind: "blank" } | { kind: "unknown" } | { kind: "field"; field: HeldField };
const HR_FIELD_KEY = "주기술분야";
function heldOf(profile: Record<string, string> | undefined): Held {
  if (!profile || !Object.prototype.hasOwnProperty.call(profile, HR_FIELD_KEY)) return { kind: "noColumn" };
  const value = profile[HR_FIELD_KEY] ?? "";
  if (isBlankField(value)) return { kind: "blank" };
  const field = heldFieldOf(value);
  return field ? { kind: "field", field } : { kind: "unknown" };
}

// ───────────── 대상자 · 응시자 규칙 (Contoso 확인 전 기본값은 여기 한 곳에서 바꾼다) ─────────────

/** 대시보드 대상에서 빼는 특수 직급(팀즈 19:44). 직급 · 포지션 · 직급원문 칸에 이 코드가 있으면 뺀다.
 *  주의: 변환기(crConstants RANK_CODES)가 인사 직급 칸의 KGP · KGS · KGA를 Professional · Specialist · Associate로 바꿔 넣으므로, 직급 칸으로 오면 지금은 걸리지 않는다 */
export const EXCLUDED_RANK_CODES: readonly string[] = ["KGA", "KGP", "KGS"];

/** 다른 분야 응시 처리. unit = 본인 분야와 비교하는 층위(notice: 16개 분야 — SW(WEB) ↔ SW(APP)은 같은 SW(SE), SW(SE) ↔ SW(BA)는 다른 분야),
 *  handling = 그 사람을 본인 분야 미응시로 셀지(asNotTaken) 대시보드에서 뺄지(exclude) */
export interface OffFieldPolicy {
  unit: FieldLevel;
  handling: "asNotTaken" | "exclude";
}
/** Contoso 팀즈 11/9 19:44(J72 인용): 「기술분야 PM인데 SW(WEB)에 응시한 경우 대시보드에서는 제외하지만, 시험응시는 하였으므로 정상적으로 레포트 진행」 → exclude (J77).
 *  뺀 사람은 excluded(사유 offField)에 응시자 행(응시 분야 점수 · 최종 결과 · Target 판정)으로 남아 전체 구성원 다운로드에만 나온다. 되돌리기 = "asNotTaken" */
export const OFF_FIELD_POLICY: OffFieldPolicy = { unit: "notice", handling: "exclude" };

/** 취득자(M11)에 금년 미응시 + 직전 연도 취득을 넣을지. Contoso 확인 전 기본값은 v2 시안대로 넣지 않는다(금년 응시자 중 최종 등급 취득) */
export const ACQUIRE_COUNTS_PREVIOUS_ONLY = false;

const EVAL_TARGET_KEYS = ["26년평가대상자", "26년기술인증제평가대상자"] as const;
const RANK_TEXT_KEYS = ["포지션", "직급원문", "직급"] as const;
const hasKey = (profile: Record<string, string> | undefined, key: string): boolean => !!profile && Object.prototype.hasOwnProperty.call(profile, key);
const hasRankCode = (text: string | undefined): boolean =>
  !!text && EXCLUDED_RANK_CODES.some((code) => new RegExp(`(^|[^A-Z])${code}([^A-Z]|$)`, "i").test(text));

/** 대시보드에서 뺄 사람인가: 특수 직급(rank) / 6 · 7 평가 대상과 기술분야가 모두 빈칸(notEvaluated, Contoso 회신 I11) */
export function exclusionOf(rank: string, profile: Record<string, string> | undefined): ExcludeReason | null {
  if (hasRankCode(rank) || RANK_TEXT_KEYS.some((key) => hasRankCode(profile?.[key]))) return "rank";
  if (profile && EVAL_TARGET_KEYS.some((key) => hasKey(profile, key)) && EVAL_TARGET_KEYS.every((key) => isBlankField(profile[key])) &&
    hasKey(profile, HR_FIELD_KEY) && isBlankField(profile[HR_FIELD_KEY])) return "notEvaluated";
  return null;
}

/** 응시한 분야가 본인 기술분야인가(정책의 비교 단위로). 인사 기술분야가 「SW」로만 적힌 사람(notice null)은 SW(SE) · SW(BA) 어느 쪽에 응시해도 본인 분야 */
export function isOwnField(held: HeldField, taken: { notice: string; std: string }, unit: FieldLevel = OFF_FIELD_POLICY.unit): boolean {
  if (unit === "std") return held.stds.includes(taken.std);
  return held.notice !== null ? held.notice === taken.notice : held.stds.some((std) => dashFieldOf(std) === taken.notice);
}

// ───────────── 최종 점수 · 등급 (M10) ─────────────

const yy = (year: number) => String(((year % 100) + 100) % 100).padStart(2, "0");
const parseGrade = (value: string | undefined): Grade | null => {
  const text = (value ?? "").trim().toLowerCase();
  return GRADE_ORDER.find((g) => g.toLowerCase() === text) ?? null;
};
const parseScore = (value: string | undefined): number | null => {
  const text = (value ?? "").trim().replace(/,/g, "");
  if (!text || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  return scoreShown(Number(text));
};

export interface PrevResult {
  score: number | null;
  grade: Grade;
}

/** 직전 연도 결과: 인사 「{yy}년등급」 · 「{yy}년점수」(2026년이면 25년). 등급이 없으면 처리 결과의 연도별 추이(yearlyTrend)에서 직전 연도. 둘 다 없으면 null */
export function previousResultOfProfile(profile: Record<string, string> | undefined, year: number, trend: readonly YearlyTrendItem[] = []): PrevResult | null {
  const grade = parseGrade(profile?.[`${yy(year - 1)}년등급`]);
  if (grade) return { score: parseScore(profile?.[`${yy(year - 1)}년점수`]), grade };
  const item = trend.find((t) => t.year === year - 1);
  return item ? { score: Number.isFinite(item.score) ? scoreShown(item.score) : null, grade: item.grade } : null;
}

export interface FinalResult {
  score: number | null;
  grade: Grade | null;
  basis: ResultBasis | null;
}

/** M10 최종 결과. 금년 응시 + 직전 있음 → 점수가 높은 쪽(직전 점수가 없으면 등급 비교, 같으면 금년) / 금년만 → 금년 /
 *  금년 미응시 + 직전 있음 → 직전 / 둘 다 없음 → 공란. 직전 점수 없이 직전 등급이 더 높으면 등급은 직전, 점수는 금년 값을 둔다 */
export function finalResultOf(cur: { score: number; grade: Grade } | null, prev: PrevResult | null): FinalResult {
  if (cur) {
    if (!prev) return { ...cur, basis: "current" };
    const prevHigher = prev.score !== null ? prev.score > cur.score : GRADE_ORDER.indexOf(prev.grade) > GRADE_ORDER.indexOf(cur.grade);
    if (!prevHigher) return { ...cur, basis: "current" };
    return { score: prev.score ?? cur.score, grade: prev.grade, basis: "previous" };
  }
  if (prev) return { score: prev.score, grade: prev.grade, basis: "previousOnly" };
  return { score: null, grade: null, basis: null };
}

// ───────────── 사람 키 ─────────────

const EMPTY_EMP_MARKS = new Set(["", "-", "#N/A", "N/A", "NA", "NULL", "NONE"]);

/** 사번 정리(연도 사이 연결 키). 엑셀에서 숫자로 읽혀 「12345.0」이 되거나 앞자리 0이 빠지는 일을 맞춘다.
 *  공백을 지우고 영문은 대문자로, 숫자만 있는 값은 「.0」과 앞자리 0을 뗀다. 빈 값 · 「#N/A」 · 0은 null. 규칙은 ⓓ pastYears.ts와 같다 */
export function normalizeEmpNo(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    return Number.isInteger(v) ? (v > 0 ? String(v) : null) : normalizeEmpNo(String(v));
  }
  let s = String(v).replace(/\s+/g, "").toUpperCase();
  if (EMPTY_EMP_MARKS.has(s)) return null;
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, "");
  if (/^\d+$/.test(s)) s = s.replace(/^0+/, "");
  return s || null;
}

/** 연도 안 사람 키: 사번이 있으면 「E:사번」, 없으면 「M:이메일 키」 */
export function memberKey(empNo: string, email: string): string {
  const no = normalizeEmpNo(empNo);
  return no ? `E:${no}` : `M:${emailKey(email)}`;
}
/** 두 행이 같은 사람인지: 둘 다 사번이 있으면 사번, 아니면 이메일 키 */
export function samePerson(a: Pick<MemberRow, "empNo" | "email">, b: Pick<MemberRow, "empNo" | "email">): boolean {
  const na = normalizeEmpNo(a.empNo), nb = normalizeEmpNo(b.empNo);
  if (na && nb) return na === nb;
  const ka = emailKey(a.email);
  return !!ka && ka === emailKey(b.email);
}

// ───────────── 같은 해 중복 응시 ─────────────

export interface YearTaker {
  candidate: CandidateRecord;
  /** 그 사람이 속한 분야 회차 */
  batch: BatchRound;
}

const dateKey = (value: string | null | undefined): string => (value ?? "").replace(/\D/g, "").padEnd(8, "0").slice(0, 8);
const takerDate = (t: YearTaker): string => dateKey(t.batch.examDate && t.batch.examDate !== "미설정" ? t.batch.examDate : t.candidate.examDate);

/** 같은 사람(사번 → 이메일)의 응시 중 가장 최근 1건만 남긴다. 순서는 처음 나온 자리를 지킨다. dropped = 버린 건수 */
export function latestTakers(takers: readonly YearTaker[]): { kept: YearTaker[]; dropped: number } {
  const best = new Map<string, { taker: YearTaker; index: number; first: number }>();
  takers.forEach((taker, index) => {
    const c = taker.candidate;
    const key = emailKey(c.email) ? `M:${emailKey(c.email)}` : memberKey(c.employeeNo ?? "", c.email || c.id);
    const found = best.get(key);
    if (!found) { best.set(key, { taker, index, first: index }); return; }
    const newer = takerDate(taker) > takerDate(found.taker) || (takerDate(taker) === takerDate(found.taker) && taker.batch.round >= found.taker.batch.round);
    if (newer) best.set(key, { taker, index, first: found.first });
  });
  const kept = [...best.values()].sort((a, b) => a.first - b.first).map((v) => v.taker);
  return { kept, dropped: takers.length - kept.length };
}

// ───────────── 한 연도 만들기 ─────────────

export interface YearInput {
  year: number;
  takers: readonly YearTaker[];
  notTaken: readonly NotTakenPerson[];
  /** Case 판정 설정(직무변경 예외). 생략하면 「관리」 탭에서 읽은 지금 값 */
  settings?: JudgingSettings;
  /** 대시보드 제외(특수 직급) 사번. 생략하면 「관리」 탭에서 읽은 지금 값(읽기 전 · 실패면 코드 기본값) */
  excludedEmployeeNos?: readonly string[];
}

export interface BuiltYear extends YearRows {
  rows: MemberRow[];
  /** 대시보드에서 뺀 사람(특수 직급 · 평가 비대상 · 정책이 exclude일 때 다른 분야 응시). 다운로드 등 1인 1행이 필요한 곳만 쓴다 */
  excluded: MemberRow[];
  notes: string[];
  counts: {
    takers: number; notTaken: number; duplicatesDropped: number; overlapped: number; fieldAssumed: number; noticeAssumed: number;
    orgAssumed: number; unmappedOrg: number; unknownRank: number; noEmpNo: number;
    /** 본인 기술분야가 아닌 분야로 응시한 사람(정책이 exclude면 대시보드에서 뺀 사람, asNotTaken이면 본인 분야 미응시로 센 사람) */
    offField: number;
    /** 인사 기술분야 빈칸 · 못 읽음 · 「SW」로만 적힘 → 「분야 미정」 */
    undecided: number;
    /** undecided 중 인사 기술분야가 「SW」로만 적혀 SW(SE) · SW(BA)를 정하지 못한 미응시자 */
    swUnsplit: number;
    /** 27개 표준명이 정해지지 않아 16개 분야 층위에서만 세는 사람 */
    notInStdLevel: number;
    /** 인사 기술분야가 빈 응시자(응시 분야로 대신) */
    blankFieldTakers: number;
    excludedRank: number; excludedNotEvaluated: number;
    /** 금년 미응시인데 직전 연도 취득 등급이 있는 사람(ACQUIRE_COUNTS_PREVIOUS_ONLY로 취득에 넣을지 정한다) */
    previousOnlyAcquired: number;
  };
}

const personKeyOf = (c: CandidateRecord): string => (emailKey(c.email) ? `M:${emailKey(c.email)}` : memberKey(c.employeeNo ?? "", c.email || c.id));
const takenFieldOf = (c: CandidateRecord): { notice: string; std: string } => {
  const read = readFieldName(c.track);
  const std = read?.std ?? stdFieldOf(c.track);
  return { notice: read?.notice ?? dashFieldOf(std), std };
};
const examDateOf = (c: CandidateRecord, batch: BatchRound): string | null => (batch.examDate && batch.examDate !== "미설정" ? batch.examDate : c.examDate) || null;

export function buildYearRows({ year, takers, notTaken, settings, excludedEmployeeNos }: YearInput): BuiltYear {
  const isExcludedNo = excludedEmployeeMatcher(excludedEmployeeNos ?? currentDashboardExclusions().employeeNos);
  // 본인 분야 응시 / 다른 분야 응시로 나눈다. 인사 기술분야 열이 없거나 비었으면 비교할 수 없으니 본인 분야로 본다
  const own: YearTaker[] = [], other: YearTaker[] = [];
  for (const t of takers) {
    const held = heldOf(t.candidate.profile);
    (held.kind !== "field" || isOwnField(held.field, takenFieldOf(t.candidate)) ? own : other).push(t);
  }
  const keptOwn = latestTakers(own).kept;
  const ownKeys = new Set(keptOwn.map((t) => personKeyOf(t.candidate)));
  const keptOff = latestTakers(other.filter((t) => !ownKeys.has(personKeyOf(t.candidate)))).kept;
  const dropped = takers.length - keptOwn.length - keptOff.length;
  const { people, overlapped } = countableNotTaken([...notTaken], [...keptOwn, ...keptOff].map((t) => t.candidate));

  const orgInputs: OrgInput[] = [
    ...[...keptOwn, ...keptOff].map((t) => ({ dept: t.candidate.dept, subArea: t.candidate.profile?.["하위영역명"] ?? null })),
    ...people.map((p) => ({ dept: p.dept, subArea: p.profile?.["하위영역명"] ?? null })),
  ];
  const learned = learnDivisions(orgInputs);
  let unknownRank = 0;
  let blankFieldTakers = 0;
  const reasons = new Map<MemberRow, ExcludeReason>();

  const base = (who: { employeeNo?: string | null; name: string; email: string; dept: string; rank: string; profile?: Record<string, string> },
    subArea: string | null, judgment: CaseJudgment | null, leaderFlag: boolean | null) => {
    const { tier, isLeader, known } = tierOf(who.rank, judgment, leaderFlag);
    if (!known) unknownRank += 1;
    const org = orgOf({ dept: who.dept, subArea }, learned);
    const empNo = normalizeEmpNo(who.employeeNo) ?? "";
    return {
      key: memberKey(empNo, who.email), year, empNo, name: who.name, email: who.email, dept: who.dept,
      division: org.division, team: org.team, org: org.team, orgAssumed: org.assumed,
      rank: normalizeRank(who.rank), rankTier: tier, isLeader, targetGrade: targetGradeOf(tier), judgment,
    };
  };
  /** 미응시 쪽 본인 분야: 인사 기술분야(열이 없는 예전 자료면 신청 · 직무분야). 못 읽으면 null */
  const missingHeld = (profile: Record<string, string> | undefined, track: string): HeldField | null => {
    const held = heldOf(profile);
    return held.kind === "field" ? held.field : held.kind === "noColumn" ? heldFieldOf(track) : null;
  };
  /** 미응시 쪽 분야 칸. 못 읽거나 「SW」로만 적혀 16개 분야를 못 정하면 「분야 미정」 */
  const missingField = (profile: Record<string, string> | undefined, track: string) => {
    const field = missingHeld(profile, track);
    if (!field) return { noticeField: UNDECIDED_FIELD, stdField: UNDECIDED_FIELD, inStdLevel: true };
    return { noticeField: field.notice ?? UNDECIDED_FIELD, stdField: field.std ?? "", inStdLevel: field.std !== null };
  };
  /** 「분야 미정」 행 중 인사 기술분야가 「SW」로만 적혀 SW(SE) · SW(BA)를 정하지 못한 사람 */
  const isSwUnsplit = (r: MemberRow): boolean => {
    if (r.noticeField !== UNDECIDED_FIELD || !r.source) return false;
    const who = r.source.kind === "taker" ? r.source.candidate : r.source.person;
    return missingHeld(who.profile, who.track)?.notice === null;
  };
  const notTakenResult = (prev: PrevResult | null) => {
    const fin = finalResultOf(null, prev);
    return {
      status: "미응시" as const, attended: false, finalScore: null, grade: null, curScore: null, curGrade: null,
      prevScore: prev?.score ?? null, prevGrade: prev?.grade ?? null, resultScore: fin.score, resultGrade: fin.grade, resultBasis: fin.basis,
      acquired: ACQUIRE_COUNTS_PREVIOUS_ONLY && !!fin.grade && fin.grade !== "무등급", targetMet: null, bonus: 0, batchKey: null, examDate: null,
    };
  };
  const mark = (row: MemberRow, rank: string, profile: Record<string, string> | undefined, offField = false): MemberRow => {
    const reason = (isExcludedNo(row.empNo) ? "rank" : exclusionOf(rank, profile)) ?? (offField && OFF_FIELD_POLICY.handling === "exclude" ? "offField" : null);
    if (reason) reasons.set(row, reason);
    return row;
  };
  /** 응시자 쪽 결과 칸(본인 분야 응시자, 정책 exclude일 때 다른 분야 응시자). 최종 결과 = M10, Target = 최종 등급 ≥ Target */
  const takenResult = (c: CandidateRecord, batch: BatchRound, targetGrade: TargetGrade) => {
    const scored = scoreOfCandidate(c);
    const cur = { score: scoreShown(scored.finalScore), grade: scored.grade };
    const prev = previousResultOfProfile(c.profile, year, c.yearlyTrend ?? []);
    const fin = finalResultOf(cur, prev);
    const grade = fin.grade ?? cur.grade;
    return {
      status: "응시" as const, attended: true, notTakenKind: null,
      finalScore: fin.score, grade, curScore: cur.score, curGrade: cur.grade, prevScore: prev?.score ?? null, prevGrade: prev?.grade ?? null,
      resultScore: fin.score, resultGrade: fin.grade, resultBasis: fin.basis,
      acquired: grade !== "무등급", targetMet: meetsGrade(grade, targetGrade), bonus: scored.certBonus,
      skillRates: Object.fromEntries((c.skills ?? []).filter((s) => s.max > 0).map((s) => [s.title, (s.earned / s.max) * 100])),
      batchKey: batch.id, examDate: examDateOf(c, batch),
    };
  };

  const takenRows: MemberRow[] = keptOwn.map(({ candidate: c, batch }) => {
    const judgment = judgmentOfCandidate(c, year, settings);
    const who = base(c, c.profile?.["하위영역명"] ?? null, judgment, leaderOf(c));
    const taken = takenFieldOf(c);
    const held = heldOf(c.profile);
    const assumed = held.kind === "blank" || held.kind === "unknown";
    if (assumed) blankFieldTakers += 1;
    return mark({
      ...who,
      noticeField: taken.notice, stdField: taken.std, inStdLevel: true, fieldAssumed: assumed, noticeAssumed: assumed,
      ...takenResult(c, batch, who.targetGrade), offField: null, source: { kind: "taker", candidate: c, batch },
    }, c.rank, c.profile);
  });

  // 다른 분야 응시자. 기술분야는 본인(인사) 분야 — 전체 구성원 다운로드의 범위(기술분야 필터)도 본인 분야로 거른다.
  // exclude면 응시자 행(응시 분야 점수 · 최종 결과 · Target)으로 만들어 excluded에 두고, asNotTaken이면 본인 분야 미응시 행으로 센다
  const offRows: MemberRow[] = keptOff.map(({ candidate: c, batch }) => {
    const scored = scoreOfCandidate(c);
    const judgment = judgmentOfCandidate(c, year, settings);
    const who = base(c, c.profile?.["하위영역명"] ?? null, judgment, leaderOf(c));
    const taken = takenFieldOf(c);
    const result = OFF_FIELD_POLICY.handling === "exclude"
      ? takenResult(c, batch, who.targetGrade)
      : { notTakenKind: "미신청" as const, ...notTakenResult(previousResultOfProfile(c.profile, year, c.yearlyTrend ?? [])) };
    return mark({
      ...who,
      ...missingField(c.profile, c.track), fieldAssumed: false, noticeAssumed: false, ...result,
      offField: { batchKey: batch.id, noticeField: taken.notice, stdField: taken.std, score: scoreShown(scored.finalScore), grade: scored.grade },
      source: { kind: "taker", candidate: c, batch },
    }, c.rank, c.profile, true);
  });

  const missingRows: MemberRow[] = people.map((p) => mark({
    ...base(p, p.profile?.["하위영역명"] ?? null, judgmentOfNotTaken(p, year, settings), p.leader),
    ...missingField(p.profile, p.track), fieldAssumed: false, noticeAssumed: false,
    notTakenKind: p.reason === "NOT_APPLIED" ? "미신청" : "결과 없음", ...notTakenResult(previousResultOfProfile(p.profile, year)),
    offField: null, source: { kind: "notTaken", person: p },
  }, p.rank, p.profile));

  const all = [...takenRows, ...offRows, ...missingRows];
  const rows = all.filter((r) => !reasons.has(r));
  const excluded = all.filter((r) => reasons.has(r)).map((r) => ({ ...r, excludedReason: reasons.get(r) }));
  const reasonCount = (reason: ExcludeReason) => [...reasons.values()].filter((v) => v === reason).length;
  const counts: BuiltYear["counts"] = {
    takers: rows.filter((r) => r.attended).length, notTaken: rows.filter((r) => !r.attended).length, duplicatesDropped: dropped, overlapped,
    fieldAssumed: rows.filter((r) => r.fieldAssumed).length,
    noticeAssumed: rows.filter((r) => r.noticeAssumed).length,
    orgAssumed: rows.filter((r) => r.orgAssumed).length,
    unmappedOrg: rows.filter((r) => r.division === UNASSIGNED_ORG || r.team === UNASSIGNED_ORG).length,
    unknownRank, noEmpNo: rows.filter((r) => !r.empNo).length,
    offField: offRows.length,
    undecided: rows.filter((r) => r.noticeField === UNDECIDED_FIELD).length,
    swUnsplit: rows.filter(isSwUnsplit).length,
    notInStdLevel: rows.filter((r) => !r.inStdLevel).length,
    blankFieldTakers,
    excludedRank: reasonCount("rank"), excludedNotEvaluated: reasonCount("notEvaluated"),
    previousOnlyAcquired: rows.filter((r) => r.resultBasis === "previousOnly" && r.resultGrade !== null && r.resultGrade !== "무등급").length,
  };
  const yy2 = yy(year - 1);
  const notes: string[] = [];
  if (dropped) notes.push(`${year}년: 같은 해 두 번 이상 응시한 ${dropped}건은 본인 기술분야 응시 중 가장 최근 1건만 셌습니다.`);
  if (overlapped) notes.push(`${year}년: 미응시 명단 중 응시 결과가 있는 ${overlapped}명은 응시 결과 쪽으로 셌습니다.`);
  if (counts.offField) notes.push(OFF_FIELD_POLICY.handling === "exclude"
    ? `${year}년: 본인 기술분야가 아닌 분야로 응시한 ${counts.offField}명은 대시보드 집계에서 뺐습니다(결과지는 응시 분야대로 발송, 전체 구성원 다운로드에는 제외 행으로 남김).`
    : `${year}년: 본인 기술분야가 아닌 분야로 응시한 ${counts.offField}명은 응시 결과를 세지 않고 본인 분야 미응시로 셌습니다(결과지는 응시 분야대로 발송).`);
  if (counts.excludedRank) notes.push(`${year}년: 특수 직급 ${counts.excludedRank}명(관리 탭 제외 사번 · 직급 코드 ${EXCLUDED_RANK_CODES.join(" · ")})은 대상자에서 뺐습니다.`);
  if (counts.excludedNotEvaluated) notes.push(`${year}년: 평가 대상 · 기술분야가 모두 빈칸인 ${counts.excludedNotEvaluated}명은 평가 대상이 아니어서 뺐습니다.`);
  if (counts.undecided > counts.swUnsplit) notes.push(`${year}년: 인사 기술분야가 비었거나 읽을 수 없는 ${counts.undecided - counts.swUnsplit}명은 「${UNDECIDED_FIELD}」로 셌습니다.`);
  if (counts.swUnsplit) notes.push(`${year}년: 인사 기술분야가 「SW」로만 적혀 SW(SE) · SW(BA)를 알 수 없는 미응시 ${counts.swUnsplit}명은 「${UNDECIDED_FIELD}」로 셌습니다.`);
  if (blankFieldTakers) notes.push(`${year}년: 인사 기술분야가 빈 응시자 ${blankFieldTakers}명은 응시 분야를 본인 분야로 보았습니다(임시).`);
  if (counts.notInStdLevel) notes.push(`${year}년: 27개 표준명이 정해지지 않는 미응시 ${counts.notInStdLevel}명은 16개 분야 층위에서만 셉니다.`);
  if (counts.previousOnlyAcquired) notes.push(ACQUIRE_COUNTS_PREVIOUS_ONLY
    ? `${year}년: 금년 미응시이지만 ${yy2}년 결과로 취득한 ${counts.previousOnlyAcquired}명을 취득자에 넣었습니다.`
    : `${year}년: 금년 미응시이고 ${yy2}년 결과로만 취득 등급이 있는 ${counts.previousOnlyAcquired}명은 취득자에 넣지 않았습니다(최종 등급 · 결정 기준에는 표시).`);
  if (counts.unmappedOrg) notes.push(`${year}년: 부서 · 하위영역명이 비었거나 #N/A인 ${counts.unmappedOrg}명은 「${UNASSIGNED_ORG}」로 셌습니다.`);
  if (unknownRank) notes.push(`${year}년: 직급을 알 수 없는 ${unknownRank}명은 Specialist로 셌습니다.`);
  return { year, rows, excluded, notes, counts };
}
/** 여러 연도를 한 벌로. 최신 연도가 앞. 행이 0개인 연도는 넣지 않는다(⑥은 없는 연도를 「미적재」로 안내) */
export function buildDashData(inputs: readonly YearInput[], extraNotes: readonly string[] = []): DashData {
  const built = [...inputs].sort((a, b) => b.year - a.year).map(buildYearRows).filter((b) => b.rows.length > 0);
  return { years: built.map(({ year, rows, excluded }) => ({ year, rows, excluded })), notes: [...extraNotes, ...built.flatMap((b) => b.notes)] };
}
