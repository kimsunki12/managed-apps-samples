// 원천 파일 현황판 (02 C15, 2026-10-28 화면 리뷰): SharePoint 회차 폴더에 올라온 파일을 기술분야별로 맞춰 본다
// 올려야 할 Monito 결과 파일: 「기술분야명 표준화 및 결과 파일명 리스트_261026.xlsx」 시트 「표준명별 결과 파일명」
// 문항 Word 코드: 「문항별_핵심스킬매핑_261022_최종.xlsx」 시트 이름 (받은 Word는 CONTOSO_PM_Set01_…, CONTOSO_BA_Set01_…)
import { STD_FIELD_ORDER } from "./fields.ts";
import { headerMatches } from "./headerMatch.ts";
import { isInvitationLinks, LINK_SUFFIXES, MONITO_SUFFIXES, RESULT_NAMES } from "../engine/convert/standardNames.ts";

export type SourceKind = "quiz" | "results" | "links" | "word" | "hr" | "mapping";
export const KIND_LABEL: Record<SourceKind, string> = {
  quiz: "문항별 점수 (quiz_and_essay_results)", results: "최종 점수 (results)", links: "정오답 링크 (invitation_links · result_links)",
  word: "문항 Word", hr: "응시자 인사기본사항", mapping: "문항–핵심스킬 매핑",
};

/** 2026 결과 파일명. Contoso가 2026-11-03에 보낸 Monito 결과 55세트 그대로다(AA는 차수 없음 = 1차수, DS_온라인 = 1차수).
 * 문자열이면 Contoso 목록에 파일명이 없는 분야(지금은 없음) */
export const RESULT_FILES: Record<string, string[] | string> = {
  "SW(WEB)": ["SW(WEB)_1차수", "SW(WEB)_2차수", "SW(WEB)_3차수", "SW(WEB)_4차수", "SW(WEB)_5차수"], "SW(APP)": ["SW(APP)_1차수"],
  "SW(BA)": ["SW(BA)_1차수", "SW(BA)_1차수 온라인", "SW(BA)_2차수", "SW(BA)_2차수_온라인"],
  "PM": ["PM_1차수", "PM_1차수_온라인", "PM_2차수", "PM_2차수_온라인"],
  "ERP(FI)": ["ERP(FI)_1차수", "ERP(FI)_2차수"], "ERP(CO)": ["ERP(CO)_1차수", "ERP(CO)_2차수"],
  "ERP(MM)": ["ERP(MM)_1차수", "ERP(MM)_2차수"], "ERP(SD)": ["ERP(SD)_1차수", "ERP(SD)_2차수", "ERP(SD)_2차수_온라인"],
  "ERP(PP)": ["ERP(PP)_2차수", "ERP(PP)_2차수_온라인"],
  "Security(네트워크/클라우드)": ["SECU(네트워크클라우드)_2차수"], "Security(보안진단/침투테스트)": ["SECU(보안진단침투테스트)_2차수"],
  "Security(PC/서버/내부정보)": ["SECU(PC서버내부정보)_1차수", "SECU(PC서버내부정보)_2차수"],
  "Security(개인정보/컴플라이언스)": ["SECU(개인정보컴플라이언스)_1차수"],
  "QA": ["QA_2차수"], "TA": ["TA_1차수", "TA_2차수", "TA_2차수_온라인"], "AA": ["AA"],
  "DBA(Oracle)": ["DBA(Oracle)_1차수", "DBA(Oracle)_2차수"], "DBA(MSSQL)": ["DBA(MSSQL)_1차수", "DBA(MSSQL)_2차수"], "DA": ["DA_1차수"],
  "AI(언어)": ["AI(언어)_1차수.", "AI(언어)_1차수_온라인"], "AI(비전)": ["AI(비전)_1차수."], "AI(MLOps)": ["AI(MLOps)_1차수."],
  "DS": ["DS_1차수", "DS_온라인"], "DE": ["DE_1차수", "DE_2차수"],
  "Infra": ["Infra_1차수", "Infra_2차수"], "Cloud": ["Cloud_2차수", "Cloud_2차수_온라인", "Cloud_2차수_온라인_별도응시"],
  "N/W": ["NW_1차수", "NW_2차수"],
};
/** 따로 칸을 두되 처리할 때는 다른 결과 파일에 행을 덧붙여 한 차수로 다루는 결과 파일 이름 → 합칠 결과 파일 이름.
 * 가정(Contoso 확인 전): 별도응시 1명을 Cloud 2차수 온라인과 같은 차수로 합친다 (src/engine/convert/standardNames.ts MERGED_BASES와 같다) */
