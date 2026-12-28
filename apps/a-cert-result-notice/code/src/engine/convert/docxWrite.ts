// convert_real_inputs.write_question_doc(path, track, questions, field, batch_key) + make_reproducible(path)
// python-docx 1.2.0이 기본 템플릿으로 저장한 해설지 docx와 바이트까지 같게 만든다.
// 문항 내용이 달라지는 파트는 word/document.xml뿐이다. 나머지 파트는 docxTemplate.ts의 저장 바이트를 그대로 쓴다.
import { pyStr, pyStrip } from "./pyvalue.ts";
import { fixCoreTime } from "./xlsxWrite.ts";
import { packJob, writeZipJob } from "./zipWrite.ts";
import type { PackedData, ZipEntry } from "./zipWrite.ts";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";
import { DOCUMENT_HEAD, DOCUMENT_PART, DOCUMENT_TAIL, DOCX_PART_NAMES, staticPartJob } from "./docxTemplate.ts";

// write_question_doc의 YEAR, ROUND = 2026, 1 (batch_key가 비었을 때만 쓴다)
const DEFAULT_BATCH_KEY = "2026-1";

const XML_INCOMPATIBLE = "All strings must be XML compatible: Unicode or ASCII, no NULL bytes or control characters";

// lxml이 텍스트로 받지 않는 글자: 탭·줄바꿈 말고 0x20 미만 제어문자, 짝 없는 서로게이트, U+FFFE, U+FFFF
const INVALID_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function escapeText(text: string): string {
  return text.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

// _RunContentAppender: 탭은 <w:tab/>, \r·\n은 각각 <w:br/>, 나머지는 이어진 글자를 한 <w:t>로 묶는다.
// 탭·줄바꿈은 서로게이트 쌍의 일부가 될 수 없어서 코드 단위로 나눠도 글자(코드포인트) 단위로 나눈 것과 같다.
const BREAKS = /[\t\r\n]/g;

function textRun(buffer: string): string {
  const preserve = pyStrip(buffer) !== buffer ? ' xml:space="preserve"' : "";
  return `<w:t${preserve}>${escapeText(buffer)}</w:t>`;
}

function runContent(text: string): string {
  // 탭·줄바꿈은 INVALID_TEXT의 어느 경우에도 끼지 않으므로 조각마다 검사하는 것과 통째로 한 번 검사하는 것은 결과가 같다
  if (INVALID_TEXT.test(text)) throw new Error(XML_INCOMPATIBLE);
  let xml = "";
  let start = 0;
  BREAKS.lastIndex = 0;
  for (;;) {
    const match = BREAKS.exec(text);
    const end = match ? match.index : text.length;
    if (end > start) xml += textRun(text.slice(start, end));
    if (!match) return xml;
    xml += match[0] === "\t" ? "<w:tab/>" : "<w:br/>";
    start = end + 1;
  }
}

function runXml(text: string): string {
  const content = runContent(text);
  return content ? `<w:r>${content}</w:r>` : "<w:r/>";
}

// document.add_paragraph(text) / add_heading(text, level)
function paragraphXml(text: string, styleId: string | null): string {
  const style = styleId === null ? "" : `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>`;
  const run = text ? runXml(text) : "";
  return style || run ? `<w:p>${style}${run}</w:p>` : "<w:p/>";
}

function headingXml(text: string, level: number): string {
  return paragraphXml(text, level === 0 ? "Title" : `Heading${level}`);
}

// 본문 너비(12240-1800-1800 = 8640 twips)를 두 열로 나눈 4320
const TABLE_START =
  '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:type="auto" w:w="0"/>' +
  '<w:tblLook w:firstColumn="1" w:firstRow="1" w:lastColumn="0" w:lastRow="0" w:noHBand="0" w:noVBand="1" w:val="04A0"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4320"/><w:gridCol w:w="4320"/></w:tblGrid>';

function cellXml(text: string): string {
  return `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4320"/></w:tcPr><w:p>${runXml(text)}</w:p></w:tc>`;
}

// cell.text = 값 은 문자열만 받는다 (None·숫자는 Python에서 TypeError)
function cellText(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`${what}: 'str' expected, got ${value === null ? "NoneType" : typeof value}`);
  return value;
}

function required(question: Record<string, unknown>, key: string): unknown {
  if (!(key in question) || question[key] === undefined) throw new Error(`KeyError: '${key}'`);
  return question[key];
}

