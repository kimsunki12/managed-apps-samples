// ResultStore 구현. 낮은 층(StoreTransport) 위에서 재시도 · 되읽기 검증 · 덮어쓰기 · 동시 업로드 상한 · 진행 상태 파일을 한 번만 구현한다.
// SharePoint(sharepointTransport.ts)와 메모리 모의(memory.ts)가 같은 이 코드를 지나므로 시험이 실제 경로를 그대로 검증한다.
import {
  RESUME_FILE_NAME, RESUME_SCHEMA, StoreError,
  type FileDigest, type PutItem, type PutManyOptions, type PutManyOutcome, type PutOptions, type PutResult, type PutRewrite,
  type ResultStore, type ResumeState, type StoreEntry, type StoreErrorCode, type StoreOptions, type StorePath, type StoreTransport,
} from "./types.ts";
import { checkStoredOoxml, isOoxmlName, readZip, type OoxmlCheck } from "./ooxml.ts";
import { parentOf, splitPath, validatePath } from "./paths.ts";
import { createGate, defaultSleep, errorText, nameKey, sha256Hex } from "./util.ts";

export const DEFAULT_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 400;
export const DEFAULT_CONCURRENCY = 4;
export const MAX_CONCURRENCY = 16;
const TEMP_MARK = ".tmp-";

/** 끊긴 저장이 남기는 임시 파일 이름(`<이름>.tmp-<토큰>`). 이 모양의 이름으로는 일반 파일을 저장할 수 없다 */
export const isTempName = (name: string): boolean => /\.tmp-[0-9a-z]+$/i.test(name);

const defaultToken = () => crypto.randomUUID().replaceAll("-", "").slice(0, 10);

function wrap(code: StoreErrorCode, error: unknown, path: string, attempts: number): StoreError {
  return error instanceof StoreError ? error : new StoreError(code, errorText(error), path, attempts, error);
}

function assertNotAborted(signal: AbortSignal | undefined, path: string): void {
  if (signal?.aborted) throw new StoreError("ABORTED", "저장이 중단되었습니다.", path);
}

function integer(value: number | undefined, fallback: number, min: number, max: number, label: string): number {
  const chosen = value ?? fallback;
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) {
    throw new StoreError("INVALID_ARGUMENT", `${label}은(는) ${min}~${max} 사이 정수여야 합니다: ${chosen}`);
  }
  return chosen;
}

/** 진행 상태 파일 내용을 검사한다. 모양이 다르면 RESUME_STATE_INVALID */
export function parseResumeState(value: unknown, path = ""): ResumeState {
  const bad = (why: string) => new StoreError("RESUME_STATE_INVALID", `진행 상태 파일을 읽을 수 없습니다(${why}).`, path);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("객체가 아님");
  const row = value as Record<string, unknown>;
  if (row.schema !== RESUME_SCHEMA) throw bad("schema 불일치");
  if (typeof row.planSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.planSha256)) throw bad("planSha256");
  if (!Number.isInteger(row.expectedCount) || (row.expectedCount as number) < 0) throw bad("expectedCount");
  if (row.status !== "running" && row.status !== "complete") throw bad("status");
  if (typeof row.startedAt !== "string" || typeof row.updatedAt !== "string") throw bad("시각");
  if (!row.files || typeof row.files !== "object" || Array.isArray(row.files)) throw bad("files");
  for (const [name, record] of Object.entries(row.files as Record<string, unknown>)) {
    const file = record as Record<string, unknown> | null;
    if (!file || typeof file !== "object" || !Number.isInteger(file.size) || typeof file.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(file.sha256) || typeof file.savedAt !== "string") throw bad(`files.${name}`);
  }
  if (row.meta !== undefined && (row.meta === null || typeof row.meta !== "object" || Array.isArray(row.meta))) throw bad("meta");
  return row as unknown as ResumeState;
}

