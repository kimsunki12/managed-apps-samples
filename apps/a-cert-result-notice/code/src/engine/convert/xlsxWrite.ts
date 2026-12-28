// openpyxl 3.1.5 Workbook.save(...)로 쓴 xlsx + convert_real_inputs.make_reproducible()의 결과와 바이트까지 같은 xlsx를 만든다.
// 원본: generate_mock_inputs.spreadsheet() (머리글·본문 서식, 틀 고정, 자동 필터, 열 너비, Meta 시트).
// 값 → 파일 규칙(셀 종류, 날짜 일련번호, 숫자 표기 "%.16g", 인라인 문자열, 서식 번호 부여 순서)과 모든 xml 파트의 직렬화를 openpyxl/lxml 그대로 옮겼다.
import { inflateSync } from "fflate";
import { PyDate, PyDateTime, PyFloat, PyTime, PyTimedelta, pyStr, pyStrip } from "./pyvalue.ts";
import type { Cell } from "./pyvalue.ts";
import { crc32, deflateRaw, readZipJob, writeZipJob } from "./zipWrite.ts";
import type { PackedData, ZipEntry } from "./zipWrite.ts";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";

// openpyxl.cell.cell.Cell.check_string의 IllegalCharacterError
export class IllegalCharacterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IllegalCharacterError";
  }
}

// ── 숫자 → "%.16g" ──
function digitsOf(text: string): { digits: string; exp: number } {
  const [mantissa, exponent] = text.split("e");
  return { digits: mantissa.replace(".", ""), exp: Number(exponent) };
}

// 17자리로 쓴 값이 이 double의 정확한 값이면 true (반올림 동점 판정용)
function isExactDecimal(x: number, digits17: string, exp: number): boolean {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const biased = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0xfffffffffffffn;
  const mantissa = biased === 0 ? fraction : fraction | (1n << 52n);
  const binaryExp = (biased === 0 ? 1 : biased) - 1075;
  const decimalExp = exp - 16;
  const left = BigInt(digits17) * 10n ** BigInt(Math.max(decimalExp, 0)) * 2n ** BigInt(Math.max(-binaryExp, 0));
  const right = mantissa * 2n ** BigInt(Math.max(binaryExp, 0)) * 10n ** BigInt(Math.max(-decimalExp, 0));
  return left === right;
}

// 양수 x를 유효숫자 16자리로 반올림 (C의 %.15e: 정확한 값 기준, 동점이면 짝수 쪽)
function sixteenDigits(x: number): { digits: string; exp: number } {
  const at16 = digitsOf(x.toExponential(16));
  if (at16.digits.endsWith("5") && isExactDecimal(x, at16.digits, at16.exp)) {
    const head = at16.digits.slice(0, 16);
    if (Number(head[15]) % 2 === 0) return { digits: head, exp: at16.exp };
    const bumped = (BigInt(head) + 1n).toString();
    return bumped.length > 16 ? { digits: bumped.slice(0, 16), exp: at16.exp + 1 } : { digits: bumped, exp: at16.exp };
  }
  return digitsOf(x.toExponential(15));
}

// Python "%.16g" % value (NaN·Inf는 openpyxl.safe_string이 ""로 바꾼다)
export function formatG16(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  const sign = value < 0 ? "-" : "";
  const { digits, exp } = sixteenDigits(Math.abs(value));
  const strip = (text: string) => text.replace(/0+$/, "");
  if (exp >= -4 && exp < 16) {
    const whole = exp >= 0 ? digits.slice(0, exp + 1) : "0";
    const fraction = strip(exp >= 0 ? digits.slice(exp + 1) : "0".repeat(-exp - 1) + digits);
    return `${sign}${whole}${fraction ? "." + fraction : ""}`;
  }
  const fraction = strip(digits.slice(1));
  const absExp = Math.abs(exp);
  return `${sign}${digits[0]}${fraction ? "." + fraction : ""}e${exp < 0 ? "-" : "+"}${absExp < 10 ? "0" : ""}${absExp}`;
}

