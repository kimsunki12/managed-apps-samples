import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { explainFailure, knownFailureCodes } from "../src/domain/failureReason.ts";
import { RunLedgerError, RunLockedError, RunLockLostError, isStopSignal } from "../src/engine/run/errors.ts";
import { PUBLISHED_DETAIL } from "../src/engine/run/ledger.ts";
import { SCHEMA, SimulatedCrashError } from "../src/engine/run/memoryStore.ts";
import {
  BATCH, CRITERIA, LEASE_MS, assertAppReadable, appReadRun, batchRow, logRows, manifestFiles, runNormalRound, runRows, setup,
} from "./runLedgerKit.ts";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const time = (value: unknown) => Date.parse(String(value));
const system = new Set(["FileSystemObjectType", "Id", "ServerRedirectedEmbedUri", "ServerRedirectedEmbedUrl", "ContentTypeId", "OData__ColorTag",
  "ComplianceAssetId", "ID", "Modified", "Created", "AuthorId", "EditorId", "OData__UIVersionString", "Attachments", "GUID", "@odata.etag"]);
const kind = (value: unknown) => value === null || value === undefined ? "null" : typeof value;
const omitSystem = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([key]) => !system.has(key)));

/** 기준 Run 27(2099-1-PM) 행의 열별 값 모양. 값(ID·시각·해시)은 빼고 모양만 둔다. */
const RUN_27_SHAPE = {
  BatchKey: BATCH, Status: "AwaitingReview", Step: 4, CriteriaVersion: CRITERIA, RunError: null,
  ResultCount: 30, ResultStorageVersion: "files-v1", WorkflowRunId: null,
  RunMode: "Parent", ParentRunId: null, ChunkNo: null, ChunkCount: 3, ChunkRange: null, Attempt: null,
  ChunkParams: null, ChunkMeta: null, MetaBytes: null, MetaSha256: null,
};

const isLocked = (error: unknown) => error instanceof RunLockedError && error.code === "RUN_LOCKED";
const codeOf = (code: string) => (error: unknown) => error instanceof RunLedgerError && error.code === code;

