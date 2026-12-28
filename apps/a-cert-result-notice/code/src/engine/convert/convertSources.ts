// convert_sources.py 의 TypeScript 포팅: 원본 Excel/Word(Monito 결과, 워드 문항, HR 엑셀 등)를 채점 입력 폴더(inputs/)와 source-manifest 로 바꾼다.
// 순수 JS(eval · Function · WASM · Worker · 네트워크 없음). 실패는 한글 사유와 코드를 가진 ConvertSourcesError 로 던진다.
// 전송 묶음 복원(restore_bundle/restore_raw)은 도구 출력 파일 전용이라 옮기지 않는다 — 앱은 원본 바이트를 직접 넘긴다.
import { ConvertSourcesError, InputError, require } from "./errors.ts";
import { casefold, cmpPy } from "./pyvalue.ts";
import { jsonDumps } from "./pyjson.ts";
import { sha256Hex } from "./sha256.ts";
import { RunLog, state, suffixOf, type OutputTree, type SourceFile } from "./types.ts";
import { RULES_FILE, verifySourceManifest } from "./processInputs.ts";
import * as std from "./standardNames.ts";
import { defaultArgs, runConverterJob } from "./crRun.ts";
import { CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN } from "./crConstants.ts";
import { compactName, matchesPattern } from "./crSources.ts";
import { mainPlanJob } from "./intakePlan.ts";
import { progress, runAsync, runSync, serialized, type Job, type YieldOptions } from "./yielding.ts";

