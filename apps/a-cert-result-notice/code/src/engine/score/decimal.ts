// Python decimal.Decimal(기본 문맥: 정밀도 28, ROUND_HALF_EVEN)의 필요한 부분을 BigInt로 정확히 옮긴다.
// 지수(자릿수)를 보존한다: Decimal("10.0")과 Decimal(10)은 값이 같아도 str()·format이 다르다.
// 필요한 연산: 파싱, 비교, 덧셈·뺄셈·곱셈·나눗셈(28자리 반올림), quantize(버림·올림·반올림), normalize, float 변환, str · format("f").

import { ScoreError } from "./errors.ts";

export type Rounding = "DOWN" | "CEILING" | "HALF_UP";

const PRECISION = 28;
const MAX_EXPONENT = 999999999999999999;
const MAX_SHIFT = 100000;

function digitCount(value: bigint): number {
  return value === 0n ? 1 : value.toString().length;
}

function pow10(n: number): bigint {
  if (n > MAX_SHIFT) throw new ScoreError("UNEXPECTED_ERROR", "소수 자릿수가 너무 큰 값이 있어 계산할 수 없습니다.");
  return 10n ** BigInt(n);
}

/** 유니코드 십진 숫자(Nd)를 ASCII 숫자로 바꾼다. Decimal()은 이 글자들도 받는다. */
function asciiDigits(value: string): string {
  if (!/[^\x00-\x7f]/.test(value)) return value;
  let out = "";
  for (const ch of value) {
    if (/\p{Nd}/u.test(ch)) {
      const own = ch.codePointAt(0)!;
      let start = own;
      while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
      out += String((own - start) % 10);
    } else out += ch;
  }
  return out;
}

const FINITE_PATTERN = /^([-+])?(?=\d|\.\d)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/;
const INF_PATTERN = /^([-+])?(?:inf|infinity)$/i;
const NAN_PATTERN = /^([-+])?s?nan\d*$/i;

export class Dec {
  readonly sign: 0 | 1;
  readonly coef: bigint;
  readonly exp: number;
  readonly finite: boolean;

  constructor(sign: 0 | 1, coef: bigint, exp: number, finite = true) {
    this.sign = sign;
    this.coef = coef;
    this.exp = exp;
    this.finite = finite;
  }

  static fromInt(value: bigint | number): Dec {
    const big = BigInt(value);
    return new Dec(big < 0n ? 1 : 0, big < 0n ? -big : big, 0);
  }

  /** Decimal(str). 형식이 틀리면 null(InvalidOperation). 무한대·NaN은 finite=false인 값으로 돌려준다. */
  static parse(raw: string): Dec | null {
    const trimmed = asciiDigits(raw.replace(/_/g, ""));
    if (INF_PATTERN.test(trimmed) || NAN_PATTERN.test(trimmed)) return new Dec(0, 0n, 0, false);
    const match = FINITE_PATTERN.exec(trimmed);
    if (!match) return null;
    const [, signText, intPart = "", fracPart = "", expText] = match;
    let exponent = 0n;
    if (expText !== undefined) exponent = BigInt(expText);
    exponent -= BigInt(fracPart.length);
    if (exponent > BigInt(MAX_EXPONENT) || exponent < -BigInt(MAX_EXPONENT)) return null;
    return new Dec(signText === "-" ? 1 : 0, BigInt(`${intPart}${fracPart}` || "0"), Number(exponent));
  }

  isZero(): boolean {
    return this.coef === 0n;
  }

  adjusted(): number {
    return this.exp + digitCount(this.coef) - 1;
  }

  negate(): Dec {
    return new Dec(this.sign ? 0 : 1, this.coef, this.exp);
  }

  /** a.cmp(b): -1 · 0 · 1 (둘 다 유한할 때) */
  compare(other: Dec): number {
    const a = this;
    const b = other;
    if (a.coef === 0n && b.coef === 0n) return 0;
    if (a.coef === 0n) return b.sign ? 1 : -1;
    if (b.coef === 0n) return a.sign ? -1 : 1;
    if (a.sign !== b.sign) return a.sign ? -1 : 1;
    const direction = a.sign ? -1 : 1;
    const adjA = a.adjusted();
    const adjB = b.adjusted();
    if (adjA !== adjB) return adjA > adjB ? direction : -direction;
    let x = a.coef;
    let y = b.coef;
    if (a.exp > b.exp) x *= pow10(a.exp - b.exp);
    else if (b.exp > a.exp) y *= pow10(b.exp - a.exp);
    return x === y ? 0 : x > y ? direction : -direction;
  }

