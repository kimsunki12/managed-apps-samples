// SharePoint 읽기 속도 측정: CDX 2026년 1차 모양(분야 25개)의 가짜 세계에서 실제 앱 읽기 코드를 돌려 요청 수 · 걸린 시간을 센다.
//   node scripts/read_speed.mjs [--latency 40]
// 걸린 시간은 「요청 지연 몇 번어치」(왕복 수)로도 보이고, 실제 CDX 연결 도구 지연(요청 하나 ≈ 2초)을 곱한 추정 초를 함께 보인다.
import { createWorld, summarize, ROUND_KEY } from "../tests/readSpeedWorld.mjs";

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const LATENCY = Number(arg("--latency") ?? 40);
const CDX_SECONDS_PER_REQUEST = 2;
const fmt = ms => `${(ms / LATENCY).toFixed(1)}왕복 ≈ ${(ms / LATENCY * CDX_SECONDS_PER_REQUEST).toFixed(0)}초`;

async function groupSweep(world, label) {
  const sp = world.load("src/data/sharepoint.ts");
  const { loadRoundSnapshots, ROUND_LOAD_CONCURRENCY } = world.load("src/data/roundSnapshots.ts");
  const batches = (await sp.loadBatches()).filter(b => b.id.startsWith(`${ROUND_KEY}-`));
  world.reset();
  const start = performance.now();
  const settled = [];
  const result = await loadRoundSnapshots(ROUND_KEY, { listBatches: async () => batches, loadSnapshot: sp.loadSnapshot }, {
    onSettled: () => settled.push(performance.now() - start),
  });
  const total = performance.now() - start;
  const s = summarize(world.stats);
  console.log(`\n[③ 분야 묶음 읽기 · ${label}] 동시 ${ROUND_LOAD_CONCURRENCY}개, 분야 ${batches.length}개 (읽음 ${result.snapshots.length} · 실패 ${result.failures.length})`);
  for (const f of result.failures) console.log(`   실패 ${f.batchKey}: ${f.message}`);
  console.log(`   전체 ${fmt(total)} · 첫 분야 ${fmt(settled[0])} · 절반 ${fmt(settled[Math.floor(settled.length / 2)])}`);
  console.log(`   요청 ${s.requests}건 (분야당 ${(s.requests / batches.length).toFixed(1)}) · ${(s.bytes / 1024).toFixed(0)}KB · 최대 동시 ${s.peak} · 같은 주소 다시 부름 ${s.duplicates}`);
  console.log(`   종류: ${JSON.stringify(s.kinds)}`);
  return { total, requests: s.requests };
}

async function activeSnapshot(world, label) {
  const sp = world.load("src/data/sharepoint.ts");
  world.reset();
  const start = performance.now();
  await sp.loadSnapshot(`${ROUND_KEY}-SW_WEB`);
  const total = performance.now() - start;
  const s = summarize(world.stats);
  console.log(`\n[지금 분야 한 개(SW_WEB 22명) · ${label}] ${fmt(total)} · 요청 ${s.requests}건 · ${JSON.stringify(s.kinds)}`);
}

async function summary(world, label, first) {
  const sp = world.load("src/data/sharepoint.ts");
  const { startSummaryPoll } = world.load("src/data/roundSummary.ts");
  const { needsTally } = world.load("src/domain/statusBoard.ts");
  world.reset();
  const start = performance.now();
  let firstAt;
  let doneAt;
  let rows = 0;
  await new Promise(resolve => {
    const stop = startSummaryPoll({
      roundKey: ROUND_KEY, getKeys: () => world.keys, deps: { ...sp.summaryReaders, needsTally },
      onUpdate: value => {
        firstAt ??= performance.now() - start;
        rows = Object.keys(value.summaries).length;
        if (Object.values(value.summaries).every(s => !s.count || s.tally)) doneAt ??= performance.now() - start;
      },
      schedule: () => { stop(); resolve(); return 0; }, cancel: () => {},
    });
  });
  const s = summarize(world.stats);
  console.log(`\n[② 처리 현황 · ${label}] 첫 줄들 ${fmt(firstAt)} · 검수 숫자 다 채움 ${fmt(doneAt ?? NaN)} · 분야 ${rows}개`);
  console.log(`   요청 ${s.requests}건 · ${(s.bytes / 1024).toFixed(0)}KB · 최대 동시 ${s.peak} · 같은 주소 다시 부름 ${s.duplicates}`);
  console.log(`   종류: ${JSON.stringify(s.kinds)}`);
  if (first) return;
}

console.log(`요청 하나 지연 ${LATENCY}ms(실제 CDX 연결 도구 ≈ ${CDX_SECONDS_PER_REQUEST}초로 환산)`);
{
  const world = createWorld({ latencyMs: LATENCY });
  await groupSweep(world, "처음");
  await groupSweep(world, "다시(5·15초 반복 읽기)");
  await activeSnapshot(world, "반복 읽기");
}
{
  const world = createWorld({ latencyMs: LATENCY });
  await summary(world, "처음", true);
  await summary(world, "다시(15초 반복)", false);
}
{
  const world = createWorld({ latencyMs: LATENCY });
  await activeSnapshot(world, "처음");
}
