// 앱 저장 모듈 시험 2: resumePlan(순수 함수) · saveFolder(결과 폴더 통째 저장) · 중단 후 이어하기. 메모리 모의 저장소를 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, type MemoryTransport } from "../src/engine/store/memory.ts";
import { planFingerprint, resumePlan, saveFolder } from "../src/engine/store/resume.ts";
import { RESUME_FILE_NAME, StoreError, type ExpectedFile, type ObservedFile, type SaveItem } from "../src/engine/store/types.ts";
import { sha256Hex } from "../src/engine/store/util.ts";

const FOLDER = "2099-1-PM/342fbba9-4654-4852-8a6f-851998914bf0";
const INDEX = "result-index.json";
const text = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (error) { return error instanceof StoreError ? error.code : `NOT_STORE_ERROR: ${String(error)}`; }
  return "NO_ERROR";
};

/** 결과 폴더와 비슷한 묶음: 일반 파일 11개 + result-index.json */
function resultItems(version = "v1"): SaveItem[] {
  const names = ["common.p01.json", "c001.a1.meta.json", "c001.a1.people.p01.json", "c001.a1.people.p02.json", "c001.a1.diag.p01.json",
    "c002.a1.meta.json", "c002.a1.people.p01.json", "c002.a1.diag.p01.json", "plan.json", "verdict.json", "contoso-rules.json.bin"];
  return [...names.map(name => ({ name, bytes: text(`${version} 내용 ${name}\n가나다`) })), { name: INDEX, bytes: text(`${version} index of ${names.length} files\n`) }];
}

const expectedOf = async (items: readonly SaveItem[]): Promise<ExpectedFile[]> =>
  Promise.all(items.map(async item => ({ name: item.name, size: item.bytes.byteLength, sha256: await sha256Hex(item.bytes) })));

/** 폴더의 일반 파일(진행 상태 파일 · 임시 파일 제외) */
const filesIn = (memory: MemoryTransport) => memory.paths().filter(path => path.startsWith(`${FOLDER}/`)).map(path => path.slice(FOLDER.length + 1))
  .filter(name => name !== RESUME_FILE_NAME && !/\.tmp-/.test(name));

/** 폴더의 일반 파일이 items와 바이트까지 같은지 */
function assertSame(memory: MemoryTransport, items: readonly SaveItem[]): void {
  assert.deepEqual(filesIn(memory).sort(), items.map(item => item.name).sort());
  for (const item of items) assert.deepEqual(memory.bytesOf(`${FOLDER}/${item.name}`), item.bytes, item.name);
}

// ───── resumePlan ─────

const obs = (name: string, size: number, sha256?: string): ObservedFile => ({ name, size, sha256 });
const exp = (name: string, size: number, sha256: string): ExpectedFile => ({ name, size, sha256 });
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

test("resumePlan: 폴더가 비어 있으면 모두 쓰고, 확정 파일은 맨 뒤", () => {
  const plan = resumePlan([], [exp(INDEX, 5, SHA_A), exp("a.json", 1, SHA_A), exp("b.json", 2, SHA_B)]);
  assert.deepEqual(plan.write, [INDEX, "a.json", "b.json"]);
  assert.deepEqual(plan.order, ["a.json", "b.json", INDEX]);
  assert.equal(plan.complete, false);
  assert.deepEqual([plan.keep, plan.rewrite, plan.verify, plan.cleanup, plan.extra, plan.invalidate], [[], [], [], [], [], []]);
});

test("resumePlan: 되읽어 맞는 파일은 keep, 크기나 내용이 다르면 rewrite, 안 읽은 것은 verify", () => {
  const plan = resumePlan(
    [obs("keep.json", 3, SHA_A), obs("size.json", 9, SHA_A), obs("hash.json", 3, SHA_B), obs("unread.json", 3)],
    [exp("keep.json", 3, SHA_A), exp("size.json", 3, SHA_A), exp("hash.json", 3, SHA_A), exp("unread.json", 3, SHA_A), exp("new.json", 1, SHA_A)],
  );
  assert.deepEqual(plan.keep, ["keep.json"]);
  assert.deepEqual(plan.rewrite, ["size.json", "hash.json"]);
  assert.deepEqual(plan.verify, ["unread.json"]);
  assert.deepEqual(plan.write, ["new.json"]);
  assert.equal(plan.complete, false);
});

