// openpyxl 3.1.5 load_workbook(path, read_only=…, data_only=…) 의 읽기 동작을 그대로 옮긴 것.
// 순수 JS(DOMParser 미사용). 쓰기·스타일·차트·이미지·정의된 이름·외부 링크는 읽지 않는다 (변환기가 쓰지 않는다).
//
// 무거운 단계(공유 문자열·스타일·시트 XML 파싱·전체 모드 시트 만들기)는 Job(제너레이터)으로 구현하고 곳곳에서 양보한다.
// loadWorkbook 같은 동기 함수는 그 Job을 끝까지 돌린 결과라 값·오류가 같다.
//
// 같은 파일을 여러 번 여는 파이프라인을 위해 file.bytes(Uint8Array) 객체 단위로 "바뀌지 않는" 중간 결과(zip 항목 표,
// 공유 문자열·스타일, 시트별 행·dimension)를 WeakMap에 둔다. 성공한 결과만 담으므로 실패는 매번 같은 오류로 다시 난다.
// 통합 문서·시트 객체(FullSheet처럼 호출하면 바뀌는 것)는 캐시하지 않고 load마다 캐시된 부품으로 새로 만든다.
// 규칙: 한 번 열어 본 bytes의 내용을 나중에 바꾸지 않는다(바꾸려면 새 배열을 만든다).
import { PyDate, PyDateTime, PyFloat, PyTime, PyTimedelta, dateFromOrdinal, pyFloat } from "./pyvalue.ts";
import type { Cell } from "./pyvalue.ts";
import { XlsxOpenError, suffixOf } from "./types.ts";
import type { MergedRange, Workbook, Worksheet } from "./types.ts";
import { localName, parseXmlBytesJob } from "./xml.ts";
import type { XmlNode } from "./xml.ts";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";
import { openZip } from "./zipRead.ts";
import type { ZipArchive } from "./zipRead.ts";

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ROW_TAG = `{${MAIN_NS}}row`;
const CELL_VALUE_TAG = `{${MAIN_NS}}v`;
const FORMULA_TAG = `{${MAIN_NS}}f`;
const INLINE_STRING_TAG = `{${MAIN_NS}}is`;
const SI_TAG = `{${MAIN_NS}}si`;
const DIMENSION_TAG = `{${MAIN_NS}}dimension`;
const DATA_TAG = `{${MAIN_NS}}sheetData`;
const MERGE_TAG = `{${MAIN_NS}}mergeCells`;
const HYPERLINKS_TAG = `{${MAIN_NS}}hyperlinks`;

const XLTM = "application/vnd.ms-excel.template.macroEnabled.main+xml";
const XLTX = "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml";
const XLSM = "application/vnd.ms-excel.sheet.macroEnabled.main+xml";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const SHARED_STRINGS = "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";
const SUPPORTED_FORMATS = [".xlsx", ".xlsm", ".xltx", ".xltm"];

const MAX_ROW = 1048576;
const MAX_COL = 18278;

// ───────────────────────── Python 흉내 ─────────────────────────

// Python int(str)
function pyInt(text: string): number {
  // 셀 좌표·인덱스는 대부분 숫자만 있는 짧은 문자열이다: 정규식 없이 바로 푼다
  const length = text.length;
  if (length > 0 && length <= 15) {
    let i = 0;
    for (; i < length; i++) {
      const code = text.charCodeAt(i);
      if (code < 48 || code > 57) break;
    }
    if (i === length) return Number(text);
  }
  const stripped = text.trim();
  if (!/^[+-]?\d+(?:_\d+)*$/.test(stripped)) throw new Error(`invalid literal for int() with base 10: '${text}'`);
  return Number(stripped.replace(/_/g, "")) || 0;
}

class PyOverflowError extends Error {}

function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

// ───────────────────────── 좌표 ─────────────────────────

// 성공한 결과만 기억한다. 오류 객체는 실패할 때만 만든다(스택을 잡는 비용이 셀마다 들었다)
const columnIndexCache = new Map<string, number>();

function columnIndexFromString(col: string): number {
  const known = columnIndexCache.get(col);
  if (known !== undefined) return known;
  const bad = (): Error => new Error(`'${col}' is not a valid column name. Column names are from A to ZZZ`);
  if (col.length > 3) throw bad();
  let index = 0;
  let power = 1;
  for (let i = col.length - 1; i >= 0; i--) {
    const code = col.charCodeAt(i) & ~0x20;
    if (code < 65 || code > 90) throw bad();
    index += (code - 64) * power;
    power *= 26;
  }
  if (!(index > 0 && index < MAX_COL + 1)) throw bad();
  columnIndexCache.set(col, index);
  return index;
}

// openpyxl.utils.cell.coordinate_to_tuple: 첫 숫자 앞까지가 열, 나머지가 행
function coordinateToTuple(coordinate: string): [number, number] {
  let idx = 0;
  for (; idx < coordinate.length; idx++) {
    const code = coordinate.charCodeAt(idx);
    if (code >= 48 && code <= 57) break;
  }
  if (idx >= coordinate.length) idx = coordinate.length - 1;
  return [pyInt(coordinate.slice(idx)), columnIndexFromString(coordinate.slice(0, idx))];
}

const ABSOLUTE_RE = /^\$?([A-Za-z]{1,3})?\$?(\d+)?(:\$?([A-Za-z]{1,3})?\$?(\d+)?)?$/;

type Bounds = [number | null, number | null, number | null, number | null]; // minCol, minRow, maxCol, maxRow

// openpyxl.utils.cell.range_boundaries
function rangeBoundaries(rangeString: string): Bounds {
  const m = ABSOLUTE_RE.exec(rangeString);
  const msg = `${rangeString} is not a valid coordinate or range`;
  if (!m) throw new Error(msg);
  const [, minColText, minRowText, sep, maxColText, maxRowText] = m;
  if (sep) {
    const cols = [minColText, maxColText];
    const rows = [minRowText, maxRowText];
    const allCols = cols.every((x) => x);
    const allRows = rows.every((x) => x);
    const anyCols = cols.some((x) => x);
    const anyRows = rows.some((x) => x);
    if (!((allCols && allRows) || (allCols && !anyRows) || (allRows && !anyCols))) throw new Error(msg);
  }
  const minCol = minColText !== undefined ? columnIndexFromString(minColText) : null;
  const minRow = minRowText !== undefined ? pyInt(minRowText) : null;
  const maxCol = maxColText !== undefined ? columnIndexFromString(maxColText) : minCol;
  const maxRow = maxRowText !== undefined ? pyInt(maxRowText) : minRow;
  return [minCol, minRow, maxCol, maxRow];
}