// 변환 결과 한 파일의 한도. 02_문항별성적은 응시자 1명당 약 330바이트로 늘어 약 1.5만 명이면 5MB에 닿으므로,
// 채점 엔진이 받는 원본 한도(processInputs SOURCE_FILE_TOO_LARGE, 10,000,000 바이트 미만)와 맞춘다 (J97)
export const MAX_FILE_BYTES = 10_000_000; // convert_sources.py:29
export const KEY_PATTERN = /^[0-9]{4}-[1-5]-[A-Z0-9]+(?:_[A-Z0-9]+)*$/; // :32 (re.fullmatch)
// :33 (re.fullmatch + IGNORECASE)
export const RAW_NAME = /^(?:[^\\/:*?"<>|\x00-\x1f]{1,180}\.(?:xlsx|docx)|contoso-rules\.json)$/i;
export const YEAR_IN_NAME = /^([0-9]{4}) 기술인증제 /; // :36 — 이름을 NFKC로 바꾼 뒤 쓰므로 전각 숫자도 잡힌다
const CRITERIA_MARK = "기술인증제 및 기준 정보 통합파일";
// convert_sources.py has_criteria — 원본에 기준 정보 통합파일이 있는지. 띄어쓰기는 보지 않는다(변환기 matchesPattern과 같다 · J113)
const hasCriteria = (names: readonly string[]) => names.some((name) => compactName(name).includes(compactName(CRITERIA_MARK)));
// convert_sources.py has_core_skills — 원본에 핵심스킬 정의 파일이 있는지. 변환기가 정의 파일을 찾는 규칙 그대로다(띄어쓰기 무시 · 「매핑」과 옛 정의 파일 제외 · J113)
const hasCoreSkills = (names: readonly string[]) => names.some((name) => matchesPattern(name, CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE));

export interface ConvertOptions {
  /** 실행 요청의 기준표 버전(필수) */
  criteriaVersion: string;
  /** 회차 키(교차 확인용). 없으면 원본에서 알아낸다 */
  batchKey?: string | null;
  /** 회차에 적힌 시험일 YYYY-MM-DD. 주면 원본의 시험일과 같아야 한다 */
  expectedExamDate?: string | null;
  /** 원본에 「기준 정보 통합파일」이 없을 때 쓰는 묶음 안 사본 */
  criteriaFallback?: SourceFile | null;
  /** 원본에 「핵심스킬 정의」가 없을 때 쓰는 묶음 안 사본 */
  coreFallback?: SourceFile | null;
}

export interface ManifestEntry { fileName: string; sha256: string; size: number }

export interface ConvertResult {
  /** 채점 입력 폴더(inputs/)의 파일: 이름 → 바이트. contoso-rules.json 도 원본 그대로 들어 있다 */
  inputs: Map<string, Uint8Array>;
  /** source-manifest.json 내용 */
  sourceManifest: ManifestEntry[];
  /** source-manifest.json 파일 글자(json.dumps(ensure_ascii=False, indent=2)와 같다) */
  sourceManifestJson: string;
  /** convert_sources.main 이 마지막에 출력하는 JSON 과 같은 보고 */
  report: {
    status: "converted";
    batchKey: string;
    keyDerived: boolean;
    examDate: string;
    participants: number;
    rawFiles: string[];
    files: ManifestEntry[];
    criteriaFromBundle: boolean;
    coreSkillsFromBundle: boolean;
  };
  /** 확인표(intake-plan-v1) 중 이 회차의 줄과 변환 요약(변환요약.json) */
  row: PlanRow;
  summary: ConvertSummary;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type PlanRow = Record<string, any>;
export type ConvertSummary = Record<string, any>;

const decoder = new TextDecoder("utf-8");

// :39 detect_year
export function detectYear(names: Iterable<string>): number {
  const years = new Set<number>();
  for (const name of names) {
    const found = YEAR_IN_NAME.exec(name.normalize("NFKC"));
    if (found) years.add(Number(found[1]));
  }
  require(years.size > 0, "YEAR_NOT_FOUND",
    "파일 이름 맨 앞의 「2026 기술인증제 …」에서 연도를 찾지 못했습니다. Monito 결과 파일 이름을 확인해 주세요.");
  require(years.size === 1, "YEAR_AMBIGUOUS",
    `서로 다른 연도의 파일이 섞여 있습니다: ${[...years].sort((a, b) => a - b).join(", ")}. 연도별로 나눠 올려 주세요.`);
  return [...years][0];
}

// :71 expected_raw 의 이름 검사 부분(파일 크기·해시는 앱이 이미 바이트를 가지고 있으므로 대조하지 않는다)
export function checkRawFiles(files: readonly SourceFile[]): void {
  require(files.length > 0, "RAW_FILE_SET_MISMATCH", "원본 파일 목록이 필요합니다.");
  const seen = new Set<string>();
  for (const file of files) {
    const name = file.name;
    require(RAW_NAME.test(name) && name !== "." && name !== "..", "INVALID_RAW_MANIFEST",
      "원본 이름이 올바르지 않습니다(xlsx · docx, 규칙 파일만 허용).");
    require(file.bytes.length > 0, "RAW_FILE_TOO_LARGE", `${name}: 원본 크기가 올바르지 않습니다.`);
    const key = casefold(name.normalize("NFC"));
    require(!seen.has(key), "RAW_FILE_DUPLICATE", `${name}: 같은 이름이 둘 이상입니다.`);
    seen.add(key);
  }
}

// :163 run_quiet — 변환기가 stdout/stderr 에 쓴 글자를 한 로그로 모은다. 종료 코드는 0/1
function* runQuiet(main: (log: RunLog) => Job<number>): Job<{ code: number; log: string }> {
  const log = new RunLog();
  const code = yield* main(log);
  return { code: code === 0 ? 0 : 1, log: log.text };
}

// 파이썬의 str.strip()[-900:]
const tail900 = (log: string): string => {
  const chars = Array.from(log.trim());
  return chars.slice(Math.max(0, chars.length - 900)).join("");
};

/** 실패 사유(RunError·검증 로그)에 싣는 변환기 기록의 최대 글자 수. 앞 문장을 붙여도 recordFailure 한도(2000자) 안에 든다 */
export const FAILURE_LOG_LIMIT = 1800;
const FAILURE_LINE_LIMIT = 600;
// [원인] 줄(J92)은 JSON이라 중간에서 자르면 화면이 읽지 못한다. 이 길이를 넘으면 싣지 않는다(화면은 「원인 파일을 특정하지 못했습니다」)
const CAUSE_LINE_LIMIT = 1200;
const LOG_TAG_LINE = /^\[(?:실패|원인|가정|안내|경고|완료|요약)\]/;

const clipChars = (text: string, limit: number): string => {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit - 1).join("").trimEnd() + "…";
};

/** 변환기 기록을 실패 사유용으로 줄인다. Python 정본(tail900)은 끝 900자만 남겨 앞쪽 [가정]·[안내] 줄이 길면
 *  [실패] 줄이 뒤에서 잘렸다. 여기서는 [실패] 줄과 그 뒤 [원인] 줄을 먼저 모두 싣고([실패]는 줄마다 600자, 자르면 「…」), 남는 자리에 나머지 줄을
 *  끝에서부터 줄 단위로 싣는다. [실패] 줄이 없으면 예전처럼 끝 900자를 쓴다 */
export function failureFirstLog(log: string, limit = FAILURE_LOG_LIMIT): string {
  const entries: { failure: boolean; text: string }[] = [];
  for (const line of log.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (LOG_TAG_LINE.test(line) || !entries.length) entries.push({ failure: /^\[(?:실패|원인)\]/.test(line), text: line });
    else entries[entries.length - 1].text += `\n${line}`;
  }
  const failures = entries.filter(entry => entry.failure);
  if (!failures.some(entry => entry.text.startsWith("[실패]"))) return tail900(log);
  const kept = failures.flatMap(entry => !entry.text.startsWith("[원인]") ? [clipChars(entry.text, FAILURE_LINE_LIMIT)]
    : Array.from(entry.text).length <= CAUSE_LINE_LIMIT ? [entry.text] : []);
  const head = clipChars(kept.join("\n"), limit);
  let room = limit - Array.from(head).length;
  const context: string[] = [];
  for (const entry of entries.filter(item => !item.failure).reverse()) {
    const size = Array.from(entry.text).length + 1;
    if (size > room) break;
    context.unshift(entry.text);
    room -= size;
  }
  return [head, ...context].join("\n");
}

// :221 batch_field
export function batchField(files: readonly SourceFile[], batchKey: string | null | undefined): string | null {
  const parts = batchKey ? std.splitBatchKey(batchKey) : null;
  if (!parts || !parts[2]) return null;
  const piece = parts[2] as string;
  const bySlug = new Map<string, string>();
  for (const [field, slug] of std.KEY_SLUG) if (std.SITTINGS_OF_FIELD.has(field)) bySlug.set(slug as string, field);
  let field = bySlug.get(piece);
  if (field === undefined && piece.endsWith(std.ONLINE_KEY_SLUG)) field = bySlug.get(piece.slice(0, piece.length - std.ONLINE_KEY_SLUG.length));
  if (field === undefined) return null;
  for (const file of files) {
    const found = suffixOf(file).toLowerCase() === ".xlsx" && !file.name.startsWith("~$") ? std.classifyMonito(file.name, state.year) : null;
    if (found && found[1] === field) return field;
  }
  return null;
}

interface ConvertedYear { row: PlanRow; slug: string; summary: ConvertSummary; output: OutputTree }

// :237 convert_year
function* convertYear(files: readonly SourceFile[], batchKey: string | null | undefined, criteriaVersion: string,
                      criteriaFallback: SourceFile | null, expectedExamDate: string | null | undefined,
                      coreFallback: SourceFile | null): Job<ConvertedYear> {
  let criteriaFile: SourceFile | null = null;
  let coreFile: SourceFile | null = null;
  // 맥에서 올린 원본은 이름이 NFD(자모 분리)라 NFC로 모아 찾는다(compactName · matchesPattern)
  const names = files.map((file) => file.name);
  if (criteriaFallback && !hasCriteria(names)) criteriaFile = criteriaFallback;
  // 실제 PM 원본은 핵심스킬 정의표가 없으면 문항의 핵심스킬을 정하지 못한다. 원본에 없을 때만 묶음 안 사본을 쓴다
  if (coreFallback && !hasCoreSkills(names)) coreFile = coreFallback;
  // 회차 키에 분야가 있으면 그 분야만 변환하고 확인한다. 결과 파일은 전체를 변환했을 때와 바이트까지 같다
  const field = batchField(files, batchKey);

  const output: OutputTree = new Map();
  const args = defaultArgs();
  args.keyedBatches = true;
  // 엄격 신청 규칙(strictApplication)은 쓰지 않는다: 신청여부가 O가 아니어도 Monito 응시를 마친 사람은 응시자다 (11/9 요청서 · J76)
  args.criteriaVersion = criteriaVersion;
  if (field) args.track = [field];
  if (criteriaFile) args.criteriaFile = criteriaFile;
  if (coreFile) args.coreSkillsFile = coreFile;
  let result = yield* runQuiet((log) => runConverterJob(args, log, files, output));
  require(result.code === 0, "CONVERSION_FAILED", `변환기가 실패했습니다. ${failureFirstLog(result.log)}`);

  const planArgs = { field: field ? [field] : null, criteriaFile, coreSkillsFile: coreFile };
  let plan: Record<string, any> = {};
  yield progress("plan", "확인표 만드는 중", 0, 1);
  result = yield* runQuiet(function* (log) { plan = (yield* mainPlanJob(planArgs, log, files)) as Record<string, any>; return 0; });
  require(result.code === 0, "PLAN_FAILED", `확인표를 만들지 못했습니다. ${failureFirstLog(result.log)}`);
  const summaryBytes = output.get("변환요약.json");
  const summary: ConvertSummary = JSON.parse(decoder.decode(summaryBytes));

  // 확인표에는 인사 파일에 신청자만 있는 분야 · 차수의 빨간 줄도 들어 있다. 회차를 알아낼 때는 Monito 결과 파일이 하나라도 있는 줄만 본다
  const knownOf = (rows: PlanRow[]): string[] =>
    rows.filter((item) => !std.MONITO_KINDS.every((kind: string) => (item.missing as string[]).includes(kind))).map((item) => item.key as string);
  let known = knownOf(plan.sittings);
  if (batchKey === null || batchKey === undefined) {
    require(known.length === 1, "KEY_AMBIGUOUS",
      `원본에서 회차가 하나로 정해지지 않습니다: ${known.join(", ") || "없음"}. 분야별로 나눠 올려 주세요.`);
    batchKey = known[0];
    require(KEY_PATTERN.test(batchKey), "INVALID_BATCH", `원본에서 알아낸 회차 키 「${batchKey}」의 형식이 올바르지 않습니다.`);
  }
  const key = batchKey as string;
  const row = (plan.sittings as PlanRow[]).find((item) => item.key === key);
  if (row === undefined && field) {
    // 분야 하나만 확인했으므로, 알아본 회차 목록은 오류 문구를 위해서만 전체 확인표로 다시 만든다
    const fullArgs = { field: null, criteriaFile, coreSkillsFile: coreFile };
    let full: Record<string, any> = {};
    result = yield* runQuiet(function* (log) { full = (yield* mainPlanJob(fullArgs, log, files)) as Record<string, any>; return 0; });
    require(result.code === 0, "PLAN_FAILED", `확인표를 만들지 못했습니다. ${failureFirstLog(result.log)}`);
    known = knownOf(full.sittings);
  }
  require(row !== undefined, "BATCH_KEY_NOT_FOUND",
    `원본에서 요청한 회차 「${key}」를 알아보지 못했습니다. 원본에서 알아본 회차: ${known.join(", ") || "없음"}`);
  const found = row as PlanRow;
  require(plan.criteriaVersion === criteriaVersion, "CRITERIA_VERSION_MISMATCH", "원본 확인표의 기준표 버전이 실행 요청과 다릅니다.");
  require(found.ready && !(found.issues as unknown[]).length && !(found.missing as unknown[]).length, "PLAN_NOT_READY",
    `원본이 처리 준비 상태가 아닙니다. 빠진 파일: ${(found.missing as string[]).join(", ") || "없음"}; `
    + `문제: ${(found.issues as unknown[]).map(String).join(" / ") || "없음"}`);
  const dates = Object.keys(found.examDates as Record<string, number>);
  require(dates.length === 1 && dates[0] === found.examDate, "EXAM_DATE_AMBIGUOUS",
    `시험일이 하나로 정해지지 않습니다: ${dates.join(", ") || "없음"}`);
  require((found.examDate as string).slice(0, 4) === key.slice(0, 4), "EXAM_DATE_YEAR_MISMATCH", "시험일의 연도가 회차 키의 연도와 다릅니다.");
  if (expectedExamDate) {
    require(found.examDate === expectedExamDate, "EXAM_DATE_MISMATCH",
      `원본의 시험일(${found.examDate})이 회차의 시험일(${expectedExamDate})과 다릅니다.`);
  }
  require(found.participants && found.participants > 0, "NO_PARTICIPANTS", "응시자가 없습니다.");
  const sitting = (summary.sittings as ConvertSummary[]).find((item) => item.field === found.field && item.round === found.round
    && Boolean(item.online) === Boolean(found.online));
  require(sitting !== undefined, "CONVERTED_OUTPUT_MISSING", "변환 결과에서 해당 회차를 찾지 못했습니다.");
  return { row: found, slug: (sitting as ConvertSummary).slug as string, summary, output };
}

// :253 convert
function* convertAll(files: readonly SourceFile[], batchKey: string | null | undefined, criteriaVersion: string,
                     criteriaFallback: SourceFile | null, expectedExamDate: string | null | undefined,
                     coreFallback: SourceFile | null): Job<ConvertedYear> {
  const year = detectYear(files.map((file) => file.name));
  require(batchKey === null || batchKey === undefined || Number(batchKey.slice(0, 4)) === year, "BATCH_KEY_YEAR_MISMATCH",
    `회차 「${batchKey}」의 연도와 파일 이름의 연도(${year})가 다릅니다.`);
  const previousYear = state.year;
  // 변환기 · 확인표는 이 연도의 표준 이름만 알아본다(기본 2026). 비동기로 돌 때는 양보하는 동안에도 이 값이 유지되며, 끝나거나 실패하면 되돌린다
  state.year = year;
  try {
    return yield* convertYear(files, batchKey, criteriaVersion, criteriaFallback, expectedExamDate, coreFallback);
  } finally {
    state.year = previousYear;
  }
}

// :283 build_inputs — 변환 결과 폴더(slug/…)의 파일을 이름순으로 모은다. 요청 때 고정한 운영 규칙(contoso-rules.json)은 변환하지 않고 그대로 끝에 붙인다
function* buildInputs(output: OutputTree, slug: string, rules: SourceFile | null): Job<{ manifest: ManifestEntry[]; inputs: Map<string, Uint8Array> }> {
  const entries: [string, Uint8Array][] = [];
  const prefix = `${slug}/`;
  for (const [key, bytes] of output) {
    if (key.startsWith(prefix) && !key.slice(prefix.length).includes("/")) entries.push([key.slice(prefix.length), bytes]);
  }
  entries.sort((a, b) => cmpPy(a[0], b[0]));
  if (rules !== null) entries.push([rules.name, rules.bytes]);
  const manifest: ManifestEntry[] = [];
  const inputs = new Map<string, Uint8Array>();
  for (const [name, data] of entries) {
    yield progress("manifest", "파일 지문 만드는 중", manifest.length, entries.length);
    require(data.length > 0 && data.length < MAX_FILE_BYTES, "CONVERTED_FILE_TOO_LARGE",
      `${name}: 변환 결과가 ${MAX_FILE_BYTES.toLocaleString("en-US")} 바이트 미만이어야 합니다 (${data.length.toLocaleString("en-US")}).`);
    inputs.set(name, data);
    manifest.push({ fileName: name, sha256: sha256Hex(data), size: data.length });
  }
  require(manifest.length > 0, "CONVERTED_OUTPUT_EMPTY", "변환 결과 파일이 없습니다.");
  return { manifest, inputs };
}

// :322 main 의 본체. 생성기(Job)로 쓰여 있어 동기로(runSync) 돌리면 한 번에 끝까지, 비동기로(runAsync) 돌리면 양보하며 돈다.
// 연도 전역(state.year)을 바꾸는 동안 다른 변환이 끼어들지 못하게 convertSourcesAsync 는 한 번에 하나씩만 돈다
function* convertSourcesJob(files: readonly SourceFile[], options: ConvertOptions): Job<ConvertResult> {
  try {
    require(options.batchKey === null || options.batchKey === undefined || KEY_PATTERN.test(options.batchKey), "INVALID_BATCH",
      "회차 키는 YYYY-N-분야(예: 2026-1-PM) 형식이어야 합니다.");
    checkRawFiles(files);
    const names = files.map((file) => file.name).sort(cmpPy);
    const { row, slug, summary, output } = yield* convertAll(files, options.batchKey ?? null, options.criteriaVersion,
      options.criteriaFallback ?? null, options.expectedExamDate, options.coreFallback ?? null);
    const rules = files.find((file) => file.name === RULES_FILE) ?? null;
    const { manifest, inputs } = yield* buildInputs(output, slug, rules);
    const sourceManifestJson = jsonDumps(manifest, { indent: 2 });
    yield progress("manifest", "결과 다시 확인하는 중", 0, 1);
    verifySourceManifest([...inputs].map(([name, bytes]) => ({ name, serverRelativePath: name, bytes })), manifest);
    return {
      inputs,
      sourceManifest: manifest,
      sourceManifestJson,
      report: {
        status: "converted",
        batchKey: row.key as string,
        keyDerived: options.batchKey === null || options.batchKey === undefined,
        examDate: row.examDate as string,
        participants: row.participants as number,
        rawFiles: names,
        files: manifest,
        criteriaFromBundle: Boolean(options.criteriaFallback && !hasCriteria(names)),
        coreSkillsFromBundle: Boolean(options.coreFallback && !hasCoreSkills(names)),
      },
      row,
      summary,
    };
  } catch (error) {
    if (error instanceof ConvertSourcesError) throw error;
    if (error instanceof InputError) throw new ConvertSourcesError(error.code, error.detail);
    throw new ConvertSourcesError("CONVERT_IO_ERROR", `원본 읽기 · 변환 · 저장 중 오류: ${    error instanceof Error ? error.name : "Error"}`, error);
  }
}

/** 동기 진입점. 한 번에 끝까지 돈다(연도 전역을 바꾸는 동안 다른 변환이 끼어들 수 없다) */
export function convertSourcesSync(files: readonly SourceFile[], options: ConvertOptions): ConvertResult {
  return runSync(convertSourcesJob(files, options));
}

/** 비동기 변환 옵션: 변환 옵션 + 양보 · 진행 보고 옵션 */
export type ConvertAsyncOptions = ConvertOptions & YieldOptions;

/**
 * 비동기 진입점. 결과(바이트 · sha256 · 오류 코드)는 convertSourcesSync 와 같다.
 * 큰 단계(파일 읽기 · 시트 · 템플릿 풀기 · ZIP 쓰기) 사이에서 브라우저에 자리를 내고(options.yield, 기본 MessageChannel),
 * 단계가 끝날 때마다 options.onProgress({stage, label, done, total})를 부른다. 한 번에 이어 도는 시간은 options.sliceMs(기본 30ms)가 정한다.
 * 변환은 한 번에 하나씩만 돈다: 먼저 시작한 변환이 끝난 뒤에 다음이 시작된다.
 */
export function convertSourcesAsync(
  files: readonly { name: string; serverRelativePath: string; bytes: Uint8Array }[],
  options: ConvertAsyncOptions,
): Promise<ConvertResult> {
  return serialized(() => runAsync(convertSourcesJob(files, options), options));
}

/** 진입점(옛 이름 그대로). 변환은 한 번에 끝까지 동기로 돈다(Promise 로 감싼 것은 호출 쪽 사용 편의를 위해서다) */
export async function convertSources(
  files: readonly { name: string; serverRelativePath: string; bytes: Uint8Array }[],
  options: ConvertOptions,
): Promise<ConvertResult> {
  return convertSourcesSync(files, options);
}
