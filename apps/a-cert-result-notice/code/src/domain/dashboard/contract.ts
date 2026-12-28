// 결과 대시보드 공통 계약 (ⓐ 공통 뼈대 소유). 화면 6개(①~⑥)와 전체 구성원 다운로드(Ⅳ)가 모두 이 행 · 필터 · 연도 묶음을 쓴다.
// 요청서 「3_대시보드 수정 요청사항」 Ⅲ-1 공통 9개:
//   - 기준 회차 = 연도. 그해 모든 기술분야 · 차수를 합쳐 1인 1행. 같은 연도 중복 응시는 가장 최근 1건만(A51.2)
//   - 대상 = 인사 「기술분야」 기준(팀즈 19:44, v2 「전 구성원」을 대체). 기술분야 빈칸은 「분야 미정」(Contoso 회신 I6), 특수 직급 KGA·KGP·KGS와
//     평가 대상(6·7열) · 기술분야가 모두 빈칸인 사람(I11)은 대시보드에서 뺀다(YearRows.excluded — 전체 구성원 다운로드에는 남는다)
//   - 응시 = 본인 기술분야로 응시. 다른 분야로 응시한 사람은 대시보드에서 뺀다(YearRows.excluded 사유 offField — 결과지 · 전체 구성원 다운로드는 그대로, memberRows.ts OFF_FIELD_POLICY · J77)
//   - 최종 점수 · 등급 = 금년 · 직전 연도 중 높은 값(v2 Ⅲ-4 M10). 응시 상태 2구분(응시 / 미응시)
//   - 조직 = 담당 / 팀 2층위(빈칸 · #N/A는 「소속 미지정」). 직급 3구분 = Jr.Specialist · Specialist · Professional(리더 포함)
// 계약을 바꾸면 ⓑ~ⓔ 세션과 코디네이터에게 알린다.
import type { BatchRound, CandidateRecord } from "../../data/store.ts";
import type { CaseJudgment } from "../caseJudging.ts";
import type { Grade } from "../certRules.ts";
import type { NotTakenPerson } from "../notTaken.ts";

export type { Grade };
/** 직급 Target 등급. 기본값과 설정은 dashboardThresholds.ts(「관리」 탭 「대시보드 기준값」) */
export type TargetGrade = Exclude<Grade, "무등급">;

/** 원천 기록. 다운로드(Ⅳ 33개 열: 인사기본사항 열 · 본진단 · 바이브코딩 원점수 등)와 판정 열 계산에 쓴다.
 *  응시자 = 처리 결과 행 + 그 분야 회차, 미응시자 = 처리의 미응시 항목(사번 · 하위영역명 등 인사 열이 없다) */
export type MemberSource =
  | { kind: "taker"; candidate: CandidateRecord; batch: BatchRound }
  | { kind: "notTaken"; person: NotTakenPerson };

/** 기술분야 층위: 대시보드 16개 분야(notice. SW(SE) = SW(WEB) · SW(APP), SW(BA) 따로 — aggregate.ts dashFieldOf) / 표준명 27개(std).
 *  값 이름 "notice"는 예전 공지 15개 층위에서 이어 쓴다 */
export type FieldLevel = "notice" | "std";
export const FIELD_LEVEL_LABEL: Readonly<Record<FieldLevel, string>> = { notice: "16개 분야", std: "27개 표준명" };

/** 직급 3구분. 리더(경력경로 Manager)는 Professional에 넣고 isLeader로 따로 셀 수 있다 */
export type RankTier = "Jr.Specialist" | "Specialist" | "Professional";
export const RANK_TIERS: readonly RankTier[] = ["Jr.Specialist", "Specialist", "Professional"];
export const RANK_TIER_LABEL: Readonly<Record<RankTier, string>> = { "Jr.Specialist": "Jr.Specialist", Specialist: "Specialist", Professional: "Professional (리더 포함)" };

export type AttendStatus = "응시" | "미응시";
/** 미응시 안쪽 구분. 화면은 「미응시」 한 가지로 보이고, 다운로드 · 명단에서만 이 값을 쓴다 */
export type NotTakenKind = "미신청" | "결과 없음";

/** 등급 4단계(높은 순). 미응시는 등급이 없다(null) */
export const GRADES_DESC: readonly Grade[] = ["Expert", "Advanced", "Basic", "무등급"];