export const MERGED_BASES: Record<string, string> = { "Cloud_2차수_온라인_별도응시": "Cloud_2차수_온라인" };
export const WORD_CODES: Record<string, string> = {
  "SW(WEB)": "SWE(WEB)", "SW(APP)": "SWE(APP)", "SW(BA)": "BA", "PM": "PM",
  "ERP(FI)": "ERP(FI)", "ERP(CO)": "ERP(CO)", "ERP(MM)": "ERP(MM)", "ERP(SD)": "ERP(SD)", "ERP(PP)": "ERP(PP)",
  "Security(네트워크/클라우드)": "SEC(네트워크클라우드)", "Security(보안진단/침투테스트)": "SEC(보안진단침투테스트)",
  "Security(PC/서버/내부정보)": "SEC(PC서버내부정보)", "Security(개인정보/컴플라이언스)": "SEC(개인정보)",
  "QA": "QA", "TA": "TA", "AA": "AA", "DBA(Oracle)": "DBA(Oracle)", "DBA(MSSQL)": "DBA(MSSQL)", "DA": "DA",
  "AI(언어)": "AI(언어)", "AI(비전)": "AI(비전)", "AI(MLOps)": "AI(MLOps)", "DS": "DS", "DE": "DE",
  "Infra": "Infra", "Cloud": "Cloud", "N/W": "N-W",
};
/** 예전 · 다른 표기의 Word 코드 → 표준 분야 (받은 파일에 남아 있을 수 있다).
 * J113: Contoso 12/2 문항파일 15종의 ERP Word 이름은 괄호 없이 「CONTOSO_ERPFI_Set01…」이다 (매핑 시트는 그대로 「ERP(FI)_Set01」) */
export const LEGACY_WORD_CODES: Record<string, string> = {
  "SEC(PC서버)": "Security(PC/서버/내부정보)",
  "ERPFI": "ERP(FI)", "ERPCO": "ERP(CO)", "ERPMM": "ERP(MM)", "ERPSD": "ERP(SD)", "ERPPP": "ERP(PP)",
};
const MONITO_SUFFIX: Record<"quiz" | "results" | "links", string> = {
  quiz: "_quiz_and_essay_results", results: "_results", links: "_result_links",
};
/** 분류에 쓰는 결과 파일 이름 전부(목록 이름 + 「코드_N차수」 꼴), 긴 이름부터 */
const MONITO_CANDIDATES = [...RESULT_NAMES].sort((a, b) => b.name.length - a.name.length);
/** 열 이름 행에 있어야 하는 열. 받은 비식별 파일 기준 (2026-10-20 고객 담당자 메일). 앞 번호 · 공백 · 줄바꿈 · 뒤 설명(「직급(변환)」)은 headerMatches가 맞춘다.
 * 인사 파일의 자격증 가점 두 열은 J98(Contoso 고객 담당자 11-18)부터 필수다. 없으면 변환기도 멈춘다 */
export const REQUIRED_HEADERS: Record<Exclude<SourceKind, "word">, string[]> = {
  quiz: ["이메일", "상태"], results: ["이메일", "시작시간", "총점", "원점수"], links: ["이메일", "URL"],
  hr: ["성명", "직급", "26년 신청 분야", "전자 메일 주소", "자격증 가점 여부", "가점 반영 자격증"], mapping: ["문제제목", "표준핵심스킬"],
};

