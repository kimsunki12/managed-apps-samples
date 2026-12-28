// process_inputs.py의 공통 도구: 숫자 · 날짜 · 이메일 · 고유키 · 필수 열 검사. 오류 코드와 한국어 메시지는 원본과 같다.

import type { Row } from "./coreSkills.ts";
import { Dec, sumDec } from "./decimal.ts";
import { MissingKeyError, ScoreError, require } from "./errors.ts";
import { casefold, compareStr, isPySpace, PY_SPACE_CLASS, PyDate, PyDateTime, PyFloat, pySplit, text, type Cell } from "./pyText.ts";
import { sha256Text } from "./sha256.ts";

export type { Row };

/** dict[key]: 없는 열은 KeyError(main이 MISSING_COLUMN으로 바꾼다) */
export function at(row: Row, key: string): Cell {
  const value = row.get(key);
  if (value === undefined) throw new MissingKeyError(key);
  return value;
}

/** dict.get(key) */
export function get(row: Row, key: string): Cell {
  return row.get(key) ?? null;
}

export function lookup<V>(map: Map<string, V>, key: string): V {
  const value = map.get(key);
  if (value === undefined) throw new MissingKeyError(key);
  return value;
}

// ── 숫자 ──

export function number(value: Cell, label: string, minimum: Dec | number = 0, maximum: Dec | number = 100): Dec {
  if (typeof value === "boolean") throw new ScoreError("INVALID_NUMBER", `${label}: 숫자가 아닙니다.`);
  const parsed = Dec.parse(text(value));
  if (parsed === null) throw new ScoreError("INVALID_NUMBER", `${label}: 숫자가 아닙니다.`);
  const min = minimum instanceof Dec ? minimum : Dec.fromInt(minimum);
  const max = maximum instanceof Dec ? maximum : Dec.fromInt(maximum);
  require(parsed.finite && min.le(parsed) && parsed.le(max), "NUMBER_OUT_OF_RANGE", `${label}: ${show(minimum)}~${show(maximum)} 범위여야 합니다.`);
  return parsed;
}

function show(value: Dec | number): string {
  return value instanceof Dec ? value.toString() : String(value);
}

/** int(value): 파이썬 int()가 받아들이는 값만. 그 밖에는 ValueError · TypeError에 해당하는 오류 */
export function pyInt(value: Cell): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1n : 0n;
  if (value instanceof PyFloat) {
    if (!Number.isFinite(value.value)) throw new Error("cannot convert float NaN or infinity to integer");
    return BigInt(Math.trunc(value.value));
  }
  if (typeof value === "string") {
    let ascii = "";
    for (const ch of value) {
      if (isPySpace(ch)) ascii += " ";
      else if (/\p{Nd}/u.test(ch)) ascii += digitValue(ch);
      else ascii += ch;
    }
    const trimmed = ascii.replace(/^ +| +$/g, "");
    if (!/^[+-]?[0-9]+(?:_[0-9]+)*$/.test(trimmed)) throw new Error(`invalid literal for int() with base 10: ${JSON.stringify(value)}`);
    return BigInt(trimmed.replace(/_/g, ""));
  }
  throw new Error("int() argument must be a string, a bytes-like object or a real number");
}

function digitValue(ch: string): string {
  const own = ch.codePointAt(0)!;
  let start = own;
  while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
  return String((own - start) % 10);
}

export { sumDec };

// ── 날짜 ──

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DAYS_BEFORE_MONTH = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

function isLeap(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeap(year) ? 29 : DAYS_IN_MONTH[month - 1]!;
}

function daysBeforeYear(year: number): number {
  const y = year - 1;
  return y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
}

/** date.toordinal() */
export function ordinal(date: PyDate): number {
  return daysBeforeYear(date.year) + DAYS_BEFORE_MONTH[date.month]! + (date.month > 2 && isLeap(date.year) ? 1 : 0) + date.day;
}

function fromOrdinal(ord: number): PyDate {
  let n = ord - 1;
  const n400 = Math.floor(n / 146097);
  n -= n400 * 146097;
  let year = n400 * 400 + 1;
  const n100 = Math.floor(n / 36524);
  n -= n100 * 36524;
  const n4 = Math.floor(n / 1461);
  n -= n4 * 1461;
  const n1 = Math.floor(n / 365);
  n -= n1 * 365;
  year += n100 * 100 + n4 * 4 + n1;
  if (n1 === 4 || n100 === 4) return new PyDate(year - 1, 12, 31);
  const leapYear = n1 === 3 && (n4 !== 24 || n100 === 3);
  let month = (n + 50) >> 5;
  let preceding = DAYS_BEFORE_MONTH[month]! + (month > 2 && leapYear ? 1 : 0);
  if (preceding > n) {
    month -= 1;
    preceding -= DAYS_IN_MONTH[month - 1]! + (month === 2 && leapYear ? 1 : 0);
  }
  return new PyDate(year, month, n - preceding + 1);
}

export function compareDates(a: PyDate, b: PyDate): number {
  return ordinal(a) - ordinal(b);
}

function makeDate(year: number, month: number, day: number): PyDate | null {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return new PyDate(year, month, day);
}

function digitsAt(value: string, start: number, count: number): number | null {
  const part = value.slice(start, start + count);
  return part.length === count && /^[0-9]+$/.test(part) ? Number(part) : null;
}

