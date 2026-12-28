// core_skill_definitions.py 전체를 옮긴 것: 기술분야별 핵심스킬 정의 xlsx → 카탈로그. 메시지 문구는 원본과 글자까지 같다.
import { PY_WS_CLASS, PyFloat, pyStr, pyStrip } from "./pyvalue.ts";
import type { Cell } from "./pyvalue.ts";
import { CoreSkillDefinitionError } from "./errors.ts";
import { XlsxOpenError } from "./types.ts";
import type { MergedRange, SourceFile, Workbook, Worksheet } from "./types.ts";
import { loadWorkbook } from "./xlsxRead.ts";
import { encryptedOfficeProblem } from "../../domain/encryptedOffice.ts";

export { CoreSkillDefinitionError };

// ── 상수 (core_skill_definitions.py:78) ──
export const SCHEMA_VERSION = "contoso-core-skills-v1";
export const OVERVIEW_SHEET = "개요";
export const DETAIL_SHEET = "기술분야별 핵심스킬 정의";
export const FIELD_COUNT = 16;
export const LABEL_MAX_CHARS = 10;

// 정의 분야(개요 시트의 표준명, 개요 시트 순서) → 상세 시트에서 쓰는 구명칭. 표준명 자체도 허용한다. (Python dict의 삽입 순서를 쓰므로 Map)
export const FIELD_ALIASES: Map<string, readonly string[]> = new Map([
  ["DS", ["Data Science"]],
  ["DE", ["Data Engineer"]],
  ["SW(SE)", ["SW-SE"]],
  ["SW(BA)", ["SW-BA"]],
  ["QA", []],
  ["TA", []],
  ["AA", []],
  ["PM", []],
  ["Infra", []],
  ["Security", []],
  ["AI", []],
  ["Cloud", []],
  ["ERP", []],
  ["N/W", ["Network"]],
  ["DB", ["DB Architect"]],
  ["DA", ["Data Architect"]],
]);
export const DEFINITION_FIELDS: readonly string[] = [...FIELD_ALIASES.keys()];

// 앱의 표준 분야명 27개 → [표준명, 정의 분야, 택1 옵션 이름]. 옵션 이름은 name_key 비교이며, 옵션 이름 중 " (" 앞부분과 같아도 일치로 본다.
export const STANDARD_FIELDS: readonly (readonly [string, string, string | null])[] = [
  ["SW(WEB)", "SW(SE)", "웹 기반 개발자(SQL)"],
  ["SW(APP)", "SW(SE)", "앱기반 개발자"],
  ["SW(BA)", "SW(BA)", null],
  ["PM", "PM", null],
  ["ERP(FI)", "ERP", "FI"],
  ["ERP(CO)", "ERP", "CO"],
  ["ERP(MM)", "ERP", "MM"],
  ["ERP(SD)", "ERP", "SD"],
  ["ERP(PP)", "ERP", "PP"],
  ["Security(네트워크/클라우드)", "Security", "네트워크 / 클라우드"],
  ["Security(보안진단/침투테스트)", "Security", "보안진단 / 침투테스트"],
  ["Security(PC/서버/내부정보)", "Security", "PC / 서버 / 내부정보"],
  ["Security(개인정보/컴플라이언스)", "Security", "개인정보 / 컴플라이언스"],
  ["QA", "QA", null],
  ["TA", "TA", null],
  ["AA", "AA", null],
  ["DBA(Oracle)", "DB", "DBㆍ오라클"],
  ["DBA(MSSQL)", "DB", "DBㆍMSSQL"],
  ["DA", "DA", null],
  ["AI(언어)", "AI", "언어 AI엔지니어링"],
  ["AI(비전)", "AI", "비전 AI엔지니어링"],
  ["AI(MLOps)", "AI", "MLOps 엔지니어링"],
  ["DS", "DS", null],
  ["DE", "DE", null],
  ["Infra", "Infra", null],
  ["Cloud", "Cloud", null],
  ["N/W", "N/W", null],
];

export const COMPONENT_SOURCES: readonly string[] = ["bullet", "plain", "subtitle", "skill", "option"];
// 구성요소표시명은 J113에 더한 열이다. 예전 운영 기준표(열 없음)는 표시명 없이 읽는다
export const FLAT_COLUMNS = [
  "기술분야", "핵심스킬", "선택구분", "선택묶음", "구성요소", "구성요소부연", "세부설명", "구성요소출처", "원본행", "구성요소표시명",
] as const;
export const FLAT_OPTIONAL_COLUMNS: readonly string[] = ["구성요소표시명"];

// J113(Contoso 12/2 메일 1번): 이 분야들은 2026년 회차에 Word 출제영역을 보지 않고 문항별 핵심스킬 매핑 파일로 핵심스킬을 정한다.
// 매핑 C열 값은 정의 파일의 구성요소 표시명(①) 또는 핵심스킬명(②)이다. 다른 분야 · 다른 연도는 예전 규칙 그대로다
export const MAPPING_SKILL_FIELDS: readonly string[] = ["PM", "SW(BA)", "DA", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"];
export const MAPPING_SKILL_YEARS: readonly number[] = [2026];

// ── 카탈로그 구조 (키 순서는 Python dict와 같다) ──
export interface Component {
  name: string;
  note: string;
  description: string;
  source: string;
  row: number | null;
  /** 구성요소(C열) 칸의 표시명(J113). '-' · 택1 옵션 행은 "" */
  label: string;
}
export interface Skill {
  name: string;
  optional: boolean;
  group: string | null;
  components: Component[];
}
export interface Choice {
  kind: "skill" | "row";
  group: string | null;
  options: string[];
}
export interface DefinitionField {
  field: string;
  skills: Skill[];
  choice: Choice | null;
}
export interface StandardEntry {
  standard: string;
  field: string;
  option: string | null;
}
export interface OverviewEntry {
  field: string;
  detailField: string;
  declared: string;
  total: number;
  common: number;
  special: number;
  optionCount: number;
  skills: string[];
}
export interface CatalogWarning {
  code: string;
  message: string;
}
export interface Catalog {
  schemaVersion: string;
  source: string;
  fields: DefinitionField[];
  standardFields: StandardEntry[];
  overview: OverviewEntry[];
  warnings: CatalogWarning[];
}
export type FlatRow = Record<(typeof FLAT_COLUMNS)[number], string | number | null>;

const KIND_TO_FLAT: Record<string, string> = { "": "", skill: "스킬", row: "행" };
const FLAT_TO_KIND = new Map<string, "skill" | "row" | null>([["", null], ["스킬", "skill"], ["행", "row"]]);

// ── 파이썬 동작 도우미 ──
const WS = PY_WS_CLASS;

// int(str): 유니코드 십진 숫자도 받는다 (정규식 \d가 유니코드 Nd에 일치하므로)
function pyInt(digits: string): number {
  let out = "";
  for (const ch of digits) {
    const code = ch.codePointAt(0) as number;
    if (code < 128) {
      out += ch;
      continue;
    }
    let start = code;
    while (/^\p{Nd}$/u.test(String.fromCodePoint(start - 1))) start--;
    out += String((code - start) % 10);
  }
  return Number(out);
}

// get_column_letter
function getColumnLetter(col: number): string {
  let letters = "";
  let n = col;
  while (n > 0) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

// repr(str)
export function pyReprStr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (ch === quote || ch === "\\") out += "\\" + ch;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += "\\x" + code.toString(16).padStart(2, "0");
    else if (code < 0x7f) out += ch;
    else if (/^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u.test(ch)) {
      if (code <= 0xff) out += "\\x" + code.toString(16).padStart(2, "0");
      else if (code <= 0xffff) out += "\\u" + code.toString(16).padStart(4, "0");
      else out += "\\U" + code.toString(16).padStart(8, "0");
    } else out += ch;
  }
  return out + quote;
}

// f"{items or '-'}" — 비어 있지 않은 문자열 목록은 Python 리스트 repr, 비면 '-'
function listOrDash(items: string[]): string {
  return items.length ? "[" + items.map(pyReprStr).join(", ") + "]" : "-";
}

// ── 정규화 (core_skill_definitions.py:120) ──
const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g;
const SPACES = new RegExp(`[${WS}]+`, "gu");
// ①~⑳·⑴~⒇·⒈~⒛·㉑~㊿ 등 원문자와 "1." "2)" 같은 순번 접두("1.5" 같은 소수는 제외)
const NUMBER_PREFIX = new RegExp(
  `^(?:[\\u2460-\\u249b\\u24eb-\\u24f4\\u2776-\\u2793\\u3251-\\u325f\\u32b1-\\u32bf]|\\p{Nd}{1,2}[.)](?!\\p{Nd}))[${WS}]*`,
  "u",
);
const MIDDLE_DOTS = /[ㆍ·・•‧∙\u119e]/gu;

