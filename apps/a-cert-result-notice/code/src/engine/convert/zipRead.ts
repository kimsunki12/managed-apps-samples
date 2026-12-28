// zip 읽기: fflate를 감싼다. Python zipfile처럼 이름은 "/" 로 통일하고(Windows 규칙), 읽을 때마다 필요한 항목만 푼다.
// 열 때 중앙 디렉터리를 한 번만 읽어 항목 표를 만들어 두고(read가 매번 다시 훑지 않는다), 큰 deflate 항목은
// readJob이 압축 바이트를 조각으로 나눠 풀면서 조각 사이에 양보한다. 결과(바이트·오류)는 read와 같다.
import { Inflate, inflateSync, unzipSync } from "fflate";
import type { Job } from "./yielding.ts";

// 시작 단계(zip 구조 자체)가 깨졌을 때. Python의 zipfile.BadZipFile에 해당한다.
export class BadZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadZipError";
  }
}

// 없는 항목을 읽으려 했을 때. Python의 KeyError에 해당한다.
export class ZipKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipKeyError";
  }
}

// 모든 항목의 풀린 크기 합계 상한 (검토 D S2: 압축 폭탄). 업로드 10MB 제한은 압축된 크기에만 걸린다
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

// 풀린 크기 합계가 상한을 넘을 때. 열기 단계에서 막으므로 BadZipError로 다뤄진다(부른 쪽이 열기 오류로 보인다)
export class ZipTooLargeError extends BadZipError {
  constructor(total: number) {
    const mb = (bytes: number) => Math.ceil(bytes / (1024 * 1024)).toLocaleString("en-US");
    super(`압축을 풀면 ${mb(total)}MB가 되어 상한 ${mb(MAX_TOTAL_UNCOMPRESSED_BYTES)}MB를 넘습니다. 파일이 망가졌거나 정상 Excel·Word 파일이 아닐 수 있으니 원본을 다시 저장해 올려 주세요.`);
    this.name = "ZipTooLargeError";
  }
}

export interface ZipArchive {
  // ZipFile.namelist() (경로 구분은 "/")
  namelist(): string[];
  has(name: string): boolean;
  // ZipFile.read(name): 없으면 ZipKeyError
  read(name: string): Uint8Array;
  // read와 같은 결과를 내되, 큰 항목은 조각으로 풀며 중간에 양보한다
  readJob(name: string): Job<Uint8Array>;
}

// 풀린 크기가 이 이하면 한 번에 푼다(1 MB를 푸는 데 몇 ms)
const SMALL_ENTRY_BYTES = 1 << 20;
// 한 조각이 풀어내는 바이트 수의 목표(대략 2~3 ms). 압축률로 압축 조각 크기를 정한다
const SLICE_OUTPUT_BYTES = 384 * 1024;
const MIN_SLICE_INPUT = 16 * 1024;
const MAX_SLICE_INPUT = 128 * 1024;
// 이보다 큰 항목은 조각 풀기를 하지 않고 read에 맡긴다
const MAX_STREAM_BYTES = 1 << 30;

const b2 = (d: Uint8Array, b: number): number => d[b] | (d[b + 1] << 8);
const b4 = (d: Uint8Array, b: number): number => (d[b] | (d[b + 1] << 8) | (d[b + 2] << 16) | (d[b + 3] << 24)) >>> 0;

interface Entry {
  // zip 안의 원래 이름(역슬래시 포함)
  original: string;
  method: number;
  flags: number;
  compressed: number;
  size: number;
  // 압축 데이터가 시작되는 위치: fflate와 같게 로컬 헤더 + 30 + 이름 길이 + 추가 필드 길이
  start: number;
}

interface FilterInfo {
  name: string;
  size: number;
  originalSize: number;
  compression: number;
}

