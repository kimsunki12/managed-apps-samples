// convert_real_inputs.py 136–577줄: 원본 엑셀·Word 읽기와 입력 파일 찾기·고르기.
// Path 인자는 모두 SourceFile이다. 폴더를 훑는 roots는 앱이 올린 파일 배열(SourceFile[])로 대신한다.
import { AREA_ROW_PREFIX, AREA_VALUE, DEFAULT_POINTS, DOCUMENT_EXTENSIONS, MIN_MATCH_KEY, POINTS, SHARED_PATTERNS, SKILL_ROW_KEYS } from "./crConstants.ts";
import * as core from "./coreSkillDefinitions.ts";
import { readDocxTables } from "./docxRead.ts";
import { ConversionError, MissingFileError, MissingSheetError, cross, single } from "./errors.ts";
import { PY_WS_CLASS, PyFloat, PyTimedelta, casefold, cmpKeys, cmpPy, pySplit, pyStr, pyStrip, strptimeYymmdd } from "./pyvalue.ts";
import type { Cell } from "./pyvalue.ts";
import { sha256Hex } from "./sha256.ts";
import * as std from "./standardNames.ts";
import { DocxOpenError, XlsxOpenError, state, stemOf, suffixOf } from "./types.ts";
import { headerKey, headerMatches, headerRowIndex, HEADER_SCAN_ROWS } from "../../domain/headerMatch.ts";
import { encryptedOfficeProblem } from "../../domain/encryptedOffice.ts";
import type { DocxRow, DocxTable, SourceFile, Workbook } from "./types.ts";
import { pickMappingSheet } from "./mappingNames.ts";
import { loadWorkbook, warmXlsx } from "./xlsxRead.ts";
import { warmDocx } from "./docxRead.ts";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";

const WS_RUN = new RegExp(`[${PY_WS_CLASS}]+`, "gu");
const WS = `[${PY_WS_CLASS}]`;

// 문서 표 한 칸에서 꺼낸 문항 하나. 키 순서는 Python dict의 삽입 순서와 같다 (title → type → … → label → max)
export interface AreaValue {
  area: string;
  detail: string;
  level: string;
}
export interface Question {
  title: string;
  type?: string;
  answer?: string;
  explanation?: string;
  skill?: string;
  area?: AreaValue;
  skillFrom?: string;
  label: string;
  max: number;
}
// resolve_word_skills가 읽는 핵심스킬 정의의 모양 (core_skill_definitions의 skill 하나)
export interface SkillLike {
  name: string;
  components: ReadonlyArray<{ name: string }>;
}
// scan_inputs의 결과. monito의 키는 (표준 이름, 종류) 쌍이라 monitoKey(base, kind) 문자열로 바꿔 Map에 둔다
export interface Inventory {
  monito: Map<string, SourceFile[]>;
  word: Map<string, Map<string, SourceFile[]>>;
  outOfRule: Array<[string, string]>;
  unused: Array<[string, string]>;
  unrelated: string[];
  temp: number;
  scanned: number;
  superseded: Array<[string, string]>;
}
export type TrackFiles = { word: SourceFile } & Record<std.MonitoKind, SourceFile>;

// inventory["monito"]의 키 (Python의 (base, kind) 튜플)
export function monitoKey(base: string, kind: string): string {
  return `${base}\u0000${kind}`;
}

function cpLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

function cpSlice(value: string, end: number): string {
  return Array.from(value).slice(0, end).join("");
}

// Python str.isprintable()가 거짓인 글자: 제어·서식·대용·사용자·미할당·줄/문단 구분·공백류(ASCII 공백 제외)
const NOT_PRINTABLE = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u;

// repr(str)
export function pyReprStr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (char === quote || char === "\\") out += "\\" + char;
    else if (char === "\t") out += "\\t";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += "\\x" + code.toString(16).padStart(2, "0");
    else if (code < 0x7f || (char !== " " && !NOT_PRINTABLE.test(char))) out += char;
    else if (code <= 0xff) out += "\\x" + code.toString(16).padStart(2, "0");
    else if (code <= 0xffff) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += "\\U" + code.toString(16).padStart(8, "0");
  }
  return out + quote;
}

// repr(list[str]) — 「['a', 'b']」
export function pyReprList(values: readonly string[]): string {
  return `[${values.map(pyReprStr).join(", ")}]`;
}

// 셀 값의 Python 참거짓 (None·빈 문자열·0·0.0·False·0 시간차는 거짓)
function pyTruthy(value: Cell | undefined): boolean {
  if (value === null || value === undefined || value === "" || value === false || value === 0) return false;
  if (value instanceof PyFloat) return value.value !== 0;
  if (value instanceof PyTimedelta) return value.days !== 0 || value.seconds !== 0 || value.microseconds !== 0;
  return true;
}

// convert_real_inputs.py:144
export function text(value: unknown): string {
  const raw = value === null || value === undefined ? "" : pyStr(value);
  return pyStrip(raw.normalize("NFKC").replace(WS_RUN, " "));
}

// ── 미리 풀어 두기 ──
// 파일을 실제로 읽기(rowsOf 등)는 동기 함수다. 읽기 직전에 같은 파일을 양보하며 먼저 풀어 두면(결과는 바이트 배열 기준 캐시에 남는다)
// 실제 읽기는 캐시에서 바로 끝난다. 풀기에 실패하거나 캐시가 없어도 읽기 쪽이 스스로 풀어 같은 결과·같은 오류를 내므로 결과는 달라지지 않는다.

// rowsOf · sheetTable · records · parseMapping이 읽는 시트(sheet가 없으면 첫 시트)
export function* warmRows(path: SourceFile, sheet: string | null = null): Job<void> {
  yield* warmXlsx(path, { readOnly: true, dataOnly: true }, sheet ? [sheet] : "first");
  for (const extra of path.extras ?? []) yield* warmRows(extra, sheet);
}

// 핵심스킬 정의처럼 모든 시트를 읽는 파일
export function* warmAllSheets(path: SourceFile, readOnly: boolean): Job<void> {
  yield* warmXlsx(path, { readOnly, dataOnly: true }, "all");
}

// parseQuestionDoc이 읽는 Word
export function* warmWord(path: SourceFile): Job<void> {
  yield* warmDocx(path.bytes);
}

