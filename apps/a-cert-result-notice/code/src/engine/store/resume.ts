// 결과 폴더 통째 저장과 이어하기.
// 진행 상태 파일(_resume.json)은 참고용이다: 이어하기의 근거는 늘 저장소를 다시 읽은 결과(크기 + 되읽은 sha256)다.
// 흐름: 폴더 확인(되읽기 포함) → resumePlan → 지울 것 지우기 → 나머지 파일 동시 저장 → 확정 파일(result-index.json) 맨 마지막 → 상태 "complete".
import {
  RESUME_FILE_NAME, RESUME_SCHEMA, StoreError,
  type ExpectedFile, type ObservedFile, type ResultStore, type ResumePlan, type ResumeState, type ResumeFileRecord,
  type SaveFolderOptions, type SaveFolderReport, type SaveItem, type StorePath,
} from "./types.ts";
import { isTempName } from "./store.ts";
import { parentOf, validatePath } from "./paths.ts";
import { errorText, mapLimit, nameKey, sha256Hex } from "./util.ts";

/** 이 이름의 파일이 있어야 결과가 끝난 것으로 읽힌다(data/resultIndex.ts RESULT_INDEX_NAME). 그래서 항상 마지막에 쓴다 */
export const DEFAULT_COMMIT_LAST: readonly string[] = ["result-index.json"];
const DEFAULT_STATE_EVERY = 8;
const DEFAULT_INSPECT_CONCURRENCY = 6;

/** 저장하려는 목록의 지문: 이름 순으로 `이름 TAB 크기 TAB sha256 LF`를 이은 글자의 sha256 */
export async function planFingerprint(expected: readonly ExpectedFile[]): Promise<string> {
  const lines = [...expected].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map(file => `${file.name}\t${file.size}\t${file.sha256}\n`);
  return sha256Hex(new TextEncoder().encode(lines.join("")));
}

function indexByName<T extends { name: string }>(files: readonly T[], label: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const file of files) {
    const key = nameKey(file.name);
    if (map.has(key)) throw new StoreError("INVALID_ARGUMENT", `${label}에 같은 이름이 두 번 있습니다(대소문자 구분 없음): ${file.name}`);
    map.set(key, file);
  }
  return map;
}

/**
 * 폴더에서 본 것(existing)과 저장하려는 것(expected)을 견주어 할 일을 정한다. 저장소를 건드리지 않는 순수 함수다.
 * existing의 sha256은 되읽어 확인한 값이며, 크기만 맞고 sha256이 없는 파일은 verify(되읽어 확인할 것)로 돌려준다.
 */
export function resumePlan(existing: readonly ObservedFile[], expected: readonly ExpectedFile[], options: { commitLast?: readonly string[] } = {}): ResumePlan {
  const observed = indexByName(existing, "폴더의 파일 목록");
  const wanted = indexByName(expected, "저장 목록");
  const commit = new Set((options.commitLast ?? DEFAULT_COMMIT_LAST).map(nameKey));
  const plan: ResumePlan = { keep: [], write: [], rewrite: [], verify: [], cleanup: [], extra: [], order: [], invalidate: [], complete: false };

  for (const file of expected) {
    const seen = observed.get(nameKey(file.name));
    if (!seen) plan.write.push(file.name);
    else if (seen.size !== file.size) plan.rewrite.push(file.name);
    else if (seen.sha256 === undefined) plan.verify.push(file.name);
    else if (seen.sha256 === file.sha256) plan.keep.push(file.name);
    else plan.rewrite.push(file.name);
  }
  for (const file of existing) {
    if (isTempName(file.name)) plan.cleanup.push(file.name);
    else if (!wanted.has(nameKey(file.name)) && file.name !== RESUME_FILE_NAME) plan.extra.push(file.name);
  }

  // 다른 파일을 쓰거나 고치는 동안에는 확정 파일이 있으면 안 된다(옛 확정 파일이 새 파일과 섞여 읽히지 않도록). 지우고 마지막에 다시 쓴다
  const otherPending = [...plan.write, ...plan.rewrite].some(name => !commit.has(nameKey(name)));
  if (otherPending) {
    for (const name of [...plan.keep, ...plan.rewrite]) {
      if (!commit.has(nameKey(name))) continue;
      plan.invalidate.push(name);
      plan.keep = plan.keep.filter(item => item !== name);
      plan.rewrite = plan.rewrite.filter(item => item !== name);
      plan.write.push(name);
    }
  }
  const pendingNames = [...plan.write, ...plan.rewrite];
  plan.order = [...pendingNames.filter(name => !commit.has(nameKey(name))), ...pendingNames.filter(name => commit.has(nameKey(name)))];
  plan.complete = !plan.write.length && !plan.rewrite.length && !plan.verify.length;
  return plan;
}

