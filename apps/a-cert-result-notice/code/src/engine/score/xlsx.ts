// openpyxl 3.1.5 읽기 전용(read_only=True, data_only=False)이 .xlsx 한 칸 한 칸을 읽는 방식을 그대로 옮긴다.
// 행 채우기(빈 행·열 맞춤), 날짜 서식 칸, 인라인 문자열, 공유 문자열, 수식 칸의 처리까지 같다.

import { unzipSync, strFromU8 } from "fflate";
import { PyDate, PyDateTime, PyFloat, PyOpaque, type Cell } from "./pyText.ts";
import { runSync, type Steps } from "./steps.ts";
import { parseXml, parseXmlSteps, type XmlElement } from "./xml.ts";

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxError";
  }
}

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const XLSM_TYPE = "application/vnd.ms-excel.sheet.macroEnabled.main+xml";
const XLTX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml";
const XLTM_TYPE = "application/vnd.ms-excel.template.macroEnabled.main+xml";
const SHARED_STRINGS_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";

// ── 기본 서식표(openpyxl.styles.numbers.BUILTIN_FORMATS) ──
const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: '"$"#,##0_);("$"#,##0)',
  6: '"$"#,##0_);[Red]("$"#,##0)',
  7: '"$"#,##0.00_);("$"#,##0.00)',
  8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  37: "#,##0_);(#,##0)",
  38: "#,##0_);[Red](#,##0)",
  39: "#,##0.00_);(#,##0.00)",
  40: "#,##0.00_);[Red](#,##0.00)",
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_)_("$"* \\(#,##0.00\\)_("$"* "-"??_)_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mmss.0",
  48: "##0.0E+0",
  49: "@",
};

const STRIP_RE = /".*?"|\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]/g;
const DATE_CHAR_RE = /(?<![_\\])[dmhysDMHYS]/;
const TIMEDELTA_RE = /\[hh?\](:mm(:ss(\.0*)?)?)?|\[mm?\](:ss(\.0*)?)?|\[ss?\](\.0*)?/i;

function isDateFormat(format: string | null): boolean {
  if (format === null) return false;
  const first = format.split(";")[0]!;
  return DATE_CHAR_RE.test(first.replace(STRIP_RE, ""));
}

function isTimedeltaFormat(format: string | null): boolean {
  if (format === null) return false;
  return TIMEDELTA_RE.test(format.split(";")[0]!);
}

// ── Python 숫자 읽기(int() / float()) ──
function pyInt(value: string): bigint {
  const trimmed = value.replace(/^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, "");
  if (!/^[+-]?\d+(?:_\d+)*$/.test(trimmed)) throw new XlsxError(`invalid literal for int() with base 10: '${value}'`);
  return BigInt(trimmed.replace(/_/g, ""));
}

function pyFloat(value: string): number {
  const trimmed = value.trim();
  if (!/^[+-]?(?:\d+(?:_\d+)*(?:\.(?:\d+(?:_\d+)*)?)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+(?:_\d+)*)?$/.test(trimmed)) {
    throw new XlsxError(`could not convert string to float: '${value}'`);
  }
  return Number(trimmed.replace(/_/g, ""));
}

function castNumber(value: string): bigint | PyFloat {
  if (value.includes(".") || value.includes("E") || value.includes("e")) return new PyFloat(pyFloat(value));
  return pyInt(value);
}

// ── 날짜 ──
const WINDOWS_EPOCH_MS = Date.UTC(1899, 11, 30);
const MAC_EPOCH_MS = Date.UTC(1904, 0, 1);
const DAY_MS = 86_400_000;
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

class DateOverflow extends Error {}

function utcFromYear(year: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, 0, 1);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

const PY_MIN_MS = utcFromYear(1);
const PY_MAX_MS = utcFromYear(10000) - 1;

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