  eq(other: Dec | number | bigint): boolean {
    return this.compare(toDec(other)) === 0;
  }
  lt(other: Dec | number | bigint): boolean {
    return this.compare(toDec(other)) < 0;
  }
  le(other: Dec | number | bigint): boolean {
    return this.compare(toDec(other)) <= 0;
  }
  gt(other: Dec | number | bigint): boolean {
    return this.compare(toDec(other)) > 0;
  }
  ge(other: Dec | number | bigint): boolean {
    return this.compare(toDec(other)) >= 0;
  }

  add(other: Dec): Dec {
    const a = this;
    const b = other;
    const exp = Math.min(a.exp, b.exp);
    if (a.coef === 0n && b.coef === 0n) return new Dec((a.sign & b.sign) as 0 | 1, 0n, exp);
    const x = (a.sign ? -1n : 1n) * a.coef * pow10(a.exp - exp);
    const y = (b.sign ? -1n : 1n) * b.coef * pow10(b.exp - exp);
    const total = x + y;
    return fix(total < 0n ? 1 : 0, total < 0n ? -total : total, exp);
  }

  sub(other: Dec): Dec {
    return this.add(other.negate());
  }

  mul(other: Dec): Dec {
    return fix((this.sign ^ other.sign) as 0 | 1, this.coef * other.coef, this.exp + other.exp);
  }

  /** Decimal.__truediv__: 28자리로 반올림한 몫 */
  div(other: Dec): Dec {
    if (other.coef === 0n) throw new ScoreError("UNEXPECTED_ERROR", "0으로 나눌 수 없습니다.");
    const sign = (this.sign ^ other.sign) as 0 | 1;
    let exp = this.exp - other.exp;
    let coeff: bigint;
    if (this.coef === 0n) coeff = 0n;
    else {
      const shift = digitCount(other.coef) - digitCount(this.coef) + PRECISION + 1;
      exp -= shift;
      let remainder: bigint;
      if (shift >= 0) {
        const numerator = this.coef * pow10(shift);
        coeff = numerator / other.coef;
        remainder = numerator % other.coef;
      } else {
        const denominator = other.coef * pow10(-shift);
        coeff = this.coef / denominator;
        remainder = this.coef % denominator;
      }
      if (remainder !== 0n) {
        if (coeff % 5n === 0n) coeff += 1n;
      } else {
        const ideal = this.exp - other.exp;
        while (exp < ideal && coeff % 10n === 0n) {
          coeff /= 10n;
          exp += 1;
        }
      }
    }
    return fix(sign, coeff, exp);
  }

  /** Decimal.quantize(Decimal(1).scaleb(exponent), rounding) */
  quantize(exponent: number, rounding: Rounding): Dec {
    if (this.coef === 0n) return new Dec(this.sign, 0n, exponent);
    if (this.adjusted() - exponent + 1 > PRECISION) {
      throw new ScoreError("UNEXPECTED_ERROR", "소수점 자릿수를 맞추는 중 자릿수가 너무 큰 값이 있습니다.");
    }
    if (this.exp >= exponent) return new Dec(this.sign, this.coef * pow10(this.exp - exponent), exponent);
    const digits = digitCount(this.coef) + this.exp - exponent;
    const shift = exponent - this.exp;
    let kept: bigint;
    let inexact: boolean;
    let halfOrMore: boolean;
    if (digits < 0) {
      kept = 0n;
      inexact = true;
      halfOrMore = false;
    } else {
      const divisor = pow10(shift);
      kept = this.coef / divisor;
      const rest = this.coef % divisor;
      inexact = rest !== 0n;
      halfOrMore = rest * 2n >= divisor;
    }
    let bump = false;
    if (rounding === "CEILING") bump = !this.sign && inexact;
    else if (rounding === "HALF_UP") bump = halfOrMore;
    if (bump) kept += 1n;
    return new Dec(this.sign, kept, exponent);
  }