// ───────────────────────── 숫자 서식 ─────────────────────────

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

const STRIP_RE = /"[^\n]*?"|\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]/g;
const DATE_CHAR_RE = /(?<![_\\])[dmhysDMHYS]/;
const TIMEDELTA_RE = /\[hh?\](:mm(:ss(\.0*)?)?)?|\[mm?\](:ss(\.0*)?)?|\[ss?\](\.0*)?/i;

function isDateFormat(format: string | undefined): boolean {
  if (format === undefined) return false;
  const first = format.split(";")[0];
  return DATE_CHAR_RE.test(first.replace(STRIP_RE, ""));
}

function isTimedeltaFormat(format: string | undefined): boolean {
  if (format === undefined) return false;
  return TIMEDELTA_RE.test(format.split(";")[0]);
}

interface Styles {
  // wb._cell_styles 의 길이 (스타일이 없으면 기본값 하나)
  cellStyleCount: number;
  dateFormats: Set<number>;
  timedeltaFormats: Set<number>;
}

function lastChildNamed(node: XmlNode, name: string): XmlNode | null {
  let found: XmlNode | null = null;
  for (const child of node.children) if (localName(child.tag) === name) found = child;
  return found;
}

// 양보 간격(작업량 단위). 노드 하나를 보는 일을 1, 셀 하나를 푸는 일을 CELL_COST로 센다. 한 구간이 대략 1~3 ms가 되게 맞춘다
const WORK_LIMIT = 4000;
const CELL_COST = 8;
const STYLE_ITEMS_PER_SLICE = 500;

// 후위 순회(자식을 모두 돈 다음 자기 자신)를 재귀 없이 한 노드씩 꺼내 준다. 원래 재귀 walk와 방문 순서가 같다
class PostOrderWalk {
  private nodes: XmlNode[];
  private next: number[] = [0];

  constructor(root: XmlNode) {
    this.nodes = [root];
  }

  step(): XmlNode | null {
    const nodes = this.nodes;
    const next = this.next;
    while (nodes.length > 0) {
      const top = nodes.length - 1;
      const node = nodes[top];
      const i = next[top];
      if (i < node.children.length) {
        next[top] = i + 1;
        nodes.push(node.children[i]);
        next.push(0);
        continue;
      }
      nodes.pop();
      next.pop();
      return node;
    }
    return null;
  }
}

function* readStylesJob(zip: ZipArchive): Job<Styles> {
  const empty: Styles = { cellStyleCount: 1, dateFormats: new Set(), timedeltaFormats: new Set() };
  if (!zip.has("xl/styles.xml")) return empty;
  const root = yield* parseXmlBytesJob(yield* zip.readJob("xl/styles.xml"));
  const custom = new Map<number, string>();
  const numFmts = lastChildNamed(root, "numFmts");
  if (numFmts) {
    let count = 0;
    for (const fmt of numFmts.children) {
      if (localName(fmt.tag) !== "numFmt") continue;
      const id = fmt.attrib["numFmtId"];
      const code = fmt.attrib["formatCode"];
      if (id === undefined || code === undefined) throw new Error("numFmt requires numFmtId and formatCode");
      custom.set(pyInt(id), code);
      if (++count % STYLE_ITEMS_PER_SLICE === 0) yield "xlsx:styles";
    }
  }
  const cellXfs = lastChildNamed(root, "cellXfs");
  const xfs = cellXfs ? cellXfs.children.filter((child) => localName(child.tag) === "xf") : [];
  if (xfs.length === 0) return empty;
  const dateFormats = new Set<number>();
  const timedeltaFormats = new Set<number>();
  for (let index = 0; index < xfs.length; index++) {
    const idText = xfs[index].attrib["numFmtId"];
    const id = idText === undefined ? 0 : pyInt(idText);
    const format = custom.has(id) ? custom.get(id) : BUILTIN_FORMATS[id];
    if (isDateFormat(format)) dateFormats.add(index);
    if (isTimedeltaFormat(format)) timedeltaFormats.add(index);
    if ((index + 1) % STYLE_ITEMS_PER_SLICE === 0) yield "xlsx:styles";
  }
  return { cellStyleCount: xfs.length, dateFormats, timedeltaFormats };
}

// ───────────────────────── 날짜·시간 ─────────────────────────

const US_PER_DAY = 86400000000n;
const WINDOWS_EPOCH_ORDINAL = new PyDate(1899, 12, 30).toordinal();
const MAC_EPOCH_ORDINAL = new PyDate(1904, 1, 1).toordinal();
const MAX_ORDINAL = 3652059;

// 마이크로초 총합 → timedelta (days는 ±999999999까지)
function timedeltaFromMicroseconds(total: bigint): PyTimedelta {
  let days = total / US_PER_DAY;
  let rest = total % US_PER_DAY;
  if (rest < 0n) {
    rest += US_PER_DAY;
    days -= 1n;
  }
  if (days > 999999999n || days < -999999999n) throw new PyOverflowError("days out of range");
  return new PyTimedelta(Number(days), Number(rest / 1000000n), Number(rest % 1000000n));
}

// CPython timedelta(days=value)
function timedeltaFromDays(value: number): PyTimedelta {
  if (!Number.isFinite(value)) throw new PyOverflowError("days out of range");
  const intPart = Math.trunc(value);
  const fraction = value - intPart;
  let total = BigInt(intPart) * US_PER_DAY;
  let leftover = 0;
  if (fraction !== 0) {
    const scaled = 86400000000 * fraction;
    const scaledInt = Math.trunc(scaled);
    total += BigInt(scaledInt);
    leftover += scaled - scaledInt;
  }
  if (leftover !== 0) {
    let whole = roundHalfAway(leftover);
    if (Math.abs(whole - leftover) === 0.5) {
      const odd = (total & 1n) === 1n ? 1 : 0;
      whole = 2 * roundHalfAway((leftover + odd) * 0.5) - odd;
    }
    total += BigInt(whole);
  }
  return timedeltaFromMicroseconds(total);
}

