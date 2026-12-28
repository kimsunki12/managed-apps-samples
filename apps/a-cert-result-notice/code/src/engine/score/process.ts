// process_inputs.py 1~3단계(표준 입력 읽기 → 검증 → 응시자별 결정적 계산)를 그대로 옮긴다.
// 오류 코드·메시지·검사 순서·결과의 키 순서는 원본과 같다. 4단계(AI 진단)는 여기에 없다.

import {
  at,
  boolean,
  columns,
  compareDates,
  compact,
  employeeNumber,
  get as cellOf,
  identityEmail,
  leaderFlag,
  lookup,
  normalizeEmail,
  number,
  ordinal,
  parseDate,
  personKeys,
  pyInt,
  unique,
  type Row,
} from "./common.ts";
import { applyCoreSkills } from "./coreSkills.ts";
import { Dec, minDec, sumDec } from "./decimal.ts";
import { ScoreError, require } from "./errors.ts";
import { asCell, dumps, JsonDecodeError, loads, type JsonIn, type JsonOut } from "./pyJson.ts";
import { casefold, compareStr, PY_SPACE_CLASS, pyStrip, text, type Cell } from "./pyText.ts";
import { sha256HexSteps, sha256Text } from "./sha256.ts";
import { loadDocxSteps } from "./docx.ts";
import { runSync, type Steps } from "./steps.ts";
import { loadWorkbookSteps, type Workbook } from "./xlsx.ts";
import { vibeEnabledInYear } from "../../domain/vibeFields.ts";

export const RULES_FILE = "contoso-rules.json";
const SOURCE_SCHEMA = "contoso-source-v2";
const LEGACY_SOURCE_SCHEMAS = ["contoso-source-v1"];
export const DEFAULT_VIBE_TRACKS = ["SW(WEB)", "SW(APP)", "AA"];
export const LEGACY_VIBE_TRACKS = ["SW개발"];

/**
 * 규칙 파일이 붙었을 때 직무의 본진단 가중치 (process_inputs.py의 rules 갈래와 같다).
 * 바이브 대상인데 1(100%)이면 바이브 점수가 그 위에 더해져 점수가 부풀려지므로 VIBE_WEIGHT_NOT_REDUCED로 멈춘다 (결정기록 J66).
 * 바이브 대상이 아닌데 1이 아니면 바이브 없이 본진단 일부만 받아 점수가 깎이므로 NON_VIBE_WEIGHT_REDUCED로 멈춘다
 * (결정기록 J69: SW(BA)를 바이브 대상에서 뺐는데 저장된 규칙에 SW(BA) 0.8이 남은 경우)
 */
export function ruleTrackWeight(track: string, isVibe: boolean, ruleWeights: ReadonlyMap<string, Dec>): Dec {
  require(ruleWeights.has(track), "INVALID_RULES", `${track}: 규칙에 가중치가 없습니다.`);
  const weight = ruleWeights.get(track)!;
  require(!(isVibe && weight.eq(Dec.fromInt(1))), "VIBE_WEIGHT_NOT_REDUCED", `${track}: 바이브 대상 직무인데 규칙의 본진단 가중치가 1(100%)입니다.`);
  require(isVibe || weight.eq(Dec.fromInt(1)), "NON_VIBE_WEIGHT_REDUCED", `${track}: 바이브 대상이 아닌 직무인데 규칙의 본진단 가중치가 1(100%)이 아닙니다.`);
  return weight;
}
const VIBE_MAX = 20;
const PROFILE_COLUMNS = [
  "회사", "인사영역명", "하위영역명", "포지션", "직군", "기술인증제대상여부", "26년신청여부", "리더여부", "26년평가대상자", "26년기술인증제평가대상자",
  // Case 판정 재료 (Contoso 11/9 요청서 1-1, src/domain/caseJudging.ts). 변환 단계가 「주 직무 신청여부」 열이 있는 인사 파일에서만 싣는다
  "경력경로", "주기술분야", "주직무신청여부", "25년기술분야", "25년세부분야", "25년등급", "응시분야", "25년점수", "25년응시",
];
// 리더 여부(Y · N · 빈 값). Case 판정 재료(주직무신청여부 열)가 있는 자료는 경력경로 Manager가 리더다(Contoso 11/9 요청서 1-1 A3,
// src/domain/caseJudging.ts leaderOfFacts와 같은 규칙). 경력경로 열이 없거나 예전 자료면 리더여부 열을 쓴다. Target 등급 · 미응시자 leader가 이 값을 쓴다
export function leaderOfRow(row: Row): string {
  if (row.has("주직무신청여부") && row.has("경력경로")) {
    return text(row.get("경력경로")).normalize("NFKC").replace(/\s+/gu, " ").trim().toUpperCase() === "MANAGER" ? "Y" : "N";
  }
  return leaderFlag(cellOf(row, "리더여부"));
}
// 미응시자에게 사번 · 판정 재료(profile)를 붙인다. 판정 재료 열(주직무신청여부)이 있는 자료에서만 붙여 예전 자료의 출력은 그대로 둔다
function notTakenJudging(row: Row): JsonObject {
  if (!row.has("주직무신청여부")) return {};
  const profile: JsonObject = {};
  for (const column of PROFILE_COLUMNS) {
    if (row.has(column)) profile[column] = text(row.get(column));
  }
  const employeeNo = employeeNumber(cellOf(row, "사번"));
  return { ...(employeeNo !== "" ? { employeeNo } : {}), profile };
}
const SOURCE_TYPES = new Set(["participants", "responses", "hr", "applications", "certificates", "vibe", "criteria", "comparison"]);
const REQUIRED_SOURCES = ["participants", "responses", "hr", "applications", "certificates", "vibe", "criteria"];
const INTERNAL_RANKS = new Map([
  ["KGP", "Professional"],
  ["KGS", "Specialist"],
  ["KGJ", "Jr.Specialist"],
  ["KGA", "Associate"],
]);
const GRADE_ORDER = ["무등급", "Basic", "Advanced", "Expert"];
const ESSAY_TYPES = new Set(["서술형"]);
const OBJECTIVE_TYPES = new Set(["선다형", "객관식", "단답형"]);
const REQUIREMENTS = new Map<string, string[]>([
  ["hr", ["이메일", "성명", "부서", "직급"]],
  ["participants", ["이메일", "응시일", "본진단총점"]],
  ["applications", ["이메일", "직무분야", "신청연도", "회차"]],
  ["responses", ["이메일", "문항제목", "획득점수", "정오답"]],
  ["certificates", ["이메일", "자격증명"]],
  ["vibe", ["이메일", "진행상태"]],
  ["comparison", ["이메일", "본진단총점"]],
]);
const REQUIRED_SETTINGS = [
  "criteria_version",
  "demo_only",
  "year",
  "round",
  "exam_date",
  "rounding",
  "decimal_places",
  "certificate_bonus",
  "score_cap",
  "skill_strength_min",
  "skill_focus_min",
  "missing_vibe_contribution",
];

export type Sheets = Map<string, Row[]>;

export interface Question {
  track: string;
  title: string;
  skill: string;
  max: Dec;
  answer: string;
  explanation: string;
  type: string;
  sourceFile: string;
  sourceTable: number;
  key?: string;
}

export interface ManifestEntry {
  name: string;
  sha256: string;
  bytes: number;
}