// _text
function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof PyFloat && Number.isInteger(value.value)) return BigInt(value.value).toString();
  return pyStr(value);
}

function collapse(value: string): string {
  return pyStrip(value.replace(ZERO_WIDTH, "").replace(SPACES, " "));
}

function squash(value: string): string {
  return value.replace(ZERO_WIDTH, "").replace(SPACES, "");
}

function isBlank(value: unknown): boolean {
  return squash(text(value)) === "";
}

function toHalfwidth(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (code === 0x3000) out += " ";
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCodePoint(code - 0xfee0);
    else out += ch;
  }
  return out;
}

// 표시용 이름 정리(공백·줄바꿈·전각·순번 접두)
export function cleanName(value: unknown): string {
  const cleaned = collapse(toHalfwidth(text(value)));
  return pyStrip(cleaned.replace(NUMBER_PREFIX, ""));
}

// Python str.casefold()의 전체 케이스폴딩 중 글자 하나씩 toLowerCase()한 결과와 다른 글자(코드포인트:결과 코드포인트들).
// toLowerCase()는 문맥을 보고 끝 시그마를 ς로 바꾸고 체로키 대문자를 소문자로 바꾸므로, 글자 단위로 처리하고 이 표로 보정한다.
const CASEFOLD_EXCEPTIONS: ReadonlyMap<number, string> = new Map(
  ("b5:3bc df:73.73 149:2bc.6e 17f:73 1f0:6a.30c 345:3b9 390:3b9.308.301 3b0:3c5.308.301 3c2:3c3 3d0:3b2 3d1:3b8 3d5:3c6 3d6:3c0 " +
    "3f0:3ba 3f1:3c1 3f5:3b5 587:565.582 1c80:432 1c81:434 1c82:43e 1c83:441 1c84:442 1c85:442 1c86:44a 1c87:463 1c88:a64b " +
    "1e96:68.331 1e97:74.308 1e98:77.30a 1e99:79.30a 1e9a:61.2be 1e9b:1e61 1e9e:73.73 1f50:3c5.313 1f52:3c5.313.300 " +
    "1f54:3c5.313.301 1f56:3c5.313.342 1f80:1f00.3b9 1f81:1f01.3b9 1f82:1f02.3b9 1f83:1f03.3b9 1f84:1f04.3b9 1f85:1f05.3b9 " +
    "1f86:1f06.3b9 1f87:1f07.3b9 1f88:1f00.3b9 1f89:1f01.3b9 1f8a:1f02.3b9 1f8b:1f03.3b9 1f8c:1f04.3b9 1f8d:1f05.3b9 " +
    "1f8e:1f06.3b9 1f8f:1f07.3b9 1f90:1f20.3b9 1f91:1f21.3b9 1f92:1f22.3b9 1f93:1f23.3b9 1f94:1f24.3b9 1f95:1f25.3b9 " +
    "1f96:1f26.3b9 1f97:1f27.3b9 1f98:1f20.3b9 1f99:1f21.3b9 1f9a:1f22.3b9 1f9b:1f23.3b9 1f9c:1f24.3b9 1f9d:1f25.3b9 " +
    "1f9e:1f26.3b9 1f9f:1f27.3b9 1fa0:1f60.3b9 1fa1:1f61.3b9 1fa2:1f62.3b9 1fa3:1f63.3b9 1fa4:1f64.3b9 1fa5:1f65.3b9 " +
    "1fa6:1f66.3b9 1fa7:1f67.3b9 1fa8:1f60.3b9 1fa9:1f61.3b9 1faa:1f62.3b9 1fab:1f63.3b9 1fac:1f64.3b9 1fad:1f65.3b9 " +
    "1fae:1f66.3b9 1faf:1f67.3b9 1fb2:1f70.3b9 1fb3:3b1.3b9 1fb4:3ac.3b9 1fb6:3b1.342 1fb7:3b1.342.3b9 1fbc:3b1.3b9 1fbe:3b9 " +
    "1fc2:1f74.3b9 1fc3:3b7.3b9 1fc4:3ae.3b9 1fc6:3b7.342 1fc7:3b7.342.3b9 1fcc:3b7.3b9 1fd2:3b9.308.300 1fd3:3b9.308.301 " +
    "1fd6:3b9.342 1fd7:3b9.308.342 1fe2:3c5.308.300 1fe3:3c5.308.301 1fe4:3c1.313 1fe6:3c5.342 1fe7:3c5.308.342 1ff2:1f7c.3b9 " +
    "1ff3:3c9.3b9 1ff4:3ce.3b9 1ff6:3c9.342 1ff7:3c9.342.3b9 1ffc:3c9.3b9 fb00:66.66 fb01:66.69 fb02:66.6c fb03:66.66.69 " +
    "fb04:66.66.6c fb05:73.74 fb06:73.74 fb13:574.576 fb14:574.565 fb15:574.56b fb16:57e.576 fb17:574.56d")
    .split(" ")
    .map((entry): [number, string] => {
      const [from, to] = entry.split(":");
      return [parseInt(from, 16), String.fromCodePoint(...to.split(".").map((hex) => parseInt(hex, 16)))];
    }),
);

function casefoldChar(ch: string): string {
  const code = ch.codePointAt(0) as number;
  const mapped = CASEFOLD_EXCEPTIONS.get(code);
  if (mapped !== undefined) return mapped;
  // 체로키는 대문자로 접는다(U+13A0~13F5는 그대로, 소문자 U+AB70~ABBF·U+13F8~13FD는 대문자로)
  if (code >= 0x13a0 && code <= 0x13f5) return ch;
  if (code >= 0xab70 && code <= 0xabbf) return String.fromCodePoint(code - 0xab70 + 0x13a0);
  if (code >= 0x13f8 && code <= 0x13fd) return String.fromCodePoint(code - 8);
  return ch.toLowerCase();
}

export function pyCasefold(value: string): string {
  let out = "";
  for (const ch of value) out += casefoldChar(ch);
  return out;
}

// 서로 다른 표기가 같은 이름인지 비교하는 키(공백 제거·NFKC·소문자). 표시에는 쓰지 않는다.
export function nameKey(value: unknown): string {
  return pyCasefold(squash(cleanName(value).normalize("NFKC")));
}

function optionKey(value: unknown): string {
  return nameKey(value).replace(MIDDLE_DOTS, "");
}

// 10자 규칙의 글자 수: 공백을 뺀 전체 글자 수(괄호·괄호 안 포함). Python len()처럼 코드포인트로 센다.
export function labelLength(name: unknown): number {
  return [...squash(cleanName(name))].length;
}

// 방사 차트 축 라벨로 쓰는 부분(공백+여는 괄호 앞)
export function chartLabel(name: unknown): string {
  return cleanName(name).split(" (")[0];
}