// openpyxl.utils.datetime.from_excel
function fromExcel(value: number, mac1904: boolean, timedelta: boolean): PyDateTime | PyTime | PyTimedelta {
  if (timedelta) {
    let td = timedeltaFromDays(value);
    if (td.microseconds) {
      const total = BigInt(td.days) * US_PER_DAY + BigInt(td.seconds) * 1000000n + BigInt(td.microseconds);
      const seconds = Math.floor(Number(total) / 1e6);
      const micro = roundHalfEven(td.microseconds / 1000) * 1000;
      td = timedeltaFromMicroseconds(BigInt(seconds) * 1000000n + BigInt(micro));
    }
    return td;
  }
  if (!Number.isFinite(value)) throw new PyOverflowError("cannot convert float to integer");
  let fraction = value % 1;
  let day = value - fraction;
  if (fraction < 0) {
    fraction += 1;
    day -= 1;
  }
  const millis = roundHalfEven(fraction * 86400 * 1000);
  const diffDays = Math.floor(millis / 86400000);
  const millisOfDay = millis - diffDays * 86400000;
  const seconds = Math.floor(millisOfDay / 1000);
  const microseconds = (millisOfDay % 1000) * 1000;
  if (value >= 0 && value < 1 && diffDays === 0) {
    return new PyTime(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60, microseconds);
  }
  if (value > 0 && value < 60 && !mac1904) day += 1;
  if (Math.abs(day) > 999999999) throw new PyOverflowError("days out of range");
  let ordinal = (mac1904 ? MAC_EPOCH_ORDINAL : WINDOWS_EPOCH_ORDINAL) + day;
  if (ordinal < 1 || ordinal > MAX_ORDINAL) throw new PyOverflowError("date value out of range");
  ordinal += diffDays;
  if (ordinal < 1 || ordinal > MAX_ORDINAL) throw new PyOverflowError("date value out of range");
  const date = dateFromOrdinal(ordinal);
  return new PyDateTime(
    date.year,
    date.month,
    date.day,
    Math.floor(seconds / 3600),
    Math.floor((seconds % 3600) / 60),
    seconds % 60,
    microseconds,
  );
}

const ISO_REGEX = /^(?<date>(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2}))?T?(?<time>(?<hour>\d{2}):(?<minute>\d{2})(:(?<second>\d{2})(?<microsecond>\.\d{1,3})?)?)?Z?/;
const ISO_DURATION = /^PT((?<hours>\d+)H)?((?<minutes>\d+)M)?((?<seconds>\d+(\.\d{1,3})?)S)?/;

function validDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
  return new PyDate(year, month, 1).toordinal() + day - 1 < new PyDate(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1).toordinal();
}

// openpyxl.utils.datetime.from_ISO8601 (t="d" 셀)
function fromIso8601(text: string): Cell {
  if (!text) return null;
  const match = ISO_REGEX.exec(text);
  if (match && match.slice(1).some((group) => group)) {
    const g = match.groups ?? {};
    const num = (key: string): number => (g[key] ? Number(g[key]) : 0);
    const microsecond = g["microsecond"] ? Math.trunc(Number(g["microsecond"]) * 1_000_000) : 0;
    const hour = num("hour");
    const minute = num("minute");
    const second = num("second");
    if (!g["date"]) {
      if (hour > 23 || minute > 59 || second > 59) throw new Error("time out of range");
      return new PyTime(hour, minute, second, microsecond);
    }
    const year = num("year");
    const month = num("month");
    const day = num("day");
    if (!validDate(year, month, day)) throw new Error("day is out of range for month");
    if (!g["time"]) return new PyDate(year, month, day);
    if (hour > 23 || minute > 59 || second > 59) throw new Error("time out of range");
    return new PyDateTime(year, month, day, hour, minute, second, microsecond);
  }
  const duration = ISO_DURATION.exec(text);
  if (duration && duration.slice(1).some((group) => group)) {
    const g = duration.groups ?? {};
    const seconds = Number(g["hours"] ?? 0) * 3600 + Number(g["minutes"] ?? 0) * 60 + Number(g["seconds"] ?? 0);
    return timedeltaFromMicroseconds(BigInt(Math.round(seconds * 1e6)));
  }
  throw new Error(`Invalid datetime value ${text}`);
}

// ───────────────────────── 글자(공유 문자열, inlineStr) ─────────────────────────

// openpyxl.cell.text.Text.from_tree(node).content
function textContent(node: XmlNode): string {
  let plain: string | null = null;
  const parts: string[] = [];
  for (const child of node.children) {
    const name = localName(child.tag);
    if (name === "t") {
      plain = child.text;
    } else if (name === "r") {
      let inner: string | null = null;
      for (const grand of child.children) if (localName(grand.tag) === "t") inner = grand.text;
      if (inner !== null) parts.push(inner);
    }
  }
  return (plain ?? "") + parts.join("");
}

function* readSharedStringsJob(root: XmlNode): Job<string[]> {
  // 후위 순서로 si 노드를 모은다(원래 collectByTag와 같은 순서)
  const items: XmlNode[] = [];
  const walk = new PostOrderWalk(root);
  let work = 0;
  for (let node = walk.step(); node !== null; node = walk.step()) {
    if (node.tag === SI_TAG) items.push(node);
    if (++work >= WORK_LIMIT) {
      work = 0;
      yield "xlsx:sharedStrings";
    }
  }
  const strings: string[] = [];
  for (const item of items) {
    strings.push(textContent(item).replaceAll("x005F_", ""));
    if (++work >= WORK_LIMIT / 4) {
      work = 0;
      yield "xlsx:sharedStrings";
    }
  }
  return strings;
}

// ───────────────────────── 경로·관계 ─────────────────────────

function posixSplit(path: string): [string, string] {
  const i = path.lastIndexOf("/") + 1;
  let head = path.slice(0, i);
  const tail = path.slice(i);
  if (head && head !== "/".repeat(head.length)) head = head.replace(/\/+$/, "");
  return [head, tail];
}

function posixJoin(a: string, b: string): string {
  if (b.startsWith("/")) return b;
  if (a === "" || a.endsWith("/")) return a + b;
  return `${a}/${b}`;
}

function posixNormpath(path: string): string {
  if (path === "") return ".";
  const initialSlashes = path.startsWith("/") ? (path.startsWith("//") && !path.startsWith("///") ? 2 : 1) : 0;
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== ".." || (initialSlashes === 0 && out.length === 0) || (out.length > 0 && out[out.length - 1] === "..")) {
      out.push(part);
    } else if (out.length > 0) {
      out.pop();
    }
  }
  const joined = "/".repeat(initialSlashes) + out.join("/");
  return joined || ".";
}

function relsPathOf(path: string): string {
  const [folder, name] = posixSplit(path);
  return posixJoin(folder, `_rels/${name}.rels`);
}

interface Relationship {
  id: string | undefined;
  type: string | undefined;
  target: string;
}

// openpyxl.packaging.relationship.get_dependents
function* readDependentsJob(zip: ZipArchive, relsPath: string): Job<Relationship[]> {
  const root = yield* parseXmlBytesJob(yield* zip.readJob(relsPath));
  const folder = posixSplit(relsPath)[0];
  const parent = posixSplit(folder)[0];
  const rels: Relationship[] = [];
  for (const node of root.children) {
    if (localName(node.tag) !== "Relationship") continue;
    if (node.attrib["TargetMode"] === "External") continue;
    let target = node.attrib["Target"];
    if (target === undefined) throw new Error("Relationship requires Target");
    target = target.startsWith("/") ? target.slice(1) : posixNormpath(posixJoin(parent, target));
    rels.push({ id: node.attrib["Id"], type: node.attrib["Type"], target });
  }
  return rels;
}