// ── XML 문자 처리 ──
// lxml xmlfile(encoding="ASCII") 본문: & < > \r 이스케이프, ASCII가 아닌 글자는 10진 문자 참조
function escapeSheetText(text: string): string {
  return text.replace(/[&<>\r]|[^\x00-\x7f]/gu, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === "\r") return "&#13;";
    const code = char.codePointAt(0) as number;
    if ((code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) {
      throw new Error("All strings must be XML compatible: Unicode or ASCII, no NULL bytes or control characters");
    }
    return `&#${code};`;
  });
}

// lxml tostring(UTF-8) 본문
export function escapeText(text: string): string {
  return text.replace(/[&<>\r]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&#13;"));
}

// lxml tostring(UTF-8) 속성 값
export function escapeAttribute(text: string): string {
  return text.replace(/[&<>"\n\r\t]/g, (char) => {
    switch (char) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "\n": return "&#10;";
      case "\r": return "&#13;";
      default: return "&#9;";
    }
  });
}

const encoder = new TextEncoder();

function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

// ── Python 문자열 도구 ──
function codePointLength(text: string): number {
  let length = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length -= 1;
        i += 1;
      }
    }
  }
  return length;
}

function truncateCodePoints(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
    if (count === limit) return text.slice(0, i + 1);
  }
  return text;
}

// ── 셀 값 → openpyxl 셀 ──
const ILLEGAL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;
const ERROR_CODES = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]);
const BUILTIN_FORMATS: Record<string, number> = { "h:mm:ss": 21 };
const WINDOWS_EPOCH_ORDINAL = new PyDate(1899, 12, 30).toordinal();
const SECONDS_PER_DAY = 86400;

type DataType = "n" | "s" | "b" | "d" | "f" | "e";

interface SheetCell {
  value: Cell;
  type: DataType;
  format: number; // numFmtId (0 = General)
  region: 0 | 1 | 2; // 0 서식 없음, 1 머리글, 2 본문
}

class FormatRegistry {
  custom: string[] = [];
  idOf(code: string): number {
    const builtin = BUILTIN_FORMATS[code];
    if (builtin !== undefined) return builtin;
    let index = this.custom.indexOf(code);
    if (index < 0) {
      index = this.custom.length;
      this.custom.push(code);
    }
    return 164 + index;
  }
}

// openpyxl Cell._bind_value
function bind(value: Cell | undefined, formats: FormatRegistry): SheetCell {
  const cell: SheetCell = { value: value ?? null, type: "n", format: 0, region: 0 };
  if (value === null || value === undefined) return cell;
  if (typeof value === "string") {
    const text = truncateCodePoints(value, 32767);
    if (ILLEGAL_CHARACTERS.test(text)) throw new IllegalCharacterError(`${text} cannot be used in worksheets.`);
    cell.value = text;
    if (codePointLength(text) > 1 && text.startsWith("=")) cell.type = "f";
    else if (ERROR_CODES.has(text)) cell.type = "e";
    else cell.type = "s";
  } else if (typeof value === "boolean") {
    cell.type = "b";
  } else if (typeof value === "number" || value instanceof PyFloat) {
    cell.type = "n";
  } else if (value instanceof PyDateTime) {
    cell.type = "d";
    cell.format = formats.idOf("yyyy-mm-dd h:mm:ss");
  } else if (value instanceof PyDate) {
    cell.type = "d";
    cell.format = formats.idOf("yyyy-mm-dd");
  } else if (value instanceof PyTime) {
    cell.type = "d";
    cell.format = formats.idOf("h:mm:ss");
  } else if (value instanceof PyTimedelta) {
    cell.type = "d";
    cell.format = formats.idOf("[hh]:mm:ss");
  } else {
    throw new Error(`Cannot convert ${String(value)} to Excel`);
  }
  return cell;
}

function timeToDays(hour: number, minute: number, second: number, microsecond: number): number {
  return (hour * 3600 + minute * 60 + second + microsecond / 10 ** 6) / SECONDS_PER_DAY;
}