function tableRows(question: Record<string, unknown>): Array<[string, string]> {
  const type = "type" in question && question.type !== undefined ? question.type : "";
  return [
    ["문항 제목", cellText(required(question, "title"), "title")],
    ["핵심스킬", cellText(required(question, "skill"), "skill")],
    ["문항 유형", cellText(type, "type")],
    ["배점", pyStr(required(question, "max"))],
    ["정답", cellText(required(question, "answer"), "answer")],
    ["해설", cellText(required(question, "explanation"), "explanation")],
  ];
}

// 정적 파트(템플릿 풀기·압축·crc)는 한 번만 계산해 모듈에 둔다. 바뀌지 않는 값이라 쓰는 쪽은 복사만 한다.
interface StaticDocxPart {
  name: string;
  data: Uint8Array;
  packed: PackedData;
}

let staticParts: StaticDocxPart[] | null = null;

// 처음 부를 때만 오래 걸리는 일(styles.xml 풀기·압축 등)을 조각으로 나눈다. 이미 계산했으면 바로 돌려준다.
function* staticPartsJob(): Job<StaticDocxPart[]> {
  if (staticParts) return staticParts;
  const parts: StaticDocxPart[] = [];
  for (const name of DOCX_PART_NAMES) {
    if (name === DOCUMENT_PART) continue;
    const raw = (yield* staticPartJob(name)) as Uint8Array;
    const data = name === "docProps/core.xml" ? fixCoreTime(raw) : raw;
    parts.push({ name, data, packed: yield* packJob(data) });
    yield "docx:template";
  }
  staticParts ??= parts;
  return staticParts;
}

// 템플릿 정적 파트를 미리 풀고 압축해 둔다 (이후 해설지 만들기가 훨씬 빨라진다). 이미 했으면 바로 끝난다.
export function* warmDocxTemplateJob(): Job<void> {
  yield* staticPartsJob();
}

// 한 번 양보 사이에 만들어도 되는 본문 xml 글자 수 (1~3 ms)
const BODY_BUDGET = 40_000;

// track은 제목에 쓸 차수 이름, field는 「직무분야:」 줄에 쓸 표준 분야 이름(없으면 track)이다.
export function* questionDocBytesJob(
  track: string,
  questions: ReadonlyArray<Record<string, unknown>>,
  field: string | null = null,
  batchKey: string | null = null,
): Job<Uint8Array> {
  const statics = yield* staticPartsJob();

  // 본문은 모두 lxml이 받는 글자만 담으므로(짝 없는 서로게이트는 runContent에서 오류) 문항 경계에서 잘라 인코딩해도 통째로 인코딩한 것과 같다
  const encoder = new TextEncoder();
  const pieces: Uint8Array[] = [encoder.encode(DOCUMENT_HEAD)];
  let size = pieces[0].length;
  let pending: string[] = [];
  let work = 0;
  const flush = (): void => {
    if (pending.length === 0) return;
    const bytes = encoder.encode(pending.join(""));
    pieces.push(bytes);
    size += bytes.length;
    pending = [];
  };
  const add = (xml: string): void => {
    pending.push(xml);
    work += xml.length;
  };

  add(headingXml(`${track} 기술인증제 문항 해설 (원본 변환)`, 0));
  add(paragraphXml(`batch_key: ${batchKey || DEFAULT_BATCH_KEY}`, null));
  add(paragraphXml(`직무분야: ${field || track}`, null));
  for (let index = 0; index < questions.length; index++) {
    if (!(index in questions)) continue; // Array.prototype.forEach처럼 빈 칸은 건너뛴다
    const question = questions[index];
    add(headingXml(`${index + 1}. ${pyStr(required(question, "title"))}`, 1));
    const rows = tableRows(question);
    add(TABLE_START);
    for (const [key, value] of rows) {
      add(`<w:tr>${cellXml(key)}${cellXml(value)}</w:tr>`);
      if (work >= BODY_BUDGET) {
        work = 0;
        flush();
        yield "docx:body";
      }
    }
    add("</w:tbl>");
  }
  pending.push(DOCUMENT_TAIL);
  flush();

  const document = new Uint8Array(size);
  let position = 0;
  for (const piece of pieces) {
    document.set(piece, position);
    position += piece.length;
  }
  yield "docx:body";

  const byName = new Map(statics.map((part) => [part.name, part]));
  const entries: ZipEntry[] = DOCX_PART_NAMES.map((name) => {
    if (name === DOCUMENT_PART) return { name, data: document };
    const part = byName.get(name) as StaticDocxPart;
    return { name, data: part.data, packed: part.packed };
  });
  return yield* writeZipJob(entries);
}

export function questionDocBytes(
  track: string,
  questions: ReadonlyArray<Record<string, unknown>>,
  field: string | null = null,
  batchKey: string | null = null,
): Uint8Array {
  return runSync(questionDocBytesJob(track, questions, field, batchKey));
}
