// python-docx 1.2.0 Document(path).tables / .paragraphs 의 읽기 동작을 옮긴 것 (변환기가 읽는 것만).
// 순수 JS(DOMParser 미사용).
//
// 구현은 Job(제너레이터) 하나이고 readDocxTables/readDocxParagraphs는 그것을 끝까지 돌린 결과다. 큰 본문 XML을 파싱·순회하는 동안
// 곳곳에서 양보한다. 같은 bytes를 여러 번 읽는 파이프라인을 위해 bytes(Uint8Array) 객체별로 결과를 기억한다(성공만 기억;
// 한 번 읽은 bytes의 내용은 바꾸지 않는다는 전제). 기억한 것은 복사해서 돌려주므로 호출한 쪽이 바꿔도 다음 호출에 새지 않는다.
import { DocxOpenError } from "./types.ts";
import type { DocxRow, DocxTable } from "./types.ts";
import { parseXmlBytesJob } from "./xml.ts";
import type { XmlNode } from "./xml.ts";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";
import { BadZipError, ZipKeyError, openZip } from "./zipRead.ts";
import type { ZipArchive } from "./zipRead.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const PKG_CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const OFFICE_DOCUMENT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const WML_DOCUMENT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

const w = (name: string): string => `{${W_NS}}${name}`;
const W_VAL = w("val");
const W_TYPE = w("type");

function pyInt(text: string): number {
  if (!/^\s*[+-]?\d+(?:_\d+)*\s*$/.test(text)) throw new Error(`invalid literal for int() with base 10: '${text}'`);
  return Number(text.trim().replace(/_/g, "")) || 0;
}

// ───────────────────────── OPC 패키지 ─────────────────────────

interface Relationship {
  id: string;
  type: string;
  targetRef: string;
  external: boolean;
}

function posixSplit(path: string): [string, string] {
  const i = path.lastIndexOf("/") + 1;
  let head = path.slice(0, i);
  const tail = path.slice(i);
  if (head && head !== "/".repeat(head.length)) head = head.replace(/\/+$/, "");
  return [head, tail];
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

// PackURI.from_rel_ref: posixpath.abspath(posixpath.join(baseURI, relative_ref))
function partnameOf(baseUri: string, targetRef: string): string {
  const joined = targetRef.startsWith("/") ? targetRef : baseUri.endsWith("/") ? baseUri + targetRef : `${baseUri}/${targetRef}`;
  return posixNormpath(joined);
}

function baseUriOf(partname: string): string {
  return posixSplit(partname)[0];
}

function relsMemberOf(partname: string): string {
  const [base, filename] = posixSplit(partname);
  const folder = base.endsWith("/") ? base : `${base}/`;
  return `${folder}_rels/${filename}.rels`.slice(1);
}

function extensionOf(partname: string): string {
  const base = posixSplit(partname)[1].replace(/^\.+/, "");
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1) : "";
}

function* readRelationshipsJob(zip: ZipArchive, partname: string): Job<Relationship[]> {
  const member = relsMemberOf(partname);
  if (!zip.has(member)) return [];
  const root = yield* parseXmlBytesJob(yield* zip.readJob(member));
  const rels: Relationship[] = [];
  for (const node of root.children) {
    if (node.tag !== `{${PKG_REL_NS}}Relationship`) continue;
    const id = node.attrib["Id"];
    const type = node.attrib["Type"];
    const targetRef = node.attrib["Target"];
    if (id === undefined || type === undefined || targetRef === undefined) throw new Error("Relationship requires Id, Type and Target");
    rels.push({ id, type, targetRef, external: node.attrib["TargetMode"] === "External" });
  }
  return rels;
}

class ContentTypes {
  private overrides = new Map<string, string>();
  private defaults = new Map<string, string>();

  constructor(root: XmlNode) {
    for (const node of root.children) {
      if (node.tag !== `{${PKG_CT_NS}}Override`) continue;
      const partName = node.attrib["PartName"];
      const contentType = node.attrib["ContentType"];
      if (partName === undefined || contentType === undefined) throw new Error("Override requires PartName and ContentType");
      this.overrides.set(partName.toLowerCase(), contentType);
    }
    for (const node of root.children) {
      if (node.tag !== `{${PKG_CT_NS}}Default`) continue;
      const extension = node.attrib["Extension"];
      const contentType = node.attrib["ContentType"];
      if (extension === undefined || contentType === undefined) throw new Error("Default requires Extension and ContentType");
      this.defaults.set(extension.toLowerCase(), contentType);
    }
  }