// openpyxl.utils.datetime.to_excel (1900 기준)
function toExcel(value: PyDateTime | PyDate | PyTime | PyTimedelta): number {
  if (value instanceof PyTime) return timeToDays(value.hour, value.minute, value.second, value.microsecond);
  if (value instanceof PyTimedelta) {
    return ((((value.days * SECONDS_PER_DAY + value.seconds) * 10 ** 6 + value.microseconds) / 10 ** 6) / SECONDS_PER_DAY);
  }
  const date = value instanceof PyDateTime ? value : new PyDateTime(value.year, value.month, value.day);
  let days = date.date().toordinal() - WINDOWS_EPOCH_ORDINAL;
  if (days > 0 && days <= 60) days -= 1;
  return days + timeToDays(date.hour, date.minute, date.second, date.microsecond);
}

// Python의 str(cell.value or "")
function widthText(value: Cell): string {
  if (value === null || value === undefined || value === "" || value === 0 || value === false) return "";
  if (value instanceof PyFloat && value.value === 0) return "";
  if (value instanceof PyTimedelta && value.days === 0 && value.seconds === 0 && value.microseconds === 0) return "";
  if (typeof value === "boolean") return "True";
  return pyStr(value);
}

function columnLetter(index: number): string {
  let letter = "";
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  return letter;
}

// ── 워크북 조립 ──
const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const INVALID_TITLE = /[\\*?:/[\]]/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// openpyxl.workbook.child.avoid_duplicate_name
function avoidDuplicateName(names: string[], value: string): string {
  const lowered = value.toLowerCase();
  if (!names.some((name) => name.toLowerCase() === lowered)) return value;
  const pattern = new RegExp(`(${escapeRegExp(value)})(\\d*),?`, "gi");
  const matches = [...names.join(",").matchAll(pattern)];
  if (matches.length === 0) return value;
  let highest = 0;
  for (const match of matches) {
    if (match[2] !== "") highest = Math.max(highest, Number(match[2]));
  }
  return `${value}${highest + 1}`;
}

function sheetTitle(names: string[], requested: string): string {
  const value = requested || "Sheet";
  const invalid = INVALID_TITLE.exec(value);
  if (invalid) throw new Error(`Invalid character ${invalid[0]} found in sheet title`);
  return avoidDuplicateName(names, value);
}

interface BuiltSheet {
  title: string;
  rows: SheetCell[][];
  filterRef: string;
  maxRow: number;
  maxColumn: number;
}

// 한 번 양보 사이에 해도 되는 일의 양(작업 단위). 셀 하나 ≈ 1단위, 긴 문자열은 16글자당 1단위를 더한다. 한 조각이 1~3 ms가 되도록 맞췄다.
const BIND_BUDGET = 1000;
const WIDTH_BUDGET = 1500;
const XML_BUDGET = 800;

// 시트 하나: append → 머리글·본문 서식 → (열 너비는 아래에서) — spreadsheet()의 for 안쪽과 같은 순서
function* buildSheetJob(title: string, input: Cell[][], formats: FormatRegistry): Job<BuiltSheet> {
  const rows: SheetCell[][] = [];
  let work = 0;
  for (const row of input) {
    const built = Array.from(row, (value) => bind(value, formats));
    rows.push(built);
    work += built.length;
    for (const cell of built) if (typeof cell.value === "string") work += cell.value.length >> 4;
    if (work >= BIND_BUDGET) {
      work = 0;
      yield "xlsx:bind";
    }
  }
  let minRow = 0;
  let maxRow = 0;
  let maxColumn = 0;
  rows.forEach((row, index) => {
    if (row.length === 0) return;
    if (minRow === 0) minRow = index + 1;
    maxRow = index + 1;
    maxColumn = Math.max(maxColumn, row.length);
  });
  // auto_filter.ref = sheet.dimensions (서식·빈 셀 채우기 전에 계산)
  const filterRef = maxRow === 0 ? "A1:A1" : `A${minRow}:${columnLetter(maxColumn)}${maxRow}`;

  const columns = Math.max(maxColumn, 1);
  const lastRow = Math.max(maxRow, 1);
  while (rows.length < lastRow) rows.push([]);
  for (let r = 0; r < lastRow; r++) {
    const row = rows[r];
    while (row.length < columns) row.push({ value: null, type: "n", format: 0, region: 0 });
    for (const cell of row) cell.region = r === 0 ? 1 : 2;
    work += columns;
    if (work >= BIND_BUDGET * 8) {
      work = 0;
      yield "xlsx:fill";
    }
  }
  rows.length = lastRow;
  return { title, rows, filterRef, maxRow: lastRow, maxColumn: columns };
}

