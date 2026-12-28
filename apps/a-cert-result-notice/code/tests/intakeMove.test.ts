import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { describeSort, readInbox, sortInbox, SORT_QUIET_MS, type SortPort } from "../src/pipeline/intakeMove.ts";

const P = "2026 기술인증제 ";
const PM = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const WORD = "CONTOSO_PM_Set01.docx";
const HR = "2026 인사기본사항.xlsx";
const bytes = (text: string) => new TextEncoder().encode(text);
const T0 = Date.parse("2026-11-04T09:00:00.000Z");

function setup() {
  const clock = { at: T0 };
  const now = () => new Date(clock.at);
  const { store, memory } = createMemoryStore({ now });
  // sortInbox가 받는 좁은 문(remove 없음)만 넘긴다
  const port: SortPort = { list: p => store.list(p), ensureFolder: p => store.ensureFolder(p), exists: p => store.exists(p), stat: p => store.stat(p), move: (a, b, o) => store.move(a, b, o) };
  const seed = (name: string, text = name) => memory.seed(`원천/${name}`, bytes(text));
  const snapshot = () => new Map(memory.paths().map(path => [path, new TextDecoder().decode(memory.bytesOf(path)!)]));
  return { clock, now, store, memory, port, seed, snapshot };
}

test("루트에 올라온 파일을 회차/분야 폴더로 옮기고 공통 파일은 회차 폴더 바로 아래로 옮긴다", async () => {
  const t = setup();
  for (const name of [...PM, WORD, HR]) t.seed(name);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.moved, 5);
  assert.equal(report.failed + report.refused + report.waiting, 0);
  const paths = t.memory.paths().sort();
  assert.deepEqual(paths, [
    ...PM.map(name => `원천/2026-1/PM/${name}`), `원천/2026-1/PM/${WORD}`, `원천/2026-1/${HR}`,
  ].sort());
  assert.equal(new TextDecoder().decode(t.memory.bytesOf(`원천/2026-1/${HR}`)!), HR);
});

test("마지막 수정 후 30초가 지나기 전에는 정리를 미루고, 지나면 정리한다", async () => {
  const t = setup();
  for (const name of PM) t.seed(name);
  t.clock.at += 10_000;
  const early = await sortInbox(t.port, { now: t.now });
  assert.equal(early.moved, 0);
  assert.equal(early.deferredMs, SORT_QUIET_MS - 10_000);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0);
  assert.match(describeSort(early), /20초 뒤에 정리/);
  t.clock.at += 20_000;
  const later = await sortInbox(t.port, { now: t.now });
  assert.equal(later.moved, 3);
  assert.equal(later.deferredMs, null);
  const forced = setup();
  for (const name of PM) forced.seed(name);
  assert.equal((await sortInbox(forced.port, { now: forced.now, quietMs: 0 })).moved, 3);
});

test("같은 이름이 도착 폴더에 있으면 덮어쓰지 않고 거부하며 원래 파일도 그대로 둔다", async () => {
  const t = setup();
  t.memory.seed(`원천/2026-1/PM/${PM[1]}`, bytes("옛 파일"));
  t.seed(PM[0]); t.seed(PM[1], "새 파일"); t.seed(PM[2]);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.refused, 1);
  assert.equal(report.moved, 2);
  assert.equal(report.items.find(item => item.outcome === "refused")!.name, PM[1]);
  assert.equal(new TextDecoder().decode(t.memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!), "옛 파일");
  assert.equal(new TextDecoder().decode(t.memory.bytesOf(`원천/${PM[1]}`)!), "새 파일");
  assert.match(describeSort(report), /같은 이름이 있어 옮기지 않았습니다/);
});

test("어떤 경우에도 파일 내용이 사라지거나 바뀌지 않는다(같은 내용의 파일이 이름만 옮겨짐)", async () => {
  const t = setup();
  const names = [...PM, WORD, HR, "메모.txt", "~$인사기본사항.xlsx", `${P}QA_1차수_results.xlsx`, "CONTOSO_QQ_Set01.docx"];
  names.forEach((name, index) => t.seed(name, `내용-${index}`));
  t.clock.at += SORT_QUIET_MS + 1;
  const before = [...t.snapshot().values()].sort();
  await sortInbox(t.port, { now: t.now });
  assert.deepEqual([...t.snapshot().values()].sort(), before);
  assert.equal(t.snapshot().size, names.length);
});

