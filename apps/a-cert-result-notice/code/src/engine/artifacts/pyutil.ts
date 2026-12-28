// 정본에서 JS 표준 라이브러리가 파이썬과 다르게 움직이는 곳을 맞추는 작은 도구들.

/** 파이썬 sorted()·비교처럼 코드포인트 순서로 글자를 비교한다(JS 기본 비교는 UTF-16 코드 단위 순서다). */
export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return (a.codePointAt(i) as number) < (b.codePointAt(i) as number) ? -1 : 1;
  }
  return a.length < b.length ? -1 : 1;
}

export const sortedStrings = (values: Iterable<string>): string[] => [...values].sort(compareCodePoints);

/** 파이썬 참/거짓: 0 · "" · 빈 배열 · 빈 객체 · null은 거짓이다. */
export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return false;
  if (typeof value === "number" && Number.isNaN(value)) return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/** 파이썬 == (JSON 값끼리): 객체는 키 집합과 값이, 배열은 순서와 값이 같아야 한다. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, offset) => deepEqual(item, b[offset]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(key => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
}

export function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

// 정본 dict와 같게 다루는 느슨한 JSON 값. 입력은 JSON.parse한 값이므로 키 접근에는 형 검사를 하지 않는다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Obj = Record<string, any>;

export function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