// ───────────────────────── 시트 XML ─────────────────────────

interface RawCell {
  row: number;
  column: number;
  value: Cell;
  styleId: number;
}

interface ParsedRow {
  idx: number;
  cells: RawCell[];
}

interface ParseContext {
  sharedStrings: string[];
  dataOnly: boolean;
  mac1904: boolean;
  dateFormats: Set<number>;
  timedeltaFormats: Set<number>;
}

interface ParsedSheet {
  rows: ParsedRow[];
  mergeCells: XmlNode | null;
  hyperlinks: XmlNode | null;
}

function castNumber(text: string): Cell {
  if (text.includes(".") || text.includes("E") || text.includes("e")) {
    const value = pyFloat(text);
    if (value === null) throw new Error(`could not convert string to float: '${text}'`);
    return new PyFloat(value);
  }
  return pyInt(text);
}

function numericOf(value: Cell): number {
  return value instanceof PyFloat ? value.value : (value as number);
}

// WorkSheetParser.parse: 행(row) 요소는 끝나는 순서(후위)대로 처리한다
function* parseSheetJob(root: XmlNode, ctx: ParseContext): Job<ParsedSheet> {
  const rows: ParsedRow[] = [];
  let mergeCells: XmlNode | null = null;
  let hyperlinks: XmlNode | null = null;
  let rowCounter = 0;
  let colCounter = 0;
  const sharedFormulae = new Map<string | undefined, string>();

  const parseFormula = (formula: XmlNode): string => {
    let value = "=";
    if (formula.text !== null) value += formula.text;
    if (formula.attrib["t"] === "shared") {
      const si = formula.attrib["si"];
      if (sharedFormulae.has(si)) return sharedFormulae.get(si) as string;
      if (value !== "=") sharedFormulae.set(si, value);
    }
    return value;
  };

  const parseCell = (element: XmlNode): RawCell => {
    const dataType = element.attrib["t"] ?? "n";
    const coordinate = element.attrib["r"];
    const styleText = element.attrib["s"];
    const styleId = styleText === undefined ? 0 : styleText === "" ? Number.NaN : pyInt(styleText);

    let raw: string | null = null;
    if (dataType !== "inlineStr") {
      for (const child of element.children) {
        if (child.tag === CELL_VALUE_TAG) {
          raw = child.text ?? "";
          break;
        }
      }
      if (raw === "") raw = null;
    }

    let row: number;
    let column: number;
    if (coordinate) {
      [row, column] = coordinateToTuple(coordinate);
      colCounter = column;
    } else {
      colCounter += 1;
      row = rowCounter;
      column = colCounter;
    }

    let formula: XmlNode | null = null;
    for (const child of element.children) {
      if (child.tag === FORMULA_TAG) {
        formula = child;
        break;
      }
    }

    let value: Cell = raw;
    if (!ctx.dataOnly && formula !== null) {
      value = parseFormula(formula);
    } else if (raw !== null) {
      if (dataType === "n") {
        value = castNumber(raw);
        if (ctx.dateFormats.has(styleId)) {
          try {
            value = fromExcel(numericOf(value), ctx.mac1904, ctx.timedeltaFormats.has(styleId));
          } catch (error) {
            if (!(error instanceof PyOverflowError)) throw error;
            value = "#VALUE!";
          }
        }
      } else if (dataType === "s") {
        let index = pyInt(raw);
        if (index < 0) index += ctx.sharedStrings.length;
        if (index < 0 || index >= ctx.sharedStrings.length) throw new Error("list index out of range");
        value = ctx.sharedStrings[index];
      } else if (dataType === "b") {
        value = pyInt(raw) !== 0;
      } else if (dataType === "d") {
        value = fromIso8601(raw);
      }
    } else if (dataType === "inlineStr") {
      for (const child of element.children) {
        if (child.tag === INLINE_STRING_TAG) {
          value = textContent(child);
          break;
        }
      }
    }
    return { row, column, value, styleId };
  };

  // 행 요소를 만나면: 번호를 정하고(r 속성 또는 이전 행 + 1) 셀들을 푼다. 셀 사이에서도 양보한다
  let work = 0;
  const walk = new PostOrderWalk(root);
  for (let node = walk.step(); node !== null; node = walk.step()) {
    if (node.tag === MERGE_TAG) {
      mergeCells = node;
    } else if (node.tag === HYPERLINKS_TAG) {
      hyperlinks = node;
    } else if (node.tag === ROW_TAG) {
      const r = node.attrib["r"];
      if (r !== undefined) {
        try {
          rowCounter = pyInt(r);
        } catch {
          const value = pyFloat(r);
          if (value === null) throw new Error(`could not convert string to float: '${r}'`);
          if (!Number.isInteger(value)) throw new Error(`${r} is not a valid row number`);
          rowCounter = value;
        }
      } else {
        rowCounter += 1;
      }
      colCounter = 0;
      const cells: RawCell[] = [];
      for (const child of node.children) {
        cells.push(parseCell(child));
        if ((work += CELL_COST) >= WORK_LIMIT) {
          work = 0;
          yield "xlsx:cells";
        }
      }
      rows.push({ idx: rowCounter, cells });
    }
    if (++work >= WORK_LIMIT) {
      work = 0;
      yield "xlsx:cells";
    }
  }
  return { rows, mergeCells, hyperlinks };
}

// ReadOnlyWorksheet._get_size / WorkSheetParser.parse_dimensions: sheetData가 끝나기 전의 첫 dimension
function* readDimensionsJob(root: XmlNode): Job<Bounds | null> {
  let work = 0;
  const walk = new PostOrderWalk(root);
  for (let node = walk.step(); node !== null; node = walk.step()) {
    if (node.tag === DIMENSION_TAG) {
      const ref = node.attrib["ref"];
      if (ref === undefined) throw new Error("dimension requires ref");
      return rangeBoundaries(ref);
    }
    if (node.tag === DATA_TAG) return null;
    if (++work >= WORK_LIMIT * 4) {
      work = 0;
      yield "xlsx:dimension";
    }
  }
  return null;
}

// ───────────────────────── 파일별 캐시 ─────────────────────────

interface SheetSpec {
  name: string;
  state: string | null;
  rid: string | undefined;
}