/** headers는 .xlsx 첫 시트의 열 이름 행(인사 파일은 위쪽 20행 안에서 찾는다), sheets는 시트 이름 전부. 둘 다 파일을 읽었을 때만 있다 */
export interface SourceFileInfo {
  name: string; serverRelativePath?: string; modified?: string; headers?: string[]; sheets?: string[]; readError?: string;
  /** 회차 폴더 아래 분야 폴더에서 읽은 파일이면 그 폴더 이름(`원천/<회차>/<분야>/…`). 회차 폴더 바로 아래 파일은 없다 */
  folder?: string;
}
export interface MatchedFile { file: SourceFileInfo; errors: string[] }
export interface ExpectedSlot { label: string; kind: SourceKind; files: MatchedFile[] }
export type SlotStatus = "완료" | "미업로드" | "오류" | "중복";
export type FieldStatus = "완료" | "일부" | "미업로드" | "오류" | "파일명 미정";
export interface FieldRow { field: string; status: FieldStatus; note?: string; slots: ExpectedSlot[] }
export interface UnclassifiedFile { file: SourceFileInfo; reason: string }
/** unknown은 분류하지 못한 파일 그대로, unclassified는 같은 파일에 이유를 붙인 것. bundle은 앱으로 올린 변환 묶음의 역할별 칸 */
export interface SourceBoard { fields: FieldRow[]; common: ExpectedSlot[]; bundle: BundleSlot[]; unknown: SourceFileInfo[]; unclassified: UnclassifiedFile[]; counts: Record<FieldStatus, number> }

const norm = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
const stem = (name: string) => norm(name).replace(/\.[^.]+$/, "");
/** 앱이 올린 원본은 Office 메타데이터가 바뀌지 않도록 `<원래 이름>.bin`으로 저장된다(uploadRun). 이름·확장자는 .bin을 뗀 원래 이름으로 본다 */
export const stripBin = (name: string) => name.replace(/^(.+\.[^./\\]+)\.bin$/i, "$1");
/** 앱이 실행 폴더에 만드는 파일: 업로드에 붙이는 처리 규칙(src/data/rules.ts RULES_FILE)과 처리가 남기는 결과(normalized.json · diagnostics.json). 원천 파일이 아니라서 현황에서 뺀다 */
const APP_FILES = ["contoso-rules.json", "normalized.json", "diagnostics.json"];

export function headerErrors(kind: SourceKind, file: SourceFileInfo): string[] {
  if (kind === "word") return /\.docx$/i.test(file.name) ? [] : ["Word(.docx) 파일이 아닙니다."];
  if (!/\.xlsx$/i.test(file.name)) return ["Excel(.xlsx) 파일이 아닙니다."];
  if (file.readError) return [file.readError];
  if (!file.headers) return [];
  const missing = REQUIRED_HEADERS[kind].filter(h => !file.headers!.some(actual => headerMatches(actual, h)));
  const errors = missing.length ? [`필수 열 없음: ${missing.join(", ")}`] : [];
  if (kind === "quiz" && !file.headers.some(h => h.startsWith("[점수] -"))) errors.push("「[점수] - 문제 제목」 열이 없습니다.");
  return errors;
}

const folderToken = (value: string) => value.normalize("NFKC").toUpperCase().replace(/[^0-9A-Z가-힣]/g, "");

/** 분야 폴더 이름이 이 표준 분야를 가리키는지. 표준 이름 · Word 코드 · 결과 파일 이름 머리글자(예: SECU(PC서버내부정보))를 대소문자 · 기호 차이 없이 같게 본다 */
export function fieldFolderMatches(field: string, folder: string): boolean {
  const list = RESULT_FILES[field];
  const aliases = [field, WORD_CODES[field], ...(Array.isArray(list) ? list.map(base => base.replace(/_.*$/, "").replace(/\.$/, "")) : [])]
    .filter((alias): alias is string => Boolean(alias));
  const token = folderToken(folder);
  return token !== "" && aliases.some(alias => folderToken(alias) === token);
}

