// 정본 run_error.py의 포팅: Run 행의 RunError에 그대로 쓰는 "[코드] 쉬운 문장"(전체 120자 이내).

export const RUN_ERROR_LIMIT = 120;
export const FALLBACK_SENTENCE = "처리를 끝내지 못했습니다. 검증 로그의 상세 사유를 확인해 주세요.";
const LEADING_CODE = /^\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\] /;
// 파이썬 str.split()이 공백으로 보는 글자와 같다
const SPACES = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const SPACE_RUN = new RegExp(`[${SPACES}]+`, "gu");
const TRAILING = new RegExp(`[${SPACES}:,;(]+$`, "u");
const TRAILING_SPACE = new RegExp(`[${SPACES}]+$`, "u");
const SYSTEM_TEXT = [
  /\[Errno \p{Nd}+\].*$/u,
  /[A-Z][^:\n]*: line \p{Nd}+ column \p{Nd}+ \(char \p{Nd}+\)/u,
  /'[\p{L}\p{N}_-]+' codec can't .*$/u,
  /[A-Za-z]:\\[^\s'"]*/u,
];

function oneLine(text: string): string {
  return text.replace(SPACE_RUN, " ").replace(/^ | $/gu, "");
}

export function plainSentence(detail: unknown): string {
  if (detail instanceof SyntaxError) return "파일이 올바른 JSON 형식이 아닙니다.";
  const text = oneLine(detail instanceof Error ? detail.message : String(detail));
  let cleaned = text;
  for (const pattern of SYSTEM_TEXT) cleaned = cleaned.replace(pattern, "");
  if (cleaned === text) return text;
  cleaned = oneLine(cleaned).replace(TRAILING, "");
  return cleaned + (cleaned.endsWith(".") || !cleaned ? "" : ".");
}

export function runError(code: string, detail: unknown): string {
  let sentence = plainSentence(detail);
  const inner = LEADING_CODE.exec(sentence);
  if (inner) {
    code = inner[1] as string;
    sentence = sentence.slice(inner[0].length);
  }
  sentence = sentence || FALLBACK_SENTENCE;
  const prefix = `[${code}] `;
  const room = RUN_ERROR_LIMIT - prefix.length;
  const points = [...sentence];
  if (points.length > room) sentence = `${points.slice(0, room - 1).join("").replace(TRAILING_SPACE, "")}…`;
  return prefix + sentence;
}

export interface Failure { status: "failed"; code: string; detail: string; runError: string }

export function failure(code: string, detail: unknown): Failure {
  return { status: "failed", code, detail: detail instanceof Error ? detail.message : String(detail), runError: runError(code, detail) };
}