// 통합 문서 열기에서 시트와 무관하게 정해지는 부분: 같은 bytes면 늘 같은 값이고, 만든 뒤에는 바뀌지 않는다
interface Skeleton {
  sharedStrings: string[];
  mac1904: boolean;
  sheetSpecs: SheetSpec[];
  rels: Map<string | undefined, Relationship>;
  styles: Styles;
}

interface FileCache {
  zip: ZipArchive | null;
  skeleton: Skeleton | null;
  // "<dataOnly 0|1>:<시트 경로>" → 파싱한 행 (읽기 전용·전체 모드가 같이 쓴다)
  parsed: Map<string, ParsedSheet>;
  // 시트 경로 → <dimension> (없으면 null)
  dims: Map<string, Bounds | null>;
}

const fileCaches = new WeakMap<Uint8Array, FileCache>();

function cacheOf(bytes: Uint8Array): FileCache {
  let cache = fileCaches.get(bytes);
  if (cache === undefined) {
    cache = { zip: null, skeleton: null, parsed: new Map(), dims: new Map() };
    fileCaches.set(bytes, cache);
  }
  return cache;
}

// 시트 하나를 읽는 데 필요한 것
interface SheetSource {
  zip: ZipArchive;
  path: string;
  ctx: ParseContext;
  cache: FileCache;
}

const parsedKey = (source: SheetSource): string => `${source.ctx.dataOnly ? 1 : 0}:${source.path}`;

function* loadRootJob(zip: ZipArchive, path: string): Job<XmlNode> {
  return yield* parseXmlBytesJob(yield* zip.readJob(path));
}

// 시트의 행을 캐시에서 주거나, XML을 파싱해 채운다. 이미 파싱한 root가 있으면 넘겨 받는다.
// root를 쥔 김에 dimension도 캐시에 넣어 둔다(오류는 삼킨다: 읽기 전용 모드가 dimension을 읽을 때 같은 오류가 난다)
function* parsedSheetJob(source: SheetSource, known?: XmlNode): Job<ParsedSheet> {
  const key = parsedKey(source);
  const hit = source.cache.parsed.get(key);
  if (hit !== undefined) return hit;
  const root = known ?? (yield* loadRootJob(source.zip, source.path));
  const parsed = yield* parseSheetJob(root, source.ctx);
  source.cache.parsed.set(key, parsed);
  if (!source.cache.dims.has(source.path)) {
    try {
      source.cache.dims.set(source.path, yield* readDimensionsJob(root));
    } catch {
      // 캐시하지 않는다
    }
  }
  return parsed;
}

// ───────────────────────── 읽기 전용 시트 ─────────────────────────

export interface XlsxWorksheet extends Worksheet {
  // read_only에서 <dimension>이 없으면 openpyxl의 max_row/max_column은 None → null (maxRow/maxColumn은 0으로 돌려준다)
  readonly maxRowRaw: number | null;
  readonly maxColumnRaw: number | null;
  readonly sheetState: string | null;
}

class ReadOnlySheet implements XlsxWorksheet {
  title: string;
  mergedRanges: MergedRange[] = [];
  sheetState: string | null;
  private source: SheetSource;
  private parsed: ParsedRow[] | null = null;
  private root: XmlNode | null = null;
  private dims: Bounds | null = null;
  private dimsDone = false;

  constructor(title: string, sheetState: string | null, source: SheetSource) {
    this.title = title;
    this.sheetState = sheetState;
    this.source = source;
  }

  private getRoot(): XmlNode {
    if (this.root === null) this.root = runSync(loadRootJob(this.source.zip, this.source.path));
    return this.root;
  }

  // dimension은 셀 파싱과 분리 (openpyxl은 로드 때 dimension만 읽고 셀은 순회할 때 읽는다)
  private getDims(): Bounds | null {
    if (!this.dimsDone) {
      const { cache, path } = this.source;
      if (cache.dims.has(path)) {
        this.dims = cache.dims.get(path) ?? null;
      } else {
        this.dims = runSync(readDimensionsJob(this.getRoot()));
        cache.dims.set(path, this.dims);
      }
      this.dimsDone = true;
    }
    return this.dims;
  }

  private load(): ParsedRow[] {
    if (this.parsed === null) {
      this.parsed = runSync(parsedSheetJob(this.source, this.root ?? undefined)).rows;
      this.root = null;
    }
    return this.parsed;
  }

  get maxRowRaw(): number | null {
    const dims = this.getDims();
    return dims ? dims[3] : null;
  }

  get maxColumnRaw(): number | null {
    const dims = this.getDims();
    return dims ? dims[2] : null;
  }

  get maxRow(): number {
    return this.maxRowRaw ?? 0;
  }

  get maxColumn(): number {
    return this.maxColumnRaw ?? 0;
  }

  // ReadOnlyWorksheet._cells_by_row(values_only=True)
  private cellsByRow(minCol: number, minRow: number, maxColArg: number | null, maxRowArg: number | null): Cell[][] {
    const parsed = this.load();
    const maxCol = maxColArg || this.maxColumnRaw;
    const maxRow = maxRowArg || this.maxRowRaw;
    const emptyRow = (): Cell[] => (maxCol !== null ? new Array<Cell>(Math.max(0, maxCol + 1 - minCol)).fill(null) : []);
    const out: Cell[][] = [];
    let counter = minRow;
    let idx = 1;
    for (const row of parsed) {
      idx = row.idx;
      if (maxRow !== null && idx > maxRow) break;
      for (; counter < idx; counter++) out.push(emptyRow());
      if (counter <= idx) {
        out.push(this.getRow(row.cells, minCol, maxCol));
        counter++;
      }
    }
    if (maxRow !== null && maxRow < idx) {
      for (; counter < maxRow + 1; counter++) out.push(emptyRow());
    }
    return out;
  }

  private getRow(cells: RawCell[], minCol: number, maxColArg: number | null): Cell[] {
    if (cells.length === 0 && !maxColArg) return [];
    const maxCol = maxColArg || cells[cells.length - 1].column;
    const row = new Array<Cell>(Math.max(0, maxCol + 1 - minCol)).fill(null);
    for (const cell of cells) {
      if (minCol <= cell.column && cell.column <= maxCol) row[cell.column - minCol] = cell.value;
    }
    return row;
  }

  iterRows(): Cell[][] {
    return this.cellsByRow(1, 1, this.maxColumnRaw, this.maxRowRaw);
  }

  cellValue(row: number, col: number): Cell {
    if (row < 1 || col < 1) throw new Error("Row or column values must be at least 1");
    for (const found of this.cellsByRow(col, row, col, row)) {
      if (found.length > 0) return found[0];
    }
    return null;
  }
}

// ───────────────────────── 전체 모드 시트 ─────────────────────────