// convert_real_inputs.py:148 — 엑셀 파일을 읽기 전용으로 연다. 못 열면 무엇을 고칠지 적은 ConversionError를 낸다.
export function openWorkbook(path: SourceFile): Workbook {
  const name = path.name;
  try {
    return loadWorkbook(path, { readOnly: true, dataOnly: true });
  } catch (error) {
    if (error instanceof XlsxOpenError) {
      if (error.kind === "InvalidFileException") {
        throw new ConversionError(`${name}: 엑셀(.xlsx) 파일이 아닙니다. 엑셀에서 .xlsx로 다시 저장한 파일을 넣어 주세요.`, single("open", { name }));
      }
      if (error.kind === "BadZipFile") {
        const locked = encryptedOfficeProblem(path.bytes);
        if (locked) throw new ConversionError(`${name}: ${locked}`, single("open", { name }));
        throw new ConversionError(
          `${name}: 엑셀 파일을 열 수 없습니다. 손상됐거나 암호·문서보안(DRM)이 걸려 있을 수 있습니다. 암호를 풀어 .xlsx로 다시 저장한 파일을 넣어 주세요.`,
          single("open", { name }),
        );
      }
    }
    throw error;
  }
}

// convert_real_inputs.py:165 — (첫 행의 열 이름 목록, 나머지 행). 비어 있지 않은 행만 센다.
export function rowsOf(path: SourceFile, sheet: string | null = null): [string[], Cell[][]] {
  const name = path.name;
  const book = openWorkbook(path);
  let rows: Cell[][];
  try {
    if (sheet && !book.sheetnames.includes(sheet)) {
      throw new MissingSheetError(`${name}: 「${sheet}」 시트가 없습니다. 있는 시트: ${book.sheetnames.join(", ") || "(없음)"}`, single("shape", { name }));
    }
    if (!sheet && book.worksheets.length === 0) throw new ConversionError(`${name}: 시트가 하나도 없는 파일입니다.`, single("shape", { name }));
    const ws = sheet ? book.sheet(sheet) : book.worksheets[0];
    rows = ws.iterRows().filter((row) => row.some((value) => value !== null && value !== undefined));
  } finally {
    book.close();
  }
  if (rows.length === 0) {
    throw new ConversionError(`${name}: ${sheet ? `「${sheet}」` : "첫"} 시트가 비어 있습니다. 첫 행에 열 이름이 있는 파일인지 확인해 주세요.`, single("shape", { name }));
  }
  // 인사 파일처럼 제목·안내 행 아래에 열 이름이 있으면 그 행부터 읽는다(예전 파일은 첫 행)
  const at = headerRowIndex(rows.slice(0, HEADER_SCAN_ROWS).map((row) => row.map((value) => text(value))));
  const header = rows[at].map((value) => text(value));
  const body = rows.slice(at + 1);
  // 같은 차수로 합치는 결과 파일(별도응시 등)의 행은 열 이름을 맞춰 뒤에 붙인다. 이 파일에 없는 열은 빈 칸.
  // 이름이 같은 열(같은 제목의 두 문항 점수 열)은 k번째끼리 맞춘다
  for (const extra of path.extras ?? []) {
    const [extraHeader, extraRows] = rowsOf(extra, sheet);
    const seen = new Map<string, number>();
    const index = header.map((column) => {
      if (!column) return -1;
      const occurrence = seen.get(column) ?? 0;
      seen.set(column, occurrence + 1);
      let count = 0;
      for (let j = 0; j < extraHeader.length; j++) {
        if (extraHeader[j] === column && count++ === occurrence) return j;
      }
      return -1;
    });
    for (const row of extraRows) body.push(index.map((j) => (j >= 0 && j < row.length ? row[j] : null)));
  }
  return [header, body];
}

// convert_real_inputs.py:sheet_rows — (열 이름 목록, 행 Map 목록, 원래 행 목록). 이름이 같은 열은 Map에 마지막 열만 남으므로 그런 열은 원래 행에서 위치로 읽는다.
export function sheetRows(path: SourceFile, required: readonly string[] = [], sheet: string | null = null): [string[], Array<Map<string, Cell>>, Cell[][]] {
  const [header, rows] = rowsOf(path, sheet);
  const missing = required.filter((name) => !header.includes(name));
  if (missing.length) {
    const present = header.filter((name) => name).join(", ");
    const shownPresent = cpLength(present) > 150 ? cpSlice(present, 150) + "…" : present || "(없음)";
    throw new ConversionError(
      `${path.name}: 필요한 열이 없습니다 - ${missing.join(", ")}. 첫 행의 열 이름이 안내와 같은지 확인해 주세요` + `(지금 있는 열: ${shownPresent}).`,
      single("shape", { name: path.name }),
    );
  }
  const table = rows.map((row) => {
    const record = new Map<string, Cell>();
    const width = Math.min(header.length, row.length);
    for (let index = 0; index < width; index++) {
      if (header[index]) record.set(header[index], row[index]);
    }
    return record;
  });
  return [header, table, rows];
}

// convert_real_inputs.py:183 — (열 이름 목록, 행 Map 목록). required 열이 없으면 무엇이 없는지 알려 주는 ConversionError를 낸다.
export function sheetTable(path: SourceFile, required: readonly string[] = [], sheet: string | null = null): [string[], Array<Map<string, Cell>>] {
  const [header, table] = sheetRows(path, required, sheet);
  return [header, table];
}

// convert_real_inputs.py:194
export function records(path: SourceFile, sheet: string | null = null, required: readonly string[] = []): Array<Map<string, Cell>> {
  return sheetTable(path, required, sheet)[1];
}

// convert_real_inputs.py:198
export function uniqueCells(row: DocxRow): string[] {
  const values: string[] = [];
  for (const cellText of row.cellTexts) {
    const value = pyStrip(cellText);
    if (values.length === 0 || values[values.length - 1] !== value) values.push(value);
  }
  return values;
}

// 파일 이름·표 칸처럼 데이터에서 온 글자 속 숫자는 Python \d(유니코드 Nd)처럼 \p{Nd}로 본다
const QUESTION_LABEL = /^(문제|예비)\p{Nd}+/u;

// 정답 칸이 그림뿐일 때 정답 값으로 넣는 글자. 정답은 있는지만 보고 결과지에는 해설만 나간다
export const IMAGE_ANSWER = "[그림]";

// 왼쪽 칸 이름(공백 뺀)에 「정답」이 들어가면 정답 줄이다(정답, 주관식 정답, 단답식 정답 …). 응시자가 쓰는 「답안」 줄은 뺀다
export function isAnswerKey(key: string): boolean {
  return key.includes("정답") && !key.includes("답안");
}

