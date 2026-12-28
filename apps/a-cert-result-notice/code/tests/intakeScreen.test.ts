// 업로드 화면 · 원천 폴더 정리 화면의 두뇌(src/domain/uploadScreen.ts · sortScreen.ts) 시험. 모의 저장소(메모리)만 쓰고 SharePoint에는 닿지 않는다.
// 화면 그리기(TSX)는 이 상태를 읽어 그리기만 하므로, 판정 · 막기 · 안내 문구는 여기서 모두 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { createUploadScreen, checkCommonFiles, commonCheckFolders, isCommonFile, splitBatches, uploadGuidance, BATCH_MAX_BYTES, BATCH_MAX_FILES, type UploadRow, type UploadScreenState, type UploadSource } from "../src/domain/uploadScreen.ts";
import { createSortScreen, describeSortResult, type SortScreenOptions } from "../src/domain/sortScreen.ts";
import { SORT_QUIET_MS, type SortReport } from "../src/pipeline/intakeMove.ts";
import type { SortLoopTimers } from "../src/pipeline/sortLoop.ts";
import type { UploadVerdict } from "../src/pipeline/intakeUpload.ts";

const P = "2026 기술인증제 ";
const PM = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const WORD = "CONTOSO_PM_Set01.docx";
const HR = "2026 인사기본사항.xlsx";
const CRITERIA = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
const CORE = "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx";
const T0 = Date.parse("2026-11-04T09:00:00.000Z");
const enc = new TextEncoder();
const dec = new TextDecoder();

const src = (name: string, text = name): UploadSource => { const bytes = enc.encode(text); return { name, size: bytes.byteLength, read: async () => bytes.slice() }; };

function setup(latencyMs = 0) {
  const clock = { at: T0 };
  const now = () => new Date(clock.at);
  const { store, memory } = createMemoryStore({ now, retryDelayMs: 0, latencyMs });
  const seed = (path: string, text = path) => memory.seed(path, enc.encode(text));
  /** 결과 파일을 올리는 시험은 그 회차에 공통 파일 둘이 이미 있어야 올릴 수 있다 */
  const seedCommon = (round = "2026-1") => { seed(`원천/${round}/${CRITERIA}`); seed(`원천/${round}/${CORE}`); };
  const snapshot = () => new Map(memory.paths().map(path => [path, dec.decode(memory.bytesOf(path)!)]));
  return { clock, now, store, memory, seed, seedCommon, snapshot };
}

function fakeTimers() {
  const callbacks = new Map<number, () => void>();
  let next = 0;
  let cleared = 0;
  const timers: SortLoopTimers = { every: callback => { const id = next++; callbacks.set(id, callback); return () => { callbacks.delete(id); cleared += 1; }; } };
  return { timers, tick: () => [...callbacks.values()].forEach(callback => callback()), get cleared() { return cleared; }, get active() { return callbacks.size; } };
}

const idle = () => new Promise<void>(resolve => setImmediate(resolve));
async function until(condition: () => boolean, label = "조건"): Promise<void> {
  for (let i = 0; i < 400; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`${label}이 끝나지 않았습니다.`);
}

// ───────── 업로드 화면 ─────────

