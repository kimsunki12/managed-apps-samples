// 전체 구성원 결과 다운로드 파일 (11/9 v2 요청서 2번 시트 Ⅳ A178~A228, 1-1 시트 C 표 M36 · M37)
// 인사기본사항 전 구성원(미응시자 · 역량평가 비대상자 포함, Case A ~ D1)을 1인 1행, 33개 열(Ⅳ-2)로 낸다.
// 25년 · 26년 · 최종 점수 · 등급은 Ⅲ-4 M9 · M6 · M10. 최종(MAX) 점수 · 등급 · 결정 기준은 대시보드 공통 행이 채운 값을 그대로 쓰고 여기서 따로 계산하지 않는다.
// Case · 반영 등급 · 역량평가(PMDS) 반영 여부 · 결과지 발송은 결과지와 같은 판정 함수(fromCandidate.ts → caseJudging.ts)에서,
// 기본 · 최종 반영 척도 · 점수와 멀티스킬 가점 · 가중치는 결과지와 같은 점수 함수(competencyScore.ts competencyScoreOf)에서,
// 점수 글자는 결과지와 같은 표시 함수(scoreViewOf · formatScore)에서 낸다. 화면용과 다운로드용 계산을 따로 두지 않는다 (A165-2).
// 다운로드 시점의 최신 판정(Ⅳ-1 7번): 원천 기록이 있으면 넘겨받은 판정 설정으로 다시 판정한다. 원천이 없는 행만 행에 실린 판정을 쓴다.
// 칸 규칙: 해당 없는 값은 공란(A193-2). 이름에 「 · 」가 든 열은 값을 「 · 」로 잇고, 일부만 없으면 그 자리에 「-」, 모두 없으면 공란이다.
// 단위(J89): 전사 요약 · 담당 대시보드 · 팀 대시보드가 같은 파일을 낸다. 담당 = 인사 「하위영역명」, 팀 = 인사 「부서」(orgMapping.ts)로 거른 전 구성원,
// 행은 셋 모두 최종 점수 높은 순(점수 없는 사람은 뒤)이다.
import type { BatchRound, CandidateRecord } from "../../data/store.ts";
import { HELD_LABEL, PMDS_LABEL, type CaseCode, type CaseJudgment, type JudgingSettings } from "../caseJudging.ts";
import { techWeightPct, type Grade, type RankGroup } from "../certRules.ts";
import { competencyScoreOf } from "../competencyScore.ts";
import { byShownScoreDesc } from "../dashboard/aggregate.ts";
import { EXCLUDE_REASON_LABEL, resultBasisLabel, type DashFilter, type DashScreenKey, type ExcludeReason, type MemberRow, type OffFieldResult, type RankTier, type ResultBasis, type TargetGrade } from "../dashboard/contract.ts";
import { safeFileName } from "../dashboard/csv.ts";
import { tierTargetOf } from "../dashboard/dashboardThresholds.ts";
import { meetsGrade } from "../dashboard/memberRows.ts";
import { previousResultCell, previousResultLookup, type PreviousResult } from "../dashboard/pastYears.ts";
import { judgmentOfCandidate, judgmentOfNotTaken, scoreViewOf } from "../fromCandidate.ts";
import type { NotTakenPerson } from "../notTaken.ts";
import { formatScore } from "../scoreDisplay.ts";
import { singleSheetXlsx, type XlsxCell } from "../simpleXlsx.ts";