// convert_real_inputs.py:207 — 문항 표마다 제목·유형·정답·해설을 꺼낸다. 예비 문항은 뺀다.
// skipped를 주면 「문제제목」 줄이 없어 건너뛴 문항 같은 표(정답·해설 줄이나 「문제N」 칸이 있는 표)를 「표 N(문제N)」으로 담는다.
export function parseQuestionDoc(path: SourceFile, skipped?: string[]): [Question[], string[]] {
  const questions: Question[] = [];
  const spares: string[] = [];
  let tables: DocxTable[];
  try {
    tables = readDocxTables(path.bytes);
  } catch (error) {
    if (error instanceof DocxOpenError) {
      const locked = encryptedOfficeProblem(path.bytes);
      if (locked) throw new ConversionError(`${path.name}: ${locked}`, single("open", { name: path.name }));
      throw new ConversionError(
        `${path.name}: Word 파일을 열 수 없습니다. 손상됐거나 암호·문서보안(DRM)이 걸려 있을 수 있습니다. .docx로 다시 저장한 파일을 넣어 주세요.`,
        single("open", { name: path.name }),
      );
    }
    throw error;
  }
  for (const [tableIndex, table] of tables.entries()) {
    const fields: Partial<Question> = {};
    let label = "";
    let questionLike = false;
    for (const row of table.rows) {
      const cells = uniqueCells(row);
      const key = cells[0].replace(WS_RUN, "");
      if (key === "문제제목" && cells.length >= 2) {
        fields.title = text(cells[1]);
        if (cells.length >= 4 && cells[2].replace(WS_RUN, "") === "문제유형") fields.type = text(cells[3]);
      } else if (QUESTION_LABEL.test(key)) {
        label = key;
        questionLike = true;
      } else if (isAnswerKey(key)) {
        questionLike = true;
        let answer = cells.length >= 2 ? pyStrip(cells[1]) : "";
        if (!answer && row.cellImages.some((image, index) => image && pyStrip(row.cellTexts[index]) !== cells[0])) answer = IMAGE_ANSWER;
        // 정답 줄이 여럿이면 뒤의 빈 줄이 앞에서 채운 값을 지우지 않는다
        if (answer || fields.answer === undefined) fields.answer = answer;
      } else if (key === "해설" && cells.length >= 2) {
        questionLike = true;
        fields.explanation = pyStrip(cells[1]);
      } else if (SKILL_ROW_KEYS.has(key) && cells.length >= 2 && text(cells[1])) {
        fields.skill = text(cells[1]);
      } else if (key.startsWith(AREA_ROW_PREFIX) && cells.length >= 2 && text(cells[1])) {
        const found = AREA_VALUE.exec(text(cells[1]));
        if (found) {
          const groups = found.groups as { area: string; detail: string; level?: string };
          fields.area = { area: pyStrip(groups.area), detail: pyStrip(groups.detail), level: groups.level ?? "" };
        }
      }
    }
    if (fields.title === undefined) {
      if (questionLike) skipped?.push(`표 ${tableIndex + 1}${label ? `(${label})` : ""}`);
      continue;
    }
    if (label.startsWith("예비") || fields.title.startsWith("[예비]")) {
      spares.push(fields.title);
      continue;
    }
    const type = fields.type;
    const max = type !== undefined && Object.prototype.hasOwnProperty.call(POINTS, type) ? POINTS[type] : DEFAULT_POINTS;
    questions.push({ ...fields, label, max } as Question);
  }
  return [questions, spares];
}

// convert_real_inputs.py:248 — Word의 「출제영역」 값(area)으로 아직 핵심스킬이 없는 문항의 스킬을 정한다. 정의(skills)에서 이름이 같으면 그 스킬(byName),
// 아니면 세부 항목이 정의의 구성요소 하나에만 겹칠 때 그 스킬(byDetail, 짐작). 둘 이상이거나 없으면 그대로 두어 매핑 파일로 넘긴다.
export function resolveWordSkills(questions: Question[], skills: readonly SkillLike[]): { byName: number; byDetail: number } {
  const byName = new Map<string, string>();
  for (const skill of skills) byName.set(core.nameKey(skill.name), skill.name);
  const done = { byName: 0, byDetail: 0 };
  for (const question of questions) {
    const area = question.area;
    if (question.skill || !area) continue;
    const name = byName.get(core.nameKey(area.area));
    if (name) {
      question.skill = name;
      question.skillFrom = "name";
      done.byName += 1;
      continue;
    }
    const detail = core.nameKey(area.detail);
    const hits = new Set<string>();
    for (const skill of skills) {
      for (const component of skill.components) {
        for (const part of component.name.split(/[,，、]/)) {
          const key = core.nameKey(part);
          if (cpLength(key) >= MIN_MATCH_KEY && cpLength(detail) >= MIN_MATCH_KEY && (detail.includes(key) || key.includes(detail))) hits.add(skill.name);
        }
      }
    }
    if (hits.size === 1) {
      question.skill = hits.values().next().value as string;
      question.skillFrom = "detail";
      done.byDetail += 1;
    }
  }
  return done;
}

// convert_real_inputs.py:title_key — 제목 보조 비교 키: 공백과 구두점(쉼표·빗금·괄호 등)을 뺀 글자.
// Monito 열 이름은 제목의 줄바꿈을 공백으로 바꾸고, 매핑·Word에는 그 자리에 쉼표가 있는 것처럼 표기만 다른 제목을 잇는 데 쓴다.
export function titleKey(value: unknown): string {
  return text(value).replace(/[ \p{P}]/gu, "");
}

// convert_real_inputs.py:without_type_tail — 매핑의 문제제목은 Word 「문제제목」 칸 뒤에 「문제 유형」 칸을 이어 적은 꼴이다
// (「지능형 ERP 문제 유형 선다형」). 그 꼬리를 뗀 제목. 꼬리가 없으면 "".
const TYPE_TAIL = /\s+문제\s*유형\s+\S[^]*$/u;
export function withoutTypeTail(title: string): string {
  const bare = title.replace(TYPE_TAIL, "");
  return bare === title ? "" : bare;
}