test("업로드: 이름으로 회차 · 분야를 알아 폴더에 올리고 되읽어 확인한다", async () => {
  const t = setup();
  t.seedCommon();
  const done: { rootCount: number; written: number }[] = [];
  const screen = createUploadScreen({ store: t.store, now: t.now, onUploaded: (report, info) => { done.push({ rootCount: info.rootCount, written: report.written }); } });
  await screen.add([...PM, WORD].map(name => src(name)));
  let state = screen.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.uploadable, 4);
  assert.deepEqual(state.rows.map(row => row.state), ["save", "save", "save", "save"]);
  assert.deepEqual([...new Set(state.rows.map(row => row.folder))], ["원천/2026-1/PM"]);
  assert.equal(t.memory.paths().length, 2, "확인 단계에서는 아무것도 올리지 않는다(이미 있던 공통 파일 둘뿐)");

  await screen.start();
  state = screen.getState();
  assert.equal(state.phase, "done");
  assert.equal(state.report!.written, 4);
  assert.equal(state.report!.verified, 4);
  assert.match(state.summary!, /4개를 올리고 확인했습니다/);
  assert.equal(state.progress, null);
  for (const name of [...PM, WORD]) assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/PM/${name}`)!), name);
  assert.equal(t.memory.paths().length, 6, "임시 파일이 남지 않는다");
  assert.deepEqual(done, [{ rootCount: 0, written: 4 }]);
});

test("업로드: 저장 직후 되읽은 내용이 1바이트 다르면 저장 모듈이 다시 올려 맞춘 뒤에 성공으로 보인다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  t.memory.corruptNextWrites(1, "1차수_results.xlsx");
  await screen.add([src(PM[1], "가나다라마바사")]);
  await screen.start();
  const state = screen.getState();
  assert.equal(state.report!.written, 1);
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!), "가나다라마바사");
});

test("업로드: 회차를 모르는 Word만 올리면 원천 바로 아래에 두고 정리가 필요하다고 알린다", async () => {
  const t = setup();
  const done: number[] = [];
  const screen = createUploadScreen({ store: t.store, now: t.now, onUploaded: (_report, info) => { done.push(info.rootCount); } });
  await screen.add([src(WORD)]);
  assert.equal(screen.getState().rows[0].state, "wait");
  assert.equal(screen.getState().rows[0].folder, "원천");
  await screen.start();
  assert.equal(dec.decode(t.memory.bytesOf(`원천/${WORD}`)!), WORD);
  assert.deepEqual(done, [1]);
});

test("업로드: 같은 이름의 다른 크기 파일이 이미 있어도 크기로 막지 않고(Office 파일은 SharePoint가 다시 써서 크기가 달라진다) 올릴 때 내용을 비교해 그 파일만 거부한다", async () => {
  const t = setup();
  t.seedCommon();
  t.seed(`원천/2026-1/PM/${PM[1]}`, "옛 파일은 내용이 아주 길다 ".repeat(5));
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add(PM.map(name => src(name)));
  let state = screen.getState();
  assert.deepEqual(state.rows.map(row => row.state), ["save", "save", "save"]);
  assert.match(state.rows[1].notes.join(" "), /크기로는 같은 파일인지 알 수 없습니다/);
  assert.equal(state.uploadable, 3);
  assert.equal(state.excluded, 0);

  const before = t.snapshot().get(`원천/2026-1/PM/${PM[1]}`);
  await screen.start();
  state = screen.getState();
  assert.equal(state.report!.written, 2);
  assert.deepEqual(state.results!.map(row => row.outcome), ["written", "refused", "written"]);
  assert.match(state.results![1].guidance, /덮어쓰지 않았습니다/);
  assert.equal(t.snapshot().get(`원천/2026-1/PM/${PM[1]}`), before);
});

test("업로드: 같은 이름 · 같은 크기면 올릴 때 내용을 비교해 같으면 다시 올리지 않고 다르면 거부한다", async () => {
  const t = setup();
  t.seedCommon();
  t.seed(`원천/2026-1/PM/${PM[0]}`, "같은 내용");
  t.seed(`원천/2026-1/PM/${PM[1]}`, "다른 것A");
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[0], "같은 내용"), src(PM[1], "다른 것B"), src(PM[2])]);
  let state = screen.getState();
  assert.deepEqual(state.rows.map(row => row.state), ["save", "save", "save"]);
  assert.match(state.rows[0].notes.join(" "), /같은 이름의 파일이 이미 있습니다/);
  const creates = t.memory.calls.createFile;

  await screen.start();
  state = screen.getState();
  assert.deepEqual(state.results!.map(row => row.outcome), ["reused", "refused", "written"]);
  assert.equal(t.memory.calls.createFile, creates + 1, "같은 내용은 다시 쓰지 않았다");
  assert.match(state.results![1].guidance, /덮어쓰지 않았습니다/);
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!), "다른 것A");
  assert.match(state.summary!, /1개는 이미 같은 파일이 있었습니다/);
  assert.match(state.summary!, /1개는 같은 이름의 다른 파일이 있어 올리지 않았습니다/);
});

test("업로드: 대소문자만 다른 같은 이름도 같은 이름으로 본다(SharePoint 이름 규칙)", async () => {
  const t = setup();
  t.seedCommon();
  t.seed(`원천/2026-1/PM/${PM[1].toLowerCase()}`, "아주아주 긴 옛 내용입니다 아주아주");
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1], "짧음")]);
  assert.equal(screen.getState().rows[0].state, "save", "크기로는 같은 파일인지 알 수 없으므로 막지 않는다");
  assert.match(screen.getState().rows[0].notes.join(" "), /같은 이름의 파일이 이미 있습니다/);
  await screen.start();
  assert.equal(screen.getState().results![0].outcome, "refused");
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/PM/${PM[1].toLowerCase()}`)!), "아주아주 긴 옛 내용입니다 아주아주");
});

test("업로드: 원천 바로 아래에 같은 이름이 있으면 알려 주되 그 파일은 건드리지 않는다", async () => {
  const t = setup();
  t.seedCommon();
  t.seed(`원천/${PM[1]}`, "루트의 파일");
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add(PM.map(name => src(name)));
  const row = screen.getState().rows[1];
  assert.equal(row.state, "save");
  assert.match(row.notes.join(" "), /원천 폴더 바로 아래/);
  await screen.start();
  assert.equal(dec.decode(t.memory.bytesOf(`원천/${PM[1]}`)!), "루트의 파일");
});

test("업로드: 원천 폴더를 읽지 못하면 올리기를 막고 「다시 확인」 뒤에 푼다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  t.memory.failNext("list", 1);
  await screen.add([src(PM[1])]);
  let state = screen.getState();
  assert.equal(state.phase, "ready");
  assert.match(state.error!, /다시 확인/);
  assert.equal(state.uploadable, 0);
  assert.deepEqual(state.common, [], "원천 폴더를 읽지 못하면 공통 파일은 다시 확인한 뒤에 본다");
  await screen.start();
  assert.equal(screen.getState().phase, "ready", "막힌 상태에서는 시작하지 않는다");
  assert.equal(t.memory.paths().length, 2);

  await screen.review();
  state = screen.getState();
  assert.equal(state.error, null);
  assert.equal(state.uploadable, 1);
  await screen.start();
  assert.equal(screen.getState().report!.written, 1);
});

test("업로드: 도착 폴더 목록만 읽지 못해도 막지는 않고 알리며, 같은 이름은 올릴 때 저장 모듈이 거부한다", async () => {
  const t = setup();
  t.seedCommon();
  t.seed(`원천/2026-1/PM/${PM[1]}`, "다른 것A");
  const screen = createUploadScreen({ store: t.store, now: t.now });
  t.memory.failNext("list", 1, "원천/2026-1/PM");
  await screen.add([src(PM[0]), src(PM[1], "다른 것B")]);
  const state = screen.getState();
  assert.equal(state.error, null);
  assert.match(state.warnings.join(" "), /읽지 못했습니다/);
  assert.deepEqual(state.rows.map(row => row.state), ["save", "save"]);
  await screen.start();
  const results = screen.getState().results!;
  assert.deepEqual(results.map(row => row.outcome), ["written", "refused"]);
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!), "다른 것A");
});

test("업로드: 큰 파일은 미리 경고하고, 10MB 이상은 이유와 함께 올리지 않는다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  const size = 9_900_000;
  const large: UploadSource = { name: PM[1], size, read: async () => new Uint8Array(size).fill(7) };
  const tooBig: UploadSource = { name: PM[0], size: 10_000_000, read: async () => { throw new Error("읽으면 안 된다"); } };
  await screen.add([large, tooBig]);
  const state = screen.getState();
  assert.equal(state.rows[0].state, "save");
  assert.match(state.rows[0].notes.join(" "), /파일이 큽니다/);
  assert.equal(state.rows[1].state, "rejected");
  assert.match(state.rows[1].reason, /10,000,000바이트 미만/);
  assert.match(state.rows[1].reason, /10MB 미만으로 저장/);
  await screen.start();
  assert.equal(screen.getState().report!.written, 1);
  assert.equal(t.memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!.byteLength, size);
});