describe("정상 한 바퀴", () => {
  it("만들어진 Run·Batch·로그 행이 기준 Run 27 모양과 열 단위로 같다", async () => {
    const { store, clock, tab } = setup();
    const { runId, inputHash } = await runNormalRound(tab("A"), store, clock);

    assert.equal(runRows(store).length, 1, "부모 Run 하나뿐(자식 Run 없음)");
    const run = omitSystem(runRows(store)[0]);
    assert.deepEqual(run, {
      ...RUN_27_SHAPE, Title: runId, InputHash: inputHash, SourceManifest: JSON.stringify(manifestFiles()),
      StartedAt: "2099-10-20T09:00:34.000Z", FinishedAt: "2099-10-20T09:51:34.000Z",
    });
    assert.match(inputHash, /^[0-9a-f]{64}$/);
    assert.equal(inputHash, sha256(run.SourceManifest as string));
    assert.ok(time(run.StartedAt) < time(run.FinishedAt));

    assert.deepEqual(omitSystem(batchRow(store)), {
      Title: BATCH, Year: 2099, Round: 1, ExamDate: null, ActiveRunId: runId, PendingRunId: null, Status: "Review", CriteriaVersion: CRITERIA,
    });

    const logs = logRows(store).map(row => omitSystem(row));
    assert.deepEqual(logs.map(row => row.Code), ["SOURCE_FILES_VERIFIED", "DETERMINISTIC_PROCESSING_COMPLETED", "APPLICANT_WITHOUT_RESULT", "RESULT_FILES_PUBLISHED"]);
    for (const log of logs) {
      assert.equal(log.RunId, runId);
      assert.equal(log.BatchKey, BATCH, "라운드 삭제가 BatchKey로 지우므로 로그에도 BatchKey가 있어야 한다");
    }
    const published = logs.at(-1)!;
    assert.equal(published.Stage, 4);
    assert.equal(published.Severity, "Info");
    assert.equal(published.Detail, PUBLISHED_DETAIL);
    assert.match(published.Title as string, new RegExp(`^${runId}:공개_이력:`));
    assert.equal(logs[0].Title, `${runId}:SOURCE_FILES_VERIFIED`);
    assert.deepEqual(logs.map(row => [row.Stage, row.Severity]), [[1, "Info"], [3, "Info"], [3, "Warning"], [4, "Info"]]);
  });

  it("구간 수를 안 주면 부모 모양(RunMode·ChunkCount)을 적지 않는다", async () => {
    const { store, clock, tab } = setup();
    await runNormalRound(tab("A"), store, clock, false);
    const run = runRows(store)[0];
    assert.equal(run.RunMode, null);
    assert.equal(run.ChunkCount, null);
    assert.equal(run.Status, "AwaitingReview");
    assert.equal(run.ResultCount, 30);
  });

  it("Run 먼저, Batch 포인터 그다음, 공개 로그 마지막 순서로 쓰고 Queued·자식 Run은 쓰지 않는다", async () => {
    const { store, clock, tab } = setup();
    const writes: string[] = [];
    store.beforeWrite = (op, list, fields) => { writes.push(`${op}:${list}:${String(fields.Status ?? fields.Code ?? "")}`); };
    await runNormalRound(tab("A"), store, clock);
    const statuses = writes.filter(write => write.startsWith("update:CONTOSO_Runs:") || write.startsWith("create:CONTOSO_Runs:")).map(write => write.split(":")[2]).filter(Boolean);
    assert.ok(!statuses.includes("Queued"));
    assert.deepEqual([...new Set(statuses)], ["Uploaded", "Running", "AwaitingReview"]);
    const publish = writes.slice(-3);
    assert.deepEqual(publish, ["update:CONTOSO_Runs:AwaitingReview", "update:CONTOSO_Batches:Review", "create:CONTOSO_ValidationLogs:RESULT_FILES_PUBLISHED"]);
  });

  it("complete를 다시 불러도 행이 늘지 않는다", async () => {
    const { store, clock, tab } = setup();
    const ledger = tab("A");
    const { runId } = await runNormalRound(ledger, store, clock);
    const before = store.writes;
    await ledger.complete(runId, { resultCount: 30, chunkCount: 3 });
    assert.equal(store.writes, before);
    assert.equal(logRows(store).filter(row => row.Code === "RESULT_FILES_PUBLISHED").length, 1);
  });

  it("같은 회차를 다시 처리하면 새 Run이 공개 포인터를 바꾸고 이전 Run 행은 그대로 둔다", async () => {
    const { store, clock, tab } = setup();
    const ledger = tab("A");
    const first = await runNormalRound(ledger, store, clock);
    const firstRow = JSON.stringify(runRows(store)[0]);
    const second = await runNormalRound(tab("B"), store, clock);
    assert.notEqual(first.runId, second.runId);
    assert.equal(runRows(store).length, 2);
    assert.equal(JSON.stringify(runRows(store)[0]), firstRow);
    assert.equal(batchRow(store).ActiveRunId, second.runId);
    assert.equal(batchRow(store).PendingRunId, null);
    assert.equal(batchRow(store).Status, "Review");
  });

  it("공개 조건을 어기면 거부한다(Running 아님·건수 0)", async () => {
    const { store, tab } = setup();
    const ledger = tab("A");
    const { runId } = await ledger.claimBatch(BATCH);
    await assert.rejects(ledger.complete(runId, { resultCount: 30 }), codeOf("RUN_NOT_ACTIVE"));
    await ledger.setStep(runId, 1);
    await assert.rejects(ledger.complete(runId, { resultCount: 0 }), codeOf("INVALID_ARGUMENT"));
    await assert.rejects(ledger.complete(runId, { resultCount: 30, chunkCount: 0 }), codeOf("INVALID_ARGUMENT"));
    assert.equal(runRows(store)[0].Status, "Running");
    assert.equal(batchRow(store).ActiveRunId, null);
  });

  it("원본 목록·로그 입력이 앱 읽기 규칙을 어기면 쓰기 전에 거부한다", async () => {
    const { store, tab } = setup();
    const ledger = tab("A");
    const { runId } = await ledger.claimBatch(BATCH);
    const good = manifestFiles(2);
    const bad: Array<[string, unknown[]]> = [
      ["빈 목록", []],
      ["루트 밖 경로", [{ ...good[0], serverRelativePath: "/sites/other/x.xlsx" }]],
      ["잘못된 sha256", [{ ...good[0], sha256: "ABC" }]],
      ["음수 크기", [{ ...good[0], size: -1 }]],
      ["숫자 id", [{ ...good[0], id: 7 }]],
      ["빈 이름", [{ ...good[0], fileName: " " }]],
    ];
    for (const [name, files] of bad) {
      await assert.rejects(ledger.recordManifest(runId, files as never), codeOf("INVALID_ARGUMENT"), name);
    }
    const before = store.writes;
    for (const args of [[-1, "Info", "A_B", "x"], [1.5, "Info", "A_B", "x"], [1, "Fatal", "A_B", "x"], [1, "Info", "", "x"], [1, "Info", "A_B", "  "], [1, "Info", "A_B", null]] as const) {
      await assert.rejects(ledger.log(runId, args[0], args[1] as never, args[2], args[3] as never), codeOf("INVALID_ARGUMENT"), JSON.stringify(args));
    }
    assert.equal(store.writes, before);
    assert.equal(runRows(store)[0].SourceManifest, "[]");
  });

  it("sha256 없는 원본 항목도 앱이 읽는다", async () => {
    const { store, tab } = setup();
    const ledger = tab("A");
    const { runId } = await ledger.claimBatch(BATCH);
    const files = manifestFiles(1).map(({ sha256: _unused, ...rest }) => rest);
    await ledger.recordManifest(runId, files);
    assert.deepEqual(JSON.parse(runRows(store)[0].SourceManifest as string), files);
    assertAppReadable(store);
  });

  it("반복 로그는 시각·순번으로 Title이 겹치지 않고, unique 로그는 한 번만 쓴다", async () => {
    const { store, tab } = setup();
    const ledger = tab("A");
    const { runId } = await ledger.claimBatch(BATCH);
    await ledger.setStep(runId, 1);
    await ledger.log(runId, 2, "Info", "CHUNK_RETRY", "다시 시도 1");
    await ledger.log(runId, 2, "Info", "CHUNK_RETRY", "다시 시도 2");
    await ledger.log(runId, 1, "Info", "SOURCE_FILES_VERIFIED", "확인", { unique: true });
    await ledger.log(runId, 1, "Info", "SOURCE_FILES_VERIFIED", "확인", { unique: true });
    const titles = logRows(store).map(row => row.Title as string);
    assert.equal(new Set(titles).size, titles.length);
    assert.equal(titles.filter(title => title.startsWith(`${runId}:CHUNK_RETRY:`)).length, 2);
    assert.equal(titles.filter(title => title === `${runId}:SOURCE_FILES_VERIFIED`).length, 1);
  });
});