// 스타일(cellXfs) 번호: 셀을 쓰는 순서대로 처음 보는 (영역, 서식)에 번호를 준다. 0번은 기본 서식.
class CellStyles {
  private ids = new Map<number, number>();
  xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" pivotButton="0" quotePrefix="0" xfId="0"/>'];
  idOf(region: 1 | 2, format: number): number {
    const key = format * 4 + region;
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.xfs.length;
      this.ids.set(key, id);
      this.xfs.push(
        region === 1
          ? `<xf numFmtId="${format}" fontId="1" fillId="2" borderId="0" pivotButton="0" quotePrefix="0" xfId="0"/>`
          : `<xf numFmtId="${format}" fontId="2" fillId="0" borderId="0" applyAlignment="1" pivotButton="0" quotePrefix="0" xfId="0"><alignment vertical="top" wrapText="1"/></xf>`,
      );
    }
    return id;
  }
}

function cellValueText(cell: SheetCell): string {
  const value = cell.value;
  if (cell.type === "d") return formatG16(toExcel(value as PyDateTime | PyDate | PyTime | PyTimedelta));
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return formatG16(value);
  if (value instanceof PyFloat) return formatG16(value.value);
  return escapeSheetText(String(value));
}

// openpyxl.cell._writer.lxml_write_cell
function cellXml(reference: string, style: number, cell: SheetCell): string {
  const type = cell.type === "s" ? "inlineStr" : cell.type === "d" ? "n" : cell.type;
  const attrs = cell.type === "f" ? `r="${reference}" s="${style}"` : `r="${reference}" s="${style}" t="${type}"`;
  if (cell.type !== "d" && (cell.value === null || cell.value === "")) return `<c ${attrs}></c>`;
  if (cell.type === "f") return `<c ${attrs}><f>${escapeSheetText((cell.value as string).slice(1))}</f><v></v></c>`;
  if (cell.type === "s") {
    const text = cell.value as string;
    const space = text !== pyStrip(text) ? ' xml:space="preserve"' : "";
    return `<c ${attrs}><is><t${space}>${escapeSheetText(text)}</t></is></c>`;
  }
  return `<c ${attrs}><v>${cellValueText(cell)}</v></c>`;
}