test("업로드: 올리다 실패한 큰 파일에는 크기 안내를, 작은 파일에는 연결 안내를 보이고 실패한 것만 다시 올린다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  const size = 1_200_000;
  t.memory.failNext("createFile", 3, "1차수_results.xlsx");
  t.memory.failNext("createFile", 3, "CONTOSO_PM_Set01");
  await screen.add([{ name: PM[1], size, read: async () => new Uint8Array(size).fill(3) }, src(PM[0]), src(WORD)]);
  await screen.start();
  let state = screen.getState();
  assert.deepEqual(state.results!.map(row => row.outcome), ["failed", "written", "failed"]);
  assert.match(state.results![0].guidance, /파일이 커서/);
  assert.match(state.results![2].guidance, /SharePoint 연결/);
  assert.equal(state.report!.failed, 2);

  await screen.retryFailed();
  state = screen.getState();
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.rows.map(row => row.name), [PM[1], WORD]);
  await screen.start();
  state = screen.getState();
  assert.equal(state.report!.written, 2);
  assert.equal(state.report!.failed, 0);
  assert.equal(t.memory.paths().length, 5);
});

test("업로드: 올리는 도중 눌러 멈추면 새 파일을 시작하지 않고, 올리는 동안의 선택 변경은 무시한다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  let armed = true;
  let seen: { phase: string; rows: number; stopping: boolean } | null = null;
  const first: UploadSource = {
    name: PM[0], size: PM[0].length * 3,
    read: async () => {
      if (armed) {
        armed = false;
        await screen.add([src(HR)]);
        await screen.remove(0);
        screen.clear();
        screen.cancel();
        seen = { phase: screen.getState().phase, rows: screen.getState().rows.length, stopping: screen.getState().stopping };
      }
      return enc.encode(PM[0]);
    },
  };
  // 이름 길이로 크기를 맞추기 어려우니 실제 바이트 길이를 쓴다
  first.size = enc.encode(PM[0]).byteLength;
  await screen.add([first, src(PM[1]), src(PM[2])]);
  await screen.start();
  const state = screen.getState();
  assert.deepEqual(seen, { phase: "uploading", rows: 3, stopping: true });
  assert.equal(state.phase, "done");
  assert.match(state.summary!, /중단했습니다/);
  assert.equal(state.report!.written, 0);
  assert.deepEqual(state.results!.map(row => row.outcome), ["skipped", "skipped", "skipped"]);
  assert.equal(t.memory.paths().length, 2);

  await screen.retryFailed();
  await screen.start();
  assert.equal(screen.getState().report!.written, 3);
});

test("업로드: 같은 이름을 다시 고르면 새 것으로 바꾸고, 한 번에 같은 이름이 둘이면 뒤의 것은 거부한다", async () => {
  const t = setup();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[0], "a")]);
  await screen.add([src(PM[0], "bb")]);
  assert.equal(screen.getState().rows.length, 1);
  assert.equal(screen.getState().rows[0].size, 2);
  screen.clear();
  await screen.add([src(PM[0], "a"), src(PM[0], "bb")]);
  assert.deepEqual(screen.getState().rows.map(row => row.state), ["save", "rejected"]);
  assert.match(screen.getState().rows[1].reason, /이미 선택/);
  await screen.remove(1);
  assert.equal(screen.getState().rows.length, 1);
  assert.equal(screen.getState().uploadable, 1);
});

test("업로드: 이름 · 종류 · 빈 파일 문제는 모두 올리지 않고 이유를 보인다", async () => {
  const t = setup();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src("보고서.pdf"), src("a#b.xlsx", "x"), src("~$임시.xlsx", "x"), { name: PM[0], size: 0, read: async () => new Uint8Array(0) }, src("아무거나.xlsx", "x")]);
  const state = screen.getState();
  assert.ok(state.rows.every(row => row.state === "rejected"), state.rows.map(row => `${row.name}:${row.state}`).join(","));
  assert.equal(state.uploadable, 0);
  assert.equal(state.excluded, 5);
  await screen.start();
  assert.equal(t.memory.paths().length, 0);
});

test("업로드: 동시에 올리는 수는 화면이 정한 수를 넘지 않고, 많은 파일은 묶음으로 올려 진행 수가 줄지 않는다", async () => {
  const t = setup(2);
  const screen = createUploadScreen({ store: t.store, now: t.now, concurrency: 3 });
  const names = Array.from({ length: BATCH_MAX_FILES + 5 }, (_, i) => `CONTOSO_PM_Set${String(i + 1).padStart(2, "0")}.docx`);
  const seen: number[] = [];
  screen.subscribe(() => { const progress = screen.getState().progress; if (progress) seen.push(progress.done); });
  await screen.add(names.map(name => src(name)));
  await screen.start();
  const state = screen.getState();
  assert.equal(state.report!.written, names.length);
  assert.ok(t.memory.maxConcurrentCreates <= 3, `동시 ${t.memory.maxConcurrentCreates}`);
  assert.ok(t.memory.maxConcurrentCreates >= 2, "동시에 올리긴 했다");
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b), "진행 수는 줄지 않는다");
  assert.equal(seen[seen.length - 1], names.length);
});

