// 십진 소수를 BigInt로 정확히 다룬다. 처리(Python process_inputs.py)는 decimal.Decimal(str(값))로 점수를 계산한다.
// 같은 값을 얻으려고 JS 숫자를 String(x)로 풀어 쓴다(가장 짧게 되돌려 읽히는 표기라 Python str(float)과 같다).
// 점수는 반올림 없이 정확한 값으로 판정하고(D6), 내보내기·표시에서만 버림(truncateAt)·올림(ceilAt)을 쓴다. roundHalfUp은 옛 처리 값을 흉내 내는 시험용이다.
// certRules.ts가 가져다 쓰므로 이 파일에는 import를 두지 않는다.

/** 값 = int ÷ 10^scale */
export interface Dec { readonly int: bigint; readonly scale: number }

const DECIMAL_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;
const POW10 = (n: number): bigint => 10n ** BigInt(n);

export function dec(value: number | string): Dec {
  const text = typeof value === "number" ? String(value) : value.trim();
  const match = DECIMAL_TEXT.exec(text);
  if (!match || (match[2] === "" && !match[3])) throw new Error(`십진수가 아닙니다: ${text}`);
  const fraction = match[3] ?? "";
  const digits = BigInt(`${match[2]}${fraction}`);
  const scale = fraction.length - Number(match[4] ?? 0);
  const magnitude = scale < 0 ? digits * POW10(-scale) : digits;
  return { int: match[1] === "-" ? -magnitude : magnitude, scale: Math.max(scale, 0) };
}

function align(a: Dec, b: Dec): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [a.int * POW10(scale - a.scale), b.int * POW10(scale - b.scale), scale];
}

export function add(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { int: x + y, scale };
}

export function sub(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { int: x - y, scale };
}

export function mul(a: Dec, b: Dec): Dec {
  return { int: a.int * b.int, scale: a.scale + b.scale };
}

/** a가 크면 1, 같으면 0, 작으면 -1 */
export function cmp(a: Dec, b: Dec): number {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function checkPlaces(places: number): void {
  if (!Number.isInteger(places) || places < 0) throw new Error(`소수 자릿수가 잘못되었습니다: ${places}`);
}

/** Python decimal ROUND_HALF_UP과 같다: 소수 places자리에서 반올림하고, 딱 절반이면 0에서 먼 쪽으로 간다 */
export function roundHalfUp(a: Dec, places: number): Dec {
  checkPlaces(places);
  if (a.scale <= places) return a;
  const unit = POW10(a.scale - places);
  const magnitude = a.int < 0n ? -a.int : a.int;
  const rounded = (magnitude + unit / 2n) / unit;
  return { int: a.int < 0n ? -rounded : rounded, scale: places };
}

/** 소수 places자리 아래를 버린다(0 쪽으로). 점수 표시와 처리의 내보내기 값이 이 방식이다 */
export function truncateAt(a: Dec, places: number): Dec {
  checkPlaces(places);
  if (a.scale <= places) return a;
  return { int: a.int / POW10(a.scale - places), scale: places };
}

/** 소수 places자리까지 올린다(큰 쪽으로). 딱 떨어지면 그대로다. 다음 등급까지 남은 점수 표시가 이 방식이다 */
export function ceilAt(a: Dec, places: number): Dec {
  checkPlaces(places);
  if (a.scale <= places) return a;
  const unit = POW10(a.scale - places);
  const quotient = a.int / unit;
  return { int: a.int % unit > 0n ? quotient + 1n : quotient, scale: places };
}

/** ⌊a ÷ b⌋ (b는 0보다 커야 한다). 나눗셈을 부동소수점으로 하지 않아 14.25 ÷ 25 × 100이 56.99…가 되는 일이 없다 */
export function floorDiv(a: Dec, b: Dec): bigint {
  if (b.int <= 0n) throw new Error("나누는 수는 0보다 커야 합니다");
  const numerator = a.int * POW10(b.scale);
  const denominator = b.int * POW10(a.scale);
  const quotient = numerator / denominator;
  return numerator % denominator < 0n ? quotient - 1n : quotient;
}

export function toNumber(a: Dec): number {
  return Number(`${a.int}e-${a.scale}`);
}

/** 십진 글자. 소수부 끝의 0은 떼어 낸다 (74.90 → 74.9, 60.0 → 60) */
export function toText(a: Dec): string {
  const negative = a.int < 0n;
  const digits = (negative ? -a.int : a.int).toString().padStart(a.scale + 1, "0");
  const whole = digits.slice(0, digits.length - a.scale);
  const fraction = digits.slice(digits.length - a.scale).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}