// 제목 비교 단계: 정확 일치 → 「문제 유형」 꼬리를 뗀 일치 → 앞부분 일치(Monito 열 이름은 제목을 40자 안팎에서 자른다)
// → 공백·구두점을 뺀 일치 → 그 꼬리를 뗀 일치 → 그 앞부분 일치.
// 꼬리를 뗀 일치의 후보는 늘 바로 뒤 앞부분 일치 후보의 일부라, 앞부분 일치로 하나로 맞던 제목은 그대로이고
// 「지능형 ERP」처럼 앞부분이 같은 제목(「지능형 ERP(RAP 이벤트 발행) …」)이 있어 갈리던 제목만 하나로 모인다.
const TITLE_TESTS: ReadonlyArray<(wanted: string, title: string) => boolean> = [
  (wanted, title) => title === wanted,
  (wanted, title) => wanted !== "" && withoutTypeTail(title) === wanted,
  (wanted, title) => title.startsWith(wanted) || wanted.startsWith(title),
  (wanted, title) => {
    const key = titleKey(wanted);
    return key !== "" && titleKey(title) === key;
  },
  (wanted, title) => {
    const key = titleKey(wanted);
    const bare = withoutTypeTail(title);
    return key !== "" && bare !== "" && titleKey(bare) === key;
  },
  (wanted, title) => {
    const key = titleKey(wanted);
    const other = titleKey(title);
    return key !== "" && other !== "" && (other.startsWith(key) || key.startsWith(other));
  },
];

// convert_real_inputs.py:match_titles — wanted 제목마다 titles 안의 위치(못 찾으면 null). 후보가 나온 첫 단계만 보고, 후보 제목이 하나로 모일 때만 잇는다.
// 같은 제목이 여러 번 나오면 순서로 잇는다: 같은 제목의 k번째 ↔ 후보의 k번째(후보가 모자라면 마지막 후보). 빈 제목은 후보로 보지 않는다.
export function matchTitles(wanted: readonly string[], titles: readonly string[]): Array<number | null> {
  const shown = titles.map((title) => text(title));
  const groups = new Map<string, number[]>();
  wanted.forEach((value, index) => {
    const key = text(value);
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  });
  const found: Array<number | null> = wanted.map(() => null);
  for (const [key, members] of groups) {
    for (const test of TITLE_TESTS) {
      const hits = shown.flatMap((title, index) => (title !== "" && test(key, title) ? [index] : []));
      if (!hits.length) continue;
      if (new Set(hits.map((index) => shown[index])).size === 1) {
        members.forEach((member, k) => {
          found[member] = hits[Math.min(k, hits.length - 1)];
        });
      }
      break;
    }
  }
  return found;
}

// convert_real_inputs.py:277 — 제목 하나를 matchTitles 규칙으로 잇는다. 맞는 제목이 없거나 둘 이상으로 갈리면 null.
export function matchTitle(headerTitle: string, titles: readonly string[]): string | null {
  const [index] = matchTitles([headerTitle], titles);
  return index === null ? null : titles[index];
}

const MAPPING_NUMBER = /^(?:\p{Nd}+(?:\.0)?)$/u;

// convert_real_inputs.py:287 — 매핑 시트 → [문제 제목, 표준 핵심스킬] 목록(시트 순서). 같은 제목의 행도 모두 남겨 순서로 잇는다.
export function parseMapping(path: SourceFile, sheet: string): Array<[string, string]> {
  const [header, rows] = rowsOf(path, sheet);
  const missing = ["문항번호", "문제제목", "표준핵심스킬"].filter((name) => !header.includes(name));
  if (missing.length) {
    throw new ConversionError(
      `${path.name}: 「${sheet}」 시트에 ${missing.join(", ")} 열이 없습니다. 열 이름이 문항번호·문제제목·표준핵심스킬인 매핑 시트인지 확인해 주세요.`,
      single("shape", { name: path.name }),
    );
  }
  const mapping: Array<[string, string]> = [];
  for (const row of rows) {
    const item = new Map<string, Cell>();
    const width = Math.min(header.length, row.length);
    for (let index = 0; index < width; index++) item.set(header[index], row[index]);
    // 예비 문항(「예비 1」)과 아래쪽 스킬 정의 표는 건너뛴다
    if (!MAPPING_NUMBER.test(text(item.get("문항번호")))) continue;
    if (!item.has("문제제목") || !item.has("표준핵심스킬")) throw new Error("KeyError: 문제제목/표준핵심스킬 칸이 없는 행");
    mapping.push([text(item.get("문제제목")), text(item.get("표준핵심스킬"))]);
  }
  return mapping;
}

// convert_real_inputs.py:303 — 기준 정보 통합파일 「직무별 가점자격증」: 기술 분야 칸이 비면 위 분야가 이어진다. {분야: [자격증 이름]}
export function parseRecognized(path: SourceFile): Map<string, string[]> {
  const book = openWorkbook(path);
  let rows: Cell[][];
  try {
    if (!book.sheetnames.includes("직무별 가점자격증")) {
      throw new ConversionError(`${path.name}: 「직무별 가점자격증」 시트가 없습니다. 있는 시트: ${book.sheetnames.join(", ") || "(없음)"}`, single("shape", { name: path.name }));
    }
    rows = book.sheet("직무별 가점자격증").iterRows();
  } finally {
    book.close();
  }
  const result = new Map<string, string[]>();
  let field: string | null = null;
  for (const row of rows.slice(1)) {
    if (row.length < 3) continue;
    field = text(row[1]) || field;
    for (const name of (pyTruthy(row[2]) ? pyStr(row[2]) : "").split(",")) {
      if (field && text(name)) {
        const list = result.get(field);
        if (list) list.push(text(name));
        else result.set(field, [text(name)]);
      }
    }
  }
  return result;
}

const EMAIL_SHAPE = new RegExp(`^[^@${PY_WS_CLASS}]+@[^@${PY_WS_CLASS}]+$`, "u");

// convert_real_inputs.py:349 — 앱의 사람 식별 기준과 같은 정규화: 공백을 모두 지우고 소문자로 맞춘다.
export function emailOf(value: unknown): string {
  return pySplit(text(value)).join("").toLowerCase();
}

// convert_real_inputs.py:354 — 채점 스크립트(identity_email)와 같은 최소 이메일 꼴: 가운데 @가 있고 공백이 없다.
export function emailShaped(email: string): boolean {
  return EMAIL_SHAPE.test(email);
}

// convert_real_inputs.py:359 — 오류 문구에 쓰는 이메일. 앞 두 글자와 도메인만 보여 준다.
export function shown(email: string): string {
  const at = email.indexOf("@");
  const local = at < 0 ? email : email.slice(0, at);
  const domain = at < 0 ? "" : email.slice(at + 1);
  return `${cpSlice(local, 2)}***@${domain}`;
}

// convert_real_inputs.py:365 — 셀 값을 문자열로. 정수로 읽힌 실수(12.0)는 소수점을 뗀다.
export function plain(value: unknown): string {
  if (value instanceof PyFloat && Number.isInteger(value.value)) return text(BigInt(value.value).toString());
  return text(value);
}