/** 파일명으로 종류·분야를 가린다. Contoso 파일명 뒤에 「_비식별 (1)」 같은 꼬리가 붙어도 앞부분이 같으면 같은 파일로 본다 */
export function classify(name: string, year: number): { kind: SourceKind; field?: string; label?: string } | null {
  const s = stem(name);
  if (/인사기본사항/.test(s)) return { kind: "hr" };
  if (/핵심스킬\s?매핑|문항별_핵심스킬/.test(s)) return { kind: "mapping" };
  const prefix = `${year} 기술인증제 `;
  // 긴 이름부터 맞춰야 「PM_1차수」가 「PM_1차수_온라인」 파일을 가져가지 않는다.
  // 목록 이름에 더해 어느 분야든 「코드_N차수」(N=1~5, 온라인은 「_온라인」·「 온라인」)를 받는다. label은 그 차수의 대표 이름
  for (const kind of ["quiz", "links", "results"] as const) {
    for (const { field, name, base } of MONITO_CANDIDATES) {
      const suffixes = kind === "links" ? LINK_SUFFIXES : [MONITO_SUFFIX[kind]];
      if (suffixes.some(suffix => s.startsWith(norm(`${prefix}${name}${suffix}`)))) return { kind, field, label: base };
    }
  }
  const word = /^CONTOSO_(.+?)_Set\d+/i.exec(s);
  if (word && /\.docx$/i.test(name)) {
    const field = Object.entries(WORD_CODES).find(([, code]) => code.toLowerCase() === word[1].toLowerCase())?.[0]
      ?? Object.entries(LEGACY_WORD_CODES).find(([code]) => code.toLowerCase() === word[1].toLowerCase())?.[1];
    if (field) return { kind: "word", field };
  }
  return null;
}

// 변환 묶음 = 변환기(backend/convert_real_inputs.py)·목업 생성기(backend/generate_mock_inputs.py)가 만들어 앱으로 올리는 원본.
// 역할은 처리 스크립트(process_inputs.py)가 요구하는 것과 같다: Excel 7종(응시자·문항별 성적·인사·신청정보·자격증·바이브·운영 기준표)과
// Word 해설지 1개 이상이 필수이고, 대조 전용 results(09)는 선택이다(있으면 응시자 목록과 맞는지만 본다).
export type BundleKind = "participants" | "responses" | "word" | "hr" | "applications" | "certificates" | "vibe" | "criteria" | "comparison";
export const BUNDLE_ORDER: BundleKind[] = ["participants", "responses", "word", "hr", "applications", "certificates", "vibe", "criteria", "comparison"];
export const BUNDLE_LABEL: Record<BundleKind, string> = {
  participants: "응시자 (01_응시자.xlsx)", responses: "문항별 성적 (02_문항별성적.xlsx)", word: "해설지 Word (03_해설지_….docx · 1개 이상)",
  hr: "GHR 인사 (04_GHR인사.xlsx)", applications: "신청정보·과거성적 (05_신청정보_과거성적.xlsx)", certificates: "GHR 자격증 (06_GHR자격증.xlsx)",
  vibe: "바이브코딩 (07_바이브코딩.xlsx)", criteria: "운영 기준표 (08_운영기준표.xlsx)", comparison: "results 대조 전용 (09_results_대조전용.xlsx)",
};
export const BUNDLE_REQUIRED: Record<BundleKind, boolean> = {
  participants: true, responses: true, word: true, hr: true, applications: true, certificates: true, vibe: true, criteria: true, comparison: false,
};
/** 파일명 앞부분. 변환기·목업 생성기의 이름 그대로이고, 뒤에 _SW_WEB_2차수·_목업전용·(1) 같은 꼬리가 붙어도 된다 */
const BUNDLE_NAME: Record<BundleKind, RegExp> = {
  participants: /^01_응시자/i, responses: /^02_문항별성적/i, word: /^03_해설지/i, hr: /^04_GHR인사/i, applications: /^05_신청정보/i,
  certificates: /^06_GHR자격증/i, vibe: /^07_바이브코딩/i, criteria: /^08_운영기준표/i, comparison: /^09_results_대조전용/i,
};
/** 첫 시트에 있어야 하는 열. 처리 스크립트의 열 검사와 같다 */
const BUNDLE_HEADERS: Record<Exclude<BundleKind, "word" | "criteria">, string[]> = {
  participants: ["이메일", "응시일", "본진단총점"], responses: ["이메일", "문항제목", "획득점수", "정오답"],
  hr: ["이메일", "성명", "부서", "직급"], applications: ["이메일", "직무분야", "신청연도", "회차"],
  certificates: ["이메일", "자격증명"], vibe: ["이메일", "진행상태"], comparison: ["이메일", "본진단총점"],
};
const CRITERIA_SHEETS = ["Settings", "Tracks", "Grades", "RecognizedCertificates", "ExpectedRows"];
const hasAll = (list: string[] | undefined, ...names: string[]) => !!list && names.every(name => list.includes(name));