/** 33개 열 이름 (v2 요청서 Ⅳ-2 B196~B228 순서 · 이름 그대로) */
export const ALL_MEMBERS_HEADERS: readonly string[] = [
  "사번", "성명", "이메일", "소속", "담당 · 팀", "직급(변환)", "직급 구분", "리더 여부",
  "6.26년 평가 대상자", "7.26년 기술인증제 평가 대상자", "주 기술분야", "25년 기술분야 · 25년 등급",
  "회차", "26년 응시 여부 · 응시 상태", "26년 응시 분야 · 주 직무 신청여부", "기술분야 층위",
  "25년 점수 (직전 연도)", "본 진단 점수 · 바이브코딩 점수 · 자격증 가점", "26년 점수 · 26년 등급",
  "최종 점수 · 26년 최종 등급", "최종 결정 기준", "Case", "역량평가 반영 등급",
  "기본 척도 · 점수", "멀티스킬 구분", "멀티스킬 분야 · 등급", "멀티스킬 가점",
  "최종 반영 척도 · 점수", "기술전문성 가중치", PMDS_LABEL, "결과지 발송 여부 · 표시 유형",
  "직급 Target · Target 판정", "비고",
];

export const ALL_MEMBERS_SHEET = "역량평가반영";

/** 결과지 표시 유형 (요청서 1-3 시트 A22, 3번 시트 D209). D1 · D2는 결과지가 없다 */
export const REPORT_TYPE_LABEL: Readonly<Partial<Record<CaseCode, string>>> = {
  A: "기본", E: "기본", "B1-1": "멀티스킬 +1", "B1-2": "멀티스킬 미취득", B2: "타분야 불인정", C: "음영",
};

/** 멀티스킬 구분 (D203) */
const MULTISKILL_LABEL: Readonly<Partial<Record<CaseCode, string>>> = { "B1-1": "취득", "B1-2": "미취득", B2: "불인정" };
const B_SERIES: ReadonlySet<CaseCode> = new Set<CaseCode>(["B1-1", "B1-2", "B2"]);

/** 원천 기록 (대시보드 공통 행의 source와 같은 모양) */
export type ExportSource =
  | { kind: "taker"; candidate: CandidateRecord; batch: BatchRound }
  | { kind: "notTaken"; person: NotTakenPerson };

/** 다운로드에 쓰는 한 사람. 대시보드 공통 행(MemberRow)이 이 모양을 그대로 채운다 */
export interface ExportMember {
  empNo: string;
  name: string;
  email: string;
  dept: string;
  division: string;
  team: string;
  rank: string;
  rankTier: string;
  isLeader: boolean;
  noticeField: string;
  stdField: string;
  fieldAssumed: boolean;
  /** 16개 분야까지 임시 배정(fieldAssumed의 부분집합) */
  noticeAssumed: boolean;
  orgAssumed: boolean;
  status: "응시" | "미응시";
  notTakenKind: "미신청" | "결과 없음" | null;
  targetGrade: TargetGrade;
  targetMet: boolean | null;
  /** 최종 점수 · 등급 · 결정 기준(Ⅲ-4 M10). 대시보드 공통 행(memberRows.ts finalResultOf)이 채운 값. 점수 없이 등급만 있을 수 있다 */
  resultScore?: number | null;
  resultGrade?: Grade | null;
  resultBasis?: ResultBasis | null;
  /** 본인 기술분야가 아닌 분야로 응시한 결과. 정책 exclude(기본, J77)면 이 행은 excludedReason "offField"인 응시자 행이다 */
  offField?: OffFieldResult | null;
  /** 대시보드 대상자에서 뺀 까닭(years.ts allMembersOf로 함께 넘어온 행만) */
  excludedReason?: ExcludeReason;
  judgment?: CaseJudgment | null;
  source?: ExportSource;
}

export interface AllMembersInput {
  /** 상단 「기준 회차」 연도 */
  year: number;
  members: readonly ExportMember[];
  /** 판정 설정(직무변경 예외). 넘기지 않으면 「관리」 탭에서 읽은 지금 값 */
  settings?: JudgingSettings;
  /** 직전 연도(year - 1) 전 구성원 행(필터 전). 없으면 null (17번 열은 인사기본사항의 직전 연도 점수로 채운다. 2025년 = 인사 25년 열, S7) */
  prevYearRows?: readonly MemberRow[] | null;
}

