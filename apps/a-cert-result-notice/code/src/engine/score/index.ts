// 채점 진입점. 표준 입력 파일 묶음(inputs/)에서 Python process_inputs.py가 만드는 normalized.full.json과 같은 결과를 만든다.

import { JSON_SENTENCE, MissingKeyError, ScoreError, failureOf } from "./errors.ts";
import { dumpsSteps, JsonDecodeError, loads, type JsonIn, type JsonOut } from "./pyJson.ts";
import { decodeUtf8, processInputsSteps, verifySourceManifestSteps, type JsonObject } from "./process.ts";
import { Dec } from "./decimal.ts";
import { PyFloat } from "./pyText.ts";
import { sha256TextSteps } from "./sha256.ts";
import { runAsync, runSync, type RunAsyncOptions, type RunStats, type ScoreProgress, type Steps } from "./steps.ts";

export { ScoreError } from "./errors.ts";
export type { JsonObject } from "./process.ts";
export type { RunStats, ScoreProgress } from "./steps.ts";

export type ScoreFiles = Map<string, Uint8Array> | Record<string, Uint8Array>;

export interface ScoreOptions {
  /** 선택한 업무 회차. 있으면 원본의 batch_key와 같아야 한다(WRONG_WORKSPACE) */
  batchKey?: string | null;
  /** 결과의 runId. 비우면 입력 해시의 앞 32자 */
  runId?: string | null;
  /** 업로드 명세(source-manifest.json)의 글자 또는 바이트. 주면 받은 파일과 대조한다 */
  sourceManifest?: string | Uint8Array | null;
  /** 진행 상황 알림. stage는 verify · load · responses · certificates · candidates · serialize-full · serialize-compact · hash */
  onProgress?: (progress: ScoreProgress) => void;
}

export interface ScoreAsyncOptions extends ScoreOptions, Pick<RunAsyncOptions, "sliceMs" | "yieldFn"> {}

export interface ScoreOutput {
  /** 결과 구조. 값은 Dec(소수) · bigint 또는 number(정수) · Map · 객체이며 dumps()로 JSON 글자가 된다 */
  tree: JsonObject;
  /** json.dumps(ensure_ascii=False, indent=2) 와 같은 글자(줄바꿈 LF, 끝에 줄바꿈 없음) */
  fullText: string;
  /** json.dumps(ensure_ascii=False, separators=(",", ":")) 와 같은 글자 */
  compactText: string;
  fullSha256: string;
  compactSha256: string;
}

export interface ScoreAsyncOutput extends ScoreOutput {
  /** 가장 길게 이어서 돈 동기 구간(maxSyncMs) · 양보 횟수 · 걸린 시간 */
  stats: RunStats;
}

export interface ScoreFailure {
  status: "failed";
  code: string;
  detail: string;
  runError: string;
}

/** main()의 except 분기: 알려진 실패는 같은 코드로, 원본이 오류로 끝났을 만한 예외는 UNEXPECTED_ERROR로 돌려준다 */
export function toScoreError(error: unknown): ScoreError {
  if (error instanceof ScoreError) return error;
  if (error instanceof MissingKeyError) return new ScoreError("MISSING_COLUMN", error.message);
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new ScoreError("UNEXPECTED_ERROR", detail);
}

function asFileMap(inputs: ScoreFiles): Map<string, Uint8Array> {
  return inputs instanceof Map ? inputs : new Map(Object.entries(inputs));
}

function readManifest(source: string | Uint8Array): JsonIn {
  try {
    return loads(typeof source === "string" ? source : decodeUtf8(source));
  } catch (error) {
    if (error instanceof JsonDecodeError) throw new ScoreError("INVALID_SOURCE_MANIFEST", error.message, JSON_SENTENCE);
    throw error;
  }
}

/** scoreInputs와 scoreInputsAsync가 함께 쓰는 한 벌의 계산. 양보 지점과 진행 상황이 들어 있다 */
function* scoreSteps(inputs: ScoreFiles, options: ScoreOptions): Steps<ScoreOutput> {
  const files = asFileMap(inputs);
  if (options.sourceManifest !== undefined && options.sourceManifest !== null) {
    yield* verifySourceManifestSteps(files, readManifest(options.sourceManifest));
  }
  const tree = yield* processInputsSteps(files, { expectedBatch: options.batchKey, runId: options.runId });
  const fullText = yield* dumpsSteps(tree, { ensureAscii: false, indent: 2 }, "serialize-full");
  const compactText = yield* dumpsSteps(tree, { ensureAscii: false, separators: [",", ":"] }, "serialize-compact");
  yield { stage: "hash", done: 0, total: 2 };
  const fullSha256 = yield* sha256TextSteps(fullText);
  yield { stage: "hash", done: 1, total: 2 };
  const compactSha256 = yield* sha256TextSteps(compactText);
  yield { stage: "hash", done: 2, total: 2 };
  return { tree, fullText, compactText, fullSha256, compactSha256 };
}

/** 채점 결과 한 벌을 만든다. 실패하면 ScoreError를 던진다(code는 Python과 같다) */
export function scoreInputs(inputs: ScoreFiles, options: ScoreOptions = {}): ScoreOutput {
  try {
    return runSync(scoreSteps(inputs, options), options.onProgress);
  } catch (error) {
    throw toScoreError(error);
  }
}

/**
 * scoreInputs와 같은 결과(글자 · 해시 · 오류 코드가 모두 같다)를 만들되, 큰 단계 사이마다 브라우저에 양보해 화면이 멎지 않게 한다.
 * 동기 구간 하나가 sliceMs(기본 16ms)를 넘기지 않도록 다음 양보 지점에서 양보한다. 실패하면 ScoreError로 거부된다.
 */
export async function scoreInputsAsync(inputs: ScoreFiles, options: ScoreAsyncOptions = {}): Promise<ScoreAsyncOutput> {
  try {
    const { value, stats } = await runAsync(scoreSteps(inputs, options), { sliceMs: options.sliceMs, yieldFn: options.yieldFn, onProgress: options.onProgress });
    return { ...value, stats };
  } catch (error) {
    throw toScoreError(error);
  }
}

/** 던지지 않는 형태. 실패하면 stderr에 쓰던 JSON과 같은 모양을 돌려준다 */
export function tryScoreInputs(inputs: ScoreFiles, options: ScoreOptions = {}): { ok: true; output: ScoreOutput } | { ok: false; failure: ScoreFailure } {
  try {
    return { ok: true, output: scoreInputs(inputs, options) };
  } catch (error) {
    const failure = toScoreError(error);
    return { ok: false, failure: failureOf(failure.code, failure.detail, failure.sentence) };
  }
}

/** tryScoreInputs의 비동기 형태 */
export async function tryScoreInputsAsync(
  inputs: ScoreFiles,
  options: ScoreAsyncOptions = {},
): Promise<{ ok: true; output: ScoreAsyncOutput } | { ok: false; failure: ScoreFailure }> {
  try {
    return { ok: true, output: await scoreInputsAsync(inputs, options) };
  } catch (error) {
    const failure = toScoreError(error);
    return { ok: false, failure: failureOf(failure.code, failure.detail, failure.sentence) };
  }
}

/** 결과 구조를 일반 JS 값(숫자 · 배열 · 객체)으로 바꾼다. 정수와 실수의 구분은 사라진다 */
export function toPlain(value: JsonOut): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Dec) return value.toNumber();
  if (value instanceof PyFloat) return value.value;
  if (Array.isArray(value)) return value.map(toPlain);
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return Object.fromEntries(entries.map(([key, item]) => [key, toPlain(item)]));
}
