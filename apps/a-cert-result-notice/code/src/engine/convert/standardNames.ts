// standard_names.py 전체. Contoso 표준 이름(기술분야 · Monito 결과 파일 · 문항 Word 코드)의 표와 분류 규칙.
// Monito 결과 파일 이름은 「{연도} 기술인증제 {표준 이름}_quiz_and_essay_results」 규칙을 따른다(Contoso 11/3 회신 「2_Monito 결과」 · 「7_결과 파일명」).
import { PY_WS_CLASS, casefold, pyStrip } from "./pyvalue.ts";

const WS = `[${PY_WS_CLASS}]`;

// standard_names.py:19 — (표준 이름, 사내 공지 기술분야)
export const STD_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ["SW(WEB)", "SW"], ["SW(APP)", "SW"], ["SW(BA)", "SW"],
  ["PM", "PM"],
  ["ERP(FI)", "ERP"], ["ERP(CO)", "ERP"], ["ERP(MM)", "ERP"], ["ERP(SD)", "ERP"], ["ERP(PP)", "ERP"],
  ["Security(네트워크/클라우드)", "Security"], ["Security(보안진단/침투테스트)", "Security"],
  ["Security(PC/서버/내부정보)", "Security"], ["Security(개인정보/컴플라이언스)", "Security"],
  ["QA", "QA"], ["TA", "TA"], ["AA", "AA"],
  ["DBA(Oracle)", "DB"], ["DBA(MSSQL)", "DB"],
  ["DA", "DA"],
  ["AI(언어)", "AI"], ["AI(비전)", "AI"], ["AI(MLOps)", "AI"],
  ["DS", "DS"], ["DE", "DE"], ["Infra", "Infra"],
  ["Cloud", "Cloud"], ["N/W", "N/W"],
];
export const NOTICE_OF: ReadonlyMap<string, string> = new Map(STD_FIELDS);

// standard_names.py:36 — 표준 이름 → 결과 파일 이름(차수 목록). Contoso가 2026-11-03에 보낸 Monito 결과 55세트 그대로다.
// 예외: AA는 차수가 없어 1차수로, DS_온라인은 1차수로 본다. AI 1차수 파일은 이름 끝에 마침표가 붙는다.
// 문자열이면 Contoso 목록에 파일 이름이 아직 없는 분야다(지금은 없음)
export const RESULT_FILES: ReadonlyMap<string, readonly string[] | string> = new Map<string, readonly string[] | string>([
  ["SW(WEB)", ["SW(WEB)_1차수", "SW(WEB)_2차수", "SW(WEB)_3차수", "SW(WEB)_4차수", "SW(WEB)_5차수"]], ["SW(APP)", ["SW(APP)_1차수"]],
  ["SW(BA)", ["SW(BA)_1차수", "SW(BA)_1차수 온라인", "SW(BA)_2차수", "SW(BA)_2차수_온라인"]],
  ["PM", ["PM_1차수", "PM_1차수_온라인", "PM_2차수", "PM_2차수_온라인"]],
  ["ERP(FI)", ["ERP(FI)_1차수", "ERP(FI)_2차수"]], ["ERP(CO)", ["ERP(CO)_1차수", "ERP(CO)_2차수"]],
  ["ERP(MM)", ["ERP(MM)_1차수", "ERP(MM)_2차수"]], ["ERP(SD)", ["ERP(SD)_1차수", "ERP(SD)_2차수", "ERP(SD)_2차수_온라인"]],
  ["ERP(PP)", ["ERP(PP)_2차수", "ERP(PP)_2차수_온라인"]],
  ["Security(네트워크/클라우드)", ["SECU(네트워크클라우드)_2차수"]], ["Security(보안진단/침투테스트)", ["SECU(보안진단침투테스트)_2차수"]],
  ["Security(PC/서버/내부정보)", ["SECU(PC서버내부정보)_1차수", "SECU(PC서버내부정보)_2차수"]],
  ["Security(개인정보/컴플라이언스)", ["SECU(개인정보컴플라이언스)_1차수"]],
  ["QA", ["QA_2차수"]], ["TA", ["TA_1차수", "TA_2차수", "TA_2차수_온라인"]], ["AA", ["AA"]],
  ["DBA(Oracle)", ["DBA(Oracle)_1차수", "DBA(Oracle)_2차수"]], ["DBA(MSSQL)", ["DBA(MSSQL)_1차수", "DBA(MSSQL)_2차수"]], ["DA", ["DA_1차수"]],
  ["AI(언어)", ["AI(언어)_1차수.", "AI(언어)_1차수_온라인"]], ["AI(비전)", ["AI(비전)_1차수."]], ["AI(MLOps)", ["AI(MLOps)_1차수."]],
  ["DS", ["DS_1차수", "DS_온라인"]], ["DE", ["DE_1차수", "DE_2차수"]],
  ["Infra", ["Infra_1차수", "Infra_2차수"]], ["Cloud", ["Cloud_2차수", "Cloud_2차수_온라인", "Cloud_2차수_온라인_별도응시"]],
  ["N/W", ["NW_1차수", "NW_2차수"]],
]);

