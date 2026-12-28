// 앱 저장 모듈(src/engine/store) 시험 1: 파일 하나 저장 · 되읽기 검증 · 재시도 · 덮어쓰기 · 동시 업로드 수 · 진행 상태 파일. 메모리 모의 저장소를 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { RESUME_FILE_NAME, RESUME_SCHEMA, StoreError, type ResumeState } from "../src/engine/store/types.ts";
import { sha256Hex } from "../src/engine/store/util.ts";

const FOLDER = "2099-1-PM/342fbba9-4654-4852-8a6f-851998914bf0";
const text = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (error) { return error instanceof StoreError ? error.code : `NOT_STORE_ERROR: ${String(error)}`; }
  return "NO_ERROR";
};
const allBytes = (): Uint8Array => Uint8Array.from({ length: 256 }, (_, index) => index);

test("정상 저장: 폴더를 만들고, 되읽어 sha256을 확인하고, 크기·sha256을 돌려준다", async () => {
  const { store, memory } = createMemoryStore();
  const body = text('{"schema":"contoso-result-index-v2"}\n');
  const result = await store.putFile(`${FOLDER}/result-index.json`, body);
  assert.equal(result.size, body.byteLength);
  assert.equal(result.sha256, await sha256Hex(body));
  assert.equal(result.attempts, 1);
  assert.equal(result.reused, false);
  assert.equal(result.replaced, false);
  assert.deepEqual(memory.folders(), ["2099-1-PM", FOLDER]);
  assert.deepEqual(memory.paths(), [`${FOLDER}/result-index.json`]);
  assert.equal(decode(memory.bytesOf(`${FOLDER}/result-index.json`)), decode(body));
  assert.equal(memory.calls.readFile, 1, "저장 직후 한 번 되읽는다");
});

test("바이너리 안전: UTF-8이 아닌 0~255 바이트도 그대로 저장·읽기", async () => {
  const { store } = createMemoryStore();
  const body = allBytes();
  await store.putFile(`${FOLDER}/contoso-rules.json.bin`, body);
  const back = await store.getFile(`${FOLDER}/contoso-rules.json.bin`, { size: 256, sha256: await sha256Hex(body) });
  assert.deepEqual([...back], [...body]);
});

test("1바이트를 바꿔 저장되면 되읽기에서 불일치를 잡고 다시 써서 맞춘다", async () => {
  const { store, memory } = createMemoryStore();
  memory.corruptNextWrites(1);
  const body = text("가나다라마바사 0123456789");
  const result = await store.putFile(`${FOLDER}/a.json`, body);
  assert.equal(result.attempts, 2);
  assert.equal(decode(memory.bytesOf(`${FOLDER}/a.json`)), decode(body));
  assert.equal(memory.calls.createFile, 2);
  assert.deepEqual(memory.paths(), [`${FOLDER}/a.json`], "틀린 파일이 남지 않는다");
});

test("1바이트 불일치가 재시도 횟수를 넘으면 VERIFY_MISMATCH로 끝내고 틀린 파일을 남기지 않는다", async () => {
  const { store, memory } = createMemoryStore({ retries: 2 });
  memory.corruptNextWrites(10);
  try {
    await store.putFile(`${FOLDER}/a.json`, text("abcdef"));
    assert.fail("던져야 한다");
  } catch (error) {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, "VERIFY_MISMATCH");
    assert.equal(error.attempts, 3);
  }
  assert.equal(memory.calls.createFile, 3);
  assert.deepEqual(memory.paths(), []);
});

test("크기가 1바이트 모자라게 저장돼도(서버가 알려 준 크기) 불일치로 잡는다", async () => {
  const { store, memory } = createMemoryStore({ retries: 1 });
  memory.corruptNextWrites(1, undefined, "truncate");
  const result = await store.putFile(`${FOLDER}/a.json`, text("abcdef"));
  assert.equal(result.attempts, 2);
  assert.equal(memory.bytesOf(`${FOLDER}/a.json`)?.byteLength, 6);
});

