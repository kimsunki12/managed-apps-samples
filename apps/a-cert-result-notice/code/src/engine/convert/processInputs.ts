// process_inputs.py 중 변환기가 쓰는 부분만 옮긴다 (채점 본체 process()·load_sources 등은 옮기지 않는다).
// 변환기 사용처: convert_real_inputs(VIBE_MAX, DEFAULT_VIBE_TRACKS, InputError), convert_sources(InputError, require, verify_source_manifest).
import { casefold, pyStr, pySplit, pyStrip, PyFloat } from "./pyvalue.ts";
import { sha256Hex } from "./sha256.ts";
import { InputError, require } from "./errors.ts";
import type { SourceFile } from "./types.ts";

// process_inputs.InputError · require (errors.ts에 있다)
export { InputError, require };

// process_inputs.py:29
export const RULES_FILE = "contoso-rules.json";
export const SOURCE_SCHEMA = "contoso-source-v2";
export const LEGACY_SOURCE_SCHEMAS: readonly string[] = ["contoso-source-v1"];
export const PERSON_KEY_SEED = "contoso-person-v1";
// 바이브코딩을 반영하는 직무의 기본값 (process_inputs.py:34)
export const DEFAULT_VIBE_TRACKS: readonly string[] = ["SW(WEB)", "SW(APP)", "AA"];
export const LEGACY_VIBE_TRACKS: readonly string[] = ["SW개발"];
// process_inputs.py VIBE_OFF_YEARS · vibe_enabled (결정기록 J73). 앱은 src/domain/vibeFields.ts 한 곳에 둔다
export { VIBE_OFF_YEARS, vibeEnabledInYear as vibeEnabled } from "../../domain/vibeFields.ts";
export const VIBE_MAX = 20;
export const REVIEW_LIMIT = 100;
export const PROFILE_COLUMNS: readonly string[] = [
  "회사", "인사영역명", "하위영역명", "포지션", "직군", "기술인증제대상여부", "26년신청여부", "리더여부", "26년평가대상자", "26년기술인증제평가대상자",
  "경력경로", "주기술분야", "주직무신청여부", "25년기술분야", "25년세부분야", "25년등급", "응시분야", "25년점수", "25년응시",
];

// process_inputs.py:66
export function text(value: unknown): string {
  return pyStrip(pyStr(value ?? "").normalize("NFKC"));
}

// process_inputs.py:70
export function normalizeEmail(value: unknown): string {
  return pySplit(text(value)).join("").toLowerCase();
}

// process_inputs.py:81 (person_key) — 이메일에서 만든 불투명 식별 키
export function personKey(email: unknown): string {
  const bytes = new TextEncoder().encode(`${PERSON_KEY_SEED}\x1f${normalizeEmail(email)}`);
  return "P" + sha256Hex(bytes).slice(0, 16);
}

// manifest 항목은 일반 객체 또는 Map(JSON에서 읽은 dict). Python dict.get 처럼 읽는다.
type Dict = Record<string, unknown> | Map<string, unknown>;

function isDict(value: unknown): value is Dict {
  return value instanceof Map || (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof PyFloat));
}

function dictGet(entry: Dict, key: string): unknown {
  if (entry instanceof Map) return entry.get(key) ?? null;
  return Object.prototype.hasOwnProperty.call(entry, key) ? entry[key] : null;
}

export type ManifestExpected = Map<string, [string, string, number]>;

// process_inputs.py:218
export function sourceManifestEntries(manifest: unknown): ManifestExpected {
  require(Array.isArray(manifest) && manifest.length > 0, "INVALID_SOURCE_MANIFEST", "원본 파일 명세 배열이 필요합니다.");
  const expected: ManifestExpected = new Map();
  for (const entry of manifest as unknown[]) {
    require(isDict(entry), "INVALID_SOURCE_MANIFEST", "원본 파일 명세의 항목 형식이 잘못되었습니다.");
    const name = dictGet(entry as Dict, "fileName");
    const digest = dictGet(entry as Dict, "sha256");
    const size = dictGet(entry as Dict, "size");
    require(
      typeof name === "string" && name !== "" && name !== "." && name !== ".."
        && !/[<>:"\/\\|?*\x00-\x1f]/.test(name) && !name.startsWith("~$"),
      "INVALID_SOURCE_MANIFEST",
      "원본 파일명은 임시 파일이나 경로가 아닌 실제 파일명이어야 합니다.",
    );
    const fileName = name as string;
    require(!expected.has(casefold(fileName)), "DUPLICATE_SOURCE_FILE", `${fileName}: 원본 파일명이 중복됩니다.`);
    // type(size) is int: bool·float는 제외 (PyFloat 포함)
    require(
      typeof digest === "string" && /^[0-9a-fA-F]{64}$/.test(digest)
        && typeof size === "number" && Number.isInteger(size) && size > 0,
      "INVALID_SOURCE_MANIFEST",
      `${fileName}: 실제 SHA256과 파일 크기가 필요합니다.`,
    );
    require(
      (size as number) < 10_000_000,
      "SOURCE_FILE_TOO_LARGE",
      `${fileName}: 현재 원본 업로드 범위는 파일당 10 MB 미만입니다.`,
    );
    expected.set(casefold(fileName), [fileName, (digest as string).toLowerCase(), size as number]);
  }
  return expected;
}

// process_inputs.py:236 — directory.iterdir() 대신 폴더에 든 파일 목록(files)을 받는다
export function verifySourceManifest(files: SourceFile[], manifest: unknown): void {
  const expected = sourceManifestEntries(manifest);
  const actual = new Map<string, SourceFile>();
  for (const file of files) actual.set(casefold(file.name), file);
  require(actual.size === files.length, "DUPLICATE_SOURCE_FILE", "다운로드한 원본 파일명이 대소문자만 다르게 중복됩니다.");
  const sameSet = actual.size === expected.size && [...actual.keys()].every((key) => expected.has(key));
  require(sameSet, "SOURCE_FILE_SET_MISMATCH", "다운로드한 원본 파일 목록이 업로드 명세와 다릅니다.");
  for (const [key, [name, digest, size]] of expected) {
    const file = actual.get(key) as SourceFile;
    require(file.name === name, "SOURCE_FILE_SET_MISMATCH", `${name}: 원본 파일명이 업로드 명세와 다릅니다.`);
    require(file.bytes.length === size, "SOURCE_SIZE_MISMATCH", `${name}: 원본 파일 크기가 업로드 명세와 다릅니다.`);
    require(sha256Hex(file.bytes) === digest, "SOURCE_HASH_MISMATCH", `${name}: 원본 SHA256이 업로드 명세와 다릅니다.`);
  }
}
