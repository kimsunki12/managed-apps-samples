// 이어하기: 결과 폴더에 이미 저장된 구간 중 "끝난 것"만 골라낸다. 끝난 구간 = meta 파일이 있고, meta가 적은 모든 파일이
// 저장소에 있으면서 크기·sha256이 맞는 시도(attempt). 하나라도 어긋나면 그 시도는 끝나지 않은 것으로 본다(덮어쓰지 않고 다음 시도 번호로 다시 만든다).
import type { ChunkRecord, ProducedFile, StorePort } from "./ports.ts";

const CHUNK_FILE = /^c(\d{3})\.a(\d+)\.(meta|people\.p\d{2}|diag\.p\d{2})\.json$/;
const META_SCHEMA = "contoso-chunk-meta-v1";

export interface FinishedChunks {
  done: Map<number, ChunkRecord>;
  /** 구간의 다음 시도 번호(저장소에 남은 가장 큰 시도 + 1). 기존 시도 파일은 덮어쓰지 않는다 */
  nextAttempt(chunkNo: number): number;
}

interface MetaFileEntry { name: string; bytes: number; sha256: string }

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hex = /^[0-9a-f]{64}$/;

function parseMeta(bytes: Uint8Array, chunkNo: number, attempt: number): MetaFileEntry[] | null {
  let meta: unknown;
  try { meta = JSON.parse(text(bytes)); } catch { return null; }
  if (!meta || typeof meta !== "object") return null;
  const record = meta as Record<string, unknown>;
  if (record.schemaVersion !== META_SCHEMA || record.chunkNo !== chunkNo || record.attempt !== attempt || !Array.isArray(record.files) || !record.files.length) return null;
  const files: MetaFileEntry[] = [];
  for (const item of record.files) {
    if (!item || typeof item !== "object") return null;
    const entry = item as Record<string, unknown>;
    if (typeof entry.name !== "string" || typeof entry.bytes !== "number" || !Number.isInteger(entry.bytes) || entry.bytes < 1 || typeof entry.sha256 !== "string" || !hex.test(entry.sha256)) return null;
    // 이름은 이 구간·시도의 파일만 허용한다(경로를 바꿔치는 이름을 막는다)
    const match = CHUNK_FILE.exec(entry.name);
    if (!match || Number(match[1]) !== chunkNo || Number(match[2]) !== attempt || match[3] === "meta") return null;
    files.push({ name: entry.name, bytes: entry.bytes, sha256: entry.sha256 });
  }
  return files;
}

export async function loadFinishedChunks(
  store: StorePort,
  folder: string,
  chunkNos: readonly number[],
  sha256: (bytes: Uint8Array) => Promise<string>,
): Promise<FinishedChunks> {
  const listed = (await store.list(folder)).filter(entry => !entry.isFolder);
  const attempts = new Map<number, Set<number>>();
  for (const entry of listed) {
    const match = CHUNK_FILE.exec(entry.name);
    if (!match) continue;
    const no = Number(match[1]);
    if (!attempts.has(no)) attempts.set(no, new Set());
    attempts.get(no)!.add(Number(match[2]));
  }
  const names = new Set(listed.map(entry => entry.name));
  const done = new Map<number, ChunkRecord>();

  for (const no of chunkNos) {
    const seen = [...(attempts.get(no) ?? [])].sort((a, b) => b - a);
    for (const attempt of seen) {
      const metaName = `c${String(no).padStart(3, "0")}.a${attempt}.meta.json`;
      if (!names.has(metaName)) continue;
      try {
        const metaBytes = await store.getFile(`${folder}/${metaName}`);
        const entries = parseMeta(metaBytes, no, attempt);
        if (!entries) continue;
        const files: ProducedFile[] = [];
        for (const entry of entries) {
          if (!names.has(entry.name)) throw new Error("missing");
          const bytes = await store.getFile(`${folder}/${entry.name}`, { size: entry.bytes, sha256: entry.sha256 });
          files.push({ name: entry.name, bytes, sha256: entry.sha256, size: bytes.byteLength });
        }
        done.set(no, { chunkNo: no, attempt, files, meta: { name: metaName, bytes: metaBytes, sha256: await sha256(metaBytes), size: metaBytes.byteLength } });
        break;
      } catch (error) {
        // 없거나 내용이 다른 파일이 있는 시도만 끝나지 않은 것으로 보고 더 낮은 시도를 본다. 읽기 자체가 실패한 것(연결 문제)은 그대로 올린다
        const code = (error as { code?: unknown } | null)?.code;
        if (code !== "NOT_FOUND" && code !== "VERIFY_MISMATCH" && code !== undefined) throw error;
      }
    }
  }
  return {
    done,
    nextAttempt: chunkNo => Math.max(0, ...(attempts.get(chunkNo) ?? [])) + 1,
  };
}
