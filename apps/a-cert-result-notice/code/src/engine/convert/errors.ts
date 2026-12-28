// 변환기 공통 오류. 메시지는 Python 원본과 같은 한국어 문구를 쓴다.

// 실패 원인 파일의 역할. quiz · results · links는 standardNames.MONITO_KINDS와 같은 이름이다 (결정기록 J92)
export type FaultRole = "quiz" | "results" | "links" | "word" | "hr" | "mapping" | "criteria" | "core" | "alias";
// single: 그 파일 하나만 고치면 된다. cross: 두 파일 이상이 서로 맞지 않는다
export type FaultKind = "single" | "cross";
// open 열기 · 암호 · 손상, shape 시트 · 열, value 값, missing 파일 없음, duplicate 최신 후보 여러 개,
// roster Monito 결과 ↔ 인사 파일, set Monito 문항 ↔ Word Set, questions Monito 점수 열 ↔ Word 문항,
// mapping Word 문항 ↔ 매핑표, skills 매핑표 스킬 ↔ 핵심스킬 정의, name 결과 파일 이름 ↔ 고른 분야
export type FaultTopic = "open" | "shape" | "value" | "missing" | "duplicate" | "roster" | "set" | "questions" | "mapping" | "skills" | "name";
export interface FaultFile { role?: FaultRole; name?: string }
export interface FaultHint { kind: FaultKind; topic: FaultTopic; files: FaultFile[] }

export class ConversionError extends Error {
  // 실패 지점이 아는 원인 파일 · 종류. 모르면 undefined (화면은 「원인 파일을 특정하지 못했습니다」)
  fault?: FaultHint;
  constructor(message: string, fault?: FaultHint) {
    super(message);
    this.name = "ConversionError";
    if (fault) this.fault = fault;
  }
}

// 입력 폴더에 찾는 파일이 없다 (여러 후보가 겹치는 경우와 구분해 선택 입력의 경고 처리에 쓴다)
export class MissingFileError extends ConversionError {
  constructor(message: string, fault?: FaultHint) {
    super(message, fault);
    this.name = "MissingFileError";
  }
}

// 엑셀에 찾는 이름의 시트가 없다. 매핑표처럼 다른 파일(Word Set)이 시트 이름을 정하면 호출한 쪽이 원인을 파일 간 맞춤 문제로 바꾼다
export class MissingSheetError extends ConversionError {
  constructor(message: string, fault?: FaultHint) {
    super(message, fault);
    this.name = "MissingSheetError";
  }
}

// 원인 정보가 아직 없는 오류에만 원인을 붙인다(안쪽 실패 지점이 붙인 더 정확한 원인을 덮지 않는다)
export function withFault<T>(fault: FaultHint, body: () => T): T {
  try {
    return body();
  } catch (error) {
    if (error instanceof ConversionError && !error.fault) error.fault = fault;
    throw error;
  }
}

export const single = (topic: FaultTopic, ...files: FaultFile[]): FaultHint => ({ kind: "single", topic, files });
export const cross = (topic: FaultTopic, ...files: FaultFile[]): FaultHint => ({ kind: "cross", topic, files });

// process_inputs.InputError
export class InputError extends Error {
  code: string;
  detail: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.name = "InputError";
    this.code = code;
    this.detail = detail;
  }
}

export function require(condition: unknown, code: string, detail: string): void {
  if (!condition) throw new InputError(code, detail);
}

// core_skill_definitions.CoreSkillDefinitionError
export class CoreSkillDefinitionError extends Error {
  code: string;
  detail: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.name = "CoreSkillDefinitionError";
    this.code = code;
    this.detail = detail;
  }
}

// run_error.failure(code, detail) 모양: {status:"failed", code, detail, runError}
export class ConvertSourcesError extends Error {
  code: string;
  detail: string;
  runError: string;
  constructor(code: string, detail: string, cause?: unknown) {
    super(detail, cause === undefined ? undefined : { cause });
    this.name = "ConvertSourcesError";
    this.code = code;
    this.detail = detail;
    this.runError = runErrorOf(code, detail);
  }
}

const RUN_ERROR_LIMIT = 120;
const FALLBACK_SENTENCE = "처리를 끝내지 못했습니다. 검증 로그의 상세 사유를 확인해 주세요.";
const LEADING_CODE = /^\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\] /;
const SYSTEM_TEXT = [
  /\[Errno \d+\].*$/u,
  /[A-Z][^:\n]*: line \d+ column \d+ \(char \d+\)/u,
  /'[\w-]+' codec can't .*$/u,
  /[A-Za-z]:\\[^\s'"]*/u,
];
const WS = /[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

function collapse(value: string): string {
  return value.split(WS).filter(Boolean).join(" ");
}

// run_error.plain_sentence / run_error 와 같은 규칙 (예외 객체 종류별 고정 문장은 이 변환기에서 쓰지 않는다)
export function runErrorOf(code: string, detail: string): string {
  const text = collapse(String(detail));
  let cleaned = text;
  for (const pattern of SYSTEM_TEXT) cleaned = cleaned.replace(pattern, "");
  let sentence = text;
  if (cleaned !== text) {
    cleaned = collapse(cleaned).replace(/[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000:,;(]+$/u, "");
    sentence = cleaned + (cleaned.endsWith(".") || !cleaned ? "" : ".");
  }
  let useCode = code;
  const inner = LEADING_CODE.exec(sentence);
  if (inner) {
    useCode = inner[1];
    sentence = sentence.slice(inner[0].length);
  }
  sentence = sentence || FALLBACK_SENTENCE;
  const prefix = `[${useCode}] `;
  const room = RUN_ERROR_LIMIT - prefix.length;
  if (sentence.length > room) sentence = sentence.slice(0, room - 1).trimEnd() + "…";
  return prefix + sentence;
}
