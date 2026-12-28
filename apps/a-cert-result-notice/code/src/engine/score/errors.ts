// process_inputs.py의 InputError(code, detail)와 run_error.py(실패 보고 모양)를 그대로 옮긴다.

export class ScoreError extends Error {
  code: string;
  /** 파이썬이 예외 객체를 detail로 넘길 때 쓰는 고정 문장(run_error.EXCEPTION_SENTENCES). 문장 detail이면 비운다 */
  sentence: string | null;
  constructor(code: string, detail: string, sentence: string | null = null) {
    super(detail);
    this.name = "ScoreError";
    this.code = code;
    this.sentence = sentence;
  }
  get detail(): string {
    return this.message;
  }
  /** run_error.failure(code, detail): stderr에 쓰던 JSON 한 줄과 같은 내용 */
  failure(): { status: "failed"; code: string; detail: string; runError: string } {
    return failureOf(this.code, this.message, this.sentence);
  }
}

export const JSON_SENTENCE = "파일이 올바른 JSON 형식이 아닙니다.";

export function require(condition: unknown, code: string, detail: string): asserts condition {
  if (!condition) throw new ScoreError(code, detail);
}

const RUN_ERROR_LIMIT = 120;
const FALLBACK_SENTENCE = "처리를 끝내지 못했습니다. 검증 로그의 상세 사유를 확인해 주세요.";
const LEADING_CODE = /^\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\] /;
const SYSTEM_TEXT = [/\[Errno \d+\].*$/, /[A-Z][^:\n]*: line \d+ column \d+ \(char \d+\)/, /'[\w-]+' codec can't .*$/, /[A-Za-z]:\\[^\s'"]*/];
const PY_SPACE = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

function splitWords(value: string): string[] {
  return value.split(PY_SPACE).filter((word) => word !== "");
}

function plainSentence(detail: string): string {
  const text = splitWords(detail).join(" ");
  let cleaned = text;
  for (const pattern of SYSTEM_TEXT) cleaned = cleaned.replace(pattern, "");
  if (cleaned === text) return text;
  cleaned = splitWords(cleaned).join(" ").replace(/[\s:,;(]+$/, "");
  return cleaned + (cleaned.endsWith(".") || cleaned === "" ? "" : ".");
}

export function runErrorOf(code: string, detail: string, fixedSentence: string | null = null): string {
  let sentence = fixedSentence ?? plainSentence(detail);
  const inner = LEADING_CODE.exec(sentence);
  if (inner) {
    code = inner[1]!;
    sentence = sentence.slice(inner[0].length);
  }
  sentence = sentence || FALLBACK_SENTENCE;
  const prefix = `[${code}] `;
  const room = RUN_ERROR_LIMIT - Array.from(prefix).length;
  const letters = Array.from(sentence);
  if (letters.length > room) sentence = letters.slice(0, room - 1).join("").replace(/[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/, "") + "…";
  return prefix + sentence;
}

export function failureOf(code: string, detail: string, fixedSentence: string | null = null): { status: "failed"; code: string; detail: string; runError: string } {
  return { status: "failed", code, detail, runError: runErrorOf(code, detail, fixedSentence) };
}

/** Python의 KeyError(없는 열 이름). main이 MISSING_COLUMN으로 바꾼다. */
export class MissingKeyError extends Error {
  key: string;
  constructor(key: string) {
    super(pyStrRepr(key));
    this.name = "MissingKeyError";
    this.key = key;
  }
}

export function pyStrRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === quote || ch === "\\") out += "\\" + ch;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (cp < 0x20 || cp === 0x7f) out += "\\x" + cp.toString(16).padStart(2, "0");
    else out += ch;
  }
  return quote + out + quote;
}