const KEY_FACTOR = 2097152;

class FullSheet implements XlsxWorksheet {
  title: string;
  mergedRanges: MergedRange[] = [];
  sheetState: string | null;
  private cells = new Map<number, Cell>();
  private keyMaxRow = 1;
  private keyMaxCol = 1;
  private currentRow = 0;

  constructor(title: string, sheetState: string | null) {
    this.title = title;
    this.sheetState = sheetState;
  }

  get maxRowRaw(): number {
    return this.maxRow;
  }

  get maxColumnRaw(): number {
    return this.maxColumn;
  }

  get maxRow(): number {
    return this.keyMaxRow;
  }

  get maxColumn(): number {
    return this.keyMaxCol;
  }

  // 열린 파서가 채운다 (ws._cells[(row, col)] = cell)
  put(row: number, col: number, value: Cell): void {
    if (this.cells.size === 0) {
      this.keyMaxRow = row;
      this.keyMaxCol = col;
    } else {
      if (row > this.keyMaxRow) this.keyMaxRow = row;
      if (col > this.keyMaxCol) this.keyMaxCol = col;
    }
    this.cells.set(row * KEY_FACTOR + col, value);
  }

  // bind_cells 끝: if ws._cells: ws._current_row = ws.max_row
  finishCells(): void {
    if (this.cells.size > 0) this.currentRow = this.keyMaxRow;
  }

  // ws.cell(row, column): 없으면 만들고 current_row를 올린다
  private touch(row: number, col: number): void {
    if (row < 1 || col < 1) throw new Error("Row or column values must be at least 1");
    if (!(row > 0 && row < MAX_ROW + 1)) throw new Error("Row numbers must be between 1 and 1048576");
    const key = row * KEY_FACTOR + col;
    if (!this.cells.has(key)) this.put(row, col, null);
    if (row > this.currentRow) this.currentRow = row;
  }

  // 사각형 전체를 ws.cell로 만든 것과 같은 효과 (값은 모두 None)
  touchRange(minRow: number, minCol: number, maxRow: number, maxCol: number): void {
    this.touch(minRow, minCol);
    this.touch(maxRow, maxCol);
    this.touch(minRow, maxCol);
    this.touch(maxRow, minCol);
  }

  // _clean_merge_range: 왼쪽 위 칸만 남기고 나머지는 MergedCell(값 None)로 덮는다. 큰 병합은 중간에 양보한다
  *mergeRangeJob(range: MergedRange): Job<void> {
    this.touch(range.minRow, range.minCol);
    const area = (range.maxRow - range.minRow + 1) * (range.maxCol - range.minCol + 1);
    const anchor = range.minRow * KEY_FACTOR + range.minCol;
    let work = 0;
    if (area <= this.cells.size) {
      for (let r = range.minRow; r <= range.maxRow; r++) {
        for (let c = range.minCol; c <= range.maxCol; c++) {
          const key = r * KEY_FACTOR + c;
          if (key !== anchor && this.cells.has(key)) this.cells.set(key, null);
        }
        work += range.maxCol - range.minCol + 1;
        if (work >= WORK_LIMIT * 4) {
          work = 0;
          yield "xlsx:merge";
        }
      }
    } else {
      // 이미 있는 키의 값만 바꾸므로 순회 중에 바꿔도 순서가 흐트러지지 않는다
      for (const [key] of this.cells) {
        const r = Math.floor(key / KEY_FACTOR);
        const c = key - r * KEY_FACTOR;
        if (key !== anchor && r >= range.minRow && r <= range.maxRow && c >= range.minCol && c <= range.maxCol) {
          this.cells.set(key, null);
        }
        if (++work >= WORK_LIMIT * 4) {
          work = 0;
          yield "xlsx:merge";
        }
      }
    }
    if (range.maxRow > this.keyMaxRow) this.keyMaxRow = range.maxRow;
    if (range.maxCol > this.keyMaxCol) this.keyMaxCol = range.maxCol;
    this.mergedRanges.push(range);
  }

  cellValue(row: number, col: number): Cell {
    this.touch(row, col);
    return this.cells.get(row * KEY_FACTOR + col) ?? null;
  }

  iterRows(): Cell[][] {
    if (this.currentRow === 0) return [];
    const rows: Cell[][] = [];
    const maxRow = this.maxRow;
    const maxCol = this.maxColumn;
    for (let r = 1; r <= maxRow; r++) {
      const row: Cell[] = new Array<Cell>(Math.max(0, maxCol));
      for (let c = 1; c <= maxCol; c++) row[c - 1] = this.cells.get(r * KEY_FACTOR + c) ?? null;
      rows.push(row);
    }
    return rows;
  }
}

function boundsOfRef(ref: string): MergedRange {
  if (ref.includes("!")) throw new Error(`unsupported sheet-qualified range: ${ref}`);
  const [minCol, minRow, maxCol, maxRow] = rangeBoundaries(ref);
  if (minCol === null || minRow === null || maxCol === null || maxRow === null) throw new Error(`${ref} is not a cell range`);
  if (minCol < 1 || maxCol > MAX_COL || minRow < 1 || maxRow > MAX_ROW) throw new Error(`${ref} is out of range`);
  if (minCol > maxCol) throw new Error(`${maxCol} must be greater than ${minCol}`);
  if (minRow > maxRow) throw new Error(`${maxRow} must be greater than ${minRow}`);
  return { minRow, minCol, maxRow, maxCol };
}

function* buildFullSheetJob(title: string, state: string | null, parsed: ParsedSheet, styleCount: number): Job<FullSheet> {
  const sheet = new FullSheet(title, state);
  let work = 0;
  for (const row of parsed.rows) {
    for (const cell of row.cells) {
      if (Number.isNaN(cell.styleId) || cell.styleId >= styleCount || cell.styleId < -styleCount) {
        throw new Error("list index out of range");
      }
      sheet.put(cell.row, cell.column, cell.value);
    }
    work += row.cells.length + 1;
    if (work >= WORK_LIMIT * 2) {
      work = 0;
      yield "xlsx:build";
    }
  }
  sheet.finishCells();

  if (parsed.mergeCells !== null) {
    const seen = new Set<string>();
    const ranges: MergedRange[] = [];
    for (const node of parsed.mergeCells.children) {
      if (localName(node.tag) !== "mergeCell") continue;
      const ref = node.attrib["ref"];
      if (ref === undefined) throw new Error("mergeCell requires ref");
      const range = boundsOfRef(ref);
      yield* sheet.mergeRangeJob(range);
      const key = `${range.minRow},${range.minCol},${range.maxRow},${range.maxCol}`;
      if (!seen.has(key)) {
        seen.add(key);
        ranges.push(range);
      }
      if (++work >= WORK_LIMIT / 8) {
        work = 0;
        yield "xlsx:merge";
      }
    }
    ranges.sort((a, b) => a.minRow - b.minRow || a.minCol - b.minCol || a.maxRow - b.maxRow || a.maxCol - b.maxCol);
    sheet.mergedRanges = ranges;
  }

  if (parsed.hyperlinks !== null) {
    for (const node of parsed.hyperlinks.children) {
      if (localName(node.tag) !== "hyperlink") continue;
      const ref = node.attrib["ref"];
      if (ref === undefined) throw new Error("hyperlink requires ref");
      const [minCol, minRow, maxCol, maxRow] = rangeBoundaries(ref);
      if (minCol === null || minRow === null || maxCol === null || maxRow === null) continue;
      if (ref.includes(":")) sheet.touchRange(minRow, minCol, maxRow, maxCol);
      else sheet.cellValue(minRow, minCol);
      if (++work >= WORK_LIMIT / 4) {
        work = 0;
        yield "xlsx:hyperlinks";
      }
    }
  }
  return sheet;
}