  /** x == x.to_integral_value() */
  isIntegral(): boolean {
    if (this.exp >= 0 || this.coef === 0n) return true;
    return this.coef % pow10(-this.exp) === 0n;
  }

  /** int(x): 0 쪽으로 버린 정수 */
  toBigInt(): bigint {
    let value: bigint;
    if (this.exp >= 0) value = this.coef * pow10(this.exp);
    else if (-this.exp > digitCount(this.coef)) value = 0n;
    else value = this.coef / pow10(-this.exp);
    return this.sign ? -value : value;
  }

  /** Decimal.normalize(): 문맥 정밀도로 반올림한 뒤 끝의 0을 뗀다. */
  normalize(): Dec {
    if (this.coef === 0n) return new Dec(this.sign, 0n, 0);
    const rounded = fix(this.sign, this.coef, this.exp);
    let coef = rounded.coef;
    let exp = rounded.exp;
    while (coef % 10n === 0n) {
      coef /= 10n;
      exp += 1;
    }
    return new Dec(this.sign, coef, exp);
  }

  /** float(x)와 같은 값(가장 가까운 배정밀도). 부호 있는 0도 지킨다. */
  toNumber(): number {
    return Number(`${this.sign ? "-" : ""}${this.coef}e${this.exp}`);
  }

  /** format(x, "f") */
  toFixedString(): string {
    const digits = this.coef.toString();
    const leftdigits = this.exp + digits.length;
    let intpart: string;
    let fracpart: string;
    if (leftdigits < 0) {
      intpart = "0";
      fracpart = "0".repeat(-leftdigits) + digits;
    } else if (leftdigits > digits.length) {
      intpart = digits + "0".repeat(leftdigits - digits.length);
      fracpart = "";
    } else {
      intpart = digits.slice(0, leftdigits) || "0";
      fracpart = digits.slice(leftdigits);
    }
    return (this.sign ? "-" : "") + intpart + (fracpart ? "." + fracpart : "");
  }

  /** str(x): Decimal의 과학 표기 문자열 */
  toString(): string {
    if (!this.finite) return "NaN";
    const digits = this.coef.toString();
    const leftdigits = this.exp + digits.length;
    const dotplace = this.exp <= 0 && leftdigits > -6 ? leftdigits : 1;
    let intpart: string;
    let fracpart: string;
    if (dotplace <= 0) {
      intpart = "0";
      fracpart = "." + "0".repeat(-dotplace) + digits;
    } else if (dotplace >= digits.length) {
      intpart = digits + "0".repeat(dotplace - digits.length);
      fracpart = "";
    } else {
      intpart = digits.slice(0, dotplace);
      fracpart = "." + digits.slice(dotplace);
    }
    const shown = leftdigits - dotplace;
    const exponent = shown === 0 ? "" : `E${shown < 0 ? "-" : "+"}${Math.abs(shown)}`;
    return (this.sign ? "-" : "") + intpart + fracpart + exponent;
  }
}

function toDec(value: Dec | number | bigint): Dec {
  return value instanceof Dec ? value : Dec.fromInt(value);
}

/** 문맥 정밀도(28자리)로 반올림(HALF_EVEN) */
function fix(sign: 0 | 1, coef: bigint, exp: number): Dec {
  if (coef === 0n) return new Dec(sign, 0n, exp);
  const digits = digitCount(coef);
  if (digits <= PRECISION) return new Dec(sign, coef, exp);
  const drop = digits - PRECISION;
  const divisor = pow10(drop);
  let kept = coef / divisor;
  const rest = coef % divisor;
  const twice = rest * 2n;
  if (twice > divisor || (twice === divisor && kept % 2n === 1n)) kept += 1n;
  let newExp = exp + drop;
  if (digitCount(kept) > PRECISION) {
    kept /= 10n;
    newExp += 1;
  }
  return new Dec(sign, kept, newExp);
}

/** sum(values, Decimal(0)) */
export function sumDec(values: Iterable<Dec>): Dec {
  let total = Dec.fromInt(0);
  for (const value of values) total = total.add(value);
  return total;
}

/** 두 값 가운데 앞의 것을 우선하는 min(a, b) */
export function minDec(first: Dec, second: Dec): Dec {
  return second.lt(first) ? second : first;
}

export const ZERO = Dec.fromInt(0);