describe("같은 회차 동시 처리 금지", () => {
  it("이미 처리 중이면 두 번째 claim을 거부하고 새 Run을 만들지 않는다", async () => {
    const { store, clock, tab } = setup();
    const a = tab("A"), b = tab("B");
    const { runId } = await a.claimBatch(BATCH);
    await assert.rejects(b.claimBatch(BATCH), (error: unknown) => isLocked(error) && (error as RunLockedError).blockingRunId === runId && (error as RunLockedError).leaseLive === true);
    assert.equal(runRows(store).length, 1);
    clock.advance(LEASE_MS * 5);
    await assert.rejects(b.claimBatch(BATCH), (error: unknown) => isLocked(error) && (error as RunLockedError).leaseLive === false);
    assert.equal(runRows(store).length, 1, "임대가 끝나도 claim은 거부하고 이어서 하기(resume)로 안내한다");
    assert.equal(batchRow(store).PendingRunId, runId);
  });

  it("두 탭이 동시에 claim하면 한 쪽만 잡고, 진 쪽 Run은 Failed로 남아 고아 Uploaded가 없다", async () => {
    const { store, tab } = setup();
    const results = await Promise.allSettled([tab("A").claimBatch(BATCH), tab("B").claimBatch(BATCH)]);
    const won = results.filter(result => result.status === "fulfilled");
    const lost = results.filter(result => result.status === "rejected");
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.ok(isLocked((lost[0] as PromiseRejectedResult).reason));
    const winner = (won[0] as PromiseFulfilledResult<{ runId: string }>).value.runId;
    assert.equal(batchRow(store).PendingRunId, winner);
    const rows = runRows(store);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.filter(row => row.Status === "Uploaded").map(row => row.Title), [winner]);
    const loser = rows.find(row => row.Title !== winner)!;
    assert.equal(loser.Status, "Failed");
    assert.match(loser.RunError as string, /^\[RUN_LOCKED\] /);
    assertAppReadable(store);
  });

  it("claim 도중 다른 탭이 먼저 Batch를 잡아도 같은 결과다", async () => {
    const { store, tab } = setup();
    const a = tab("A"), b = tab("B");
    let rival = "";
    store.beforeWrite = async (op, list) => {
      if (op !== "update" || list !== "CONTOSO_Batches") return;
      store.beforeWrite = null;
      rival = (await b.claimBatch(BATCH)).runId;
    };
    await assert.rejects(a.claimBatch(BATCH), isLocked);
    assert.equal(batchRow(store).PendingRunId, rival);
    assert.equal(runRows(store).filter(row => row.Status === "Uploaded").length, 1);
  });

  it("claim 중간에 죽어 남은 Uploaded Run은 임대가 끝난 뒤 다음 claim이 Failed로 정리한다", async () => {
    const { store, clock, tab } = setup();
    store.crashAtWrite = store.writes + 2;
    await assert.rejects(tab("A").claimBatch(BATCH), error => error instanceof SimulatedCrashError);
    store.crashAtWrite = null;
    assert.equal(batchRow(store).PendingRunId, null);
    assert.equal(runRows(store)[0].Status, "Uploaded");
    clock.advance(LEASE_MS + 1);
    const { runId } = await tab("B").claimBatch(BATCH);
    const statuses = Object.fromEntries(runRows(store).map(row => [row.Title as string, row.Status]));
    assert.equal(statuses[runId], "Uploaded");
    assert.equal(Object.values(statuses).filter(status => status === "Uploaded").length, 1);
    const orphan = runRows(store).find(row => row.Title !== runId)!;
    assert.equal(orphan.Status, "Failed");
    assert.match(orphan.RunError as string, /^\[RUN_ORPHANED\] /);
    assertAppReadable(store);
  });

  it("실패·취소로 끝난 회차는 다시 잡을 수 있다", async () => {
    const { store, tab } = setup();
    const a = tab("A");
    const first = await a.claimBatch(BATCH);
    await a.recordFailure(first.runId, "SOURCE_READ_FAILED", "원본을 읽지 못했습니다.");
    const second = await tab("B").claimBatch(BATCH);
    assert.notEqual(second.runId, first.runId);
    assert.equal(batchRow(store).PendingRunId, second.runId);
    assert.equal(batchRow(store).Status, "Processing");
    await tab("C").cancel(second.runId);
    const third = await tab("D").claimBatch(BATCH);
    assert.equal(batchRow(store).PendingRunId, third.runId);
  });

  it("없는 회차는 BATCH_NOT_FOUND", async () => {
    const { tab } = setup();
    await assert.rejects(tab("A").claimBatch("2000-9-XX"), codeOf("BATCH_NOT_FOUND"));
    await assert.rejects(tab("A").claimBatch(" "), codeOf("INVALID_ARGUMENT"));
  });
});