function cellLines(value: string): string[] {
  const normalized = value.replace(ZERO_WIDTH, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines: string[] = [];
  for (const raw of normalized.split("\n")) {
    const line = pyStrip(raw.replace(SPACES, " "));
    if (line) lines.push(line);
  }
  return lines;
}

function cleanDescription(value: string): string {
  return cellLines(value).join("\n");
}

const FIELD_BY_KEY = new Map<string, string>();
for (const [field, aliases] of FIELD_ALIASES) {
  for (const alias of [field, ...aliases]) FIELD_BY_KEY.set(nameKey(alias), field);
}

function canonicalField(value: unknown): string | null {
  return FIELD_BY_KEY.get(nameKey(value)) ?? null;
}

// ── 시트 접근 (core_skill_definitions.py:218) ──
const SPAN_STRIDE = 20000;

class Sheet {
  ws: Worksheet;
  title: string;
  spans = new Map<number, MergedRange>();

  constructor(worksheet: Worksheet) {
    this.ws = worksheet;
    this.title = worksheet.title;
    for (const span of worksheet.mergedRanges) {
      for (let row = span.minRow; row <= span.maxRow; row++) {
        for (let col = span.minCol; col <= span.maxCol; col++) this.spans.set(row * SPAN_STRIDE + col, span);
      }
    }
  }

  span(row: number, col: number): MergedRange | undefined {
    return this.spans.get(row * SPAN_STRIDE + col);
  }

  // 병합 아래 칸은 None인 셀 자체의 값
  raw(row: number, col: number): Cell {
    return this.ws.cellValue(row, col);
  }

  // 병합 영역이면 맨 위 칸의 값
  value(row: number, col: number): Cell {
    const span = this.span(row, col);
    if (span !== undefined) return this.ws.cellValue(span.minRow, span.minCol);
    return this.raw(row, col);
  }

  isTop(row: number, col: number): boolean {
    const span = this.span(row, col);
    return span === undefined || span.minRow === row;
  }

  where(row: number, col: number | null = null): string {
    if (col === null) return `시트 「${this.title}」 ${row}행`;
    return `시트 「${this.title}」 ${row}행 ${getColumnLetter(col)}열`;
  }

  rangeText(col: number, rows: number[]): string {
    const letter = getColumnLetter(col);
    const parts = rowRanges(rows).map(([first, last]) => (first === last ? `${letter}${first}` : `${letter}${first}:${letter}${last}`));
    return `시트 「${this.title}」 ` + parts.join(", ");
  }
}

function rowRanges(rows: number[]): [number, number][] {
  const ranges: [number, number][] = [];
  let start: number | null = null;
  let prev = 0;
  for (const row of [...rows].sort((a, b) => a - b)) {
    if (start === null) {
      start = prev = row;
    } else if (row === prev + 1) {
      prev = row;
    } else {
      ranges.push([start, prev]);
      start = prev = row;
    }
  }
  if (start !== null) ranges.push([start, prev]);
  return ranges;
}

function openSheet(workbook: Workbook, title: string): Sheet {
  for (const name of workbook.sheetnames) {
    if (pyStrip(name) === title) return new Sheet(workbook.sheet(name));
  }
  throw new CoreSkillDefinitionError(
    "SHEET_MISSING",
    `시트 「${title}」이(가) 없습니다. 파일에 있는 시트: ${workbook.sheetnames.join(", ") || "(없음)"}`,
  );
}

function lastDataRow(sheet: Sheet, firstRow: number, cols: number[]): number {
  for (let row = sheet.ws.maxRow; row >= firstRow; row--) {
    if (cols.some((col) => !isBlank(sheet.raw(row, col)))) return row;
  }
  return firstRow - 1;
}

function warn(warnings: CatalogWarning[], code: string, message: string): void {
  warnings.push({ code, message });
}

function fail(code: string, detail: string): never {
  throw new CoreSkillDefinitionError(code, detail);
}

// ── 개요 시트 (core_skill_definitions.py:316) ──
const COUNT_RE = /^(\p{Nd}+)(?:\((\p{Nd}+)\+특화영역(\p{Nd}+)\))?$/u;
const OPTION_COUNT_RE = /(\p{Nd}+)가지/u;

interface OverviewRow {
  row: number;
  name: string;
  option: number | null;
}
interface OverviewRecord {
  field: string;
  rawName: string;
  declared: string;
  total: number;
  common: number;
  special: number;
  rows: OverviewRow[];
  firstRow: number;
  gaps: number[];
  optionCount: number;
}

function readOverview(sheet: Sheet, warnings: CatalogWarning[]): OverviewRecord[] {
  const ws = sheet.ws;
  let headerRow: number | null = null;
  for (let row = 1; row <= Math.min(ws.maxRow, 40); row++) {
    if (squash(text(sheet.value(row, 3))).includes("핵심스킬개수")) {
      headerRow = row;
      break;
    }
  }
  if (headerRow === null) {
    fail("HEADER_MISMATCH", `시트 「${sheet.title}」: C열 '핵심스킬 개수' 머리글 행을 찾지 못했습니다. 시트 구성이 바뀌었는지 확인하세요.`);
  }
  const header = headerRow as number;
  const match = /(\p{Nd}+)개기술분야/u.exec(squash(text(sheet.value(header, 2))));
  if (!match || !squash(text(sheet.value(header, 4))).includes("핵심스킬명")) {
    fail(
      "HEADER_MISMATCH",
      `${sheet.where(header)}: 머리글이 예상과 다릅니다. B열 'N개 기술분야', C열 '핵심스킬 개수', D열 '표준 핵심스킬명'이어야 합니다.`,
    );
  }
  const declaredFields = pyInt((match as RegExpExecArray)[1]);
  if (declaredFields !== FIELD_COUNT) {
    fail(
      "FIELD_COUNT",
      `${sheet.where(header, 2)}: 기술분야가 ${declaredFields}개로 적혀 있습니다. 이 로더는 ${FIELD_COUNT}개 분야 기준이라 ` +
        "FIELD_ALIASES·STANDARD_FIELDS 표를 함께 고쳐야 합니다.",
    );
  }

  const records: OverviewRecord[] = [];
  let current: OverviewRecord | null = null;
  let started = false;
  for (let row = header + 1; row <= ws.maxRow; row++) {
    if ([2, 3, 4, 5].every((col) => isBlank(sheet.raw(row, col)))) {
      if (started) break;
      continue;
    }
    started = true;
    const fieldText = cleanName(sheet.value(row, 2));
    if (fieldText && sheet.isTop(row, 2)) {
      const canonical = canonicalField(fieldText);
      if (canonical === null) {
        fail("FIELD_UNKNOWN", `${sheet.where(row, 2)}: 알 수 없는 기술분야 「${fieldText}」입니다. 알려진 분야: ${DEFINITION_FIELDS.join(", ")}`);
      }
      if (records.some((record) => record.field === canonical)) {
        fail("FIELD_DUPLICATE", `${sheet.where(row, 2)}: 기술분야 「${canonical}」가 떨어진 위치에 다시 나옵니다.`);
      }
      const declared = collapse(text(sheet.value(row, 3)));
      const count = COUNT_RE.exec(squash(declared));
      if (!count) {
        fail("COUNT_FORMAT", `${sheet.where(row, 3)}: 핵심스킬 개수 「${declared}」를 읽을 수 없습니다(예: 4 또는 5 (4 +특화영역1)).`);
      }
      const parts = count as RegExpExecArray;
      const total = pyInt(parts[1]);
      const common = parts[2] !== undefined ? pyInt(parts[2]) : total;
      const special = parts[3] !== undefined ? pyInt(parts[3]) : 0;
      if (parts[2] !== undefined && total !== common + special) {
        fail("COUNT_FORMAT", `${sheet.where(row, 3)}: 개수 표기 「${declared}」의 합이 맞지 않습니다(${common} + ${special} ≠ ${total}).`);
      }
      current = {
        field: canonical as string, rawName: fieldText, declared, total, common, special, rows: [], firstRow: row, gaps: [],
        optionCount: 0,
      };
      records.push(current);
    } else if (current === null) {
      fail("FIELD_BLANK", `${sheet.where(row, 2)}: 첫 데이터 행의 기술분야가 비어 있습니다.`);
    } else if (!fieldText) {
      current.gaps.push(row);
    }

    const name = cleanName(sheet.raw(row, 4));
    if (!name) fail("SKILL_BLANK", `${sheet.where(row, 4)}: 표준 핵심스킬명이 비어 있습니다.`);
    let mark: number | null = null;
    const markText = squash(text(sheet.value(row, 5)));
    if (markText && (markText.includes("택1") || markText.includes("택일"))) {
      const found = OPTION_COUNT_RE.exec(markText);
      if (!found) fail("OPTION_MARK", `${sheet.where(row, 5)}: 택1 표시에서 옵션 수('N가지')를 읽을 수 없습니다.`);
      mark = pyInt((found as RegExpExecArray)[1]);
    }
    (current as OverviewRecord).rows.push({ row, name, option: mark });
  }

  if (records.length !== declaredFields) {
    fail(
      "FIELD_COUNT",
      `시트 「${sheet.title}」: 머리글에는 기술분야 ${declaredFields}개로 적혀 있으나 실제로는 ${records.length}개를 읽었습니다.`,
    );
  }
  for (const record of records) {
    if (record.gaps.length) {
      warn(
        warnings, "MERGE_MISSING",
        `${sheet.rangeText(2, record.gaps)}: 병합되지 않은 빈 칸이라 분야 「${record.field}」의 이어진 행으로 읽었습니다.`,
      );
    }
    checkOverviewCounts(sheet, record);
  }
  return records;
}

function checkOverviewCounts(sheet: Sheet, record: OverviewRecord): void {
  const first = record.rows[0].row;
  const last = record.rows[record.rows.length - 1].row;
  const marks = record.rows.map((item) => item.option).filter((option): option is number => option !== null);
  const optionCount = marks.length;
  if (marks.length && !marks.every((mark) => mark === optionCount)) {
    const distinct = [...new Set(marks)].sort((a, b) => a - b);
    fail(
      "OPTION_COUNT",
      `${sheet.where(first)}~${last}행 분야 「${record.field}」: 택1 표시의 옵션 수(${distinct.join(", ")}가지)와 ` +
        `표시된 행 수(${optionCount}개)가 다릅니다.`,
    );
  }
  let expected: number;
  let expectedText: string;
  if (optionCount) {
    if (record.special !== 1) {
      fail(
        "COUNT_FORMAT",
        `${sheet.where(first, 3)}: 분야 「${record.field}」의 특화영역이 ${record.special}개로 적혀 있습니다. 택1 분야는 특화영역 1개(예: 5 (4 +특화영역1))만 지원합니다.`,
      );
    }
    expected = record.common + optionCount;
    expectedText = `공통 ${record.common}개 + 택1 옵션 ${optionCount}개 = ${expected}개`;
  } else {
    if (record.special !== 0) {
      fail("COUNT_FORMAT", `${sheet.where(first, 3)}: 분야 「${record.field}」에는 택1 표시가 없는데 개수에 특화영역이 적혀 있습니다.`);
    }
    expected = record.total;
    expectedText = `${expected}개`;
  }
  if (record.rows.length !== expected) {
    fail(
      "COUNT_MISMATCH",
      `${sheet.where(first)}~${last}행 분야 「${record.field}」: 스킬명 ${record.rows.length}개가 개수 표기 「${record.declared}」` +
        `(${expectedText})와 맞지 않습니다.`,
    );
  }
  record.optionCount = optionCount;
}

// ── 상세 시트 (core_skill_definitions.py:428) ──
const DASH_ONLY = /^[-–—−－‐‑‒―ㅡ]+$/u;
const BULLET = new RegExp(`^[ㆍ·•・●○▪◦‧∙][${WS}]*`, "u");
const NOTE_COLON = new RegExp(`^[:：][${WS}]*`, "u");
const NOTE_DASH = new RegExp(`^[-–—][${WS}]*[^${WS}]`, "u");
const SUBTITLE = new RegExp(`^(?<title>[^:：]{1,30}?)[${WS}]*[:：][${WS}]*(?<body>.*)$`, "u");

interface DetailRow {
  row: number;
  c: string;
  d: string;
  marked: boolean;
}
interface Block {
  name: string;
  key: string;
  firstRow: number;
  rows: DetailRow[];
  gaps: number[];
  repeats: number[];
}
interface DetailRecord {
  field: string;
  detailName: string;
  firstRow: number;
  blocks: Block[];
  gaps: number[];
}

function readDetail(sheet: Sheet): Map<string, DetailRecord> {
  const heads = [1, 2, 3, 4].map((col) => squash(text(sheet.raw(1, col))));
  if (!(heads[0] === "기술분야" && heads[1] === "핵심스킬" && heads[2].includes("구성요소") && heads[3].includes("세부설명"))) {
    fail(
      "HEADER_MISMATCH",
      `${sheet.where(1)}: 머리글이 예상과 다릅니다. A~D열은 기술분야 / 핵심스킬 / 핵심스킬 구성요소 / 세부 설명이어야 하는데 ` +
        `「${[1, 2, 3, 4].map((col) => collapse(text(sheet.raw(1, col)))).join(" / ")}」로 되어 있습니다.`,
    );
  }
  const lastRow = lastDataRow(sheet, 2, [1, 2, 3, 4, 5]);
  if (lastRow < 2) fail("DETAIL_EMPTY", `시트 「${sheet.title}」에 데이터 행이 없습니다.`);

  const records = new Map<string, DetailRecord>();
  let current: DetailRecord | null = null;
  let block: Block | null = null;
  for (let row = 2; row <= lastRow; row++) {
    if ([1, 2, 3, 4, 5].every((col) => isBlank(sheet.raw(row, col)))) {
      fail("ROW_BLANK", `${sheet.where(row)}: 표 중간에 빈 행이 있습니다.`);
    }
    for (const col of [3, 4]) {
      const span = sheet.span(row, col);
      if (span !== undefined && span.minRow !== span.maxRow) {
        fail("MERGE_UNSUPPORTED", `${sheet.where(row, col)}: C·D열을 여러 행에 병합한 셀은 읽을 수 없습니다. 행마다 나누어 적어 주세요.`);
      }
    }

    const fieldText = cleanName(sheet.value(row, 1));
    if (fieldText && sheet.isTop(row, 1)) {
      const canonical = canonicalField(fieldText);
      if (canonical === null) {
        fail("FIELD_UNKNOWN", `${sheet.where(row, 1)}: 알 수 없는 기술분야 「${fieldText}」입니다. 알려진 분야: ${DEFINITION_FIELDS.join(", ")}`);
      }
      if (current !== null && canonical === current.field) {
        current.gaps.push(row);
      } else {
        if (records.has(canonical as string)) {
          fail("FIELD_DUPLICATE", `${sheet.where(row, 1)}: 기술분야 「${canonical}」가 떨어진 위치에 다시 나옵니다.`);
        }
        current = { field: canonical as string, detailName: fieldText, firstRow: row, blocks: [], gaps: [] };
        records.set(canonical as string, current);
        block = null;
      }
    } else if (current === null) {
      fail("FIELD_BLANK", `${sheet.where(row, 1)}: 첫 데이터 행의 기술분야가 비어 있습니다.`);
    } else if (!fieldText) {
      current.gaps.push(row);
    }
    const detail = current as DetailRecord;

    const skillText = cleanName(sheet.value(row, 2));
    if (skillText && sheet.isTop(row, 2)) {
      const key = nameKey(skillText);
      if (block !== null && block.key === key) {
        block.repeats.push(row);
      } else {
        if (detail.blocks.some((other) => other.key === key)) {
          fail("SKILL_DUPLICATE", `${sheet.where(row, 2)}: 분야 「${detail.field}」에 핵심스킬 「${skillText}」가 떨어진 위치에 다시 나옵니다.`);
        }
        block = { name: skillText, key, firstRow: row, rows: [], gaps: [], repeats: [] };
        detail.blocks.push(block);
      }
    } else if (block === null) {
      fail("SKILL_BLANK", `${sheet.where(row, 2)}: 분야 「${detail.field}」의 첫 행에 핵심스킬이 비어 있습니다.`);
    } else if (!skillText) {
      block.gaps.push(row);
    }

    const markText = squash(text(sheet.value(row, 5)));
    if (markText && !markText.includes("선택")) {
      fail("CHOICE_MARK", `${sheet.where(row, 5)}: 선택 표시 문구에 '선택'이 없습니다(「${collapse(text(sheet.value(row, 5)))}」). 비워 두거나 '(선택) …'으로 적어 주세요.`);
    }
    (block as Block).rows.push({ row, c: text(sheet.raw(row, 3)), d: text(sheet.raw(row, 4)), marked: Boolean(markText) });
  }
  return records;
}

function componentsForRow(sheet: Sheet, skillName: string, rowInfo: DetailRow, warnings: CatalogWarning[]): Component[] {
  const row = rowInfo.row;
  const cText = rowInfo.c;
  if (isBlank(cText)) {
    fail("COMPONENT_EMPTY", `${sheet.where(row, 3)}: 핵심스킬 「${skillName}」의 구성요소가 비어 있습니다. 구성요소가 없으면 '-'를 적어 주세요.`);
  }
  if (DASH_ONLY.test(squash(cText))) return componentsFromDescription(sheet, skillName, rowInfo, warnings);
  const description = cleanDescription(rowInfo.d);
  if (!description) {
    warn(warnings, "DESCRIPTION_EMPTY", `${sheet.where(row, 4)}: 핵심스킬 「${skillName}」의 세부 설명이 비어 있습니다.`);
  }
  return parseComponentCell(sheet, cText, description, row);
}

// 구성요소가 '-'인 행: 세부 설명의 "소제목: 내용"을 구성요소로 쓴다.
function componentsFromDescription(sheet: Sheet, skillName: string, rowInfo: DetailRow, warnings: CatalogWarning[]): Component[] {
  const row = rowInfo.row;
  const lines = cellLines(rowInfo.d);
  if (!lines.length) {
    fail("COMPONENT_EMPTY", `${sheet.where(row, 4)}: 핵심스킬 「${skillName}」의 구성요소가 '-'인데 세부 설명도 비어 있습니다.`);
  }
  if (SUBTITLE.exec(lines[0])) {
    const components: Component[] = [];
    for (const line of lines) {
      const match = SUBTITLE.exec(line);
      if (match) {
        const title = cleanName(match.groups?.title);
        if (title) {
          components.push(makeComponent(title, "", pyStrip(match.groups?.body ?? ""), "subtitle", row));
          continue;
        }
      }
      if (!components.length) {
        fail("COMPONENT_EMPTY", `${sheet.where(row, 4)}: 핵심스킬 「${skillName}」의 구성요소가 '-'인데 세부 설명 첫 줄에서 소제목을 읽을 수 없습니다(「${line}」).`);
      }
      const lastComponent = components[components.length - 1];
      lastComponent.description = pyStrip(`${lastComponent.description}\n${line}`);
    }
    return components;
  }
  warn(
    warnings, "COMPONENT_FROM_SKILL_NAME",
    `${sheet.where(row)}: 핵심스킬 「${skillName}」의 구성요소가 '-'이고 세부 설명에 소제목이 없어 구성요소 이름을 핵심스킬명으로 썼습니다.`,
  );
  return [makeComponent(skillName, "", lines.join("\n"), "skill", row)];
}

function makeComponent(name: string, note: string, description: string, source: string, row: number | null, label = ""): Component {
  return { name, note, description, source, row, label };
}

const PAREN_LINE = /^[(（](?<inner>.*)[)）]$/u;

// 구성요소(C열) 칸의 표시명(J113, Contoso 12/2 메일 1번 ①): 마지막 줄이 괄호 줄이면 괄호 안,
// 아니면 첫 줄에서 글머리를 뗀 뒤 콜론 앞. core_skill_definitions.component_label과 같다.
export function componentLabel(cText: unknown): string {
  const lines = cellLines(text(cText));
  if (!lines.length) return "";
  const last = PAREN_LINE.exec(lines[lines.length - 1]);
  if (last) return cleanName(last.groups?.inner ?? "");
  const head = lines[0].replace(BULLET, "");
  return cleanName(head.split(/[:：]/u)[0]);
}

function parseComponentCell(sheet: Sheet, cText: string, description: string, row: number): Component[] {
  const lines = cellLines(cText);
  const label = componentLabel(cText);
  const hasBullet = lines.some((line) => BULLET.test(line));
  const segments: string[][] = [];
  if (hasBullet) {
    for (const line of lines) {
      if (BULLET.test(line)) segments.push([line.replace(BULLET, "")]);
      else if (segments.length) segments[segments.length - 1].push(line);
      else segments.push([line]);
    }
  } else {
    segments.push(lines);
  }
  const components: Component[] = [];
  for (const segment of segments) {
    const [name, note] = segmentNameAndNote(segment);
    if (!name) fail("COMPONENT_EMPTY", `${sheet.where(row, 3)}: 구성요소 이름을 읽을 수 없습니다(「${segment.join(" ")}」).`);
    components.push(makeComponent(name, note, description, hasBullet ? "bullet" : "plain", row, label));
  }
  return components;
}

function isNoteLine(line: string): boolean {
  return NOTE_COLON.test(line) || NOTE_DASH.test(line);
}

function splitHead(value: string): [string, string] {
  let depth = 0;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if ("([（［【".includes(char)) depth++;
    else if (")]）］】".includes(char)) depth = Math.max(0, depth - 1);
    else if ((char === ":" || char === "：") && depth === 0) {
      const head = pyStrip(value.slice(0, index));
      const after = pyStrip(value.slice(index + 1));
      return head ? [head, after] : [after, ""];
    }
  }
  return [value, ""];
}