test("resumePlan: 모두 맞게 있으면 complete(쓸 것 없음)", () => {
  const plan = resumePlan([obs("a.json", 1, SHA_A), obs(INDEX, 2, SHA_B), obs(RESUME_FILE_NAME, 99)], [exp("a.json", 1, SHA_A), exp(INDEX, 2, SHA_B)]);
  assert.equal(plan.complete, true);
  assert.deepEqual(plan.keep, ["a.json", INDEX]);
  assert.deepEqual(plan.order, []);
  assert.deepEqual(plan.extra, [], "진행 상태 파일은 기타 파일이 아니다");
});

test("resumePlan: 앞서 끊긴 저장의 임시 파일은 cleanup, 목록에 없는 파일은 extra(건드리지 않음)", () => {
  const plan = resumePlan([obs("a.json.tmp-abc123", 1), obs("other.json", 5, SHA_A), obs("a.json", 1, SHA_A)], [exp("a.json", 1, SHA_A)]);
  assert.deepEqual(plan.cleanup, ["a.json.tmp-abc123"]);
  assert.deepEqual(plan.extra, ["other.json"]);
  assert.equal(plan.complete, true);
});

test("resumePlan: 다른 파일을 다시 써야 하면 옛 확정 파일을 먼저 지우고(invalidate) 마지막에 다시 쓴다", () => {
  const plan = resumePlan([obs(INDEX, 2, SHA_B), obs("a.json", 1, SHA_A)], [exp(INDEX, 2, SHA_B), exp("a.json", 1, SHA_A), exp("b.json", 1, SHA_A)]);
  assert.deepEqual(plan.invalidate, [INDEX]);
  assert.deepEqual(plan.keep, ["a.json"]);
  assert.deepEqual(plan.order, ["b.json", INDEX]);

  const changed = resumePlan([obs(INDEX, 2, SHA_B), obs("a.json", 1, SHA_B)], [exp(INDEX, 2, SHA_B), exp("a.json", 1, SHA_A)]);
  assert.deepEqual(changed.invalidate, [INDEX]);
  assert.deepEqual(changed.order, ["a.json", INDEX]);
  assert.deepEqual(changed.rewrite, ["a.json"]);
});

test("resumePlan: 확정 파일만 다르면 그것만 다시 쓴다(지울 필요 없음)", () => {
  const plan = resumePlan([obs(INDEX, 2, SHA_A), obs("a.json", 1, SHA_A)], [exp(INDEX, 2, SHA_B), exp("a.json", 1, SHA_A)]);
  assert.deepEqual(plan.invalidate, []);
  assert.deepEqual(plan.rewrite, [INDEX]);
  assert.deepEqual(plan.keep, ["a.json"]);
});

test("resumePlan: 이름은 대소문자 · 유니코드 정규화를 무시하고 맞추며, 같은 이름이 둘이면 INVALID_ARGUMENT", () => {
  const plan = resumePlan([obs("Result-Index.JSON", 2, SHA_A)], [exp(INDEX, 2, SHA_A)]);
  assert.deepEqual(plan.keep, [INDEX]);
  const decomposed = "가".normalize("NFD");
  assert.deepEqual(resumePlan([obs(`${decomposed}.json`, 1, SHA_A)], [exp("가.json", 1, SHA_A)]).keep, ["가.json"]);
  assert.throws(() => resumePlan([], [exp("a.json", 1, SHA_A), exp("A.JSON", 1, SHA_A)]), (error: unknown) => error instanceof StoreError && error.code === "INVALID_ARGUMENT");
  assert.throws(() => resumePlan([obs("a.json", 1), obs("A.json", 1)], []), (error: unknown) => error instanceof StoreError && error.code === "INVALID_ARGUMENT");
});

test("resumePlan: commitLast를 바꾸면 그 이름이 마지막이 된다", () => {
  const plan = resumePlan([], [exp("a.json", 1, SHA_A), exp("done.flag", 1, SHA_A), exp("b.json", 1, SHA_A)], { commitLast: ["done.flag"] });
  assert.deepEqual(plan.order, ["a.json", "b.json", "done.flag"]);
});