test("저장은 됐는데 응답만 잃은 경우: 다시 쓰기 전에 남은 것을 지우고 맞게 쓴다", async () => {
  const { store, memory } = createMemoryStore();
  memory.loseNextCreateResponses(1);
  const body = text("lost response");
  const result = await store.putFile(`${FOLDER}/a.json`, body);
  assert.equal(result.attempts, 2);
  assert.equal(decode(memory.bytesOf(`${FOLDER}/a.json`)), "lost response");
  assert.equal(memory.paths().length, 1);
});

test("저장 요청이 실패하면 설정한 횟수만큼 다시 시도하고, 다 쓰면 WRITE_FAILED", async () => {
  const first = createMemoryStore({ retries: 2 });
  first.memory.failNext("createFile", 2);
  assert.equal((await first.store.putFile(`${FOLDER}/a.json`, text("x"))).attempts, 3);

  const second = createMemoryStore({ retries: 2 });
  second.memory.failNext("createFile", 3);
  assert.equal(await codeOf(second.store.putFile(`${FOLDER}/a.json`, text("x"))), "WRITE_FAILED");
  assert.equal(second.memory.calls.createFile, 3);

  const third = createMemoryStore({ retries: 0 });
  third.memory.failNext("createFile", 1);
  assert.equal(await codeOf(third.store.putFile(`${FOLDER}/a.json`, text("x"))), "WRITE_FAILED");
  assert.equal(third.memory.calls.createFile, 1);
});

test("되읽기 요청만 틀린 내용을 주는 경우에도 재시도하고, 저장된 내용은 맞다", async () => {
  const { store, memory } = createMemoryStore();
  memory.corruptNextReads(1);
  const result = await store.putFile(`${FOLDER}/a.json`, text("read side glitch"));
  assert.equal(result.attempts, 2);
  assert.equal(decode(memory.bytesOf(`${FOLDER}/a.json`)), "read side glitch");
});

test("재시도 사이에 설정한 간격만큼 기다린다(시험은 sleep을 주입)", async () => {
  const waits: number[] = [];
  const { store, memory } = createMemoryStore({ retries: 2, retryDelayMs: 100, sleep: async ms => { waits.push(ms); } });
  memory.corruptNextWrites(2);
  await store.putFile(`${FOLDER}/a.json`, text("abc"));
  assert.deepEqual(waits, [100, 200]);
});

test("같은 이름 덮어쓰기: 기본은 EXISTS, overwrite면 임시 이름으로 쓰고 확정해 바꾼다", async () => {
  const { store, memory } = createMemoryStore();
  const path = `${FOLDER}/a.json`;
  await store.putFile(path, text("첫 번째"));

  assert.equal(await codeOf(store.putFile(path, text("두 번째"))), "EXISTS");
  assert.equal(decode(memory.bytesOf(path)), "첫 번째");

  const replaced = await store.putFile(path, text("두 번째"), { overwrite: true });
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.reused, false);
  assert.equal(decode(memory.bytesOf(path)), "두 번째");
  assert.deepEqual(memory.paths(), [path], "임시 파일이 남지 않는다");
  assert.ok(memory.createLog.some(item => /a\.json\.tmp-/.test(item)), "임시 이름으로 썼다");
  assert.equal(memory.createLog.filter(item => item === path).length, 1, "제 이름에는 처음 한 번만 만들었다");
});

test("같은 내용이면 덮어쓰기 여부와 관계없이 다시 쓰지 않고 reused", async () => {
  const { store, memory } = createMemoryStore();
  const path = `${FOLDER}/a.json`;
  await store.putFile(path, text("same"));
  const createsBefore = memory.calls.createFile;
  const again = await store.putFile(path, text("same"));
  const withOverwrite = await store.putFile(path, text("same"), { overwrite: true });
  assert.equal(again.reused, true);
  assert.equal(again.attempts, 0);
  assert.equal(withOverwrite.reused, true);
  assert.equal(memory.calls.createFile, createsBefore);
});

