// .xlsx 첫 시트의 열 이름 행만 읽는다. 원천 파일 현황판의 열 이름 확인용이라 셀 값·서식은 보지 않는다.
// 열 이름 행은 보통 첫 행이고, Contoso 인사 파일처럼 위에 제목·안내 행이 있으면 위쪽 20행 안에서 찾는다(headerRowIndex).
// docProps(core.xml 등)는 풀지 않으므로 그 XML이 깨진 파일(Contoso Monito 결과 2026-11)도 열린다
import { unzipSync, strFromU8 } from "fflate";
import { HEADER_SCAN_ROWS, headerRowIndex } from "../domain/headerMatch.ts";
import { encryptedOfficeProblem } from "../domain/encryptedOffice.ts";

export interface XlsxHeaders { sheets: string[]; headers: string[] }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
export function decode(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()]);
}
/** <si>·<is> 안의 <t> 조각을 이어 붙인다 (서식이 섞인 문자열은 조각이 여럿이다) */
export function runs(xml: string): string {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => decode(m[1])).join("");
}
/** Excel 한 시트의 최대 칸 수(XFD). 칸 주소가 이보다 크면 망가진 파일로 보고 빈 칸을 채우지 않는다 (검토 D S1) */
export const MAX_XLSX_COLUMNS = 16384;
/** 칸 주소(E25)의 열 위치(0부터) */
export function column(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
    if (n > MAX_XLSX_COLUMNS) throw new Error(`칸 주소(${ref.length > 12 ? `${ref.slice(0, 12)}…` : ref})가 Excel 최대 열(XFD, ${MAX_XLSX_COLUMNS}번째)을 넘습니다. 파일이 망가졌을 수 있으니 Excel에서 다시 저장해 올려 주세요.`);
  }
  return n - 1;
}

/** 한 행의 칸 글자 (칸 주소대로 빈 칸을 채운다. 호환 정규화 · 공백 하나로) */
export function cells(rowXml: string, shared: string[]): string[] {
  const values: string[] = [];
  for (const cell of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = cell[1];
    const inner = cell[2] ?? "";
    const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
    const type = /\bt="([^"]*)"/.exec(attrs)?.[1];
    const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
    const value = type === "s" ? shared[Number(raw)] ?? "" : type === "inlineStr" ? runs(inner) : raw !== undefined ? decode(raw) : "";
    const at = ref ? column(ref) : values.length;
    while (values.length < at) values.push("");
    values[at] = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  }
  return values;
}

export function readXlsxHeaders(bytes: Uint8Array): XlsxHeaders {
  const { sheets, rows } = readXlsxRows(bytes, HEADER_SCAN_ROWS);
  const cellsOnly = rows.map(row => row.cells);
  // 인사 파일처럼 제목·안내 행 아래에 열 이름이 있으면 그 행을 쓴다(예전 파일은 첫 행)
  const headers = cellsOnly.length ? cellsOnly[headerRowIndex(cellsOnly)] : [];
  while (headers.length && !headers[headers.length - 1]) headers.pop();
  return { sheets, headers };
}

/** 첫 시트의 행(Excel 행 번호 · 칸 글자). limit이 있으면 그 행 수까지만 읽는다 */
export function readXlsxRows(bytes: Uint8Array, limit = Infinity): { sheets: string[]; rows: { row: number; cells: string[] }[] } {
  const locked = encryptedOfficeProblem(bytes);
  if (locked) throw new Error(locked);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: f => f.name === "xl/workbook.xml" || f.name === "xl/_rels/workbook.xml.rels" ||
      f.name === "xl/sharedStrings.xml" || f.name.startsWith("xl/worksheets/sheet") });
  } catch {
    throw new Error("Excel(.xlsx) 파일로 열리지 않습니다.");
  }
  const workbook = files["xl/workbook.xml"] && strFromU8(files["xl/workbook.xml"]);
  if (!workbook) throw new Error("Excel 통합 문서 정보(xl/workbook.xml)가 없습니다.");
  const sheetTags = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map(m => m[1]);
  const sheets = sheetTags.map(tag => decode(/\bname="([^"]*)"/.exec(tag)?.[1] ?? ""));
  if (!sheets.length) throw new Error("시트가 없습니다.");
  const relId = /\br:id="([^"]*)"/.exec(sheetTags[0])?.[1];
  const rels = files["xl/_rels/workbook.xml.rels"] ? strFromU8(files["xl/_rels/workbook.xml.rels"]) : "";
  const target = [...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].map(m => m[1])
    .find(tag => new RegExp(`\\bId="${relId}"`).test(tag));
  const href = target && /\bTarget="([^"]*)"/.exec(target)?.[1];
  const path = href ? (href.startsWith("/") ? href.slice(1) : `xl/${href}`) : "xl/worksheets/sheet1.xml";
  const sheet = files[path] && strFromU8(files[path]);
  if (!sheet) throw new Error(`첫 시트(${sheets[0]})를 읽지 못했습니다.`);
  const shared = files["xl/sharedStrings.xml"]
    ? [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => runs(m[1])) : [];
  const rows: { row: number; cells: string[] }[] = [];
  for (const m of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (rows.length >= limit) break;
    const at = Number(/\br="(\d+)"/.exec(m[1])?.[1]);
    rows.push({ row: Number.isFinite(at) && at > 0 ? at : (rows.at(-1)?.row ?? 0) + 1, cells: cells(m[2] ?? "", shared) });
  }
  return { sheets, rows };
}
