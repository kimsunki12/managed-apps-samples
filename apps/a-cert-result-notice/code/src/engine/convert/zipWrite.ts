// Python zipfile.ZipFile(…, "w") + writestr(ZipInfo(name, (2000,1,1,0,0,0)), data) 와 바이트까지 같은 작은 ZIP 작성기.
// 압축은 pako(zlib 1.2.x 포팅) deflateRaw level 6 — CPython zlib 기본 압축(level -1 → 6, wbits -15, memLevel 8)과 바이트가 같다.
// 긴 일(압축·crc·합치기)은 생성기(Job)로 쓰고, 중간중간 yield 한다. 동기 함수는 같은 Job을 runSync로 돌린다.
import { Inflate, inflateSync } from "fflate";
// @ts-ignore pako에는 @types가 없다.
import pako from "pako";
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";

const textEncoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

// 양보 사이 일의 크기(바이트). 한 조각이 대략 1~3 ms가 되도록 잡았다.
const DEFLATE_SLICE = 16 * 1024;
const CRC_SLICE = 256 * 1024;
const COPY_SLICE = 4 * 1024 * 1024;
// 압축된 입력이 이보다 작으면 한 번에 푼다. 큰 입력은 조각 크기(압축 바이트)를 출력량에 맞춰 늘리고 줄인다.
const INFLATE_DIRECT = 4 * 1024;
const INFLATE_SLICE_MIN = 128;
const INFLATE_SLICE_MAX = 16 * 1024;
const INFLATE_OUT_LOW = 32 * 1024;
const INFLATE_OUT_HIGH = 192 * 1024;