describe("중단 후 이어서 하기", () => {
  async function midway() {
    const env = setup();
    const a = env.tab("A");
    const { runId } = await a.claimBatch(BATCH);
    const { inputHash } = await a.recordManifest(runId, manifestFiles());
    env.clock.advance(1000);
    await a.setStep(runId, 1, "Running");
    await a.log(runId, 1, "Info", "SOURCE_FILES_VERIFIED", "확인", { unique: true });
    await a.setStep(runId, 2);
    return { ...env, a, runId, inputHash };
  }

  it("다른 탭의 임대가 살아 있으면 이어하기를 거부하고, release 뒤에는 이어받는다", async () => {
    const { store, tab, a, runId, inputHash } = await midway();
    const b = tab("B");
    const found = await b.findResumable(BATCH);
    assert.ok(found);
    assert.equal(found.runId, runId);
    assert.equal(found.status, "Running");
    assert.equal(found.step, 2);
    assert.equal(found.lock, "other-live");
    assert.equal(found.publishPending, false);
    assert.equal(found.manifest.length, 8);
    assert.equal(found.inputHash, inputHash, "Run 행에 적힌 InputHash를 그대로 돌려준다(다시 직렬화하지 않음)");
    await assert.rejects(b.resume(runId), isLocked);

    await a.release(BATCH);
    assert.equal((await b.findResumable(BATCH))!.lock, "free");
    await b.resume(runId);
    assert.equal((await b.findResumable(BATCH))!.lock, "mine");
    await b.setStep(runId, 3);
    await b.complete(runId, { resultCount: 30, chunkCount: 3 });
    assert.equal(batchRow(store).ActiveRunId, runId);
    assertAppReadable(store);
  });

  it("임대를 빼앗긴 탭의 쓰기는 모두 멈춤 신호로 거부된다", async () => {
    const { store, clock, tab, a, runId } = await midway();
    clock.advance(LEASE_MS + 1);
    const b = tab("B");
    assert.equal((await b.findResumable(BATCH))!.lock, "free");
    await b.resume(runId);
    const writes = store.writes;
    const attempts: Array<[string, () => Promise<unknown>]> = [
      ["heartbeat", () => a.heartbeat(runId)],
      ["setStep", () => a.setStep(runId, 3)],
      ["log", () => a.log(runId, 2, "Info", "X_Y", "z")],
      ["recordManifest", () => a.recordManifest(runId, manifestFiles(1))],
      ["recordFailure", () => a.recordFailure(runId, "SOURCE_READ_FAILED", "x")],
      ["complete", () => a.complete(runId, { resultCount: 1 })],
    ];
    for (const [name, attempt] of attempts) {
      await assert.rejects(attempt(), (error: unknown) => error instanceof RunLockLostError && error.code === "RUN_LOCK_LOST" && isStopSignal(error), name);
    }
    assert.equal(store.writes, writes, "잠금을 잃은 탭은 아무것도 쓰지 못한다");
  });

  it("heartbeat가 임대를 늘려 주는 동안은 다른 탭이 가져가지 못한다", async () => {
    const { clock, tab, a, runId } = await midway();
    clock.advance(LEASE_MS - 20_000);
    await a.heartbeat(runId);
    clock.advance(LEASE_MS - 20_000);
    assert.equal((await tab("B").findResumable(BATCH))!.lock, "other-live");
    clock.advance(40_000);
    assert.equal((await tab("B").findResumable(BATCH))!.lock, "free");
  });

  it("동시에 두 탭이 이어받으려 하면 한 쪽만 성공한다", async () => {
    const { tab, a, runId } = await midway();
    await a.release(BATCH);
    const results = await Promise.allSettled([tab("B").resume(runId), tab("C").resume(runId)]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const lost = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    assert.ok(isLocked(lost.reason));
  });

  it("이어받아도 Step은 줄지 않고 StartedAt·InputHash는 그대로이며 unique 로그는 늘지 않는다", async () => {
    const { store, clock, tab, a, runId, inputHash } = await midway();
    const startedAt = runRows(store)[0].StartedAt;
    await a.release(BATCH);
    clock.advance(10_000);
    const b = tab("B");
    await b.resume(runId);
    await b.setStep(runId, 1);
    await b.log(runId, 1, "Info", "SOURCE_FILES_VERIFIED", "확인", { unique: true });
    const row = runRows(store)[0];
    assert.equal(row.Step, 2);
    assert.equal(row.StartedAt, startedAt);
    assert.equal(row.InputHash, inputHash);
    assert.equal(logRows(store).filter(log => log.Code === "SOURCE_FILES_VERIFIED").length, 1);
  });

  it("공개 도중(Run은 AwaitingReview, Batch 포인터는 아직) 죽어도 이어서 마무리한다", async () => {
    const { store, clock, tab, a, runId } = await midway();
    await a.setStep(runId, 3);
    store.crashAtWrite = store.writes + 2;
    await assert.rejects(a.complete(runId, { resultCount: 30, chunkCount: 3 }), error => error instanceof SimulatedCrashError);
    store.crashAtWrite = null;
    assert.equal(runRows(store)[0].Status, "AwaitingReview");
    assert.equal(batchRow(store).PendingRunId, runId);
    assert.equal(batchRow(store).ActiveRunId, null);
    assertAppReadable(store);

    const b = tab("B");
    const found = await b.findResumable(BATCH);
    assert.ok(found);
    assert.equal(found.publishPending, true);
    assert.equal(found.status, "AwaitingReview");
    await assert.rejects(tab("C").claimBatch(BATCH), isLocked, "공개가 끝나지 않은 회차는 새로 잡지 못한다");
    clock.advance(1);
    await b.resume(runId);
    await b.complete(runId, { resultCount: 30, chunkCount: 3 });
    assert.deepEqual(omitSystem(batchRow(store)), {
      Title: BATCH, Year: 2099, Round: 1, ExamDate: null, ActiveRunId: runId, PendingRunId: null, Status: "Review", CriteriaVersion: CRITERIA,
    });
    const run = omitSystem(runRows(store)[0]);
    assert.equal(run.Status, "AwaitingReview");
    assert.equal(run.ChunkParams, null, "공개 뒤 임대 표시가 남지 않는다");
    assert.equal(await b.findResumable(BATCH), null);
    assert.equal(logRows(store).filter(log => log.Code === "RESULT_FILES_PUBLISHED").length, 1);
    assertAppReadable(store);
  });

  it("Batch 포인터까지 바꾼 뒤 로그 직전에 죽었다면 complete를 다시 불러 공개 로그를 채운다", async () => {
    const { store, a, runId } = await midway();
    await a.setStep(runId, 3);
    store.crashAtWrite = store.writes + 3;
    await assert.rejects(a.complete(runId, { resultCount: 30 }), error => error instanceof SimulatedCrashError);
    store.crashAtWrite = null;
    assert.equal(batchRow(store).ActiveRunId, runId);
    assert.equal(logRows(store).filter(log => log.Code === "RESULT_FILES_PUBLISHED").length, 0);
    await a.complete(runId, { resultCount: 30 });
    assert.equal(logRows(store).filter(log => log.Code === "RESULT_FILES_PUBLISHED").length, 1);
  });

  it("끝난 Run은 이어서 할 수 없다", async () => {
    const { store, clock, tab } = setup();
    const { runId } = await runNormalRound(tab("A"), store, clock);
    assert.equal(await tab("B").findResumable(BATCH), null);
    await assert.rejects(tab("B").resume(runId), codeOf("RUN_NOT_ACTIVE"));
    await assert.rejects(tab("B").resume("missing"), codeOf("RUN_NOT_FOUND"));
  });
});

describe("실패 기록", () => {
  it("Failed + FinishedAt + RunError + Error 로그가 쓰이고 앱 읽기 코드·안내표로 정상 조회된다", async () => {
    const { store, clock, tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    await a.recordManifest(runId, manifestFiles());
    clock.advance(5000);
    await a.setStep(runId, 1);
    clock.advance(5000);
    await a.recordFailure(runId, "SOURCE_READ_FAILED", "원본 파일을 읽지 못했습니다: source-3.xlsx");

    const run = omitSystem(runRows(store)[0]);
    assert.equal(run.Status, "Failed");
    assert.equal(run.Step, 1);
    assert.equal(run.RunError, "[SOURCE_READ_FAILED] 원본 파일을 읽지 못했습니다: source-3.xlsx");
    assert.equal(run.FinishedAt, "2099-10-20T09:00:10.000Z");
    assert.equal(run.ChunkParams, null);
    assert.equal(run.ResultCount, null);
    assert.deepEqual(omitSystem(batchRow(store)), {
      Title: BATCH, Year: 2099, Round: 1, ExamDate: null, ActiveRunId: null, PendingRunId: runId, Status: "Failed", CriteriaVersion: CRITERIA,
    });
    const [log] = logRows(store).map(row => omitSystem(row));
    assert.deepEqual(log, {
      Title: `${runId}:SOURCE_READ_FAILED`, RunId: runId, BatchKey: BATCH, Stage: 1, Severity: "Error", Code: "SOURCE_READ_FAILED",
      Detail: "원본 파일을 읽지 못했습니다: source-3.xlsx",
    });

    const read = appReadRun(runRows(store)[0]);
    assert.equal(read.status, "Failed");
    const logs = logRows(store).map(row => ({ time: "2099-10-20T09:00:10Z", action: `${row.Severity} · ${row.Code}`, detail: row.Detail as string }));
    for (const source of [{ error: read.error, logs: [] }, { error: "", logs }, { error: read.error, logs }]) {
      const explained = explainFailure("Failed", source, BATCH);
      assert.ok(explained);
      assert.equal(explained.code, "SOURCE_READ_FAILED");
      assert.equal(explained.known, true);
    }
    assertAppReadable(store);
  });

  it("안내표에 있는 모든 코드를 기록할 수 있고, 안내표가 그 코드를 알아본다", async () => {
    const codes = knownFailureCodes();
    assert.ok(codes.length > 20);
    for (const code of codes) {
      const { store, tab } = setup();
      const a = tab("A");
      const { runId } = await a.claimBatch(BATCH);
      await a.recordFailure(runId, code, "처리 중 문제가 생겼습니다.");
      const row = runRows(store)[0];
      const explained = explainFailure("Failed", { error: appReadRun(row).error }, BATCH);
      assert.ok(explained, code);
      assert.equal(explained.code, code);
      assert.equal(explained.known, true, code);
    }
  });

  it("이전 공개 결과가 있으면 Batch는 Review로 두고 공개 포인터는 건드리지 않는다", async () => {
    const { store, clock, tab } = setup();
    const first = await runNormalRound(tab("A"), store, clock);
    const b = tab("B");
    const second = await b.claimBatch(BATCH);
    assert.equal(batchRow(store).Status, "Processing");
    assert.equal(batchRow(store).ActiveRunId, first.runId);
    await b.recordFailure(second.runId, "REVIEW_LIMIT_EXCEEDED", "검수 건수가 한도를 넘었습니다.");
    assert.equal(batchRow(store).Status, "Review");
    assert.equal(batchRow(store).ActiveRunId, first.runId);
    assert.equal(batchRow(store).PendingRunId, second.runId);
    assertAppReadable(store);
  });

  it("코드 모양·사유가 틀리면 거부하고 아무것도 쓰지 않는다", async () => {
    const { store, tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    const before = store.writes;
    for (const code of ["source_read_failed", "NOUNDERSCORE", "BAD CODE", "", "A_b"]) {
      await assert.rejects(a.recordFailure(runId, code, "사유"), codeOf("INVALID_ARGUMENT"), code);
    }
    await assert.rejects(a.recordFailure(runId, "SOURCE_READ_FAILED", "  "), codeOf("INVALID_ARGUMENT"));
    assert.equal(store.writes, before);
  });

  it("너무 긴 사유는 잘라 쓴다", async () => {
    const { store, tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    await a.recordFailure(runId, "SOURCE_READ_FAILED", "가".repeat(5000));
    assert.ok((runRows(store)[0].RunError as string).length < 2100);
  });

  it("실패 확정 직후 Batch 갱신 전에 죽어도 다음 claim으로 복구된다", async () => {
    const { store, tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    store.crashAtWrite = store.writes + 3;
    await assert.rejects(a.recordFailure(runId, "SOURCE_READ_FAILED", "원본 오류"), error => error instanceof SimulatedCrashError);
    store.crashAtWrite = null;
    assert.equal(runRows(store)[0].Status, "Failed");
    assert.equal(batchRow(store).Status, "Processing");
    assert.equal(await tab("B").findResumable(BATCH), null);
    const next = await tab("B").claimBatch(BATCH);
    assert.equal(batchRow(store).PendingRunId, next.runId);
  });

  it("이미 실패한 Run에는 다시 쓸 수 없다", async () => {
    const { tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    await a.recordFailure(runId, "SOURCE_READ_FAILED", "원본 오류");
    await assert.rejects(a.recordFailure(runId, "SOURCE_READ_FAILED", "원본 오류"), (error: unknown) => isStopSignal(error));
    await assert.rejects(a.setStep(runId, 2), (error: unknown) => isStopSignal(error));
  });
});

describe("취소", () => {
  it("다른 탭이 취소하면 Run·로그·Batch가 정리되고, 처리 중인 탭의 다음 쓰기는 멈춤 신호를 받는다", async () => {
    const { store, tab } = setup();
    const a = tab("A");
    const { runId } = await a.claimBatch(BATCH);
    await a.recordManifest(runId, manifestFiles());
    await a.setStep(runId, 1);
    const result = await tab("B").cancel(runId, "홍길동");
    assert.deepEqual(result, { runId, batchStatus: "Cancelled" });

    const run = omitSystem(runRows(store)[0]);
    assert.equal(run.Status, "Cancelled");
    assert.match(run.RunError as string, /^\[USER_CANCELLED\] /);
    assert.ok(run.FinishedAt);
    assert.equal(run.ChunkParams, null);
    assert.equal(batchRow(store).Status, "Cancelled");
    assert.equal(batchRow(store).PendingRunId, runId);
    assert.equal(batchRow(store).ActiveRunId, null);
    const [log] = logRows(store);
    assert.equal(log.Title, `${runId}:user-cancelled`);
    assert.equal(log.Code, "USER_CANCELLED");
    assert.equal(log.Stage, 0);
    assert.equal(log.Severity, "Info");
    assert.match(log.Detail as string, /홍길동/);
    assertAppReadable(store);

    const writes = store.writes;
    for (const attempt of [() => a.heartbeat(runId), () => a.setStep(runId, 2), () => a.log(runId, 2, "Info", "X_Y", "z"), () => a.complete(runId, { resultCount: 1 })]) {
      await assert.rejects(attempt(), codeOf("RUN_NOT_ACTIVE"));
    }
    await assert.rejects(a.heartbeat(runId), (error: unknown) => isStopSignal(error));
    assert.equal(store.writes, writes);
  });

  it("처리 중인 탭이 같은 Run 행을 고치는 사이 읽은 etag가 낡아도 다시 읽어 취소하고, 계속 어긋나면 오류를 그대로 알린다", async () => {
    for (const [interferences, outcome] of [[2, "취소됨"], [99, "412"]] as const) {
      const { store, tab } = setup();
      const a = tab("A");
      const { runId } = await a.claimBatch(BATCH);
      await a.recordManifest(runId, manifestFiles());
      let bumped = 0;
      store.beforeWrite = async (op, list, fields) => {
        if (op !== "update" || list !== "CONTOSO_Runs" || fields.Status !== "Cancelled" || bumped >= interferences) return;
        bumped++;
        const [row] = await store.read("CONTOSO_Runs", { Title: runId });
        await store.update("CONTOSO_Runs", row, { Attempt: bumped });
      };
      if (outcome === "412") await assert.rejects(tab("B").cancel(runId), /412/);
      else {
        assert.deepEqual(await tab("B").cancel(runId), { runId, batchStatus: "Cancelled" });
        assert.equal(runRows(store)[0].Status, "Cancelled");
        assertAppReadable(store);
      }
    }
  });

  it("이전 공개 결과가 있으면 Batch를 Review(확정됐으면 Confirmed)로 되돌린다", async () => {
    for (const [activeStatus, expected] of [["AwaitingReview", "Review"], ["Completed", "Confirmed"]] as const) {
      const { store, clock, tab } = setup();
      const first = await runNormalRound(tab("A"), store, clock);
      if (activeStatus === "Completed") await store.update("CONTOSO_Runs", runRows(store)[0], { Status: "Completed" });
      const b = tab("B");
      const second = await b.claimBatch(BATCH);
      assert.deepEqual(await b.cancel(second.runId), { runId: second.runId, batchStatus: expected });
      assert.equal(batchRow(store).Status, expected);
      assert.equal(batchRow(store).ActiveRunId, first.runId);
      assertAppReadable(store);
    }
  });

  it("끝난·없는 Run, 공개 포인터가 된 Run은 취소하지 않는다", async () => {
    const { store, clock, tab } = setup();
    const { runId } = await runNormalRound(tab("A"), store, clock);
    await assert.rejects(tab("B").cancel(runId), codeOf("RUN_NOT_ACTIVE"));
    await assert.rejects(tab("B").cancel("missing"), codeOf("RUN_NOT_FOUND"));
    await assert.rejects(tab("B").cancel(runId, " "), codeOf("INVALID_ARGUMENT"));
    assert.equal(batchRow(store).ActiveRunId, runId);
  });
});

describe("임대와 소유권", () => {
  it("claim하지 않은 탭은 쓸 수 없다", async () => {
    const { store, tab } = setup();
    const { runId } = await tab("A").claimBatch(BATCH);
    const writes = store.writes;
    await assert.rejects(tab("B").recordManifest(runId, manifestFiles(1)), codeOf("RUN_LOCK_LOST"));
    await assert.rejects(tab("B").setStep(runId, 1), codeOf("RUN_LOCK_LOST"));
    await assert.rejects(tab("B").setStep("missing", 1), codeOf("RUN_NOT_FOUND"));
    assert.equal(store.writes, writes);
  });

  it("release는 내 임대만 놓고 Run은 진행 중으로 남긴다. 남의 임대는 건드리지 않는다", async () => {
    const { store, tab } = setup();
    const a = tab("A"), b = tab("B");
    const { runId } = await a.claimBatch(BATCH);
    await b.release(BATCH);
    assert.equal((await a.findResumable(BATCH))!.lock, "mine");
    await a.release(BATCH);
    assert.equal(runRows(store)[0].Status, "Uploaded");
    assert.equal(runRows(store)[0].ChunkParams, null);
    assert.equal(batchRow(store).PendingRunId, runId);
    await a.release(BATCH);
  });

  it("앱이 읽지 않는 ChunkParams 열을 임대에 쓰고, 끝난 행에는 남기지 않는다", async () => {
    const { store, clock, tab } = setup();
    const a = tab("A");
    await a.claimBatch(BATCH);
    const lease = JSON.parse(runRows(store)[0].ChunkParams as string);
    assert.equal(lease.owner, "A");
    assert.equal(Date.parse(lease.until), Date.parse("2099-10-20T09:00:00.000Z") + LEASE_MS);
    await tab("B").cancel(runRows(store)[0].Title as string);
    await runNormalRound(tab("C"), store, clock);
    assert.ok(runRows(store).every(row => row.ChunkParams === null), "취소·공개로 끝난 행에는 임대 표시가 없다");
  });
});

describe("메모리 목록이 SharePoint처럼 거부하는 것", () => {
  it("없는 열·선택지 밖 값·Title 중복·낡은 etag", async () => {
    const { store } = setup();
    await assert.rejects(store.create("CONTOSO_Runs", { Title: "x", Bogus: 1 }), /열이 없습니다/);
    await assert.rejects(store.create("CONTOSO_Runs", { Title: "x", Status: "Queued2" }), /선택지/);
    await assert.rejects(store.create("CONTOSO_ValidationLogs", { Title: "x", Stage: "1" }), /숫자/);
    await store.create("CONTOSO_Runs", { Title: "dup", Status: "Uploaded" });
    await assert.rejects(store.create("CONTOSO_Runs", { Title: "dup" }), /중복/);
    const row = store.snapshot("CONTOSO_Runs")[0];
    await store.update("CONTOSO_Runs", row, { Step: 1 });
    await assert.rejects(store.update("CONTOSO_Runs", row, { Step: 2 }), /412/);
  });
});

describe("코드 구성", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const files = ["types", "errors", "listStore", "ledger", "memoryStore", "index"];

  it("run 모듈은 SDK·화면 모듈을 가져오지 않고 sharepointLedger.ts만 앱 데이터 계층을 가져온다", () => {
    for (const name of files) {
      const source = read(`../src/engine/run/${name}.ts`);
      assert.ok(!/managed-apps|from "\.\.\/\.\.\/data|from "\.\.\/\.\.\/components/.test(source), `${name}.ts`);
    }
    assert.match(read("../src/engine/run/sharepointLedger.ts"), /\.\.\/\.\.\/data\/sharepoint/);
  });

  it("메모리 목록의 열·선택지는 backend/sharepoint_schema.json(실제 목록을 만드는 기준)과 같다", () => {
    const schema = JSON.parse(read("../backend/sharepoint_schema.json")) as { lists: { title: string; fields: { name: string; type: string; choices?: string[] }[] }[] };
    const kind: Record<string, string> = { Text: "text", Note: "text", Choice: "text", Number: "number", DateTime: "date" };
    for (const [list, columns] of Object.entries(SCHEMA)) {
      const fields = schema.lists.find(item => item.title === list)?.fields;
      assert.ok(fields, `${list}가 sharepoint_schema.json에 없다`);
      assert.deepEqual(Object.keys(columns).filter(name => name !== "Title").sort(), fields.map(field => field.name).sort(), `${list} 열 이름`);
      for (const field of fields) {
        assert.equal(columns[field.name].type, kind[field.type], `${list}.${field.name} 형식`);
        assert.deepEqual(columns[field.name].choices, field.choices, `${list}.${field.name} 선택지`);
      }
    }
  });

  it("앱 경로는 Queued를 쓰지 않고 새 Status 값을 만들지 않는다", () => {
    const source = read("../src/engine/run/ledger.ts");
    assert.ok(!/Status:\s*"Queued"/.test(source));
    const statuses = [...source.matchAll(/Status:\s*"([A-Za-z]+)"/g)].map(match => match[1]);
    for (const status of statuses) assert.ok(["Uploaded", "Running", "AwaitingReview", "Failed", "Cancelled", "Processing", "Review"].includes(status), status);
  });

  it("sharepoint.ts에 SharePoint 목록 창구가 있고 새 SDK 호출은 추가하지 않았다", () => {
    const source = read("../src/data/sharepoint.ts");
    assert.match(source, /export const sharePointListStore: ListStore/);
    const tail = source.slice(source.indexOf("export const sharePointListStore"));
    assert.ok(!/getClient|dataSources|invoke|fetch\(/.test(tail), "기존 readRows·post·merge만 쓴다");
    assert.ok(files.length > 0 && existsSync(new URL("../src/engine/run/sharepointLedger.ts", import.meta.url)));
  });
});

// 기준 자료(저장소 밖)가 있을 때만: CONTOSO_BASELINE_ROWS에 baseline_rows.json 경로를 주면 실제 행과 열 이름·값 형식을 비교한다.
const baselinePath = process.env.CONTOSO_BASELINE_ROWS;
describe("기준 자료 비교(선택)", { skip: baselinePath && existsSync(baselinePath) ? false : "CONTOSO_BASELINE_ROWS가 없어 건너뜀" }, () => {
  it("Run·Batch·로그 행의 열 집합과 값 형식이 기준 행과 같다", async () => {
    const baseline = JSON.parse(readFileSync(baselinePath!, "utf8")) as {
      runs: Record<string, Record<string, unknown>>; batchesAll: Record<string, unknown>[]; logs: Record<string, Record<string, unknown>[]>;
    };
    const { store, clock, tab } = setup();
    await runNormalRound(tab("A"), store, clock);
    const shapeOf = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(omitSystem(row)).map(([key, value]) => [key, kind(value)]));

    const baseRun = baseline.runs["27"];
    assert.deepEqual(shapeOf(runRows(store)[0]), shapeOf(baseRun), "Run 27 열 형식");
    const entries = JSON.parse(runRows(store)[0].SourceManifest as string) as Record<string, unknown>[];
    const baseEntries = JSON.parse(baseRun.SourceManifest as string) as Record<string, unknown>[];
    assert.deepEqual(Object.keys(entries[0]), Object.keys(baseEntries[0]), "SourceManifest 항목 키 순서");
    assert.equal(baseRun.ResultStorageVersion, runRows(store)[0].ResultStorageVersion);
    assert.equal(baseRun.RunMode, runRows(store)[0].RunMode);

    const baseBatch = baseline.batchesAll.find(row => row.Title === BATCH)!;
    assert.deepEqual(shapeOf(batchRow(store)), shapeOf(baseBatch), "Batch 열 형식");
    assert.equal(baseBatch.Status, batchRow(store).Status);

    const baseLogs = baseline.logs[BATCH];
    for (const code of ["SOURCE_FILES_VERIFIED", "RESULT_FILES_PUBLISHED"]) {
      const theirs = baseLogs.find(row => row.Code === code);
      const ours = logRows(store).find(row => row.Code === code);
      assert.ok(theirs && ours, code);
      assert.deepEqual(shapeOf(ours), shapeOf(theirs), `${code} 열 형식`);
      assert.equal(ours.Stage, theirs.Stage);
      assert.equal(ours.Severity, theirs.Severity);
    }
    const publishedTheirs = baseLogs.find(row => row.Code === "RESULT_FILES_PUBLISHED")!;
    assert.equal(publishedTheirs.Detail, PUBLISHED_DETAIL);
    assert.match(String(publishedTheirs.Title), /^[0-9a-f-]{36}:공개_이력:/);
  });
});

describe("하트비트와 Run 쓰기 경합 (Contoso 2250-1-PM Step 3 412)", () => {
  /** 이 탭의 Run 쓰기가 SharePoint에 닿기 직전, 같은 탭의 하트비트 타이머가 돈다(옛 코드에서는 하트비트가 먼저 써서 etag가 바뀌었다) */
  function heartbeatDuring(store: ReturnType<typeof setup>["store"], ledger: ReturnType<ReturnType<typeof setup>["tab"]>, runId: string,
    match: (fields: Record<string, unknown>) => boolean) {
    let beat: Promise<unknown> | null = null;
    store.beforeWrite = async (op, list, fields) => {
      if (op !== "update" || list !== "CONTOSO_Runs" || !match(fields)) return;
      store.beforeWrite = null;
      beat = ledger.heartbeat(runId).then(() => "ok", error => error);
      await new Promise(resolve => setTimeout(resolve, 5));
    };
    return { beat: () => { assert.ok(beat, "하트비트가 끼어들어야 함"); return beat; } };
  }

  async function running() {
    const kit = setup();
    const ledger = kit.tab("A");
    const { runId } = await ledger.claimBatch(BATCH);
    await ledger.recordManifest(runId, manifestFiles());
    await ledger.setStep(runId, 1, "Running");
    await ledger.setStep(runId, 2);
    return { ...kit, ledger, runId };
  }

  it("공개(complete)의 읽기와 쓰기 사이에 하트비트가 와도 412 없이 공개된다", async () => {
    const { store, ledger, runId } = await running();
    await ledger.setStep(runId, 3);
    const race = heartbeatDuring(store, ledger, runId, fields => fields.Status === "AwaitingReview");
    await ledger.complete(runId, { resultCount: 30, chunkCount: 3 });
    const run = runRows(store)[0];
    assert.equal(run.Status, "AwaitingReview");
    assert.equal(run.ChunkParams, null, "공개 뒤 임대는 비어 있다(하트비트가 되살리지 않는다)");
    assert.equal(batchRow(store).ActiveRunId, runId);
    assert.equal(batchRow(store).PendingRunId, null);
    const beat = await race.beat();
    assert.ok(beat instanceof RunLedgerError && beat.code === "RUN_NOT_ACTIVE", "공개가 끝난 뒤의 하트비트는 쓰지 않고 멈춘다");
    assertAppReadable(store);
  });

  it("단계 · 원본 목록 · 실패 기록 쓰기도 하트비트와 겹치면 차례로 처리된다", async () => {
    const cases: [string, (fields: Record<string, unknown>) => boolean, (l: ReturnType<ReturnType<typeof setup>["tab"]>, id: string) => Promise<unknown>][] = [
      ["setStep", fields => fields.Step === 3, (l, id) => l.setStep(id, 3)],
      ["recordManifest", fields => typeof fields.SourceManifest === "string", (l, id) => l.recordManifest(id, manifestFiles(3))],
      ["recordFailure", fields => fields.Status === "Failed", (l, id) => l.recordFailure(id, "SOURCE_READ_FAILED", "원본을 읽지 못했습니다.")],
    ];
    for (const [name, match, act] of cases) {
      const { store, ledger, runId } = await running();
      const race = heartbeatDuring(store, ledger, runId, match);
      await act(ledger, runId);
      const beat = await race.beat();
      const run = runRows(store)[0];
      if (name === "recordFailure") {
        assert.equal(run.Status, "Failed", name);
        assert.ok(beat instanceof RunLedgerError && beat.code === "RUN_NOT_ACTIVE", name);
      } else {
        assert.equal(beat, "ok", `${name}: 하트비트도 뒤이어 성공`);
        assert.equal(run.Status, "Running", name);
        assert.equal(JSON.parse(String(run.ChunkParams)).owner, "A", name);
      }
      if (name === "setStep") assert.equal(run.Step, 3);
      if (name === "recordManifest") assert.equal(JSON.parse(String(run.SourceManifest)).length, 3);
      assertAppReadable(store);
    }
  });

  it("하트비트 쓰기 직전에 Run 행이 다른 이유로 바뀌어도(내 임대 그대로) 다시 읽어 한 번 더 쓴다", async () => {
    const { store, clock, ledger, runId } = await running();
    store.beforeWrite = async (op, list, fields) => {
      if (op !== "update" || list !== "CONTOSO_Runs" || Object.keys(fields).join() !== "ChunkParams") return;
      store.beforeWrite = null;
      const [row] = await store.read("CONTOSO_Runs", { Title: runId });
      await store.update("CONTOSO_Runs", row, { WorkflowRunId: "touched" });
    };
    clock.advance(20_000);
    await ledger.heartbeat(runId);
    const run = runRows(store)[0];
    assert.equal(run.WorkflowRunId, "touched");
    assert.equal(time(JSON.parse(String(run.ChunkParams)).until), Date.parse("2099-10-20T09:00:20.000Z") + LEASE_MS);
  });

  it("하트비트 사이에 다른 탭이 임대를 가져갔으면 다시 쓰지 않고 잠금 잃음으로 멈춘다", async () => {
    const { store, clock, tab, ledger, runId } = await running();
    const other = tab("B");
    clock.advance(LEASE_MS + 1);
    store.beforeWrite = async (op, list, fields) => {
      if (op !== "update" || list !== "CONTOSO_Runs" || Object.keys(fields).join() !== "ChunkParams") return;
      if (JSON.parse(String(fields.ChunkParams)).owner !== "A") return;
      store.beforeWrite = null;
      await other.resume(runId);
    };
    await assert.rejects(ledger.heartbeat(runId), error => error instanceof RunLockLostError);
    assert.equal(JSON.parse(String(runRows(store)[0].ChunkParams)).owner, "B");
    await assert.rejects(ledger.setStep(runId, 3), error => error instanceof RunLockLostError);
  });
});