export interface InspectOptions {
  verifyExisting?: "readback" | "listing";
  state?: ResumeState | null;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** 폴더의 파일을 읽어 ObservedFile로 만든다. 크기가 기대와 같은 파일만 되읽는다(크기가 다르면 어차피 다시 쓴다) */
export async function inspectFolder(store: ResultStore, folder: StorePath, expected: readonly ExpectedFile[], options: InspectOptions = {}): Promise<ObservedFile[]> {
  const entries = (await store.list(validatePath(folder))).filter(entry => !entry.isFolder);
  const wanted = indexByName(expected, "저장 목록");
  const trustedFiles = options.verifyExisting === "listing" ? options.state?.files ?? {} : {};
  // 목록 확인 모드: 진행 상태 파일이 기록한 크기 · sha256과 지금 목록의 크기가 모두 같으면 되읽지 않고 믿는다
  const trustedHash = (entry: { name: string; size: number }): string | undefined => {
    const file = wanted.get(nameKey(entry.name));
    const note = file ? trustedFiles[file.name] : undefined;
    return file && note && note.sha256 === file.sha256 && note.size === entry.size ? file.sha256 : undefined;
  };
  const toRead = entries.filter(entry => {
    const file = wanted.get(nameKey(entry.name));
    return !!file && file.size === entry.size && trustedHash(entry) === undefined;
  });
  let done = 0;
  const digests = new Map<string, string>();
  await mapLimit(toRead, options.concurrency ?? DEFAULT_INSPECT_CONCURRENCY, async entry => {
    if (options.signal?.aborted) throw new StoreError("ABORTED", "저장이 중단되었습니다.", entry.path);
    const bytes = await store.getFile(`${folder}/${entry.name}`);
    digests.set(entry.name, await sha256Hex(bytes));
    options.onProgress?.(++done, toRead.length);
  });
  return entries.map(entry => ({ name: entry.name, size: entry.size, sha256: digests.get(entry.name) ?? trustedHash(entry) }));
}

async function describe(items: readonly SaveItem[], folder: StorePath): Promise<{ expected: ExpectedFile[]; byName: Map<string, SaveItem> }> {
  const byName = new Map<string, SaveItem>();
  const expected: ExpectedFile[] = [];
  for (const item of items) {
    if (nameKey(item.name) === nameKey(RESUME_FILE_NAME)) throw new StoreError("INVALID_ARGUMENT", `${RESUME_FILE_NAME}은 진행 상태 파일 이름이라 저장할 수 없습니다.`, folder);
    if (isTempName(item.name)) throw new StoreError("PATH_INVALID", `임시 파일 이름(.tmp-…)으로는 저장할 수 없습니다: ${item.name}`, folder);
    if (parentOf(`${folder}/${item.name}`).folder !== folder) throw new StoreError("PATH_INVALID", `파일 이름에 /를 쓸 수 없습니다: ${item.name}`, folder);
    if (!(item.bytes instanceof Uint8Array)) throw new StoreError("INVALID_ARGUMENT", `${item.name}: 내용은 Uint8Array여야 합니다.`, folder);
    const sha256 = await sha256Hex(item.bytes);
    if (item.sha256 !== undefined && item.sha256.toLowerCase() !== sha256) throw new StoreError("INVALID_ARGUMENT", `${item.name}: 넘겨받은 sha256이 내용에서 계산한 값과 다릅니다.`, folder);
    if (item.size !== undefined && item.size !== item.bytes.byteLength) throw new StoreError("INVALID_ARGUMENT", `${item.name}: 넘겨받은 크기가 내용의 크기와 다릅니다.`, folder);
    expected.push({ name: item.name, size: item.bytes.byteLength, sha256 });
    byName.set(nameKey(item.name), item);
  }
  indexByName(expected, "저장 목록");
  return { expected, byName };
}

/**
 * 결과 폴더(`<회차키>/<실행ID>`)에 파일 묶음을 저장한다. 끊긴 뒤 같은 호출을 그대로 다시 하면 이어서 한다:
 * 이미 맞게 있는 파일은 되읽어 확인만 하고 건너뛰고, 없거나 다른 것만 쓴다. 확정 파일(commitLast)은 맨 마지막에 쓴다.
 * 파일 하나라도 끝내 저장하지 못하면 그 StoreError를 던지고, 상태 파일은 "running"으로 남는다.
 */
export async function saveFolder(store: ResultStore, folder: StorePath, items: readonly SaveItem[], options: SaveFolderOptions = {}): Promise<SaveFolderReport> {
  const startedMs = Date.now();
  const target = validatePath(folder);
  const commitLast = options.commitLast ?? DEFAULT_COMMIT_LAST;
  const stateEvery = options.stateEvery ?? DEFAULT_STATE_EVERY;
  const { expected, byName } = await describe(items, target);
  const planSha256 = await planFingerprint(expected);
  const total = expected.length;
  const warnings: string[] = [];

  let previous: ResumeState | null = null;
  try { previous = await store.readResumeState(target); }
  catch (error) {
    if (!(error instanceof StoreError) || error.code !== "RESUME_STATE_INVALID") throw error;
    warnings.push(`이전 진행 상태 파일을 읽지 못해 무시하고 파일을 모두 다시 확인했습니다: ${errorText(error)}`);
  }
  const planChanged = previous !== null && previous.planSha256 !== planSha256;
  const trustState = options.verifyExisting === "listing" && previous && !planChanged ? previous : null;

  options.onProgress?.({ phase: "inspect", done: 0, total });
  const observed = await inspectFolder(store, target, expected, {
    verifyExisting: options.verifyExisting, state: trustState, signal: options.signal,
    onProgress: (done, count) => options.onProgress?.({ phase: "inspect", done, total: count }),
  });
  const plan = resumePlan(observed, expected, { commitLast });
  if (plan.verify.length) throw new StoreError("INVALID_ARGUMENT", `확인하지 못한 파일이 남았습니다: ${plan.verify.join(", ")}`, target);

  const startedAt = (previous && !planChanged ? previous.startedAt : null) ?? new Date().toISOString();
  const files: Record<string, ResumeFileRecord> = {};
  const record = (name: string) => {
    const file = expected.find(item => item.name === name)!;
    const prior = previous?.files[name];
    const savedAt = prior && prior.sha256 === file.sha256 && prior.size === file.size ? prior.savedAt : new Date().toISOString();
    files[name] = { size: file.size, sha256: file.sha256, savedAt };
  };
  for (const name of plan.keep) record(name);

  // 상태 파일은 참고용이라 쓰기에 실패해도 저장을 멈추지 않고 warnings에 남긴다. 쓰기는 한 줄로 이어서 겹치지 않게 한다
  let stateChain: Promise<void> = Promise.resolve();
  const writeState = (status: ResumeState["status"]) => {
    const snapshot: ResumeState = {
      schema: RESUME_SCHEMA, planSha256, expectedCount: total, status, startedAt, updatedAt: new Date().toISOString(),
      files: { ...files }, ...(options.meta ? { meta: options.meta } : {}),
    };
    stateChain = stateChain.then(async () => {
      try { await store.writeResumeState(target, snapshot); }
      catch (error) {
        if (!(error instanceof StoreError && error.code === "ABORTED")) warnings.push(`진행 상태 파일을 쓰지 못했습니다(저장 결과에는 영향 없음): ${errorText(error)}`);
      }
    });
    return stateChain;
  };

  for (const name of plan.invalidate) await store.remove(`${target}/${name}`);
  for (const name of plan.cleanup) await store.remove(`${target}/${name}`);
  await writeState("running");

  const isCommit = (name: string) => commitLast.some(item => nameKey(item) === nameKey(name));
  const toWrite = plan.order.filter(name => !isCommit(name));
  const commits = plan.order.filter(isCommit);
  const rewrite = new Set(plan.rewrite);
  let completed = plan.keep.length;
  let sinceState = 0;
  let attempts = 0;
  const written: string[] = [];
  const rewritten: string[] = [];

  const save = async (names: string[], phase: "write" | "commit", concurrency: number | undefined, atomic: boolean) => {
    const outcome = await store.putMany(names.map(name => ({
      path: `${target}/${name}`, bytes: byName.get(nameKey(name))!.bytes, sha256: expected.find(item => item.name === name)!.sha256,
      overwrite: rewrite.has(name), atomic,
    })), {
      concurrency, retries: options.retries, signal: options.signal,
      onProgress: progress => {
        const name = progress.path.slice(target.length + 1);
        if (progress.outcome !== "failed") {
          record(name);
          if (++sinceState >= stateEvery) { sinceState = 0; void writeState("running"); }
        }
        options.onProgress?.({ phase, done: ++completed, total, name, outcome: progress.outcome });
      },
    });
    for (const result of outcome.written) {
      attempts += result.attempts;
      const name = result.path.slice(target.length + 1);
      if (result.reused) continue;
      (result.replaced ? rewritten : written).push(name);
    }
    if (!outcome.ok) {
      await writeState("running");
      await stateChain;
      const first = outcome.failed[0]?.error;
      throw new StoreError(first?.code ?? "ABORTED",
        `${outcome.failed.length ? `${outcome.failed.length}개 파일을 저장하지 못했습니다. 첫 오류(${first!.path.slice(target.length + 1)}): ${first!.message}` : "저장이 중단되었습니다."} 같은 호출을 다시 하면 끝난 파일은 건너뛰고 이어서 합니다.`,
        first?.path ?? target, first?.attempts ?? 0, first);
    }
  };

  await save(toWrite, "write", options.concurrency, false);
  await save(commits, "commit", 1, true);
  await writeState("complete");
  await stateChain;
  options.onProgress?.({ phase: "done", done: total, total });

  return {
    folder: target, planSha256, written, rewritten, kept: plan.keep, cleaned: plan.cleanup, extra: plan.extra,
    resumed: previous?.status === "running", planChanged, files, attempts, warnings, ms: Date.now() - startedMs,
  };
}