function isoWeekDate(year: number, week: number, day: number): PyDate | null {
  if (year < 1 || year > 9999) return null;
  if (week <= 0 || week >= 53) {
    let outOfRange = true;
    if (week === 53) {
      const firstWeekday = (ordinal(new PyDate(year, 1, 1)) + 6) % 7;
      if (firstWeekday === 3 || (firstWeekday === 2 && isLeap(year))) outOfRange = false;
    }
    if (outOfRange) return null;
  }
  if (day <= 0 || day >= 8) return null;
  const firstDay = ordinal(new PyDate(year, 1, 1));
  const firstWeekday = (firstDay + 6) % 7;
  let week1Monday = firstDay - firstWeekday;
  if (firstWeekday > 3) week1Monday += 7;
  return fromOrdinal(week1Monday + (week - 1) * 7 + day - 1);
}

/** date.fromisoformat (Python 3.12): YYYY-MM-DD · YYYYMMDD · 주 날짜(YYYY-Www-D · YYYYWwwD · YYYY-Www · YYYYWww). 틀리면 null(ValueError) */
export function fromIsoFormat(value: string): PyDate | null {
  if (!/^[\x00-\x7f]*$/.test(value)) return null;
  const length = value.length;
  if (length !== 7 && length !== 8 && length !== 10) return null;
  const year = digitsAt(value, 0, 4);
  if (year === null) return null;
  let p = 4;
  const separator = value[p] === "-";
  if (separator) p++;
  if (value[p] === "W") {
    p++;
    const week = digitsAt(value, p, 2);
    if (week === null) return null;
    p += 2;
    let day = 1;
    if (p < length) {
      if (separator) {
        if (value[p] !== "-") return null;
        p++;
      }
      const parsed = digitsAt(value, p, 1);
      if (parsed === null) return null;
      day = parsed;
    }
    return isoWeekDate(year, week, day);
  }
  const month = digitsAt(value, p, 2);
  if (month === null) return null;
  p += 2;
  if (separator) {
    if (value[p] !== "-") return null;
    p++;
  }
  const day = digitsAt(value, p, 2);
  if (day === null) return null;
  return makeDate(year, month, day);
}

export function parseDate(value: Cell, label: string): PyDate {
  const source = value instanceof PyDateTime ? value.date() : value;
  const parsed = fromIsoFormat(text(source));
  if (parsed === null) throw new ScoreError("INVALID_DATE", `${label}: YYYY-MM-DD 날짜가 필요합니다.`);
  return parsed;
}

// ── 이메일 · 식별 ──

export function normalizeEmail(value: Cell): string {
  return pySplit(text(value)).join("").toLowerCase();
}

const EMAIL_SHAPE = new RegExp(`^[^@${PY_SPACE_CLASS}]+@[^@${PY_SPACE_CLASS}]+$`, "u");

export function identityEmail(value: Cell): string {
  const email = normalizeEmail(value);
  require(EMAIL_SHAPE.test(email), "INVALID_EMAIL", "인사: 이메일 형식이 아닌 값이 있습니다.");
  return email;
}

export function personKey(email: string): string {
  return "P" + sha256Text(`contoso-person-v1\x1f${normalizeEmail(email)}`).slice(0, 16);
}

export function personKeys(emails: Iterable<string>): Map<string, string> {
  const keys = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const email of emails) {
    const key = personKey(email);
    keys.set(email, key);
    const owner = owners.get(key);
    if (owner === undefined) owners.set(key, email);
    require(owners.get(key) === email, "PERSON_KEY_COLLISION", "서로 다른 이메일이 같은 식별 키를 만들었습니다. 이메일을 확인해 주세요.");
  }
  return keys;
}

export function employeeNumber(value: Cell): string {
  return text(value instanceof PyFloat && Number.isInteger(value.value) ? BigInt(value.value) : value);
}

// 리더여부 표기: Y · O → "Y", N · X → "N", 그 밖과 빈 값 → "" (예전 표기는 「O」, 요청서 1-1 A10. caseJudging · fromCandidate와 같은 값 집합)
export function leaderFlag(value: Cell): string {
  const flag = text(value).toUpperCase();
  return flag === "Y" || flag === "O" ? "Y" : flag === "N" || flag === "X" ? "N" : "";
}

// ── 시트 행 ──

export function unique(rows: Row[], column: string, label: string, normalize: (value: Cell) => string = text): Map<string, Row> {
  const result = new Map<string, Row>();
  for (const row of rows) {
    const key = normalize(at(row, column));
    require(key !== "", "DUPLICATE_OR_EMPTY_KEY", `${label}: 비어 있는 ${column}`);
    require(!result.has(key), "DUPLICATE_OR_EMPTY_KEY", `${label}: 중복된 ${column} ${key}`);
    result.set(key, row);
  }
  return result;
}

export function columns(rows: Row[], required: readonly string[], label: string): void {
  for (const row of rows) {
    require(required.every((key) => row.has(key)), "MISSING_COLUMN", `${label}: 필수 열 ${[...required].sort(compareStr).join(", ")}`);
    require(
      required.every((key) => {
        const value = row.get(key)!;
        return value !== null && text(value) !== "";
      }),
      "MISSING_VALUE",
      `${label}: 필수 값이 비어 있습니다.`,
    );
  }
}

export function boolean(value: Cell, label: string): boolean {
  require(typeof value === "boolean", "INVALID_BOOLEAN", `${label}: Excel TRUE/FALSE 값이 필요합니다.`);
  return value as boolean;
}

// ── 문자열 ──

const COMPACT_STRIP = /[^\p{L}\p{N}]+/gu;

/** re.sub(r"[\W_]+", "", text(value).casefold()) */
export function compact(value: Cell): string {
  return casefold(text(value)).replace(COMPACT_STRIP, "");
}