// convert_real_inputs.py:370 — 경고 문구에 보여 줄 예시: 글자순으로 앞의 limit개와, 더 있으면 「등」.
export function few(items: Iterable<string>, limit = 3): string {
  const ordered = Array.from(items).sort(cmpPy);
  return ordered.slice(0, limit).map((item) => `「${item}」`).join(", ") + (ordered.length > limit ? " 등" : "");
}

// convert_real_inputs.py:376 — names 순서대로 열 이름을 찾는다. 이름과 같은 열을 먼저, 없으면 이름으로 시작하는 열(뒤에 설명이 붙은 열).
// 그래도 없으면 앞 번호(「4. 」)·공백·줄바꿈을 빼고 다시 맞춘다(Contoso 실제 인사 파일 2026-11-03: 「4. 26년 신청여부」 · 「1.기술인증제 대상여부\n(직군,직무분류)」)
export function findHeader(headers: Iterable<string>, names: Iterable<string>): string | null {
  const list = Array.from(headers);
  const wanted = Array.from(names);
  for (const name of wanted) {
    let found = list.find((header) => header === name);
    if (!found) found = list.find((header) => header.startsWith(name));
    if (found) return found;
  }
  for (const name of wanted) {
    const key = headerKey(name);
    const found = list.find((header) => headerKey(header) === key) ?? list.find((header) => headerMatches(header, name));
    if (found) return found;
  }
  return null;
}

// convert_real_inputs.py:385 — 오류·경고 문구에 적을 열 표시. 내부 이름(key)이 인사 파일의 열 이름과 다르면 찾아야 할 열 이름을 괄호로 덧붙인다.
export function columnLabel(key: string, names: readonly string[]): string {
  return key === names[0] ? key : `${key}(열 이름 「${names[0]}」)`;
}

const SIX_DIGITS = /(?<!\p{Nd})(\p{Nd}{6})(?!\p{Nd})/gu;

// convert_real_inputs.py:390 — 파일 이름 속 마지막 YYMMDD. 날짜가 없으면 0.
// 정규식 \d는 유니코드 숫자(전각 등)도 잡지만 strptime은 ASCII 숫자만 받아 ValueError → 다음 후보로 넘어간다.
export function fileDate(path: { name: string }): number {
  const stamps = Array.from(stemOf(path).matchAll(SIX_DIGITS), (found) => found[1]);
  for (const stamp of stamps.reverse()) {
    const day = strptimeYymmdd(stamp);
    if (day) return day.toordinal();
  }
  return 0;
}

const FNMATCH_CACHE = new Map<string, RegExp>();

function hex(code: number): string {
  return `\\u{${code.toString(16)}}`;
}

function findHyphen(pat: string[], start: number, end: number): number {
  for (let index = start; index < end; index++) if (pat[index] === "-") return index;
  return -1;
}

// fnmatch.translate의 [집합] 처리(CPython 3.12)를 그대로 따라 JS 문자 집합 문자열로 만든다. pat[start:end]가 「[」와 「]」 사이다.
function fnmatchSet(pat: string[], start: number, end: number): string {
  const items: Array<[number, number]> = [];
  const single = (char: string): void => {
    const code = char.codePointAt(0) as number;
    items.push([code, code]);
  };
  let negate: boolean;
  const stuff = pat.slice(start, end);
  if (!stuff.includes("-")) {
    negate = stuff[0] === "!";
    for (const char of negate ? stuff.slice(1) : stuff) single(char);
  } else {
    const chunks: string[][] = [];
    let from = start;
    let k = pat[start] === "!" ? start + 2 : start + 1;
    for (;;) {
      k = findHyphen(pat, k, end);
      if (k < 0) break;
      chunks.push(pat.slice(from, k));
      from = k + 1;
      k += 3;
    }
    const last = pat.slice(from, end);
    if (last.length) chunks.push(last);
    else chunks[chunks.length - 1].push("-");
    // 거꾸로 된 범위(z-a)는 CPython처럼 양 끝 글자를 지운다
    for (let q = chunks.length - 1; q > 0; q--) {
      if (!chunks[q - 1].length || !chunks[q].length) throw new Error("IndexError: string index out of range");
      if (cmpPy(chunks[q - 1][chunks[q - 1].length - 1], chunks[q][0]) > 0) {
        chunks[q - 1] = [...chunks[q - 1].slice(0, -1), ...chunks[q].slice(1)];
        chunks.splice(q, 1);
      }
    }
    negate = chunks[0][0] === "!";
    if (negate) chunks[0] = chunks[0].slice(1);
    chunks.forEach((chunk, q) => {
      if (q > 0) {
        const previous = chunks[q - 1];
        if (previous.length) items.push([previous[previous.length - 1].codePointAt(0) as number, chunk[0].codePointAt(0) as number]);
        else single("-");
      }
      for (const char of chunk) single(char);
    });
  }
  if (items.length === 0) return negate ? "." : "(?!)";
  const body = items.map(([low, high]) => (low === high ? hex(low) : `${hex(low)}-${hex(high)}`)).join("");
  return `[${negate ? "^" : ""}${body}]`;
}

// fnmatch.fnmatchcase(name, pattern)
export function fnmatchCase(name: string, pattern: string): boolean {
  let regex = FNMATCH_CACHE.get(pattern);
  if (!regex) {
    const pat = Array.from(pattern);
    const parts: string[] = [];
    let i = 0;
    while (i < pat.length) {
      const char = pat[i++];
      if (char === "*") {
        if (parts[parts.length - 1] !== ".*") parts.push(".*");
      } else if (char === "?") {
        parts.push(".");
      } else if (char === "[") {
        let j = i;
        if (j < pat.length && pat[j] === "!") j += 1;
        if (j < pat.length && pat[j] === "]") j += 1;
        while (j < pat.length && pat[j] !== "]") j += 1;
        if (j >= pat.length) {
          parts.push(hex(0x5b));
        } else {
          parts.push(fnmatchSet(pat, i, j));
          i = j + 1;
        }
      } else {
        parts.push(hex(char.codePointAt(0) as number));
      }
    }
    regex = new RegExp(`^(?:${parts.join("")})$`, "su");
    FNMATCH_CACHE.set(pattern, regex);
  }
  return regex.test(name);
}

// convert_real_inputs.py compact_name — 한글 조합 방식(NFC) · 대소문자를 맞추고 띄어쓰기(공백 문자 전부)를 지운 이름. 공용 파일 이름 무늬는 이것끼리 맞춘다 (J113)
export function compactName(text: string): string {
  return casefold(text.normalize("NFC")).replace(WS_RUN, "");
}

