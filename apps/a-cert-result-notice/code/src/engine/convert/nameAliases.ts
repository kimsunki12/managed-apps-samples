// name_aliases.py 의 TypeScript 포팅: 인사 파일의 표기를 표준 이름으로 맞추는 별칭표(기본값은 nameAliasesData.ts, 호출자가 파일을 주면 그 파일)를 읽고 적용한다.
// 순수 JS(eval · Function · WASM · Worker · 네트워크 없음). 별칭표 JSON 은 파이썬 json 과 같은 문법·오류 문구(줄·글자 위치)로 읽는다.
import { PY_WS_CLASS, PyFloat, casefold, pyFloatRepr, pyStrip } from "./pyvalue.ts";
import { NOTICE_OF, STD_FIELDS } from "./standardNames.ts";
import { DEFAULT_ALIAS_DATA, DEFAULT_ALIAS_LABEL } from "./nameAliasesData.ts";
import type { SourceFile } from "./types.ts";

// name_aliases.py:23 — 파이썬은 backend/name_aliases.json 의 Path. 여기서는 파일 이름과 기본 표시 이름만 쓴다
export const ALIAS_FILE = "name_aliases.json";
export const NOTE_KEY = "설명";
export const FIELD_SECTION = "신청분야";
export const CERT_SECTION = "자격증";
export const SECTIONS: readonly string[] = [FIELD_SECTION, CERT_SECTION];
export const CERT_GROUPS = "별칭";
export const CERT_PATTERNS = "패턴";
export const CERT_LABELS = "가점표 분야";
export const CERT_KEYS: readonly string[] = [CERT_GROUPS, CERT_PATTERNS, CERT_LABELS];
export const PATTERN_FIELD = "분야";
export const PATTERN_WORDS = "단어";
// 앱의 공지 분야 이름(가점표 분야 칸이 가리키는 이름). 표준 분야 이름 27개가 이 15개 가운데 하나에 속한다
export const NOTICE_FIELDS: readonly string[] = [...new Set(NOTICE_OF.values())];

// CertificateMatcher.resolve 가 알려 주는 방법
export const AS_SPELLED = "표기";
export const BY_ALIAS = "별칭";
export const BY_PATTERN = "패턴";

/** 별칭표 파일을 읽을 수 없거나 내용이 규칙에 맞지 않는다. 메시지에 고칠 곳이 적혀 있다. */
export class AliasFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AliasFileError";
  }
}

// 파이썬 casefold() 는 문맥을 보지 않는다(끝 시그마도 σ). JS toLowerCase 는 끝 시그마를 ς 로 바꾸므로 먼저 σ 로 맞춘다
function fold(value: string): string {
  return casefold(value.replace(/Σ/g, "σ"));
}

const asText = (value: unknown): string => (typeof value === "string" ? value : pyStrOf(value));

const WHITESPACE_RUN = new RegExp(`[${PY_WS_CLASS}]+`, "gu");

/** 분야 표기를 견주는 키: 호환 정규화(NFKC) 뒤 모든 공백을 없애고 대소문자를 가리지 않는다. */
export function fieldKey(value: unknown): string {
  return fold(asText(value).normalize("NFKC").replace(WHITESPACE_RUN, ""));
}

const IGNORED_IN_CERTIFICATE = new RegExp(`[${PY_WS_CLASS}_.\\-\\u2010-\\u2015\\u2212]+`, "gu");
// \d+[\s.)]*(?P<rest>\S.*) — fullmatch. 파이썬 . 은 줄바꿈(\n)만 빼고 모두 받는다
const NUMBERED = new RegExp(`^\\p{Nd}+[${PY_WS_CLASS}.)]*(?<rest>[^${PY_WS_CLASS}][^\\n]*)$`, "u");
const TRAILING_NOTE = new RegExp(`[${PY_WS_CLASS}]*\\([^)]*\\)[${PY_WS_CLASS}]*$`, "u");