/** 한 사람의 직전 연도 결과 찾기. 대시보드와 같은 pastYears.previousResultLookup(사번 → 이메일, 양쪽 사번이 다르면 다른 사람) */
type PrevLookup = (row: Pick<MemberRow, "empNo" | "email">) => PreviousResult;

interface CellOptions {
  settings?: JudgingSettings;
  prev?: PrevLookup | null;
}

const EXCEL_ERROR = /^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!)$/iu;
const clean = (value: string | null | undefined): string => {
  const text = (value ?? "").replace(/\s+/gu, " ").trim();
  return EXCEL_ERROR.test(text) ? "" : text;
};

/** 여러 값을 한 칸에. 모두 비면 공란, 일부만 비면 그 자리에 「-」 */
export function joinParts(parts: readonly (string | null | undefined)[]): string {
  const cleaned = parts.map(clean);
  return cleaned.some(Boolean) ? cleaned.map((part) => part || "-").join(" · ") : "";
}

/** 인사기본사항 점수 글자(예: 「72.53」)를 화면과 같은 규칙으로. 숫자가 아니면 그대로 */
const scoreText = (value: string): string => {
  const text = clean(value);
  const n = text ? Number(text) : Number.NaN;
  return Number.isFinite(n) ? formatScore(n) : text;
};

const yy = (year: number): string => String(year % 100).padStart(2, "0");

function profileOf(m: ExportMember): Record<string, string> | undefined {
  if (m.source?.kind === "taker") return m.source.candidate.profile;
  if (m.source?.kind === "notTaken") return m.source.person.profile;
  return undefined;
}

/** 다운로드 시점의 판정. 원천이 있으면 다시 판정하고, 없으면 행에 실린 판정 */
export function judgmentForExport(m: ExportMember, year: number, settings?: JudgingSettings): CaseJudgment | null {
  if (m.source?.kind === "taker") return judgmentOfCandidate(m.source.candidate, year, settings);
  if (m.source?.kind === "notTaken") return judgmentOfNotTaken(m.source.person, year, settings);
  return m.judgment ?? null;
}

const RANK_TIER_OF_GROUP: Readonly<Record<Exclude<RankGroup, "junior">, string>> = { professional: "Professional", leader: "Professional" };
/** 직급 구분 (D188). 판정이 있으면 판정의 직급 구분(리더 = 경력경로 Manager), Jr.Specialist와 Specialist의 구분은 행의 값 */
function rankTierOf(m: ExportMember, j: CaseJudgment | null): string {
  if (!j) return m.rankTier;
  if (j.rankGroup !== "junior") return RANK_TIER_OF_GROUP[j.rankGroup];
  if (m.rankTier === "Jr.Specialist" || m.rankTier === "Specialist") return m.rankTier;
  return /jr/iu.test(m.rank) ? "Jr.Specialist" : "Specialist";
}

/** 14번 열 (D209): 미신청과 신청 후 결과 없음을 합쳐 「미응시」 하나로. 대시보드 표시 기준과 같다 */
function attendText(m: ExportMember): string {
  return m.status === "응시" ? "Y · 응시" : "N · 미응시";
}

/** 18 · 19번 열. 결과지와 같은 점수 함수(scoreViewOf)의 값. 바이브코딩 대상 여부도 그 결과에 실린 값을 따른다
 *  (2026년은 비대상자와 같은 일반 양식 — 1번 시트 C25. 연도별 전환은 점수 함수 쪽) */
function scoreCells(c: CandidateRecord): { parts: string; result: string; grade: Grade } {
  const view = scoreViewOf(c);
  const { shown } = view;
  const result = joinParts([shown.finalScore, view.score.grade]);
  if (!view.score.isVibe) return { parts: joinParts([shown.mainWeighted, "", shown.certBonus]), result, grade: view.score.grade };
  const main = `${formatScore(c.mainExamRaw)} (환산 ${shown.mainWeighted})`;
  const vibe = `${c.vibeRaw === null ? "-" : formatScore(c.vibeRaw)} (환산 ${shown.vibe})`;
  return { parts: joinParts([main, vibe, shown.certBonus]), result, grade: view.score.grade };
}

