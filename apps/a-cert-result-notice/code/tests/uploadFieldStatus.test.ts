// ① 자료 올리기 회차 카드의 분야 선택 · 「최근 처리」 상태 · 읽기 늦어짐 시험 (CDX 실데이터 smoke 결함 a~d).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boardRow } from "../src/domain/statusBoard.ts";
import { SLOW_READ_MS, START_MANY, fieldRunOf, latestInputAt, loadEach, needsReupload, needsSnapshot, readNotice, selectedKeys, type FieldRun } from "../src/screens/upload/fieldStatus.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import { screenSource } from "./appSource.mjs";

const KEY = "2026-2-SW(BA)-온라인";
const batch = (extra: Partial<BatchRound> = {}): BatchRound => ({ id: KEY, year: 2026, round: 2, examDate: "", status: "Review", totalCandidates: 0, activeRunId: "", pendingRunId: "", ...extra });
const person = (id: string, aiStatus: "초안" | "검수완료" = "초안") => ({ id, aiStatus }) as unknown as CandidateRecord;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (status: string, extra: Record<string, unknown> = {}): any => ({ runId: "R1", status, error: "", manifest: [], step: 0, createdAt: "", ...extra });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snap = (extra: Record<string, unknown> = {}): any => ({ batch: batch({ activeRunId: "R1" }), run: run("AwaitingReview"), candidates: [person("a")], logs: [], diagnosticVersions: {}, ...extra });
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("최근 처리: 실행 흔적이 없으면 읽지 않고 「처리 전」으로 두고 처음부터 체크한다", () => {
  assert.equal(needsSnapshot(undefined, undefined), false);
  assert.equal(needsSnapshot(batch(), undefined), false, "회차 행만 있고 실행이 없으면 결과를 읽지 않는다(SharePoint 읽기 줄이기)");
  assert.equal(needsSnapshot(batch({ pendingRunId: "R9" }), undefined), true);
  assert.equal(needsSnapshot(undefined, "review"), true, "앱 목록이 낡아도 살아 있는 실행이 있으면 읽는다");
  for (const run of [fieldRunOf({ key: KEY, label: "SW(BA)" }), fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch() })]) {
    assert.equal(run.kind, "new");
    assert.equal(run.badge, "처리 전");
    assert.equal(run.preselect, true);
    assert.equal(run.locked, false);
  }
});

test("결함 b: 처리 현황에서 「처리 실패」인 분야는 ①에서도 처리 실패로 보이고 처음엔 체크하지 않는다(직접 체크하면 다시 시작 가능)", () => {
  const failedSnap = snap({ batch: batch({ status: "Failed", pendingRunId: "R2" }), run: run("Failed", { runId: "R2", error: "UNMATCHED_EMPLOYEE_EMAIL" }) });
  const failed = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ status: "Failed", pendingRunId: "R2" }), snap: failedSnap });
  assert.equal(failed.kind, "failed");
  assert.equal(failed.badge, "처리 실패");
  assert.equal(failed.preselect, false);
  assert.equal(failed.locked, false, "사용자가 직접 체크하면 다시 시작할 수 있다");
  const status = boardRow({ key: KEY, label: "SW(BA)", status: "Failed" }, failedSnap, undefined, "");
  assert.equal(failed.badge, status.badge, "② 처리 현황과 같은 배지");

  // ② 자동 통과 집계 수정(1ebce90): 남은 검수가 없어도 회차 확정 전이면 「회차 확정 전」, 확정 뒤에야 「회차 확정됨」
  const doneSnap = snap({ candidates: [person("a", "검수완료")] });
  const done = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ activeRunId: "R1" }), snap: doneSnap });
  assert.equal(done.kind, "done");
  assert.equal(done.badge, "회차 확정 전");
  assert.equal(done.badge, boardRow({ key: KEY, label: "SW(BA)", status: "Review" }, doneSnap, undefined, "").badge, "② 처리 현황과 같은 배지");
  assert.equal(done.preselect, false);
  const confirmedSnap = snap({ batch: batch({ activeRunId: "R1", status: "Confirmed" }), candidates: [person("a", "검수완료")] });
  const confirmed = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ activeRunId: "R1", status: "Confirmed" }), snap: confirmedSnap });
  assert.equal(confirmed.kind, "done");
  assert.equal(confirmed.badge, "회차 확정됨");
  assert.equal(confirmed.preselect, false);

  const busy = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ status: "Processing", pendingRunId: "R3" }), active: "processing", snap: snap({ run: run("Running", { runId: "R3" }) }) });
  assert.equal(busy.kind, "busy");
  assert.equal(busy.locked, true, "처리 중인 분야는 체크할 수 없다");
});

