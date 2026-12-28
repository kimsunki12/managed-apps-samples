// Python json 모듈과 글자가 같은 직렬화(json.dumps)와 정수·실수를 구분하는 해석(json.loads).

import { Dec } from "./decimal.ts";
import { floatRepr, PyContainer, PyFloat } from "./pyText.ts";
import type { Steps } from "./steps.ts";

export type JsonOut = null | boolean | string | bigint | number | Dec | PyFloat | JsonOut[] | Map<string, JsonOut> | { [key: string]: JsonOut };

export interface DumpOptions {
  /** json.dumps의 indent. 없으면 한 줄 */
  indent?: number;
  ensureAscii: boolean;
  sortKeys?: boolean;
  /** 기본: indent가 있으면 (",", ": "), 없으면 (", ", ": ") */
  separators?: readonly [string, string];
}

const SHORT_ESCAPES: Record<string, string> = { "\\": "\\\\", '"': '\\"', "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function hex4(code: number): string {
  return "\\u" + code.toString(16).padStart(4, "0");
}

export function dumpString(value: string, ensureAscii: boolean): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    const code = value.charCodeAt(i);
    const short = SHORT_ESCAPES[ch];
    if (short !== undefined) out += short;
    else if (code < 0x20) out += hex4(code);
    else if (ensureAscii && (code < 0x20 || code > 0x7e)) out += hex4(code);
    else out += ch;
  }
  return out + '"';
}

function dumpFloat(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value < 0 ? "-Infinity" : "Infinity";
  return floatRepr(value);
}

function entriesOf(value: Map<string, JsonOut> | { [key: string]: JsonOut }, sortKeys: boolean): [string, JsonOut][] {
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  if (sortKeys) entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries;
}

function makeWriter(options: DumpOptions) {
  const indentUnit = options.indent === undefined ? null : " ".repeat(options.indent);
  const [itemSeparator, keySeparator] = options.separators ?? (indentUnit === null ? [", ", ": "] : [",", ": "]);
  const sortKeys = options.sortKeys === true;

  const layout = (level: number): { inner: string; closing: string; separator: string } => {
    const inner = indentUnit === null ? "" : "\n" + indentUnit.repeat(level + 1);
    const closing = indentUnit === null ? "" : "\n" + indentUnit.repeat(level);
    const separator = indentUnit === null ? itemSeparator : itemSeparator + inner;
    return { inner, closing, separator };
  };

  const write = (node: JsonOut, level: number): string => {
    if (node === null) return "null";
    if (node === true) return "true";
    if (node === false) return "false";
    if (typeof node === "string") return dumpString(node, options.ensureAscii);
    if (typeof node === "bigint") return node.toString();
    if (typeof node === "number") {
      if (!Number.isInteger(node)) throw new Error(`JSON 정수 자리에 정수가 아닌 값이 있습니다: ${node}`);
      return Math.abs(node) < 1e21 ? String(node) : BigInt(node).toString();
    }
    if (node instanceof Dec) return dumpFloat(node.toNumber());
    if (node instanceof PyFloat) return dumpFloat(node.value);
    const { inner, closing, separator } = layout(level);
    if (Array.isArray(node)) {
      if (node.length === 0) return "[]";
      const parts = node.map((item) => {
        if (item === undefined) throw new Error("배열 원소가 undefined입니다.");
        return write(item, level + 1);
      });
      return "[" + inner + parts.join(separator) + closing + "]";
    }
    const entries = entriesOf(node as Map<string, JsonOut> | { [key: string]: JsonOut }, sortKeys);
    if (entries.length === 0) return "{}";
    const parts = entries.map(([key, item]) => {
      if (item === undefined) throw new Error(`객체 값이 undefined입니다: ${key}`);
      return dumpString(key, options.ensureAscii) + keySeparator + write(item, level + 1);
    });
    return "{" + inner + parts.join(separator) + closing + "}";
  };
  return { write, layout, keySeparator, sortKeys };
}