test("이름의 대소문자가 달라도 같은 파일로 본다(SharePoint와 같다)", async () => {
  const { store } = createMemoryStore();
  await store.putFile(`${FOLDER}/Result-Index.json`, text("one"));
  assert.equal(await codeOf(store.putFile(`${FOLDER}/result-index.json`, text("two"))), "EXISTS");
});

test("덮어쓰기 중 불일치가 끝까지 나면 옛 파일은 그대로 남고 임시 파일도 남지 않는다", async () => {
  const { store, memory } = createMemoryStore({ retries: 1 });
  const path = `${FOLDER}/a.json`;
  await store.putFile(path, text("old content"));
  memory.corruptNextWrites(10);
  assert.equal(await codeOf(store.putFile(path, text("new content"), { overwrite: true })), "VERIFY_MISMATCH");
  assert.equal(decode(memory.bytesOf(path)), "old content");
  assert.deepEqual(memory.paths(), [path]);
});

test("덮어쓰기 이름 확정(move)이 실패해도 옛 파일이 남고, 재시도로 끝낸다", async () => {
  const { store, memory } = createMemoryStore({ retries: 1 });
  const path = `${FOLDER}/a.json`;
  await store.putFile(path, text("old"));
  memory.failNext("move", 1);
  const result = await store.putFile(path, text("brand new"), { overwrite: true });
  assert.equal(result.attempts, 2);
  assert.equal(decode(memory.bytesOf(path)), "brand new");
  assert.deepEqual(memory.paths(), [path]);
});

test("저장소가 같은 이름 createFile을 덮어쓰든 오류로 막든 덮어쓰기 결과는 같다", async () => {
  for (const existingFileOnCreate of ["error", "overwrite"] as const) {
    const { store, memory } = createMemoryStore({ existingFileOnCreate });
    const path = `${FOLDER}/a.json`;
    await store.putFile(path, text("v1"));
    await store.putFile(path, text("v2"), { overwrite: true });
    assert.equal(decode(memory.bytesOf(path)), "v2", existingFileOnCreate);
    assert.deepEqual(memory.paths(), [path], existingFileOnCreate);
  }
});

test("atomic 저장: 제 이름에는 검증된 내용만 놓이고 임시 파일은 남지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  const path = `${FOLDER}/result-index.json`;
  memory.corruptNextWrites(1);
  await store.putFile(path, text("index"), { atomic: true });
  assert.equal(decode(memory.bytesOf(path)), "index");
  assert.deepEqual(memory.paths(), [path]);
  assert.ok(memory.createLog.every(item => item !== path), "제 이름으로 바로 만들지 않았다");
});

test("넘겨받은 sha256이 내용과 다르면 쓰기 전에 INVALID_ARGUMENT", async () => {
  const { store, memory } = createMemoryStore();
  assert.equal(await codeOf(store.putFile(`${FOLDER}/a.json`, text("abc"), { sha256: "0".repeat(64) })), "INVALID_ARGUMENT");
  assert.equal(memory.calls.createFile, 0);
  const good = await store.putFile(`${FOLDER}/a.json`, text("abc"), { sha256: (await sha256Hex(text("abc"))).toUpperCase() });
  assert.equal(good.size, 3);
});

test("잘못된 경로와 임시 파일 이름은 쓰기 전에 PATH_INVALID", async () => {
  const { store, memory } = createMemoryStore();
  const bad = [
    "/2099-1-PM/x/a.json", "2099-1-PM/../a.json", "2099-1-PM//a.json", "2099-1-PM/a.json/", "a.json", "2099-1-PM/a:b.json",
    "2099-1-PM/a#b.json", "2099-1-PM/a%b.json", "2099-1-PM/a\\b.json", "2099-1-PM/a.", "2099-1-PM/ a.json", "2099-1-PM/a\u0001.json",
    `2099-1-PM/${"가".repeat(256)}`, "2099-1-PM/a.json.tmp-abc123",
  ];
  for (const path of bad) assert.equal(await codeOf(store.putFile(path, text("x"))), "PATH_INVALID", path);
  assert.equal(memory.calls.createFile, 0);
  assert.equal(await codeOf(store.putFile(`${FOLDER}/a.json`, "text" as unknown as Uint8Array)), "INVALID_ARGUMENT");
});