/** 최종 결과(M10)를 정한 기준: 금년 결과 / 직전 연도 결과(금년 응시, 직전이 더 높음) / 직전 연도 결과(금년 미응시) */
export type ResultBasis = "current" | "previous" | "previousOnly";
const yy = (year: number) => String(((year % 100) + 100) % 100).padStart(2, "0");
/** 「26년 결과」 · 「25년 결과」 · 「25년 결과(26년 미응시)」 (v2 dump 929–932 최종 결정 기준) */
export function resultBasisLabel(basis: ResultBasis | null, year: number): string {
  if (basis === "current") return `${yy(year)}년 결과`;
  if (basis === "previous") return `${yy(year - 1)}년 결과`;
  if (basis === "previousOnly") return `${yy(year - 1)}년 결과(${yy(year)}년 미응시)`;
  return "";
}

/** 다른 분야로 응시한 결과(대시보드 집계에는 쓰지 않는다. 다운로드 참고용) */
export interface OffFieldResult {
  batchKey: string;
  noticeField: string;
  stdField: string;
  score: number;
  grade: Grade;
}

/** 1인 1행. 한 연도 안에서 사람마다 한 줄이다 */
export interface MemberRow {
  /** 연도 안 사람 키. 사번이 있으면 「E:사번」, 없으면 「M:이메일 키」 */
  key: string;
  year: number;
  /** 사번. normalizeEmpNo로 정리한 값(「12345.0」·앞자리 0·#N/A 맞춤). 자료에 없으면 "" (미응시자는 notTaken의 선택 키 employeeNo가 있을 때만) */
  empNo: string;
  name: string;
  email: string;
  /** 인사 「부서」 원문 */
  dept: string;
  /** 담당 (orgMapping.ts가 정한다) */
  division: string;
  /** 팀 (orgMapping.ts가 정한다) */
  team: string;
  /** 예전 DashRow(dashboardModel.ts) 호환: 소속 = team과 같은 값. 새 코드는 division · team을 쓴다 */
  org: string;
  /** 정리한 직급명 (Professional · Specialist · Jr.Specialist …) */
  rank: string;
  /** 직급 3구분. 판정(judgment)이 있으면 판정의 rankGroup(리더 · professional → Professional), 없으면 직급명 + 인사 「리더여부」 */
  rankTier: RankTier;
  /** 리더. 판정이 있으면 judgment.isLeader(인사 「경력경로」 Manager가 먼저), 없으면 인사 「리더여부」 Y */
  isLeader: boolean;
  /** 대시보드 16개 분야 이름(aggregate.ts DASH_NOTICE_ORDER). 응시자 = 응시 분야, 미응시자 = 인사 「기술분야」(M5). 빈칸이거나 「SW」로만 적혀 SW(SE) · SW(BA)를 알 수 없으면 「분야 미정」(UNDECIDED_FIELD) */
  noticeField: string;
  /** 표준 27개 이름. 표준명이 정해지지 않는 미응시자(인사 기술분야가 ERP · Security · SW(SE) · AI · DBA 등)는 "" 이고 inStdLevel=false */
  stdField: string;
  /** 27개 표준명 층위 집계에 넣는가(Contoso 회신 I7). false면 16개 분야 층위에서만 센다 — aggregate.ts rowMatcher가 거른다 */
  inStdLevel: boolean;
  /** 27개 표준명을 원천이 아닌 값으로 대신 정했다. 지금은 noticeAssumed와 같다(인사 기술분야가 빈 응시자 → 응시 분야로 대신) */
  fieldAssumed: boolean;
  /** 16개 분야를 원천이 아닌 값으로 대신 정했다: 인사 「기술분야」가 빈 응시자를 응시 분야로 셌다 */
  noticeAssumed: boolean;
  /** 담당 · 팀을 원천 값이 아니라 같은 부서 다른 사람 값 · 매핑 표 · 「소속 미지정」으로 정했다 */
  orgAssumed: boolean;
  status: AttendStatus;
  /** 예전 DashRow 호환: status === "응시" */
  attended: boolean;
  /** 미응시일 때 안쪽 구분. 응시자는 null */
  notTakenKind: NotTakenKind | null;
  /** 응시자의 최종 점수(M10: 금년 · 직전 중 높은 값, 화면 글자와 같은 소수 첫째 자리). 미응시 null — 미응시자의 직전 결과는 resultScore */
  finalScore: number | null;
  /** 응시자의 최종 등급(M10). 미응시 null — 미응시자의 직전 결과는 resultGrade */
  grade: Grade | null;
  /** 금년 응시 결과(가점 포함). 본인 분야 응시자와 excluded의 다른 분야 응시자(정책 exclude)만 있고 미응시는 null */
  curScore: number | null;
  curGrade: Grade | null;
  /** 직전 연도 결과(인사 「25년점수」 · 「25년등급」, 사번 연결 = 같은 인사 행). 없으면 null. 점수 없이 등급만 있을 수 있다 */
  prevScore: number | null;
  prevGrade: Grade | null;
  /** 최종 결과(M10). 금년 미응시 + 직전 있음이면 직전 값, 둘 다 없으면 null */
  resultScore: number | null;
  resultGrade: Grade | null;
  /** 최종 결정 기준. 표시는 resultBasisLabel */
  resultBasis: ResultBasis | null;
  /** 취득자(M11): 응시자 중 최종 등급 Basic 이상. 금년 미응시 + 직전 취득은 ACQUIRE_COUNTS_PREVIOUS_ONLY(memberRows.ts)가 true일 때만 */
  acquired: boolean;
  /** 직급 Target 등급. 기본 Jr.Specialist · Specialist → Basic, Professional(리더 포함) → Advanced. 「관리」 탭 「대시보드 기준값」에서 바꾼다(dashboardThresholds.ts) */
  targetGrade: TargetGrade;
  /** 응시자: 최종 등급 ≥ Target. 미응시자: null(M16) */
  targetMet: boolean | null;
  /** 본인 기술분야가 아닌 분야로 응시한 결과. 정책 exclude(기본)면 이 행은 excluded(사유 offField)에 응시자로 있고, asNotTaken이면 대상자 행에 「미응시」로 있다. 없으면 null */
  offField: OffFieldResult | null;
  /** 자격증 가점 점수 (없으면 0) */
  bonus: number;
  /** 핵심스킬 이름 → 득점률(0~100). 응시자만 */
  skillRates?: Readonly<Record<string, number>>;
  /** 응시한 분야 회차 키(예: 2026-1-PM). 미응시자는 null */
  batchKey: string | null;
  /** 시험일 원문(예: 2026.10.17). 미응시자는 null */
  examDate: string | null;
  /** Case 판정(caseJudging.ts). 인사 파일에 판정 재료(「주 직무 신청여부」 열)가 없던 자료면 null. 다운로드 판정 열은 이 값을 쓴다 */
  judgment: CaseJudgment | null;
  /** 원천 기록(시험 픽스처에서는 생략 가능) */
  source?: MemberSource;
  /** YearRows.excluded에 든 행만: 뺀 까닭(rank = 특수 직급(관리 탭 제외 사번 목록 · 보조로 직급 코드 KGA·KGP·KGS), notEvaluated = 평가 비대상 I11, offField = 다른 분야 응시(J77)). 대상자 행은 생략 */
  excludedReason?: ExcludeReason;
}