function segmentNameAndNote(lines: string[]): [string, string] {
  const headLines = [lines[0]];
  let index = 1;
  while (index < lines.length && !isNoteLine(lines[index])) {
    headLines.push(lines[index]);
    index++;
  }
  const [name, firstNote] = splitHead(headLines.join(" "));
  const notes: string[] = firstNote ? [firstNote] : [];
  for (const line of lines.slice(index)) {
    if (NOTE_COLON.test(line)) {
      const body = line.replace(NOTE_COLON, "");
      if (body) notes.push(body);
    } else if (NOTE_DASH.test(line)) {
      notes.push(line);
    } else if (notes.length) {
      notes[notes.length - 1] = `${notes[notes.length - 1]} ${line}`;
    } else {
      notes.push(line);
    }
  }
  return [cleanName(name), notes.join("\n")];
}

function buildField(sheet: Sheet, record: DetailRecord, warnings: CatalogWarning[]): DefinitionField {
  const fieldName = record.field;
  const blocks = record.blocks;
  if (record.gaps.length) {
    warn(
      warnings, "MERGE_MISSING",
      `${sheet.rangeText(1, record.gaps)}: 병합되지 않은 빈 칸이라 분야 「${fieldName}」의 이어진 행으로 읽었습니다.`,
    );
  }
  for (const block of blocks) {
    if (block.gaps.length) {
      warn(
        warnings, "MERGE_MISSING",
        `${sheet.rangeText(2, block.gaps)}: 병합되지 않은 빈 칸이라 위의 핵심스킬 「${block.name}」의 이어진 행으로 읽었습니다.`,
      );
    }
    if (block.repeats.length) {
      warn(
        warnings, "MERGE_MISSING",
        `${sheet.rangeText(2, block.repeats)}: 같은 핵심스킬 「${block.name}」이 연속으로 다시 적혀 한 스킬의 이어진 행으로 합쳐 읽었습니다.`,
      );
    }
  }

  const markedBlocks = blocks.filter((block) => block.rows.some((item) => item.marked));
  let kind: "skill" | "row" | null = null;
  let optionBlock: Block | null = null;
  if (markedBlocks.length >= 2) {
    kind = "skill";
    for (const block of markedBlocks) {
      const unmarked = block.rows.filter((item) => !item.marked).map((item) => item.row);
      if (unmarked.length) {
        fail(
          "CHOICE_PARTIAL",
          `${sheet.rangeText(5, unmarked)}: 분야 「${fieldName}」 핵심스킬 「${block.name}」의 일부 행에만 선택 표시가 있습니다. ` +
            "스킬 단위 택1은 스킬의 모든 행(또는 병합 셀)에 표시해야 합니다.",
        );
      }
    }
  } else if (markedBlocks.length === 1) {
    optionBlock = markedBlocks[0];
    kind = "row";
    const rows = optionBlock.rows;
    if (rows.length < 2) {
      fail(
        "CHOICE_SINGLE",
        `${sheet.where(rows[0].row, 5)}: 분야 「${fieldName}」에서 선택 표시가 핵심스킬 「${optionBlock.name}」의 1개 행뿐이라 ` +
          "선택지가 하나입니다. 스킬 단위 택1은 선택 스킬마다, 행 단위 택1은 옵션 행마다 표시하세요.",
      );
    }
    const unmarked = rows.filter((item) => !item.marked).map((item) => item.row);
    if (unmarked.length) {
      fail(
        "CHOICE_PARTIAL",
        `${sheet.rangeText(5, unmarked)}: 분야 「${fieldName}」 핵심스킬 「${optionBlock.name}」의 일부 행에만 선택 표시가 있습니다. ` +
          "행 단위 택1은 모든 옵션 행에 표시해야 합니다.",
      );
    }
  }

  const skills: Skill[] = [];
  for (const block of blocks) {
    if (block === optionBlock) {
      for (const item of block.rows) {
        const name = cleanName(item.c);
        if (!name || DASH_ONLY.test(squash(item.c))) {
          fail("OPTION_NAME", `${sheet.where(item.row, 3)}: 택1 옵션 행의 구성요소(C열)에 옵션 이름이 없습니다.`);
        }
        const description = cleanDescription(item.d);
        if (!description) warn(warnings, "DESCRIPTION_EMPTY", `${sheet.where(item.row, 4)}: 택1 옵션 「${name}」의 세부 설명이 비어 있습니다.`);
        skills.push({
          name, optional: true, group: block.name,
          components: [makeComponent(name, "", description, "option", item.row)],
        });
      }
    } else {
      const components: Component[] = [];
      for (const item of block.rows) components.push(...componentsForRow(sheet, block.name, item, warnings));
      skills.push({
        name: block.name, optional: kind === "skill" && markedBlocks.includes(block), group: null,
        components,
      });
    }
  }

  const seen = new Set<string>();
  for (const skill of skills) {
    const key = nameKey(skill.name);
    if (seen.has(key)) fail("SKILL_DUPLICATE", `분야 「${fieldName}」에 핵심스킬 「${skill.name}」가 중복됩니다(공백·접두를 무시하고 비교).`);
    seen.add(key);
  }

  let choice: Choice | null = null;
  if (kind === "skill") {
    choice = { kind: "skill", group: null, options: skills.filter((skill) => skill.optional).map((skill) => skill.name) };
  } else if (kind === "row") {
    choice = { kind: "row", group: (optionBlock as Block).name, options: skills.filter((skill) => skill.optional).map((skill) => skill.name) };
  }
  return { field: fieldName, skills, choice };
}