// 워크시트 xml을 UTF-8 바이트로. 본문은 전부 ASCII(비 ASCII는 문자 참조)이고 행 단위로 나눠 인코딩하므로 통째로 인코딩한 것과 바이트가 같다.
function* worksheetBytesJob(sheet: BuiltSheet, styles: CellStyles): Job<Uint8Array> {
  let work = 0;
  const widths: string[] = [];
  for (let c = 0; c < sheet.maxColumn; c++) {
    let width = 0;
    for (let r = 0; r < sheet.maxRow; r++) {
      const text = widthText(sheet.rows[r][c].value);
      width = Math.max(width, codePointLength(text));
      work += 1 + (text.length >> 4);
      if (work >= WIDTH_BUDGET) {
        work = 0;
        yield "xlsx:width";
      }
    }
    const fitted = Math.min(Math.max(width * 1.6, 16), 70);
    widths.push(`<col width="${formatG16(fitted)}" customWidth="1" min="${c + 1}" max="${c + 1}"/>`);
  }
  const letters: string[] = [];
  for (let c = 0; c < sheet.maxColumn; c++) letters.push(columnLetter(c + 1));

  const head =
    `<worksheet xmlns="${NS_MAIN}"><sheetPr><outlinePr summaryBelow="1" summaryRight="1"/><pageSetUpPr/></sheetPr>` +
    `<dimension ref="A1:${columnLetter(sheet.maxColumn)}${sheet.maxRow}"/>` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A1" sqref="A1"/></sheetView></sheetViews>' +
    '<sheetFormatPr baseColWidth="8" defaultRowHeight="15"/>' +
    `<cols>${widths.join("")}</cols><sheetData>`;
  const tail =
    `</sheetData><autoFilter ref="${sheet.filterRef}"/>` +
    '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/></worksheet>';

  const parts: Uint8Array[] = [];
  let size = 0;
  let pending: string[] = [head];
  work = 0;
  for (let r = 0; r < sheet.maxRow; r++) {
    const row = sheet.rows[r];
    const cells: string[] = new Array(row.length);
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      cells[c] = cellXml(`${letters[c]}${r + 1}`, styles.idOf(cell.region as 1 | 2, cell.format), cell);
      if (typeof cell.value === "string") work += cell.value.length >> 4;
    }
    pending.push(`<row r="${r + 1}">${cells.join("")}</row>`);
    work += row.length;
    if (work >= XML_BUDGET) {
      work = 0;
      const bytes = utf8(pending.join(""));
      parts.push(bytes);
      size += bytes.length;
      pending = [];
      yield "xlsx:rows";
    }
  }
  pending.push(tail);
  const last = utf8(pending.join(""));
  if (parts.length === 0) return last;
  parts.push(last);
  size += last.length;
  const out = new Uint8Array(size);
  let position = 0;
  let copied = 0;
  for (const part of parts) {
    out.set(part, position);
    position += part.length;
    copied += part.length;
    if (copied >= 4 * 1024 * 1024) {
      copied = 0;
      yield "xlsx:join";
    }
  }
  return out;
}

const INDEXED_COLORS =
  "00000000 00FFFFFF 00FF0000 0000FF00 000000FF 00FFFF00 00FF00FF 0000FFFF 00000000 00FFFFFF 00FF0000 0000FF00 000000FF 00FFFF00 00FF00FF 0000FFFF 00800000 00008000 00000080 00808000 00800080 00008080 00C0C0C0 00808080 009999FF 00993366 00FFFFCC 00CCFFFF 00660066 00FF8080 000066CC 00CCCCFF 00000080 00FF00FF 00FFFF00 0000FFFF 00800080 00800000 00008080 000000FF 0000CCFF 00CCFFFF 00CCFFCC 00FFFF99 0099CCFF 00FF99CC 00CC99FF 00FFCC99 003366FF 0033CCCC 0099CC00 00FFCC00 00FF9900 00FF6600 00666699 00969696 00003366 00339966 00003300 00333300 00993300 00993366 00333399 00333333"
    .split(" ")
    .map((rgb) => `<rgbColor rgb="${rgb}"/>`)
    .join("");