/** 변환 묶음 Excel은 마지막 시트가 Meta다. 그런 파일의 첫 시트 열 이름(운영 기준표는 시트 이름)으로 역할을 가린다. 열이 더 좁은 쪽을 먼저 본다 */
function bundleByContent({ sheets, headers }: SourceFileInfo): BundleKind | null {
  if (!hasAll(sheets, "Meta") || !headers) return null;
  if (hasAll(sheets, "Settings", "Tracks")) return "criteria";
  if (hasAll(headers, "직무분야", "신청연도", "회차")) return "applications";
  if (hasAll(headers, "문항제목", "획득점수")) return "responses";
  if (hasAll(headers, "응시일", "본진단총점")) return "participants";
  if (hasAll(headers, "본진단총점")) return "comparison";
  if (hasAll(headers, "진행상태")) return "vibe";
  if (hasAll(headers, "자격증명")) return "certificates";
  if (hasAll(headers, "성명", "부서")) return "hr";
  return null;
}

/**
 * 파일 하나의 역할은 하나로 정한다. 열을 읽은 Excel은 열 이름·시트 이름으로 먼저 가리고, 못 가리면 파일명 앞부분(01_응시자 … 09_results_대조전용)으로 가린다.
 * 이름 끝의 .bin은 뗀다. Word는 내용을 읽지 못하니 이름(03_해설지)만 본다
 */
export function classifyBundle(file: SourceFileInfo): BundleKind | null {
  const name = stripBin(file.name);
  const byContent = /\.xlsx$/i.test(name) ? bundleByContent(file) : null;
  if (byContent) return byContent;
  const s = stem(name);
  return BUNDLE_ORDER.find(kind => BUNDLE_NAME[kind].test(s)) ?? null;
}

export function bundleErrors(kind: BundleKind, file: SourceFileInfo): string[] {
  const name = stripBin(file.name);
  if (kind === "word") return /\.docx$/i.test(name) ? [] : ["Word(.docx) 파일이 아닙니다."];
  if (!/\.xlsx$/i.test(name)) return ["Excel(.xlsx) 파일이 아닙니다."];
  if (file.readError) return [file.readError];
  if (!file.headers || !file.sheets) return [];
  const errors: string[] = [];
  if (!file.sheets.includes("Meta")) errors.push("Meta 시트가 없습니다.");
  const missing = kind === "criteria" ? CRITERIA_SHEETS.filter(sheet => !file.sheets!.includes(sheet)) : BUNDLE_HEADERS[kind].filter(header => !file.headers!.includes(header));
  if (missing.length) errors.push(`${kind === "criteria" ? "필수 시트" : "필수 열"} 없음: ${missing.join(", ")}`);
  return errors;
}

export interface BundleSlot { kind: BundleKind; label: string; required: boolean; files: MatchedFile[] }
/** 없음은 선택 파일이 없는 것으로, 문제가 아니다 */
export type BundleStatus = SlotStatus | "없음";
export function bundleStatus(slot: BundleSlot): BundleStatus {
  if (!slot.files.length) return slot.required ? "미업로드" : "없음";
  if (slot.files.some(f => f.errors.length)) return "오류";
  // Word는 해설지가 직무분야마다 하나씩이라 여럿이어도 된다. Excel은 같은 역할이 둘이면 처리 스크립트가 DUPLICATE_SOURCE로 멈춘다
  if (slot.kind !== "word" && slot.files.length > 1) return "중복";
  return "완료";
}
export interface BundleSummary { requiredTotal: number; requiredDone: number; missing: string[]; found: number; ready: boolean }
export function bundleSummary(slots: BundleSlot[]): BundleSummary {
  const required = slots.filter(slot => slot.required);
  const done = required.filter(slot => bundleStatus(slot) === "완료");
  return {
    requiredTotal: required.length, requiredDone: done.length, ready: done.length === required.length,
    missing: required.filter(slot => bundleStatus(slot) === "미업로드").map(slot => slot.label),
    found: slots.reduce((count, slot) => count + slot.files.length, 0),
  };
}