// ───────────────────────── 통합 ─────────────────────────

const INVALID_TITLE_REGEX = /[\\*?:/[\]]/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// openpyxl.workbook.child.avoid_duplicate_name
function avoidDuplicateName(names: string[], value: string): string {
  const lowered = value.toLowerCase();
  if (!names.some((name) => name.toLowerCase() === lowered)) return value;
  const regex = new RegExp(`(${escapeRegExp(value)})(\\d*),?`, "gi");
  const counts: number[] = [];
  let any = false;
  for (const match of names.join(",").matchAll(regex)) {
    any = true;
    if (match[2]) counts.push(Number(match[2]));
  }
  if (!any) return value;
  return `${value}${(counts.length ? Math.max(...counts) : 0) + 1}`;
}

function validateTitle(existing: string[], value: string): string {
  if (!value) throw new Error("Title must have at least one character");
  const bad = INVALID_TITLE_REGEX.exec(value);
  if (bad) throw new Error(`Invalid character ${bad[0]} found in sheet title`);
  return avoidDuplicateName(existing, value);
}

interface SheetEntry {
  title: string;
  sheet: XlsxWorksheet | null;
}

class XlsxWorkbook implements Workbook {
  private entries: SheetEntry[];

  constructor(entries: SheetEntry[]) {
    this.entries = entries;
  }

  get sheetnames(): string[] {
    return this.entries.map((entry) => entry.title);
  }

  get worksheets(): XlsxWorksheet[] {
    const sheets: XlsxWorksheet[] = [];
    for (const entry of this.entries) if (entry.sheet) sheets.push(entry.sheet);
    return sheets;
  }

  sheet(name: string): XlsxWorksheet {
    for (const entry of this.entries) {
      if (entry.sheet && entry.title === name) return entry.sheet;
    }
    throw new Error(`Worksheet ${name} does not exist.`);
  }

  close(): void {}
}

function* findWorkbookPartJob(zip: ZipArchive): Job<{ partName: string; contentType: string; sharedPath: string | undefined }> {
  const root = yield* parseXmlBytesJob(yield* zip.readJob("[Content_Types].xml"));
  const overrides: Array<{ partName: string; contentType: string }> = [];
  const defaults = new Set<string>();
  const sharedStrings: string[] = [];
  for (const child of root.children) {
    const name = localName(child.tag);
    if (name === "Default") {
      if (child.attrib["Extension"] === undefined || child.attrib["ContentType"] === undefined) throw new Error("Default requires Extension and ContentType");
      defaults.add(child.attrib["ContentType"]);
    } else if (name === "Override") {
      const partName = child.attrib["PartName"];
      const contentType = child.attrib["ContentType"];
      if (partName === undefined || contentType === undefined) throw new Error("Override requires PartName and ContentType");
      overrides.push({ partName, contentType });
      if (contentType === SHARED_STRINGS) sharedStrings.push(partName);
    }
  }
  const sharedPath = sharedStrings[0];
  for (const contentType of [XLTM, XLTX, XLSM, XLSX]) {
    const found = overrides.find((item) => item.contentType === contentType);
    if (found) return { ...found, sharedPath };
  }
  for (const contentType of [XLTM, XLTX, XLSM, XLSX]) {
    if (defaults.has(contentType)) return { partName: "/xl/workbook.xml", contentType, sharedPath };
  }
  throw new Error("File contains no valid workbook part");
}

// 시트와 무관한 부분(공유 문자열·workbook.xml·관계·스타일)을 읽는다. 순서는 openpyxl과 같다(오류가 나는 차례도 같다)
function* readSkeletonJob(zip: ZipArchive): Job<Skeleton> {
  const workbookPart = yield* findWorkbookPartJob(zip);
  yield "xlsx:skeleton";
  const sharedPath = workbookPart.sharedPath;
  const sharedStrings = sharedPath !== undefined ? yield* readSharedStringsJob(yield* parseXmlBytesJob(yield* zip.readJob(sharedPath.slice(1)))) : [];
  yield "xlsx:skeleton";

  const workbookPath = workbookPart.partName.slice(1);
  const workbookRoot = yield* parseXmlBytesJob(yield* zip.readJob(workbookPath));
  const properties = lastChildNamed(workbookRoot, "workbookPr");
  const date1904 = properties?.attrib["date1904"];
  const mac1904 = date1904 !== undefined && date1904 !== "" && !["false", "f", "0"].includes(date1904);

  const sheetsNode = lastChildNamed(workbookRoot, "sheets");
  const sheetSpecs: SheetSpec[] = [];
  for (const node of sheetsNode ? sheetsNode.children : []) {
    const name = node.attrib["name"];
    const sheetId = node.attrib["sheetId"];
    if (name === undefined) throw new Error("sheet requires name");
    if (sheetId === undefined) throw new Error("sheet requires sheetId");
    pyInt(sheetId);
    let state: string | null = null;
    const stateText = node.attrib["state"];
    if (stateText !== undefined && stateText !== "none") {
      if (stateText !== "visible" && stateText !== "hidden" && stateText !== "veryHidden") throw new Error(`${stateText} not in values`);
      state = stateText;
    }
    const rid = node.attrib[`{${REL_NS}}id`] ?? node.attrib["id"];
    sheetSpecs.push({ name, state, rid });
  }

  const rels = new Map<string | undefined, Relationship>();
  for (const rel of yield* readDependentsJob(zip, relsPathOf(workbookPath))) rels.set(rel.id, rel);
  yield "xlsx:skeleton";

  const styles = yield* readStylesJob(zip);
  return { sharedStrings, mac1904, sheetSpecs, rels, styles };
}