function stylesXml(formats: FormatRegistry, styles: CellStyles, hasBody: boolean): string {
  const numFmts =
    formats.custom.length === 0
      ? '<numFmts count="0"/>'
      : `<numFmts count="${formats.custom.length}">${formats.custom.map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeAttribute(code)}"/>`).join("")}</numFmts>`;
  const fonts = [
    '<font><name val="Calibri"/><family val="2"/><color theme="1"/><sz val="11"/><scheme val="minor"/></font>',
    '<font><name val="맑은 고딕"/><b val="1"/><color rgb="00FFFFFF"/></font>',
  ];
  if (hasBody) fonts.push('<font><name val="맑은 고딕"/><sz val="11"/></font>');
  return (
    `<styleSheet xmlns="${NS_MAIN}">${numFmts}<fonts count="${fonts.length}">${fonts.join("")}</fonts>` +
    '<fills count="3"><fill><patternFill/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="000058A6"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${styles.xfs.length}">${styles.xfs.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0" hidden="0"/></cellStyles>' +
    '<tableStyles count="0" defaultTableStyle="TableStyleMedium9" defaultPivotStyle="PivotStyleLight16"/>' +
    `<colors><indexedColors>${INDEXED_COLORS}</indexedColors></colors></styleSheet>`
  );
}

function quoteSheetName(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

function absoluteRange(ref: string): string {
  return ref.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");
}

function workbookXml(sheets: BuiltSheet[]): string {
  const sheetElements = sheets.map(
    (sheet, i) => `<sheet xmlns:r="${NS_REL}" name="${escapeAttribute(sheet.title)}" sheetId="${i + 1}" state="visible" r:id="rId${i + 1}"/>`,
  );
  const names = sheets.map(
    (sheet, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${escapeText(`${quoteSheetName(sheet.title)}!${absoluteRange(sheet.filterRef)}`)}</definedName>`,
  );
  return (
    `<workbook xmlns="${NS_MAIN}"><workbookPr/><workbookProtection/>` +
    '<bookViews><workbookView visibility="visible" minimized="0" showHorizontalScroll="1" showVerticalScroll="1" showSheetTabs="1" tabRatio="600" firstSheet="0" activeTab="0" autoFilterDateGrouping="1"/></bookViews>' +
    `<sheets>${sheetElements.join("")}</sheets><definedNames>${names.join("")}</definedNames><calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>`
  );
}

function workbookRelsXml(count: number): string {
  const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels: string[] = [];
  for (let i = 1; i <= count; i++) rels.push(`<Relationship Type="${type}/worksheet" Target="/xl/worksheets/sheet${i}.xml" Id="rId${i}"/>`);
  rels.push(`<Relationship Type="${type}/styles" Target="styles.xml" Id="rId${count + 1}"/>`);
  rels.push(`<Relationship Type="${type}/theme" Target="theme/theme1.xml" Id="rId${count + 2}"/>`);
  return `<Relationships xmlns="${NS_PKG_REL}">${rels.join("")}</Relationships>`;
}

const ROOT_RELS_XML =
  `<Relationships xmlns="${NS_PKG_REL}">` +
  '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml" Id="rId1"/>' +
  '<Relationship Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml" Id="rId2"/>' +
  '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml" Id="rId3"/>' +
  "</Relationships>";

function contentTypesXml(count: number): string {
  const sheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
  const overrides = [
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
  ];
  for (let i = 1; i <= count; i++) overrides.push(`<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${sheetType}"/>`);
  overrides.push('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>');
  return (
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `${overrides.join("")}</Types>`
  );
}

const APP_XML =
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel Compatible / Openpyxl 3.1.5</Application><AppVersion>3.1</AppVersion></Properties>';

// make_reproducible을 거친 뒤의 값 (created·modified = 2000-01-01T00:00:00Z)
const CORE_XML =
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">openpyxl</dc:creator>' +
  '<dcterms:created xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="dcterms:W3CDTF">2000-01-01T00:00:00Z</dcterms:created>' +
  '<dcterms:modified xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="dcterms:W3CDTF">2000-01-01T00:00:00Z</dcterms:modified></cp:coreProperties>';

// openpyxl.writer.theme.theme_xml (10140바이트, UTF-8) — raw deflate를 base64로 내장
const THEME_DEFLATED_BASE64 =
  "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";

let themeCache: Uint8Array | null = null;