const KNOWN_BASES = Object.values(RESULT_FILES).flatMap(list => Array.isArray(list) ? list : []);
const PENDING_FIELDS = Object.entries(RESULT_FILES).flatMap(([field, list]) => typeof list === "string" ? [{ field, note: list }] : []);
const squash = (value: string) => norm(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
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

/** 글자 몇 개만 다른 이름(길이의 20% 이내, 최소 1글자). 문항 Word 코드처럼 짧은 이름용 */
function nearestNames(target: string, known: string[]): string[] {
  const a = norm(target).toLowerCase();
  let best = Infinity;
  let found: string[] = [];
  for (const name of known) {
    const b = norm(name).toLowerCase();
    const distance = editDistance(a, b);
    if (distance > Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.2))) continue;
    if (distance < best) { best = distance; found = [name]; } else if (distance === best) found.push(name);
  }
  return found;
}

/** 분야 부분(첫 「_」·공백 앞). 괄호 안이 같고 앞 단어가 줄임말 관계면(Security↔SECU) 같은 분야로 본다. 다른 분야 이름은 절대 돌려주지 않는다 */
const headOf = (base: string) => norm(base).toLowerCase().split(/[_\s]/)[0];
function sameHead(a: string, b: string): boolean {
  if (a === b) return true;
  const [wordA, inA = ""] = a.split("(");
  const [wordB, inB = ""] = b.split("(");
  return !!inA && inA === inB && (wordA.startsWith(wordB) || wordB.startsWith(wordA));
}
/** 같은 분야의 표준 이름을 글자가 비슷한 순서로 */
function sameFieldBases(base: string): string[] {
  const text = norm(base).toLowerCase();
  const head = headOf(base);
  return KNOWN_BASES.filter(known => sameHead(headOf(known), head))
    .sort((a, b) => editDistance(text, norm(a).toLowerCase()) - editDistance(text, norm(b).toLowerCase()));
}

/** 파일명이 비어 있거나 미확보인 분야의 파일이면 그 분야를 돌려준다. 이름 앞부분이 분야 이름일 때만 */
function pendingFieldOf(base: string) {
  const text = norm(base).toLowerCase();
  return PENDING_FIELDS.find(({ field }) => {
    const inner = /\((.+)\)$/.exec(field)?.[1];
    if (inner) return squash(base).includes(squash(inner));
    const pattern = field.split("/").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[-_/ ]?");
    return new RegExp(`^${pattern.toLowerCase()}(?![\\p{L}\\p{N}])`, "u").test(text);
  });
}

/**
 * 분류하지 못한 이유. 이름으로 분야를 짐작해 넣지는 않고, 왜 안 맞는지와 같은 분야의 표준 이름만 알려 준다.
 * 마침표·공백/밑줄·SECU 약어처럼 Contoso 표기와 글자가 다르면 여기에 걸린다
 */