function crcUpdate(crc: number, data: Uint8Array, start: number, end: number): number {
  for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

export function crc32(data: Uint8Array): number {
  return (crcUpdate(0xffffffff, data, 0, data.length) ^ 0xffffffff) >>> 0;
}

export function* crc32Job(data: Uint8Array): Job<number> {
  let crc = 0xffffffff;
  for (let at = 0; at < data.length; at += CRC_SLICE) {
    crc = crcUpdate(crc, data, at, Math.min(at + CRC_SLICE, data.length));
    if (at + CRC_SLICE < data.length) yield "crc32";
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// zlib.compressobj(-1, DEFLATED, -15)로 한 번에 압축한 것과 같은 raw deflate 바이트.
// 큰 입력은 pako 스트리밍(Deflate)에 조각 단위로 먹인다. flush 없이 먹이면 zlib 출력은 입력을 어떻게 나눴는지와 무관하다.
export function* deflateRawJob(data: Uint8Array): Job<Uint8Array> {
  if (data.length <= DEFLATE_SLICE * 2) return pako.deflateRaw(data, { level: 6 });
  const deflator = new pako.Deflate({ raw: true, level: 6 });
  for (let at = 0; at < data.length; at += DEFLATE_SLICE) {
    const end = Math.min(at + DEFLATE_SLICE, data.length);
    const last = end === data.length;
    deflator.push(data.subarray(at, end), last);
    if (deflator.err) throw deflator.msg || String(deflator.err);
    if (!last) yield "deflate";
  }
  return deflator.result;
}

export function deflateRaw(data: Uint8Array): Uint8Array {
  return runSync(deflateRawJob(data));
}

// 미리 압축해 둔 바이트(같은 data를 거듭 쓸 때): compressed = deflateRaw(data), crc = crc32(data)여야 한다
export interface PackedData {
  compressed: Uint8Array;
  crc: number;
}

export function* packJob(data: Uint8Array): Job<PackedData> {
  const compressed = yield* deflateRawJob(data);
  const crc = data.length <= CRC_SLICE ? crc32(data) : yield* crc32Job(data);
  return { compressed, crc };
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  // 0 = stored, 8 = deflate(기본). make_reproducible은 원래 압축 방식을 그대로 둔다.
  method?: number;
  // 있으면 method 8에서 압축·crc를 다시 계산하지 않고 이 값을 쓴다
  packed?: PackedData;
}

const textDecoder = new TextDecoder("utf-8");

// 압축된 바이트를 스트리밍으로 풀어 합친다 (inflateSync와 같은 바이트). 한 번에 나오는 출력이 대략 수십 KB가 되도록
// 압축 조각의 크기를 맞춘다: 잘 압축된 XML(압축비 수십 배)도 한 번 양보 사이가 짧게 유지된다.
// sizeHint(풀린 크기, 알면)가 크면 압축 입력이 작아도 한 번에 풀지 않는다. 힌트는 방식만 고르고 결과 바이트에는 영향이 없다.
export function* inflateRawJob(raw: Uint8Array, sizeHint?: number): Job<Uint8Array> {
  if (raw.length <= INFLATE_DIRECT && (sizeHint === undefined || sizeHint <= INFLATE_OUT_HIGH)) return inflateSync(raw);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const inflater = new Inflate((chunk) => {
    chunks.push(chunk);
    total += chunk.length;
  });
  let slice = INFLATE_SLICE_MIN * 4;
  let at = 0;
  while (at < raw.length) {
    const end = Math.min(at + slice, raw.length);
    const last = end === raw.length;
    const before = total;
    inflater.push(raw.subarray(at, end), last);
    at = end;
    if (last) break;
    const produced = total - before;
    if (produced > INFLATE_OUT_HIGH) slice = Math.max(INFLATE_SLICE_MIN, slice >> 1);
    else if (produced < INFLATE_OUT_LOW) slice = Math.min(INFLATE_SLICE_MAX, slice << 1);
    yield "inflate";
  }
  const out = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

// ZipFile(path).infolist() + read() — 중앙 디렉터리 순서대로 [이름, 압축 방식, 풀린 데이터]
export function* readZipJob(bytes: Uint8Array): Job<ZipEntry[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("File is not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let position = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(position, true) !== 0x02014b50) throw new Error("Bad magic number for central directory");
    const method = view.getUint16(position + 10, true);
    const compressedSize = view.getUint32(position + 20, true);
    const uncompressedSize = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const localOffset = view.getUint32(position + 42, true);
    const name = textDecoder.decode(bytes.subarray(position + 46, position + 46 + nameLength));
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("Bad magic number for file header");
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const raw = bytes.subarray(start, start + compressedSize);
    let data: Uint8Array;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = yield* inflateRawJob(raw, uncompressedSize);
    else throw new Error(`That compression method is not supported: ${method}`);
    entries.push({ name, data, method });
    position += 46 + nameLength + extraLength + commentLength;
    yield "zip:read";
  }
  return entries;
}

export function readZip(bytes: Uint8Array): ZipEntry[] {
  return runSync(readZipJob(bytes));
}

// 고정 시각 (2000,1,1,0,0,0): DOS 날짜 ((2000-1980)<<9)|(1<<5)|1 = 0x2821, 시각 0
const DOS_DATE = 0x2821;
const DOS_TIME = 0x0000;
const EXTERNAL_ATTR = (0o600 << 16) >>> 0;

// entries 순서 그대로 쓴다. 모든 항목은 deflate(8), create_system 0, flag 0, extra·comment 없음, 날짜 2000-01-01.
export function* writeZipJob(entries: Iterable<ZipEntry | [string, Uint8Array]>): Job<Uint8Array> {
  // [지역 머리글, 압축 데이터] 쌍을 차례로 쌓아 두었다가 마지막에 한 번만 복사한다
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  let count = 0;
  for (const item of entries) {
    const name = Array.isArray(item) ? item[0] : item.name;
    const data = Array.isArray(item) ? item[1] : item.data;
    const method = Array.isArray(item) ? 8 : (item.method ?? 8);
    const packed = Array.isArray(item) || method === 0 ? undefined : item.packed;
    const nameBytes = textEncoder.encode(name);
    let compressed: Uint8Array;
    let crc: number;
    if (packed) {
      compressed = packed.compressed;
      crc = packed.crc;
    } else {
      compressed = method === 0 ? data : yield* deflateRawJob(data);
      if (data.length > DEFLATE_SLICE * 2) yield "zip:deflated";
      crc = data.length <= CRC_SLICE ? crc32(data) : yield* crc32Job(data);
    }

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // 필요한 버전
    lv.setUint16(6, 0, true); // flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint8(4, 20); // 만든 버전
    cv.setUint8(5, 0); // create_system 0 (MS-DOS)
    cv.setUint16(6, 20, true); // 필요한 버전
    cv.setUint16(8, 0, true); // flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk
    cv.setUint16(36, 0, true); // internal_attr
    cv.setUint32(38, EXTERNAL_ATTR, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    parts.push(local, compressed);
    centrals.push(central);
    offset += local.length + compressed.length;
    count += 1;
    yield "zip:entry";
  }
  let centralSize = 0;
  for (const central of centrals) centralSize += central.length;
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let position = 0;
  let copied = 0;
  for (const part of parts) {
    out.set(part, position);
    position += part.length;
    copied += part.length;
    if (copied >= COPY_SLICE) {
      copied = 0;
      yield "zip:join";
    }
  }
  for (const part of centrals) {
    out.set(part, position);
    position += part.length;
  }
  out.set(end, position);
  return out;
}

export function writeZip(entries: Iterable<ZipEntry | [string, Uint8Array]>): Uint8Array {
  return runSync(writeZipJob(entries));
}
