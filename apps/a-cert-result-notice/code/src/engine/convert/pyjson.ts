// Python json.dumps(value, ensure_ascii=False, indent=indent, sort_keys=sortKeys) 와 같은 글자를 만든다.
// 값: null · boolean · number(정수면 int, 아니면 float) · PyFloat(float, 정수 값도 "1.0") · string · 배열 · Map(키는 문자열) · 일반 객체.
// 일반 객체의 키 순서는 JS 규칙(정수 꼴 키가 먼저)을 따르므로, 데이터에서 온 키는 반드시 Map으로 담는다.
import { PyFloat, pyFloatRepr } from "./pyvalue.ts";

export interface DumpsOptions {
  indent?: number | null;
  sortKeys?: boolean;
  // separators를 (",", ":")로 쓰는 경우(indent 없음). 기본은 Python 기본값 (", ", ": ")
  compact?: boolean;
}

export function jsonDumps(value: unknown, options: DumpsOptions = {}): string {
  const indent = options.indent ?? null;
  const itemSeparator = options.compact ? "," : indent === null ? ", " : ",";
  const keySeparator = options.compact ? ":" : ": ";
  const sortKeys = options.sortKeys ?? false;

  const encode = (item: unknown, level: number): string => {
    if (item === null || item === undefined) return "null";
    if (item === true) return "true";
    if (item === false) return "false";
    if (typeof item === "string") return JSON.stringify(item);
    if (typeof item === "number") {
      if (Number.isInteger(item)) return String(item);
      if (Number.isNaN(item)) return "NaN";
      if (item === Infinity) return "Infinity";
      if (item === -Infinity) return "-Infinity";
      return pyFloatRepr(item);
    }
    if (item instanceof PyFloat) {
      if (Number.isNaN(item.value)) return "NaN";
      if (item.value === Infinity) return "Infinity";
      if (item.value === -Infinity) return "-Infinity";
      return pyFloatRepr(item.value);
    }
    let entries: [string, unknown][];
    if (Array.isArray(item)) {
      if (item.length === 0) return "[]";
      const parts = item.map((child) => encode(child, level + 1));
      return wrap("[", "]", parts, level);
    }
    if (item instanceof Map) entries = [...item.entries()] as [string, unknown][];
    else if (typeof item === "object") entries = Object.entries(item as Record<string, unknown>);
    else throw new TypeError(`JSON으로 만들 수 없는 값: ${typeof item}`);
    if (entries.length === 0) return "{}";
    if (sortKeys) entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const parts = entries.map(([key, child]) => `${JSON.stringify(String(key))}${keySeparator}${encode(child, level + 1)}`);
    return wrap("{", "}", parts, level);
  };

  const wrap = (open: string, close: string, parts: string[], level: number): string => {
    if (indent === null) return open + parts.join(itemSeparator) + close;
    const inner = "\n" + " ".repeat(indent * (level + 1));
    return open + inner + parts.join(itemSeparator + inner) + "\n" + " ".repeat(indent * level) + close;
  };

  return encode(value, 0);
}