test("묶음 나누기: 개수 · 바이트 한도를 지키고 순서를 바꾸지 않는다", () => {
  const verdict = (name: string, size: number): UploadVerdict => ({ name, size, status: "save", folder: "원천/2026-1/PM", reason: "" });
  const many = Array.from({ length: 60 }, (_, i) => verdict(`f${i}`, 1));
  assert.deepEqual(splitBatches(many).map(batch => batch.length), [BATCH_MAX_FILES, BATCH_MAX_FILES, 10]);
  assert.deepEqual(splitBatches(many).flat().map(item => item.name), many.map(item => item.name));
  const big = [verdict("a", BATCH_MAX_BYTES - 10), verdict("b", 5), verdict("c", 4_999_999)];
  assert.deepEqual(splitBatches(big).map(batch => batch.map(item => item.name)), [["a", "b"], ["c"]]);
  assert.deepEqual(splitBatches([]), []);
});

test("업로드 안내 문구: 결과마다 다음 행동을 알려 준다", () => {
  const item = (outcome: "written" | "reused" | "refused" | "failed" | "skipped", detail = "") => ({ name: "a.xlsx", folder: "원천", outcome, detail });
  assert.equal(uploadGuidance(item("written"), 10), "");
  assert.equal(uploadGuidance(item("reused"), 10), "");
  assert.match(uploadGuidance(item("refused"), 10), /지우지 않습니다/);
  assert.match(uploadGuidance(item("failed", "선택한 뒤 파일이 바뀌었습니다. 다시 선택해 주세요."), 10), /다시 선택/);
  assert.match(uploadGuidance(item("failed", "올리지 못했습니다"), 2_000_000), /직접 올려/);
  assert.doesNotMatch(uploadGuidance(item("failed", "올리지 못했습니다"), 2_000), /커서/);
  assert.match(uploadGuidance(item("skipped"), 10), /다시 올리기/);
});

// ───────── 공통 파일(기준 정보 통합파일 · 핵심스킬 정의) 점검 ─────────

const DA = `${P}DA_1차수_results.xlsx`;
const checkOf = (state: UploadScreenState, round = "2026-1") => state.common.find(check => check.round === round)!;
const statusOf = (state: UploadScreenState, key: "criteria" | "coreSkills", round = "2026-1") => checkOf(state, round).items.find(item => item.key === key)!;

test("공통 파일: 기준 정보 통합파일이 없으면 올리기 전에 풀어서 막고 아무것도 올리지 않으며, 같이 고르면 풀린다", async () => {
  const t = setup();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add(PM.map(name => src(name)));
  let state = screen.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.uploadable, 3, "결과 파일 자체는 올릴 수 있는 파일이다");
  assert.equal(state.blockers.length, 2, "기준 정보 통합파일 · PM의 핵심스킬 정의");
  assert.match(state.blockers[0], /기준 정보 통합파일이 없습니다/);
  assert.match(state.blockers[0], /변환이 멈춥니다/);
  assert.match(state.blockers[0], /기술인증제 및 기준 정보 통합파일/);
  assert.match(state.blockers[1], /핵심스킬 정의 파일이 없습니다/);
  assert.deepEqual(checkOf(state).tracks, ["PM"]);
  assert.deepEqual(checkOf(state).items.map(item => [item.key, item.need, item.status]), [["criteria", "required", "missing"], ["coreSkills", "required", "missing"]]);

  await screen.start();
  assert.equal(screen.getState().phase, "ready", "필수 공통 파일이 없으면 시작하지 않는다");
  assert.equal(t.memory.paths().length, 0);
  assert.equal(t.memory.calls.createFile, 0);

  await screen.add([src(CRITERIA), src(CORE)]);
  state = screen.getState();
  assert.deepEqual(state.blockers, []);
  assert.deepEqual(state.rows.slice(3).map(row => [row.state, row.folder]), [["save", "원천/2026-1"], ["save", "원천/2026-1"]]);
  assert.deepEqual(checkOf(state).items.map(item => [item.status, item.file]), [["selected", CRITERIA], ["selected", CORE]]);
  await screen.start();
  assert.equal(screen.getState().report!.written, 5);
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/${CRITERIA}`)!), CRITERIA);
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/${CORE}`)!), CORE);
});