test("planFingerprint: 순서와 상관없이 같고, 이름 · 크기 · 내용이 바뀌면 달라진다", async () => {
  const items = resultItems();
  const one = await planFingerprint(await expectedOf(items));
  assert.equal(one, await planFingerprint(await expectedOf([...items].reverse())));
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.notEqual(one, await planFingerprint(await expectedOf(resultItems("v2"))));
  assert.notEqual(one, await planFingerprint(await expectedOf(items.slice(1))));
});

// ───── saveFolder ─────

test("saveFolder 정상: 모든 파일이 바이트까지 같게 저장되고, result-index.json은 맨 마지막, 상태는 complete", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  const phases: string[] = [];
  const report = await saveFolder(store, FOLDER, items, { onProgress: progress => { if (!phases.length || phases[phases.length - 1] !== progress.phase) phases.push(progress.phase); } });

  assertSame(memory, items);
  assert.equal(report.written.length, 12);
  assert.deepEqual([report.kept, report.rewritten, report.cleaned, report.extra, report.warnings], [[], [], [], [], []]);
  assert.equal(report.resumed, false);
  assert.equal(report.planChanged, false);
  assert.deepEqual(phases, ["inspect", "write", "commit", "done"]);
  assert.deepEqual(Object.keys(report.files).sort(), items.map(item => item.name).sort());
  for (const item of items) assert.equal(report.files[item.name].sha256, await sha256Hex(item.bytes));

  const dataCreates = memory.createLog.filter(path => !path.includes(RESUME_FILE_NAME));
  assert.equal(dataCreates.length, 12);
  assert.match(dataCreates[11], /result-index\.json\.tmp-/, "확정 파일이 마지막에 만들어졌다");
  assert.ok(dataCreates.slice(0, 11).every(path => !path.includes(INDEX)));

  const state = await store.readResumeState(FOLDER);
  assert.equal(state?.status, "complete");
  assert.equal(state?.expectedCount, 12);
  assert.equal(state?.planSha256, report.planSha256);
  assert.equal(Object.keys(state!.files).length, 12);
  assert.equal(memory.paths().filter(path => /\.tmp-/.test(path)).length, 0);
});

test("saveFolder: 이미 끝난 폴더를 다시 부르면 아무것도 쓰지 않고 모두 되읽어 확인만 한다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  await saveFolder(store, FOLDER, items);
  const logBefore = memory.createLog.length;
  const reads = memory.calls.readFile;
  const report = await saveFolder(store, FOLDER, items);
  assert.equal(report.written.length, 0);
  assert.equal(report.kept.length, 12);
  assert.equal(report.resumed, false, "이미 complete였으므로 이어하기가 아니다");
  const created = memory.createLog.slice(logBefore);
  assert.ok(created.length >= 1 && created.every(path => path.includes(`${RESUME_FILE_NAME}.tmp-`)), `진행 상태 파일(임시 이름)만 쓴다: ${created.join(", ")}`);
  assert.ok(memory.calls.readFile - reads >= 12, "있는 파일은 모두 되읽는다");
});

test("saveFolder: 파일 이름 · 내용 검사(진행 상태 파일 이름, 임시 이름, 하위 경로, 중복, sha256 불일치)", async () => {
  const { store, memory } = createMemoryStore();
  const ok = { name: "a.json", bytes: text("a") };
  assert.equal(await codeOf(saveFolder(store, FOLDER, [{ name: RESUME_FILE_NAME, bytes: text("x") }])), "INVALID_ARGUMENT");
  assert.equal(await codeOf(saveFolder(store, FOLDER, [{ name: "a.json.tmp-abc", bytes: text("x") }])), "PATH_INVALID");
  assert.equal(await codeOf(saveFolder(store, FOLDER, [{ name: "sub/a.json", bytes: text("x") }])), "PATH_INVALID");
  assert.equal(await codeOf(saveFolder(store, FOLDER, [ok, { name: "A.JSON", bytes: text("b") }])), "INVALID_ARGUMENT");
  assert.equal(await codeOf(saveFolder(store, FOLDER, [{ ...ok, sha256: "0".repeat(64) }])), "INVALID_ARGUMENT");
  assert.equal(await codeOf(saveFolder(store, FOLDER, [{ ...ok, size: 5 }])), "INVALID_ARGUMENT");
  assert.equal(memory.calls.createFile, 0);
  const good = await saveFolder(store, FOLDER, [{ ...ok, sha256: await sha256Hex(ok.bytes), size: 1 }]);
  assert.equal(good.written.length, 1);
});