test("못 알아본 파일은 원천/_미분류로, 회차를 모르는 파일은 제자리에서 기다린다", async () => {
  const t = setup();
  t.seed("메모.txt"); t.seed("~$인사기본사항.xlsx"); t.seed(WORD);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.moved, 2);
  assert.equal(report.waiting, 1);
  assert.ok(t.memory.bytesOf("원천/_미분류/메모.txt"));
  assert.ok(t.memory.bytesOf("원천/_미분류/~$인사기본사항.xlsx"));
  assert.ok(t.memory.bytesOf(`원천/${WORD}`));
  assert.equal(report.items.find(item => item.outcome === "waiting")!.to, "");
});

test("이미 만들어진 회차 폴더에 그 분야 폴더가 하나뿐이면 Word 단독 파일도 거기로 간다", async () => {
  const t = setup();
  t.memory.seed(`원천/2026-1/PM/${PM[0]}`, bytes("x"));
  t.seed(WORD);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.moved, 1);
  assert.ok(t.memory.bytesOf(`원천/2026-1/PM/${WORD}`));
});

test("정리를 되풀이해도 결과가 같고 두 번째는 할 일이 없다", async () => {
  const t = setup();
  for (const name of [...PM, HR]) t.seed(name);
  t.clock.at += SORT_QUIET_MS + 1;
  await sortInbox(t.port, { now: t.now });
  const after = [...t.snapshot().keys()].sort();
  const second = await sortInbox(t.port, { now: t.now });
  assert.equal(second.items.length, 0);
  assert.equal(describeSort(second), "정리할 파일이 없습니다.");
  assert.deepEqual([...t.snapshot().keys()].sort(), after);
});

test("옮기려는 순간 다른 정리가 먼저 옮겼으면 오류가 아니라 「이미 정리됨」이다", async () => {
  const t = setup();
  for (const name of PM) t.seed(name);
  t.clock.at += SORT_QUIET_MS + 1;
  const racing: SortPort = { ...t.port, move: async (from, to, options) => { await t.store.move(from, to, options); throw new Error("이미 없음"); } };
  const report = await sortInbox(racing, { now: t.now });
  assert.equal(report.items.every(item => item.outcome === "gone"), true);
  assert.equal(report.failed, 0);
});

test("두 탭이 같은 폴더를 동시에 정리해 원본이 이미 사라졌으면 「거부(같은 이름)」이 아니라 「이미 정리됨」이다", async () => {
  const t = setup();
  for (const name of PM) t.seed(name);
  t.clock.at += SORT_QUIET_MS + 1;
  // 두 번째 탭은 첫 탭이 옮기기 전에 읽은 원천 루트 목록을 들고 있다
  const stale = await t.store.list("원천");
  assert.equal((await sortInbox(t.port, { now: t.now })).moved, 3);
  const before = [...t.snapshot().entries()].sort();
  const second: SortPort = { ...t.port, list: path => path === "원천" ? Promise.resolve(stale) : t.store.list(path) };
  const report = await sortInbox(second, { now: t.now });
  assert.equal(report.refused, 0);
  assert.equal(report.failed, 0);
  assert.equal(report.items.length, 3);
  assert.equal(report.items.every(item => item.outcome === "gone"), true);
  assert.deepEqual([...t.snapshot().entries()].sort(), before);
  assert.doesNotMatch(describeSort(report), /같은 이름/);

  // 도착 폴더 확인은 통과한 뒤 옮기는 순간에 EXISTS가 나는 경우도 같다
  const u = setup();
  for (const name of PM) u.seed(name);
  u.clock.at += SORT_QUIET_MS + 1;
  const lagging: SortPort = {
    ...u.port,
    exists: async path => path.startsWith("원천/2026-1/") ? false : u.store.exists(path),
    move: async (from, to, options) => { await u.store.move(from, to, options); throw Object.assign(new Error("exists"), { code: "EXISTS" }); },
  };
  const raced = await sortInbox(lagging, { now: u.now });
  assert.equal(raced.items.every(item => item.outcome === "gone"), true);
  assert.equal(raced.refused, 0);
});

test("원본이 제자리에 있는데 도착 폴더에 같은 이름이 있으면 여전히 거부한다(원본은 그대로)", async () => {
  const t = setup();
  t.memory.seed(`원천/2026-1/PM/${PM[0]}`, bytes("옛 파일"));
  t.seed(PM[0], "새 파일");
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.refused, 1);
  assert.equal(report.items[0].outcome, "refused");
  assert.equal(new TextDecoder().decode(t.memory.bytesOf(`원천/${PM[0]}`)!), "새 파일");
});