/** 자격증 이름을 견주는 키: 호환 정규화(NFKC) 뒤 공백 · 밑줄 · 마침표 · 하이픈(여러 모양)을 없애고 대소문자를 가리지 않는다.
 * 그 밖의 기호는 남겨 둔다(C#과 C++이 같아지지 않게). */
export function certKey(value: unknown): string {
  return fold(asText(value).normalize("NFKC").replace(IGNORED_IN_CERTIFICATE, ""));
}

/** 가점표 칸의 「1 .QA」 · 「2. QA (DevOps)」처럼 번호가 붙은 분야 이름(뒤에 괄호 설명이 붙을 수 있다)은 자격증이 아닌 소제목이다. */
export function isSubheading(token: string, label: string): boolean {
  const found = NUMBERED.exec(pyStrip(token.normalize("NFKC")));
  if (found === null) return false;
  const rest = (found.groups as { rest: string }).rest;
  return certKey(rest) === certKey(label)
    || certKey(rest.replace(TRAILING_NOTE, "")) === certKey(label.replace(TRAILING_NOTE, ""));
}

function squeeze(value: unknown): string {
  return fold(pyStrip(asText(value).normalize("NFKC").replace(WHITESPACE_RUN, " ")));
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** 낱말 가운데 하나가 영문 · 숫자로 이어지지 않은 채 이름 안에 들어 있는지 보는 식. 대소문자는 가리지 않는다.
 * SAP는 「SAP 인증」 · 「SAP인증」에는 맞고 「SAPIENS」에는 맞지 않는다. */
function wordPattern(words: readonly string[]): RegExp {
  return new RegExp(`(?<![0-9a-z])(?:${words.map((word) => escapeRegExp(squeeze(word))).join("|")})(?![0-9a-z])`, "u");
}

type Dict = Map<string, unknown>;

// JSON 객체는 Map(파서가 만든 것)이거나 일반 객체(내장 기본값)다
function asDict(value: unknown): Dict | null {
  if (value instanceof Map) return value as Dict;
  if (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof PyFloat)) {
    return new Map(Object.entries(value));
  }
  return null;
}

function asDictOrEmpty(data: Dict, key: string): unknown {
  return data.has(key) ? data.get(key) : new Map();
}

function asListOrEmpty(data: Dict, key: string): unknown {
  return data.has(key) ? data.get(key) : [];
}

