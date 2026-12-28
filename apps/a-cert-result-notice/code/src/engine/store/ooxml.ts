// Office 파일(xlsx · docx 등)은 CDX의 CONTOSO 라이브러리가 올리는 순간 다시 쓰고 약 8KB를 덧붙인다(크기도 올릴 때마다 1~3 byte씩 다르다).
// 그래서 이 형식만은 「보낸 바이트와 같다」 대신 「보낸 zip의 내용 항목이 저장본에 그대로 들어 있고, 저장본이 온전한 zip이다」로 확인한다.
// 비 Office 파일(json · bin · pdf …)은 이 모듈을 거치지 않고 바이트 · sha256 동일 확인을 그대로 쓴다(store.ts).
import { inflateSync } from "fflate";

/** 라이브러리가 다시 쓰는 형식. 이 이름으로 끝나고 보낸 내용이 zip일 때만 느슨한 확인을 쓴다 */
export const isOoxmlName = (name: string): boolean => /\.(xlsx|xlsm|xltx|xltm|docx|docm|dotx|dotm|pptx|pptm|potx|ppsx)$/i.test(name);

export interface ZipEntry { name: string; crc32: number; data: Uint8Array }
export type ZipRead = { ok: true; entries: Map<string, ZipEntry> } | { ok: false; reason: string };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const decoder = new TextDecoder("utf-8");

/**
 * zip을 중앙 디렉터리부터 읽어 모든 항목을 풀고 CRC32까지 확인한다. 온전하지 않으면 이유를 돌려준다(던지지 않는다).
 * 폴더 항목(`/`로 끝나는 이름)은 내용이 없으므로 건너뛴다. zip64 · 암호화 · 저장/deflate 밖의 압축은 지원하지 않는다(= 읽을 수 없음).
 */
export function readZip(bytes: Uint8Array): ZipRead {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.byteLength;
  let eocd = -1;
  for (let at = length - 22; at >= Math.max(0, length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break; }
  }
  if (eocd < 0) return { ok: false, reason: "zip 끝 표식(EOCD)을 찾을 수 없음" };
  const count = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryAt = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff) return { ok: false, reason: "zip64는 지원하지 않음" };
  if (directoryAt + directorySize > eocd) return { ok: false, reason: "중앙 디렉터리 위치가 올바르지 않음" };
  const entries = new Map<string, ZipEntry>();
  let at = directoryAt;
  try {
    for (let index = 0; index < count; index++) {
      if (at + 46 > length || view.getUint32(at, true) !== 0x02014b50) return { ok: false, reason: `중앙 디렉터리 ${index + 1}번째 항목이 올바르지 않음` };
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const declaredCrc = view.getUint32(at + 16, true);
      const compressedSize = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const localAt = view.getUint32(at + 42, true);
      const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + extraLength + commentLength;
      if (name.endsWith("/")) continue;
      if (flags & 1) return { ok: false, reason: `${name}: 암호화된 항목` };
      if (entries.has(name)) return { ok: false, reason: `${name}: 같은 이름의 항목이 두 번 들어 있음` };
      if (localAt + 30 > length || view.getUint32(localAt, true) !== 0x04034b50) return { ok: false, reason: `${name}: 로컬 헤더가 올바르지 않음` };
      const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
      if (dataAt + compressedSize > length) return { ok: false, reason: `${name}: 압축 데이터가 파일 끝을 넘음` };
      const raw = bytes.subarray(dataAt, dataAt + compressedSize);
      let data: Uint8Array;
      if (method === 0) data = raw.slice();
      else if (method === 8) data = inflateSync(raw);
      else return { ok: false, reason: `${name}: 지원하지 않는 압축 방식(${method})` };
      if (data.byteLength !== size) return { ok: false, reason: `${name}: 풀린 크기 ${data.byteLength}가 기록된 ${size}와 다름` };
      if (crc32(data) !== declaredCrc) return { ok: false, reason: `${name}: CRC32가 맞지 않음(손상)` };
      entries.set(name, { name, crc32: declaredCrc, data });
    }
  } catch (error) {
    return { ok: false, reason: `압축을 풀 수 없음(${error instanceof Error ? error.message : String(error)})` };
  }
  if (entries.size === 0) return { ok: false, reason: "항목이 없는 zip" };
  return { ok: true, entries };
}

/**
 * 라이브러리가 속성 · 레이블을 올리며 바꿔 쓸 수 있는 항목: 형식 목록 · 관계 파일 · 문서 속성(`docProps/*`) ·
 * 사용자 지정 XML(`customXml/*`, 문서 라이브러리 속성 · Google Docs 저장 데이터 등) · 민감도 레이블(`docMetadata/*`, J88).
 * 이 항목은 저장본에 있기만 하면 내용이 달라도 된다. 앱은 이 항목을 읽지 않는다.
 * 그 밖의 항목(시트 · 문장 · 스타일 · 표 · 미디어 …)은 한 바이트도 달라서는 안 된다.
 */
export const isPlumbingEntry = (name: string): boolean =>
  name === "[Content_Types].xml" || /(^|\/)_rels\/[^/]*\.rels$/i.test(name) || /^(docProps|customXml|docMetadata)\//i.test(name);

export interface OoxmlCheck {
  ok: boolean;
  /** 실패 이유(첫 항목들의 이름 포함). ok면 빈 문자열 */
  reason: string;
  /** 저장본에만 있는 항목(라이브러리가 덧붙인 것) */
  added: string[];
  /** 저장본에서 내용이 달라진 관계 · 속성 · customXml · 레이블 항목(허용) */
  changed: string[];
}

const names = (list: string[]): string => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` 외 ${list.length - 3}개` : ""}`;

/** 보낸 zip의 항목이 저장본에 모두 있고, 내용 항목은 바이트까지 같은지 본다. 저장본에만 있는 항목은 허용한다 */
export function compareOoxml(sent: Map<string, ZipEntry>, stored: Map<string, ZipEntry>): OoxmlCheck {
  const missing: string[] = [];
  const differing: string[] = [];
  const changed: string[] = [];
  for (const [name, entry] of sent) {
    const found = stored.get(name);
    if (!found) { missing.push(name); continue; }
    const same = found.crc32 === entry.crc32 && found.data.byteLength === entry.data.byteLength && found.data.every((value, index) => value === entry.data[index]);
    if (same) continue;
    if (isPlumbingEntry(name)) changed.push(name);
    else differing.push(name);
  }
  const added = [...stored.keys()].filter(name => !sent.has(name));
  const problems: string[] = [];
  if (missing.length > 0) problems.push(`저장본에 없는 항목 ${missing.length}개(${names(missing)})`);
  if (differing.length > 0) problems.push(`내용이 달라진 항목 ${differing.length}개(${names(differing)})`);
  return { ok: problems.length === 0, reason: problems.join(", "), added, changed };
}

/** 저장본 바이트가 보낸 Office 파일의 내용을 그대로 담은 온전한 zip인지 확인한다 */
export function checkStoredOoxml(sent: Map<string, ZipEntry>, stored: Uint8Array): OoxmlCheck {
  const read = readZip(stored);
  if (!read.ok) return { ok: false, reason: `저장본이 온전한 zip이 아님(${read.reason})`, added: [], changed: [] };
  return compareOoxml(sent, read.entries);
}
