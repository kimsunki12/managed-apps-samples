// CSV 만들기 (ⓐ 소유). 엑셀에서 한글이 깨지지 않게 BOM, 줄바꿈은 CRLF. 수식으로 읽힐 글자(= + - @ 로 시작)는 앞에 '를 붙인다.
import { resultBasisLabel, type MemberRow } from "./contract.ts";

export type CsvCell = string | number | boolean | null | undefined;

const FORMULA = /^[=+\-@\t\r]/;
function cell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : typeof value === "boolean" ? (value ? "Y" : "N") : value;
  if (typeof value === "string" && FORMULA.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 머리글 + 행 → CSV 글자(BOM 포함) */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

export interface CsvColumn {
  label: string;
  value: (row: MemberRow) => CsvCell;
}

/** 비고: 임시 처리 · 다른 분야 응시 · 직전 연도 결과 */
export function rowNote(r: MemberRow): string {
  return [
    r.fieldAssumed ? "인사 기술분야 빈칸(응시 분야로 셈)" : "",
    r.offField ? `다른 분야(${r.offField.stdField}) 응시 — 대시보드 미반영` : "",
    r.orgAssumed ? "조직 임시 배정" : "",
  ].filter(Boolean).join(" · ");
}
const yy = (year: number) => String(((year % 100) + 100) % 100).padStart(2, "0");

/** 명단 팝업 · 화면 CSV 저장의 기본 열 (A51.3: 이름 · 사번 · 담당 · 팀 · 기술분야 · 직급 · 응시 · 점수 · 등급 · Target · 가점 + M10 금년 · 직전 · 최종 · 결정 기준) */
export const ROSTER_COLUMNS: readonly CsvColumn[] = [
  { label: "연도", value: (r) => r.year },
  { label: "이름", value: (r) => r.name },
  { label: "사번", value: (r) => r.empNo },
  { label: "담당", value: (r) => r.division },
  { label: "팀", value: (r) => r.team },
  { label: "기술분야(16개)", value: (r) => r.noticeField },
  { label: "기술분야(27개)", value: (r) => r.stdField },
  { label: "직급", value: (r) => r.rankTier },
  { label: "리더", value: (r) => (r.isLeader ? "Y" : "") },
  { label: "응시 상태", value: (r) => r.status },
  { label: "금년 점수", value: (r) => r.curScore },
  { label: "금년 등급", value: (r) => r.curGrade ?? "" },
  { label: "직전 연도 점수", value: (r) => r.prevScore },
  { label: "직전 연도 등급", value: (r) => r.prevGrade ?? "" },
  { label: "최종점수", value: (r) => r.resultScore },
  { label: "최종등급", value: (r) => r.resultGrade ?? "" },
  { label: "최종 결정 기준", value: (r) => resultBasisLabel(r.resultBasis, r.year) },
  { label: "직급 Target", value: (r) => r.targetGrade },
  { label: "Target 판정", value: (r) => (r.targetMet === null ? "" : r.targetMet ? "양호" : "보완 필요") },
  { label: "가점", value: (r) => r.bonus || "" },
  { label: "비고", value: rowNote },
];

/** 카드 [데이터 다운로드](D60)의 명단 열: 구분은 cardMembersCsv가 앞에 붙인다. 연도 라벨은 기준 연도에서 만든다(2026 → 25년 · 26년) */
export function cardMemberColumns(year: number): CsvColumn[] {
  const cur = `${yy(year)}년`, prev = `${yy(year - 1)}년`;
  return [
    { label: "사번", value: (r) => r.empNo },
    { label: "이름", value: (r) => r.name },
    { label: "담당", value: (r) => r.division },
    { label: "팀", value: (r) => r.team },
    { label: "직급", value: (r) => r.rankTier },
    { label: "기술분야(16개)", value: (r) => r.noticeField },
    { label: "기술분야(27개)", value: (r) => r.stdField },
    { label: `${cur} 응시 상태`, value: (r) => r.status },
    { label: `${prev} 점수`, value: (r) => r.prevScore },
    { label: `${prev} 등급`, value: (r) => r.prevGrade ?? "" },
    { label: `${cur} 점수`, value: (r) => r.curScore },
    { label: `${cur} 등급`, value: (r) => r.curGrade ?? "" },
    { label: "최종 점수", value: (r) => r.resultScore },
    { label: "최종 등급", value: (r) => r.resultGrade ?? "" },
    { label: "최종 결정 기준", value: (r) => resultBasisLabel(r.resultBasis, r.year) },
    { label: "비고", value: rowNote },
  ];
}
/** 2026년 기준 카드 명단 열. 다른 연도는 cardMemberColumns(year) */
export const CARD_MEMBER_COLUMNS: readonly CsvColumn[] = cardMemberColumns(2026);

/** 카드 다운로드 한 묶음: 구분 이름(예: 「SW · 응시」) + 그 묶음의 행(화면 집계와 같은 행) */
export interface CardMemberGroup {
  label: string;
  rows: readonly MemberRow[];
}
/** 카드 [데이터 다운로드] CSV: 구분 + cardMemberColumns. 연도는 year → 첫 행의 연도 → 2026 순으로 정한다 */
export function cardMembersCsv(groups: readonly CardMemberGroup[], year?: number, columns?: readonly CsvColumn[]): string {
  const y = year ?? groups.find((g) => g.rows.length)?.rows[0].year ?? 2026;
  const cols = columns ?? cardMemberColumns(y);
  return toCsv(["구분", ...cols.map((c) => c.label)], groups.flatMap((g) => g.rows.map((r) => [g.label, ...cols.map((c) => c.value(r))])));
}

export const rowsCsv = (rows: readonly MemberRow[], columns: readonly CsvColumn[] = ROSTER_COLUMNS): string =>
  toCsv(columns.map((c) => c.label), rows.map((r) => columns.map((c) => c.value(r))));

/** 첫 줄이 머리글인 표 → CSV 글자 */
export const tableCsv = (table: readonly (readonly CsvCell[])[]): string =>
  toCsv((table[0] ?? []).map((v) => (v === null || v === undefined ? "" : String(v))), table.slice(1));

/** 파일 이름에 쓸 수 없는 글자를 _로 */
export const safeFileName = (name: string): string => name.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, "_");

/** 카드 [데이터 다운로드] 내용(D60: 현재 필터 범위, 화면 집계와 같은 행). groups = 구분별 명단, rows = 한 묶음 명단(columns 생략 시 카드 명단 열), table = 첫 줄이 머리글인 표 */
export type CardDownload =
  | { fileName: string; groups: readonly CardMemberGroup[]; year?: number }
  | { fileName: string; rows: readonly MemberRow[]; columns?: readonly CsvColumn[]; label?: string; year?: number }
  | { fileName: string; table: () => readonly (readonly CsvCell[])[] };
/** 카드 다운로드 → CSV 글자 */
export function cardDownloadCsv(download: CardDownload): string {
  if ("table" in download) return tableCsv(download.table());
  if ("groups" in download) return cardMembersCsv(download.groups, download.year);
  if (download.columns) return rowsCsv(download.rows, download.columns);
  return cardMembersCsv([{ label: download.label ?? "전체", rows: download.rows }], download.year);
}