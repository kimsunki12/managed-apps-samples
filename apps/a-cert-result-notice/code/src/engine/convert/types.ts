// 변환기 공통 형태. 이 폴더의 모든 모듈이 같은 모양을 쓴다.
import type { Cell } from "./pyvalue.ts";

// 앱이 올린 원본 파일 하나. Python의 Path에 해당한다 (name = path.name, serverRelativePath = 폴더 위치까지 포함한 식별자).
export interface SourceFile {
  name: string;
  serverRelativePath: string;
  bytes: Uint8Array;
  /** 같은 차수에 행을 덧붙이는 결과 파일(standardNames MERGED_BASES, 예: Cloud_2차수_온라인_별도응시). rowsOf가 열 이름을 맞춰 이 파일 행 뒤에 붙인다 */
  extras?: readonly SourceFile[];
}

// Path.stem / Path.suffix (파이썬 규칙: 이름 속 마지막 점부터가 확장자, 맨 앞 점뿐이면 확장자 없음)
export function stemOf(file: { name: string }): string {
  const dot = file.name.lastIndexOf(".");
  return dot > 0 ? file.name.slice(0, dot) : file.name;
}

export function suffixOf(file: { name: string }): string {
  const dot = file.name.lastIndexOf(".");
  return dot > 0 && dot < file.name.length - 1 ? file.name.slice(dot) : "";
}

// 변환 결과 폴더(메모리). 키는 출력 폴더 기준 상대 경로(슬래시 구분), 예: "PM/01_응시자.xlsx", "변환요약.json"
export type OutputTree = Map<string, Uint8Array>;

// Python의 print(...)/stderr 출력을 모으는 곳. run_quiet가 stdout+stderr를 한 문자열로 모으는 것과 같다.
export class RunLog {
  text = "";
  print(line = ""): void {
    this.text += line + "\n";
  }
}

// ── 엑셀 읽기 API (xlsxRead.ts가 구현) ──
export interface MergedRange {
  minRow: number;
  minCol: number;
  maxRow: number;
  maxCol: number;
}

export interface Worksheet {
  title: string;
  // ws.max_row / ws.max_column (openpyxl 값 그대로)
  maxRow: number;
  maxColumn: number;
  // ws.merged_cells.ranges (읽기 전용 모드에서는 빈 배열)
  mergedRanges: MergedRange[];
  // ws.cell(row=row, column=col).value, 1부터 시작 (읽기 전용 모드에서는 쓰지 않는다)
  cellValue(row: number, col: number): Cell;
  // list(ws.iter_rows(values_only=True))
  iterRows(): Cell[][];
}

export interface Workbook {
  sheetnames: string[];
  worksheets: Worksheet[];
  sheet(name: string): Worksheet;
  close(): void;
}

// openpyxl.load_workbook 실패. kind: InvalidFileException(.xlsx 확장자 아님) | BadZipFile(zip이 아니거나 손상) | Other
export class XlsxOpenError extends Error {
  kind: "InvalidFileException" | "BadZipFile" | "Other";
  constructor(kind: "InvalidFileException" | "BadZipFile" | "Other", message: string) {
    super(message);
    this.name = "XlsxOpenError";
    this.kind = kind;
  }
}

// ── Word 읽기 API (docxRead.ts가 구현) ──
export interface DocxRow {
  // python-docx row.cells 의 각 cell.text (병합 칸은 같은 칸이 반복되어 나온다)
  cellTexts: string[];
  // cellTexts와 같은 자리마다 그 칸에 그림이 있는지 (그림만 있는 정답 칸을 알아보려고)
  cellImages: boolean[];
}
export interface DocxTable {
  rows: DocxRow[];
}
// Document(path) 실패: PackageNotFoundError | BadZipFile | KeyError
export class DocxOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocxOpenError";
  }
}

// 변환기 전역(Python 모듈 전역 YEAR, ROUND). convertSources가 변환 동안 year를 바꾸고 끝나면 되돌린다.
export const state = { year: 2026, round: 1 };