// 따로 차수를 만들지 않고 다른 결과 파일에 행을 덧붙여 한 차수로 처리하는 결과 파일 이름 → 합칠 결과 파일 이름.
// 가정(Contoso 확인 전): 「Cloud_2차수_온라인_별도응시」는 같은 날(10/27) 같은 문항으로 따로 응시한 1명이라 Cloud 2차수 온라인과 같은 차수로 합친다.
// 분류는 긴 이름부터 맞추므로 「Cloud_2차수_온라인」이 이 파일을 가져가지 않는다.
export const MERGED_BASES: ReadonlyMap<string, string> = new Map([["Cloud_2차수_온라인_별도응시", "Cloud_2차수_온라인"]]);

// standard_names.py:50 — 문항 Word(CONTOSO_<코드>_Set01…) 파일 이름의 코드. 매핑 통합문서의 시트 이름과 같다
export const WORD_CODES: ReadonlyMap<string, string> = new Map([
  ["SW(WEB)", "SWE(WEB)"], ["SW(APP)", "SWE(APP)"], ["SW(BA)", "BA"], ["PM", "PM"],
  ["ERP(FI)", "ERP(FI)"], ["ERP(CO)", "ERP(CO)"], ["ERP(MM)", "ERP(MM)"], ["ERP(SD)", "ERP(SD)"], ["ERP(PP)", "ERP(PP)"],
  ["Security(네트워크/클라우드)", "SEC(네트워크클라우드)"], ["Security(보안진단/침투테스트)", "SEC(보안진단침투테스트)"],
  ["Security(PC/서버/내부정보)", "SEC(PC서버내부정보)"], ["Security(개인정보/컴플라이언스)", "SEC(개인정보)"],
  ["QA", "QA"], ["TA", "TA"], ["AA", "AA"], ["DBA(Oracle)", "DBA(Oracle)"], ["DBA(MSSQL)", "DBA(MSSQL)"], ["DA", "DA"],
  ["AI(언어)", "AI(언어)"], ["AI(비전)", "AI(비전)"], ["AI(MLOps)", "AI(MLOps)"], ["DS", "DS"], ["DE", "DE"],
  ["Infra", "Infra"], ["Cloud", "Cloud"], ["N/W", "N-W"],
]);
// 예전 · 다른 표기의 Word · 매핑 시트 코드(받은 파일에 남아 있을 수 있다) → 표준 분야.
// J113: Contoso 12/2 문항파일 15종의 ERP Word 이름은 괄호 없이 「CONTOSO_ERPFI_Set01…」이다 (매핑 시트는 그대로 「ERP(FI)_Set01」)
export const LEGACY_WORD_CODES: ReadonlyMap<string, string> = new Map([
  ["SEC(PC서버)", "Security(PC/서버/내부정보)"],
  ["ERPFI", "ERP(FI)"], ["ERPCO", "ERP(CO)"], ["ERPMM", "ERP(MM)"], ["ERPSD", "ERP(SD)"], ["ERPPP", "ERP(PP)"],
]);

// standard_names.py:59 — 회차 키 「연도-차수-분야」의 분야 조각(영문 대문자 · 숫자 · 밑줄)
export const KEY_SLUG: ReadonlyMap<string, string> = new Map([
  ["SW(WEB)", "SW_WEB"], ["SW(APP)", "SW_APP"], ["SW(BA)", "SW_BA"], ["PM", "PM"],
  ["ERP(FI)", "ERP_FI"], ["ERP(CO)", "ERP_CO"], ["ERP(MM)", "ERP_MM"], ["ERP(SD)", "ERP_SD"], ["ERP(PP)", "ERP_PP"],
  ["Security(네트워크/클라우드)", "SEC_NETWORK"], ["Security(보안진단/침투테스트)", "SEC_PENTEST"],
  ["Security(PC/서버/내부정보)", "SEC_PCSERVER"], ["Security(개인정보/컴플라이언스)", "SEC_PRIVACY"],
  ["QA", "QA"], ["TA", "TA"], ["AA", "AA"],
  ["DBA(Oracle)", "DBA_ORACLE"], ["DBA(MSSQL)", "DBA_MSSQL"], ["DA", "DA"],
  ["AI(언어)", "AI_LANGUAGE"], ["AI(비전)", "AI_VISION"], ["AI(MLOps)", "AI_MLOPS"],
  ["DS", "DS"], ["DE", "DE"], ["Infra", "INFRA"], ["Cloud", "CLOUD"], ["N/W", "NW"],
]);
export const ONLINE_KEY_SLUG = "_ON";
// Python의 \Z는 문자열 끝뿐이라 JS의 $(m 플래그 없음)와 같다
export const BATCH_KEY_PATTERN = /^([0-9]{4})-([1-5])(?:-([A-Z0-9]+(?:_[A-Z0-9]+)*))?$/;