test("saveFolder: 저장 도중 1바이트가 바뀌어도 잡아서 고치고 결과는 바이트까지 같다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  memory.corruptNextWrites(3, "people");
  const report = await saveFolder(store, FOLDER, items, { concurrency: 3 });
  assertSame(memory, items);
  assert.ok(report.attempts >= 12 + 3, `재시도가 합계에 들어간다(${report.attempts})`);
});

test("saveFolder: 앞서 끊긴 저장이 남긴 임시 파일은 지운다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  memory.seed(`${FOLDER}/c001.a1.meta.json.tmp-9z9z9z`, text("half"));
  const report = await saveFolder(store, FOLDER, items);
  assert.deepEqual(report.cleaned, ["c001.a1.meta.json.tmp-9z9z9z"]);
  assertSame(memory, items);
  assert.equal(memory.paths().some(path => path.includes("tmp-9z9z9z")), false);
});

test("saveFolder: 목록에 없는 파일은 지우지 않고 extra로만 알린다", async () => {
  const { store, memory } = createMemoryStore();
  memory.seed(`${FOLDER}/memo.txt`, text("사람이 둔 파일"));
  const report = await saveFolder(store, FOLDER, resultItems());
  assert.deepEqual(report.extra, ["memo.txt"]);
  assert.equal(decode(memory.bytesOf(`${FOLDER}/memo.txt`)), "사람이 둔 파일");
});

test("saveFolder: 같은 폴더에 다른 내용이 있으면 덮어써서 바로잡는다(rewritten)", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  memory.seed(`${FOLDER}/plan.json`, text("틀린 내용"));
  memory.seed(`${FOLDER}/verdict.json`, text("x".repeat(items.find(item => item.name === "verdict.json")!.bytes.byteLength)));
  const report = await saveFolder(store, FOLDER, items);
  assert.deepEqual(report.rewritten.sort(), ["plan.json", "verdict.json"]);
  assertSame(memory, items);
});

// ───── 중단 후 이어하기 ─────

test("중단 후 이어하기: 끝난 파일은 되읽어 확인만 하고 건너뛰며, 남은 것만 쓴다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  memory.interruptAfterCreates(6);
  const failure = await saveFolder(store, FOLDER, items, { concurrency: 1, stateEvery: 1000 }).then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.equal(failure.code, "ABORTED");
  assert.equal(filesIn(memory).includes(INDEX), false, "중간에 끊기면 확정 파일은 없다");

  const doneBefore = filesIn(memory);
  assert.ok(doneBefore.length >= 3 && doneBefore.length < 12, `일부만 저장됨(${doneBefore.length})`);
  const logBefore = memory.createLog.length;
  memory.clearInterrupt();

  const report = await saveFolder(store, FOLDER, items, { concurrency: 1 });
  assertSame(memory, items);
  assert.equal(report.resumed, true);
  assert.deepEqual(report.kept.sort(), doneBefore.sort());
  assert.equal(report.written.length, 12 - doneBefore.length);
  const secondRun = memory.createLog.slice(logBefore).map(path => path.slice(FOLDER.length + 1));
  for (const name of doneBefore) assert.equal(secondRun.some(path => path.startsWith(name)), false, `${name}은 다시 쓰지 않았다`);
  assert.equal((await store.readResumeState(FOLDER))?.status, "complete");
});

test("중단 후 이어하기: 어느 지점에서 끊겨도 result-index.json은 다른 파일이 모두 맞게 있을 때만 있고, 이어하면 끝난다", async () => {
  for (const concurrency of [1, 3]) {
    for (let cut = 1; cut <= 16; cut++) {
      const { store, memory } = createMemoryStore();
      const items = resultItems();
      memory.interruptAfterCreates(cut);
      await saveFolder(store, FOLDER, items, { concurrency, stateEvery: 2 }).catch(() => undefined);

      const names = filesIn(memory);
      if (names.includes(INDEX)) {
        for (const item of items) assert.deepEqual(memory.bytesOf(`${FOLDER}/${item.name}`), item.bytes, `끊김 ${cut}(동시 ${concurrency}): 확정 파일이 있으면 모든 파일이 맞아야 함 — ${item.name}`);
      }

      memory.clearInterrupt();
      const report = await saveFolder(store, FOLDER, items, { concurrency });
      assertSame(memory, items);
      assert.equal(report.kept.length + report.written.length + report.rewritten.length, 12, `끊김 ${cut}(동시 ${concurrency})`);
      assert.equal(memory.paths().some(path => /\.tmp-/.test(path)), false, `끊김 ${cut}(동시 ${concurrency}): 임시 파일 정리`);
    }
  }
});