test("읽기: 기대 크기·sha256이 다르면 VERIFY_MISMATCH, 없는 파일은 재시도 없이 NOT_FOUND", async () => {
  const { store, memory } = createMemoryStore({ retries: 2 });
  await store.putFile(`${FOLDER}/a.json`, text("hello"));
  assert.equal(await codeOf(store.getFile(`${FOLDER}/a.json`, { size: 4 })), "VERIFY_MISMATCH");
  assert.equal(await codeOf(store.getFile(`${FOLDER}/a.json`, { sha256: "f".repeat(64) })), "VERIFY_MISMATCH");
  const before = memory.calls.readFile;
  assert.equal(await codeOf(store.getFile(`${FOLDER}/none.json`)), "NOT_FOUND");
  assert.equal(memory.calls.readFile - before, 1);
});

test("읽기 요청이 한 번 실패해도 재시도로 읽는다", async () => {
  const { store, memory } = createMemoryStore();
  await store.putFile(`${FOLDER}/a.json`, text("hello"));
  memory.failNext("readFile", 1);
  assert.equal(decode(await store.getFile(`${FOLDER}/a.json`)), "hello");
});

test("목록 · exists · stat · move · remove", async () => {
  const { store } = createMemoryStore();
  await store.putFile(`${FOLDER}/b.json`, text("b"));
  await store.putFile(`${FOLDER}/a.json`, text("aa"));
  await store.ensureFolder(`${FOLDER}/_transport`);
  const entries = await store.list(FOLDER);
  assert.deepEqual(entries.map(item => [item.name, item.isFolder, item.size]), [["_transport", true, 0], ["a.json", false, 2], ["b.json", false, 1]]);
  assert.deepEqual(await store.list("없는/폴더"), []);
  assert.equal(await store.exists(`${FOLDER}/a.json`), true);
  assert.equal(await store.exists(FOLDER), true);
  assert.equal(await store.exists(`${FOLDER}/none.json`), false);
  assert.equal((await store.stat(`${FOLDER}/a.json`))?.size, 2);
  assert.equal(await store.stat(`${FOLDER}/none.json`), null);

  await store.move(`${FOLDER}/a.json`, `${FOLDER}/c.json`);
  assert.equal(await store.exists(`${FOLDER}/a.json`), false);
  assert.equal(await codeOf(store.move(`${FOLDER}/b.json`, `${FOLDER}/c.json`)), "EXISTS");
  await store.move(`${FOLDER}/b.json`, `${FOLDER}/c.json`, { overwrite: true });
  assert.equal(decode(await store.getFile(`${FOLDER}/c.json`)), "b");
  assert.equal(await store.remove(`${FOLDER}/c.json`), true);
  assert.equal(await store.remove(`${FOLDER}/c.json`), false);
});

test("폴더 만들기: 여러 단계를 만들고, 동시에 같은 폴더를 불러도 단계마다 한 번만 만든다", async () => {
  const { store, memory } = createMemoryStore({ latencyMs: 1 });
  await Promise.all(Array.from({ length: 10 }, (_, index) => store.putFile(`${FOLDER}/f${index}.json`, text(String(index)))));
  assert.equal(memory.calls.createFolder, 2);
  assert.equal(memory.paths().length, 10);
  await store.ensureFolder("원천/2099-1/PM");
  assert.ok(memory.folders().includes("원천/2099-1/PM"));
  await store.ensureFolder("원천/2099-1/PM");
  assert.equal(memory.calls.createFolder, 5);
});