  lookup(partname: string): string {
    const override = this.overrides.get(partname.toLowerCase());
    if (override !== undefined) return override;
    const byExtension = this.defaults.get(extensionOf(partname).toLowerCase());
    if (byExtension !== undefined) return byExtension;
    throw new ZipKeyError(`no content type for partname '${partname}' in [Content_Types].xml`);
  }
}

// PackageReader.from_file + Document(): 본문(main document part)의 XML 루트
function* readMainDocumentJob(zip: ZipArchive): Job<XmlNode> {
  if (!zip.has("[Content_Types].xml")) throw new ZipKeyError("There is no item named '[Content_Types].xml' in the archive");
  const contentTypes = new ContentTypes(yield* parseXmlBytesJob(yield* zip.readJob("[Content_Types].xml")));
  const packageRels = yield* readRelationshipsJob(zip, "/");

  const visited = new Set<string>();
  const parts = new Map<string, string>();
  // 본문 파트는 걸어 다니며 이미 풀었으니 그 바이트를 두었다가 다시 풀지 않는다
  const mainBytes = new Map<string, Uint8Array>();
  function* walk(rels: Relationship[], baseUri: string): Job<void> {
    for (const rel of rels) {
      if (rel.external) continue;
      const partname = partnameOf(baseUri, rel.targetRef);
      if (visited.has(partname)) continue;
      visited.add(partname);
      const partRels = yield* readRelationshipsJob(zip, partname);
      // 모든 파트를 한 번 풀어 본다(깨진 파트는 여기서 오류가 난다)
      const data = yield* zip.readJob(partname.slice(1));
      const contentType = contentTypes.lookup(partname);
      parts.set(partname, contentType);
      if (contentType === WML_DOCUMENT_MAIN) mainBytes.set(partname, data);
      yield* walk(partRels, baseUriOf(partname));
    }
  }
  yield* walk(packageRels, "/");

  const byId = new Map<string, Relationship>();
  for (const rel of packageRels) byId.set(rel.id, rel);
  const matching = [...byId.values()].filter((rel) => rel.type === OFFICE_DOCUMENT);
  if (matching.length === 0) throw new ZipKeyError(`no relationship of type '${OFFICE_DOCUMENT}' in collection`);
  if (matching.length > 1) throw new Error(`multiple relationships of type '${OFFICE_DOCUMENT}' in collection`);
  const main = matching[0];
  if (main.external) throw new Error("target_part property on _Relationship is undefined when target mode is External");
  const mainPartname = partnameOf("/", main.targetRef);
  const contentType = parts.get(mainPartname) as string;
  if (contentType !== WML_DOCUMENT_MAIN) throw new Error(`file is not a Word file, content type is '${contentType}'`);
  const data = mainBytes.get(mainPartname) ?? (yield* zip.readJob(mainPartname.slice(1)));
  return yield* parseXmlBytesJob(data);
}

function* openBodyJob(bytes: Uint8Array): Job<XmlNode> {
  let root: XmlNode;
  try {
    root = yield* readMainDocumentJob(openZip(bytes));
  } catch (error) {
    if (error instanceof BadZipError || error instanceof ZipKeyError) throw new DocxOpenError(error.message);
    throw error;
  }
  if (root.tag !== w("document")) throw new Error("main document part root is not w:document");
  const body = root.children.find((child) => child.tag === w("body"));
  if (body === undefined) throw new Error("w:document has no w:body");
  return body;
}

// ───────────────────────── 글자 ─────────────────────────

// CT_R.text: 자식 w:br | w:cr | w:noBreakHyphen | w:ptab | w:t | w:tab 을 순서대로 이어 붙인다
function runText(run: XmlNode): string {
  let out = "";
  for (const child of run.children) {
    switch (child.tag) {
      case w("br"): {
        const type = child.attrib[W_TYPE];
        out += type === undefined || type === "textWrapping" ? "\n" : "";
        break;
      }
      case w("cr"):
        out += "\n";
        break;
      case w("noBreakHyphen"):
        out += "-";
        break;
      case w("ptab"):
      case w("tab"):
        out += "\t";
        break;
      case w("t"):
        out += child.text ?? "";
        break;
      default:
        break;
    }
  }
  return out;
}