export function createStore(transport: StoreTransport, options: StoreOptions = {}): ResultStore {
  const retries = integer(options.retries, DEFAULT_RETRIES, 0, 10, "재시도 횟수");
  const retryDelayMs = integer(options.retryDelayMs, DEFAULT_RETRY_DELAY_MS, 0, 60_000, "재시도 간격");
  const defaultConcurrency = integer(options.concurrency, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY, "동시 업로드 수");
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const token = options.token ?? defaultToken;
  // 이 저장소가 동시에 보내는 createFile 수의 상한. putFile · putMany · 진행 상태 파일 쓰기가 모두 이 자리를 나눠 쓴다
  const uploadSlot = createGate(defaultConcurrency);

  // 있다고 확인한 폴더. 쓰기가 실패하면 비운다(누가 폴더를 지웠을 수 있으므로)
  const knownFolders = new Set<string>();
  const creating = new Map<string, Promise<void>>();

  async function createFolders(path: StorePath): Promise<void> {
    const parts = splitPath(path);
    // 가장 깊은 기존 폴더를 찾고(잎에서 위로), 그 아래만 만든다
    let existing = 0;
    for (let depth = parts.length; depth >= 1; depth--) {
      const level = parts.slice(0, depth).join("/");
      if (knownFolders.has(nameKey(level))) { existing = depth; break; }
      if (await transport.statFolder(level)) { knownFolders.add(nameKey(level)); existing = depth; break; }
    }
    for (let depth = existing + 1; depth <= parts.length; depth++) {
      const level = parts.slice(0, depth).join("/");
      await transport.createFolder(level);
      knownFolders.add(nameKey(level));
    }
  }

  function ensureFolder(path: StorePath): Promise<void> {
    const clean = validatePath(path);
    const key = nameKey(clean);
    if (knownFolders.has(key)) return Promise.resolve();
    let promise = creating.get(key);
    if (!promise) {
      promise = createFolders(clean).finally(() => creating.delete(key));
      creating.set(key, promise);
    }
    return promise.catch(error => { throw wrap("WRITE_FAILED", error, clean, 0); });
  }

  async function readOnce(path: StorePath): Promise<Uint8Array> {
    try { return await transport.readFile(path); }
    catch (error) { throw wrap("READ_FAILED", error, path, 0); }
  }

  /** 읽기. 요청 실패 · 기대와 다른 내용은 재시도하고, 없는 파일(NOT_FOUND)과 중단은 바로 던진다 */
  async function readVerified(path: StorePath, expect: Partial<FileDigest> | undefined, tries: number, signal?: AbortSignal): Promise<Uint8Array> {
    let last: StoreError | null = null;
    for (let attempt = 1; attempt <= tries + 1; attempt++) {
      assertNotAborted(signal, path);
      try {
        const bytes = await readOnce(path);
        if (expect?.size !== undefined && bytes.byteLength !== expect.size) {
          throw new StoreError("VERIFY_MISMATCH", `${path}: 읽은 크기 ${bytes.byteLength} bytes가 기대한 ${expect.size} bytes와 다릅니다.`, path, attempt);
        }
        if (expect?.sha256 !== undefined && await sha256Hex(bytes) !== expect.sha256.toLowerCase()) {
          throw new StoreError("VERIFY_MISMATCH", `${path}: 읽은 내용의 sha256이 기대한 값과 다릅니다.`, path, attempt);
        }
        return bytes;
      } catch (error) {
        last = wrap("READ_FAILED", error, path, attempt);
        if (last.code === "NOT_FOUND" || last.code === "ABORTED") throw last;
        if (attempt <= tries) await sleep(retryDelayMs * attempt);
      }
    }
    throw last!;
  }

  async function getFile(path: StorePath, expect?: Partial<FileDigest>): Promise<Uint8Array> {
    return readVerified(validatePath(path), expect, retries);
  }

  async function stat(path: StorePath): Promise<StoreEntry | null> {
    const clean = validatePath(path);
    return (await transport.statFile(clean)) ?? (await transport.statFolder(clean));
  }

  async function putFile(path: StorePath, bytes: Uint8Array, put: PutOptions = {}): Promise<PutResult> {
    const startedAt = now().getTime();
    const clean = validatePath(path);
    const { folder, name } = parentOf(clean);
    if (!(bytes instanceof Uint8Array)) throw new StoreError("INVALID_ARGUMENT", "저장할 내용은 Uint8Array여야 합니다.", clean);
    if (isTempName(name)) throw new StoreError("PATH_INVALID", `임시 파일 이름(.tmp-…)으로는 저장할 수 없습니다: ${clean}`, clean);
    const tries = integer(put.retries, retries, 0, 10, "재시도 횟수");
    const sha256 = await sha256Hex(bytes);
    if (put.sha256 !== undefined && put.sha256.toLowerCase() !== sha256) {
      throw new StoreError("INVALID_ARGUMENT", `${clean}: 넘겨받은 sha256이 내용에서 계산한 값과 다릅니다.`, clean);
    }
    const size = bytes.byteLength;
    assertNotAborted(put.signal, clean);
    await ensureFolder(folder);

    // Office 파일은 라이브러리가 올리는 순간 다시 써서 바이트가 달라진다. 그래서 보낸 zip의 내용 항목이 저장본에 그대로 있는지로 확인하고,
    // 저장된 바이트의 크기 · sha256을 그 파일의 지문으로 돌려준다. 이름이 Office 형식이 아니거나 보낸 내용이 zip이 아니면 엄격하게(바이트 · sha256 동일) 확인한다.
    const sentZip = isOoxmlName(name) ? readZip(bytes) : null;
    const sentEntries = sentZip?.ok ? sentZip.entries : null;
    const ooxmlResult = async (stored: Uint8Array, check: OoxmlCheck): Promise<{ size: number; sha256: string; rewritten?: PutRewrite }> => {
      const storedSha = await sha256Hex(stored);
      const same = stored.byteLength === size && storedSha === sha256;
      return { size: stored.byteLength, sha256: storedSha, ...(same ? {} : { rewritten: { sentSize: size, sentSha256: sha256, added: check.added, changed: check.changed } }) };
    };

    const existing = await transport.statFile(clean);
    if (existing) {
      if (sentEntries) {
        const current = await readVerified(clean, undefined, tries, put.signal);
        const check = checkStoredOoxml(sentEntries, current);
        if (check.ok) {
          return { path: clean, ...await ooxmlResult(current, check), attempts: 0, replaced: false, reused: true, ms: now().getTime() - startedAt };
        }
      } else if (existing.size === size) {
        const current = await readVerified(clean, undefined, tries, put.signal);
        if (current.byteLength === size && await sha256Hex(current) === sha256) {
          return { path: clean, size, sha256, attempts: 0, replaced: false, reused: true, ms: now().getTime() - startedAt };
        }
      }
      if (!put.overwrite) throw new StoreError("EXISTS", `${clean}: 같은 이름에 다른 내용의 파일이 이미 있습니다(덮어쓰기를 허락하지 않음).`, clean);
    }

    // 덮어쓰기는 항상 임시 이름으로 쓰고 확정한다: 되읽기에 실패해도 옛 파일이 그대로 남는다
    const atomic = put.atomic === true || existing !== null;
    const target = atomic ? `${name}${TEMP_MARK}${token()}` : name;
    const targetPath = `${folder}/${target}`;
    let last: StoreError | null = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= tries + 1; attempt++) {
      assertNotAborted(put.signal, clean);
      attempts = attempt;
      try {
        await ensureFolder(folder);
        // 앞 시도가 남긴 것(응답만 잃은 성공 포함)은 지우고 새로 쓴다
        if (attempt > 1) await transport.remove(targetPath);
        let created: { size: number };
        try { created = await uploadSlot(() => transport.createFile(folder, target, bytes)); }
        catch (error) { throw wrap("WRITE_FAILED", error, clean, attempt); }
        // 서버가 알려 준 크기는 Office 파일에서는 다시 쓴 뒤의 크기라 보낸 크기와 같다고 볼 수 없다(되읽은 바이트로만 확인한다)
        if (!sentEntries && created.size !== size) {
          throw new StoreError("VERIFY_MISMATCH", `${clean}: 서버가 알려 준 저장 크기 ${created.size} bytes가 보낸 ${size} bytes와 다릅니다.`, clean, attempt);
        }
        const back = await readOnce(targetPath);
        if (sentEntries) {
          const check = checkStoredOoxml(sentEntries, back);
          if (!check.ok) throw new StoreError("VERIFY_MISMATCH", `${clean}: 저장 직후 되읽은 Office 파일이 보낸 내용과 다릅니다 — ${check.reason} (보낸 ${size} bytes, 저장본 ${back.byteLength} bytes).`, clean, attempt);
          if (!atomic) return { path: clean, ...await ooxmlResult(back, check), attempts, replaced: existing !== null, reused: false, ms: now().getTime() - startedAt };
        } else if (back.byteLength !== size || await sha256Hex(back) !== sha256) {
          throw new StoreError("VERIFY_MISMATCH", `${clean}: 저장 직후 되읽은 내용이 보낸 내용과 다릅니다(크기 ${back.byteLength}/${size} bytes).`, clean, attempt);
        }
        if (atomic) {
          try { await transport.move(targetPath, clean, true); }
          catch (error) { throw wrap("WRITE_FAILED", error, clean, attempt); }
          if (sentEntries) {
            // 이름을 바꾼 뒤에도 라이브러리가 다시 쓸 수 있어, 제 이름의 파일을 다시 읽어 확인하고 그 바이트를 지문으로 삼는다
            const placedBytes = await readOnce(clean);
            const check = checkStoredOoxml(sentEntries, placedBytes);
            if (!check.ok) throw new StoreError("VERIFY_MISMATCH", `${clean}: 이름을 확정한 뒤 Office 파일이 보낸 내용과 다릅니다 — ${check.reason} (보낸 ${size} bytes, 저장본 ${placedBytes.byteLength} bytes).`, clean, attempt);
            return { path: clean, ...await ooxmlResult(placedBytes, check), attempts, replaced: existing !== null, reused: false, ms: now().getTime() - startedAt };
          }
          const placed = await transport.statFile(clean);
          if (!placed || placed.size !== size) {
            throw new StoreError("VERIFY_MISMATCH", `${clean}: 이름을 확정한 뒤 크기가 보낸 ${size} bytes와 다릅니다.`, clean, attempt);
          }
        }
        return { path: clean, size, sha256, attempts, replaced: existing !== null, reused: false, ms: now().getTime() - startedAt };
      } catch (error) {
        last = wrap("WRITE_FAILED", error, clean, attempt);
        knownFolders.clear();
        if (last.code === "ABORTED") throw last;
        if (attempt <= tries) await sleep(retryDelayMs * attempt);
      }
    }
    // 우리가 쓴 틀린 내용이 제 이름이나 임시 이름에 남지 않게 치운다. 다른 쓰기가 만든 파일일 수 있는 직접 쓰기의 요청 실패는 건드리지 않는다
    if (atomic || last!.code === "VERIFY_MISMATCH") await transport.remove(targetPath).catch(() => false);
    throw new StoreError(last!.code, `${last!.message} (${attempts}번 시도)`, clean, attempts, last);
  }

  async function putMany(items: readonly PutItem[], many: PutManyOptions = {}): Promise<PutManyOutcome> {
    // 이번 호출의 일꾼 수. 저장소 전체 상한(uploadSlot)을 넘겨 올리지는 않는다
    const concurrency = integer(many.concurrency, defaultConcurrency, 1, MAX_CONCURRENCY, "동시 업로드 수");
    const failFast = many.failFast !== false;
    const seen = new Set<string>();
    for (const item of items) {
      const key = nameKey(validatePath(item.path));
      if (seen.has(key)) throw new StoreError("INVALID_ARGUMENT", `같은 경로가 두 번 들어 있습니다(대소문자 구분 없음): ${item.path}`, item.path);
      seen.add(key);
    }
    const written = new Map<number, PutResult>();
    const failed = new Map<number, { path: StorePath; error: StoreError }>();
    let next = 0;
    let stop = false;
    let done = 0;
    const worker = async () => {
      while (!stop) {
        if (many.signal?.aborted) { stop = true; return; }
        const index = next++;
        if (index >= items.length) return;
        const item = items[index];
        try {
          const result = await putFile(item.path, item.bytes, {
            overwrite: item.overwrite ?? many.overwrite, atomic: item.atomic, retries: many.retries, sha256: item.sha256, signal: many.signal,
          });
          written.set(index, result);
          many.onProgress?.({ done: ++done, total: items.length, path: item.path, outcome: result.reused ? "reused" : "written" });
        } catch (error) {
          const wrapped = wrap("WRITE_FAILED", error, item.path, 0);
          failed.set(index, { path: item.path, error: wrapped });
          many.onProgress?.({ done: ++done, total: items.length, path: item.path, outcome: "failed" });
          if (failFast || wrapped.code === "ABORTED") stop = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    const skipped = items.filter((_, index) => !written.has(index) && !failed.has(index)).map(item => item.path);
    const order = <T>(map: Map<number, T>) => [...map.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
    return { ok: failed.size === 0 && skipped.length === 0, written: order(written), failed: order(failed), skipped };
  }

  async function readResumeState(folder: StorePath): Promise<ResumeState | null> {
    const path = `${validatePath(folder)}/${RESUME_FILE_NAME}`;
    if (!await transport.statFile(path)) return null;
    const bytes = await readVerified(path, undefined, retries);
    try { return parseResumeState(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), path); }
    catch (error) {
      if (error instanceof StoreError) throw error;
      throw new StoreError("RESUME_STATE_INVALID", `진행 상태 파일을 읽을 수 없습니다(${errorText(error)}).`, path, 0, error);
    }
  }

  async function writeResumeState(folder: StorePath, state: ResumeState): Promise<void> {
    const path = `${validatePath(folder)}/${RESUME_FILE_NAME}`;
    parseResumeState(state, path);
    await putFile(path, new TextEncoder().encode(`${JSON.stringify(state, null, 2)}\n`), { overwrite: true, atomic: true });
  }

  return {
    ensureFolder,
    putFile,
    getFile,
    async list(path) {
      const clean = validatePath(path);
      return [...await transport.list(clean)].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    },
    async exists(path) { return (await stat(path)) !== null; },
    stat,
    async move(from, to, moveOptions = {}) {
      const source = validatePath(from);
      const { folder } = parentOf(validatePath(to));
      if (!moveOptions.overwrite && await transport.statFile(to)) throw new StoreError("EXISTS", `${to}: 이미 파일이 있어 옮기지 않았습니다.`, to);
      await ensureFolder(folder);
      await transport.move(source, to, moveOptions.overwrite === true);
    },
    async remove(path) { return transport.remove(validatePath(path)); },
    putMany,
    readResumeState,
    writeResumeState,
  };
}
