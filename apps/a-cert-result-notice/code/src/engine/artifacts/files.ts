// 앱이 만들어 올리는 파일 한 개. bytes가 올라가는 내용이고 sha256 · size는 그 bytes에서 계산한 값이다(올리기 전 selfVerify가 다시 계산해 맞춰 본다).

import { sha256Hex } from "./sha256.ts";

export interface ArtifactFile {
  name: string;
  bytes: Uint8Array;
  sha256: string;
  size: number;
}

export function makeFile(name: string, bytes: Uint8Array): ArtifactFile {
  return { name, bytes, sha256: sha256Hex(bytes), size: bytes.length };
}

/** 정본 file_entry: 색인·plan·meta에 적는 {name, bytes, sha256}. */
export function entryOf(file: ArtifactFile, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: file.name, bytes: file.size, sha256: file.sha256, ...extra };
}

/** UTF-8 BOM이 있으면 하나만 벗기고 디코딩한다(정본 decode("utf-8-sig")). 잘못된 UTF-8이면 던진다. */
export function decodeUtf8Sig(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