export type MonitoKind = "quiz" | "results" | "links";
export const MONITO_SUFFIX: Readonly<Record<MonitoKind, string>> = { quiz: "_quiz_and_essay_results", results: "_results", links: "_result_links" };
export const MONITO_KINDS: readonly MonitoKind[] = ["quiz", "results", "links"];
// J110(Contoso 고객 담당자 11/30): 메일의 개인 결과지 링크는 Monito 「_invitation_links」 파일에서 가져온다. 예전 「_result_links」도 계속 받는다.
// 같은 차수에 둘 다 있으면 invitation_links를 쓴다(preferInvitationLinks)
export const INVITATION_LINKS_SUFFIX = "_invitation_links";
export const LINK_SUFFIXES: readonly string[] = [INVITATION_LINKS_SUFFIX, MONITO_SUFFIX.links];
export const MONITO_SUFFIXES: readonly string[] = [MONITO_SUFFIX.quiz, MONITO_SUFFIX.results, ...LINK_SUFFIXES];
// 앱이 맞춰 보는 순서(quiz → links → results). 종류마다 접미사가 달라 순서가 결과를 바꾸지는 않는다
export const CLASSIFY_ORDER: readonly MonitoKind[] = ["quiz", "links", "results"];

export const PENDING_FIELDS: ReadonlyMap<string, string> = new Map(
  [...RESULT_FILES].filter((entry): entry is [string, string] => typeof entry[1] === "string"),
);
export const KNOWN_BASES: readonly string[] = [...RESULT_FILES.values()].flatMap((bases) => (typeof bases === "string" ? [] : bases));
export const KIND_LABEL: Readonly<Record<MonitoKind, string>> = {
  quiz: "문항별 점수(quiz_and_essay_results)",
  results: "최종 점수(results)",
  links: "정오답 링크(invitation_links · result_links)",
};

function reEscape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Python str의 코드포인트 단위 길이 · 자르기
function cpLength(text: string): number {
  let count = 0;
  for (const _char of text) count++;
  return count;
}

function cpSlice(text: string, end: number): string {
  return Array.from(text).slice(0, end).join("");
}

// Python int("٢٠٢٦") 처럼 유니코드 십진 숫자(\d)도 읽는다. 각 숫자 묶음(0~9)의 0 위치 (Unicode 15)
const DECIMAL_ZEROS = [
  0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090,
  0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0,
  0xff10, 0x104a0, 0x10d30, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0, 0x11730, 0x118e0, 0x11950,
  0x11c50, 0x11d50, 0x11da0, 0x11f50, 0x16a60, 0x16ac0, 0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1e4f0,
  0x1e950, 0x1fbf0,
];

function decimalValue(digits: string): number {
  let value = 0;
  for (const char of digits) {
    const code = char.codePointAt(0) as number;
    let zero = DECIMAL_ZEROS[0];
    for (const candidate of DECIMAL_ZEROS) if (candidate <= code) zero = candidate;
    value = value * 10 + (code - zero);
  }
  return value;
}

// "{:02d}".format(number)
function twoDigits(value: number): string {
  return value < 0 ? `-${String(-value).padStart(1, "0")}` : String(value).padStart(2, "0");
}

const NORM_SPACES = new RegExp(`[${PY_WS_CLASS}\\ufeff]+`, "gu");

// standard_names.py:82 — 앱의 norm과 같다: 호환 정규화(NFKC) 뒤 공백을 하나로 줄이고 앞뒤를 자른다.
export function norm(value: string): string {
  return pyStrip(value.normalize("NFKC").replace(NORM_SPACES, " "));
}

// standard_names.py:88 — 확장자를 뗀 파일 이름. 파일명 꼬리(_비식별 (1) 등)는 그대로 둔다.
export function stem(name: string): string {
  return norm(name).replace(/\.[^.]+$/u, "");
}

// standard_names.py:93 — 표준 Monito 파일 이름
export function monitoFileName(base: string, kind: MonitoKind, year: number | string, tail = ""): string {
  return `${year} 기술인증제 ${base}${MONITO_SUFFIX[kind]}${tail}.xlsx`;
}

// standard_names.py:98 — 문항 Word 파일 이름
export function wordFileName(code: string, setNumber: number, tail = "", extension = ".docx"): string {
  return `CONTOSO_${code}_Set${twoDigits(setNumber)}${tail}${extension}`;
}