// convert_real_inputs.py:400 — 파일 이름이 패턴에 맞는지(대소문자·한글 조합 방식·띄어쓰기 무시). 엑셀 임시 파일(~$)은 맞지 않는다. exclude는 이름에 들어 있으면 뺄 낱말.
export function matchesPattern(name: string, pattern: string, exclude: readonly string[] = []): boolean {
  if (casefold(name.normalize("NFC")).startsWith("~$")) return false;
  const lowered = compactName(name);
  return fnmatchCase(lowered, compactName(pattern)) && !exclude.some((word) => lowered.includes(compactName(word)));
}

// 같은 파일을 pickLatest가 여러 번 부르므로 해시는 바이트 배열마다 한 번만 계산한다(큰 파일의 sha256이 반복되지 않게)
const hashCache = new WeakMap<Uint8Array, string>();
function contentHash(bytes: Uint8Array): string {
  let hash = hashCache.get(bytes);
  if (hash === undefined) {
    hash = sha256Hex(bytes);
    hashCache.set(bytes, hash);
  }
  return hash;
}

// convert_real_inputs.py:410 — 같은 종류의 후보 중 이름 끝 날짜(YYMMDD)가 가장 최신인 파일 하나. 같은 내용을 복사해 둔 것은 하나로 본다. 최신이 여럿이면 ConversionError.
// passedOver가 배열이면 날짜가 더 오래돼 쓰지 않은 파일을 (파일 이름, 이유)로 덧붙여, 호출한 쪽이 조용히 넘기지 않고 알릴 수 있게 한다.
export function pickLatest(paths: readonly SourceFile[], label: string, passedOver: Array<[string, string]> | null = null): SourceFile {
  if (paths.length === 0) throw new Error("ValueError: max() arg is an empty sequence");
  const dates = paths.map((path) => fileDate(path));
  const newest = Math.max(...dates);
  // 같은 내용(해시)이면 자리는 처음 것, 값은 마지막 것 (Python dict 컴프리헨션과 같다)
  const latest = new Map<string, SourceFile>();
  paths.forEach((path, index) => {
    if (dates[index] === newest) latest.set(contentHash(path.bytes), path);
  });
  if (latest.size > 1) {
    const names = Array.from(latest.values(), (path) => path.name).sort(cmpPy);
    throw new ConversionError(
      `${label}: 가장 최신인 후보가 여러 개입니다 (${names.join(", ")}). 하나만 남기거나 직접 지정해 주세요.`,
      single("duplicate", ...names.map((name) => ({ name }))),
    );
  }
  const chosen = latest.values().next().value as SourceFile;
  if (passedOver !== null) {
    paths.forEach((path, index) => {
      if (dates[index] !== newest) {
        passedOver.push([path.name, `${label}: 같은 종류가 여럿이라 이름 속 날짜(YYMMDD)가 가장 최신인 「${chosen.name}」을 썼다`]);
      }
    });
  }
  return chosen;
}

// convert_real_inputs.py:427 — 입력 폴더(하위 폴더 포함)에서 이름이 패턴에 맞는 파일 하나. 여럿이면 이름 속 날짜가 가장 최신인 것. exclude는 이름에 들어 있으면 뺄 낱말.
// roots는 입력 폴더 전체의 파일 배열이다(폴더 수는 오류 문구의 「N곳」에만 쓰므로 rootCount로 받는다, 기본 1).
// option은 파일이 없을 때 안내할 직접 지정 옵션 이름(예: --hr-file)이다. passedOver는 pickLatest와 같다.
export function findFile(
  roots: readonly SourceFile[],
  pattern: string,
  label: string,
  exclude: readonly string[] = [],
  option: string | null = null,
  passedOver: Array<[string, string]> | null = null,
  rootCount = 1,
): SourceFile {
  const found = new Map<string, SourceFile>();
  let scanned = 0;
  for (const path of roots) {
    scanned += 1;
    if (matchesPattern(path.name, pattern, exclude)) found.set(path.serverRelativePath, path);
  }
  if (found.size === 0) {
    const seen = `입력 폴더 ${rootCount}곳에서 파일 ${scanned}개를 확인했습니다` + (!scanned ? "; 폴더가 비어 있습니다" : "");
    const how = "하위 폴더까지 찾으니 --input-dir 경로가 맞는지 확인해 주세요" + (option ? `. 다른 곳에 있으면 ${option}으로 직접 지정할 수 있습니다` : "");
    throw new MissingFileError(`${label}: 입력 폴더에서 이름이 「${pattern}」인 파일을 찾지 못했습니다 (${seen}). ${how}.`);
  }
  return pickLatest(Array.from(found.values()), label, passedOver);
}

// convert_real_inputs.py:447 — 차수 이름(예: PM, PM 온라인, SW(WEB) 2차수) → 표준 결과 파일 이름 하나에 해당하는 std.Sitting. 표준 이름 24개 밖이면 ConversionError.
export function sittingFor(label: string): std.Sitting {
  const sitting = std.ALL_SITTINGS.get(label);
  if (!sitting) throw new ConversionError(`「${label}」은(는) 표준 차수 이름이 아닙니다 (표준 이름: ${Array.from(std.SITTINGS.keys()).join(", ")})`);
  return sitting;
}

// convert_real_inputs.py:455 — 표준 이름 규칙으로 파일 하나를 나눠 인벤토리에 넣는다 (규칙은 앱의 파일 분류와 같다).
export function classifyInput(inventory: Inventory, path: SourceFile): void {
  const name = path.name;
  const extension = suffixOf(path).toLowerCase();
  const found = std.classifyMonito(name, state.year);
  if (found) {
    const [kind, , base] = found;
    if (extension === ".xlsx") {
      const key = monitoKey(base, kind);
      const list = inventory.monito.get(key);
      if (list) list.push(path);
      else inventory.monito.set(key, [path]);
    } else {
      inventory.outOfRule.push([
        name,
        `이름은 표준 이름(${std.monitoFileName(base, kind, state.year)})과 맞지만 확장자가 .xlsx가 아니다. ` + "엑셀에서 .xlsx로 다시 저장한 파일을 넣어 주세요",
      ]);
    }
    return;
  }
  const word = std.classifyWord(name);
  if (word) {
    const [field, , number] = word;
    if (std.SITTINGS_OF_FIELD.has(field)) {
      let numbers = inventory.word.get(field);
      if (!numbers) inventory.word.set(field, (numbers = new Map()));
      const list = numbers.get(number);
      if (list) list.push(path);
      else numbers.set(number, [path]);
    } else {
      inventory.unused.push([name, `「${field}」 분야는 Monito 결과 파일 이름이 아직 정해지지 않아 변환하지 않았다`]);
    }
    return;
  }
  if (DOCUMENT_EXTENSIONS.includes(extension)) inventory.outOfRule.push([name, std.explainUnclassified(name, state.year)]);
  else inventory.unrelated.push(name);
}