function reportCell(j: CaseJudgment): string {
  if (j.status !== "decided" || j.caseCode === null) return j.sendReport ? "발송 · -" : "미발송";
  if (!j.sendReport) return "미발송";
  return joinParts(["발송", REPORT_TYPE_LABEL[j.caseCode] ?? ""]);
}

/** 17번 열 (Ⅲ-4 M9 점수): 직전 연도 결과가 적재돼 있으면 사번 → 이메일로 찾고(없거나 미응시면 공란),
 *  적재된 결과가 없으면 인사기본사항의 직전 연도 점수(2025년 = 인사 25년 열, S7). 25년 등급은 12번 열 */
function previousScoreCell(empNo: string, email: string, year: number, prev: PrevLookup | null, profile: Record<string, string> | undefined): string {
  if (prev) return previousResultCell(prev({ empNo, email }), formatScore).score;
  return scoreText(profile?.[`${yy(year - 1)}년점수`] ?? "");
}

/** 한 사람의 33개 칸 */
export function memberCells(m: ExportMember, year: number, options: CellOptions = {}): string[] {
  const c = m.source?.kind === "taker" ? m.source.candidate : null;
  const p = m.source?.kind === "notTaken" ? m.source.person : null;
  const profile = profileOf(m);
  const empNo = m.empNo || c?.employeeNo || p?.employeeNo || "";
  const pv = (key: string): string => clean(profile?.[key]);
  const j = judgmentForExport(m, year, options.settings);
  const code = j !== null && j.status === "decided" ? j.caseCode : null;
  // 1-2 최종 반영 점수: 결과지(reportModel.ts)와 같은 함수. C · D1 · 판정 보류는 null(기술전문성 미반영)
  const cs = j !== null ? competencyScoreOf(j) : null;
  const notes: string[] = [];

  if (m.orgAssumed) notes.push("담당 · 팀 임시 배정 (Ⅵ-4)");
  if (m.noticeAssumed) notes.push("기술분야(16개 · 27개) 임시 배정 (Ⅵ-2)");
  else if (m.fieldAssumed) notes.push("기술분야(27개) 임시 배정 (Ⅵ-2)");
  if (!j) notes.push("판정 재료 없음 (인사기본사항 「주 직무 신청여부」 열 없음)");
  else if (code === null) notes.push(`${HELD_LABEL}: ${j.holdReasons.join(", ")}`);

  const score = c ? scoreCells(c) : null;
  const attended = m.status === "응시";
  const leader = j ? j.isLeader : m.isLeader;
  // Target은 화면 · 카드 다운로드와 같은 대시보드 기준값(「관리」 탭 「대시보드 기준값」)을 이 파일의 직급 구분(판정 우선)에 건다
  const target = j ? tierTargetOf(rankTierOf(m, j) as RankTier) : m.targetGrade;
  // 32번 Target 판정 (M16): 최종 등급(M10) ≥ Target. 금년 미응시자는 판정 제외(다른 분야 응시자는 응시자 행이라 판정한다). 기본값이면 판정 targetAchieved와 같다
  const judgedGrade = m.resultGrade ?? score?.grade ?? null;
  const met = attended && judgedGrade ? meetsGrade(judgedGrade, target) : null;
  if (m.offField && m.excludedReason !== "offField") notes.push(m.status === "미응시"
    ? `다른 분야 응시(${m.offField.noticeField}): 본인 기술분야 미응시로 집계`
    : `다른 분야 응시(${m.offField.noticeField})`);
  if (m.excludedReason) notes.push(`대시보드 집계 제외: ${EXCLUDE_REASON_LABEL[m.excludedReason]}${m.excludedReason === "offField" && m.offField ? `(응시 분야 ${m.offField.noticeField})` : ""}`);

  let multiskillBonus = "";
  if (j && code && B_SERIES.has(code)) {
    multiskillBonus = cs?.multiskill ? "+1" : "0";
    if (cs?.capped) notes.push("멀티스킬 +1: 최대 5점이라 점수 그대로");
  }

  const cells = [
    empNo,
    m.name,
    m.email,
    m.dept,
    joinParts([m.division, m.team]),
    c?.rank ?? p?.rank ?? m.rank,
    rankTierOf(m, j),
    leader ? "O" : "X",
    pv("26년평가대상자"),
    pv("26년기술인증제평가대상자"),
    j?.mainField || pv("주기술분야"),
    joinParts([j?.field25 || pv("25년기술분야"), j ? (j.grade25Missing ? "" : j.grade25) : pv("25년등급")]),
    `${year}년`,
    attendText(m),
    joinParts([j?.appliedField || pv("응시분야") || c?.track || p?.track || "", pv("주직무신청여부")]),
    joinParts([m.noticeField, m.stdField]),
    previousScoreCell(empNo, m.email, year, options.prev ?? null, profile),
    score?.parts ?? "",
    score?.result ?? "",
    joinParts([m.resultScore == null ? "" : formatScore(m.resultScore), m.resultGrade ?? ""]),
    resultBasisLabel(m.resultBasis ?? null, year),
    code ?? (j ? HELD_LABEL : ""),
    j && code && j.reflectedGrade !== null ? `${j.reflectedGrade}${j.reflectedYear !== null ? ` (${yy(j.reflectedYear)}년)` : ""}` : "",
    cs ? joinParts([cs.baseLevel, String(cs.basePoints)]) : "",
    code ? MULTISKILL_LABEL[code] ?? "해당 없음" : "",
    j && (code === "B1-1" || code === "B1-2") ? joinParts([j.appliedField, j.otherFieldGrade26 ?? ""]) : "",
    multiskillBonus,
    cs ? joinParts([cs.level, String(cs.points)]) : "",
    j && code && j.pmds === "O" ? `${cs?.weightPct ?? techWeightPct(j.rankGroup)}%` : "",
    j && code ? j.pmds ?? "" : "",
    j ? reportCell(j) : "",
    joinParts([target, attended ? (met === null ? "" : met ? "양호" : "보완 필요") : ""]),
  ];
  if (j) notes.push(...j.warnings);
  return [...cells.map(clean), notes.join("; ")];
}

