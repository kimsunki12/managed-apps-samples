// SharePoint 읽기 속도 회귀 시험: CDX 2026년 1차 모양(분야 25개)의 가짜 세계에서 실제 앱 읽기 코드의 요청 수 · 종류 · 한 단계 동시 요청을 센다.
// 시간은 재지 않는다(시험 기계 부하에 흔들린다). 숫자 출력은 scripts/read_speed.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, summarize, ROUND_KEY, FAILED_FIELDS, REVIEW_FIELDS } from "./readSpeedWorld.mjs";

async function sweep(world) {
  const sp = world.load("src/data/sharepoint.ts");
  const { loadRoundSnapshots } = world.load("src/data/roundSnapshots.ts");
  const batches = (await sp.loadBatches()).filter(b => b.id.startsWith(`${ROUND_KEY}-`));
  world.reset();
  const result = await loadRoundSnapshots(ROUND_KEY, { listBatches: async () => batches, loadSnapshot: sp.loadSnapshot });
  return { result, stats: summarize(world.stats) };
}
const plain = snap => JSON.parse(JSON.stringify(snap));

test("③ 묶음 읽기: 25개 분야를 모두 읽고, 다시 읽을 때는 바뀌지 않은 결과 조각 · 공통 파일을 다시 받지 않는다", async () => {
  const world = createWorld({ latencyMs: 1 });
  const first = await sweep(world);
  assert.equal(first.result.failures.length, 0, JSON.stringify(first.result.failures));
  assert.equal(first.result.snapshots.length, REVIEW_FIELDS.length + FAILED_FIELDS.length);
  const again = await sweep(world);
  assert.equal(again.result.failures.length, 0);
  for (const kind of ["file:part", "file:meta", "file:common"]) assert.equal(again.stats.kinds[kind] ?? 0, 0, `${kind}: ${JSON.stringify(again.stats.kinds)}`);
  assert.ok(again.stats.requests <= 160, `다시 읽기 요청 ${again.stats.requests}건 (고치기 전 238건)`);
  assert.ok(again.stats.bytes < first.stats.bytes / 4, `다시 읽기 ${again.stats.bytes}B · 처음 ${first.stats.bytes}B`);
  assert.deepEqual(again.result.snapshots.map(plain), first.result.snapshots.map(plain), "다시 읽어도 같은 값");
});

test("③ 다시 읽기는 바뀐 값을 바로 보인다(진단 저장 · 회차 확정) — 기억한 값을 오래 보이지 않는다", async () => {
  const world = createWorld({ latencyMs: 1 });
  const sp = world.load("src/data/sharepoint.ts");
  const key = `${ROUND_KEY}-${REVIEW_FIELDS[0][0]}`;
  const before = await sp.loadSnapshot(key);
  const batch = world.tables.CONTOSO_Batches.find(b => b.Title === key);
  const reviewed = world.reasons.get(key)[0];
  assert.ok(reviewed, "검수 대상이 있는 분야");
  const draft = before.candidates.find(c => c.id === reviewed);
  assert.equal(draft.aiStatus, "초안");
  world.tables.CONTOSO_Diagnostics.push({ Id: 9000, RunId: batch.ActiveRunId, BatchKey: key, EmployeeId: reviewed, Status: "Confirmed",
    DiagnosticJSON: JSON.stringify({ employeeId: reviewed, summary: draft.aiSummaryComment, strengths: draft.strengthBullets, weaknesses: draft.weaknessBullets,
      skills: draft.skills.map(s => ({ title: s.title, comment: s.aiComment, evidenceQuestionKeys: [`q-${s.code}`] })) }), "odata.etag": '"7"' });
  batch.Status = "Confirmed";
  const after = await sp.loadSnapshot(key);
  assert.equal(after.batch.status, "Confirmed");
  assert.equal(after.candidates.find(c => c.id === reviewed).aiStatus, "검수완료");
  assert.equal(after.diagnosticVersions[reviewed], '"7"');
});

test("지금 분야 하나(22명) 다시 읽기: 요청 6건 이하이고, 회차 행 다음 단계의 읽기를 한꺼번에 보낸다", async () => {
  const world = createWorld({ latencyMs: 5 });
  const sp = world.load("src/data/sharepoint.ts");
  const key = `${ROUND_KEY}-SW_WEB`;
  world.reset();
  await sp.loadSnapshot(key);
  const first = summarize(world.stats);
  assert.ok(first.peak >= 4, `처음 읽기 최대 동시 ${first.peak} · ${JSON.stringify(first.kinds)}`);
  world.reset();
  await sp.loadSnapshot(key);
  const again = summarize(world.stats);
  assert.ok(again.requests <= 6, `다시 읽기 요청 ${again.requests}건 (고치기 전 16건) · ${JSON.stringify(again.kinds)}`);
  assert.ok(again.peak >= 4, `실행 행 · 진단 · 기록 · 색인을 함께 읽는다(최대 동시 ${again.peak})`);
  assert.equal(again.kinds["file-404:normalized.json"] ?? 0, 0, "색인 방식으로 확인된 실행은 단일 파일을 다시 찾지 않는다");
});

test("② 처리 현황 요약: 검수 숫자는 분야를 하나씩 전체 조회한 숫자(snapTally)와 같고, 다시 읽기는 목록 질의 몇 번이다", async () => {
  const world = createWorld({ latencyMs: 1 });
  const sp = world.load("src/data/sharepoint.ts");
  const { startSummaryPoll, forgetReviewReasons } = world.load("src/data/roundSummary.ts");
  const { needsTally, snapTally } = world.load("src/domain/statusBoard.ts");
  forgetReviewReasons();
  const poll = () => new Promise(resolve => {
    let last;
    const stop = startSummaryPoll({ roundKey: ROUND_KEY, getKeys: () => world.keys, deps: { ...sp.summaryReaders, needsTally },
      onUpdate: value => { last = value; }, schedule: () => { stop(); resolve(last); return 0; }, cancel: () => {} });
  });
  world.reset();
  const value = await poll();
  assert.deepEqual(plain(value.failures), {});
  assert.equal(Object.keys(value.summaries).length, world.keys.length);
  world.reset();
  const again = await poll();
  const s = summarize(world.stats);
  assert.ok(s.requests <= 12, `다시 읽기 요청 ${s.requests}건 · ${JSON.stringify(s.kinds)}`);
  assert.deepEqual(plain(again.summaries), plain(value.summaries));
  forgetReviewReasons();
  for (const [slug] of REVIEW_FIELDS) {
    const key = `${ROUND_KEY}-${slug}`;
    const tally = value.summaries[key].tally;
    assert.ok(tally, `${key} 숫자`);
    assert.deepEqual(plain(tally), plain(snapTally(await sp.loadSnapshot(key))), key);
  }
  for (const slug of FAILED_FIELDS) assert.equal(value.summaries[`${ROUND_KEY}-${slug}`].logs.length, 5, `${slug} 실패 기록`);
});