test("공통 파일: 그 회차 폴더에 이미 있으면 다시 올리지 않아도 통과하고, 같은 이름의 다른 파일을 또 골라도 덮어쓰지 않는다", async () => {
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1])]);
  let state = screen.getState();
  assert.deepEqual(state.blockers, []);
  assert.deepEqual(checkOf(state).items.map(item => [item.status, item.file]), [["existing", CRITERIA], ["existing", CORE]]);

  await screen.add([src(CRITERIA, "새로 고른 기준 정보 파일은 내용이 아주 다르고 길다")]);
  state = screen.getState();
  assert.equal(state.rows[1].state, "save", "크기로는 같은 파일인지 알 수 없으므로 미리 막지 않고 올릴 때 내용을 비교한다");
  assert.deepEqual(state.blockers, [], "이미 회차 폴더에 있는 파일이 있으므로 막지 않는다");
  assert.equal(statusOf(state, "criteria").status, "existing", "같은 이름이 이미 있으면 이번에 올리는 것으로 세지 않는다");
  await screen.start();
  assert.equal(screen.getState().results!.find(row => row.name === CRITERIA)!.outcome, "refused", "같은 이름의 다른 파일은 덮어쓰지 않는다");
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/${CRITERIA}`)!), `원천/2026-1/${CRITERIA}`);
});

test("공통 파일: 핵심스킬 정의는 PM에는 필수지만 다른 분야에는 알리기만 한다", async () => {
  const t = setup();
  t.seed(`원천/2026-1/${CRITERIA}`);
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1])]);
  let state = screen.getState();
  assert.equal(state.blockers.length, 1);
  assert.match(state.blockers[0], /핵심스킬 정의 파일이 없습니다. PM은 이 파일이 필요합니다/);
  assert.match(state.blockers[0], /운영 기준표\(08\)/);
  assert.equal(statusOf(state, "criteria").status, "existing");

  screen.clear();
  await screen.add([src(DA)]);
  state = screen.getState();
  assert.deepEqual(checkOf(state).tracks, ["DA"]);
  assert.deepEqual(state.blockers, [], "PM이 아니면 핵심스킬 정의가 없어도 올릴 수 있다");
  const core = statusOf(state, "coreSkills");
  assert.deepEqual([core.need, core.status], ["optional", "missing"]);
  assert.match(core.message, /없어도 처리는 되지만/);
  await screen.start();
  assert.equal(screen.getState().report!.written, 1);

  screen.clear();
  await screen.add([src(PM[0]), src(DA)]);
  assert.equal(screen.getState().blockers.length, 1, "한 회차에 PM이 함께 있으면 핵심스킬 정의가 필수다");
});

test("공통 파일: 인사기본사항 · 문항별 핵심스킬 매핑이 없으면 알리기만 하고 올리기를 막지 않으며, 같이 고르거나 폴더에 있으면 「있음」이다", async () => {
  const MAP = "문항별 핵심스킬매핑_PM.xlsx";
  const t = setup();
  t.seedCommon();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1])]);
  let state = screen.getState();
  assert.deepEqual(state.blockers, [], "올리기를 막지 않는다");
  assert.deepEqual(checkOf(state).later.map(item => [item.key, item.need, item.status]), [["hr", "optional", "missing"], ["mapping", "optional", "missing"]]);
  assert.match(checkOf(state).later[0].message, /② 파일이 다 왔는지 확인 단계에서 처리를 시작할 수 없습니다/);
  assert.match(checkOf(state).later[1].message, /분야에 따라 변환에 필요/);

  await screen.add([src(HR), src(MAP)]);
  state = screen.getState();
  assert.deepEqual(checkOf(state).later.map(item => [item.status, item.file]), [["selected", HR], ["selected", MAP]]);
  await screen.start();
  assert.equal(screen.getState().report!.written, 3);

  screen.clear();
  await screen.add([src(PM[0])]);
  assert.deepEqual(checkOf(screen.getState()).later.map(item => item.status), ["existing", "existing"], "회차 폴더에 이미 올라간 파일은 있는 것으로 본다");
});

test("공통 파일: 인사기본사항이 분야 폴더에 있어도 있는 것으로 보고, 폴더를 읽지 못하면 「확인 못 함」으로만 알린다(순수 함수)", () => {
  const row = (name: string, folder: string, index = 0): UploadRow => ({ index, name, size: 10, folder, state: "save", reason: "", notes: [] });
  const rows = [row(PM[1], "원천/2026-1/PM")];
  const inField = checkCommonFiles(rows, new Map([["원천/2026-1", [CRITERIA, CORE]], ["원천/2026-1/PM", [HR]]]));
  assert.deepEqual(inField.common[0].later.map(item => [item.status, item.file]), [["existing", HR], ["missing", null]]);
  assert.deepEqual(inField.blockers, []);

  const unreadable = checkCommonFiles(rows, new Map([["원천/2026-1", null]]));
  assert.deepEqual(unreadable.common[0].later.map(item => item.status), ["unknown", "unknown"]);
  assert.deepEqual(unreadable.blockers, []);
});

test("공통 파일: 여러 회차를 한꺼번에 올리면 공통 파일은 회차 폴더마다 한 부씩 올라가 모든 회차의 점검을 통과한다", async () => {
  const t = setup();
  const second = "2027 기술인증제 PM_1차수_results.xlsx";
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1]), src(second), src(CRITERIA), src(CORE)]);
  const state = screen.getState();
  assert.deepEqual(state.rows.slice(2).map(row => [row.name === CRITERIA ? "criteria" : "core", row.state, row.folder]), [
    ["criteria", "save", "원천/2026-1"], ["criteria", "save", "원천/2027-1"], ["core", "save", "원천/2026-1"], ["core", "save", "원천/2027-1"],
  ]);
  assert.match(state.rows[2].reason, /공용 파일이라 같이 올린 회차\(2026-1 · 2027-1\)마다 한 부씩/);
  assert.deepEqual(state.common.map(check => check.round), ["2026-1", "2027-1"]);
  assert.deepEqual(state.blockers, [], "회차마다 공통 파일이 올라가므로 막지 않는다");
  assert.deepEqual(state.common.flatMap(check => check.items.map(item => item.status)), ["selected", "selected", "selected", "selected"]);
  assert.equal(state.uploadable, 6);
  await screen.start();
  assert.equal(screen.getState().report!.written, 6);
  for (const round of ["2026-1", "2027-1"]) {
    assert.equal(dec.decode(t.memory.bytesOf(`원천/${round}/${CRITERIA}`)!), CRITERIA);
    assert.equal(dec.decode(t.memory.bytesOf(`원천/${round}/${CORE}`)!), CORE);
  }
  assert.equal(t.memory.paths().filter(path => path.split("/").length === 2).length, 0, "원천 바로 아래에는 아무것도 남기지 않는다");
});

test("공통 파일: 한 회차에는 이미 있고 다른 회차에는 없으면 없는 회차에만 올라가고, 같은 이름의 다른 파일은 덮어쓰지 않는다", async () => {
  const t = setup();
  const second = "2027 기술인증제 PM_1차수_results.xlsx";
  t.seed(`원천/2026-1/${CRITERIA}`);
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1]), src(second), src(CRITERIA, "새로 고른 기준 정보 파일은 내용이 아주 다르고 길다"), src(CORE)]);
  await screen.start();
  const results = screen.getState().results!;
  assert.equal(results.find(row => row.name === CRITERIA && row.folder === "원천/2026-1")!.outcome, "refused");
  assert.equal(results.find(row => row.name === CRITERIA && row.folder === "원천/2027-1")!.outcome, "written");
  assert.equal(dec.decode(t.memory.bytesOf(`원천/2026-1/${CRITERIA}`)!), `원천/2026-1/${CRITERIA}`, "기존 파일은 그대로");
});

test("공통 파일: 파일 이름은 변환기와 같은 규칙으로 본다(핵심스킬 정의 매핑 · 임시 파일 · 한글 조합 방식 · 대소문자)", async () => {
  assert.equal(isCommonFile("criteria", CRITERIA), true);
  assert.equal(isCommonFile("criteria", CRITERIA.normalize("NFD")), true, "한글 조합 방식이 달라도 같은 이름");
  assert.equal(isCommonFile("criteria", CRITERIA.toUpperCase()), true);
  assert.equal(isCommonFile("criteria", `~$${CRITERIA}`), false, "엑셀 임시 파일");
  assert.equal(isCommonFile("criteria", "2026 기술인증제 및 기준 정보 통합파일.xls"), false);
  assert.equal(isCommonFile("coreSkills", CORE), true);
  assert.equal(isCommonFile("coreSkills", CORE.normalize("NFD")), true);
  assert.equal(isCommonFile("coreSkills", "핵심스킬 정의 매핑.xlsx"), false, "이름에 매핑이 든 파일은 핵심스킬 정의가 아니다");
  assert.equal(isCommonFile("coreSkills", "(Contoso)(공유)핵심스킬 정의_261026_매핑.xlsx"), false);
  assert.equal(isCommonFile("coreSkills", `~$${CORE}`), false);
  // J113: Contoso 12/2 실제 정의 파일은 「핵심스킬정의」로 띄어 쓰지 않았다. 매핑 파일과 옛 정의 파일(분야별 시트)은 정의가 아니다
  assert.equal(isCommonFile("coreSkills", "핵심스킬정의_261026_최종_1202.xlsx"), true);
  assert.equal(isCommonFile("coreSkills", "문항_핵심스킬매핑_261110_최종_1202.xlsx"), false);
  assert.equal(isCommonFile("coreSkills", "'26년 기술인증제_핵심스킬정의.xlsx"), false);

  const t = setup();
  t.seed(`원천/2026-1/${CRITERIA}`);
  t.seed("원천/2026-1/핵심스킬 정의 매핑.xlsx");
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(PM[1])]);
  const core = statusOf(screen.getState(), "coreSkills");
  assert.equal(core.status, "missing", "매핑 파일은 핵심스킬 정의로 세지 않는다");
});

test("공통 파일: 결과 파일이 없는 올리기(Word · 공통 파일만 · 인사기본사항)는 점검하지 않는다", async () => {
  const t = setup();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  await screen.add([src(WORD), src(HR), src(CRITERIA)]);
  const state = screen.getState();
  assert.deepEqual(state.common, []);
  assert.deepEqual(state.blockers, []);
  assert.ok(state.uploadable >= 1);
  await screen.start();
  assert.equal(screen.getState().phase, "done");
});

test("공통 파일 점검(순수 함수): 폴더를 읽지 못하면 막지 않고 확인 못 했다고 알리며, 결과 파일이 아닌 줄은 보지 않는다", () => {
  const row = (name: string, folder: string, state: UploadRow["state"] = "save", index = 0): UploadRow => ({ index, name, size: 10, folder, state, reason: state === "save" ? "" : "사유", notes: [] });
  const rows = [row(PM[1], "원천/2026-1/PM"), row(WORD, "원천/2026-1/PM", "save", 1), row("보고서.pdf", "", "rejected", 2)];
  assert.deepEqual(commonCheckFolders(rows), ["원천/2026-1"]);
  assert.deepEqual(commonCheckFolders([row(WORD, "원천/2026-1/PM"), row(CRITERIA, "원천/2026-1"), row(PM[1], "", "blocked")]), []);

  const unknown = checkCommonFiles(rows, new Map([["원천/2026-1", null]]));
  assert.deepEqual(unknown.blockers, []);
  assert.deepEqual(unknown.common[0].items.map(item => item.status), ["unknown", "unknown"]);
  assert.match(unknown.common[0].items[0].message, /읽지 못해 있는지 확인하지 못했습니다/);

  const found = checkCommonFiles(rows, new Map([["원천/2026-1", [CRITERIA.normalize("NFD"), CORE]]]));
  assert.deepEqual(found.blockers, []);
  assert.deepEqual(found.common[0].items.map(item => item.status), ["existing", "existing"]);

  const rejected = checkCommonFiles([...rows, row(CRITERIA, "", "rejected", 3)], new Map([["원천/2026-1", [CORE]]]));
  assert.equal(rejected.blockers.length, 1);
  assert.match(rejected.blockers[0], /선택한 「.*기준 정보 통합파일.xlsx」은 올리지 않습니다\. 사유/);
});

// ───────── 원천 폴더 정리 화면 ─────────

function sorter(options: Partial<SortScreenOptions> = {}, latencyMs = 0) {
  const t = setup(latencyMs);
  const timers = fakeTimers();
  const moved: SortReport[] = [];
  const screen = createSortScreen({ store: t.store, now: t.now, timers: timers.timers, onMoved: report => { moved.push(report); }, ...options });
  return { ...t, timers, moved, screen };
}

test("정리: 화면을 열면 목록을 읽고 자동 정리가 회차 · 분야 폴더로 옮긴다", async () => {
  const t = sorter();
  for (const name of [...PM, WORD, HR]) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.screen.start();
  await idle();
  const state = t.screen.getState();
  assert.equal(state.started, true);
  assert.equal(state.busy, false);
  assert.match(state.result!.summary, /5개를 회차 · 분야 폴더로 옮겼습니다/);
  assert.deepEqual(state.result!.rows.map(row => row.label), Array(5).fill("옮김"));
  assert.equal(state.result!.attention, 0);
  assert.equal(state.preview!.rows.length, 0);
  assert.equal(t.moved.length, 1);
  assert.deepEqual(t.memory.paths().sort(), [...PM.map(name => `원천/2026-1/PM/${name}`), `원천/2026-1/PM/${WORD}`, `원천/2026-1/${HR}`].sort());
  t.screen.stop();
});

test("정리: 방금 올라온 파일은 기다렸다가 다음 반복에서 옮기고, 기다리는 동안 이전 결과를 지우지 않는다", async () => {
  const t = sorter();
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += 5_000;
  t.screen.start();
  await idle();
  let state = t.screen.getState();
  assert.equal(state.result, null, "자동 반복의 「미룸」은 결과로 덮지 않는다");
  assert.equal(state.preview!.rows.length, 3);
  assert.equal(state.preview!.settleMs, SORT_QUIET_MS - 5_000);
  assert.equal(state.preview!.moves, 3);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0);

  t.clock.at += 26_000;
  t.timers.tick();
  await idle();
  state = t.screen.getState();
  assert.match(state.result!.summary, /3개를 회차/);
  assert.equal(state.preview!.rows.length, 0);
  t.screen.stop();
});

test("정리: 「지금 정리」는 확인을 거쳐야 옮기고, 취소하면 아무것도 건드리지 않는다", async () => {
  const t = sorter({ auto: false });
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += 5_000;
  t.screen.start();
  await idle();
  assert.equal(t.screen.getState().result, null, "자동이 꺼져 있으면 시작해도 옮기지 않는다");

  await t.screen.request();
  let state = t.screen.getState();
  assert.equal(state.confirm!.moves, 3);
  assert.equal(state.confirm!.waits, 0);
  assert.equal(state.confirm!.settleMs, SORT_QUIET_MS - 5_000, "방금 올라온 파일이 있다는 경고에 쓴다");
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0, "확인 전에는 옮기지 않는다");

  t.screen.dismiss();
  assert.equal(t.screen.getState().confirm, null);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0);

  await t.screen.request();
  await t.screen.confirm();
  state = t.screen.getState();
  assert.equal(state.confirm, null);
  assert.equal(state.result!.rows.length, 3);
  assert.deepEqual(state.result!.rows.map(row => row.outcome), ["moved", "moved", "moved"]);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/PM/")).length, 3);
  t.screen.stop();
});

test("정리: 옮길 것이 없으면 확인 창 없이 이유만 알린다(회차를 모르는 Word는 그대로 둔다)", async () => {
  const t = sorter({ auto: false });
  t.seed(`원천/${WORD}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.screen.start();
  await idle();
  await t.screen.request();
  const state = t.screen.getState();
  assert.equal(state.confirm, null);
  assert.match(state.result!.summary, /회차를 정할 수 없는 파일 1개/);
  assert.equal(state.preview!.rows[0].action, "wait");
  assert.deepEqual(t.memory.paths(), [`원천/${WORD}`]);
  t.screen.stop();
});