// ───────────── 단위 (전사 · 담당 · 팀, J89) ─────────────

/** 내려받는 단위. 그 화면의 단위 전 구성원(응시자 · 미응시자 · 집계 제외자 모두)이다 */
export type DownloadUnit =
  | { kind: "company" }
  | { kind: "division"; division: string }
  | { kind: "team"; division: string | null; team: string };

export const COMPANY_UNIT: DownloadUnit = { kind: "company" };
export const UNIT_KIND_LABEL: Readonly<Record<DownloadUnit["kind"], string>> = { company: "전사", division: "담당", team: "팀" };

/** 화면 · 필터 → 다운로드 단위. 전사 요약은 전사, 담당 대시보드는 담당을 골랐을 때, 팀 대시보드는 팀을 골랐을 때만. 그 밖의 화면은 null(버튼 없음) */
export function downloadUnitOf(screen: DashScreenKey, filter: Pick<DashFilter, "division" | "team">): DownloadUnit | null {
  if (screen === "summary") return COMPANY_UNIT;
  if (screen === "division" && filter.division) return { kind: "division", division: filter.division };
  if (screen === "team" && filter.team) return { kind: "team", division: filter.division, team: filter.team };
  return null;
}

/** 단위 이름: 「전사」 · 담당 이름 · 「담당 · 팀」(대시보드 범위 이름과 같은 모양) */
export function unitName(unit: DownloadUnit): string {
  if (unit.kind === "company") return "전사";
  if (unit.kind === "division") return unit.division;
  return unit.division ? `${unit.division} · ${unit.team}` : unit.team;
}

