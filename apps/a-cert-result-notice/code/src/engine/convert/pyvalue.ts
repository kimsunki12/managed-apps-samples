// Python 값 의미를 그대로 옮기는 작은 도구 모음. 엑셀 셀 값(int/float/str/bool/None/날짜)과 Python 문자열 규칙을 같게 맞춘다.

// Python float. 정수로 읽힌 셀(int)은 그냥 JS number, 소수점·지수 표기로 읽힌 셀(float)만 PyFloat로 구분한다 (str(12)와 str(12.0)이 다르다).
export class PyFloat {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  toString(): string {
    return pyFloatRepr(this.value);
  }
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
  // date.toordinal(): 0001-01-01 = 1
  toordinal(): number {
    return daysBeforeYear(this.year) + daysBeforeMonth(this.year, this.month) + this.day;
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
  // datetime.isoformat(sep=" ") == str(datetime)
  toString(): string {
    const base = `${pad(this.year, 4)}-${pad(this.month, 2)}-${pad(this.day, 2)} ${pad(this.hour, 2)}:${pad(this.minute, 2)}:${pad(this.second, 2)}`;
    return this.microsecond ? `${base}.${pad(this.microsecond, 6)}` : base;
  }
}

export class PyTime {
  hour: number;
  minute: number;
  second: number;
  microsecond: number;
  constructor(hour = 0, minute = 0, second = 0, microsecond = 0) {
    this.hour = hour;
    this.minute = minute;
    this.second = second;
    this.microsecond = microsecond;
  }
  toString(): string {
    const base = `${pad(this.hour, 2)}:${pad(this.minute, 2)}:${pad(this.second, 2)}`;
    return this.microsecond ? `${base}.${pad(this.microsecond, 6)}` : base;
  }
}

export class PyTimedelta {
  days: number;
  seconds: number;
  microseconds: number;
  constructor(days = 0, seconds = 0, microseconds = 0) {
    this.days = days;
    this.seconds = seconds;
    this.microseconds = microseconds;
  }
  // str(timedelta): "1 day, 2:03:04" / "2:03:04.000005"
  toString(): string {
    const hours = Math.floor(this.seconds / 3600);
    const minutes = Math.floor((this.seconds % 3600) / 60);
    const seconds = this.seconds % 60;
    let text = `${hours}:${pad(minutes, 2)}:${pad(seconds, 2)}`;
    if (this.microseconds) text += `.${pad(this.microseconds, 6)}`;
    if (this.days) text = `${this.days} day${Math.abs(this.days) === 1 ? "" : "s"}, ${text}`;
    return text;
  }
}

// openpyxl이 읽은 셀 값
export type Cell = null | string | number | boolean | PyFloat | PyDate | PyDateTime | PyTime | PyTimedelta;

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DAYS_BEFORE_MONTH = [0];
for (let m = 1, total = 0; m <= 12; m++) {
  DAYS_BEFORE_MONTH.push(total);
  total += DAYS_IN_MONTH[m];
}

export function isLeap(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeap(year) ? 29 : DAYS_IN_MONTH[month];
}

function daysBeforeYear(year: number): number {
  const y = year - 1;
  return y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
}

function daysBeforeMonth(year: number, month: number): number {
  return DAYS_BEFORE_MONTH[month] + (month > 2 && isLeap(year) ? 1 : 0);
}

// date.fromordinal
export function dateFromOrdinal(ordinal: number): PyDate {
  let n = ordinal - 1;
  const n400 = Math.floor(n / 146097);
  n %= 146097;
  const n100 = Math.floor(n / 36524);
  n %= 36524;
  const n4 = Math.floor(n / 1461);
  n %= 1461;
  const n1 = Math.floor(n / 365);
  n %= 365;
  const year = n400 * 400 + 1 + n100 * 100 + n4 * 4 + n1;
  if (n1 === 4 || n100 === 4) return new PyDate(year - 1, 12, 31);
  const leapyear = n1 === 3 && (n4 !== 24 || n100 === 3);
  let month = (n + 50) >> 5;
  let preceding = DAYS_BEFORE_MONTH[month] + (month > 2 && leapyear ? 1 : 0);
  if (preceding > n) {
    month -= 1;
    preceding -= DAYS_IN_MONTH[month] + (month === 2 && leapyear ? 1 : 0);
  }
  return new PyDate(year, month, n - preceding + 1);
}

// date.fromisoformat (Python 3.11+): YYYY-MM-DD, YYYYMMDD, YYYY-Www-D, YYYYWwwD, YYYY-Www, YYYYWww. 틀리면 null.
export function dateFromIsoformat(value: string): PyDate | null {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (m) return makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{4})-?W(\d{2})(?:-?(\d))?$/.exec(value);
  if (m && (value.includes("-") ? /^\d{4}-W\d{2}(?:-\d)?$/.test(value) : /^\d{4}W\d{2}\d?$/.test(value))) {
    const year = Number(m[1]);
    const week = Number(m[2]);
    const day = m[3] === undefined ? 1 : Number(m[3]);
    if (year < 1 || week < 1 || week > 53 || day < 1 || day > 7) return null;
    if (week === 53 && isoWeeksInYear(year) < 53) return null;
    const jan4 = new PyDate(year, 1, 4);
    const weekday = (jan4.toordinal() + 6) % 7; // Monday = 0
    const firstMonday = jan4.toordinal() - weekday;
    return dateFromOrdinal(firstMonday + (week - 1) * 7 + (day - 1));
  }
  return null;
}