export function dumps(value: JsonOut, options: DumpOptions): string {
  return makeWriter(options).write(value, 0);
}

function isContainer(node: JsonOut): node is JsonOut[] | Map<string, JsonOut> | { [key: string]: JsonOut } {
  return node !== null && typeof node === "object" && !(node instanceof Dec) && !(node instanceof PyFloat);
}

function elementCount(node: JsonOut): number {
  if (Array.isArray(node)) return node.length;
  if (node instanceof Map) return node.size;
  return Object.keys(node as object).length;
}

/** 맨 바깥 값 바로 아래 배열·객체들의 원소 수 합(진행률의 분모) */
function progressTotal(root: JsonOut): number {
  if (!isContainer(root)) return 0;
  const children = Array.isArray(root) ? root : root instanceof Map ? [...root.values()] : Object.values(root);
  let total = 0;
  for (const child of children) if (isContainer(child)) total += elementCount(child);
  return total;
}

/**
 * dumps와 같은 글자. 위쪽 두 층(맨 바깥과 그 안의 배열·객체)은 원소마다 양보 지점(yield)을 두고,
 * 그보다 깊은 값은 한 번에 쓴다. stage를 주면 256개 원소마다 진행 상황을 내보낸다.
 */
export function* dumpsSteps(value: JsonOut, options: DumpOptions, stage?: string): Steps<string> {
  const { write, layout, keySeparator, sortKeys } = makeWriter(options);
  const total = stage === undefined ? 0 : progressTotal(value);
  let done = 0;

  function* tick(): Steps<void> {
    done++;
    if (stage !== undefined && (done & 255) === 0) yield { stage, done: Math.min(done, total), total };
    else yield;
  }

  function* writeTop(node: JsonOut, level: number): Steps<string> {
    if (level >= 2 || !isContainer(node)) return write(node, level);
    const { inner, closing, separator } = layout(level);
    if (Array.isArray(node)) {
      if (node.length === 0) return "[]";
      const parts: string[] = [];
      for (const item of node) {
        if (item === undefined) throw new Error("배열 원소가 undefined입니다.");
        parts.push(yield* writeTop(item, level + 1));
        yield* tick();
      }
      return "[" + inner + parts.join(separator) + closing + "]";
    }
    const entries = entriesOf(node as Map<string, JsonOut> | { [key: string]: JsonOut }, sortKeys);
    if (entries.length === 0) return "{}";
    const parts: string[] = [];
    for (const [key, item] of entries) {
      if (item === undefined) throw new Error(`객체 값이 undefined입니다: ${key}`);
      parts.push(dumpString(key, options.ensureAscii) + keySeparator + (yield* writeTop(item, level + 1)));
      if (level === 1) yield* tick();
      else yield;
    }
    return "{" + inner + parts.join(separator) + closing + "}";
  }

  const text = yield* writeTop(value, 0);
  if (stage !== undefined) yield { stage, done: total, total };
  return text;
}

// ── json.loads ──

export class JsonDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonDecodeError";
  }
}

export type JsonIn = null | boolean | string | bigint | PyFloat | JsonIn[] | Map<string, JsonIn>;