interface Rules {
  version: bigint;
  cuts: Dec[];
  weights: Map<string, Dec>;
  bonus: Dec;
  cap: Dec;
  years: number;
}

interface Warning {
  code: string;
  message: string;
  count: number;
}

interface Response {
  question: Question;
  earned: Dec;
  correct: boolean;
}

export type JsonObject = { [key: string]: JsonOut };

// ── 규칙(contoso-rules.json) ──

function parseRules(raw: JsonIn): Rules {
  require(raw instanceof Map, "INVALID_RULES", "점수 규칙 형식이 잘못되었습니다.");
  const version = raw.get("rulesVersion");
  require(typeof version === "bigint" && version >= 1n, "INVALID_RULES", "규칙 버전이 필요합니다.");
  const cuts = raw.get("gradeCuts");
  require(
    cuts instanceof Map && cuts.size === 3 && ["Expert", "Advanced", "Basic"].every((name) => cuts.has(name)),
    "INVALID_RULES",
    "등급 기준은 Expert·Advanced·Basic 하한이 필요합니다.",
  );
  const cutValues = ["Expert", "Advanced", "Basic"].map((name) => number(asCell(cuts.get(name)), `${name} 하한`, 0, 100));
  require(cutValues[0]!.gt(cutValues[1]!) && cutValues[1]!.gt(cutValues[2]!) && cutValues[2]!.gt(0), "INVALID_RULES", "등급 하한은 Expert > Advanced > Basic > 0 이어야 합니다.");
  const weights = raw.get("weights");
  require(weights instanceof Map && weights.size > 0, "INVALID_RULES", "직무별 본진단 가중치가 필요합니다.");
  const parsedWeights = new Map<string, Dec>();
  for (const [track, value] of weights) {
    const weight = number(asCell(value), `${track} 가중치`, 0, 1);
    require(weight.gt(0), "INVALID_RULES", `${track}: 가중치는 0보다 커야 합니다.`);
    parsedWeights.set(text(track), weight);
  }
  const bonus = number(asCell(raw.get("certificateBonus")), "자격증 가산점", 0, 20);
  const cap = number(asCell(raw.get("scoreCap")), "최고 점수", Dec.fromInt(1), 1000);
  const years = number(asCell(raw.get("retentionYears")), "등급 유지 기간", 0, 10);
  require(years.isIntegral() && years.ge(1), "INVALID_RULES", "등급 유지 기간은 1년 이상의 정수여야 합니다.");
  return { version, cuts: cutValues, weights: parsedWeights, bonus, cap, years: Number(years.toBigInt()) };
}

// ── 원본 파일 명세 ──

const MANIFEST_NAME_FORBIDDEN = /[<>:"/\\|?*\x00-\x1f]/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

function sourceManifestEntries(manifest: JsonIn): Map<string, [string, string, bigint]> {
  require(Array.isArray(manifest) && manifest.length > 0, "INVALID_SOURCE_MANIFEST", "원본 파일 명세 배열이 필요합니다.");
  const expected = new Map<string, [string, string, bigint]>();
  for (const entry of manifest as JsonIn[]) {
    require(entry instanceof Map, "INVALID_SOURCE_MANIFEST", "원본 파일 명세의 항목 형식이 잘못되었습니다.");
    const name = entry.get("fileName");
    const digest = entry.get("sha256");
    const size = entry.get("size");
    require(
      typeof name === "string" && name !== "" && name !== "." && name !== ".." && !MANIFEST_NAME_FORBIDDEN.test(name) && !name.startsWith("~$"),
      "INVALID_SOURCE_MANIFEST",
      "원본 파일명은 임시 파일이나 경로가 아닌 실제 파일명이어야 합니다.",
    );
    const folded = casefold(name as string);
    require(!expected.has(folded), "DUPLICATE_SOURCE_FILE", `${name}: 원본 파일명이 중복됩니다.`);
    require(
      typeof digest === "string" && SHA256_HEX.test(digest) && typeof size === "bigint" && size > 0n,
      "INVALID_SOURCE_MANIFEST",
      `${name}: 실제 SHA256과 파일 크기가 필요합니다.`,
    );
    require((size as bigint) < 10_000_000n, "SOURCE_FILE_TOO_LARGE", `${name}: 현재 원본 업로드 범위는 파일당 10 MB 미만입니다.`);
    expected.set(folded, [name as string, (digest as string).toLowerCase(), size as bigint]);
  }
  return expected;
}

/** 업로드 명세(source-manifest.json)와 실제로 받은 파일 묶음이 같은지 확인한다 */
export function verifySourceManifest(files: Map<string, Uint8Array>, manifest: JsonIn): void {
  runSync(verifySourceManifestSteps(files, manifest));
}

/** verifySourceManifest와 같은 검사. 파일마다 양보 지점(yield)과 진행 상황이 있다 */
export function* verifySourceManifestSteps(files: Map<string, Uint8Array>, manifest: JsonIn): Steps<void> {
  const expected = sourceManifestEntries(manifest);
  const actual = new Map<string, string>();
  for (const name of files.keys()) actual.set(casefold(name), name);
  require(actual.size === files.size, "DUPLICATE_SOURCE_FILE", "다운로드한 원본 파일명이 대소문자만 다르게 중복됩니다.");
  require(actual.size === expected.size && [...actual.keys()].every((key) => expected.has(key)), "SOURCE_FILE_SET_MISMATCH", "다운로드한 원본 파일 목록이 업로드 명세와 다릅니다.");
  let done = 0;
  for (const [key, [name, digest, size]] of expected) {
    const actualName = actual.get(key)!;
    const bytes = files.get(actualName)!;
    require(actualName === name, "SOURCE_FILE_SET_MISMATCH", `${name}: 원본 파일명이 업로드 명세와 다릅니다.`);
    require(BigInt(bytes.length) === size, "SOURCE_SIZE_MISMATCH", `${name}: 원본 파일 크기가 업로드 명세와 다릅니다.`);
    const actualHash = yield* sha256HexSteps(bytes);
    require(actualHash === digest, "SOURCE_HASH_MISMATCH", `${name}: 원본 SHA256이 업로드 명세와 다릅니다.`);
    yield { stage: "verify", done: ++done, total: expected.size };
  }
}

// ── 원본 읽기 ──

const SPARE_TITLE = new RegExp(`^\\[[${PY_SPACE_CLASS}]*예비[${PY_SPACE_CLASS}]*\\]`);

function isSpare(title: Cell): boolean {
  return SPARE_TITLE.test(text(title));
}

function* readSheetSteps(book: Workbook, name: string): Steps<Row[]> {
  require(book.sheetnames.includes(name), "MISSING_SHEET", `${name} 시트가 없습니다.`);
  const rows = yield* book.sheet(name).iterRowsSteps();
  require(rows.length > 0, "EMPTY_SHEET", `${name} 시트가 비어 있습니다.`);
  const headers = rows[0]!.map((cell) => text(cell));
  require(headers.every((header) => header !== "") && headers.length === new Set(headers).size, "INVALID_HEADERS", `${name}: 열 이름이 비거나 중복됩니다.`);
  const result: Row[] = [];
  let ticks = 0;
  for (const values of rows.slice(1)) {
    if ((++ticks & 255) === 0) yield;
    if (values.every((value) => value === null)) continue;
    require(!values.some((value) => typeof value === "string" && value.startsWith("=")), "FORMULA_INPUT", `${name}: 수식 대신 확정된 원본 값을 넣어 주세요.`);
    const row: Row = new Map();
    const width = Math.min(headers.length, values.length);
    for (let index = 0; index < width; index++) row.set(headers[index]!, values[index]!);
    result.push(row);
  }
  return result;
}

function suffixOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot) : "";
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeUtf8(bytes: Uint8Array): string {
  return UTF8.decode(bytes);
}