/** 다운로드 이력의 범위 글자. 전사는 null(이력에는 「전체」) */
export const unitScopeLabel = (unit: DownloadUnit): string | null =>
  unit.kind === "company" ? null : `${UNIT_KIND_LABEL[unit.kind]}: ${unitName(unit)}`;

/** 단위의 전 구성원. 담당 · 팀으로만 거르고 기술분야 · 층위 필터는 보지 않는다(응시자 · 미응시자 · 집계 제외자 모두) */
export function unitMembers<T extends Pick<ExportMember, "division" | "team">>(members: readonly T[], unit: DownloadUnit): T[] {
  if (unit.kind === "company") return [...members];
  if (unit.kind === "division") return members.filter((m) => m.division === unit.division);
  return members.filter((m) => m.team === unit.team && (unit.division === null || m.division === unit.division));
}

/** 상단 필터가 단위보다 좁은지(「현재 범위만」 버튼). 전사는 기술분야 · 담당 · 팀 중 하나, 담당은 팀 · 기술분야, 팀은 기술분야 */
export function narrowsUnit(filter: Pick<DashFilter, "field" | "division" | "team">, unit: DownloadUnit): boolean {
  if (unit.kind === "company") return filter.field !== null || filter.division !== null || filter.team !== null;
  if (unit.kind === "division") return filter.field !== null || filter.team !== null;
  return filter.field !== null;
}

const shownScore = (m: Pick<ExportMember, "resultScore">): number | null =>
  typeof m.resultScore === "number" && Number.isFinite(m.resultScore) ? m.resultScore : null;
const ko = (a: string, b: string) => a.localeCompare(b, "ko");

/** 파일의 행 순서: 최종 점수(20번 열 · 대시보드 명단 「최종점수」 칸과 같은 resultScore) 높은 순, 점수가 없으면 맨 뒤,
 *  같은 점수는 이름 → 사번 → 이메일 순 (명단 sortRoster와 같은 규칙). 전사 · 담당 · 팀 파일 모두 이 순서다 */
export function sortMembersForExport<T extends Pick<ExportMember, "resultScore" | "name" | "empNo" | "email">>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => byShownScoreDesc(shownScore(a), shownScore(b)) || ko(a.name, b.name) || ko(a.empNo, b.empNo) || ko(a.email, b.email));
}

/** 33개 열의 행들 (1인 1행, 최종 점수 높은 순 — sortMembersForExport) */
export function buildAllMembersRows(input: AllMembersInput): string[][] {
  const prev = input.prevYearRows ? previousResultLookup(input.prevYearRows, input.year - 1) : null;
  return sortMembersForExport(input.members).map((m) => memberCells(m, input.year, { settings: input.settings, prev }));
}

/** 파일 이름 (C174). 날짜는 내려받는 컴퓨터의 날짜. 담당 · 팀은 「_담당_이름」 · 「_팀_이름」을 넣고,
 *  「현재 범위만」은 뒤에 「_현재범위」를 붙여 단위 전체 파일과 구별한다 */
export function allMembersFileName(date: Date, scoped = false, unit: DownloadUnit = COMPANY_UNIT): string {
  const ymd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  const name = unit.kind === "company" ? "" : `_${UNIT_KIND_LABEL[unit.kind]}_${safeFileName(unit.kind === "division" ? unit.division : unit.team)}`;
  return `기술인증제_역량평가반영${name}_${ymd}${scoped ? "_현재범위" : ""}.xlsx`;
}

/** .xlsx 파일 바이트 (시트 하나, 1행 = 열 이름) */
export function allMembersXlsx(input: AllMembersInput): Uint8Array {
  const rows: XlsxCell[][] = buildAllMembersRows(input);
  return singleSheetXlsx(ALL_MEMBERS_SHEET, ALL_MEMBERS_HEADERS, rows);
}