function timedeltaText(totalMicroseconds: number): string {
  const negative = totalMicroseconds < 0;
  let remaining = Math.abs(totalMicroseconds);
  const microseconds = remaining % 1_000_000;
  remaining = (remaining - microseconds) / 1_000_000;
  const seconds = remaining % 60;
  remaining = (remaining - seconds) / 60;
  const minutes = remaining % 60;
  remaining = (remaining - minutes) / 60;
  const hours = remaining % 24;
  const days = (remaining - hours) / 24;
  const signedDays = negative ? -days : days;
  let out = "";
  const dayPart = negative && (hours || minutes || seconds || microseconds) ? -days - 1 : signedDays;
  let h = hours;
  let m = minutes;
  let s = seconds;
  let us = microseconds;
  if (negative && (hours || minutes || seconds || microseconds)) {
    const complement = DAY_MS * 1000 - (((hours * 60 + minutes) * 60 + seconds) * 1_000_000 + microseconds);
    us = complement % 1_000_000;
    let rest = (complement - us) / 1_000_000;
    s = rest % 60;
    rest = (rest - s) / 60;
    m = rest % 60;
    h = (rest - m) / 60;
  }
  if (dayPart !== 0) out += `${dayPart} day${Math.abs(dayPart) === 1 ? "" : "s"}, `;
  out += `${h}:${pad(m, 2)}:${pad(s, 2)}`;
  if (us) out += `.${pad(us, 6)}`;
  return out;
}

function fromExcel(raw: bigint | PyFloat, epochMs: number, timedelta: boolean): Cell {
  const value = typeof raw === "bigint" ? Number(raw) : raw.value;
  if (!Number.isFinite(value)) throw new DateOverflow();
  if (timedelta) {
    const micro = roundHalfEven(value * DAY_MS * 1000);
    if (Math.abs(micro) > 999_999_999 * DAY_MS * 1000) throw new DateOverflow();
    const rounded = micro % 1000 === 0 ? micro : roundHalfEven(micro / 1000) * 1000;
    return new PyOpaque(timedeltaText(rounded));
  }
  let day = Math.floor(value);
  const fraction = value - day;
  const diffMs = roundHalfEven(fraction * 86400 * 1000);
  if (value >= 0 && value < 1 && diffMs < DAY_MS) {
    const totalSeconds = Math.floor(diffMs / 1000);
    const microsecond = (diffMs % 1000) * 1000;
    const text = `${pad(Math.floor(totalSeconds / 3600), 2)}:${pad(Math.floor((totalSeconds % 3600) / 60), 2)}:${pad(totalSeconds % 60, 2)}`;
    return new PyOpaque(microsecond ? `${text}.${pad(microsecond, 6)}` : text);
  }
  if (value > 0 && value < 60 && epochMs === WINDOWS_EPOCH_MS) day += 1;
  const total = epochMs + day * DAY_MS + diffMs;
  if (!(total >= PY_MIN_MS && total <= PY_MAX_MS)) throw new DateOverflow();
  const date = new Date(total);
  return new PyDateTime(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds() * 1000,
  );
}

const ISO_REGEX = /^((\d{4})-(\d{2})-(\d{2}))?T?((\d{2}):(\d{2})(:(\d{2})(\.\d{1,3})?)?)?Z?/;
const ISO_DURATION = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,3})?)S)?/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function fromIso8601(formatted: string): Cell {
  if (formatted === "") return null;
  const match = ISO_REGEX.exec(formatted);
  if (match && match.slice(1).some((group) => group !== undefined && group !== "")) {
    const hasDate = match[1] !== undefined && match[1] !== "";
    const hasTime = match[5] !== undefined && match[5] !== "";
    const year = hasDate ? Number(match[2]) : 0;
    const month = hasDate ? Number(match[3]) : 0;
    const day = hasDate ? Number(match[4]) : 0;
    const hour = hasTime ? Number(match[6]) : 0;
    const minute = hasTime ? Number(match[7]) : 0;
    const second = match[9] !== undefined ? Number(match[9]) : 0;
    const microsecond = match[10] !== undefined ? Math.trunc(Number(match[10]) * 1_000_000) : 0;
    if (hour > 23 || minute > 59 || second > 59) throw new XlsxError("time out of range");
    if (hasDate) {
      if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) throw new XlsxError("day is out of range for month");
    }
    if (!hasDate) {
      const text = `${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}`;
      return new PyOpaque(microsecond ? `${text}.${pad(microsecond, 6)}` : text);
    }
    if (!hasTime) return new PyDate(year, month, day);
    return new PyDateTime(year, month, day, hour, minute, second, microsecond);
  }
  const duration = ISO_DURATION.exec(formatted);
  if (duration && duration.slice(1).some((group) => group !== undefined)) {
    const hours = Number(duration[1] ?? 0);
    const minutes = Number(duration[2] ?? 0);
    const seconds = Number(duration[3] ?? 0);
    return new PyOpaque(timedeltaText(roundHalfEven(((hours * 60 + minutes) * 60 + seconds) * 1_000_000)));
  }
  return null;
}