interface LoadedSources {
  sources: Map<string, Sheets>;
  rules: JsonIn | undefined;
  hasRules: boolean;
  questions: Question[];
  manifest: ManifestEntry[];
  batchKey: string;
}

function* loadSourcesSteps(files: Map<string, Uint8Array>, spare: string[]): Steps<LoadedSources> {
  const sources = new Map<string, Sheets>();
  const questions: Question[] = [];
  const manifest: ManifestEntry[] = [];
  let rules: JsonIn | undefined;
  let hasRules = false;
  const names = [...files.keys()].filter((name) => !name.startsWith("~$")).sort(compareStr);
  require(names.length > 0, "NO_FILES", "업로드한 원본 파일이 없습니다.");
  const batchKeys = new Set<string>();
  let loadedCount = 0;
  for (const name of names) {
    yield { stage: "load", done: loadedCount++, total: names.length };
    const bytes = files.get(name)!;
    if (name === RULES_FILE) {
      manifest.push({ name, sha256: yield* sha256HexSteps(bytes), bytes: bytes.length });
      try {
        rules = loads(decodeUtf8(bytes));
      } catch (error) {
        if (error instanceof JsonDecodeError) throw new ScoreError("INVALID_RULES", `${RULES_FILE}: JSON 형식을 확인해 주세요.`);
        throw error;
      }
      hasRules = true;
      continue;
    }
    const suffix = suffixOf(name).toLowerCase();
    require(suffix === ".xlsx" || suffix === ".docx", "UNSUPPORTED_FILE", `${name}: Word(.docx), Excel(.xlsx)만 허용합니다.`);
    manifest.push({ name, sha256: yield* sha256HexSteps(bytes), bytes: bytes.length });
    if (suffix === ".xlsx") {
      const book = yield* loadWorkbookSteps(bytes);
      const metaRows = yield* readSheetSteps(book, "Meta");
      columns(metaRows, ["key", "value"], name);
      const meta = new Map<string, Cell>();
      for (const [key, row] of unique(metaRows, "key", name)) meta.set(key, at(row, "value"));
      const version = text(meta.get("schema_version"));
      require(
        !LEGACY_SOURCE_SCHEMAS.includes(version),
        "UNSUPPORTED_SCHEMA",
        `${name}: 사번 기준의 구 입력 형식(${version})입니다. 이메일 기준 ${SOURCE_SCHEMA}로 다시 만들어 주세요.`,
      );
      require(version === SOURCE_SCHEMA, "UNSUPPORTED_SCHEMA", `${name}: 입력 형식을 확인해 주세요.`);
      const sourceType = meta.get("source_type") ?? null;
      require(typeof sourceType === "string" && SOURCE_TYPES.has(sourceType), "UNKNOWN_SOURCE_TYPE", `${name}: 알 수 없는 원본 유형입니다.`);
      require(!sources.has(sourceType as string), "DUPLICATE_SOURCE", `${sourceType}: 같은 유형의 파일이 두 개 이상입니다.`);
      batchKeys.add(text(meta.get("batch_key")));
      const sheets: Sheets = new Map();
      for (const sheetName of book.sheetnames) {
        if (sheetName !== "Meta") sheets.set(sheetName, yield* readSheetSteps(book, sheetName));
      }
      sources.set(sourceType as string, sheets);
    } else {
      const document = yield* loadDocxSteps(bytes);
      const paragraphs = document.paragraphs.map((paragraph) => text(paragraph));
      const after = (paragraph: string) => pyStrip(paragraph.slice(paragraph.indexOf(":") + 1));
      const batch = paragraphs.filter((paragraph) => paragraph.startsWith("batch_key:")).map(after);
      const track = paragraphs.filter((paragraph) => paragraph.startsWith("직무분야:")).map(after);
      require(batch.length === 1 && track.length === 1, "WORD_METADATA_REQUIRED", `${name}: 회차·직무분야를 확인해 주세요.`);
      batchKeys.add(batch[0]!);
      const before = questions.length;
      for (const [tableIndex, table] of document.tables.entries()) {
        yield;
        const index = tableIndex + 1;
        const fields = new Map<string, string>();
        for (const cells of table.rowCells()) {
          if (cells.length !== 2) continue;
          const key = text(cells[0]);
          const value = text(cells[1]);
          require(!fields.has(key), "DUPLICATE_WORD_FIELD", `${name}: 중복된 문항 필드 ${key}`);
          fields.set(key, value);
        }
        if (isSpare(fields.get("문항 제목") ?? null)) {
          spare.push(fields.get("문항 제목")!);
          continue;
        }
        const required = ["문항 제목", "핵심스킬", "배점", "정답", "해설"];
        require(required.every((key) => fields.has(key) && fields.get(key) !== ""), "WORD_REVIEW_REQUIRED", `${name} 표 ${index}: 제목·스킬·배점·정답·해설을 확인해 주세요.`);
        questions.push({
          track: track[0]!,
          title: fields.get("문항 제목")!,
          skill: fields.get("핵심스킬")!,
          max: number(fields.get("배점")!, "문항 배점", Dec.parse("0.01")!),
          answer: fields.get("정답")!,
          explanation: fields.get("해설")!,
          type: fields.get("문항 유형") ?? "",
          sourceFile: name,
          sourceTable: index,
        });
      }
      require(questions.length > before, "WORD_REVIEW_REQUIRED", `${name}: 추출 가능한 문항 표가 없습니다.`);
    }
  }
  yield { stage: "load", done: names.length, total: names.length };
  require(batchKeys.size === 1 && [...batchKeys][0] !== "", "MIXED_BATCH", "서로 다른 회차의 파일이 섞였습니다.");
  require(REQUIRED_SOURCES.every((key) => sources.has(key)), "MISSING_SOURCE", "응시자·문항성적·인사·신청정보·자격증·바이브·운영기준 파일이 모두 필요합니다.");
  require(questions.length > 0, "MISSING_QUESTIONS", "문항 기준을 추출할 Word 해설지가 필요합니다.");
  return { sources, rules, hasRules, questions, manifest, batchKey: [...batchKeys][0]! };
}

// ── 계산 보조 ──

function addWarning(warnings: Warning[], code: string, message: string, count = 1): void {
  const found = warnings.find((item) => item.code === code);
  if (found) found.count += count;
  else warnings.push({ code, message, count });
}

// 처리 단계 Target 등급. leader는 leaderOfRow의 값이다(판정 caseJudging의 targetGrade와 같은 답, tests/leaderRule.test.ts)
export function targetGrade(rank: Cell, leader: string): string {
  const raw = text(rank);
  const normalized = INTERNAL_RANKS.get(raw.toUpperCase()) ?? raw;
  return leader === "Y" || /professional/iu.test(normalized) ? "Advanced" : "Basic";
}

