// python-docx 1.2.0이 Word 문서(.docx)의 본문 문단·표 글자를 읽는 방식을 그대로 옮긴다.

import { strFromU8, unzipSync } from "fflate";
import { runSync, type Steps } from "./steps.ts";
import { parseXml, parseXmlSteps, type XmlElement } from "./xml.ts";

export class DocxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocxError";
  }
}

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_OFFICE_DOCUMENT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const WML_DOCUMENT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

function isW(element: XmlElement, name: string): boolean {
  return element.ns === W_NS && element.name === name;
}

function wAttr(element: XmlElement, name: string): string | undefined {
  return element.attrs.get(`{${W_NS}}${name}`);
}

function wChildren(element: XmlElement, name: string): XmlElement[] {
  return element.children.filter((child) => isW(child, name));
}

function wChild(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => isW(child, name));
}

function decimalAttr(element: XmlElement, name: string, fallback: number): number {
  const raw = wAttr(element, name);
  if (raw === undefined) return fallback;
  if (!/^\s*[+-]?\d+\s*$/.test(raw)) throw new DocxError(`invalid literal for int() with base 10: '${raw}'`);
  return Number(raw.trim());
}

/** CT_R.text: w:br | w:cr | w:noBreakHyphen | w:ptab | w:t | w:tab 를 문서 순서대로 */
function runText(run: XmlElement): string {
  let out = "";
  for (const child of run.children) {
    if (child.ns !== W_NS) continue;
    switch (child.name) {
      case "t":
        out += child.text;
        break;
      case "tab":
      case "ptab":
        out += "\t";
        break;
      case "cr":
        out += "\n";
        break;
      case "noBreakHyphen":
        out += "-";
        break;
      case "br": {
        const type = wAttr(child, "type") ?? "textWrapping";
        if (!["textWrapping", "page", "column"].includes(type)) throw new DocxError(`invalid break type '${type}'`);
        out += type === "textWrapping" ? "\n" : "";
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** CT_P.text: w:r | w:hyperlink(그 안의 w:r) */
function paragraphText(paragraph: XmlElement): string {
  let out = "";
  for (const child of paragraph.children) {
    if (isW(child, "r")) out += runText(child);
    else if (isW(child, "hyperlink")) {
      for (const run of wChildren(child, "r")) out += runText(run);
    }
  }
  return out;
}

function cellText(tc: XmlElement): string {
  return wChildren(tc, "p").map(paragraphText).join("\n");
}

function gridSpan(tc: XmlElement): number {
  const tcPr = wChild(tc, "tcPr");
  if (!tcPr) return 1;
  const span = wChild(tcPr, "gridSpan");
  return span ? decimalAttr(span, "val", 1) : 1;
}

function vMerge(tc: XmlElement): string | null {
  const tcPr = wChild(tc, "tcPr");
  if (!tcPr) return null;
  const merge = wChild(tcPr, "vMerge");
  if (!merge) return null;
  const val = wAttr(merge, "val") ?? "continue";
  if (val !== "continue" && val !== "restart") throw new DocxError(`invalid vMerge value '${val}'`);
  return val;
}

function gridBefore(tr: XmlElement): number {
  const trPr = wChild(tr, "trPr");
  if (!trPr) return 0;
  const before = wChild(trPr, "gridBefore");
  return before ? decimalAttr(before, "val", 0) : 0;
}

interface Located {
  tbl: XmlElement;
  rows: XmlElement[];
}

function tcAtGridOffset(tr: XmlElement, gridOffset: number): XmlElement {
  let remaining = gridOffset - gridBefore(tr);
  for (const tc of wChildren(tr, "tc")) {
    if (remaining < 0) break;
    if (remaining === 0) return tc;
    remaining -= gridSpan(tc);
  }
  throw new DocxError(`no \`tc\` element at grid_offset=${gridOffset}`);
}

function rootCell(location: Located, rowIndex: number, tc: XmlElement, tcIndex: number): XmlElement {
  if (vMerge(tc) !== "continue") return tc;
  if (rowIndex === 0) throw new DocxError("no tr above topmost tr in w:tbl");
  const tr = location.rows[rowIndex]!;
  const tcs = wChildren(tr, "tc");
  let offset = gridBefore(tr);
  for (let i = 0; i < tcIndex; i++) offset += gridSpan(tcs[i]!);
  const above = tcAtGridOffset(location.rows[rowIndex - 1]!, offset);
  const aboveTcs = wChildren(location.rows[rowIndex - 1]!, "tc");
  return rootCell(location, rowIndex - 1, above, aboveTcs.indexOf(above));
}

export class DocxTable {
  private readonly location: Located;
  constructor(tbl: XmlElement) {
    this.location = { tbl, rows: wChildren(tbl, "tr") };
  }
  /** table.rows[i].cells 의 글자(합쳐진 칸은 칸 수만큼 되풀이) */
  rowCells(): string[][] {
    const out: string[][] = [];
    this.location.rows.forEach((tr, rowIndex) => {
      const cells: string[] = [];
      wChildren(tr, "tc").forEach((tc, tcIndex) => {
        const root = rootCell(this.location, rowIndex, tc, tcIndex);
        const text = cellText(root);
        const copies = vMerge(tc) === "continue" ? gridSpan(root) : gridSpan(tc);
        for (let i = 0; i < copies; i++) cells.push(text);
      });
      out.push(cells);
    });
    return out;
  }
}

export interface DocxDocument {
  paragraphs: string[];
  tables: DocxTable[];
}

function posixJoin(base: string, target: string): string {
  const parts: string[] = [];
  const source = target.startsWith("/") ? target : `${base}/${target}`;
  for (const part of source.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

export function loadDocx(bytes: Uint8Array): DocxDocument {
  return runSync(loadDocxSteps(bytes));
}

/** loadDocx와 같은 결과. 본문 XML 해석 중간에 양보 지점(yield)이 있다 */
export function* loadDocxSteps(bytes: Uint8Array): Steps<DocxDocument> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (error) {
    throw new DocxError(`File is not a zip file: ${error instanceof Error ? error.message : String(error)}`);
  }
  const read = (name: string): string => {
    const data = Object.prototype.hasOwnProperty.call(files, name) ? files[name] : undefined;
    if (data === undefined) throw new DocxError(`There is no item named '${name}' in the archive`);
    return strFromU8(data);
  };

  const rels = parseXml(read("_rels/.rels"));
  const officeRel = rels.children.find((rel) => rel.name === "Relationship" && rel.attrs.get("Type") === REL_OFFICE_DOCUMENT);
  if (!officeRel) throw new DocxError("no relationship of type 'officeDocument'");
  const target = officeRel.attrs.get("Target") ?? "";
  const partName = posixJoin("", target);

  const types = parseXml(read("[Content_Types].xml"));
  let contentType: string | undefined;
  for (const entry of types.children) {
    if (entry.name === "Override" && entry.attrs.get("PartName") === `/${partName}`) contentType = entry.attrs.get("ContentType");
  }
  if (contentType === undefined) {
    const extension = partName.includes(".") ? partName.slice(partName.lastIndexOf(".") + 1).toLowerCase() : "";
    for (const entry of types.children) {
      if (entry.name === "Default" && (entry.attrs.get("Extension") ?? "").toLowerCase() === extension) contentType = entry.attrs.get("ContentType");
    }
  }
  if (contentType !== WML_DOCUMENT_MAIN) throw new DocxError(`not a Word file, content type is '${contentType ?? ""}'`);

  const document = yield* parseXmlSteps(read(partName));
  const body = wChild(document, "body");
  const paragraphs = body ? wChildren(body, "p").map(paragraphText) : [];
  const tables = body ? wChildren(body, "tbl").map((tbl) => new DocxTable(tbl)) : [];
  return { paragraphs, tables };
}