// 모든 분야가 받는 차수(신청차수와 같은 범위). BATCH_KEY_PATTERN의 [1-5]와 같다
export const RESULT_ROUNDS: readonly number[] = [1, 2, 3, 4, 5];

// 결과 파일 이름의 (차수, 온라인 여부). 「_N차수」가 없으면 1차수(AA, DS_온라인)
function roundOfBase(base: string): [number, boolean] {
  const number = /(\p{Nd}+)차수/u.exec(base);
  return [number ? decimalValue(number[1]) : 1, base.includes("온라인")];
}

// 분야의 결과 파일 이름 머리(파일 코드) = Contoso 목록 첫 이름의 「_」 앞(끝 마침표 뗌). 예: SECU(PC서버내부정보), NW, AA
export const FILE_CODE: ReadonlyMap<string, string> = new Map(
  [...RESULT_FILES].flatMap(([field, bases]) => (typeof bases === "string" ? [] : [[field, bases[0].split("_")[0].replace(/\.+$/u, "")] as [string, string]])),
);

// 어느 분야든 받는 이름 꼴: 「코드_N차수」, 온라인은 「코드_N차수_온라인」과 「코드_N차수 온라인」(띄어쓰기) 둘 다
function genericNames(code: string, round: number, online: boolean): string[] {
  const head = `${code}_${round}차수`;
  return online ? [`${head}_온라인`, `${head} 온라인`] : [head];
}

// 받는 결과 파일 이름 하나. name = 파일 이름에 들어가는 글자, base = 그 이름이 속한 차수의 대표 이름(별칭이면 name과 다르다).
// listed = Contoso 11/03 목록에 있는 이름(그 밖은 「코드_N차수」 꼴로 만든 이름)
export interface ResultName { readonly field: string; readonly name: string; readonly base: string; readonly listed: boolean }

function buildResultNames(): ResultName[] {
  const names: ResultName[] = [];
  for (const [field, bases] of RESULT_FILES) {
    if (typeof bases === "string") continue;
    const code = FILE_CODE.get(field) as string;
    const covered = new Set<string>();
    for (const base of bases) {
      names.push({ field, name: base, base, listed: true });
      if (!MERGED_BASES.has(base)) covered.add(roundOfBase(base).join("|"));
    }
    // 목록에 이미 있는 (차수, 온라인)은 목록 이름만 받는다(다른 철자는 지금처럼 「규칙 밖 이름」으로 남긴다)
    for (const round of RESULT_ROUNDS) {
      for (const online of [false, true]) {
        if (covered.has(`${round}|${online}`)) continue;
        const generic = genericNames(code, round, online);
        for (const name of generic) names.push({ field, name, base: generic[0], listed: false });
      }
    }
  }
  return names;
}

export const RESULT_NAMES: readonly ResultName[] = buildResultNames();

type MonitoRow = readonly [MonitoKind, string, string, string];
const monitoTables = new Map<number | string, readonly MonitoRow[]>();

// standard_names.py:104 (lru_cache)
function monitoTable(year: number | string): readonly MonitoRow[] {
  const cached = monitoTables.get(year);
  if (cached) return cached;
  const prefix = `${year} 기술인증제 `;
  const pairs = [...RESULT_NAMES];
  // 긴 이름부터 맞춰야 「PM_1차수」가 「PM_1차수_온라인」 파일을 가져가지 않는다 (같은 길이는 표 순서 그대로)
  pairs.sort((a, b) => cpLength(b.name) - cpLength(a.name));
  const table: MonitoRow[] = [];
  for (const kind of CLASSIFY_ORDER) {
    const suffixes = kind === "links" ? LINK_SUFFIXES : [MONITO_SUFFIX[kind]];
    for (const suffix of suffixes) {
      for (const { field, name, base } of pairs) table.push([kind, field, base, norm(prefix + name + suffix)]);
    }
  }
  monitoTables.set(year, table);
  return table;
}

// standard_names.py:is_invitation_links — 링크 파일 가운데 「_invitation_links」 이름인지(같은 차수에 result_links가 함께 있으면 이쪽을 쓴다)
export function isInvitationLinks(name: string): boolean {
  return stem(name).toLowerCase().includes(INVITATION_LINKS_SUFFIX);
}

// standard_names.py:112 — Monito 결과 파일 이름이면 (종류, 분야, 표준 파일 이름), 아니면 null
export function classifyMonito(name: string, year: number | string): [MonitoKind, string, string] | null {
  const text = stem(name);
  for (const [kind, field, base, expected] of monitoTable(year)) {
    if (text.startsWith(expected)) return [kind, field, base];
  }
  return null;
}

const WORD_NAME = /^CONTOSO_(.+?)_Set(\p{Nd}+)/iu;
const FIELD_OF_CODE: ReadonlyMap<string, string> = new Map([
  ...[...WORD_CODES].map(([field, code]) => [code.toLowerCase(), field] as [string, string]),
  ...[...LEGACY_WORD_CODES].map(([code, field]) => [code.toLowerCase(), field] as [string, string]),
]);