// 캐시에 있으면 그것을, 없으면 읽어서 캐시에 넣는다(성공했을 때만)
function* skeletonJob(cache: FileCache, zip: ZipArchive): Job<Skeleton> {
  if (cache.skeleton !== null) return cache.skeleton;
  const skeleton = yield* readSkeletonJob(zip);
  cache.skeleton = skeleton;
  return skeleton;
}

function parseContextOf(skeleton: Skeleton, dataOnly: boolean): ParseContext {
  return {
    sharedStrings: skeleton.sharedStrings,
    dataOnly,
    mac1904: skeleton.mac1904,
    dateFormats: skeleton.styles.dateFormats,
    timedeltaFormats: skeleton.styles.timedeltaFormats,
  };
}

function* readWorkbookJob(cache: FileCache, zip: ZipArchive, options: { readOnly: boolean; dataOnly: boolean }): Job<XlsxWorkbook> {
  const skeleton = yield* skeletonJob(cache, zip);
  const ctx = parseContextOf(skeleton, options.dataOnly);

  const entries: SheetEntry[] = [];
  for (const spec of skeleton.sheetSpecs) {
    if (!spec.rid) continue;
    const rel = skeleton.rels.get(spec.rid);
    if (rel === undefined) throw new Error(`KeyError: '${spec.rid}'`);
    if (!zip.has(rel.target)) continue;
    const titles = entries.map((entry) => entry.title);
    if (rel.type !== undefined && rel.type.includes("chartsheet")) {
      // openpyxl은 rels 파일이 없으면 list.find 호출로 AttributeError
      if (!zip.has(relsPathOf(rel.target))) throw new Error("'list' object has no attribute 'find'");
      entries.push({ title: validateTitle(titles, spec.name), sheet: null });
      continue;
    }
    const source: SheetSource = { zip, path: rel.target, ctx, cache };
    if (options.readOnly) {
      entries.push({ title: spec.name, sheet: new ReadOnlySheet(spec.name, spec.state, source) });
    } else {
      const title = validateTitle(titles, spec.name || "Sheet");
      const parsed = yield* parsedSheetJob(source);
      entries.push({ title, sheet: yield* buildFullSheetJob(title, spec.state, parsed, skeleton.styles.cellStyleCount) });
      yield "xlsx:sheet";
    }
  }
  return new XlsxWorkbook(entries);
}

function unsupportedSuffix(file: { name: string }): string | null {
  const suffix = suffixOf(file).toLowerCase();
  return SUPPORTED_FORMATS.includes(suffix) ? null : suffix;
}

// zip을 열어 캐시에 둔다(열기에 실패하면 BadZipFile)
function openCachedZip(cache: FileCache, bytes: Uint8Array): ZipArchive {
  if (cache.zip === null) {
    try {
      cache.zip = openZip(bytes);
    } catch (error) {
      throw new XlsxOpenError("BadZipFile", error instanceof Error ? error.message : "File is not a zip file");
    }
  }
  return cache.zip;
}

export function* loadWorkbookJob(
  file: { name: string; bytes: Uint8Array },
  options: { readOnly: boolean; dataOnly: boolean },
): Job<XlsxWorkbook> {
  const suffix = unsupportedSuffix(file);
  if (suffix !== null) {
    throw new XlsxOpenError(
      "InvalidFileException",
      `openpyxl does not support ${suffix} file format, please check you can open it with Excel first. Supported formats are: ${SUPPORTED_FORMATS.join(",")}`,
    );
  }
  const cache = cacheOf(file.bytes);
  const zip = openCachedZip(cache, file.bytes);
  try {
    return yield* readWorkbookJob(cache, zip, options);
  } catch (error) {
    if (error instanceof XlsxOpenError) throw error;
    throw new XlsxOpenError("Other", error instanceof Error ? error.message : String(error));
  }
}

export function loadWorkbook(
  file: { name: string; bytes: Uint8Array },
  options: { readOnly: boolean; dataOnly: boolean },
): XlsxWorkbook {
  return runSync(loadWorkbookJob(file, options));
}

// 어느 시트를 미리 읽어 둘지: 첫 워크시트 · 모두 · 없음 · 이름 목록(시트 이름이 없으면 건너뛴다)
export type SheetSelect = "first" | "all" | "none" | readonly string[];

// loadWorkbook(file, mode) 전에 양보하며 미리 읽어 캐시를 채운다: 그 뒤의 동기 loadWorkbook + iterRows는 거의 파싱하지 않는다.
// "first"는 그 모드에서 book.worksheets[0]인 시트(첫 차트시트가 아닌 시트)다. 전체 모드(readOnly: false)는 load가
// 모든 시트를 만들므로 "none" 말고는 모든 워크시트를 미리 읽는다. 오류는 던지지 않고 캐시도 하지 않는다
// (동기 경로가 나중에 같은 오류를 제대로 낸다).
export function* warmXlsx(file: { name: string; bytes: Uint8Array }, mode: { readOnly: boolean; dataOnly: boolean }, sheets: SheetSelect): Job<void> {
  try {
    if (unsupportedSuffix(file) !== null || sheets === "none") return;
    const cache = cacheOf(file.bytes);
    const zip = openCachedZip(cache, file.bytes);
    const skeleton = yield* skeletonJob(cache, zip);
    const ctx = parseContextOf(skeleton, mode.dataOnly);

    // load가 만들 워크시트 목록(load가 오류를 낼 자리에서 멈춘다)
    const planned: Array<{ name: string; path: string }> = [];
    for (const spec of skeleton.sheetSpecs) {
      if (!spec.rid) continue;
      const rel = skeleton.rels.get(spec.rid);
      if (rel === undefined) break;
      if (!zip.has(rel.target)) continue;
      if (rel.type !== undefined && rel.type.includes("chartsheet")) continue;
      planned.push({ name: spec.name, path: rel.target });
    }

    let chosen = planned;
    if (mode.readOnly) {
      if (sheets === "first") chosen = planned.slice(0, 1);
      else if (sheets !== "all") chosen = planned.filter((item) => sheets.includes(item.name));
    }
    const done = new Set<string>();
    for (const item of chosen) {
      if (done.has(item.path)) continue;
      done.add(item.path);
      const source: SheetSource = { zip, path: item.path, ctx, cache };
      if (cache.parsed.has(parsedKey(source))) continue;
      try {
        yield* parsedSheetJob(source);
      } catch {
        // 동기 경로가 같은 오류를 낸다
      }
      yield "xlsx:sheet";
    }
  } catch {
    // 미리 읽기는 실패해도 아무 일도 없었던 것과 같다
  }
}