test("폴더 만들기가 실패하면 WRITE_FAILED로 알리고 파일은 쓰지 않는다", async () => {
  const { store, memory } = createMemoryStore({ retries: 0 });
  memory.failNext("createFolder", 5);
  assert.equal(await codeOf(store.putFile(`${FOLDER}/a.json`, text("x"))), "WRITE_FAILED");
  assert.equal(memory.calls.createFile, 0);
});

// ───── putMany ─────

const manyItems = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `${FOLDER}/f${String(index).padStart(2, "0")}.json`, bytes: text(`내용 ${index}`) }));

test("putMany: 동시 업로드 수를 넘기지 않고(여러 개는 실제로 동시에) 전부 저장하며 진행을 알린다", async () => {
  for (const concurrency of [1, 2, 3, 5]) {
    const { store, memory } = createMemoryStore({ latencyMs: 2 });
    const progress: number[] = [];
    const outcome = await store.putMany(manyItems(20), { concurrency, onProgress: item => progress.push(item.done) });
    assert.equal(outcome.ok, true, `동시 ${concurrency}`);
    assert.equal(outcome.written.length, 20);
    assert.ok(memory.maxConcurrentCreates <= concurrency, `동시 ${concurrency}: 최대 ${memory.maxConcurrentCreates}`);
    if (concurrency > 1) assert.ok(memory.maxConcurrentCreates >= 2, `동시 ${concurrency}: 실제로 동시에 올렸다`);
    assert.deepEqual(progress, Array.from({ length: 20 }, (_, index) => index + 1));
    assert.equal(memory.paths().length, 20);
  }
});

test("putMany: 기본 동시 수는 4, 설정으로 바꿀 수 있고 범위를 벗어나면 INVALID_ARGUMENT", async () => {
  const defaults = createMemoryStore({ latencyMs: 2 });
  await defaults.store.putMany(manyItems(12));
  assert.ok(defaults.memory.maxConcurrentCreates <= 4 && defaults.memory.maxConcurrentCreates >= 2);

  const configured = createMemoryStore({ latencyMs: 2, concurrency: 2 });
  await configured.store.putMany(manyItems(12));
  assert.ok(configured.memory.maxConcurrentCreates <= 2);

  assert.equal(await codeOf(createMemoryStore().store.putMany(manyItems(2), { concurrency: 0 })), "INVALID_ARGUMENT");
  assert.equal(await codeOf(createMemoryStore().store.putMany(manyItems(2), { concurrency: 17 })), "INVALID_ARGUMENT");
});

test("putMany: 같은 경로(대소문자 무시)가 두 번 있으면 아무것도 쓰기 전에 거부", async () => {
  const { store, memory } = createMemoryStore();
  const items = [{ path: `${FOLDER}/a.json`, bytes: text("1") }, { path: `${FOLDER}/A.JSON`, bytes: text("2") }];
  assert.equal(await codeOf(store.putMany(items)), "INVALID_ARGUMENT");
  assert.equal(memory.calls.createFile, 0);
});

test("putMany: 실패해도 던지지 않고 결과로 돌려주며, 기본은 새 파일을 시작하지 않는다(failFast)", async () => {
  const { store, memory } = createMemoryStore({ retries: 0 });
  memory.failNext("createFile", 10, "f03.json");
  const outcome = await store.putMany(manyItems(10), { concurrency: 1 });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0].error.code, "WRITE_FAILED");
  assert.ok(outcome.failed[0].path.endsWith("f03.json"));
  assert.equal(outcome.written.length, 3);
  assert.equal(outcome.skipped.length, 6);
  assert.equal(memory.paths().length, 3);
});

test("putMany: failFast를 끄면 실패한 것만 빼고 나머지를 모두 저장한다", async () => {
  const { store, memory } = createMemoryStore({ retries: 0 });
  memory.failNext("createFile", 10, "f03.json");
  const outcome = await store.putMany(manyItems(10), { concurrency: 3, failFast: false });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.written.length, 9);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.skipped.length, 0);
});