export function explainUnclassified(name: string, year: number): string {
  const s = stem(name);
  const ext = /\.([^./\\]+)$/.exec(name.trim())?.[1]?.toLowerCase() ?? "";
  const extNote = ext !== "xlsx" && ext !== "docx" ? ` 확장자(${ext ? `.${ext}` : "없음"})도 .xlsx(결과·인사·매핑)·.docx(문항)가 아닙니다.` : "";
  if (name.startsWith("~$")) return "Office가 파일을 열어 둘 때 만드는 임시 파일(~$)입니다. 열어 둔 파일을 닫으면 사라지고 처리에는 쓰이지 않습니다.";

  const word = /^CONTOSO_(.+?)_Set\d+/i.exec(s);
  if (word) {
    if (ext !== "docx") return `문항 Word는 .docx만 받습니다(지금 ${ext ? `.${ext}` : "확장자 없음"}).`;
    const near = nearestNames(word[1], Object.values(WORD_CODES));
    return `문항 Word 코드 「${word[1]}」를 앱이 모릅니다. 코드는 「문항별_핵심스킬매핑」 시트 이름과 같아야 합니다.${near.length ? ` 가장 비슷한 코드: ${near.join(", ")}.` : ""}`;
  }
  if (/^CONTOSO_/i.test(s)) return `문항 Word 파일명은 CONTOSO_<코드>_Set01…처럼 지어야 합니다.${extNote}`;

  const lower = s.toLowerCase();
  const looksLikeResult = MONITO_SUFFIXES.some(x => lower.includes(x)) || /기술인증제/.test(s);
  const head = /^(\d{4}) 기술인증제 (.+)$/.exec(s);
  if (looksLikeResult && !head) return `파일명이 「${year} 기술인증제 」로 시작하지 않습니다. Contoso 결과 파일은 「${year} 기술인증제 PM_1차수_quiz_and_essay_results」처럼 시작합니다.${extNote}`;
  if (head && Number(head[1]) !== year) return `파일명 앞의 연도(${head[1]})가 이 회차의 연도(${year})와 다릅니다. 이 회차 폴더에는 ${year}년 파일만 올립니다.${extNote}`;
  if (head) {
    const rest = head[2];
    const at = Math.min(...MONITO_SUFFIXES.map(x => rest.toLowerCase().indexOf(x)).filter(i => i >= 0));
    if (!Number.isFinite(at)) return `파일명 끝이 Monito 결과 파일 형식(${MONITO_SUFFIXES.join(" · ")})이 아닙니다.${extNote}`;
    const base = rest.slice(0, at);
    const pending = pendingFieldOf(base);
    if (pending) return `「${pending.field}」 분야는 Contoso 결과 파일명 목록에 「${pending.note}」로 되어 있어 앱이 받을 이름이 없습니다(파일명 미정). 이름이 정해져 앱에 등록되기 전에는 이 파일이 분류되지 않습니다.${extNote}`;
    const same = sameFieldBases(base);
    if (same.some(n => norm(n) === norm(base))) return `분야·차수(「${base}」)는 맞지만 파일명 끝의 대소문자가 Monito 형식(${MONITO_SUFFIXES.join(" · ")})과 다릅니다.${extNote}`;
    if (same.length) {
      const caseOnly = same.some(n => norm(n).toLowerCase() === norm(base).toLowerCase());
      return `「${base}」는 표준 이름과 ${caseOnly ? "대소문자만 " : ""}다릅니다. 같은 분야의 표준 이름(비슷한 순서): ${same.map(n => `「${n}」`).join(" · ")}. 같은 파일이면 표준 이름 그대로(마침표·공백·밑줄 포함) 고쳐 올립니다. 앱은 이름만 보고 짐작해 넣지 않습니다.${extNote}`;
    }
    return `「${base}」는 Contoso 결과 파일명 목록(표준 기술분야명·차수)에 없는 이름입니다.${extNote}`;
  }
  return `변환 묶음 파일(01_응시자 … 09_results_대조전용) · 결과 파일(「${year} 기술인증제 <분야>_<차수>_quiz_and_essay_results」 · _results · _invitation_links · _result_links) · 문항 Word(CONTOSO_<코드>_Set01) · 인사기본사항 · 핵심스킬 매핑 어느 파일명 형식에도 맞지 않습니다.${extNote}`;
}

/** 칸에서 실제로 쓰는 파일. J110: 링크 칸에 invitation_links와 result_links가 함께 있으면 invitation_links만 쓴다(변환기 preferInvitationLinks와 같다) */
export function usedFiles(slot: ExpectedSlot): MatchedFile[] {
  if (slot.kind !== "links") return slot.files;
  const invitation = slot.files.filter(f => isInvitationLinks(f.file.name));
  return invitation.length ? invitation : slot.files;
}

/** 같은 칸의 invitation_links 때문에 쓰지 않는 result_links 파일 */
export function supersededFiles(slot: ExpectedSlot): MatchedFile[] {
  const used = usedFiles(slot);
  return slot.files.filter(f => !used.includes(f));
}