export type ExcludeReason = "rank" | "notEvaluated" | "offField";
export const EXCLUDE_REASON_LABEL: Readonly<Record<ExcludeReason, string>> = { rank: "특수 직급 제외", notEvaluated: "평가 대상 아님", offField: "다른 분야 응시 제외" };

/** 범위 필터. null = 전체 */
export interface DashFilter {
  year: number;
  level: FieldLevel;
  /** 층위에 맞는 기술분야 이름(notice면 16개 중 하나, std면 27개 중 하나) */
  field: string | null;
  division: string | null;
  /** 팀은 담당 안의 팀만 고를 수 있다 */
  team: string | null;
}

export const defaultFilter = (year: number): DashFilter => ({ year, level: "notice", field: null, division: null, team: null });

/** 한 연도의 1인 1행 */
export interface YearRows {
  year: number;
  /** 대시보드 대상자(집계 · 화면 · 명단은 이것만) */
  rows: readonly MemberRow[];
  /** 대시보드에서 뺀 사람(특수 직급 KGA·KGP·KGS, 평가 비대상 I11, 다른 분야 응시자 — OFF_FIELD_POLICY exclude).
   *  전체 구성원 다운로드(Ⅳ)만 rows와 합쳐 쓴다. 없으면 생략 */
  excluded?: readonly MemberRow[];
}

/** 대시보드가 읽은 모든 연도. years는 최신 연도가 앞이다 */
export interface DashData {
  years: readonly YearRows[];
  /** 자료를 만들며 생긴 임시 처리 · 경고 (화면 아래 주석) */
  notes: readonly string[];
}

/** 화면 6개 키 (왼쪽 메뉴 순서) */
export type DashScreenKey = "summary" | "field" | "org" | "division" | "team" | "trend";