test("결함 c: 옛 실행의 결과를 읽지 못하면 ①도 ②처럼 「읽지 못함」이고, 아직 못 읽었으면 「읽는 중」이다", () => {
  const reason = "normalized.json을 찾지 못했습니다(404)";
  const pm = fieldRunOf({ key: "2026-1-PM", label: "PM", batch: batch({ id: "2026-1-PM", activeRunId: "R0" }), active: "review", failure: reason });
  const status = boardRow({ key: "2026-1-PM", label: "PM", status: "Review" }, undefined, reason, "");
  assert.equal(pm.kind, "unreadable");
  assert.equal(pm.badge, "읽지 못함");
  assert.equal(pm.badge, status.badge);
  assert.equal(pm.detail, status.detail);
  assert.notEqual(pm.badge, "처리 끝 · 검수 대기", "실행 목록만 보고 「처리 끝」이라 하지 않는다");
  const waiting = fieldRunOf({ key: "2026-1-PM", label: "PM", batch: batch({ id: "2026-1-PM", activeRunId: "R0" }), active: "review" });
  assert.equal(waiting.kind, "loading");
  assert.equal(waiting.badge, "읽는 중");
  assert.equal(waiting.preselect, false, "읽기 전에는 다시 처리할 분야로 체크하지 않는다");
});

test("결함 a: 체크한 분야만 시작한다 — 처음엔 아직 처리 안 한 분야만, 사용자가 고친 체크가 먼저, 처리 중은 빠진다", () => {
  const NEW = fieldRunOf({ key: "x", label: "x" });
  const runs: Record<string, FieldRun> = {
    a: NEW, b: NEW,
    c: { ...NEW, kind: "failed", badge: "처리 실패", preselect: false },
    d: { ...NEW, kind: "busy", badge: "처리 중", preselect: false, locked: true },
  };
  assert.deepEqual(selectedKeys(["a", "b", "c", "d"], runs, {}), ["a", "b"]);
  assert.deepEqual(selectedKeys(["a", "b", "c", "d"], runs, { b: false, c: true, d: true }), ["a", "c"], "실패 분야는 직접 체크하면 들어가고, 처리 중은 체크해도 빠진다");
  assert.deepEqual(selectedKeys(["a"], {}, {}), [], "상태를 모르는 분야는 처음에 체크하지 않는다");
  assert.equal(START_MANY, 5);
});

test("결함 d: 읽기가 오래 걸리면 「늦어짐」, 실패하면 오류, 처음 읽는 동안은 「읽는 중」", () => {
  assert.equal(SLOW_READ_MS, 60_000);
  assert.equal(readNotice({ loading: true, slow: false, error: "", hasReading: false }), "reading");
  assert.equal(readNotice({ loading: true, slow: true, error: "", hasReading: false }), "slow");
  assert.equal(readNotice({ loading: false, slow: true, error: "", hasReading: true }), "slow", "자동으로 다시 읽기가 늦어져도 알린다");
  assert.equal(readNotice({ loading: false, slow: false, error: "429 Too Many Requests", hasReading: false }), "error");
  assert.equal(readNotice({ loading: true, slow: false, error: "", hasReading: true }), null, "이미 보이는 카드가 있으면 조용히 다시 읽는다");
});

test("가벼운 읽기(BoardView): 전체 조회와 같은 배지, 검수 숫자를 아직 못 센 분야는 「처리 끝」(J94)", () => {
  const b = batch({ activeRunId: "R1" });
  const viaSnap = fieldRunOf({ key: KEY, label: "SW(BA)", batch: b, snap: snap() });
  const viaView = fieldRunOf({ key: KEY, label: "SW(BA)", batch: b, snap: { batch: b, run: run("AwaitingReview"), logs: [], people: 1, tally: { total: 1, auto: 0, confirmed: 0, left: 1, unsaved: 0 } } });
  assert.deepEqual(viaView, viaSnap, "숫자를 알면 전체 조회와 같다");
  const counting = fieldRunOf({ key: KEY, label: "SW(BA)", batch: b, snap: { batch: b, run: run("AwaitingReview"), logs: [], people: 3, tally: null } });
  assert.equal(counting.kind, "done");
  assert.equal(counting.badge, "처리 끝");
  assert.match(counting.detail, /처리 현황/);
  assert.equal(counting.preselect, false, "끝난 분야는 처음에 체크하지 않는다");
  const busy = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ status: "Processing", pendingRunId: "R3" }), active: "processing", snap: { batch: batch({ status: "Processing", pendingRunId: "R3" }), run: run("Running", { runId: "R3" }), logs: [], people: 0, tally: null } });
  assert.equal(busy.kind, "busy");
});