test("중단 후 이어하기: 확정 파일을 임시 이름으로 쓰던 도중 끊긴 경우, 임시 파일을 지우고 확정 파일만 다시 쓴다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  // 진행 상태 1 + 일반 파일 11 + 확정 파일 임시 이름 1 = 13번째 저장 직후에 끊는다
  memory.interruptAfterCreates(13);
  await saveFolder(store, FOLDER, items, { concurrency: 1, stateEvery: 1000 }).catch(() => undefined);
  assert.equal(filesIn(memory).length, 11);
  assert.ok(memory.paths().some(path => path.includes(`${INDEX}.tmp-`)), "확정 파일의 임시 이름이 남았다");

  memory.clearInterrupt();
  const logBefore = memory.createLog.length;
  const report = await saveFolder(store, FOLDER, items);
  assert.equal(report.cleaned.length, 1);
  assert.equal(report.kept.length, 11);
  assert.deepEqual(report.written, [INDEX]);
  assertSame(memory, items);
  assert.equal(memory.createLog.slice(logBefore).filter(path => !path.includes(RESUME_FILE_NAME)).length, 1);
});

test("끝내 저장하지 못한 파일이 있으면 던지고(확정 파일은 쓰지 않음), 원인을 없앤 뒤 같은 호출로 이어간다", async () => {
  const { store, memory } = createMemoryStore({ retries: 2 });
  const items = resultItems();
  memory.failNext("createFile", 3, "c002.a1.meta.json");
  const failure = await saveFolder(store, FOLDER, items, { concurrency: 1 }).then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.equal(failure.code, "WRITE_FAILED");
  assert.match(failure.message, /c002\.a1\.meta\.json/);
  assert.match(failure.message, /같은 호출을 다시/);
  assert.equal(filesIn(memory).includes(INDEX), false);
  assert.equal((await store.readResumeState(FOLDER))?.status, "running");

  const report = await saveFolder(store, FOLDER, items, { concurrency: 1 });
  assert.equal(report.resumed, true);
  assertSame(memory, items);
  assert.ok(report.kept.length >= 1);
  assert.equal((await store.readResumeState(FOLDER))?.status, "complete");
});

test("목록이 바뀐 채 다시 저장하면 planChanged로 알리고 새 내용으로 바로잡는다", async () => {
  const { store, memory } = createMemoryStore();
  await saveFolder(store, FOLDER, resultItems("v1"));
  const items = resultItems("v2");
  const report = await saveFolder(store, FOLDER, items, { concurrency: 1 });
  assert.equal(report.planChanged, true);
  assertSame(memory, items);
  assert.equal(report.rewritten.length + report.written.length + report.kept.length, 12);
});

test("목록이 바뀐 채 저장하다 끊기면 옛 확정 파일은 다른 파일을 쓰기 전에 지워져 있고, 이어하면 새 내용으로 끝난다", async () => {
  const { store, memory } = createMemoryStore();
  await saveFolder(store, FOLDER, resultItems("v1"));
  const items = resultItems("v2");
  memory.interruptAfterCreates(2);
  await saveFolder(store, FOLDER, items, { concurrency: 1, stateEvery: 1000 }).catch(() => undefined);
  assert.equal(filesIn(memory).includes(INDEX), false, "옛 result-index.json이 새 파일과 섞여 남지 않는다");

  memory.clearInterrupt();
  const report = await saveFolder(store, FOLDER, items, { concurrency: 1 });
  assert.equal(report.resumed, true);
  assertSame(memory, items);
  assert.equal((await store.readResumeState(FOLDER))?.status, "complete");
});