// ── 좌표 ──
function columnIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let index = 0;
  for (const ch of upper) index = index * 26 + (ch.charCodeAt(0) - 64);
  if (index < 1 || index > 18278) throw new XlsxError(`${letters} is not a valid column name. Column names are from A to ZZZ`);
  return index;
}

function coordinateToTuple(coordinate: string): [number, number] {
  const match = /^[$]?([A-Za-z]{1,3})[$]?(\d+)$/.exec(coordinate);
  if (!match) throw new XlsxError(`${coordinate} is not a valid coordinate or range`);
  const row = Number(match[2]);
  if (row === 0) throw new XlsxError("There is no row 0");
  return [row, columnIndex(match[1]!)];
}

/** openpyxl.utils.cell.range_boundaries 중 시트 크기 표기에 쓰이는 형태: "A1" 또는 "A1:C5" */
function rangeBoundaries(ref: string): [number, number, number, number] {
  const trimmed = ref.trim().toUpperCase();
  const match = /^(?:([$]?[A-Z]{1,3})([$]?\d+))(?::([$]?[A-Z]{1,3})([$]?\d+))?$/.exec(trimmed);
  if (!match) throw new XlsxError(`${ref} is not a valid coordinate or range`);
  const minCol = columnIndex(match[1]!.replace("$", ""));
  const minRow = Number(match[2]!.replace("$", ""));
  if (match[3] === undefined) return [minCol, minRow, minCol, minRow];
  return [minCol, minRow, columnIndex(match[3].replace("$", "")), Number(match[4]!.replace("$", ""))];
}