test("회차 카드: 분야 상태는 묶음(연도-차수)마다 한 번 읽고, 묶음 읽기가 실패하면 그 묶음 분야 모두 「읽지 못함」(J94)", () => {
  const card = read("../src/screens/upload/RoundCards.tsx");
  assert.match(card, /byRound\.set\(round, \[\.\.\.byRound\.get\(round\) \?\? \[\], key\]\)/, "분야 키를 묶음별로 모은다");
  assert.match(card, /loadEach\(\[\.\.\.byRound\.keys\(\)\], round => load\(round, byRound\.get\(round\)!\)/, "묶음마다 한 번 읽는다");
  assert.match(card, /settle\(byRound\.get\(round\)!, \{\}, Object\.fromEntries\(byRound\.get\(round\)!\.map\(key => \[key, message\]\)\)\)/);
  assert.match(card, /const STATUS_READ_CONCURRENCY = 2;/);
});

test("분야 결과는 한 번에 4개까지만 읽고, 하나가 실패해도 나머지는 읽는다", async () => {
  let running = 0;
  let peak = 0;
  const loaded: string[] = [];
  const failed: string[] = [];
  const keys = Array.from({ length: 21 }, (_, i) => `k${i}`);
  await loadEach(keys, async key => {
    running++; peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 1));
    running--;
    if (key === "k3") throw new Error("404");
    return key;
  }, 4, key => loaded.push(key), (key, message) => failed.push(`${key}:${message}`));
  assert.equal(peak, 4);
  assert.equal(loaded.length, 20);
  assert.deepEqual(failed, ["k3:404"]);
});

test("화면 구조: 분야마다 체크 칸, 「선택한 N개 분야 처리 시작」, 체크한 분야만 시작, ②와 같은 판단(statusBoard) · 같은 읽기(loadSnapshot)", () => {
  const cards = read("../src/screens/upload/RoundCards.tsx");
  const status = read("../src/screens/upload/fieldStatus.ts");
  assert.match(cards, /type="checkbox"/);
  assert.match(cards, /선택한 \$\{selected\.length\}개 분야 처리 시작/);
  assert.match(cards, /starter\.start\(round, table, selected\)/, "체크한 분야만 시작한다");
  assert.doesNotMatch(cards, /starter\.start\(round, table, ready\)/, "준비된 분야 전부를 한꺼번에 시작하지 않는다");
  assert.doesNotMatch(cards, /ACTIVE_RUN_LABEL/, "실행 목록만 보고 「처리 끝 · 검수 대기」라고 쓰지 않는다");
  assert.match(cards, /activeRunProblems\(keys, await processing\.activeRuns\(\), labelOf\)/, "시작 직전 다시 읽어 막는 보호는 그대로");
  assert.match(cards, /읽기가 늦어지고 있습니다/);
  assert.match(status, /import \{ boardRow, boardView, type BoardTone, type BoardView \} from "\.\.\/\.\.\/domain\/statusBoard\.ts"/, "② 처리 현황의 판단을 그대로 쓴다");
  const page = screenSource("UploadScreen");
  assert.match(page, /loadStatus=\{loadRoundStatus\} known=\{preview \? undefined : snaps\} knownFailures=\{preview \? undefined : groupFailures\}/, "②가 읽어 둔 값과 같은 판단을 쓴다");
  assert.match(page, /readRoundSummary\(roundKey, keys, \{ \.\.\.summaryReaders, needsTally \}\)/, "②와 같은 가벼운 묶음 읽기(결과 파일은 읽지 않음)");
  assert.doesNotMatch(page, /loadSnapshot/, "분야마다 전체 조회(8~10번 요청)를 하지 않는다(J94)");
  assert.match(screenSource("useAppModel"), /enabled: nav !== "status" && nav !== "dashboard" && nav !== "upload"/, "① 화면에서는 묶음 분야 전체 조회(useGroupSnapshots)를 하지 않는다");
  for (const source of [cards, status]) assert.doesNotMatch(source, /지문|fingerprint|Power Apps/i);
});