function isoWeeksInYear(year: number): number {
  const jan1Weekday = (new PyDate(year, 1, 1).toordinal() + 6) % 7;
  return jan1Weekday === 3 || (jan1Weekday === 2 && isLeap(year)) ? 53 : 52;
}

function makeDate(year: number, month: number, day: number): PyDate | null {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return new PyDate(year, month, day);
}

export function makeDateStrict(year: number, month: number, day: number): PyDate | null {
  return makeDate(year, month, day);
}

// datetime.strptime("%y%m%d")용: 두 자리 연도 69–99 → 1969–1999, 00–68 → 2000–2068
export function strptimeYymmdd(stamp: string): PyDate | null {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (!m) return null;
  const yy = Number(m[1]);
  return makeDate(yy >= 69 ? 1900 + yy : 2000 + yy, Number(m[2]), Number(m[3]));
}

// Python repr(float)
export function pyFloatRepr(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (value === Infinity) return "inf";
  if (value === -Infinity) return "-inf";
  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0";
  const sign = value < 0 ? "-" : "";
  const [mantissa, exponentText] = Math.abs(value).toExponential().split("e");
  const digits = mantissa.replace(".", "");
  const decpt = Number(exponentText) + 1;
  if (decpt > -4 && decpt <= 16) {
    if (decpt <= 0) return `${sign}0.${"0".repeat(-decpt)}${digits}`;
    if (decpt >= digits.length) return `${sign}${digits}${"0".repeat(decpt - digits.length)}.0`;
    return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
  }
  const exp = decpt - 1;
  const body = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
  return `${sign}${body}e${exp < 0 ? "-" : "+"}${pad(Math.abs(exp), 2)}`;
}

// Python str(value) (셀 값 한정)
export function pyStr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : pyFloatRepr(value);
  return String(value);
}

export function isPyFloat(value: unknown): value is PyFloat {
  return value instanceof PyFloat;
}

// Python isinstance(value, (int, float)) 중 bool 제외
export function isNumeric(value: unknown): value is number | PyFloat {
  return typeof value === "number" || value instanceof PyFloat;
}

export function numericValue(value: number | PyFloat): number {
  return value instanceof PyFloat ? value.value : value;
}

const FLOAT_TEXT = /^[+-]?(?:(?:\d+(?:_\d+)*)(?:\.(?:\d+(?:_\d+)*)?)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+(?:_\d+)*)?$/;

// Python float(value). 못 바꾸면 null (호출한 쪽이 TypeError/ValueError처럼 처리한다).
export function pyFloat(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (value instanceof PyFloat) return value.value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const stripped = pyStrip(value);
    const lowered = stripped.toLowerCase();
    if (/^[+-]?(?:inf|infinity)$/.test(lowered)) return lowered.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(lowered)) return NaN;
    if (!FLOAT_TEXT.test(stripped)) return null;
    return Number(stripped.replace(/_/g, ""));
  }
  return null;
}

// str.isspace()가 참인 글자 (정규식 \s와 같다)
export const PY_WS_CLASS = "\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_WS_RUN = new RegExp(`[${PY_WS_CLASS}]+`, "u");
const PY_STRIP_ENDS = new RegExp(`^[${PY_WS_CLASS}]+|[${PY_WS_CLASS}]+$`, "gu");

export function pyStrip(value: string): string {
  return value.replace(PY_STRIP_ENDS, "");
}

// str.split() (인자 없음)
export function pySplit(value: string): string[] {
  return pyStrip(value).split(PY_WS_RUN).filter((part) => part !== "");
}

// str.casefold()의 흔한 경우. toLowerCase에 전체 케이스폴딩이 다른 글자(ß 등)를 더한다.
export function casefold(value: string): string {
  return value
    .replace(/ß/g, "ss")
    .replace(/ẞ/g, "ss")
    .replace(/ς/g, "σ")
    .replace(/ﬀ/g, "ff")
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/ﬃ/g, "ffi")
    .replace(/ﬄ/g, "ffl")
    .replace(/ﬅ|ﬆ/g, "st")
    .replace(/İ/g, "i̇")
    .toLowerCase();
}

// Python 문자열 비교(코드포인트 순서)
export function cmpPy(a: string, b: string): number {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const cx = x.value.codePointAt(0) as number;
    const cy = y.value.codePointAt(0) as number;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

// Python 튜플·리스트 비교용: 같은 길이의 [문자열, ...] 키들을 차례로 비교
export function cmpKeys(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = cmpPy(a[i], b[i]);
    if (c) return c;
  }
  return a.length - b.length;
}

// Python round() / ROUND_HALF_UP 등은 쓰는 쪽에서 직접 구현한다.
