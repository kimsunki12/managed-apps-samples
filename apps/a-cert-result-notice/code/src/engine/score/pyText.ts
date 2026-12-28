// Python 문자열·값 의미를 그대로 옮기는 작은 도구. process_inputs.py의 text() 등이 쓰는 규칙을 JS에서 재현한다.

// str.strip() · str.split() · \s 가 공백으로 보는 문자(JS의 trim과 다르다: U+FEFF 제외, \x1c-\x1f · \x85 포함)
const PY_SPACE_CHARS = "\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
const SPACE_SET = new Set(PY_SPACE_CHARS.split(""));

/** 정규식 문자 클래스 안에 넣는 같은 공백 집합(Python re의 \s와 같다) */
export const PY_SPACE_CLASS = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";

export function isPySpace(ch: string): boolean {
  return SPACE_SET.has(ch);
}

export function pyStrip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && SPACE_SET.has(value[start]!)) start++;
  while (end > start && SPACE_SET.has(value[end - 1]!)) end--;
  return value.slice(start, end);
}

export function pySplit(value: string): string[] {
  const words: string[] = [];
  let current = "";
  for (const ch of value) {
    if (SPACE_SET.has(ch)) {
      if (current) words.push(current);
      current = "";
    } else current += ch;
  }
  if (current) words.push(current);
  return words;
}

/** Python 문자열 비교(코드포인트 순서). JS의 < 는 UTF-16 코드 단위 순서라 BMP 위쪽 문자와 보충 문자에서 달라진다. */
export function compareStr(a: string, b: string): number {
  if (a === b) return 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(j)!;
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

export function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareStr);
}

export function nfkc(value: string): string {
  return value.normalize("NFKC");
}

/** str.casefold() 근사: 대문자로 올린 뒤 소문자로 내린다(ß→ss 등 전체 대소문자 접기와 같다). */
export function casefold(value: string): string {
  return value.toUpperCase().toLowerCase().replace(/ς/g, "σ");
}

/** Python repr(float)와 같은 글자: 최단 자릿수, 지수가 -4 이상 16 미만이면 고정 소수(정수값은 .0), 아니면 1e+16 · 1.5e-05 꼴. */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [mantissa, exponentText] = x.toExponential().split("e") as [string, string];
  const exponent = Number(exponentText);
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace("-", "").replace(".", "");
  let body: string;
  if (exponent >= -4 && exponent < 16) {
    if (exponent >= 0) {
      const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, "0");
      body = `${whole}.${digits.slice(exponent + 1) || "0"}`;
    } else {
      body = `0.${"0".repeat(-exponent - 1)}${digits}`;
    }
  } else {
    const sign = exponent < 0 ? "-" : "+";
    body = `${digits.slice(0, 1)}${digits.length > 1 ? `.${digits.slice(1)}` : ""}e${sign}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  return negative ? `-${body}` : body;
}

// ── 셀 값 ──
// 엑셀 셀·JSON 값의 Python 타입을 구분한다. 정수(int)는 bigint, 실수(float)는 PyFloat, 나머지는 null · boolean · string.

export class PyFloat {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  toString(): string {
    return floatRepr(this.value);
  }
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export class PyDate {
  year: number;
  month: number;
  day: number;
  constructor(year: number, month: number, day: number) {
    this.year = year;
    this.month = month;
    this.day = day;
  }
  isoformat(): string {
    return `${pad(this.year, 4)}-${pad(this.month, 2)}-${pad(this.day, 2)}`;
  }
  toString(): string {
    return this.isoformat();
  }
}

export class PyDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  microsecond: number;
  constructor(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, microsecond = 0) {
    this.year = year;
    this.month = month;
    this.day = day;
    this.hour = hour;
    this.minute = minute;
    this.second = second;
    this.microsecond = microsecond;
  }
  date(): PyDate {
    return new PyDate(this.year, this.month, this.day);
  }
  toString(): string {
    const base = `${pad(this.year, 4)}-${pad(this.month, 2)}-${pad(this.day, 2)} ${pad(this.hour, 2)}:${pad(this.minute, 2)}:${pad(this.second, 2)}`;
    return this.microsecond ? `${base}.${pad(this.microsecond, 6)}` : base;
  }
}

/** datetime.time / timedelta, 또는 오류 문자열(#VALUE!)이 아닌 그 밖의 읽기 결과. str() 표현만 필요하다. */
export class PyOpaque {
  private readonly repr: string;
  constructor(repr: string) {
    this.repr = repr;
  }
  toString(): string {
    return this.repr;
  }
}

/** JSON 배열 · 객체(Python list · dict). text()에 넣으면 숫자로 읽을 수 없는 글자가 된다. */
export class PyContainer {
  kind: "list" | "dict";
  constructor(kind: "list" | "dict") {
    this.kind = kind;
  }
  toString(): string {
    return this.kind === "list" ? "[...]" : "{...}";
  }
}

export type Cell = null | boolean | string | bigint | PyFloat | PyDate | PyDateTime | PyOpaque | PyContainer;

/** process_inputs.text(): NFKC 뒤 앞뒤 공백 제거. None은 빈 문자열. */
export function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  let raw: string;
  if (typeof value === "string") raw = value;
  else if (typeof value === "boolean") raw = value ? "True" : "False";
  else if (typeof value === "bigint") raw = value.toString();
  else raw = String(value);
  return pyStrip(nfkc(raw));
}