function typedTracksOf(byTrack: Map<string, Question[]>): Set<string> {
  const result = new Set<string>();
  for (const [track, questions] of byTrack) {
    if (questions.length > 0 && questions.every((question) => ESSAY_TYPES.has(text(question.type)) || OBJECTIVE_TYPES.has(text(question.type)))) result.add(track);
  }
  return result;
}

function skillBreakdown(items: Response[]): JsonObject {
  const objective = items.filter((item) => OBJECTIVE_TYPES.has(text(item.question.type)));
  const essay = items.filter((item) => ESSAY_TYPES.has(text(item.question.type)));
  return {
    objCorrect: objective.filter((item) => item.correct).length,
    objTotal: objective.length,
    essayEarned: sumDec(essay.map((item) => item.earned)),
    essayMax: sumDec(essay.map((item) => item.question.max)),
  };
}

function certificateNameMismatches(track: string, held: string[], recognized: Map<string, Set<string>>, recognizedSorted: [string, string][]): [string, string][] {
  const pairs: [string, string][] = [];
  for (const certificate of held) {
    if (recognized.get(track)?.has(certificate)) continue;
    const mine = compact(certificate);
    for (const [recognizedTrack, name] of recognizedSorted) {
      const other = compact(name);
      if (recognizedTrack === track && Math.min([...mine].length, [...other].length) >= 3 && (other.includes(mine) || mine.includes(other))) pairs.push([certificate, name]);
    }
  }
  return pairs;
}

export interface ProcessOptions {
  expectedBatch?: string | null;
  runId?: string | null;
}

/** process_inputs.process(): 표준 입력 파일 묶음에서 normalized.full.json과 같은 구조를 만든다 */
export function processInputs(files: Map<string, Uint8Array>, options: ProcessOptions = {}): JsonObject {
  return runSync(processInputsSteps(files, options));
}