test("진행 상태 파일이 깨져 있으면 경고만 남기고 모든 파일을 다시 확인해 이어한다", async () => {
  const { store, memory } = createMemoryStore();
  const items = resultItems();
  await saveFolder(store, FOLDER, items.slice(0, 5));
  memory.seed(`${FOLDER}/${RESUME_FILE_NAME}`, text("{깨진 파일"));
  const report = await saveFolder(store, FOLDER, items);
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0], /진행 상태 파일/);
  assert.equal(report.kept.length >= 4, true);
  assertSame(memory, items);
  assert.equal((await store.readResumeState(FOLDER))?.status, "complete");
});

test("진행 상태 파일을 못 써도 저장은 끝나고 warnings에 남는다", async () => {
  const { store, memory } = createMemoryStore({ retries: 1 });
  const items = resultItems();
  memory.failNext("createFile", 1000, RESUME_FILE_NAME);
  const report = await saveFolder(store, FOLDER, items);
  assertSame(memory, items);
  assert.ok(report.warnings.length >= 1);
  assert.match(report.warnings[0], /진행 상태 파일을 쓰지 못했습니다/);
});

test("verifyExisting: readback은 같은 크기로 바뀐 파일도 잡고, listing은 크기만 보고 상태 기록을 믿는다(덜 안전)", async () => {
  const items = resultItems();
  const target = items.find(item => item.name === "plan.json")!;
  const tampered = new Uint8Array(target.bytes);
  tampered[3] ^= 0x01;

  const strict = createMemoryStore();
  await saveFolder(strict.store, FOLDER, items);
  strict.memory.seed(`${FOLDER}/plan.json`, tampered);
  const checked = await saveFolder(strict.store, FOLDER, items);
  assert.deepEqual(checked.rewritten, ["plan.json"]);
  assertSame(strict.memory, items);

  const fast = createMemoryStore();
  await saveFolder(fast.store, FOLDER, items);
  const readsBefore = fast.memory.calls.readFile;
  const quick = await saveFolder(fast.store, FOLDER, items, { verifyExisting: "listing" });
  assert.equal(quick.kept.length, 12);
  // 상태 파일 읽기 1 + 상태 파일 두 번 쓴 뒤의 되읽기 2. 데이터 파일 12개는 읽지 않는다
  assert.ok(fast.memory.calls.readFile - readsBefore <= 3, `읽기 ${fast.memory.calls.readFile - readsBefore}번`);

  fast.memory.seed(`${FOLDER}/plan.json`, tampered);
  const missed = await saveFolder(fast.store, FOLDER, items, { verifyExisting: "listing" });
  assert.deepEqual(missed.rewritten, [], "listing 모드는 같은 크기의 변조를 놓친다");
  assert.deepEqual(fast.memory.bytesOf(`${FOLDER}/plan.json`), tampered);
});

test("대량: 진행 상태 파일을 매번 갱신해도, 호출이 더 큰 동시 수를 요구해도 저장소 상한(4)을 넘지 않는다", async () => {
  const { store, memory } = createMemoryStore({ latencyMs: 1 });
  const items: SaveItem[] = Array.from({ length: 30 }, (_, index) => ({ name: `p${String(index).padStart(3, "0")}.json`, bytes: text(`${index}`.repeat(20 + index)) }));
  items.push({ name: INDEX, bytes: text("index") });
  await saveFolder(store, FOLDER, items, { concurrency: 12, stateEvery: 1 });
  assert.ok(memory.maxConcurrentCreates <= 4, `동시 ${memory.maxConcurrentCreates}`);
  assertSame(memory, items);
});

test("대량: 100명 규모(파일 48개)도 동시 4개 이하로 저장하고 확정 파일이 마지막이다", async () => {
  const { store, memory } = createMemoryStore({ latencyMs: 1 });
  const items: SaveItem[] = Array.from({ length: 47 }, (_, index) => ({ name: `p${String(index).padStart(3, "0")}.json`, bytes: text(`${index}`.repeat(50 + index)) }));
  items.push({ name: INDEX, bytes: text("index") });
  const report = await saveFolder(store, FOLDER, items);
  assert.equal(report.written.length, 48);
  assert.ok(memory.maxConcurrentCreates <= 4 && memory.maxConcurrentCreates >= 2, `동시 ${memory.maxConcurrentCreates}`);
  assertSame(memory, items);
  const dataCreates = memory.createLog.filter(path => !path.includes(RESUME_FILE_NAME));
  assert.match(dataCreates[47], /result-index\.json\.tmp-/);
});