test("정리: 같은 이름이 도착 폴더에 있으면 덮어쓰지 않고 거부하며, 두 파일 모두 그대로 두고 안내한다", async () => {
  const t = sorter({ auto: false });
  t.seed(`원천/2026-1/PM/${PM[1]}`, "옛 파일");
  t.seed(`원천/${PM[0]}`);
  t.seed(`원천/${PM[1]}`, "새 파일");
  t.clock.at += SORT_QUIET_MS + 1;
  const before = t.snapshot();
  t.screen.start();
  await idle();
  await t.screen.request();
  await t.screen.confirm();
  const state = t.screen.getState();
  const refused = state.result!.rows.find(row => row.outcome === "refused")!;
  assert.equal(refused.name, PM[1]);
  assert.equal(refused.label, "거부(같은 이름)");
  assert.match(refused.text, /같은 이름의 파일이 이미 있어 옮기지 않았습니다/);
  assert.ok(state.result!.attention >= 1);
  assert.match(state.result!.notices.join(" "), /덮어쓰거나 지우지 않습니다/);
  assert.equal(t.snapshot().get(`원천/2026-1/PM/${PM[1]}`), "옛 파일");
  assert.equal(t.snapshot().get(`원천/${PM[1]}`), "새 파일");
  assert.equal(t.snapshot().size, before.size, "파일이 늘거나 줄지 않았다");
  t.screen.stop();
});