/** processInputs와 같은 계산. 파일 · 문항 성적 · 응시자 단위로 양보 지점(yield)과 진행 상황이 있다 */
export function* processInputsSteps(files: Map<string, Uint8Array>, options: ProcessOptions = {}): Steps<JsonObject> {
  const warnings: Warning[] = [];
  const spare: string[] = [];
  const loaded = yield* loadSourcesSteps(files, spare);
  const { sources, questions, manifest, batchKey } = loaded;
  require(options.expectedBatch === undefined || options.expectedBatch === null || batchKey === options.expectedBatch, "WRONG_WORKSPACE", "업로드한 파일의 회차가 선택한 업무 회차와 다릅니다.");
  const criteria = lookup(sources, "criteria");

  const settings = new Map<string, Cell>();
  for (const [key, row] of unique(lookup(criteria, "Settings"), "key", "운영 기준")) settings.set(key, at(row, "value"));
  require(REQUIRED_SETTINGS.every((key) => settings.has(key)), "MISSING_CRITERIA", "운영 기준표의 필수 설정이 빠졌습니다.");
  const setting = (key: string): Cell => lookup(settings, key);
  const rounding = setting("rounding");
  require(rounding === "ROUND_HALF_UP" || rounding === "ROUND_DOWN", "UNSUPPORTED_ROUNDING", "지원하지 않는 반올림 방식입니다.");
  const places = number(setting("decimal_places"), "소수점 자릿수", 0, 4);
  require(places.isIntegral(), "INVALID_CRITERIA", "소수점 자릿수는 정수여야 합니다.");
  const exponent = -Number(places.toBigInt());
  const roundScore = (value: Dec): Dec => value.quantize(exponent, "DOWN");
  const ceilScore = (value: Dec): Dec => value.quantize(exponent, "CEILING");
  // J113: 최종점수만 소수 첫째 자리에서 반올림(0.5 이상 올림)한 정수로 판정하고 내보낸다 (process_inputs.py round_final과 같다)
  const roundFinal = (value: Dec): Dec => value.quantize(0, "HALF_UP");
  const examDate = parseDate(setting("exam_date"), "운영 기준 응시일");
  const keyParts = /^([0-9]{4})-([1-5])(?:-[A-Z0-9]+(?:_[A-Z0-9]+)*)?$/.exec(batchKey);
  require(keyParts !== null, "INVALID_BATCH", "회차 키는 YYYY-1 · YYYY-2 또는 YYYY-N-분야(예: 2026-1-PM)여야 합니다.");
  const settingYear = pyInt(setting("year"));
  const settingRound = pyInt(setting("round"));
  require(
    BigInt(keyParts![1]!) === settingYear && BigInt(keyParts![2]!) === settingRound && BigInt(examDate.year) === settingYear,
    "CRITERIA_BATCH_MISMATCH",
    "운영 기준의 연도·회차·응시일이 원본과 다릅니다.",
  );
  const year = Number(settingYear);

  const tracks = unique(lookup(criteria, "Tracks"), "직무분야", "직무 기준");
  const gradeRows = lookup(criteria, "Grades")
    .map((row): [Dec, string] => [number(at(row, "최소점수"), "등급 하한"), text(at(row, "등급"))])
    .sort((a, b) => b[0].compare(a[0]) || compareStr(b[1], a[1]));
  const rules = loaded.hasRules ? parseRules(loaded.rules as JsonIn) : null;
  let gradeTable: [Dec, string][];
  if (rules) {
    gradeTable = [
      [rules.cuts[0]!, "Expert"],
      [rules.cuts[1]!, "Advanced"],
      [rules.cuts[2]!, "Basic"],
      [Dec.fromInt(0), "무등급"],
    ];
  } else {
    const standard: [number, string][] = [
      [90, "Expert"],
      [75, "Advanced"],
      [60, "Basic"],
      [0, "무등급"],
    ];
    require(
      gradeRows.length === 4 && gradeRows.every((row, index) => row[0].eq(standard[index]![0]) && row[1] === standard[index]![1]),
      "INVALID_GRADES",
      "명세서의 등급 기준 90·75·60·0을 확인해 주세요.",
    );
    gradeTable = gradeRows;
  }
  const grade = (score: Dec): string => gradeTable.find(([minimum]) => score.ge(minimum))![1];
  let bonusValue = number(setting("certificate_bonus"), "자격증 가산점", 0, 5);
  let cap = number(setting("score_cap"), "최고 점수");
  if (rules) {
    bonusValue = rules.bonus;
    cap = rules.cap;
  } else {
    require(bonusValue.eq(5) && cap.eq(100), "INVALID_SCORE_POLICY", "명세서의 자격증 최대 5점·최종 최대 100점 기준을 확인해 주세요.");
  }
  const retentionDays = rules ? rules.years * 366 : 731;
  const strengthMin = number(setting("skill_strength_min"), "스킬 강점 하한");
  const focusMin = number(setting("skill_focus_min"), "스킬 보완 하한");
  require(strengthMin.gt(focusMin), "INVALID_SKILL_BANDS", "스킬 진단 구간을 확인해 주세요.");
  const missingVibe = number(setting("missing_vibe_contribution"), "미진행 바이브 환산", 0, VIBE_MAX);
  const demoOnly = boolean(setting("demo_only"), "목업 기준 여부");
  if (!demoOnly && !(strengthMin.eq(75) && focusMin.eq(50))) {
    addWarning(
      warnings,
      "SKILL_BANDS_NONSTANDARD",
      `운영 기준표의 스킬 진단 구간(강점 ${strengthMin.toFixedString()} 이상 · 보완 ${focusMin.toFixedString()} 이상)이 Contoso 안내(75 · 50)와 다릅니다. 화면 라벨은 정답률 75 · 50으로 만들어서 level 전송값과 다를 수 있습니다.`,
    );
  }
  // 결정기록 J73: 바이브를 반영하지 않는 연도(vibeFields.ts VIBE_OFF_YEARS)는 바이브 대상 직무가 없다
  const vibeOn = vibeEnabledInYear(year);
  let listedVibeTracks: Set<string> | null = null;
  if (settings.has("vibe_tracks")) {
    listedVibeTracks = new Set();
    for (const item of text(settings.get("vibe_tracks")).split(",")) {
      if (text(item) !== "") listedVibeTracks.add(text(item));
    }
    require([...listedVibeTracks].every((track) => tracks.has(track)), "INVALID_VIBE_TRACK", "vibe_tracks에 직무 기준에 없는 직무분야가 있습니다.");
  }
  const vibeTracks: Set<string> = !vibeOn ? new Set() : listedVibeTracks ?? new Set([...DEFAULT_VIBE_TRACKS, ...LEGACY_VIBE_TRACKS]);

  const expectedRows = lookup(criteria, "ExpectedRows");
  for (const row of expectedRows) {
    const sourceType = text(at(row, "source_type"));
    const sheet = text(at(row, "sheet"));
    const found = sources.get(sourceType)?.get(sheet);
    require(found !== undefined, "MISSING_SOURCE", `${sourceType}/${sheet}: 원본이 없습니다.`);
    const expectedCount = number(at(row, "row_count"), "원본 행 수", 0, 1000000);
    require(expectedCount.eq(found!.length), "ROW_COUNT_MISMATCH", `${sourceType}/${sheet}: 기준표와 원본 행 수가 다릅니다.`);
  }
  const data = new Map<string, Row[]>();
  for (const [key, sheets] of sources) {
    if (key !== "criteria") data.set(key, lookup(sheets, "Data"));
  }
  for (const [key, rows] of data) {
    yield;
    columns(rows, lookup(REQUIREMENTS, key), key);
  }
  const applications = lookup(sources, "applications");
  columns(applications.get("History") ?? [], ["이메일", "직무분야"], "applications/History");
  columns(applications.get("NotApplied") ?? [], ["이메일", "성명"], "applications/NotApplied");
  const dataOf = (key: string): Row[] => lookup(data, key);
  yield;
  require(!dataOf("vibe").some((row) => row.has("종합점수")), "VIBE_LEGACY_COLUMN", "vibe: 원점수(종합점수) 열은 더 이상 쓰지 않습니다. 인사 파일의 20점 만점 값을 '바이브점수' 열에 그대로 넣어 주세요.");
  yield;
  const hrByEmail = unique(dataOf("hr"), "이메일", "인사", identityEmail);
  yield;
  const keys = personKeys(hrByEmail.keys());
  yield;
  const employeeNumbers = new Map<string, string>();
  for (const [email, row] of hrByEmail) employeeNumbers.set(email, employeeNumber(cellOf(row, "사번")));
  const numbered = [...employeeNumbers.values()].filter((value) => value !== "");
  require(numbered.length === new Set(numbered).size, "DUPLICATE_EMPLOYEE_NO", "인사: 서로 다른 사람의 사번이 중복되었습니다.");
  yield;
  const applicants = unique(dataOf("applications"), "이메일", "신청정보", normalizeEmail);
  yield;
  const participants = unique(dataOf("participants"), "이메일", "응시자", normalizeEmail);
  yield;
  const notApplied = unique(applications.get("NotApplied") ?? [], "이메일", "신청정보 NotApplied", normalizeEmail);
  require(participants.size > 0, "NO_PARTICIPANTS", "응시자가 없습니다.");
  let applicantNo = 0;
  for (const [email, row] of applicants) {
    if ((++applicantNo & 127) === 0) yield;
    require(hrByEmail.has(email) && tracks.has(text(at(row, "직무분야"))), "UNMATCHED_APPLICATION", "신청정보의 이메일 또는 직무분야가 기준과 매칭되지 않습니다.");
    require(
      pyInt(at(row, "신청연도")) === settingYear && pyInt(at(row, "회차")) === settingRound,
      "MIXED_APPLICATION_BATCH",
      "신청정보에 다른 회차가 섞였습니다.",
    );
  }

  const questionMap = new Map<string, Map<string, Question>>();
  const byTrack = new Map<string, Question[]>();
  for (const question of questions) {
    yield;
    const known = questionMap.get(question.track);
    require(tracks.has(question.track) && !(known?.has(question.title) ?? false), "DUPLICATE_OR_UNKNOWN_QUESTION", "Word에 중복 문항 제목 또는 미등록 직무가 있습니다.");
    question.key = sha256Text(`${question.track}\x1f${question.title}`);
    if (known) known.set(question.title, question);
    else questionMap.set(question.track, new Map([[question.title, question]]));
    const list = byTrack.get(question.track);
    if (list) list.push(question);
    else byTrack.set(question.track, [question]);
  }
  const weights = new Map<string, Dec>();
  const trackVibe = new Map<string, boolean>();
  const vibeTrackLabel = [...vibeTracks].sort(compareStr).join(", ") || "없음";
  let staleVibeTracks = 0;
  for (const [track, row] of tracks) {
    if (!byTrack.has(track)) byTrack.set(track, []);
    const trackQuestions = byTrack.get(track)!;
    require(sumDec(trackQuestions.map((question) => question.max)).eq(100), "QUESTION_POINTS_MISMATCH", `${track}: 문항 배점 합계가 100이 아닙니다.`);
    const isVibe = boolean(at(row, "바이브대상"), "바이브 대상 여부");
    if (!vibeOn) {
      // 바이브를 반영하지 않는 연도: 기준표 · 규칙에 바이브 설정(가중치 0.8 등)이 남아 있어도 모든 직무를 본진단 100%로 계산하고 멈추지 않는다
      const weight = number(at(row, "본진단가중치"), "본진단 가중치", 0, 1);
      if (rules) require(rules.weights.has(track), "INVALID_RULES", `${track}: 규칙에 가중치가 없습니다.`);
      if (isVibe || !weight.eq(Dec.fromInt(1)) || (rules !== null && !rules.weights.get(track)!.eq(Dec.fromInt(1))) || (listedVibeTracks?.has(track) ?? false)) {
        staleVibeTracks++;
      }
      trackVibe.set(track, false);
      weights.set(track, Dec.fromInt(1));
      continue;
    }
    trackVibe.set(track, isVibe);
    require(isVibe === vibeTracks.has(track), "INVALID_VIBE_TRACK", `바이브 대상은 운영 기준의 바이브 직무(${vibeTrackLabel})와 같아야 합니다.`);
    const weight = number(at(row, "본진단가중치"), "본진단 가중치", 0, 1);
    if (rules) {
      weights.set(track, ruleTrackWeight(track, isVibe, rules.weights));
    } else {
      require(weight.eq(isVibe ? Dec.parse(".8")! : Dec.fromInt(1)), "INVALID_TRACK_WEIGHT", "본진단 가중치는 바이브 대상 직무 80%, 그 외 100%입니다.");
      weights.set(track, weight);
    }
  }
  if (staleVibeTracks > 0) {
    addWarning(
      warnings,
      "VIBE_OFF_YEAR",
      `${year}년은 바이브코딩을 반영하지 않아(Contoso 결정) 운영 기준표 · 점수 규칙의 바이브 설정(본진단 가중치 0.8 등)을 무시하고 모든 직무를 본진단 100%로 계산했습니다.`,
      staleVibeTracks,
    );
  }
  const typedTracks = typedTracksOf(byTrack);
  const { order: skillOrder, definitions: skillDefinitions } = applyCoreSkills(criteria.get("CoreSkills") ?? null, byTrack, year);

  const responses = new Map<string, Map<string, Response>>();
  const responseRows = dataOf("responses");
  let responseNo = 0;
  for (const row of responseRows) {
    if ((responseNo++ & 255) === 0) yield { stage: "responses", done: responseNo - 1, total: responseRows.length };
    const email = normalizeEmail(at(row, "이메일"));
    require(hrByEmail.has(email) && participants.has(email), "UNMATCHED_EMPLOYEE_EMAIL", "문항 성적의 이메일이 응시자·인사 정보와 매칭되지 않습니다.");
    require(applicants.has(email), "UNMATCHED_APPLICATION", "문항 성적의 이메일이 신청정보와 매칭되지 않습니다.");
    const track = text(at(applicants.get(email)!, "직무분야"));
    const title = text(at(row, "문항제목"));
    if (isSpare(title)) {
      spare.push(title);
      continue;
    }
    const question = questionMap.get(track)?.get(title);
    require(question !== undefined, "UNMATCHED_QUESTION_TITLE", `${track}: Word 기준에 없는 문항 제목이 있습니다.`);
    let mine = responses.get(email);
    if (!mine) responses.set(email, (mine = new Map()));
    require(!mine.has(title), "DUPLICATE_RESPONSE", "동일 응시자의 문항 성적이 중복되었습니다.");
    const score = number(at(row, "획득점수"), `${email} 「${title}」 획득점수`, 0, question!.max);
    const flag = text(at(row, "정오답"));
    require((flag === "정답" || flag === "오답") && (flag === "정답") === score.eq(question!.max), "CORRECT_FLAG_MISMATCH", "문항의 정오답과 획득점수가 일치하지 않습니다.");
    mine.set(title, { question: question!, earned: score, correct: score.eq(question!.max) });
  }
  if (spare.length > 0) {
    const titles = [...new Set(spare)];
    const shown = titles.slice(0, 10).map((title) => `「${title}」`).join(", ") + (titles.length > 10 ? ` 외 ${titles.length - 10}개` : "");
    addWarning(warnings, "SPARE_QUESTION_SKIPPED", `제목이 [예비]로 시작하는 문항(${shown})은 채점에서 제외했습니다. 배점 합계와 점수에는 쓰이지 않습니다.`, spare.length);
  }

  const certs = new Map<string, string[]>();
  const acquired = new Map<string, string>();
  const acquiredKey = (email: string, certificate: string) => `${email}\x1f${certificate}`;
  const certificateRows = dataOf("certificates");
  let certificateNo = 0;
  for (const row of certificateRows) {
    if ((certificateNo++ & 255) === 0) yield { stage: "certificates", done: certificateNo - 1, total: certificateRows.length };
    const email = normalizeEmail(at(row, "이메일"));
    require(hrByEmail.has(email), "UNMATCHED_CERTIFICATE_EMPLOYEE", "자격증의 이메일이 인사 정보와 매칭되지 않습니다.");
    const name = text(at(row, "자격증명"));
    const held = certs.get(email);
    if (held) held.push(name);
    else certs.set(email, [name]);
    const day = cellOf(row, "취득일");
    if (day !== null) acquired.set(acquiredKey(email, name), parseDate(day, "자격증 취득일").isoformat());
  }
  const recognized = new Map<string, Set<string>>();
  for (const row of lookup(criteria, "RecognizedCertificates")) {
    const track = text(at(row, "직무분야"));
    const name = text(at(row, "자격증명"));
    const names = recognized.get(track);
    if (names) names.add(name);
    else recognized.set(track, new Set([name]));
  }
  const recognizedSorted: [string, string][] = [];
  for (const track of [...recognized.keys()].sort(compareStr)) {
    for (const name of [...recognized.get(track)!].sort(compareStr)) recognizedSorted.push([track, name]);
  }
  const isRecognized = (track: string, certificate: string): boolean => recognized.get(track)?.has(certificate) ?? false;
  const window: [string, string] = [`${String(year - 1).padStart(4, "0")}-01-01`, `${String(year).padStart(4, "0")}-11-30`];
  const inWindow = (email: string, certificate: string): boolean => {
    const day = acquired.get(acquiredKey(email, certificate));
    return day === undefined || (window[0] <= day && day <= window[1]);
  };

  let practice = unique(dataOf("vibe"), "이메일", "바이브", normalizeEmail);
  for (const email of practice.keys()) require(applicants.has(email), "UNEXPECTED_VIBE_EMPLOYEE", "바이브 성적에 신청정보에 없는 이메일이 있습니다.");
  const ignored = new Set([...practice.keys()].filter((email) => !vibeTracks.has(text(at(applicants.get(email)!, "직무분야")))));
  if (ignored.size > 0) {
    addWarning(
      warnings,
      "VIBE_ROW_IGNORED",
      vibeOn
        ? "바이브 비대상 직무분야 신청자의 바이브 행을 무시했습니다. 점수에는 영향이 없습니다."
        : `${year}년은 바이브코딩을 반영하지 않아 바이브 행을 무시했습니다. 점수에는 영향이 없습니다.`,
      ignored.size,
    );
  }
  practice = new Map([...practice].filter(([email]) => !ignored.has(email)));
  for (const [email, row] of practice) {
    const status = text(at(row, "진행상태"));
    require(status === "응시완료" || status === "미진행", "INVALID_VIBE_STATUS", "바이브 진행상태를 확인해 주세요.");
    const hasScore = text(cellOf(row, "바이브점수")) !== "";
    require((status === "응시완료") === hasScore, "VIBE_SCORE_STATUS_MISMATCH", "바이브 점수와 진행상태가 일치하지 않습니다.");
    if (hasScore) number(at(row, "바이브점수"), `${email} 바이브점수(인사 파일의 20점 만점 값)`, 0, VIBE_MAX);
  }
  const comparison = unique(data.get("comparison") ?? [], "이메일", "대조 결과", normalizeEmail);
  if (data.has("comparison")) {
    require(
      comparison.size === participants.size && [...comparison.keys()].every((email) => participants.has(email)),
      "COMPARISON_PARTICIPANT_MISMATCH",
      "대조용 results와 응시자 목록이 다릅니다.",
    );
  }

  const candidates: JsonObject[] = [];
  const evidence: JsonObject[] = [];
  const normalizedResponses: JsonObject[] = [];
  let totalsMatch = true;
  const gradeRank = new Map([
    ["무등급", 0],
    ["Basic", 1],
    ["Advanced", 2],
    ["Expert", 3],
  ]);
  const halfUpChanges = (weighted: Dec, combined: Dec, bonusPoints: Dec): boolean => {
    const halfUp = (value: Dec): Dec => value.quantize(exponent, "HALF_UP");
    const oldWeighted = halfUp(weighted);
    const oldCombined = oldWeighted.add(combined.sub(weighted));
    const oldRawTotal = halfUp(oldCombined.add(bonusPoints));
    const rawTotal = combined.add(bonusPoints);
    const old = [oldWeighted, oldCombined, oldRawTotal, roundFinal(minDec(cap, oldRawTotal))];
    const fresh = [roundScore(weighted), roundScore(combined), roundScore(rawTotal), roundFinal(minDec(cap, rawTotal))];
    return old.some((value, index) => !value.eq(fresh[index]!)) || grade(old[3]!) !== grade(fresh[3]!);
  };

  let candidateNo = 0;
  for (const [email, participant] of participants) {
    if (candidateNo % 10 === 0) yield { stage: "candidates", done: candidateNo, total: participants.size };
    else yield;
    candidateNo++;
    const person = hrByEmail.get(email)!;
    const personId = keys.get(email)!;
    const employeeNo = lookup(employeeNumbers, email);
    require(applicants.has(email), "UNMATCHED_APPLICATION", "응시자의 이메일이 신청정보와 매칭되지 않습니다.");
    const track = text(at(applicants.get(email)!, "직무분야"));
    const answered = [...(responses.get(email)?.values() ?? [])];
    require(answered.length === lookup(byTrack, track).length, "MISSING_RESPONSE", `${email}: 문항 성적이 누락되었습니다.`);
    require(compareDates(parseDate(at(participant, "응시일"), "응시일"), examDate) === 0, "EXAM_DATE_MISMATCH", "응시자와 운영 기준의 응시일이 다릅니다.");
    const mainRaw = sumDec(answered.map((row) => row.earned));
    const reasons: JsonObject[] = [];
    if (!mainRaw.eq(number(at(participant, "본진단총점"), "응시자 총점"))) {
      reasons.push({ code: "TOTAL_SCORE_MISMATCH", kind: "데이터 이상", detail: "문항 합계와 응시자 총점이 다릅니다." });
      totalsMatch = false;
    }
    if (comparison.size > 0 && !mainRaw.eq(number(at(lookup(comparison, email), "본진단총점"), "대조 총점"))) {
      reasons.push({ code: "COMPARISON_TOTAL_MISMATCH", kind: "데이터 이상", detail: "대조용 results 총점이 다릅니다." });
      totalsMatch = false;
    }
    const isVibe = lookup(trackVibe, track);
    const practiceRow = practice.get(email);
    if (isVibe && practiceRow === undefined) {
      reasons.push({ code: "MISSING_VIBE_STATUS", kind: "판정 불가", detail: "바이브 응시 또는 미진행 기록이 없습니다." });
    }
    const vibePoints: Dec | null =
      practiceRow !== undefined && text(cellOf(practiceRow, "바이브점수")) !== ""
        ? number(at(practiceRow, "바이브점수"), `${email} 바이브점수`, 0, VIBE_MAX)
        : isVibe
          ? missingVibe
          : null;
    const weighted = mainRaw.mul(lookup(weights, track));
    const combined = weighted.add(isVibe ? vibePoints! : Dec.fromInt(0));
    // 보유 자격증은 06 시트 행 순서 그대로 쓴다(같은 이름은 처음 것만). 결과지의 자격증 이름 순서가 인사 파일 「가점 반영 자격증」에 적힌 순서다(J98)
    const heldCerts = [...new Set(certs.get(email) ?? [])];
    const counted = new Set(heldCerts.filter((certificate) => isRecognized(track, certificate) && inWindow(email, certificate)));
    const bonus = counted.size > 0 ? bonusValue : Dec.fromInt(0);
    for (const [certificate, name] of certificateNameMismatches(
      track,
      heldCerts.filter((item) => inWindow(email, item)),
      recognized,
      recognizedSorted,
    )) {
      reasons.push({
        code: "CERTIFICATE_NAME_MISMATCH",
        kind: "데이터 이상",
        detail: `자격증명 「${certificate}」: 인정 자격증 「${name}」의 표기와 다릅니다. 같은 자격증이면 가점 대상입니다.`,
      });
    }
    const rawTotal = combined.add(bonus);
    const final = roundFinal(minDec(cap, rawTotal));
    const currentGrade = grade(final);
    let effectiveGrade = currentGrade;
    if (rounding === "ROUND_HALF_UP" && halfUpChanges(weighted, combined, bonus)) {
      addWarning(
        warnings,
        "ROUNDING_SETTING_OVERRIDDEN",
        "기준표의 rounding=ROUND_HALF_UP은 쓰이지 않습니다(결정 A2 · J113: 중간 점수는 버림, 최종점수만 소수 첫째 자리 반올림). 이 설정이었다면 점수나 등급이 달라질 응시자 수입니다.",
      );
    }
    const history: JsonObject[] = [];
    let retention: string | null = null;
    for (const row of applications.get("History") ?? []) {
      if (normalizeEmail(cellOf(row, "이메일")) !== email || text(cellOf(row, "직무분야")) !== track) continue;
      const priorDate = parseDate(at(row, "응시일"), "과거 응시일");
      const expires = parseDate(at(row, "유효만료일"), "과거 등급 만료일");
      const priorGrade = text(at(row, "등급"));
      require(gradeRank.has(priorGrade) && compareDates(priorDate, examDate) < 0 && compareDates(priorDate, expires) < 0, "INVALID_HISTORY", "과거 등급·응시일·유효만료일을 확인해 주세요.");
      require(ordinal(expires) - ordinal(priorDate) <= retentionDays, "INVALID_HISTORY_VALIDITY", `과거 등급의 유효기간이 ${rules ? rules.years : 2}년을 초과합니다.`);
      history.push({ year: priorDate.year, score: number(at(row, "점수"), "과거 점수"), grade: priorGrade });
      if (compareDates(expires, examDate) >= 0 && gradeRank.get(priorGrade)! > gradeRank.get(effectiveGrade)!) {
        effectiveGrade = priorGrade;
        retention = `${expires.isoformat()}까지 유효한 기존 ${priorGrade} 유지`;
      }
    }
    const grouped = new Map<string, Response[]>();
    for (const response of answered) {
      const question = response.question;
      const list = grouped.get(question.skill);
      if (list) list.push(response);
      else grouped.set(question.skill, [response]);
      normalizedResponses.push({ employeeId: personId, questionKey: question.key!, earned: response.earned, correct: response.correct });
    }
    const skills: JsonObject[] = [];
    const order = skillOrder.get(track);
    const ordered = [...grouped];
    if (order !== undefined && order.size > 0) ordered.sort((a, b) => lookup(order, a[0]) - lookup(order, b[0]));
    ordered.forEach(([skill, items], index) => {
      const earned = sumDec(items.map((item) => item.earned));
      const maximum = sumDec(items.map((item) => item.question.max));
      const rate = earned.mul(Dec.fromInt(100)).div(maximum);
      skills.push({
        code: String.fromCodePoint(65 + index),
        title: skill,
        earned,
        max: maximum,
        correctCount: items.filter((item) => item.correct).length,
        totalCount: items.length,
        rate: roundScore(rate),
        level: rate.ge(strengthMin) ? "강점" : rate.ge(focusMin) ? "집중 보완" : "최우선 보완",
        correctQuestions: items.filter((item) => item.correct).map((item) => item.question.title),
        wrongQuestions: items.filter((item) => !item.correct).map((item) => item.question.title),
        aiComment: "",
        ...(typedTracks.has(track) ? { breakdown: skillBreakdown(items) } : {}),
      });
      evidence.push({
        employeeId: personId,
        track,
        skill,
        rate: roundScore(rate),
        questions: items.map((item) => ({
          questionKey: item.question.key!,
          title: item.question.title,
          correct: item.correct,
          earned: item.earned,
          max: item.question.max,
          explanation: item.question.explanation,
          sourceFile: item.question.sourceFile,
          sourceTable: item.question.sourceTable,
        })),
      });
    });
    const nextThreshold = [...gradeTable].reverse().find(([minimum]) => minimum.gt(final));
    const correctCount = answered.filter((item) => item.correct).length;
    const target = targetGrade(at(person, "직급"), leaderOfRow(person));
    const profile: JsonObject = {};
    for (const column of PROFILE_COLUMNS) {
      if (person.has(column)) profile[column] = text(person.get(column));
    }
    const trend = [...history, { year: examDate.year, score: roundScore(final), grade: currentGrade }];
    trend.sort((a, b) => (a.year as number) - (b.year as number));
    candidates.push({
      id: personId,
      ...(employeeNo !== "" ? { employeeNo } : {}),
      name: text(at(person, "성명")),
      dept: text(at(person, "부서")),
      rank: text(at(person, "직급")),
      email,
      track,
      isVibeTrack: isVibe,
      examDate: examDate.isoformat(),
      mainExamRaw: mainRaw,
      mainExamWeighted: roundScore(weighted),
      vibeRaw: null,
      vibeConverted: vibePoints,
      vibeStatus: !isVibe ? "해당없음" : practiceRow !== undefined ? text(at(practiceRow, "진행상태")) : "미확인",
      combinedScore: roundScore(combined),
      certBonus: bonus,
      rawTotalBeforeCap: roundScore(rawTotal),
      finalScore: roundScore(final),
      finalGrade: currentGrade,
      effectiveGrade,
      ...(retention !== null ? { retentionNote: retention } : {}),
      nextGradeName: nextThreshold ? nextThreshold[1] : null,
      pointsToNextGrade: nextThreshold ? ceilScore(nextThreshold[0].sub(final)) : null,
      targetGrade: target,
      targetAchieved: GRADE_ORDER.indexOf(currentGrade) >= GRADE_ORDER.indexOf(target),
      totalQuestions: answered.length,
      correctQuestionsCount: correctCount,
      correctRate: roundScore(Dec.fromInt(correctCount).mul(Dec.fromInt(100)).div(Dec.fromInt(answered.length))),
      aiStatus: "초안",
      aiSummaryComment: "",
      strengthBullets: [],
      weaknessBullets: [],
      review: { required: reasons.length > 0, reasons },
      skills,
      certificates: heldCerts.map((certificate) => {
        const day = acquired.get(acquiredKey(email, certificate));
        const isCounted = counted.has(certificate);
        return {
          name: certificate,
          recognized: isCounted,
          bonusPoints: isCounted ? bonusValue : 0,
          note:
            isRecognized(track, certificate) && !isCounted
              ? `가점 제외: 취득일 ${day}, 인정 기간 ${window[0]} ~ ${window[1]}`
              : `인정 자격증 합산 가산점은 최대 ${bonusValue.normalize().toFixedString()}점`,
          ...(day !== undefined ? { acquiredDate: day } : {}),
        };
      }),
      profile,
      yearlyTrend: trend,
      recommendedCourse: "",
      monitoUrl: text(cellOf(participant, "Monito개인링크")),
      learningLoungeUrl: "",
      emailStatus: "발송대기",
    });
  }

  yield { stage: "candidates", done: participants.size, total: participants.size };
  const notTaken: JsonObject[] = [];
  let overlapped = 0;
  for (const [email, row] of notApplied) {
    if (applicants.has(email) || participants.has(email)) {
      overlapped += 1;
      continue;
    }
    notTaken.push({
      email,
      name: text(at(row, "성명")),
      dept: text(cellOf(row, "부서")),
      rank: text(cellOf(row, "직급")),
      track: text(cellOf(row, "직무분야")),
      leader: leaderOfRow(row),
      reason: "NOT_APPLIED",
      ...notTakenJudging(row),
    });
  }
  const noResult = [...applicants.keys()].filter((email) => !participants.has(email));
  for (const email of noResult) {
    const person = lookup(hrByEmail, email);
    notTaken.push({
      email,
      name: text(at(person, "성명")),
      dept: text(at(person, "부서")),
      rank: text(at(person, "직급")),
      track: text(at(lookup(applicants, email), "직무분야")),
      leader: leaderOfRow(person),
      reason: "NO_RESULT",
      ...notTakenJudging(person),
    });
  }
  if (noResult.length > 0) {
    addWarning(warnings, "APPLICANT_WITHOUT_RESULT", "신청정보에는 있으나 응시 결과가 없는 신청자가 있습니다. 채점하지 않고 미응시자(reason NO_RESULT)로 내보냈습니다.", noResult.length);
  }
  if (overlapped > 0) {
    addWarning(warnings, "NOT_APPLIED_OVERLAP", "NotApplied 시트의 이메일이 신청정보 또는 응시자에도 있습니다. 신청·응시 기록이 있는 사람이므로 미응시자(NOT_APPLIED)로 내보내지 않았습니다.", overlapped);
  }
  const scoredTracks = new Set(candidates.map((candidate) => candidate.track as string));
  const idle = [...tracks.keys()].filter((track) => !scoredTracks.has(track));
  if (idle.length > 0) {
    addWarning(warnings, "TRACK_WITHOUT_PARTICIPANTS", `응시자가 한 명도 없는 직무분야가 있습니다(${idle.map((track) => `「${track}」`).join(", ")}). 그 분야의 결과는 만들어지지 않습니다.`, idle.length);
  }
  const registered = new Set(expectedRows.map((row) => `${text(at(row, "source_type"))}\x1f${text(at(row, "sheet"))}`));
  if (applications.has("NotApplied") && !registered.has("applications\x1fNotApplied")) {
    addWarning(warnings, "NOT_APPLIED_UNREGISTERED", "applications 파일에 NotApplied 시트가 있으나 운영 기준표 ExpectedRows에 등재되어 있지 않아 행 수를 확인하지 못했습니다. 있는 행은 그대로 읽었습니다.");
  }
  const contentHash = sha256Text(
    dumps(
      manifest.map((entry) => ({ ...entry })),
      { ensureAscii: true, sortKeys: true },
    ),
  );
  const result: JsonObject = {
    schemaVersion: "contoso-processing-v1",
    batchKey,
    runId: options.runId ? options.runId : contentHash.slice(0, 32),
    inputHash: contentHash,
    criteriaVersion: text(setting("criteria_version")),
    demoOnly,
    rulesVersion: rules ? rules.version : null,
    completedStep: 3,
    status: "awaiting-diagnosis",
    manifest: manifest as unknown as JsonOut,
    validation: { employeeUnmatched: 0, questionUnmatched: 0, rowCountsMatch: true, totalsMatch },
    questions: questions as unknown as JsonOut,
    responses: normalizedResponses,
    candidates,
    diagnosticEvidence: evidence,
  };
  if (skillDefinitions.size > 0) result.skillDefinitions = skillDefinitions as unknown as JsonOut;
  if (notTaken.length > 0) result.notTaken = notTaken;
  if (warnings.length > 0) result.warnings = warnings as unknown as JsonOut;
  return result;
}
