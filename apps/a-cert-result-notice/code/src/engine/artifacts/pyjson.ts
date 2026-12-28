// Python json.dumps(value, ensure_ascii=False, separators=(",", ":"))와 글자가 같은 직렬화.
// JS는 정수와 실수를 구분하지 못하므로(90.0과 90이 모두 90) 「정수값이어도 실수로 쓰는 경로」를 floatPaths로 받아 90.0으로 쓴다.
// 경로는 정본 결과(normalized) 루트부터 키를 .로 잇고 배열 인덱스는 건너뛴 것이다(예: candidates.skills.rate).

export type NumberMode = "python" | "js";

export interface PyJsonOptions {
  /** 정수값이어도 Python 실수(x.0)로 써야 하는 경로 */
  floatPaths?: ReadonlySet<string>;
  /** 같은 경로에 정수와 실수가 섞이는 경우: 한 객체 안의 다른 값으로 실수 여부를 정한다(예: 인정된 자격증의 가산점만 실수) */
  floatWhen?: Readonly<Record<string, (parent: Record<string, unknown>) => boolean>>;
  /** js: 정본 --js-numbers와 같다(|x|<1e15인 정수값 실수를 정수로 쓴다) */
  numberMode?: NumberMode;
  /** 최상위 키를 경로로 바꾼다(common 문서의 fields는 normalized 루트와 같은 경로를 쓰도록 ""로 돌려준다). 기본은 키 그대로 */
  topPath?: (key: string) => string;
  /** 값 하나만 따로 쓸 때(배열 원소의 길이를 재는 경우) 그 값이 놓일 경로. 예: candidates 원소는 "candidates" */
  basePath?: string;
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
// JS 객체는 이 꼴의 키를 앞으로 정렬해서 Python의 삽입 순서를 지킬 수 없다
const ARRAY_INDEX_KEY = /^(?:0|[1-9][0-9]*)$/;
const encoder = new TextEncoder();

/** Python repr(float)와 같은 글자: 최단 자릿수, 지수가 -4 이상 16 미만이면 고정 소수(정수값은 .0), 아니면 1e+16 · 1.5e-07 꼴. */
export function floatRepr(x: number): string {
  if (!Number.isFinite(x)) throw new Error(`NaN·Infinity는 JSON으로 쓸 수 없습니다: ${x}`);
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

function integerText(x: number): string {
  if (Object.is(x, -0)) return "0";
  return Math.abs(x) < 1e21 ? String(x) : BigInt(x).toString();
}

function numberText(x: number, path: string, options: PyJsonOptions, parent: Record<string, unknown> | null): string {
  if (!Number.isFinite(x)) throw new Error(`NaN·Infinity는 JSON으로 쓸 수 없습니다: ${path}`);
  if (!Number.isInteger(x)) return floatRepr(x);
  const rule = options.floatWhen?.[path];
  const asFloat = options.floatPaths?.has(path) || (rule !== undefined && parent !== null && rule(parent));
  if (!asFloat) return integerText(x);
  if (options.numberMode === "js" && Math.abs(x) < 1e15) return integerText(x);
  return floatRepr(x);
}

function stringText(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) throw new Error(`짝 없는 서로게이트 문자가 있어 UTF-8로 쓸 수 없습니다: ${path}`);
  return JSON.stringify(value);
}

function write(value: unknown, path: string, options: PyJsonOptions, top: boolean, parent: Record<string, unknown> | null): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "string") return stringText(value, path);
  if (typeof value === "number") return numberText(value, path, options, parent);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) {
    const parts = new Array<string>(value.length);
    for (let i = 0; i < value.length; i++) {
      if (value[i] === undefined) throw new Error(`배열 원소가 undefined입니다: ${path}[${i}]`);
      parts[i] = write(value[i], path, options, false, null);
    }
    return `[${parts.join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record)) {
      const item = record[key];
      if (item === undefined) continue;
      if (ARRAY_INDEX_KEY.test(key)) throw new Error(`정수 꼴 키는 JS 객체에서 순서를 지킬 수 없습니다: ${path ? `${path}.` : ""}${key}`);
      const base = top && options.topPath ? options.topPath(key) : path ? `${path}.${key}` : key;
      parts.push(`${stringText(key, path)}:${write(item, base, options, false, record)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new Error(`JSON으로 쓸 수 없는 값입니다: ${typeof value} (${path})`);
}

export function dumps(value: unknown, options: PyJsonOptions = {}): string {
  return write(value, options.basePath ?? "", options, !options.basePath, null);
}

export function encodeJson(value: unknown, options: PyJsonOptions = {}): Uint8Array {
  return encoder.encode(dumps(value, options));
}

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