// ── 압축 묶음 ──
class Archive {
  files: Record<string, Uint8Array>;
  constructor(bytes: Uint8Array) {
    try {
      this.files = unzipSync(bytes);
    } catch (error) {
      throw new XlsxError(`File is not a zip file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  has(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.files, name);
  }
  read(name: string): string {
    const data = this.files[name];
    if (data === undefined || !Object.prototype.hasOwnProperty.call(this.files, name)) {
      throw new XlsxError(`There is no item named '${name}' in the archive`);
    }
    return strFromU8(data);
  }
}

function posixNormalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else out.push("..");
    } else out.push(part);
  }
  return (path.startsWith("/") ? "/" : "") + out.join("/");
}

function relsPath(path: string): string {
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash);
  const name = slash < 0 ? path : path.slice(slash + 1);
  return folder === "" ? `_rels/${name}.rels` : `${folder}/_rels/${name}.rels`;
}

function dependents(archive: Archive, filename: string): Map<string, { type: string; target: string; external: boolean }> {
  const root = parseXml(archive.read(filename));
  const slash = filename.lastIndexOf("/");
  const folder = slash < 0 ? "" : filename.slice(0, slash);
  const parentSlash = folder.lastIndexOf("/");
  const parent = parentSlash < 0 ? "" : folder.slice(0, parentSlash);
  const result = new Map<string, { type: string; target: string; external: boolean }>();
  for (const rel of root.children) {
    if (rel.name !== "Relationship") continue;
    const id = rel.attrs.get("Id");
    const target = rel.attrs.get("Target");
    if (id === undefined || target === undefined) throw new XlsxError(`${filename} contains invalid dependency definitions`);
    const external = rel.attrs.get("TargetMode") === "External";
    let resolved = target;
    if (!external) {
      if (target.startsWith("/")) resolved = target.slice(1);
      else resolved = posixNormalize(parent === "" ? target : `${parent}/${target}`);
    }
    result.set(id, { type: rel.attrs.get("Type") ?? "", target: resolved, external });
  }
  return result;
}

// ── 문자열 ──
function lastText(element: XmlElement): string | null {
  let found: string | null = null;
  for (const child of element.children) {
    if (child.ns === MAIN_NS && child.name === "t") found = child.text;
  }
  return found;
}

/** openpyxl.cell.text.Text.content: 평문 <t> + 서식 조각 <r><t> 이어붙이기 */
function textContent(element: XmlElement): string {
  const pieces: string[] = [];
  const plain = lastText(element);
  if (plain !== null) pieces.push(plain);
  for (const child of element.children) {
    if (child.ns === MAIN_NS && child.name === "r") {
      const piece = lastText(child);
      if (piece !== null) pieces.push(piece);
    }
  }
  return pieces.join("");
}

function* readSharedStringsSteps(xml: string): Steps<string[]> {
  const root = yield* parseXmlSteps(xml);
  const strings: string[] = [];
  const walk = (element: XmlElement): void => {
    for (const child of element.children) {
      if (child.ns === MAIN_NS && child.name === "si") strings.push(textContent(child).replaceAll("x005F_", ""));
      else walk(child);
    }
  };
  if (root.ns === MAIN_NS && root.name === "si") strings.push(textContent(root).replaceAll("x005F_", ""));
  else walk(root);
  return strings;
}

// ── 서식(날짜 칸 찾기) ──
function dateStyleIndexes(xml: string): { date: Set<number>; timedelta: Set<number> } {
  const date = new Set<number>();
  const timedelta = new Set<number>();
  const root = parseXml(xml);
  const custom = new Map<number, string>();
  const numFmts = root.children.find((child) => child.name === "numFmts");
  if (numFmts) {
    for (const entry of numFmts.children) {
      if (entry.name !== "numFmt") continue;
      const id = entry.attrs.get("numFmtId");
      const code = entry.attrs.get("formatCode");
      if (id !== undefined && code !== undefined) custom.set(Number(id), code);
    }
  }
  const cellXfs = root.children.find((child) => child.name === "cellXfs");
  if (!cellXfs) return { date, timedelta };
  let index = 0;
  for (const xf of cellXfs.children) {
    if (xf.name !== "xf") continue;
    const numFmtId = Number(xf.attrs.get("numFmtId") ?? "0");
    const format = custom.has(numFmtId) ? custom.get(numFmtId)! : (BUILTIN_FORMATS[numFmtId] ?? null);
    if (isDateFormat(format)) date.add(index);
    if (isTimedeltaFormat(format)) timedelta.add(index);
    index++;
  }
  return { date, timedelta };
}

// ── 워크시트 ──
interface ParsedCell {
  row: number;
  column: number;
  value: Cell;
}

interface SheetContext {
  sharedStrings: string[];
  dateFormats: Set<number>;
  timedeltaFormats: Set<number>;
  epochMs: number;
}

function findText(element: XmlElement, name: string): string | undefined {
  const child = element.children.find((candidate) => candidate.ns === MAIN_NS && candidate.name === name);
  return child === undefined ? undefined : child.text;
}

function parseCell(element: XmlElement, state: { rowCounter: number; colCounter: number }, context: SheetContext): ParsedCell {
  let dataType = element.attrs.get("t") ?? "n";
  const coordinate = element.attrs.get("r");
  const styleAttr = element.attrs.get("s");
  const styleId = styleAttr ? Number(pyInt(styleAttr)) : 0;
  let value: Cell;
  if (dataType === "inlineStr") value = null;
  else {
    const raw = findText(element, "v");
    value = raw === undefined || raw === "" ? null : raw;
  }
  let row: number;
  let column: number;
  if (coordinate) {
    [row, column] = coordinateToTuple(coordinate);
    state.colCounter = column;
  } else {
    state.colCounter += 1;
    row = state.rowCounter;
    column = state.colCounter;
  }
  const formula = element.children.find((child) => child.ns === MAIN_NS && child.name === "f");
  if (formula !== undefined) {
    const formulaType = formula.attrs.get("t");
    if (formulaType === "array") value = new PyOpaque("<openpyxl.worksheet.formula.ArrayFormula object>");
    else if (formulaType === "dataTable") value = new PyOpaque("<openpyxl.worksheet.formula.DataTableFormula object>");
    else value = `=${formula.text}`;
  } else if (value !== null) {
    const raw = value as string;
    if (dataType === "n") {
      const number = castNumber(raw);
      if (context.dateFormats.has(styleId)) {
        try {
          value = fromExcel(number, context.epochMs, context.timedeltaFormats.has(styleId));
        } catch (error) {
          if (!(error instanceof DateOverflow)) throw error;
          value = "#VALUE!";
        }
      } else value = number;
    } else if (dataType === "s") {
      const index = Number(pyInt(raw));
      const shared = context.sharedStrings[index < 0 ? context.sharedStrings.length + index : index];
      if (shared === undefined) throw new XlsxError("list index out of range");
      value = shared;
    } else if (dataType === "b") {
      value = pyInt(raw) !== 0n;
    } else if (dataType === "d") {
      value = fromIso8601(raw);
    }
  } else if (dataType === "inlineStr") {
    const inline = element.children.find((child) => child.ns === MAIN_NS && child.name === "is");
    if (inline !== undefined) {
      dataType = "s";
      value = textContent(inline);
    }
  }
  return { row, column, value };
}

function* parseRows(root: XmlElement, context: SheetContext): Generator<[number, ParsedCell[]]> {
  const state = { rowCounter: 0, colCounter: 0 };
  const stack: XmlElement[][] = [root.children];
  const cursor: number[] = [0];
  while (stack.length > 0) {
    const level = stack[stack.length - 1]!;
    const position = cursor[cursor.length - 1]!;
    if (position >= level.length) {
      stack.pop();
      cursor.pop();
      continue;
    }
    cursor[cursor.length - 1] = position + 1;
    const element = level[position]!;
    if (element.ns === MAIN_NS && element.name === "row") {
      const rowAttr = element.attrs.get("r");
      if (rowAttr !== undefined) {
        try {
          state.rowCounter = Number(pyInt(rowAttr));
        } catch {
          const asFloat = pyFloat(rowAttr);
          if (!Number.isInteger(asFloat)) throw new XlsxError(`${rowAttr} is not a valid row number`);
          state.rowCounter = asFloat;
        }
      } else state.rowCounter += 1;
      state.colCounter = 0;
      yield [state.rowCounter, element.children.map((child) => parseCell(child, state, context))];
    } else if (element.children.length > 0) {
      stack.push(element.children);
      cursor.push(0);
    }
  }
}

export class Worksheet {
  title: string;
  private readonly root: XmlElement;
  private readonly context: SheetContext;
  private maxColumn: number | null = null;
  private maxRow: number | null = null;

  constructor(title: string, xml: string, context: SheetContext, parsedRoot?: XmlElement) {
    this.title = title;
    this.context = context;
    const root = parsedRoot ?? parseXml(xml);
    this.root = root;
    const dimension = this.findDimension(root);
    if (dimension !== null) {
      this.maxColumn = dimension[2];
      this.maxRow = dimension[3];
    }
  }

  /** new Worksheet(...)와 같은 결과. XML 해석 중간에 양보 지점(yield)이 있다 */
  static *createSteps(title: string, xml: string, context: SheetContext): Steps<Worksheet> {
    const root = yield* parseXmlSteps(xml);
    return new Worksheet(title, xml, context, root);
  }

  private findDimension(root: XmlElement): [number, number, number, number] | null {
    for (const child of root.children) {
      if (child.ns === MAIN_NS && child.name === "dimension") {
        const ref = child.attrs.get("ref");
        if (ref === undefined) throw new XlsxError("dimension 요소에 ref가 없습니다.");
        return rangeBoundaries(ref);
      }
      if (child.ns === MAIN_NS && child.name === "sheetData") return null;
    }
    return null;
  }

  /** ws.iter_rows(values_only=True)와 같은 결과(행마다 칸 배열) */
  iterRows(): Cell[][] {
    return runSync(this.iterRowsSteps());
  }

  /** iterRows와 같은 결과. 256행마다 양보 지점(yield)이 있다 */
  *iterRowsSteps(): Steps<Cell[][]> {
    const maxCol = this.maxColumn;
    const maxRow = this.maxRow;
    const emptyRow = (): Cell[] => (maxCol !== null ? new Array<Cell>(maxCol).fill(null) : []);
    const rows: Cell[][] = [];
    let counter = 1;
    let idx = 1;
    let ticks = 0;
    for (const [rowIdx, cells] of parseRows(this.root, this.context)) {
      if ((++ticks & 255) === 0) yield;
      idx = rowIdx;
      if (maxRow !== null && idx > maxRow) break;
      while (counter < idx) {
        counter++;
        rows.push(emptyRow());
        if ((++ticks & 255) === 0) yield;
      }
      if (counter <= idx) {
        rows.push(this.getRow(cells, maxCol));
        counter++;
      }
    }
    if (maxRow !== null && maxRow < idx) {
      for (; counter < maxRow + 1; counter++) {
        rows.push(emptyRow());
        if ((++ticks & 255) === 0) yield;
      }
    }
    return rows;
  }

  private getRow(cells: ParsedCell[], maxCol: number | null): Cell[] {
    if (cells.length === 0 && !maxCol) return [];
    const width = maxCol ?? cells[cells.length - 1]!.column;
    const row = new Array<Cell>(width).fill(null);
    for (const cell of cells) {
      if (cell.column >= 1 && cell.column <= width) row[cell.column - 1] = cell.value;
    }
    return row;
  }
}

export class Workbook {
  sheetnames: string[] = [];
  private readonly sheets: Worksheet[] = [];

  add(sheet: Worksheet): void {
    this.sheets.push(sheet);
    this.sheetnames.push(sheet.title);
  }

  sheet(title: string): Worksheet {
    const found = this.sheets.find((sheet) => sheet.title === title);
    if (found === undefined) throw new XlsxError(`Worksheet ${title} does not exist.`);
    return found;
  }
}

export function loadWorkbook(bytes: Uint8Array): Workbook {
  return runSync(loadWorkbookSteps(bytes));
}

/** loadWorkbook과 같은 결과. 압축 풀기 · 공유 문자열 · 시트마다 양보 지점(yield)이 있다 */
export function* loadWorkbookSteps(bytes: Uint8Array): Steps<Workbook> {
  const archive = new Archive(bytes);
  yield;
  const manifest = parseXml(archive.read("[Content_Types].xml"));
  const overrides = manifest.children.filter((child) => child.name === "Override");
  const defaults = manifest.children.filter((child) => child.name === "Default");
  const findOverride = (contentType: string) => overrides.find((entry) => entry.attrs.get("ContentType") === contentType);

  let sharedStrings: string[] = [];
  const sharedPart = findOverride(SHARED_STRINGS_TYPE);
  if (sharedPart !== undefined) sharedStrings = yield* readSharedStringsSteps(archive.read((sharedPart.attrs.get("PartName") ?? "").slice(1)));

  let workbookPartName: string | undefined;
  for (const contentType of [XLTM_TYPE, XLTX_TYPE, XLSM_TYPE, XLSX_TYPE]) {
    const part = findOverride(contentType);
    if (part !== undefined) {
      workbookPartName = (part.attrs.get("PartName") ?? "").slice(1);
      break;
    }
  }
  if (workbookPartName === undefined) {
    const known = new Set([XLTM_TYPE, XLTX_TYPE, XLSM_TYPE, XLSX_TYPE]);
    if (defaults.some((entry) => known.has(entry.attrs.get("ContentType") ?? ""))) workbookPartName = "xl/workbook.xml";
    else throw new XlsxError("File contains no valid workbook part");
  }

  const workbookRoot = parseXml(archive.read(workbookPartName));
  const rels = dependents(archive, relsPath(workbookPartName));
  let epochMs = WINDOWS_EPOCH_MS;
  const workbookPr = workbookRoot.children.find((child) => child.name === "workbookPr");
  if (workbookPr !== undefined) {
    const flag = workbookPr.attrs.get("date1904");
    if (flag !== undefined && ["1", "true"].includes(flag.trim().toLowerCase())) epochMs = MAC_EPOCH_MS;
  }

  const styleName = "xl/styles.xml";
  let dateFormats = new Set<number>();
  let timedeltaFormats = new Set<number>();
  if (archive.has(styleName)) {
    const styles = dateStyleIndexes(archive.read(styleName));
    dateFormats = styles.date;
    timedeltaFormats = styles.timedelta;
  }
  const context: SheetContext = { sharedStrings, dateFormats, timedeltaFormats, epochMs };

  const workbook = new Workbook();
  const sheetsElement = workbookRoot.children.find((child) => child.name === "sheets");
  for (const sheet of sheetsElement ? sheetsElement.children : []) {
    if (sheet.name !== "sheet") continue;
    const name = sheet.attrs.get("name");
    if (name === undefined) throw new XlsxError("sheet 요소에 name이 없습니다.");
    const id = sheet.attrs.get(`{${REL_NS}}id`) ?? sheet.attrs.get("id");
    if (!id) continue;
    const rel = rels.get(id);
    if (rel === undefined) throw new XlsxError(`'${id}'`);
    if (!archive.has(rel.target)) continue;
    if (rel.type.includes("chartsheet")) continue;
    workbook.add(yield* Worksheet.createSteps(name, archive.read(rel.target), context));
  }
  return workbook;
}