// ── 개요 ↔ 상세 교차검증 (core_skill_definitions.py:622) ──
// 개요 시트의 스킬 이름·개수·택1 옵션을 상세 시트와 맞춰 보고, 스킬 순서를 개요 시트 순서로 정렬한다.
function crossCheck(overview: OverviewRecord, field: DefinitionField, warnings: CatalogWarning[]): void {
  const name = overview.field;
  const detailByKey = new Map<string, Skill>();
  for (const skill of field.skills) detailByKey.set(nameKey(skill.name), skill);
  const overviewKeys = overview.rows.map((item) => nameKey(item.name));
  if (new Set(overviewKeys).size !== overviewKeys.length) {
    fail("SKILL_DUPLICATE", `시트 「${OVERVIEW_SHEET}」 분야 「${name}」에 같은 표준 핵심스킬명이 중복됩니다(공백·접두를 무시하고 비교).`);
  }
  const overviewKeySet = new Set(overviewKeys);
  const onlyOverview = overview.rows.filter((item) => !detailByKey.has(nameKey(item.name))).map((item) => item.name);
  const onlyDetail = field.skills.filter((skill) => !overviewKeySet.has(nameKey(skill.name))).map((skill) => skill.name);
  if (overview.rows.length !== field.skills.length) {
    fail(
      "COUNT_MISMATCH",
      `분야 「${name}」: 개요 시트의 스킬 수(${overview.rows.length}개; 택1 옵션 포함)와 상세 시트(${field.skills.length}개)가 다릅니다. ` +
        `개요에만 있음: ${listOrDash(onlyOverview)} / 상세에만 있음: ${listOrDash(onlyDetail)}`,
    );
  }
  if (onlyOverview.length || onlyDetail.length) {
    fail(
      "NAME_MISMATCH",
      `분야 「${name}」: 개요 시트와 상세 시트의 핵심스킬 이름이 서로 다릅니다. ` +
        `개요에만 있음: ${listOrDash(onlyOverview)} / 상세에만 있음: ${listOrDash(onlyDetail)}`,
    );
  }
  const detailOptions = new Set(field.skills.filter((skill) => skill.optional).map((skill) => nameKey(skill.name)));
  const overviewOptions = new Set(overview.rows.filter((item) => item.option !== null).map((item) => nameKey(item.name)));
  if (detailOptions.size !== overview.optionCount) {
    fail(
      "OPTION_COUNT",
      `분야 「${name}」: 개요 시트의 택1 옵션은 ${overview.optionCount}가지인데 상세 시트의 선택 표시는 ${detailOptions.size}개입니다.`,
    );
  }
  if (detailOptions.size !== overviewOptions.size || [...detailOptions].some((key) => !overviewOptions.has(key))) {
    fail("OPTION_MISMATCH", `분야 「${name}」: 개요 시트의 택1 옵션 이름과 상세 시트의 선택 표시 항목이 서로 다릅니다.`);
  }

  const ordered = overviewKeys.map((key) => detailByKey.get(key) as Skill);
  overview.rows.forEach((item, index) => {
    const skill = ordered[index];
    if (item.name !== skill.name) {
      warn(
        warnings, "NAME_SPACING_DIFFERS",
        `분야 「${name}」: 개요 시트 「${item.name}」와 상세 시트 「${skill.name}」는 띄어쓰기·표기만 다릅니다(상세 시트 표기를 사용).`,
      );
    }
  });
  if (ordered.some((skill, index) => skill.name !== field.skills[index].name)) {
    warn(
      warnings, "ORDER_DIFFERS",
      `분야 「${name}」: 상세 시트의 핵심스킬 순서(택1 옵션 위치)가 개요 시트와 달라 개요 시트 순서(공통 스킬 → 택1 옵션)로 맞췄습니다.`,
    );
  }
  field.skills = ordered;
  if (field.choice !== null) field.choice.options = ordered.filter((skill) => skill.optional).map((skill) => skill.name);
}