// convert_real_inputs.py:481 — 입력 폴더를 하위 폴더까지 한 번 훑어 표준 이름에 맞는 Monito·Word 파일을 모으고, 맞지 않아 쓰지 않는 파일은 이유와 함께 적어 둔다.
// explicit: 직접 지정한 공용 파일. skip: 훑지 않을 폴더(serverRelativePath 앞부분). 인사·매핑·기준 정보·핵심스킬 정의 파일은 따로 찾으므로 세지 않는다.
// monito {(표준 이름, 종류): [경로]} (키는 monitoKey) · word {분야: {Set 번호 글자: [경로]}} · outOfRule/unused [(이름, 이유)] · unrelated [이름] · temp 개수 · scanned 개수.
export function scanInputs(roots: readonly SourceFile[], explicit: ReadonlyArray<SourceFile | null | undefined> = [], skip: readonly string[] = []): Inventory {
  const inventory: Inventory = { monito: new Map(), word: new Map(), outOfRule: [], unused: [], unrelated: [], temp: 0, scanned: 0, superseded: [] };
  const chosen = new Set<string>();
  for (const path of explicit) if (path) chosen.add(path.serverRelativePath);
  const seen = new Map<string, SourceFile>();
  for (const path of roots) if (!seen.has(path.serverRelativePath)) seen.set(path.serverRelativePath, path);
  const ordered = Array.from(seen, ([resolved, path]) => ({ resolved, path, key: [casefold(path.name.normalize("NFC")), resolved] }));
  ordered.sort((a, b) => cmpKeys(a.key, b.key));
  for (const { resolved, path } of ordered) {
    if (skip.some((folder) => folder === resolved || resolved.startsWith(folder.endsWith("/") ? folder : folder + "/"))) continue;
    inventory.scanned += 1;
    if (path.name.startsWith("~$")) {
      inventory.temp += 1;
    } else if (!chosen.has(resolved) && !SHARED_PATTERNS.some(([pattern, exclude]) => matchesPattern(path.name, pattern, exclude))) {
      classifyInput(inventory, path);
    }
  }
  preferInvitationLinks(inventory);
  attachExtras(inventory);
  return inventory;
}

// convert_real_inputs.py:prefer_invitation_links — J110: 한 차수에 invitation_links와 result_links가 함께 있으면 invitation_links만 쓰고, result_links는 쓰지 않은 파일로 알린다
export function preferInvitationLinks(inventory: Inventory): void {
  for (const [key, paths] of inventory.monito) {
    if (!key.endsWith("\u0000links")) continue;
    const invitation = paths.filter((path) => std.isInvitationLinks(path.name));
    if (!invitation.length || invitation.length === paths.length) continue;
    const names = invitation.map((path) => path.name).join(", ");
    for (const path of paths) {
      if (!invitation.includes(path)) inventory.superseded.push([path.name, `Monito ${std.KIND_LABEL.links}: 같은 차수에 invitation_links 파일(${names})이 있어 그 파일을 썼다`]);
    }
    inventory.monito.set(key, invitation);
  }
}

// 별도응시처럼 같은 차수로 합치는 결과 파일(std.MERGED_BASES)을 그 차수 파일의 extras로 붙인다. 그 차수 파일이 없으면 이 파일이 그 자리를 맡는다
function attachExtras(inventory: Inventory): void {
  for (const [extra, into] of std.MERGED_BASES) {
    for (const kind of std.MONITO_KINDS) {
      const found = inventory.monito.get(monitoKey(extra, kind));
      if (!found) continue;
      inventory.monito.delete(monitoKey(extra, kind));
      let file: SourceFile;
      try {
        file = pickLatest(found, `Monito ${std.KIND_LABEL[kind]}(${extra})`, inventory.superseded);
      } catch (error) {
        if (!(error instanceof ConversionError)) throw error;
        for (const path of found) inventory.outOfRule.push([path.name, error.message]);
        continue;
      }
      const primary = inventory.monito.get(monitoKey(into, kind));
      inventory.monito.set(
        monitoKey(into, kind),
        primary ? primary.map((path) => ({ ...path, extras: [...(path.extras ?? []), file] })) : [file],
      );
    }
  }
}

const SCORE_COLUMN = new RegExp(`^\\[점수\\]${WS}*-${WS}*([^\\n]*)\\n?$`, "u");

// convert_real_inputs.py:506 — Monito 문항별 결과의 「[점수] - 제목」 열 → Word 문항. [열 위치, 문항 위치] 쌍을 열 순서로 돌려준다.
// 같은 제목의 문항이 여럿이면 열 순서와 문항 순서로 잇는다. 열과 문항이 1:1로 맞지 않으면 ConversionError.
export function scoreColumnsOf(header: readonly string[], titles: readonly string[], label: string): Array<[number, number]> {
  const columns: number[] = [];
  const wanted: string[] = [];
  header.forEach((column, index) => {
    const found = SCORE_COLUMN.exec(column);
    if (found) {
      columns.push(index);
      wanted.push(found[1]);
    }
  });
  const matched = matchTitles(wanted, titles);
  const pairs: Array<[number, number]> = columns.map((column, k) => {
    const question = matched[k];
    if (question === null) throw new ConversionError(`${label}: Monito 열 「${header[column]}」에 맞는 Word 문항이 없습니다.`, cross("questions", { role: "quiz" }, { role: "word" }));
    return [column, question];
  });
  const used = titles.map(() => 0);
  for (const [, question] of pairs) used[question] += 1;
  if (used.some((count) => count !== 1)) {
    const missing = titles.filter((_, index) => used[index] === 0);
    const doubled = Array.from(new Set(titles.filter((_, index) => used[index] > 1))).sort(cmpPy);
    throw new ConversionError(
      `${label}: Monito 점수 열과 Word 문항이 1:1로 맞지 않습니다. 점수 열 없음: ${pyReprList(missing)}, 겹침: ${pyReprList(doubled)}`,
      cross("questions", { role: "quiz" }, { role: "word" }),
    );
  }
  return pairs;
}