// 바뀌지 않는 바이트라 한 번만 풀어 둔다 (쓰는 쪽은 복사만 하고 고치지 않는다)
function themeXml(): Uint8Array {
  if (themeCache) return themeCache;
  const binary = atob(THEME_DEFLATED_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  themeCache = inflateSync(bytes);
  return themeCache;
}

// 모든 통합 문서에 똑같이 들어가는 파트는 압축·crc를 한 번만 계산해 둔다
const staticPacked = new Map<string, PackedData>();

function staticEntry(name: string, data: Uint8Array): ZipEntry {
  let packed = staticPacked.get(name);
  if (!packed) {
    packed = { compressed: deflateRaw(data), crc: crc32(data) };
    staticPacked.set(name, packed);
  }
  return { name, data, packed };
}

type SheetInput = Map<string, Cell[][]> | Array<[string, Cell[][]]>;

// generate_mock_inputs.spreadsheet(path, sheets, source_type, year, classification, round_no, batch_key) + make_reproducible(path)
export function* spreadsheetBytesJob(
  sheets: SheetInput,
  sourceType: string,
  year: number,
  classification: string,
  roundNo = 1,
  batchKey: string | null = null,
): Job<Uint8Array> {
  const merged = new Map<string, Cell[][]>(sheets);
  merged.set("Meta", [
    ["key", "value"],
    ["schema_version", "contoso-source-v2"],
    ["source_type", sourceType],
    ["batch_key", batchKey || `${year}-${roundNo}`],
    ["data_classification", classification],
  ]);

  const formats = new FormatRegistry();
  const built: BuiltSheet[] = [];
  for (const [name, rows] of merged) {
    built.push(yield* buildSheetJob(sheetTitle(built.map((sheet) => sheet.title), name), rows, formats));
  }

  const styles = new CellStyles();
  const sheetXmls: Uint8Array[] = [];
  for (const sheet of built) {
    sheetXmls.push(yield* worksheetBytesJob(sheet, styles));
    yield "xlsx:sheet";
  }
  const hasBody = built.some((sheet) => sheet.maxRow > 1);

  const entries: ZipEntry[] = [
    staticEntry("docProps/app.xml", utf8(APP_XML)),
    staticEntry("docProps/core.xml", utf8(CORE_XML)),
    staticEntry("xl/theme/theme1.xml", themeXml()),
  ];
  sheetXmls.forEach((data, i) => entries.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data }));
  entries.push(
    { name: "xl/styles.xml", data: utf8(stylesXml(formats, styles, hasBody)) },
    staticEntry("_rels/.rels", utf8(ROOT_RELS_XML)),
    { name: "xl/workbook.xml", data: utf8(workbookXml(built)) },
    { name: "xl/_rels/workbook.xml.rels", data: utf8(workbookRelsXml(built.length)) },
    { name: "[Content_Types].xml", data: utf8(contentTypesXml(built.length)) },
  );
  return yield* writeZipJob(entries);
}

export function spreadsheetBytes(
  sheets: SheetInput,
  sourceType: string,
  year: number,
  classification: string,
  roundNo = 1,
  batchKey: string | null = null,
): Uint8Array {
  return runSync(spreadsheetBytesJob(sheets, sourceType, year, classification, roundNo, batchKey));
}

// convert_real_inputs.CORE_TIME — created/modified 값을 2000-01-01T00:00:00Z로 바꾼다
const CORE_TIME = /(<dcterms:(?:created|modified)\b[^>]*>)[^<]*(<\/dcterms:(?:created|modified)>)/g;

// docProps/core.xml 바이트에서 시각만 고정한다 (docx 쓰기도 같이 쓴다). 이 파트는 늘 수백 바이트라 양보 자리가 필요 없다.
export function fixCoreTime(data: Uint8Array): Uint8Array {
  // Python은 바이트에 정규식을 쓴다. 바이트 1:1 대응을 위해 latin-1로 읽고 쓴다.
  const text = Array.from(data, (byte) => String.fromCharCode(byte)).join("");
  const replaced = text.replace(CORE_TIME, (_match, open: string, close: string) => `${open}2000-01-01T00:00:00Z${close}`);
  return Uint8Array.from(replaced, (char) => char.charCodeAt(0));
}

// convert_real_inputs.make_reproducible: 항목 순서·압축 방식은 그대로, 항목 시각·create_system·external_attr를 고정해 다시 쓴다
export function* makeReproducibleJob(bytes: Uint8Array): Job<Uint8Array> {
  const read = yield* readZipJob(bytes);
  const entries = read.map((entry): ZipEntry => (entry.name === "docProps/core.xml" ? { ...entry, data: fixCoreTime(entry.data) } : entry));
  return yield* writeZipJob(entries);
}

export function makeReproducible(bytes: Uint8Array): Uint8Array {
  return runSync(makeReproducibleJob(bytes));
}