// ── 표준 분야명 27개 대응 (core_skill_definitions.py:672) ──
// 앱의 표준 분야명 27개(src/domain/fields.ts STD_FIELD_ORDER와 같은 순서)
export function standardFieldNames(): string[] {
  return STANDARD_FIELDS.map((entry) => entry[0]);
}

function optionMatches(alias: string, optionName: string): boolean {
  const wanted = optionKey(alias);
  const cleaned = cleanName(optionName);
  return wanted === optionKey(cleaned) || wanted === optionKey(cleaned.split(" (")[0]);
}

function resolveStandardFields(fields: DefinitionField[]): StandardEntry[] {
  const byName = new Map<string, DefinitionField>();
  for (const field of fields) byName.set(field.field, field);
  const entries: StandardEntry[] = [];
  const used = new Map<string, string>();
  for (const [standard, fieldName, alias] of STANDARD_FIELDS) {
    const field = byName.get(fieldName);
    if (field === undefined) fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 파일에 분야 「${fieldName}」이(가) 없습니다.`);
    const defined = field as DefinitionField;
    const choice = defined.choice;
    if (alias === null) {
      if (choice !== null) {
        fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」는 택1 분야인데 STANDARD_FIELDS에 옵션이 지정돼 있지 않습니다.`);
      }
      entries.push({ standard, field: fieldName, option: null });
      continue;
    }
    if (choice === null) {
      fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」에 택1 옵션이 없는데 옵션 「${alias}」가 지정돼 있습니다.`);
    }
    const options = (choice as Choice).options;
    const matches = options.filter((option) => optionMatches(alias, option));
    if (matches.length !== 1) {
      fail(
        "STANDARD_UNRESOLVED",
        `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」의 택1 옵션 중 「${alias}」에 해당하는 것을 ` +
          `${!matches.length ? "찾지 못했습니다" : "하나로 정하지 못했습니다"}. 파일의 옵션: ${options.join(", ")}`,
      );
    }
    const option = matches[0];
    const usedKey = JSON.stringify([fieldName, option]);
    if (used.has(usedKey)) {
      fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」와 「${used.get(usedKey)}」가 같은 옵션 「${option}」에 대응합니다.`);
    }
    used.set(usedKey, standard);
    entries.push({ standard, field: fieldName, option });
  }
  for (const field of fields) {
    for (const option of field.choice ? field.choice.options : []) {
      if (!used.has(JSON.stringify([field.field, option]))) {
        fail(
          "STANDARD_UNRESOLVED",
          `정의 분야 「${field.field}」의 택1 옵션 「${option}」에 대응하는 표준 분야명이 없습니다. STANDARD_FIELDS 표를 갱신하세요.`,
        );
      }
    }
  }
  return entries;
}

// ── 불러오기 (core_skill_definitions.py:751) ──
// load_workbook이 던진 예외의 Python 클래스 이름. XlsxOpenError의 kind가 Other이면 pyType(있다면)을 쓴다.
function pythonErrorName(error: unknown): string {
  if (error instanceof XlsxOpenError) {
    if (error.kind !== "Other") return error.kind;
    const pyType = (error as XlsxOpenError & { pyType?: string }).pyType;
    return pyType ?? "Exception";
  }
  return error instanceof Error && error.name ? error.name : "Exception";
}

// 원본 xlsx → 카탈로그. 구조가 예상과 다르면 CoreSkillDefinitionError(한국어 메시지).
// Python의 FILE_NOT_FOUND(경로가 파일이 아님)는 파일 내용을 이미 받았으므로 생기지 않는다.
export function loadCoreSkillDefinitions(file: SourceFile): Catalog {
  let workbook: Workbook;
  try {
    workbook = loadWorkbook(file, { readOnly: false, dataOnly: true });
  } catch (error) {
    const locked = encryptedOfficeProblem(file.bytes);
    if (locked) throw new CoreSkillDefinitionError("FILE_UNREADABLE", `핵심스킬 정의 파일을 읽을 수 없습니다: ${file.name} — ${locked}`);
    throw new CoreSkillDefinitionError(
      "FILE_UNREADABLE", `핵심스킬 정의 파일을 읽을 수 없습니다: ${file.name} (${pythonErrorName(error)})`,
    );
  }
  try {
    return parseCoreSkillWorkbook(workbook, file.name);
  } finally {
    workbook.close();
  }
}