// convert_real_inputs.py:number_repeated_titles — 같은 제목의 문항이 둘 이상이면 「제목 (1)」·「제목 (2)」처럼 문항 순서대로 번호를 붙인다
// (채점은 문항 제목으로 문항을 가리므로 결과에서 따로 보이게 한다). 바꾼 [원래 제목, 문항 수] 목록을 돌려준다.
export function numberRepeatedTitles(questions: Question[], label: string): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const question of questions) counts.set(question.title, (counts.get(question.title) ?? 0) + 1);
  const repeated = Array.from(counts).filter(([, count]) => count > 1);
  if (!repeated.length) return [];
  const seen = new Map<string, number>();
  for (const question of questions) {
    const title = question.title;
    if ((counts.get(title) as number) < 2) continue;
    const order = (seen.get(title) ?? 0) + 1;
    seen.set(title, order);
    question.title = `${title} (${order})`;
  }
  const clash = questions.map((question) => question.title).filter((title, index, all) => all.indexOf(title) !== index);
  if (clash.length) {
    throw new ConversionError(
      `${label}: 제목이 같은 문항에 번호를 붙인 제목이 다른 문항 제목과 겹칩니다 (${pyReprList(Array.from(new Set(clash)).sort(cmpPy))}). ` +
        "Word의 문항 제목을 확인해 주세요.",
      single("value", { role: "word" }),
    );
  }
  return repeated;
}

// convert_real_inputs.py:523 — 이 차수의 문항 Word. 같은 코드의 Set이 하나면 이름만 보고 정하고, 여러 개면 Monito 문항 제목과 맞는 Set을 고른다.
export function chooseWord(sitting: std.Sitting, inventory: Inventory, quizPath: SourceFile): SourceFile {
  return runSync(chooseWordJob(sitting, inventory, quizPath));
}

export function* chooseWordJob(sitting: std.Sitting, inventory: Inventory, quizPath: SourceFile): Job<SourceFile> {
  const groups = inventory.word.get(sitting.field) ?? new Map<string, SourceFile[]>();
  if (groups.size === 0) {
    const sample = std.wordFileName(sitting.wordCode, 1);
    throw new MissingFileError(
      `문항 Word: 이름이 「${sample}」 꼴(코드 ${sitting.wordCode}, 뒤에 _V3.0 같은 꼬리는 있어도 됩니다)인 파일을 ` +
        `입력 폴더에서 찾지 못했습니다 (파일 ${inventory.scanned}개를 확인했습니다). ` +
        "이름의 코드·Set 번호가 맞는지, --input-dir 경로가 맞는지 확인해 주세요.",
      single("missing", { role: "word" }),
    );
  }
  const latest = new Map<string, SourceFile>();
  for (const [number, paths] of Array.from(groups).sort((a, b) => cmpPy(a[0], b[0]))) {
    latest.set(number, pickLatest(paths, `문항 Word(Set${number})`, inventory.superseded));
  }
  if (latest.size === 1) return latest.values().next().value as SourceFile;
  yield* warmRows(quizPath);
  const header = rowsOf(quizPath)[0];
  const fits: string[] = [];
  const reasons: string[] = [];
  for (const [number, path] of latest) {
    yield* warmWord(path);
    try {
      scoreColumnsOf(header, parseQuestionDoc(path)[0].map((question) => question.title), `Set${number}`);
      fits.push(number);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      reasons.push(error.message);
    }
  }
  if (fits.length === 1) return latest.get(fits[0]) as SourceFile;
  if (fits.length) {
    throw new ConversionError(
      `문항 Word: Monito 문항 제목과 맞는 Set이 여러 개입니다 (${fits.map((number) => "Set" + number).join(", ")}). ` +
        "Set마다 문항 제목이 달라야 어느 Set인지 가릴 수 있습니다.",
      cross("set", { role: "quiz", name: quizPath.name }, ...fits.map((number) => ({ role: "word" as const, name: (latest.get(number) as SourceFile).name }))),
    );
  }
  throw new ConversionError(
    `문항 Word: Monito 문항 제목과 맞는 Set이 없습니다 (${latest.size}개 Set을 비교) - ${reasons.join(" / ")}`,
    cross("set", { role: "quiz", name: quizPath.name }, ...Array.from(latest.values(), (path) => ({ role: "word" as const, name: path.name }))),
  );
}

// convert_real_inputs.py:550 — 한 차수(표준 결과 파일 이름 하나)의 문항 Word와 Monito 결과 3종. inventory는 scanInputs 결과이고, 없으면 roots를 새로 훑는다.
export function trackFiles(label: string, roots: readonly SourceFile[], inventory: Inventory | null = null): TrackFiles {
  return runSync(trackFilesJob(label, roots, inventory));
}

export function* trackFilesJob(label: string, roots: readonly SourceFile[], inventory: Inventory | null = null): Job<TrackFiles> {
  const sitting = sittingFor(label);
  const inv = inventory ?? scanInputs(roots);
  const monito = {} as Record<std.MonitoKind, SourceFile>;
  for (const kind of std.MONITO_KINDS) {
    const found = inv.monito.get(monitoKey(sitting.base, kind));
    if (!found || found.length === 0) {
      throw new MissingFileError(
        `${std.KIND_LABEL[kind]}: 표준 이름 「${std.monitoFileName(sitting.base, kind, state.year)}」` +
          `(뒤에 _비식별 (1) 같은 꼬리는 있어도 됩니다)인 파일을 입력 폴더에서 찾지 못했습니다 ` +
          `(파일 ${inv.scanned}개를 확인했습니다). 이름의 대소문자·띄어쓰기·마침표가 표준 이름과 같은지, ` +
          "--input-dir 경로가 맞는지 확인해 주세요.",
        single("missing", { role: kind }),
      );
    }
    monito[kind] = pickLatest(found, `Monito ${std.KIND_LABEL[kind]}`, inv.superseded);
  }
  return { word: yield* chooseWordJob(sitting, inv, monito.quiz), ...monito };
}

// convert_real_inputs.py:566 — 매핑 파일에서 이 Word의 시트(이름 「{코드}_Set{번호}」, 대소문자 무시. 없으면 같은 분야 · Set 번호의 옛/새 코드 시트).
// 그래도 없으면 이름을 그대로 돌려 parseMapping이 고칠 방법을 알리게 한다. 고르는 규칙은 mappingNames.ts.
export function mappingSheet(path: SourceFile, wordPath: SourceFile, sitting: std.Sitting): string {
  const book = openWorkbook(path);
  let names: string[];
  try {
    names = [...book.sheetnames];
  } finally {
    book.close();
  }
  return pickMappingSheet(names, wordPath.name, sitting);
}
