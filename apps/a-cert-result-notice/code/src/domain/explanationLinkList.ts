// 문항 해설지 링크 목록(분야 · 세트/차수 · PDF 파일명 · 개별 공유 URL)을 차수·기술분야별 링크로 바꾼다. SharePoint를 부르지 않는 순수 함수라 시험으로 고정한다
// 근거: Contoso 11/9 v2 요청서 시트3 「문항 해설지 링크」 — PDF 47개, 개인 OneDrive의 파일별 공유 주소. 해설지 폴더 자동 채움(explanationFolder.ts)은
//   SharePoint 사이트의 해설지 폴더만 읽으므로, 이 목록은 붙여 넣거나 Excel로 한 번에 넣는다 (결정기록 J71)
//   - 세트 번호 = 응시차수(Monito 결과 파일의 차수. 인사 「신청차수」와 다르면 결과 차수를 따른다 · J91). Set01 → 1차수, 「2차수」 표기도 받는다. 연도는 관리 화면에서 고른 회차의 연도다
//   - 분야 표기는 앱 표준명, 해설지 Word 코드(SWE(WEB) · BA · SEC(…) · N-W), 결과 파일 코드(NW · SECU(…)), PDF 이름의 별칭(DBA(SQL Server) 등)을 받는다.
//     그 밖의 이름은 넣지 않고 이유를 보인다(SW(SE)는 SW(WEB) · SW(APP) 중 어느 쪽인지 알 수 없어 거부한다)
//   - 열은 머리글 행(분야 · URL 열 이름이 있는 행)으로 정한다. 머리글이 없으면 열을 추측하지 않고 읽지 않는다
//   - 파일명의 코드 · 세트가 분야 · 세트/차수 칸과 다르면 어느 쪽이 맞는지 알 수 없어 거부한다
//   - 같은 차수 · 분야에 주소가 다른 줄이 둘 이상이면 모두 거부하고, 같은 주소가 또 나오면 한 번만 쓴다
import { FILE_CODE, RESULT_ROUNDS } from "../engine/convert/standardNames.ts";
import { normalizeExplanationUrl, roundKeyOf } from "./explanationLinks.ts";
import { STD_FIELD_ORDER } from "./fields.ts";
import { LEGACY_WORD_CODES, WORD_CODES } from "./sourceBoard.ts";

/** PDF 목록에만 있는 분야 표기 → 표준 기술분야 (Contoso 11/9 v2 시트3) */
export const PDF_CODE_ALIASES: Readonly<Record<string, string>> = {
  "DBA(SQL Server)": "DBA(MSSQL)",
  "SEC(개인정보컴플라이언스)": "Security(개인정보/컴플라이언스)",
};

/** 비교용 이름: 호환 정규화 → 공백 모두 빼기 → 소문자 */
const textKey = (value: string) => value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

function fieldTable(): Map<string, string> {
  const table = new Map<string, string>();
  const add = (name: string, field: string) => {
    const key = textKey(name);
    const had = table.get(key);
    if (had && had !== field) throw new Error(`해설지 분야 표기 「${name}」가 ${had}와 ${field} 둘에 걸립니다`);
    table.set(key, field);
  };
  for (const field of STD_FIELD_ORDER) add(field, field);
  for (const [field, code] of Object.entries(WORD_CODES)) add(code, field);
  for (const [code, field] of Object.entries(LEGACY_WORD_CODES)) add(code, field);
  for (const [field, code] of FILE_CODE) add(code, field);
  for (const [name, field] of Object.entries(PDF_CODE_ALIASES)) add(name, field);
  return table;
}
const FIELD_OF_TEXT = fieldTable();

/** 목록의 분야 표기 → 표준 기술분야. 모르는 이름이면 이유 */
export function fieldOfListName(text: string): { field: string } | { reason: string } {
  const key = textKey(text);
  if (!key) return { reason: "분야가 비어 있습니다" };
  const field = FIELD_OF_TEXT.get(key);
  if (field) return { field };
  if (key.startsWith("sw(se)") || key === "swe") return { reason: `분야 「${text}」는 SW(WEB) · SW(APP) 중 어느 쪽인지 알 수 없습니다. SWE(WEB) 또는 SWE(APP)로 적어 주세요` };
  return { reason: `분야 「${text}」를 앱의 표준 기술분야로 바꿀 수 없습니다` };
}

const ROUND_RANGE = `${RESULT_ROUNDS[0]}~${RESULT_ROUNDS[RESULT_ROUNDS.length - 1]}`;

/** 세트/차수 칸(Set01 · SET 2 · 2차수 · 2차) → 응시차수 */
export function roundOfSetText(text: string): { round: number } | { reason: string } {
  const m = /^(?:set0*(\d{1,2})|0*(\d{1,2})차수?)$/u.exec(textKey(text));
  if (!m) return { reason: `세트/차수 「${text}」를 읽을 수 없습니다 (Set01 또는 1차수 꼴로 적어 주세요)` };
  const round = Number(m[1] ?? m[2]);
  return RESULT_ROUNDS.includes(round) ? { round } : { reason: `세트/차수 「${text}」: 차수는 ${ROUND_RANGE}만 받습니다` };
}