test("실제 회차가 0개라 위 회차 선택이 읽기 전용 샘플뿐이어도 ① 회차 카드의 처리 시작은 켜진다 (Contoso 2026-11-06)", () => {
  const page = screenSource("UploadScreen");
  const cards = page.slice(page.indexOf("<RoundCards"), page.indexOf("/>}", page.indexOf("<RoundCards")));
  assert.ok(cards.length > 0);
  assert.doesNotMatch(cards, /readOnlyReason/, "샘플을 이유로 시작 버튼을 끄지 않는다");
  assert.doesNotMatch(cards, /읽기 전용 샘플에서는 처리를 시작할 수 없습니다/);
  assert.match(cards, /loadStatus=\{loadRoundStatus\}/, "샘플이어도 실제 분야 상태를 읽는다");
  assert.match(cards, /onStarted=\{keys => \{ if \(keys\[0\]\) showProgressOf\(keys\[0\]\); \}\}/, "시작한 회차의 ② 처리 현황으로 넘어간다");
  const wiring = page.slice(page.indexOf("const processing"), page.indexOf("return <main"));
  assert.match(wiring, /catalogError \? undefined : \{/, "서버 조회 오류일 때만 시작 배선을 빼는 보호는 그대로");
  assert.doesNotMatch(wiring, /\bpreview\b/, "시작 배선은 지금 고른 회차(샘플 여부)와 상관없다");
  const cardsSource = read("../src/screens/upload/RoundCards.tsx");
  assert.match(cardsSource, /readOnlyReason = null/, "readOnlyReason을 주지 않으면 막지 않는다");
  assert.match(cardsSource, /readOnly=\{processing \? readOnlyReason : "지금은 처리를 시작할 수 없습니다\."\}/);
  // 다른 화면의 샘플 쓰기 막기는 그대로
  assert.match(page, /create=\{preview \|\| !!catalogError \? null : createFromIntake\}/);
  const model = screenSource("useAppModel");
  assert.match(model, /if \(preview \|\| !files\.length \|\| busy\) return;/);
  assert.match(model, /function showProgressOf\(key: string\) \{\n    const go = \(\) => \{ setNav\("status"\); scrollToProgress\(\); \};\n    if \(key !== batchId\) openBatch\(key, go\); else go\(\);/);
  assert.match(model, /const sameRound = !PREVIEW_BATCHES\.some\(b => b\.id === key\) && !preview/, "샘플에서 실제 회차로 넘어가면 샘플 값을 비운다");
});

test("실패 뒤 새 파일이 없으면 「다시 올리기 필요」: 파일 시각과 실행 시각을 비교하고, 모르면 보수적으로 다시 올리기", () => {
  const RAN = "2026-11-05T03:00:00Z";
  const failedSnap = snap({ batch: batch({ status: "Failed", pendingRunId: "R2" }), run: run("Failed", { runId: "R2", error: "UNMATCHED_EMPLOYEE_EMAIL", createdAt: RAN }) });
  const failed = fieldRunOf({ key: KEY, label: "SW(BA)", batch: batch({ status: "Failed", pendingRunId: "R2" }), snap: failedSnap });
  assert.equal(failed.ranAt, RAN);
  const cell = (uploadedAt: string | null, state = "도착") => ({ state, uploadedAt });
  // 실패 전에 올린 파일 그대로
  assert.equal(needsReupload(failed, latestInputAt([cell("2026-11-05T02:00:00Z"), cell("2026-11-05T01:00:00Z")])), true);
  // 실패 뒤 파일 하나라도(공통 인사 파일 포함) 새로 올라오면 다시 준비됨
  assert.equal(needsReupload(failed, latestInputAt([cell("2026-11-05T02:00:00Z"), cell("2026-11-05T04:00:00Z")])), false);
  // 도착하지 않은 칸은 따지지 않는다
  assert.equal(latestInputAt([cell("2026-11-05T02:00:00Z"), cell(null, "누락")]), "2026-11-05T02:00:00Z");
  // 파일 시각을 모르면 보수적으로 다시 올리기 필요
  assert.equal(latestInputAt([cell("2026-11-05T04:00:00Z"), cell(null)]), null);
  assert.equal(needsReupload(failed, null), true);
  // 실행 시각을 모르면 보수적으로 다시 올리기 필요
  assert.equal(needsReupload({ ...failed, ranAt: null }, "2026-11-06T00:00:00Z"), true);
  // 실패가 아닌 상태(처리 전 · 처리 끝 · 읽지 못함 등)는 바꾸지 않는다
  for (const kind of ["new", "done", "unreadable", "cancelled", "busy", "loading", "other"] as const) assert.equal(needsReupload({ kind, ranAt: null }, null), false, kind);
  assert.equal(needsReupload(undefined, null), false);
});

test("회차 카드: 다시 올릴 분야는 「준비됨」 · 머리글 준비 개수에서 빼고, 직접 체크해 다시 처리할 수는 있다", () => {
  const card = read("../src/screens/upload/RoundCards.tsx");
  assert.match(card, /실패한 자료 그대로 · 다시 올리기 필요/);
  assert.match(card, /title=\{`처리 실패 이유: \$\{run\?\.detail/);
  assert.match(card, /준비된 분야 \{fresh\.length\}개 · 다시 올릴 분야 \{stale\.size\}개/);
  assert.match(card, /const selected = selectedKeys\(ready, runs, picked\)/, "다시 올릴 분야도 체크 칸은 그대로 열어 둔다");
  assert.match(card, /on && !stale\.has\(key\)/, "「준비된 분야 모두 체크」는 다시 올릴 분야를 체크하지 않는다");
  assert.match(card, /실패한 자료를 고치지 않고 그대로 다시 처리합니다/);
});