test("정리: 옮기다 연결이 끊기면 파일은 그대로 두고 안내하며, 다시 시도하면 이어서 옮긴다", async () => {
  const t = sorter({ auto: false, concurrency: 1 });
  for (const name of [...PM, WORD, HR]) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.memory.failNext("move", 3);
  t.screen.start();
  await idle();
  await t.screen.request();
  await t.screen.confirm();
  let state = t.screen.getState();
  assert.match(state.result!.notices.join(" "), /연결 문제로 정리를 중간에 멈췄습니다/);
  assert.match(state.result!.notices.join(" "), /「지금 정리」로 다시 시도/);
  assert.ok(state.result!.attention >= 3);
  assert.equal(t.memory.paths().length, 5, "어떤 파일도 사라지지 않았다");
  const failed = state.result!.rows.filter(row => row.outcome === "failed");
  assert.ok(failed.length >= 3);
  assert.match(failed[0].text, /파일은 원래 자리에 그대로 있습니다/);

  await t.screen.retry();
  state = t.screen.getState();
  assert.equal(state.error, null);
  assert.equal(t.memory.paths().filter(path => !path.startsWith("원천/2026-1/")).length, 0, "남은 파일을 모두 옮겼다");
  assert.equal(t.memory.paths().length, 5);
  t.screen.stop();
});

test("정리: 원천 폴더를 읽지 못하면 오류 안내를 보이고 파일은 건드리지 않으며, 다시 시도하면 정리한다", async () => {
  const t = sorter();
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.memory.failNext("list", 2, "원천");
  t.screen.start();
  await idle();
  let state = t.screen.getState();
  assert.match(state.error!, /원천 폴더를 읽지 못해 정리하지 못했습니다/);
  assert.match(state.error!, /1분 뒤 자동으로도 다시 시도/);
  assert.match(state.previewError!, /새로 고침/);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0);

  await t.screen.retry();
  await idle();
  state = t.screen.getState();
  assert.equal(state.error, null);
  assert.equal(state.previewError, null);
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/PM/")).length, 3);
  t.screen.stop();
});

test("정리: 자동 정리를 끄면 반복이 돌아도 옮기지 않고, 켜면 바로 한 번 돈다", async () => {
  const t = sorter({ auto: false });
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.screen.start();
  await idle();
  t.timers.tick();
  await idle();
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0);
  t.screen.setAuto(true);
  await idle();
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/PM/")).length, 3);
  assert.equal(t.screen.getState().auto, true);
  t.screen.stop();
});