// openpyxl 워크북(data_only) → 카탈로그
export function parseCoreSkillWorkbook(workbook: Workbook, sourceName = ""): Catalog {
  const warnings: CatalogWarning[] = [];
  const overviewSheet = openSheet(workbook, OVERVIEW_SHEET);
  const detailSheet = openSheet(workbook, DETAIL_SHEET);
  const overview = readOverview(overviewSheet, warnings);
  const detail = readDetail(detailSheet);

  const overviewFields = overview.map((record) => record.field);
  const overviewSet = new Set(overviewFields);
  if (overviewSet.size !== detail.size || overviewFields.some((f) => !detail.has(f))) {
    fail(
      "FIELD_MISMATCH",
      `개요 시트와 상세 시트의 기술분야가 다릅니다. 개요에만 있음: ${listOrDash(overviewFields.filter((f) => !detail.has(f)))} / ` +
        `상세에만 있음: ${listOrDash([...detail.keys()].filter((f) => !overviewFields.includes(f)))}`,
    );
  }

  const fields: DefinitionField[] = [];
  for (const record of overview) {
    const detailRecord = detail.get(record.field) as DetailRecord;
    const field = buildField(detailSheet, detailRecord, warnings);
    crossCheck(record, field, warnings);
    fields.push(field);
  }

  const standardFields = resolveStandardFields(fields);

  for (const field of fields) {
    for (const skill of field.skills) {
      const length = labelLength(skill.name);
      if (length > LABEL_MAX_CHARS) {
        warn(
          warnings, "LABEL_TOO_LONG",
          `분야 「${field.field}」 핵심스킬 「${skill.name}」: 공백을 뺀 ${length}자로 ${LABEL_MAX_CHARS}자를 넘습니다` +
            `(방사 차트 라벨 「${chartLabel(skill.name)}」 ${labelLength(chartLabel(skill.name))}자).`,
        );
      }
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    source: sourceName,
    fields,
    standardFields,
    overview: overview.map((record) => ({
      field: record.field,
      detailField: (detail.get(record.field) as DetailRecord).detailName,
      declared: record.declared,
      total: record.total,
      common: record.common,
      special: record.special,
      optionCount: record.optionCount,
      skills: record.rows.map((item) => item.name),
    })),
    warnings,
  };
}

// ── 조회 (core_skill_definitions.py:841) ──
// 표준 분야명 → {standard, field, option}. 공백 차이는 무시하고 찾는다.
export function standardEntry(catalog: Catalog, standardField: string): StandardEntry {
  const entries = catalog.standardFields;
  for (const entry of entries) {
    if (entry.standard === standardField) return entry;
  }
  const wanted = nameKey(standardField);
  for (const entry of entries) {
    if (nameKey(entry.standard) === wanted) return entry;
  }
  throw new CoreSkillDefinitionError(
    "STANDARD_FIELD_UNKNOWN",
    `표준 분야명 「${standardField}」을(를) 알 수 없습니다. 표준 분야명: ${entries.map((entry) => entry.standard).join(", ")}`,
  );
}

export function definitionField(catalog: Catalog, field: string): DefinitionField {
  for (const item of catalog.fields) {
    if (item.field === field) return item;
  }
  throw new CoreSkillDefinitionError("FIELD_UNKNOWN", `정의 분야 「${field}」을(를) 알 수 없습니다.`);
}

function deepCopy<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => deepCopy(item)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = deepCopy(item);
    return out as T;
  }
  return value;
}

// 표준 분야명 하나 → 그 응시자가 실제로 보는 스킬(공통 스킬 + 선택한 옵션 1개, 정의 파일 시트 순서). 복사본.
export function skillsForStandardField(catalog: Catalog, standardField: string): Skill[] {
  const entry = standardEntry(catalog, standardField);
  const field = definitionField(catalog, entry.field);
  return deepCopy(field.skills.filter((skill) => !skill.optional || skill.name === entry.option));
}

export function skillNamesForStandardField(catalog: Catalog, standardField: string): string[] {
  return skillsForStandardField(catalog, standardField).map((skill) => skill.name);
}

// 표기(공백·접두) 차이를 무시하고 해당 응시 분야의 스킬을 찾는다. 없으면 null.
export function findSkill(catalog: Catalog, standardField: string, skillName: string): Skill | null {
  const wanted = nameKey(skillName);
  for (const skill of skillsForStandardField(catalog, standardField)) {
    if (nameKey(skill.name) === wanted) return skill;
  }
  return null;
}

export interface SkillNameComparison {
  matched: string[];
  notInDefinition: string[];
  withoutQuestions: string[];
}

// 다른 출처(문항 매핑·Word 해설지)의 스킬명 목록을 정의와 비교한다.
//   matched          정의 스킬 중 이름이 일치한 것(정의 순서)
//   notInDefinition  정의에 없는 이름(입력 순서, 중복 제외)
//   withoutQuestions 정의에는 있지만 입력에 없는 스킬(정의 순서)
export function compareSkillNames(catalog: Catalog, standardField: string, names: Iterable<string>): SkillNameComparison {
  const definition = skillNamesForStandardField(catalog, standardField);
  const given = new Map<string, string>();
  for (const name of names) {
    const key = nameKey(name);
    if (!given.has(key)) given.set(key, name);
  }
  const keys = new Set(definition.map((name) => nameKey(name)));
  return {
    matched: definition.filter((name) => given.has(nameKey(name))),
    notInDefinition: [...given].filter(([key]) => !keys.has(key)).map(([, name]) => name),
    withoutQuestions: definition.filter((name) => !given.has(nameKey(name))),
  };
}

// J113: 이 응시 분야 · 연도는 매핑 C열(구성요소 표시명 또는 핵심스킬명)로 핵심스킬을 정하는가.
export function usesMappingSkills(standardField: string, year: unknown): boolean {
  const y = typeof year === "number" ? Math.trunc(year) : typeof year === "string" && /^\s*[+-]?\d+\s*$/u.test(year) ? Number(year) : NaN;
  if (!Number.isInteger(y)) return false;
  return MAPPING_SKILL_YEARS.includes(y) && MAPPING_SKILL_FIELDS.some((name) => nameKey(name) === nameKey(standardField));
}

export interface MappingSkill {
  name: string;
  components: Component[];
  skill: string;
  kind: "skill" | "component";
  row: number | null;
}

// J113 매핑 판정 분야의 스킬 후보(정의 파일 행 순서). core_skill_definitions.mapping_skills_for_standard_field와 같다.
//   ① 구성요소 표시명: 그 행의 구성요소만 진단에 쓴다(세부 설명 = 그 행의 D열)  ② 핵심스킬명: 그 스킬의 구성요소 전체
//   이름이 겹치면 핵심스킬명이 이기고, 표시명끼리 겹치면 두 행의 구성요소를 합친다.
export function mappingSkillsForStandardField(catalog: Catalog, standardField: string): MappingSkill[] {
  const entries: MappingSkill[] = [];
  for (const skill of skillsForStandardField(catalog, standardField)) {
    const rows = skill.components.map((component) => component.row).filter((row): row is number => row !== null);
    entries.push({ name: skill.name, components: skill.components, skill: skill.name, kind: "skill", row: rows.length ? Math.min(...rows) : null });
    const byRow = new Map<string, { row: number | null; label: string; components: Component[] }>();
    for (const component of skill.components) {
      if (!component.label || (component.source !== "bullet" && component.source !== "plain")) continue;
      const key = JSON.stringify([component.row, component.label]);
      if (!byRow.has(key)) byRow.set(key, { row: component.row, label: component.label, components: [] });
      byRow.get(key)!.components.push(component);
    }
    for (const { row, label, components } of byRow.values()) {
      entries.push({ name: label, components, skill: skill.name, kind: "component", row });
    }
  }
  const order = new Map(entries.map((entry, index) => [entry, index] as const));
  entries.sort((a, b) =>
    Number(a.row === null) - Number(b.row === null) || (a.row ?? 0) - (b.row ?? 0) ||
    Number(a.kind !== "skill") - Number(b.kind !== "skill") || order.get(a)! - order.get(b)!);
  const skillKeys = new Set(entries.filter((entry) => entry.kind === "skill").map((entry) => nameKey(entry.name)));
  const result: MappingSkill[] = [];
  const byKey = new Map<string, MappingSkill>();
  for (const entry of entries) {
    const key = nameKey(entry.name);
    if (entry.kind === "component" && skillKeys.has(key)) continue;
    const seen = byKey.get(key);
    if (seen) {
      seen.components = [...seen.components, ...entry.components];
      continue;
    }
    const copy = { ...entry };
    byKey.set(key, copy);
    result.push(copy);
  }
  return deepCopy(result);
}