const NUMBER_PATTERN = /-?(?:0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?/y;
const STRING_ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** 정수는 bigint, 실수는 PyFloat, 객체는 Map(삽입 순서 · 마지막 중복 키 우선)으로 돌려준다. NaN · Infinity 표기도 받는다. */
export function loads(source: string): JsonIn {
  let pos = 0;
  const fail = (message: string): never => {
    const before = source.slice(0, pos);
    const lastNewline = before.lastIndexOf("\n");
    const line = before.split("\n").length;
    const column = lastNewline === -1 ? pos + 1 : pos - lastNewline;
    throw new JsonDecodeError(`${message}: line ${line} column ${column} (char ${pos})`);
  };
  if (source.startsWith("\ufeff")) fail("Unexpected UTF-8 BOM (decode using utf-8-sig)");
  const skipSpace = (): void => {
    while (pos < source.length && (source[pos] === " " || source[pos] === "\t" || source[pos] === "\n" || source[pos] === "\r")) pos++;
  };
  const parseString = (): string => {
    pos++;
    let out = "";
    for (;;) {
      if (pos >= source.length) fail("Unterminated string");
      const ch = source[pos]!;
      if (ch === '"') {
        pos++;
        return out;
      }
      if (ch === "\\") {
        const next = source[pos + 1];
        if (next === undefined) fail("Unterminated string");
        if (next === "u") {
          const digits = source.slice(pos + 2, pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail("Invalid \\uXXXX escape");
          out += String.fromCharCode(parseInt(digits, 16));
          pos += 6;
        } else {
          const mapped = STRING_ESCAPES[next!];
          if (mapped === undefined) fail("Invalid \\escape");
          out += mapped;
          pos += 2;
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) fail("Invalid control character");
      out += ch;
      pos++;
    }
  };
  const parseValue = (): JsonIn => {
    skipSpace();
    const ch = source[pos];
    if (ch === undefined) return fail("Expecting value");
    if (ch === '"') return parseString();
    if (ch === "{") {
      pos++;
      const map = new Map<string, JsonIn>();
      skipSpace();
      if (source[pos] === "}") {
        pos++;
        return map;
      }
      for (;;) {
        skipSpace();
        if (source[pos] !== '"') fail("Expecting property name enclosed in double quotes");
        const key = parseString();
        skipSpace();
        if (source[pos] !== ":") fail("Expecting ':' delimiter");
        pos++;
        map.set(key, parseValue());
        skipSpace();
        if (source[pos] === ",") {
          pos++;
          continue;
        }
        if (source[pos] === "}") {
          pos++;
          return map;
        }
        fail("Expecting ',' delimiter");
      }
    }
    if (ch === "[") {
      pos++;
      const list: JsonIn[] = [];
      skipSpace();
      if (source[pos] === "]") {
        pos++;
        return list;
      }
      for (;;) {
        list.push(parseValue());
        skipSpace();
        if (source[pos] === ",") {
          pos++;
          continue;
        }
        if (source[pos] === "]") {
          pos++;
          return list;
        }
        fail("Expecting ',' delimiter");
      }
    }
    if (source.startsWith("null", pos)) {
      pos += 4;
      return null;
    }
    if (source.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (source.startsWith("false", pos)) {
      pos += 5;
      return false;
    }
    if (source.startsWith("NaN", pos)) {
      pos += 3;
      return new PyFloat(Number.NaN);
    }
    if (source.startsWith("Infinity", pos)) {
      pos += 8;
      return new PyFloat(Number.POSITIVE_INFINITY);
    }
    if (source.startsWith("-Infinity", pos)) {
      pos += 9;
      return new PyFloat(Number.NEGATIVE_INFINITY);
    }
    NUMBER_PATTERN.lastIndex = pos;
    const match = NUMBER_PATTERN.exec(source);
    if (!match) return fail("Expecting value");
    pos += match[0].length;
    if (match[1] === undefined && match[2] === undefined) return BigInt(match[0]);
    return new PyFloat(Number(match[0]));
  };
  const value = parseValue();
  skipSpace();
  if (pos !== source.length) fail("Extra data");
  return value;
}

/** 해석한 JSON 값을 파이썬 값의 모양(cell)으로 본다: 배열·객체는 text()에 넣을 수 있는 자리표시 값이 된다. */
export function asCell(value: JsonIn | undefined): null | boolean | string | bigint | PyFloat | PyContainer {
  if (value === undefined) return null;
  if (Array.isArray(value)) return new PyContainer("list");
  if (value instanceof Map) return new PyContainer("dict");
  return value;
}