// 파이썬 repr(str)
function reprText(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (ch === quote || ch === "\\") out += `\\${ch}`;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else if (code >= 0x80 && /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(ch)) {
      out += code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}`
        : code <= 0xffff ? `\\u${code.toString(16).padStart(4, "0")}`
          : `\\U${code.toString(16).padStart(8, "0")}`;
    } else out += ch;
  }
  return out + quote;
}

function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return reprText(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return String(value);
  if (value instanceof PyFloat) return pyFloatRepr(value.value);
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  const dict = asDict(value);
  if (dict !== null) return `{${[...dict].map(([key, item]) => `${reprText(key)}: ${pyRepr(item)}`).join(", ")}}`;
  return String(value);
}

// 파이썬 str(value) (JSON 에서 읽은 값 한정)
function pyStrOf(value: unknown): string {
  return typeof value === "string" ? value : pyRepr(value);
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** 키 → 표준 분야 이름. 표준 이름 27개(자기 자신)에 별칭을 더하고, 한 표기가 두 분야를 가리키면 AliasFileError. */
function fieldTable(fields: Map<string, string[]>, label: string): Map<string, string> {
  const table = new Map<string, string>();
  for (const [name] of STD_FIELDS) table.set(fieldKey(name), name);
  for (const [standard, names] of fields) {
    for (const name of names) {
      const key = fieldKey(name);
      const owner = table.get(key);
      if (owner !== undefined && owner !== standard) {
        throw new AliasFileError(`${label}: 「${standard}」의 별칭 「${name}」는 「${owner}」의 표기이기도 합니다. 한 표기는 한 분야만 가리켜야 합니다.`);
      }
      table.set(key, standard);
    }
  }
  return table;
}

/** 키 → 같은 자격증 묶음의 모든 키. 한 표기가 두 묶음에 걸치면 AliasFileError. */
function groupTable(groups: readonly (readonly string[])[], label: string): Map<string, Set<string>> {
  const table = new Map<string, Set<string>>();
  const owner = new Map<string, number>();
  groups.forEach((group, number) => {
    const members = new Set(group.map((name) => certKey(name)));
    for (const name of group) {
      const key = certKey(name);
      const found = owner.get(key);
      if (found !== undefined && found !== number) {
        throw new AliasFileError(
          `${label}: 「${CERT_SECTION}」의 「${CERT_GROUPS}」에서 「${name}」가 두 묶음(${groups[found].join(" = ")} / ${group.join(" = ")})에 모두 있습니다. 한 표기는 한 묶음에만 적습니다.`,
        );
      }
      owner.set(key, number);
      table.set(key, members);
    }
  });
  return table;
}

/** 키 → 앱의 공지 분야 이름. 공지 분야 이름 15개(자기 자신)에 가점표 분야 칸의 표기를 더하고, 한 표기가 두 분야를 가리키면 AliasFileError. */
function labelTable(labels: Map<string, string[]>, label: string): Map<string, string> {
  const table = new Map<string, string>();
  for (const name of NOTICE_FIELDS) table.set(certKey(name), name);
  for (const [notice, names] of labels) {
    for (const name of names) {
      const key = certKey(name);
      const owner = table.get(key);
      if (owner !== undefined && owner !== notice) {
        throw new AliasFileError(
          `${label}: 「${CERT_SECTION}」의 「${CERT_LABELS}」에서 「${notice}」의 표기 「${name}」는 「${owner}」의 표기이기도 합니다. 한 표기는 한 분야만 가리켜야 합니다.`,
        );
      }
      table.set(key, notice);
    }
  }
  return table;
}

export interface CertificatePattern { [PATTERN_FIELD]: string; [PATTERN_WORDS]: string[] }

/** 앱의 공지 분야 이름 → 낱말 식. 같은 분야의 패턴 항목이 여럿이면 낱말을 합친다. */
function patternTable(patterns: readonly CertificatePattern[]): Map<string, RegExp> {
  const words = new Map<string, string[]>();
  for (const item of patterns) {
    const list = words.get(item[PATTERN_FIELD]);
    if (list === undefined) words.set(item[PATTERN_FIELD], [...item[PATTERN_WORDS]]);
    else list.push(...item[PATTERN_WORDS]);
  }
  const table = new Map<string, RegExp>();
  for (const [notice, found] of words) table.set(notice, wordPattern(found));
  return table;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

type Entries<T> = Map<string, T> | Record<string, T> | Iterable<[string, T]> | null | undefined;

function entriesOf<T>(value: Entries<T>): [string, T][] {
  if (value === null || value === undefined) return [];
  if (value instanceof Map) return [...value] as [string, T][];
  if (typeof (value as Iterable<[string, T]>)[Symbol.iterator] === "function") return [...(value as Iterable<[string, T]>)];
  return Object.entries(value as Record<string, T>);
}

/** 읽어 둔 별칭표(파일에 적힌 그대로). source 는 파일 이름이다.
 *
 * fields: Map<표준 분야 이름, 별칭[]> (신청분야 절)
 * groups: 같은 자격증의 표기 묶음 목록 (자격증 절의 별칭)
 * patterns: {"분야": 공지 분야 이름, "단어": [낱말…]} 목록 (자격증 절의 패턴)
 * labels: Map<공지 분야 이름, 가점표 분야 칸의 표기[]> (자격증 절의 가점표 분야)
 */
export class Aliases {
  fields: Map<string, string[]>;
  source: string;
  groups: string[][];
  patterns: CertificatePattern[];
  labels: Map<string, string[]>;
  _fieldNames: Map<string, string>;
  _groupKeys: Map<string, Set<string>>;
  _patterns: Map<string, RegExp>;

  constructor(fields: Entries<readonly string[]> = null, source = "name_aliases.json", groups: readonly (readonly string[])[] | null = null,
              patterns: readonly CertificatePattern[] | null = null, labels: Entries<readonly string[]> = null) {
    this.fields = new Map(entriesOf(fields).map(([standard, names]) => [standard, [...names]]));
    this.source = source;
    this.groups = (groups ?? []).map((group) => [...group]);
    this.patterns = (patterns ?? []).map((item) => ({ [PATTERN_FIELD]: item[PATTERN_FIELD], [PATTERN_WORDS]: [...item[PATTERN_WORDS]] }));
    this.labels = new Map(entriesOf(labels).map(([notice, names]) => [notice, [...names]]));
    this._fieldNames = fieldTable(this.fields, source);
    this._groupKeys = groupTable(this.groups, source);
    labelTable(this.labels, source);
    this._patterns = patternTable(this.patterns);
  }

  /** 인사 파일의 신청분야 표기 → 표준 분야 이름. 표준 이름(대소문자·띄어쓰기 무시)이거나 별칭이면 그 이름, 아니면 null. */
  fieldName(value: unknown): string | null {
    return this._fieldNames.get(fieldKey(value)) ?? null;
  }

  /** certKey 가 key 인 자격증과 같은 자격증으로 적힌 표기들의 certKey (묶음에 없으면 빈 집합). */
  groupKeys(key: string): ReadonlySet<string> {
    return this._groupKeys.get(key) ?? EMPTY_KEYS;
  }

  /** 공지 분야의 낱말 식. 패턴이 없으면 null. */
  patternFor(notice: string): RegExp | null {
    return this._patterns.get(notice) ?? null;
  }

  /** 가점표({분야 칸: [자격증…]}, 파일 차례)에서 공지 분야 notice 의 인정 자격증을 모은다 → [이름 목록, 분야 칸을 찾았는가].
   *
   * 분야 칸이 공지 분야 이름이거나 「가점표 분야」에 적힌 표기이면 그 분야의 것으로 합친다(대소문자 · 공백 무시).
   * 「1 .QA」 같은 소제목은 자격증이 아니므로 뺀다. 같은 이름은 한 번만 넣는다. */
  recognizedNames(table: Entries<readonly string[]>, notice: string): [string[], boolean] {
    const wanted = new Set([certKey(notice), ...(this.labels.get(notice) ?? []).map((name) => certKey(name))]);
    const names: string[] = [];
    const seen = new Set<string>();
    let found = false;
    for (const [label, items] of entriesOf(table)) {
      if (!wanted.has(certKey(label))) continue;
      found = true;
      for (const item of items) {
        if (!seen.has(item) && !isSubheading(item, label)) {
          seen.add(item);
          names.push(item);
        }
      }
    }
    return [names, found];
  }

  matcher(names: readonly string[], notice: string): CertificateMatcher {
    return new CertificateMatcher(this, names, notice);
  }
}

/** 한 차수의 인정 자격증 목록(가점표 차례)을 기준으로, 사람이 가진 자격증 이름을 가점표의 표기에 맞춘다. */
export class CertificateMatcher {
  names: string[];
  _exact: Set<string>;
  _byKey: Map<string, string>;
  _aliases: Aliases;
  _pattern: RegExp | null;

  constructor(aliases: Aliases, names: readonly string[], notice: string) {
    this.names = [...names];
    this._exact = new Set(this.names);
    this._byKey = new Map();
    for (const name of this.names) {
      const key = certKey(name);
      if (!this._byKey.has(key)) this._byKey.set(key, name);
    }
    this._aliases = aliases;
    this._pattern = aliases.patternFor(notice);
  }

  /** 보유 자격증 이름 → [최종 이름, 방법].
   *
   * 방법: null = 이름 그대로(이미 가점표 표기이거나 이 분야의 인정 자격증과 관계없다), AS_SPELLED = 공백 · 하이픈 · 대소문자만 달라
   * 가점표 표기로, BY_ALIAS = 별칭표에 같은 자격증으로 적혀 있어 가점표 표기로, BY_PATTERN = 패턴에 맞아 이름은 그대로 두고
   * 인정 목록에 더한다. 가점표 표기가 여럿이면 가점표에서 앞선 것을 쓴다. */
  resolve(name: string): [string, string | null] {
    if (this._exact.has(name)) return [name, null];
    const key = certKey(name);
    const spelled = this._byKey.get(key);
    if (spelled !== undefined) return [spelled, AS_SPELLED];
    const same = this._aliases.groupKeys(key);
    for (const tableName of this.names) {
      if (same.has(certKey(tableName))) return [tableName, BY_ALIAS];
    }
    if (this._pattern !== null && this._pattern.test(squeeze(name))) return [name, BY_PATTERN];
    return [name, null];
  }
}

function strings(value: unknown, where: string, example = '["SW(SE)(Web 개발)"]', key: (value: unknown) => string = fieldKey): string[] {
  if (!isStringList(value)) throw new AliasFileError(`${where}: 값은 글자 목록이어야 합니다 (예: ${example}).`);
  if (value.some((item) => !key(item))) throw new AliasFileError(`${where}: 빈 별칭이 있습니다.`);
  return value;
}

/** 「자격증」 절 → [묶음 목록, 패턴 목록, 가점표 분야 표기]. 모양이 맞지 않으면 어디를 고칠지 적은 AliasFileError. */
function parseCertificates(sectionValue: unknown, source: string): [string[][], CertificatePattern[], Map<string, string[]>] {
  const where = `${source}: 「${CERT_SECTION}」`;
  const section = asDict(sectionValue);
  if (section === null) {
    throw new AliasFileError(`${where}는 {"${CERT_KEYS[0]}": […], "${CERT_KEYS[1]}": […], "${CERT_KEYS[2]}": {…}} 꼴이어야 합니다.`);
  }
  const unknown = [...section.keys()].filter((key) => !CERT_KEYS.includes(key));
  if (unknown.length) {
    throw new AliasFileError(`${where}에 알 수 없는 항목 「${unknown.join("」, 「")}」가 있습니다. 쓸 수 있는 항목: ${CERT_KEYS.join(", ")}.`);
  }
  const groups = asListOrEmpty(section, CERT_GROUPS);
  if (!Array.isArray(groups)) {
    throw new AliasFileError(`${where}의 「${CERT_GROUPS}」는 [["PCCP 3", "PCCP Lv.3"], …] 꼴(같은 자격증의 표기를 묶은 목록)이어야 합니다.`);
  }
  groups.forEach((group, index) => {
    const spot = `${where}의 「${CERT_GROUPS}」 ${index + 1}번째 묶음`;
    const names = strings(group, spot, '["PCCP 3", "PCCP Lv.3"]', certKey);
    if (names.length < 2) {
      throw new AliasFileError(`${spot}에는 같은 자격증의 표기를 둘 이상 적습니다 (예: ["PCCP 3", "PCCP Lv.3"]).`);
    }
  });
  const patterns = asListOrEmpty(section, CERT_PATTERNS);
  if (!Array.isArray(patterns)) {
    throw new AliasFileError(`${where}의 「${CERT_PATTERNS}」는 [{"${PATTERN_FIELD}": "ERP", "${PATTERN_WORDS}": ["SAP"]}, …] 꼴이어야 합니다.`);
  }
  const patternItems: CertificatePattern[] = [];
  patterns.forEach((value, index) => {
    const spot = `${where}의 「${CERT_PATTERNS}」 ${index + 1}번째 항목`;
    const item = asDict(value);
    if (item === null || item.size !== 2 || !item.has(PATTERN_FIELD) || !item.has(PATTERN_WORDS)) {
      throw new AliasFileError(`${spot}은 {"${PATTERN_FIELD}": "ERP", "${PATTERN_WORDS}": ["SAP"]} 꼴이어야 합니다.`);
    }
    const notice = item.get(PATTERN_FIELD);
    if (typeof notice !== "string" || !NOTICE_FIELDS.includes(notice)) {
      throw new AliasFileError(`${spot}의 「${PATTERN_FIELD}」 「${pyStrOf(notice)}」는 앱의 공지 분야 이름이 아닙니다. 쓸 수 있는 이름: ${NOTICE_FIELDS.join(", ")}.`);
    }
    const words = strings(item.get(PATTERN_WORDS), `${spot}의 「${PATTERN_WORDS}」`, '["SAP"]', certKey);
    if (!words.length) {
      throw new AliasFileError(`${spot}의 「${PATTERN_WORDS}」에는 낱말을 하나 이상 적습니다 (예: ["SAP"]).`);
    }
    patternItems.push({ [PATTERN_FIELD]: notice, [PATTERN_WORDS]: words });
  });
  const labelsValue = asDictOrEmpty(section, CERT_LABELS);
  const labelDict = asDict(labelsValue);
  if (labelDict === null) {
    throw new AliasFileError(`${where}의 「${CERT_LABELS}」는 {"QA": ["QA(DevOps)"], …} 꼴(앱의 공지 분야 이름: 가점표 분야 칸에 적힌 표기들)이어야 합니다.`);
  }
  const labels = new Map<string, string[]>();
  for (const [notice, names] of labelDict) {
    if (!NOTICE_FIELDS.includes(notice)) {
      throw new AliasFileError(`${where}의 「${CERT_LABELS}」 「${notice}」는 앱의 공지 분야 이름이 아닙니다. 쓸 수 있는 이름: ${NOTICE_FIELDS.join(", ")}.`);
    }
    labels.set(notice, strings(names, `${where}의 「${CERT_LABELS}」의 「${notice}」`, '["SEC"]', certKey));
  }
  return [groups as string[][], patternItems, labels];
}

/** JSON 에서 읽은 값(Map 또는 일반 객체) → Aliases. 모양이 맞지 않으면 어디를 고칠지 적은 AliasFileError. */
export function parse(value: unknown, source = "name_aliases.json"): Aliases {
  const data = asDict(value);
  if (data === null) throw new AliasFileError(`${source}: 맨 바깥은 { … } 꼴이어야 합니다.`);
  const unknown = [...data.keys()].filter((key) => key !== NOTE_KEY && !SECTIONS.includes(key));
  if (unknown.length) {
    throw new AliasFileError(`${source}: 알 수 없는 항목 「${unknown.join("」, 「")}」가 있습니다. 쓸 수 있는 항목: ${[NOTE_KEY, ...SECTIONS].join(", ")}.`);
  }
  const fieldsDict = asDict(asDictOrEmpty(data, FIELD_SECTION));
  if (fieldsDict === null) throw new AliasFileError(`${source}: 「${FIELD_SECTION}」는 {"표준 분야 이름": ["별칭", …]} 꼴이어야 합니다.`);
  const fields = new Map<string, string[]>();
  for (const [standard, names] of fieldsDict) {
    if (!NOTICE_OF.has(standard)) {
      throw new AliasFileError(`${source}: 「${FIELD_SECTION}」의 「${standard}」는 표준 분야 이름이 아닙니다. 표준 분야 이름 ${STD_FIELDS.length}개 중 하나(예: SW(WEB))를 적습니다.`);
    }
    fields.set(standard, strings(names, `${source}: 「${FIELD_SECTION}」의 「${standard}」`));
  }
  const [groups, patterns, labels] = parseCertificates(asDictOrEmpty(data, CERT_SECTION), source);
  return new Aliases(fields, source, groups, patterns, labels);
}

/** 별칭표를 읽는다. 파일을 주지 않으면 내장 기본값(backend/name_aliases.json 의 내용), 주면 그 파일(UTF-8 JSON). */
export function load(file: SourceFile | null | undefined = null): Aliases {
  if (file === null || file === undefined) return parse(DEFAULT_ALIAS_DATA, DEFAULT_ALIAS_LABEL);
  const label = file.name;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  } catch {
    throw new AliasFileError(`${label}: UTF-8 글자 모양이 아닙니다. 메모장에서 「UTF-8」로 저장합니다.`);
  }
  let data: unknown;
  try {
    data = pyJsonLoads(text);
  } catch (error) {
    if (error instanceof PyJsonError) {
      throw new AliasFileError(`${label}: JSON 문법이 틀렸습니다 (${error.lineno}줄 ${error.colno}번째 글자, ${error.msg}). 쉼표(,) · 따옴표(") · 괄호를 확인합니다.`);
    }
    throw error;
  }
  return parse(data, label);
}

