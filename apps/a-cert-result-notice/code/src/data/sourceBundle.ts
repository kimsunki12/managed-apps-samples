import { zipSync } from "fflate";

export const MAX_BUNDLE_PART_BYTES = 2_000_000;
/**
 * 원본 그대로 요청(J55)의 묶음은 처리 Agent가 조각 1개당 fetch_blob 1회로 읽는다. 작은 응답(대략 수십 KB)은 파일로 저장되지 않고
 * 대화에 인라인으로만 오므로, 묶음이 이보다 작으면 무압축 채움 파일을 넣어 항상 파일로 저장될 크기로 만든다.
 * 기준 크기는 확인하지 못했다(알려진 것: 약 32 KB 인라인, 365,810 bytes 파일 저장) — PM 묶음(약 420 KB)과 같은 400,000 bytes를 하한으로 둔다.
 */
export const RAW_BUNDLE_MIN_BYTES = 400_000;
export const RAW_BUNDLE_PADDING_NAME = "_contoso_padding.bin";

function splitParts(archive: Uint8Array) {
  const count = Math.ceil(archive.byteLength / MAX_BUNDLE_PART_BYTES);
  const size = Math.ceil(archive.byteLength / count);
  return Array.from({ length: count }, (_, index) => ({
    name: `_contoso_sources_${String(index + 1).padStart(4, "0")}.zip.part.bin`,
    bytes: archive.slice(index * size, Math.min((index + 1) * size, archive.byteLength)),
  }));
}

export function sourceBundleParts(files: { name: string; bytes: Uint8Array }[]) {
  return splitParts(zipSync(Object.fromEntries(files.map(file => [file.name, file.bytes])), { level: 0 }));
}

export function rawBundleParts(files: { name: string; bytes: Uint8Array }[]) {
  const entries: Record<string, Uint8Array> = Object.fromEntries(files.map(file => [file.name, file.bytes]));
  let archive = zipSync(entries, { level: 0 });
  if (archive.byteLength < RAW_BUNDLE_MIN_BYTES) {
    // 채움 항목의 zip 머리말(약 120 bytes)까지 더해도 하한을 넘도록 여유를 둔다
    entries[RAW_BUNDLE_PADDING_NAME] = new Uint8Array(RAW_BUNDLE_MIN_BYTES - archive.byteLength + 512);
    archive = zipSync(entries, { level: 0 });
  }
  return splitParts(archive);
}