test("정리: 확인 창이 열려 있는 동안에는 자동 반복이 파일을 옮기지 않는다", async () => {
  const t = sorter();
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += 5_000;
  t.screen.start();
  await idle();
  await t.screen.request();
  assert.ok(t.screen.getState().confirm);
  t.clock.at += 31_000;
  t.timers.tick();
  await idle();
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/")).length, 0, "확인하는 동안 목록이 바뀌지 않는다");
  t.screen.dismiss();
  t.timers.tick();
  await idle();
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/PM/")).length, 3);
  t.screen.stop();
});

test("정리: 화면을 닫았다 다시 열어도(StrictMode) 반복이 되살아나고, 닫힌 뒤에는 돌지 않는다", async () => {
  const t = sorter();
  for (const name of PM) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.screen.start();
  t.screen.stop();
  assert.equal(t.screen.getState().started, false);
  assert.equal(t.timers.active, 0);
  t.screen.start();
  t.screen.start();
  assert.equal(t.timers.active, 1, "두 번 불러도 반복은 하나");
  await idle();
  assert.equal(t.memory.paths().filter(path => path.startsWith("원천/2026-1/PM/")).length, 3);
  t.screen.stop();
  t.seed(`원천/${HR}`);
  t.clock.at += SORT_QUIET_MS + 1;
  t.timers.tick();
  await idle();
  assert.ok(t.memory.paths().includes(`원천/${HR}`), "닫힌 뒤에는 옮기지 않는다");
});

test("정리: 두 화면(탭)이 같은 저장소를 동시에 정리해도 파일이 사라지거나 늘지 않는다", async () => {
  const t = setup(1);
  const a = createSortScreen({ store: t.store, now: t.now, timers: fakeTimers().timers });
  const b = createSortScreen({ store: t.store, now: t.now, timers: fakeTimers().timers });
  for (const name of [...PM, WORD, HR]) t.seed(`원천/${name}`);
  t.clock.at += SORT_QUIET_MS + 1;
  a.start();
  b.start();
  await until(() => !a.getState().busy && !b.getState().busy && a.getState().preview !== null && b.getState().preview !== null, "두 탭의 정리");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(t.memory.paths().sort(), [...PM.map(name => `원천/2026-1/PM/${name}`), `원천/2026-1/PM/${WORD}`, `원천/2026-1/${HR}`].sort());
  a.stop();
  b.stop();
});

test("업로드 뒤 정리: Word를 먼저 올리고 결과 파일을 나중에 올리면, 정리가 Word를 그 회차 폴더로 옮긴다", async () => {
  const t = sorter();
  const upload = createUploadScreen({ store: t.store, now: t.now, onUploaded: (_report, info) => t.screen.afterUpload(info.rootCount) });
  t.screen.start();
  await idle();

  await upload.add([src(WORD)]);
  await upload.start();
  assert.deepEqual(t.memory.paths(), [`원천/${WORD}`]);
  assert.equal(t.screen.getState().preview!.waits, 1, "업로드가 끝나면 정리 목록이 새로 읽힌다");

  await upload.add([...PM, CRITERIA, CORE].map(name => src(name)));
  await upload.start();
  t.clock.at += SORT_QUIET_MS + 1;
  t.timers.tick();
  await idle();
  assert.deepEqual(t.memory.paths().sort(), [
    ...[...PM, WORD].map(name => `원천/2026-1/PM/${name}`),
    ...[CRITERIA, CORE].map(name => `원천/2026-1/${name}`),
  ].sort());
  assert.match(t.screen.getState().result!.summary, /1개를 회차 · 분야 폴더로 옮겼습니다/);
  assert.equal(t.moved.length, 1);
  t.screen.stop();
});

test("정리 결과 문구: 수정 시각이 바뀐 경우와 기다리는 경우를 구별해 알린다", () => {
  const base: SortReport = { items: [], moved: 0, waiting: 0, refused: 0, failed: 0, deferredMs: null, stopped: false, mtimeChanged: 0 };
  const at = new Date(T0);
  const changed = describeSortResult({ ...base, moved: 2, mtimeChanged: 2, items: [{ name: "a", outcome: "moved", to: "2026-1/PM", reason: "", mtimeKept: false }, { name: "b", outcome: "moved", to: "2026-1/PM", reason: "", mtimeKept: true }] }, true, at);
  assert.match(changed.notices.join(" "), /수정 시각이 바뀐 파일이 2개/);
  assert.equal(changed.attention, 0);
  assert.equal(changed.rows[0].mtimeKept, false);
  const deferred = describeSortResult({ ...base, deferredMs: 12_300 }, true, at);
  assert.match(deferred.summary, /13초 뒤에 정리/);
  assert.match(deferred.notices[0], /모두 도착하길 기다리는 중/);
  assert.equal(describeSortResult(base, true, at).summary, "정리할 파일이 없습니다.");
  const waiting = describeSortResult({ ...base, waiting: 1, items: [{ name: WORD, outcome: "waiting", to: "", reason: "회차를 아직 모릅니다.", mtimeKept: null }] }, true, at);
  assert.match(waiting.rows[0].text, /결과 파일\(Monito\)이 올라오면/);
  assert.equal(waiting.attention, 0);
});

test("화면 상태 저장소: 바꿀 때만 새 객체를 주고 구독을 해제할 수 있다", async () => {
  const t = setup();
  const screen = createUploadScreen({ store: t.store, now: t.now });
  const first = screen.getState();
  let calls = 0;
  const off = screen.subscribe(() => { calls += 1; });
  await screen.add([src(PM[0])]);
  assert.notEqual(screen.getState(), first);
  assert.ok(calls >= 2, "확인 중 · 확인 끝 두 번 이상 알린다");
  const before = calls;
  off();
  screen.clear();
  assert.equal(calls, before);
  const state: UploadScreenState = screen.getState();
  assert.equal(state.phase, "idle");
});