test("옮기기가 연달아 실패하면 연결 문제로 보고 멈추며 파일은 그대로 남는다", async () => {
  const t = setup();
  const names = Array.from({ length: 8 }, (_, i) => `${P}PM_1차수_results (${i + 1}).xlsx`);
  names.forEach(name => t.seed(name));
  t.clock.at += SORT_QUIET_MS + 1;
  const broken: SortPort = { ...t.port, move: async () => { throw new Error("연결이 끊겼습니다"); } };
  const report = await sortInbox(broken, { now: t.now, concurrency: 1 });
  assert.equal(report.stopped, true);
  assert.equal(report.failed, 3);
  assert.equal(report.items.filter(item => item.outcome === "skipped").length, 5);
  assert.equal(report.moved, 0);
  for (const name of names) assert.ok(t.memory.bytesOf(`원천/${name}`));
  assert.match(describeSort(report), /중간에 멈췄습니다/);
});

test("SharePoint가 쓸 수 없는 이름은 그 파일만 실패로 두고 나머지는 계속 옮긴다", async () => {
  const t = setup();
  t.seed("메모#1.xlsx"); t.seed(PM[0]);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  const bad = report.items.find(item => item.name === "메모#1.xlsx")!;
  assert.equal(bad.outcome, "failed");
  assert.equal(report.moved, 1);
  assert.ok(t.memory.bytesOf(`원천/${PM[0]}`) === undefined && t.memory.bytesOf(`원천/2026-1/PM/${PM[0]}`));
});

test("앱이 쓰는 임시 이름(.tmp-…)은 건드리지 않는다", async () => {
  const t = setup();
  t.seed("result-index.json.tmp-abc123"); t.seed(PM[0]);
  t.clock.at += SORT_QUIET_MS + 1;
  const report = await sortInbox(t.port, { now: t.now });
  assert.equal(report.moved, 1);
  assert.ok(t.memory.bytesOf("원천/result-index.json.tmp-abc123"));
});

test("옮긴 뒤 수정 시각이 같은지 보고한다(보존되면 true, 바뀌면 false와 건수)", async () => {
  const t = setup();
  t.seed(PM[0]);
  t.clock.at += SORT_QUIET_MS + 1;
  const changed = await sortInbox(t.port, { now: t.now });
  assert.equal(changed.items[0].mtimeKept, false);
  assert.equal(changed.mtimeChanged, 1);

  const kept = setup();
  kept.seed(PM[0]);
  kept.clock.at += SORT_QUIET_MS + 1;
  const original = (await kept.store.stat(`원천/${PM[0]}`))!.modified;
  const preserving: SortPort = { ...kept.port, stat: async path => { const entry = await kept.store.stat(path); return entry && { ...entry, modified: original }; } };
  const report = await sortInbox(preserving, { now: kept.now });
  assert.equal(report.items[0].mtimeKept, true);
  assert.equal(report.mtimeChanged, 0);
});

test("SortPort에는 지우기가 없고 이동은 항상 덮어쓰기 금지로만 호출된다", async () => {
  const t = setup();
  for (const name of [...PM, HR]) t.seed(name);
  t.clock.at += SORT_QUIET_MS + 1;
  const calls: { from: string; to: string; overwrite: unknown }[] = [];
  const spy: SortPort = { ...t.port, move: (from, to, options) => { calls.push({ from, to, overwrite: options?.overwrite }); return t.port.move(from, to, options); } };
  assert.equal("remove" in spy, false);
  await sortInbox(spy, { now: t.now });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.overwrite === false));
});

test("J99 정리할 파일이 루트에 없으면 회차 폴더를 열지 않는다(onlyIfFiles). 기본 읽기는 그대로 모든 회차를 연다", async () => {
  const t = setup();
  for (const round of ["2026-1", "2026-2", "2026-3"]) t.memory.seed(`원천/${round}/PM/${PM[0]}`, bytes("x"));
  t.seed(`${HR}.tmp-1a2b`);
  const listed: string[] = [];
  const spy: SortPort = { ...t.port, list: path => { listed.push(path); return t.store.list(path); } };
  const quiet = await readInbox(spy, { onlyIfFiles: true });
  assert.deepEqual(listed, ["원천"], "루트만 읽는다");
  assert.deepEqual(quiet.rounds, []);
  listed.length = 0;
  assert.equal((await readInbox(spy)).rounds.length, 3);
  assert.equal(listed.length, 4, "기본 읽기는 루트 + 회차마다");
  listed.length = 0;
  assert.equal((await sortInbox(spy, { now: t.now })).moved, 0);
  assert.deepEqual(listed, ["원천"], "정리할 것이 없으면 정리도 루트만 읽는다");
  t.seed(HR);
  listed.length = 0;
  assert.equal((await readInbox(spy, { onlyIfFiles: true })).rounds.length, 3, "정리할 파일이 있으면 회차 폴더를 읽는다");
  assert.equal(listed.length, 4);
});
