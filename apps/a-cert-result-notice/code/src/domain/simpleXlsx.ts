// 시트 하나짜리 간단한 .xlsx (내려받기용). 머리글 굵게 · 첫 줄 고정 · 자동 필터 · 열 너비만 둔다.
// 원천 변환기의 xlsxWrite.ts(openpyxl과 바이트까지 같아야 함 · Meta 시트를 붙임)와 따로 둔다: 이 파일은 입력 원천으로 다시 올라가면 안 된다.
// 글자는 inlineStr로 써서 「=」로 시작해도 수식이 되지 않는다.
import { writeZip } from "../engine/convert/zipWrite.ts";

export type XlsxCell = string | number;

const encoder = new TextEncoder();
// XML 1.0에 넣을 수 없는 제어 문자는 뺀다
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const escapeXml = (text: string): string =>
  text.replace(ILLEGAL, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) { const r = (n - 1) % 26; name = String.fromCharCode(65 + r) + name; n = Math.floor((n - 1) / 26); }
  return name;
}

/** 한글 · 전각은 두 칸으로 센다 */
function textWidth(value: XlsxCell): number {
  let width = 0;
  for (const ch of String(value)) width += (ch.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
  return width;
}

function cellXml(ref: string, value: XlsxCell, style: number): string {
  const s = style ? ` s="${style}"` : "";
  if (typeof value === "number") return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : `<c r="${ref}"${s}/>`;
  if (value === "") return `<c r="${ref}"${s}/>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function sheetXml(headers: readonly string[], rows: readonly (readonly XlsxCell[])[]): string {
  const all = [headers, ...rows];
  const cols = headers.map((_, c) => {
    const widest = Math.max(...all.map(row => textWidth(row[c] ?? "")));
    return `<col min="${c + 1}" max="${c + 1}" width="${Math.min(Math.max(widest + 2, 8), 50)}" customWidth="1"/>`;
  }).join("");
  const body = all.map((row, r) =>
    `<row r="${r + 1}">${headers.map((_, c) => cellXml(`${columnName(c)}${r + 1}`, row[c] ?? "", r === 0 ? 1 : 0)).join("")}</row>`).join("");
  const last = `${columnName(Math.max(headers.length, 1) - 1)}${all.length}`;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
    `<cols>${cols}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
}

/** 시트 이름에 쓸 수 없는 글자를 빼고 31자로 자른다 */
export function safeSheetName(name: string): string {
  return Array.from(name.replace(/[\\/?*[\]:]/g, " ").trim() || "Sheet1").slice(0, 31).join("");
}

export function singleSheetXlsx(sheetName: string, headers: readonly string[], rows: readonly (readonly XlsxCell[])[]): Uint8Array {
  const title = safeSheetName(sheetName);
  const filterRange = `$A$1:$${columnName(Math.max(headers.length, 1) - 1)}$${rows.length + 1}`;
  const files: [string, string][] = [
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${escapeXml(title)}" sheetId="1" r:id="rId1"/></sheets>` +
      `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${escapeXml(title.replaceAll("'", "''"))}'!${filterRange}</definedName></definedNames></workbook>`],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ["xl/styles.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ["xl/worksheets/sheet1.xml", sheetXml(headers, rows)],
  ];
  return writeZip(files.map(([name, text]) => [name, encoder.encode(text)] as [string, Uint8Array]));
}