// standard_names.py:125 — CONTOSO_<코드>_Set<번호> 모양이면 (코드 원문, 번호 글자). .docx가 아니어도 모양만 본다.
export function wordParts(name: string): [string, string] | null {
  const found = WORD_NAME.exec(stem(name));
  return found ? [found[1], found[2]] : null;
}

// standard_names.py:131 — 문항 Word 파일이면 (분야, 코드, 번호 글자), 아니면 null. 코드는 대소문자를 가리지 않는다.
export function classifyWord(name: string): [string, string, string] | null {
  const parts = wordParts(name);
  if (!parts || !/\.docx$/i.test(name)) return null;
  const field = FIELD_OF_CODE.get(parts[0].toLowerCase());
  return field ? [field, parts[0], parts[1]] : null;
}

// standard_names.py:140 — 앱의 classify와 같은 판정: (종류, 분야, 표준 파일 이름) 또는 null. 인사 · 매핑은 분야 없이 종류만.
export function classify(name: string, year: number | string): [string, string | null, string | null] | null {
  const text = stem(name);
  if (text.includes("인사기본사항")) return ["hr", null, null];
  if (new RegExp(`핵심스킬${WS}?매핑|문항별_핵심스킬`, "u").test(text)) return ["mapping", null, null];
  const found = classifyMonito(name, year);
  if (found) return found;
  const word = classifyWord(name);
  return word ? ["word", word[0], null] : null;
}

// standard_names.py:154 — 한 번의 응시 단위 = 표준 결과 파일 이름 하나(분야 + 차수 + 온라인 여부).
// history: 인사 파일의 (25년 기술분야, 25년 세부분야) 쌍(Python frozenset, 중복 없이 삽입 순서). 소속 검사는 historyHas.
export class Sitting {
  readonly label: string;
  readonly slug: string;
  readonly field: string;
  readonly base: string;
  readonly round: number;
  readonly online: boolean;
  readonly wordCode: string;
  readonly certField: string;
  readonly history: ReadonlyArray<readonly [string, string]>;
  // Contoso 11/03 목록에 있는 차수인지(아니면 「코드_N차수」 꼴로 만든 차수). 목록 차수만 「결과 파일이 없어 건너뛴 표준 이름」으로 센다
  readonly listed: boolean;
  constructor(
    label: string,
    slug: string,
    field: string,
    base: string,
    round: number,
    online: boolean,
    wordCode: string,
    certField: string,
    history: ReadonlyArray<readonly [string, string]>,
    listed = true,
  ) {
    this.label = label;
    this.slug = slug;
    this.field = field;
    this.base = base;
    this.round = round;
    this.online = online;
    this.wordCode = wordCode;
    this.certField = certField;
    this.history = history;
    this.listed = listed;
  }

  // (area, detail) in sitting.history
  historyHas(area: string, detail: string): boolean {
    return this.history.some(([a, d]) => a === area && d === detail);
  }
}