/** 파일명의 코드와 세트(차수). 「최종CONTOSO_…」처럼 앞에 글자가 붙어도 읽는다. 규칙 밖 이름이면 null */
export function fileNameParts(name: string): { code: string; round: number } | null {
  const m = /CONTOSO_(.+?)_(?:set\s*0*(\d{1,2})|0*(\d{1,2})\s*차수)(?=$|[_.\s(])/iu.exec(name.normalize("NFKC"));
  return m ? { code: m[1].trim(), round: Number(m[2] ?? m[3]) } : null;
}

/** 시트(또는 붙여 넣은 표) 하나. links는 칸에 걸린 하이퍼링크 주소(칸 글자가 주소가 아닐 때 쓴다). 행 번호 = 배열 위치 + 1 */
export interface ListSheet {
  name: string;
  rows: readonly (readonly string[])[];
  links?: readonly (readonly (string | undefined)[] | undefined)[];
}

/** 저장할 링크 하나 (차수 · 분야마다 하나) */
export interface ListLink {
  sheet: string;
  line: number;
  /** 목록에 적힌 분야 · 세트/차수 · 파일명 (그대로) */
  fieldText: string;
  setText: string;
  fileName: string;
  field: string;
  round: number;
  roundKey: string;
  url: string;
}
export interface ListRejection { sheet: string; line: number; text: string; reason: string }
export interface ParsedLinkList {
  links: ListLink[];
  rejected: ListRejection[];
  /** 같은 차수 · 분야 · 주소가 또 나와 한 번만 쓴 줄 수 */
  repeated: number;
  /** 머리글 행을 하나라도 찾았는가. 없으면 아무것도 읽지 않는다 */
  headerFound: boolean;
  /** 다른 시트에서 링크를 읽었을 때, 링크를 하나도 읽지 못해 거부 줄을 보이지 않은 시트 (요청서 같은 통합 문서의 다른 표) */
  skippedSheets: string[];
}

interface Columns { field: number; round: number; file: number; url: number }

/** 머리글 행이면 열 위치. 주소 칸이 있거나 긴 문장 칸만 있는 행(제목 · 안내)은 머리글로 보지 않는다 */
function headerColumns(row: readonly string[]): Columns | null {
  if (row.some((c) => /^https?:\/\//i.test(c.trim()))) return null;
  const keys = row.map((c) => { const k = textKey(c); return k.length <= 20 ? k : ""; });
  const taken = new Set<number>();
  const find = (test: (k: string) => boolean) => {
    const at = keys.findIndex((k, i) => !!k && !taken.has(i) && test(k));
    if (at >= 0) taken.add(at);
    return at;
  };
  const url = find((k) => k.includes("url") || k.includes("링크") || k.includes("주소"));
  const field = find((k) => k.includes("분야"));
  const round = find((k) => k.includes("차수") || k.includes("세트") || k.startsWith("set"));
  const file = find((k) => k.includes("파일"));
  return url >= 0 && field >= 0 && (round >= 0 || file >= 0) ? { field, round, file, url } : null;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fieldRank = (field: string) => { const i = STD_FIELD_ORDER.indexOf(field); return i < 0 ? STD_FIELD_ORDER.length : i; };

interface RowText { fieldText: string; setText: string; fileName: string; urlText: string }

/** 데이터 행 하나 → 분야 · 차수 · 주소. 받을 수 없으면 이유 */
function readRow({ fieldText, setText, fileName, urlText }: RowText): { field: string; round: number; url: string } | { reason: string } {
  if (!urlText) return { reason: "URL이 비어 있습니다" };
  let url: string;
  try { url = normalizeExplanationUrl(urlText); } catch (e) { return { reason: messageOf(e) }; }
  const file = fileName ? fileNameParts(fileName) : null;
  const fileField = file ? fieldOfListName(file.code) : null;
  let field: string;
  if (fieldText) {
    const f = fieldOfListName(fieldText);
    if ("reason" in f) return f;
    field = f.field;
    if (file && fileField && "field" in fileField && fileField.field !== field)
      return { reason: `파일명의 분야(${file.code} → ${fileField.field})가 분야 칸(${fieldText} → ${field})과 다릅니다` };
  } else if (fileField) {
    if ("reason" in fileField) return { reason: `파일명: ${fileField.reason}` };
    field = fileField.field;
  } else return { reason: "분야가 비어 있습니다" };
  let round: number;
  if (setText) {
    const r = roundOfSetText(setText);
    if ("reason" in r) return r;
    round = r.round;
    if (file && file.round !== round) return { reason: `파일명의 차수(${file.round}차수)가 세트/차수 칸(${setText})과 다릅니다` };
  } else if (file) {
    if (!RESULT_ROUNDS.includes(file.round)) return { reason: `파일명의 차수(${file.round}차수): 차수는 ${ROUND_RANGE}만 받습니다` };
    round = file.round;
  } else return { reason: "세트/차수가 비어 있습니다" };
  return { field, round, url };
}

/** 시트들의 목록 → 차수 · 분야별 링크와 거부한 줄. year는 관리 화면에서 고른 회차의 연도 */
export function parseExplanationList(sheets: readonly ListSheet[], year: number): ParsedLinkList {
  let found: ListLink[] = [];
  let rejected: ListRejection[] = [];
  let headerFound = false;
  for (const sheet of sheets) {
    let cols: Columns | null = null;
    for (let index = 0; index < sheet.rows.length; index++) {
      const row = sheet.rows[index];
      const header = headerColumns(row);
      if (header) { cols = header; headerFound = true; continue; }
      if (!cols) continue;
      const at = (i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
      const text: RowText = { fieldText: at(cols.field), setText: at(cols.round), fileName: at(cols.file), urlText: at(cols.url) };
      const href = sheet.links?.[index]?.[cols.url]?.trim();
      if (href && !/^https?:\/\//i.test(text.urlText)) text.urlText = href;
      // 빈 행 · 표 밖의 각주(번호 칸에만 글이 있는 행)는 건너뛴다
      if (!text.fieldText && !text.setText && !text.fileName && !text.urlText) continue;
      const line = index + 1;
      const r = readRow(text);
      if ("reason" in r) {
        rejected.push({ sheet: sheet.name, line, text: text.fileName || [text.fieldText, text.setText].filter(Boolean).join(" ") || text.urlText, reason: r.reason });
        continue;
      }
      found.push({ sheet: sheet.name, line, fieldText: text.fieldText, setText: text.setText, fileName: text.fileName, ...r, roundKey: roundKeyOf({ year, round: r.round }) });
    }
  }
  // 링크를 읽은 시트가 있으면, 링크를 하나도 읽지 못한 시트(머리글 비슷한 행이 있는 다른 표)의 거부 줄은 보이지 않는다
  const useful = new Set(found.map((l) => l.sheet));
  const skippedSheets = useful.size ? [...new Set(rejected.map((r) => r.sheet))].filter((s) => !useful.has(s)) : [];
  if (skippedSheets.length) rejected = rejected.filter((r) => useful.has(r.sheet));
  found = found.filter((l) => useful.has(l.sheet));
  // 같은 차수 · 분야: 주소가 하나면 한 번만 쓰고, 다르면 어느 것을 쓸지 정할 수 없어 모두 거부한다
  const groups = new Map<string, ListLink[]>();
  for (const link of found) groups.set(`${link.roundKey}|${link.field}`, [...(groups.get(`${link.roundKey}|${link.field}`) ?? []), link]);
  const links: ListLink[] = [];
  let repeated = 0;
  for (const group of groups.values()) {
    if (new Set(group.map((l) => l.url)).size === 1) { links.push(group[0]); repeated += group.length - 1; continue; }
    const where = group.map((l) => (sheets.length > 1 ? `${l.sheet} ${l.line}행` : `${l.line}행`)).join(", ");
    for (const l of group) rejected.push({ sheet: l.sheet, line: l.line, text: l.fileName || `${l.fieldText} ${l.setText}`.trim(),
      reason: `같은 차수 · 분야(${year}년 ${l.round}차수 ${l.field})에 주소가 다른 줄이 있습니다 (${where})` });
  }
  links.sort((a, b) => a.round - b.round || fieldRank(a.field) - fieldRank(b.field));
  rejected.sort((a, b) => a.sheet.localeCompare(b.sheet) || a.line - b.line);
  return { links, rejected, repeated, headerFound, skippedSheets };
}

/** Excel에서 복사한 표(탭으로 나뉜 글)를 행으로 나눈다. 칸 안 줄바꿈 · 탭 · 따옴표는 Excel처럼 큰따옴표로 감싼 칸에서 받는다 */
export function rowsOfPastedText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let i = 0;
  const s = text.replace(/^\ufeff/u, "");
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\"" && cell === "") {
      // 큰따옴표로 감싼 칸: 「""」는 따옴표 하나
      i += 1;
      while (i < s.length) {
        if (s[i] === "\"") { if (s[i + 1] === "\"") { cell += "\""; i += 2; continue; } i += 1; break; }
        cell += s[i]; i += 1;
      }
      continue;
    }
    if (ch === "\t") { row.push(cell); cell = ""; i += 1; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(cell); rows.push(row); row = []; cell = "";
      i += ch === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += ch; i += 1;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export type ImportChange = "created" | "updated" | "unchanged";
export interface ImportRow extends ListLink { change: ImportChange; previous: string }

/** 저장 계획: 링크가 없던 분야는 새로 넣고, 다른 주소가 있던 분야는 목록 주소로 바꾼다. 목록에 없는 분야의 링크는 건드리지 않는다.
 *  current는 차수 키 → (분야 → 지금 링크) */
export function planExplanationImport(links: readonly ListLink[], current: ReadonlyMap<string, ReadonlyMap<string, { url: string }>>): ImportRow[] {
  return links.map((link) => {
    const previous = current.get(link.roundKey)?.get(link.field)?.url ?? "";
    const change: ImportChange = !previous ? "created" : previous === link.url ? "unchanged" : "updated";
    return { ...link, change, previous };
  });
}