// compareSkillNames의 매핑 판정 분야판. 후보는 mappingSkillsForStandardField의 이름이다.
//   withoutQuestions: 이름도, 구성요소 표시명도 쓰이지 않은 핵심스킬(정의 순서). 문항이 하나도 없는 영역이다
export function compareMappingSkillNames(catalog: Catalog, standardField: string, names: Iterable<string>): SkillNameComparison {
  const candidates = mappingSkillsForStandardField(catalog, standardField);
  const given = new Map<string, string>();
  for (const name of names) {
    const key = nameKey(name);
    if (!given.has(key)) given.set(key, name);
  }
  const keys = new Set(candidates.map((entry) => nameKey(entry.name)));
  const usedSkills = new Set(candidates.filter((entry) => given.has(nameKey(entry.name))).map((entry) => entry.skill));
  return {
    matched: candidates.filter((entry) => given.has(nameKey(entry.name))).map((entry) => entry.name),
    notInDefinition: [...given].filter(([key]) => !keys.has(key)).map(([, name]) => name),
    withoutQuestions: skillNamesForStandardField(catalog, standardField).filter((name) => !usedSkills.has(name)),
  };
}

// ── 평탄 행 (core_skill_definitions.py:908) ──
// 카탈로그 → 구성요소 1개당 1행인 객체 목록(열 순서는 FLAT_COLUMNS, 시트 순서 유지)
export function toFlatRows(catalog: Catalog): FlatRow[] {
  const rows: FlatRow[] = [];
  for (const field of catalog.fields) {
    const choice = field.choice;
    for (const skill of field.skills) {
      const kind = skill.optional && choice ? KIND_TO_FLAT[choice.kind] : "";
      for (const component of skill.components) {
        rows.push({
          기술분야: field.field,
          핵심스킬: skill.name,
          선택구분: kind,
          선택묶음: skill.group || "",
          구성요소: component.name,
          구성요소부연: component.note,
          세부설명: component.description,
          구성요소출처: component.source,
          원본행: component.row,
          구성요소표시명: component.label ?? "",
        });
      }
    }
  }
  return rows;
}

type FlatInput = Record<string, unknown> | Map<string, unknown>;

function flatHas(row: FlatInput, column: string): boolean {
  return row instanceof Map ? row.has(column) : Object.prototype.hasOwnProperty.call(row, column);
}

function flatValue(row: FlatInput, column: string, where: string): string {
  if (!flatHas(row, column)) {
    if (FLAT_OPTIONAL_COLUMNS.includes(column)) return "";
    fail("FLAT_ROW", `${where}: '${column}' 열이 없습니다. 열: ${FLAT_COLUMNS.join(", ")}`);
  }
  const value = row instanceof Map ? row.get(column) : row[column];
  return value === null || value === undefined ? "" : text(value);
}

interface FlatSkill extends Skill {
  _kind?: "skill" | "row" | null;
}
interface FlatField extends DefinitionField {
  skills: FlatSkill[];
  _kind?: null;
  _group?: null;
}

// to_flat_rows의 역변환. 표준 분야명 27개 완전성까지 검증하며 overview·warnings는 비어 있다.
// (원본행의 isdigit()은 십진 숫자만 본다. 위첨자 같은 Python 전용 숫자는 FLAT_ROW 오류로 처리한다.)
export function fromFlatRows(rows: Iterable<FlatInput>, source = ""): Catalog {
  const fields: FlatField[] = [];
  const fieldByName = new Map<string, FlatField>();
  let lastField: string | null = null;
  let lastSkill: string | null = null;
  let number = 0;
  for (const row of rows) {
    number++;
    const where = `평탄 행 ${number}번째`;
    const fieldName = canonicalField(flatValue(row, "기술분야", where));
    if (fieldName === null) {
      fail("FLAT_ROW", `${where}: 알 수 없는 기술분야 「${flatValue(row, "기술분야", where)}」입니다.`);
    }
    const skillName = flatValue(row, "핵심스킬", where);
    const componentName = flatValue(row, "구성요소", where);
    if (!skillName || !componentName) fail("FLAT_ROW", `${where}: 핵심스킬과 구성요소는 비어 있을 수 없습니다.`);
    const kindText = flatValue(row, "선택구분", where);
    if (!FLAT_TO_KIND.has(kindText)) fail("FLAT_ROW", `${where}: 선택구분 「${kindText}」은 비움·스킬·행 중 하나여야 합니다.`);
    const kind = FLAT_TO_KIND.get(kindText) as "skill" | "row" | null;
    const group = flatValue(row, "선택묶음", where) || null;
    const sourceKind = flatValue(row, "구성요소출처", where);
    if (!COMPONENT_SOURCES.includes(sourceKind)) {
      fail("FLAT_ROW", `${where}: 구성요소출처 「${sourceKind}」은 ${COMPONENT_SOURCES.join(", ")} 중 하나여야 합니다.`);
    }
    const rowText = flatValue(row, "원본행", where);
    if (rowText && !/^\p{Nd}+$/u.test(rowText)) fail("FLAT_ROW", `${where}: 원본행 「${rowText}」은 숫자여야 합니다.`);

    if (fieldName !== lastField) {
      if (fieldByName.has(fieldName as string)) {
        fail("FLAT_ROW", `${where}: 기술분야 「${fieldName}」의 행이 떨어져 있습니다. 분야별로 연속해서 두세요.`);
      }
      const created: FlatField = { field: fieldName as string, skills: [], choice: null, _kind: null, _group: null };
      fieldByName.set(fieldName as string, created);
      fields.push(created);
      lastField = fieldName;
      lastSkill = null;
    }
    const field = fieldByName.get(fieldName as string) as FlatField;
    if (skillName !== lastSkill) {
      if (field.skills.some((skill) => skill.name === skillName)) {
        fail("FLAT_ROW", `${where}: 핵심스킬 「${skillName}」의 행이 떨어져 있습니다. 스킬별로 연속해서 두세요.`);
      }
      field.skills.push({ name: skillName, optional: kind !== null, group, components: [], _kind: kind });
      lastSkill = skillName;
    }
    const skill = field.skills[field.skills.length - 1];
    if (skill._kind !== kind || skill.group !== group) {
      fail("FLAT_ROW", `${where}: 핵심스킬 「${skillName}」의 선택구분·선택묶음이 같은 스킬의 다른 행과 다릅니다.`);
    }
    skill.components.push(makeComponent(
      componentName, flatValue(row, "구성요소부연", where), flatValue(row, "세부설명", where), sourceKind,
      rowText ? pyInt(rowText) : null, flatValue(row, "구성요소표시명", where),
    ));
  }

  if (fields.length !== FIELD_COUNT) fail("FLAT_ROW", `평탄 행에 기술분야가 ${fields.length}개 있습니다(${FIELD_COUNT}개여야 합니다).`);
  for (const field of fields) {
    const options = field.skills.filter((skill) => skill.optional);
    const kinds = new Set(options.map((skill) => skill._kind));
    if (options.length) {
      if (kinds.size !== 1 || options.length < 2) {
        fail("FLAT_ROW", `기술분야 「${field.field}」의 택1 옵션은 같은 선택구분의 스킬 2개 이상이어야 합니다.`);
      }
      const kind = [...kinds][0] as "skill" | "row";
      const groups = new Set(options.map((skill) => skill.group));
      if (kind === "row") {
        if (groups.size !== 1 || groups.has(null)) fail("FLAT_ROW", `기술분야 「${field.field}」의 행 단위 택1 옵션은 같은 선택묶음 이름이 필요합니다.`);
        if (options.some((skill) => skill.components.length !== 1)) {
          fail("FLAT_ROW", `기술분야 「${field.field}」의 행 단위 택1 옵션은 구성요소가 1개여야 합니다.`);
        }
      } else if (!(groups.size === 1 && groups.has(null))) {
        fail("FLAT_ROW", `기술분야 「${field.field}」의 스킬 단위 택1 옵션에는 선택묶음이 없어야 합니다.`);
      }
      field.choice = {
        kind, group: kind === "row" ? [...groups][0] : null,
        options: options.map((skill) => skill.name),
      };
    }
    delete field._kind;
    delete field._group;
    for (const skill of field.skills) delete skill._kind;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    source,
    fields,
    standardFields: resolveStandardFields(fields),
    overview: [],
    warnings: [],
  };
}