function slugText(text: string): string {
  return text.replace(/[^0-9A-Za-z가-힣._-]/gu, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
}

// standard_names.py:176 — 인사 파일의 (25년 기술분야, 25년 세부분야) 쌍. PM · SW(BA)만 실제 파일로 확인했고 나머지는 가정이다.
function historyPairs(field: string): ReadonlyArray<readonly [string, string]> {
  const open = field.indexOf("(");
  const head = open < 0 ? field : field.slice(0, open);
  const rest = open < 0 ? "" : field.slice(open + 1);
  const inner = rest.endsWith(")") ? rest.slice(0, -1) : "";
  const pairs: Array<readonly [string, string]> = [[NOTICE_OF.get(field) as string, inner]];
  if (head !== pairs[0][0]) pairs.push([head, inner]);
  return pairs;
}

function makeSitting(field: string, base: string, listed: boolean): Sitting {
  const [roundNumber, online] = roundOfBase(base);
  const label = field + (roundNumber !== 1 ? ` ${roundNumber}차수` : "") + (online ? " 온라인" : "");
  const slug = slugText(field) + (roundNumber !== 1 ? `_${roundNumber}차수` : "") + (online ? "_온라인" : "");
  return new Sitting(label, slug, field, base, roundNumber, online, WORD_CODES.get(field) as string, NOTICE_OF.get(field) as string, historyPairs(field), listed);
}

function addSitting(sittings: Map<string, Sitting>, sitting: Sitting): void {
  if (sittings.has(sitting.label) || [...sittings.values()].some((other) => other.slug === sitting.slug)) {
    throw new Error(`차수 이름이 겹친다: ${sitting.label}`);
  }
  sittings.set(sitting.label, sitting);
}

// Contoso 11/03 목록의 차수(standard_names.py와 같은 54개, 같은 순서)
function buildSittings(): Map<string, Sitting> {
  const sittings = new Map<string, Sitting>();
  for (const [field] of STD_FIELDS) {
    const bases = RESULT_FILES.get(field) as readonly string[] | string;
    if (typeof bases === "string") continue;
    for (const base of bases) if (!MERGED_BASES.has(base)) addSitting(sittings, makeSitting(field, base, true));
  }
  return sittings;
}

// 목록 차수에 「코드_N차수」 꼴 차수(N=1~5, 오프라인·온라인)를 더한 전부. 분야 안에서 (차수, 오프라인 먼저) 순서라 목록 차수끼리의 순서는 그대로다
function buildAllSittings(listed: ReadonlyMap<string, Sitting>): Map<string, Sitting> {
  const sittings = new Map<string, Sitting>();
  for (const [field] of STD_FIELDS) {
    const items = [...listed.values()].filter((sitting) => sitting.field === field);
    for (const { field: owner, name, base } of RESULT_NAMES) {
      if (owner === field && name === base && !MERGED_BASES.has(base) && !items.some((sitting) => sitting.base === base)) items.push(makeSitting(field, base, false));
    }
    items.sort((a, b) => a.round - b.round || Number(a.online) - Number(b.online));
    for (const sitting of items) addSitting(sittings, sitting);
  }
  return sittings;
}

function groupByField(sittings: ReadonlyMap<string, Sitting>): Map<string, readonly Sitting[]> {
  const groups = new Map<string, Sitting[]>();
  for (const sitting of sittings.values()) {
    const items = groups.get(sitting.field);
    if (items) items.push(sitting);
    else groups.set(sitting.field, [sitting]);
  }
  return groups;
}

export const SITTINGS: ReadonlyMap<string, Sitting> = buildSittings();
// 변환 · 확인표가 쓰는 차수 전부(목록 차수 + 「코드_N차수」 꼴 차수). SITTINGS의 Sitting과 같은 객체를 쓴다
export const ALL_SITTINGS: ReadonlyMap<string, Sitting> = buildAllSittings(SITTINGS);
// 받는 이름(별칭 · 별도응시 포함) → 그 이름이 들어가는 차수
export const SITTING_OF_BASE: ReadonlyMap<string, Sitting> = (() => {
  const byBase = new Map([...ALL_SITTINGS.values()].map((sitting) => [sitting.base, sitting] as [string, Sitting]));
  const found = new Map<string, Sitting>();
  for (const { name, base } of RESULT_NAMES) found.set(name, byBase.get(MERGED_BASES.get(base) ?? base) as Sitting);
  return found;
})();
// 차수의 결과 파일 이름 → 그 차수에 행을 덧붙이는 결과 파일 이름들(MERGED_BASES를 뒤집은 것)
export const EXTRA_BASES_OF: ReadonlyMap<string, readonly string[]> = (() => {
  const extras = new Map<string, string[]>();
  for (const [extra, into] of MERGED_BASES) extras.set(into, [...(extras.get(into) ?? []), extra]);
  return extras;
})();
export const SITTINGS_OF_FIELD: ReadonlyMap<string, readonly Sitting[]> = groupByField(SITTINGS);
export const ALL_SITTINGS_OF_FIELD: ReadonlyMap<string, readonly Sitting[]> = groupByField(ALL_SITTINGS);
// 결과 파일 이름이 있는 분야(변환 대상). 인사 파일에서 이 분야의 신청자만 변환한다
export const TARGET_FIELDS: readonly string[] = STD_FIELDS.map(([field]) => field).filter((field) => SITTINGS_OF_FIELD.has(field));

// standard_names.py:216 — 회차 키. 분야가 없으면 옛 키 「연도-차수」, 있으면 「연도-차수-분야」(온라인이면 분야 조각 뒤에 _ON).
export function batchKey(year: number | string, roundNumber: number | string, field: string | null = null, online = false): string {
  const key = `${year}-${roundNumber}`;
  if (field === null) return key;
  const slug = KEY_SLUG.get(field);
  if (slug === undefined) throw new Error(`KeyError: ${JSON.stringify(field)}`);
  return `${key}-${slug}${online ? ONLINE_KEY_SLUG : ""}`;
}

// standard_names.py:224
export function sittingBatchKey(sitting: Sitting, year: number | string): string {
  return batchKey(year, sitting.round, sitting.field, sitting.online);
}

// standard_names.py:228 — 회차 키 → (연도, 차수, 분야 조각 또는 null). 형식이 아니면 null.
export function splitBatchKey(key: unknown): [number, number, string | null] | null {
  const found = typeof key === "string" ? BATCH_KEY_PATTERN.exec(key) : null;
  return found ? [Number(found[1]), Number(found[2]), found[3] ?? null] : null;
}

// standard_names.py:234 — --track 값 → 차수(Sitting) 목록. 분야 이름이면 그 분야의 모든 차수, 아니면 차수 이름(label)이나
// 표준 파일 이름(마침표 유무 무관). 대소문자는 가리지 않는다. 찾지 못하면 빈 목록.
export function resolveTrack(text: string): Sitting[] {
  const key = casefold(norm(text));
  for (const [field, items] of ALL_SITTINGS_OF_FIELD) {
    if (casefold(field) === key) return [...items];
  }
  return [...ALL_SITTINGS.values()].filter((sitting) => {
    const base = casefold(sitting.base);
    return key === casefold(sitting.label) || key === base || key === casefold(sitting.base.replace(/\.+$/, ""))
      || RESULT_NAMES.some(({ name, base: owner }) => owner === sitting.base && key === casefold(name));
  });
}

// --- 분류하지 못한 파일의 이유 (앱의 explainUnclassified와 같은 가름) ---

const LETTER_OR_NUMBER = /^[\p{L}\p{N}]$/u;

// unicodedata.category(ch)[0] in "LN"
function isLetterOrNumber(char: string): boolean {
  return char !== "" && LETTER_OR_NUMBER.test(char);
}

function squash(value: string): string {
  let out = "";
  for (const char of norm(value).toLowerCase()) if (isLetterOrNumber(char)) out += char;
  return out;
}

function editDistance(textA: string, textB: string): number {
  const a = Array.from(textA);
  const b = Array.from(textB);
  const row: number[] = [];
  for (let j = 0; j <= b.length; j++) row.push(j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

// 글자 몇 개만 다른 이름(길이의 20% 이내, 최소 1글자). 문항 Word 코드처럼 짧은 이름용.
function nearestNames(target: string, known: readonly string[]): string[] {
  const a = norm(target).toLowerCase();
  let best: number | null = null;
  let found: string[] = [];
  for (const name of known) {
    const b = norm(name).toLowerCase();
    const distance = editDistance(a, b);
    if (distance > Math.max(1, Math.trunc(Math.max(cpLength(a), cpLength(b)) * 0.2))) continue;
    if (best === null || distance < best) {
      best = distance;
      found = [name];
    } else if (distance === best) {
      found.push(name);
    }
  }
  return found;
}

function headOf(base: string): string {
  return norm(base).toLowerCase().split(new RegExp(`[_${PY_WS_CLASS}]`, "u"))[0];
}

// 분야 부분이 같거나, 괄호 안이 같고 앞 단어가 줄임말 관계(Security↔SECU)면 같은 분야로 본다.
function sameHead(a: string, b: string): boolean {
  if (a === b) return true;
  const piecesA = a.split("(");
  const piecesB = b.split("(");
  const wordA = piecesA[0];
  const inA = piecesA.length > 1 ? piecesA[1] : "";
  const wordB = piecesB[0];
  const inB = piecesB.length > 1 ? piecesB[1] : "";
  return inA !== "" && inA === inB && (wordA.startsWith(wordB) || wordB.startsWith(wordA));
}

// 같은 분야의 표준 이름을 글자가 비슷한 순서로. 다른 분야 이름은 돌려주지 않는다.
function sameFieldBases(base: string): string[] {
  const text = norm(base).toLowerCase();
  const head = headOf(base);
  const same = KNOWN_BASES.filter((known) => sameHead(headOf(known), head));
  const keyed = same.map((known) => [known, editDistance(text, norm(known).toLowerCase())] as [string, number]);
  keyed.sort((a, b) => a[1] - b[1]);
  return keyed.map(([known]) => known);
}

// 결과 파일 이름이 아직 없는 분야의 파일이면 (분야, 메모). 이름 앞부분이 분야 이름일 때만.
function pendingFieldOf(base: string): [string, string] | null {
  const text = norm(base).toLowerCase();
  for (const [field, note] of PENDING_FIELDS) {
    const inner = /\((.+)\)$/.exec(field);
    if (inner) {
      if (squash(base).includes(squash(inner[1]))) return [field, note];
      continue;
    }
    const pattern = field.split("/").map((part) => reEscape(part.toLowerCase())).join("[-_/ ]?");
    const found = new RegExp(`^(?:${pattern})`, "u").exec(text);
    if (found) {
      const end = found[0].length;
      const next = end < text.length ? String.fromCodePoint(text.codePointAt(end) as number) : "";
      if (!isLetterOrNumber(next)) return [field, note];
    }
  }
  return null;
}

// standard_names.py:322 — 표준 이름으로 분류하지 못한 이유와 고치는 방법. 이름으로 분야를 짐작해 넣지는 않는다.
export function explainUnclassified(name: string, year: number | string): string {
  const text = stem(name);
  const foundExtension = /\.([^./\\]+)$/.exec(pyStrip(name));
  const extension = foundExtension ? foundExtension[1].toLowerCase() : "";
  let extensionNote = "";
  if (extension !== "xlsx" && extension !== "docx") {
    extensionNote = ` 확장자(${extension ? "." + extension : "없음"})도 .xlsx(결과·인사·매핑)·.docx(문항)가 아닙니다.`;
  }
  if (name.startsWith("~$")) {
    return "Office가 파일을 열어 둘 때 만드는 임시 파일(~$)입니다. 열어 둔 파일을 닫으면 사라지고 변환에는 쓰이지 않습니다.";
  }

  const word = WORD_NAME.exec(text);
  if (word) {
    if (extension !== "docx") return `문항 Word는 .docx만 받습니다(지금 ${extension ? "." + extension : "확장자 없음"}).`;
    const near = nearestNames(word[1], [...WORD_CODES.values()]);
    return `문항 Word 코드 「${word[1]}」는 표준 코드가 아닙니다. 코드는 「문항별_핵심스킬매핑」 시트 이름과 같아야 합니다.${
      near.length ? ` 가장 비슷한 코드: ${near.join(", ")}.` : ""
    }`;
  }
  if (/^CONTOSO_/iu.test(text)) {
    return `문항 Word 파일명은 CONTOSO_<코드>_Set01…처럼 지어야 합니다.${extensionNote}`;
  }

  const lower = text.toLowerCase();
  const looksLikeResult = MONITO_SUFFIXES.some((suffix) => lower.includes(suffix)) || text.includes("기술인증제");
  const head = /^(\p{Nd}{4}) 기술인증제 ([^\n]+)$/u.exec(text);
  if (looksLikeResult && !head) {
    return `파일명이 「${year} 기술인증제 」로 시작하지 않습니다. Contoso 결과 파일은 「${year} 기술인증제 PM_1차수_quiz_and_essay_results」처럼 시작합니다.${extensionNote}`;
  }
  if (head && decimalValue(head[1]) !== Number(year)) {
    return `파일명 앞의 연도(${head[1]})가 이 회차의 연도(${year})와 다릅니다. 이 회차 폴더에는 ${year}년 파일만 둡니다.${extensionNote}`;
  }
  if (head) {
    const rest = head[2];
    const restLower = rest.toLowerCase();
    // Python은 코드포인트 위치로 자른다
    const positions = MONITO_SUFFIXES.map((suffix) => {
      const at = restLower.indexOf(suffix);
      return at < 0 ? -1 : cpLength(restLower.slice(0, at));
    }).filter((position) => position >= 0);
    if (!positions.length) {
      return `파일명 끝이 Monito 결과 파일 형식(${MONITO_SUFFIXES.join(" · ")})이 아닙니다.${extensionNote}`;
    }
    const base = cpSlice(rest, Math.min(...positions));
    const pending = pendingFieldOf(base);
    if (pending) {
      return `「${pending[0]}」 분야는 Contoso 결과 파일명 목록에 「${pending[1]}」로 되어 있어 받을 이름이 없습니다(파일명 미정). ` +
        `이름이 정해져 표준 이름 표(standard_names.py · src/domain/sourceBoard.ts)에 등록되기 전에는 이 파일을 쓰지 않습니다.${extensionNote}`;
    }
    const same = sameFieldBases(base);
    if (same.some((known) => norm(known) === norm(base))) {
      return `분야·차수(「${base}」)는 맞지만 파일명 끝의 대소문자가 Monito 형식(${MONITO_SUFFIXES.join(" · ")})과 다릅니다.${extensionNote}`;
    }
    if (same.length) {
      const caseOnly = same.some((known) => norm(known).toLowerCase() === norm(base).toLowerCase());
      return `「${base}」는 표준 이름과 ${caseOnly ? "대소문자만 " : ""}다릅니다. 같은 분야의 표준 이름(비슷한 순서): ${same.map((known) => `「${known}」`).join(" · ")}. ` +
        `같은 파일이면 표준 이름 그대로(마침표·공백·밑줄 포함) 고쳐 둡니다. 변환기도 앱처럼 이름만 보고 짐작해 넣지 않습니다.${extensionNote}`;
    }
    return `「${base}」는 Contoso 결과 파일명 목록(표준 기술분야명·차수)에 없는 이름입니다.${extensionNote}`;
  }
  return `결과 파일(「${year} 기술인증제 <분야>_<차수>_quiz_and_essay_results」 · _results · _invitation_links · _result_links) · 문항 Word(CONTOSO_<코드>_Set01) · ` +
    `인사기본사항 · 핵심스킬 매핑 어느 파일명 형식에도 맞지 않습니다.${extensionNote}`;
}