test("putMany: 이미 같은 내용이 있는 파일은 reused로 건너뛴다", async () => {
  const { store, memory } = createMemoryStore();
  const items = manyItems(6);
  await store.putMany(items.slice(0, 3));
  const outcomes: string[] = [];
  const outcome = await store.putMany(items, { concurrency: 1, onProgress: item => outcomes.push(item.outcome) });
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcomes, ["reused", "reused", "reused", "written", "written", "written"]);
  assert.equal(memory.createLog.length, 6);
});

test("putMany: 중단 신호가 오면 새 파일을 시작하지 않고 skipped로 알린다", async () => {
  const { store, memory } = createMemoryStore();
  const controller = new AbortController();
  controller.abort();
  const before = await store.putMany(manyItems(4), { signal: controller.signal });
  assert.equal(before.ok, false);
  assert.equal(before.skipped.length, 4);
  assert.equal(memory.calls.createFile, 0);

  const live = new AbortController();
  const second = await store.putMany(manyItems(10), { concurrency: 1, signal: live.signal, onProgress: item => { if (item.done === 3) live.abort(); } });
  assert.equal(second.ok, false);
  assert.equal(second.written.length, 3);
  assert.equal(second.skipped.length, 7);
});

// ───── 진행 상태 파일 ─────

const validState = (): ResumeState => ({
  schema: RESUME_SCHEMA, planSha256: "a".repeat(64), expectedCount: 1, status: "running",
  startedAt: "2026-11-04T01:00:00.000Z", updatedAt: "2026-11-04T01:00:05.000Z",
  files: { "a.json": { size: 3, sha256: "b".repeat(64), savedAt: "2026-11-04T01:00:04.000Z" } }, meta: { runId: "r1", round: 2099 },
});

test("진행 상태 파일: 없으면 null, 쓰면 읽히고, 임시 파일은 남지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  assert.equal(await store.readResumeState(FOLDER), null);
  await store.writeResumeState(FOLDER, validState());
  assert.deepEqual(await store.readResumeState(FOLDER), validState());
  const next = { ...validState(), status: "complete" as const };
  await store.writeResumeState(FOLDER, next);
  assert.equal((await store.readResumeState(FOLDER))?.status, "complete");
  assert.deepEqual(memory.paths(), [`${FOLDER}/${RESUME_FILE_NAME}`]);
});

test("진행 상태 파일: 쓰는 도중 끊겨도 옛 상태가 그대로 읽힌다", async () => {
  const { store, memory } = createMemoryStore({ retries: 0 });
  await store.writeResumeState(FOLDER, validState());
  memory.corruptNextWrites(1);
  assert.equal(await codeOf(store.writeResumeState(FOLDER, { ...validState(), status: "complete" })), "VERIFY_MISMATCH");
  assert.equal((await store.readResumeState(FOLDER))?.status, "running");
  assert.deepEqual(memory.paths(), [`${FOLDER}/${RESUME_FILE_NAME}`]);
});

test("진행 상태 파일: 읽을 수 없으면 RESUME_STATE_INVALID(글자가 깨짐 · JSON이 아님 · 모양이 다름)", async () => {
  const { store, memory } = createMemoryStore();
  const path = `${FOLDER}/${RESUME_FILE_NAME}`;
  for (const bad of [Uint8Array.of(0xff, 0xfe, 0x00), text("not json"), text("[]"), text(JSON.stringify({ ...validState(), schema: "other" })),
    text(JSON.stringify({ ...validState(), planSha256: "zz" })), text(JSON.stringify({ ...validState(), files: { "a.json": { size: 1 } } }))]) {
    memory.seed(path, bad);
    assert.equal(await codeOf(store.readResumeState(FOLDER)), "RESUME_STATE_INVALID");
  }
  assert.equal(await codeOf(store.writeResumeState(FOLDER, { ...validState(), status: "bad" as never })), "RESUME_STATE_INVALID");
});