// ---------------------------------------------------------------------------------------------------------------------
// 파이썬 json.loads(str) 와 같은 문법·같은 오류(문구, 줄, 글자 위치)로 읽는 작은 JSON 파서. 위치는 코드포인트 기준이다.
// 객체는 Map(삽입 순서 유지, 같은 키는 나중 값), 소수점·지수가 있는 숫자는 PyFloat 다. NaN · Infinity · -Infinity 도 받아들인다.

export class PyJsonError extends Error {
  msg: string;
  lineno: number;
  colno: number;
  constructor(msg: string, lineno: number, colno: number) {
    super(`${msg}: line ${lineno} column ${colno}`);
    this.name = "PyJsonError";
    this.msg = msg;
    this.lineno = lineno;
    this.colno = colno;
  }
}

// 파이썬 StopIteration(값 자리에 값이 없다)
class Stop {
  index: number;
  constructor(index: number) {
    this.index = index;
  }
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= "0" && ch <= "9";
const HEX = /^[0-9a-fA-F]$/;
const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

export function pyJsonLoads(text: string): unknown {
  if (text.startsWith("\ufeff")) throw new PyJsonError("Unexpected UTF-8 BOM (decode using utf-8-sig)", 1, 1);
  const chars = Array.from(text);
  const length = chars.length;

  const fail = (msg: string, pos: number): never => {
    let lineno = 1;
    let lastNewline = -1;
    for (let index = 0; index < pos && index < length; index++) {
      if (chars[index] === "\n") {
        lineno++;
        lastNewline = index;
      }
    }
    throw new PyJsonError(msg, lineno, lastNewline === -1 ? pos + 1 : pos - lastNewline);
  };

  const skip = (start: number): number => {
    let index = start;
    while (index < length && (chars[index] === " " || chars[index] === "\t" || chars[index] === "\n" || chars[index] === "\r")) index++;
    return index;
  };

  const literal = (index: number, word: string): boolean => {
    for (let offset = 0; offset < word.length; offset++) if (chars[index + offset] !== word[offset]) return false;
    return true;
  };

  const scanString = (start: number): [string, number] => {
    const begin = start - 1;
    let end = start;
    let out = "";
    for (;;) {
      let next = end;
      let ch = "";
      for (; next < length; next++) {
        ch = chars[next];
        if (ch === '"' || ch === "\\") break;
        if ((ch.codePointAt(0) as number) <= 0x1f) fail("Invalid control character at", next);
      }
      if (!(ch === '"' || ch === "\\") || next >= length) fail("Unterminated string starting at", begin);
      out += chars.slice(end, next).join("");
      next++;
      if (ch === '"') return [out, next];
      if (next === length) fail("Unterminated string starting at", begin);
      const esc = chars[next];
      if (esc !== "u") {
        end = next + 1;
        const mapped = ESCAPES[esc];
        if (mapped === undefined) fail("Invalid \\escape", end - 2);
        out += mapped;
      } else {
        next++;
        end = next + 4;
        if (end >= length) fail("Invalid \\uXXXX escape", next - 1);
        let code = 0;
        for (; next < end; next++) {
          if (!HEX.test(chars[next])) fail("Invalid \\uXXXX escape", end - 5);
          code = code * 16 + parseInt(chars[next], 16);
        }
        if (code >= 0xd800 && code <= 0xdbff && end + 6 < length && chars[next] === "\\" && chars[next + 1] === "u") {
          next += 2;
          let second = 0;
          end += 6;
          for (; next < end; next++) {
            if (!HEX.test(chars[next])) fail("Invalid \\uXXXX escape", end - 5);
            second = second * 16 + parseInt(chars[next], 16);
          }
          if (second >= 0xdc00 && second <= 0xdfff) code = 0x10000 + ((code - 0xd800) << 10) + (second - 0xdc00);
          else end -= 6;
        }
        out += String.fromCodePoint(code);
      }
    }
  };

  const scanNumber = (start: number): [unknown, number] => {
    let index = start;
    let isFloat = false;
    if (chars[index] === "-") {
      index++;
      if (index >= length) throw new Stop(start);
    }
    if (chars[index] >= "1" && chars[index] <= "9") {
      index++;
      while (index < length && isDigit(chars[index])) index++;
    } else if (chars[index] === "0") {
      index++;
    } else {
      throw new Stop(start);
    }
    const last = length - 1;
    if (index < last && chars[index] === "." && isDigit(chars[index + 1])) {
      isFloat = true;
      index += 2;
      while (index < length && isDigit(chars[index])) index++;
    }
    if (index < last && (chars[index] === "e" || chars[index] === "E")) {
      const exponentStart = index;
      index++;
      if (index < last && (chars[index] === "-" || chars[index] === "+")) index++;
      while (index < length && isDigit(chars[index])) index++;
      if (isDigit(chars[index - 1])) isFloat = true;
      else index = exponentStart;
    }
    const number = Number(chars.slice(start, index).join(""));
    return [isFloat ? new PyFloat(number) : number, index];
  };

  const scanObject = (start: number): [Dict, number] => {
    const result: Dict = new Map();
    let index = skip(start);
    if (index < length && chars[index] !== "}") {
      while (index < length) {
        if (chars[index] !== '"') fail("Expecting property name enclosed in double quotes", index);
        const [key, afterKey] = scanString(index + 1);
        index = skip(afterKey);
        if (index >= length || chars[index] !== ":") fail("Expecting ':' delimiter", index);
        index = skip(index + 1);
        const [value, afterValue] = scanOnce(index);
        result.set(key, value);
        index = skip(afterValue);
        if (index < length && chars[index] === "}") break;
        if (index >= length || chars[index] !== ",") fail("Expecting ',' delimiter", index);
        index = skip(index + 1);
      }
    }
    if (index >= length || chars[index] !== "}") fail("Expecting property name enclosed in double quotes", index);
    return [result, index + 1];
  };

  const scanArray = (start: number): [unknown[], number] => {
    const result: unknown[] = [];
    let index = skip(start);
    if (index < length && chars[index] !== "]") {
      while (index < length) {
        const [value, afterValue] = scanOnce(index);
        result.push(value);
        index = skip(afterValue);
        if (index < length && chars[index] === "]") break;
        if (index >= length || chars[index] !== ",") fail("Expecting ',' delimiter", index);
        index = skip(index + 1);
      }
    }
    if (index >= length || chars[index] !== "]") fail("Expecting value", index);
    return [result, index + 1];
  };

  function scanOnce(index: number): [unknown, number] {
    if (index >= length) throw new Stop(index);
    const ch = chars[index];
    if (ch === '"') return scanString(index + 1);
    if (ch === "{") return scanObject(index + 1);
    if (ch === "[") return scanArray(index + 1);
    if (ch === "n" && literal(index, "null")) return [null, index + 4];
    if (ch === "t" && literal(index, "true")) return [true, index + 4];
    if (ch === "f" && literal(index, "false")) return [false, index + 5];
    if (ch === "N" && literal(index, "NaN")) return [new PyFloat(NaN), index + 3];
    if (ch === "I" && literal(index, "Infinity")) return [new PyFloat(Infinity), index + 8];
    if (ch === "-" && literal(index, "-Infinity")) return [new PyFloat(-Infinity), index + 9];
    return scanNumber(index);
  }

  let value: unknown;
  let end: number;
  try {
    [value, end] = scanOnce(skip(0));
  } catch (error) {
    if (error instanceof Stop) return fail("Expecting value", error.index);
    throw error;
  }
  end = skip(end);
  if (end !== length) fail("Extra data", end);
  return value;
}