// CT_P.text: 자식 w:r | w:hyperlink 의 글자를 문서 순서로 이어 붙인다
function paragraphText(paragraph: XmlNode): string {
  let out = "";
  for (const child of paragraph.children) {
    if (child.tag === w("r")) {
      out += runText(child);
    } else if (child.tag === w("hyperlink")) {
      for (const run of child.children) if (run.tag === w("r")) out += runText(run);
    }
  }
  return out;
}

function childrenOf(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

function cellText(tc: XmlNode): string {
  return childrenOf(tc, w("p")).map(paragraphText).join("\n");
}

// 칸 안 어디에든 그림(w:drawing, 옛 VML w:pict, 붙여 넣은 개체 w:object)이 있는지 — Python cell._tc.xpath(".//w:drawing|.//w:pict|.//w:object")
const IMAGE_TAGS = new Set([w("drawing"), w("pict"), w("object")]);
function hasImage(node: XmlNode): boolean {
  return node.children.some((child) => IMAGE_TAGS.has(child.tag) || hasImage(child));
}

// ───────────────────────── 표 ─────────────────────────

function firstChildOf(node: XmlNode, tag: string): XmlNode | null {
  return node.children.find((child) => child.tag === tag) ?? null;
}

function gridSpan(tc: XmlNode): number {
  const tcPr = firstChildOf(tc, w("tcPr"));
  if (tcPr === null) return 1;
  const gridSpanNode = firstChildOf(tcPr, w("gridSpan"));
  if (gridSpanNode === null) return 1;
  const val = gridSpanNode.attrib[W_VAL];
  if (val === undefined) throw new Error("required 'w:val' attribute not present on element w:gridSpan");
  return pyInt(val);
}

function isVMergeContinue(tc: XmlNode): boolean {
  const tcPr = firstChildOf(tc, w("tcPr"));
  if (tcPr === null) return false;
  const vMerge = firstChildOf(tcPr, w("vMerge"));
  if (vMerge === null) return false;
  const val = vMerge.attrib[W_VAL];
  return val === undefined || val === "continue";
}

function gridBefore(tr: XmlNode): number {
  const trPr = firstChildOf(tr, w("trPr"));
  if (trPr === null) return 0;
  const node = firstChildOf(trPr, w("gridBefore"));
  if (node === null) return 0;
  const val = node.attrib[W_VAL];
  if (val === undefined) throw new Error("required 'w:val' attribute not present on element w:gridBefore");
  return pyInt(val);
}

function tcAtGridOffset(tr: XmlNode, gridOffset: number): XmlNode {
  let remaining = gridOffset - gridBefore(tr);
  for (const tc of childrenOf(tr, w("tc"))) {
    if (remaining < 0) break;
    if (remaining === 0) return tc;
    remaining -= gridSpan(tc);
  }
  throw new Error(`no \`tc\` element at grid_offset=${gridOffset}`);
}

function gridOffsetOf(tr: XmlNode, tc: XmlNode): number {
  let offset = gridBefore(tr);
  for (const sibling of childrenOf(tr, w("tc"))) {
    if (sibling === tc) break;
    offset += gridSpan(sibling);
  }
  return offset;
}

// _Row.cells.iter_tc_cells: vMerge="continue" 이면 윗줄의 같은 칸으로 따라 올라간다
function tcCells(trs: XmlNode[], rowIndex: number, tc: XmlNode): Array<[string, boolean]> {
  if (isVMergeContinue(tc)) {
    if (rowIndex === 0) throw new Error("no tr above topmost tr in w:tbl");
    const above = trs[rowIndex - 1];
    return tcCells(trs, rowIndex - 1, tcAtGridOffset(above, gridOffsetOf(trs[rowIndex], tc)));
  }
  const cell: [string, boolean] = [cellText(tc), hasImage(tc)];
  const span = gridSpan(tc);
  const out: Array<[string, boolean]> = [];
  for (let i = 0; i < span; i++) out.push(cell);
  return out;
}

// 표 하나: 행마다 칸 글자를 모은다. 칸 수백 개마다 양보한다
function* tablesJob(body: XmlNode): Job<DocxTable[]> {
  const tables: DocxTable[] = [];
  let work = 0;
  for (const tbl of childrenOf(body, w("tbl"))) {
    const trs = childrenOf(tbl, w("tr"));
    const rows: DocxRow[] = [];
    for (let rowIndex = 0; rowIndex < trs.length; rowIndex++) {
      const cellTexts: string[] = [];
      const cellImages: boolean[] = [];
      for (const tc of childrenOf(trs[rowIndex], w("tc"))) {
        for (const [cellTextValue, image] of tcCells(trs, rowIndex, tc)) {
          cellTexts.push(cellTextValue);
          cellImages.push(image);
        }
        if (++work >= TABLE_CELLS_PER_SLICE) {
          work = 0;
          yield "docx:tables";
        }
      }
      rows.push({ cellTexts, cellImages });
    }
    tables.push({ rows });
  }
  return tables;
}

function* paragraphsJob(body: XmlNode): Job<string[]> {
  const out: string[] = [];
  for (const paragraph of childrenOf(body, w("p"))) {
    out.push(paragraphText(paragraph));
    if (out.length % PARAGRAPHS_PER_SLICE === 0) yield "docx:paragraphs";
  }
  return out;
}

// ───────────────────────── 캐시 · 공개 API ─────────────────────────

const TABLE_CELLS_PER_SLICE = 300;
const PARAGRAPHS_PER_SLICE = 500;

interface DocxCache {
  tables?: DocxTable[];
  paragraphs?: string[];
}

const docxCaches = new WeakMap<Uint8Array, DocxCache>();

function cacheOf(bytes: Uint8Array): DocxCache {
  let cache = docxCaches.get(bytes);
  if (cache === undefined) {
    cache = {};
    docxCaches.set(bytes, cache);
  }
  return cache;
}

// 본문을 읽어 단락(오류가 날 수 없다)을 먼저, 이어서 필요하면 표를 계산해 캐시에 넣는다. 표에서 난 오류는 던지고 캐시하지 않는다
function* computeJob(bytes: Uint8Array, withTables: boolean): Job<DocxCache> {
  const cache = cacheOf(bytes);
  const body = yield* openBodyJob(bytes);
  if (cache.paragraphs === undefined) cache.paragraphs = yield* paragraphsJob(body);
  if (withTables && cache.tables === undefined) cache.tables = yield* tablesJob(body);
  return cache;
}

const copyTables = (tables: DocxTable[]): DocxTable[] => tables.map((table) => ({ rows: table.rows.map((row) => ({ cellTexts: row.cellTexts.slice(), cellImages: row.cellImages.slice() })) }));

// Document(path).tables → 각 표의 행·칸 글자 (본문 바로 아래의 표만; 중첩 표는 칸 글자에 들어가지 않는다)
export function readDocxTables(bytes: Uint8Array): DocxTable[] {
  const cache = cacheOf(bytes);
  if (cache.tables !== undefined) return copyTables(cache.tables);
  return copyTables(runSync(computeJob(bytes, true)).tables as DocxTable[]);
}

// Document(path).paragraphs → 본문 바로 아래 단락들의 paragraph.text
export function readDocxParagraphs(bytes: Uint8Array): string[] {
  const cache = cacheOf(bytes);
  if (cache.paragraphs !== undefined) return cache.paragraphs.slice();
  return (runSync(computeJob(bytes, false)).paragraphs as string[]).slice();
}

// readDocxTables/readDocxParagraphs 전에 양보하며 미리 읽어 캐시를 채운다. 오류는 던지지 않고 캐시도 하지 않는다
// (동기 경로가 나중에 같은 오류를 제대로 낸다).
export function* warmDocx(bytes: Uint8Array): Job<void> {
  try {
    const cache = cacheOf(bytes);
    if (cache.tables !== undefined && cache.paragraphs !== undefined) return;
    yield* computeJob(bytes, true);
  } catch {
    // 미리 읽기는 실패해도 아무 일도 없었던 것과 같다
  }
}