export function slotStatus(slot: ExpectedSlot): SlotStatus {
  const files = usedFiles(slot);
  if (!files.length) return "미업로드";
  if (files.some(f => f.errors.length)) return "오류";
  // Word는 세트가 여럿일 수 있다(BA_Set01·Set02). 나머지는 한 칸에 파일 하나
  if (slot.kind !== "word" && files.length > 1) return "중복";
  return "완료";
}

export function buildSourceBoard(listed: SourceFileInfo[], year: number): SourceBoard {
  const fields: FieldRow[] = STD_FIELD_ORDER.map(field => {
    const list = RESULT_FILES[field];
    const slots: ExpectedSlot[] = Array.isArray(list)
      ? list.flatMap(base => (["quiz", "results", "links"] as const).map(kind => ({ label: `${base} · ${KIND_LABEL[kind]}`, kind, files: [] })))
      : [];
    if (WORD_CODES[field]) slots.push({ label: `CONTOSO_${WORD_CODES[field]}_Set…docx · ${KIND_LABEL.word}`, kind: "word", files: [] });
    return { field, status: "미업로드", note: typeof list === "string" ? list : undefined, slots };
  });
  const common: ExpectedSlot[] = [
    { label: KIND_LABEL.hr, kind: "hr", files: [] }, { label: KIND_LABEL.mapping, kind: "mapping", files: [] },
  ];
  const bundle: BundleSlot[] = BUNDLE_ORDER.map(kind => ({ kind, label: BUNDLE_LABEL[kind], required: BUNDLE_REQUIRED[kind], files: [] }));
  const unknown: SourceFileInfo[] = [];
  const unclassified: UnclassifiedFile[] = [];
  const reject = (file: SourceFileInfo, reason = explainUnclassified(file.name, year)) => { unknown.push(file); unclassified.push({ file, reason }); };
  const files = listed.map(file => ({ ...file, name: stripBin(file.name) })).filter(file => !APP_FILES.includes(file.name.toLowerCase()));
  for (const file of files) {
    const bundleKind = classifyBundle(file);
    if (bundleKind) { bundle.find(slot => slot.kind === bundleKind)!.files.push({ file, errors: bundleErrors(bundleKind, file) }); continue; }
    const hit = classify(file.name, year);
    if (!hit) { reject(file); continue; }
    const matched = { file, errors: headerErrors(hit.kind, file) };
    if (!hit.field) { common.find(s => s.kind === hit.kind)!.files.push(matched); continue; }
    const row = fields.find(f => f.field === hit.field)!;
    if (hit.kind !== "word" && !row.slots.some(s => s.label.startsWith(`${hit.label} · `))) {
      // 목록 밖 차수(「코드_N차수」)는 파일이 올라왔을 때만 칸 3개를 만든다(문항 Word 칸 앞)
      const at = row.slots.findIndex(s => s.kind === "word");
      const added = (["quiz", "results", "links"] as const).map(kind => ({ label: `${hit.label} · ${KIND_LABEL[kind]}`, kind, files: [] as MatchedFile[] }));
      row.slots.splice(at < 0 ? row.slots.length : at, 0, ...added);
    }
    const slot = row.slots.find(s => s.kind === hit.kind && (hit.kind === "word" || s.label.startsWith(`${hit.label} · `)));
    if (slot) slot.files.push(matched); else reject(file, "분야는 알아봤지만 들어갈 칸이 없습니다(앱 안의 이름 목록과 칸 정의가 어긋남). 개발 담당에게 알려 주세요.");
  }
  const counts: Record<FieldStatus, number> = { 완료: 0, 일부: 0, 미업로드: 0, 오류: 0, "파일명 미정": 0 };
  for (const row of fields) {
    const statuses = row.slots.map(slotStatus);
    const monito = row.slots.filter(s => s.kind !== "word");
    row.status = statuses.some(s => s === "오류" || s === "중복") ? "오류"
      : !monito.length ? "파일명 미정"
        : statuses.every(s => s === "완료") ? "완료"
          : statuses.some(s => s === "완료") ? "일부" : "미업로드";
    counts[row.status]++;
  }
  return { fields, common, bundle, unknown, unclassified, counts };
}