// 중앙 디렉터리를 fflate의 unzipSync와 같은 방식으로 한 번 더 읽어 위치를 알아 둔다.
// zip64이거나 fflate가 본 항목과 어긋나면 null: 그러면 read는 예전처럼 unzipSync에 맡긴다.
function readDirectory(data: Uint8Array, infos: FilterInfo[]): Entry[] | null {
  let e = data.length - 22;
  for (; b4(data, e) !== 0x6054b50; --e) {
    if (!e || data.length - e > 65558) return null;
  }
  const count = b2(data, e + 8);
  if (count !== infos.length) return null;
  if (b4(data, e - 20) === 0x7064b50) return null;
  let o = b4(data, e + 16);
  const entries: Entry[] = [];
  for (let i = 0; i < count; ++i) {
    const nameLength = b2(data, o + 28);
    const extraLength = b2(data, o + 30);
    const commentLength = b2(data, o + 32);
    const compressed = b4(data, o + 20);
    const size = b4(data, o + 24);
    const offset = b4(data, o + 42);
    const method = b2(data, o + 10);
    const info = infos[i];
    if (compressed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) return null;
    if (info.compression !== method || info.size !== compressed || info.originalSize !== size) return null;
    entries.push({
      original: info.name,
      method,
      flags: b2(data, o + 8),
      compressed,
      size,
      start: offset + 30 + b2(data, offset + 26) + b2(data, offset + 28),
    });
    o += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function openZip(bytes: Uint8Array): ZipArchive {
  const originals = new Map<string, string>();
  const infos: FilterInfo[] = [];
  try {
    // 압축은 풀지 않고 중앙 디렉터리의 이름만 모은다
    unzipSync(bytes, {
      filter: (file) => {
        originals.set(file.name.replaceAll("\\", "/"), file.name);
        infos.push({ name: file.name, size: file.size, originalSize: file.originalSize, compression: file.compression });
        return false;
      },
    });
  } catch (error) {
    throw new BadZipError(error instanceof Error ? error.message : "File is not a zip file");
  }
  // 항목마다 실제로 푸는 크기는 중앙 디렉터리가 적은 풀린 크기만큼으로 묶인다(read·readJob·unzipSync 모두 그 크기의 버퍼에 푼다).
  // 그래서 적힌 크기의 합계가 상한 이하면 전부 풀어도 상한을 넘지 않는다. 넘으면 아무것도 풀기 전에 멈춘다
  const total = infos.reduce((sum, info) => sum + info.originalSize, 0);
  if (total > MAX_TOTAL_UNCOMPRESSED_BYTES) throw new ZipTooLargeError(total);
  const names = [...originals.keys()];

  // 같은 이름이 둘이면 마지막 항목이 이긴다 (unzipSync의 out[name] 덮어쓰기와 같다)
  const table = new Map<string, Entry>();
  const directory = readDirectory(bytes, infos);
  if (directory !== null) for (const entry of directory) table.set(entry.original.replaceAll("\\", "/"), entry);

  const missing = (name: string): ZipKeyError => new ZipKeyError(`There is no item named '${name}' in the archive`);

  const readViaUnzip = (name: string, original: string): Uint8Array => {
    const out = unzipSync(bytes, { filter: (file) => file.name === original });
    const data = out[original];
    if (data === undefined) throw missing(name);
    return data;
  };

  const read = (name: string): Uint8Array => {
    const original = originals.get(name);
    if (original === undefined) throw missing(name);
    const entry = table.get(name);
    if (entry !== undefined) {
      // unzipSync가 하는 일과 같다(stored는 복사, deflate는 풀린 크기만큼 버퍼를 잡아 푼다). 다른 방식은 unzipSync가 오류를 낸다
      const raw = bytes.subarray(entry.start, entry.start + entry.compressed);
      if (entry.method === 0) return new Uint8Array(raw);
      if (entry.method === 8) return inflateSync(raw, { out: new Uint8Array(entry.size) });
    }
    return readViaUnzip(name, original);
  };

  // 조각으로 풀 수 없거나 풀다가 무엇이든 어긋나면 null (부른 쪽이 read로 같은 결과·같은 오류를 낸다)
  function* inflateSliced(entry: Entry): Generator<string, Uint8Array | null, undefined> {
    const raw = bytes.subarray(entry.start, entry.start + entry.compressed);
    if (raw.length !== entry.compressed || raw.length === 0) return null;
    const out = new Uint8Array(entry.size);
    let written = 0;
    let overflow = false;
    const inflate = new Inflate((chunk) => {
      if (written + chunk.length > out.length) {
        overflow = true;
        return;
      }
      out.set(chunk, written);
      written += chunk.length;
    });
    const ratio = Math.max(1, entry.size / entry.compressed);
    const step = Math.min(MAX_SLICE_INPUT, Math.max(MIN_SLICE_INPUT, Math.floor(SLICE_OUTPUT_BYTES / ratio)));
    for (let pos = 0; pos < raw.length; ) {
      const end = Math.min(pos + step, raw.length);
      const last = end === raw.length;
      try {
        inflate.push(raw.subarray(pos, end), last);
      } catch {
        return null;
      }
      if (overflow) return null;
      pos = end;
      if (!last) yield "zip:inflate";
    }
    return written === entry.size ? out : null;
  }

  function* readJob(name: string): Job<Uint8Array> {
    const original = originals.get(name);
    if (original === undefined) throw missing(name);
    const entry = table.get(name);
    if (entry !== undefined && entry.method === 8 && (entry.flags & 1) === 0 && entry.size > SMALL_ENTRY_BYTES && entry.size <= MAX_STREAM_BYTES) {
      const sliced = yield* inflateSliced(entry);
      if (sliced !== null) return sliced;
    }
    return read(name);
  }

  return {
    namelist: () => names.slice(),
    has: (name) => originals.has(name),
    read,
    readJob,
  };
}
