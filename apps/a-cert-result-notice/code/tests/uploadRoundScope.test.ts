// J99 ① 자료 올리기: 회차 단위로 읽기(고객 담당자 11-19 「화면오픈 시 전체회차 데이터를 읽어서 … 429 … 회차 단위로 조회를 끊어서」).
// SharePoint 요청 수 비교는 tests/sharepoint.test.mjs의 「J99 요청 수」 시험에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { focusRound, initialRound, roundsToPoll, uploadedRounds } from "../src/screens/upload/roundScope.ts";
import { fixedInboxSource, readInboxIndex, readInboxRound, type InboxRound, type InboxSource } from "../src/domain/intakeInbox.ts";
import { screenSource } from "./appSource.mjs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const round = (key: string): InboxRound => ({ key, files: [], fieldFolders: [] });

test("자동으로 다시 읽는 회차는 펼친 회차와 이 탭이 처리를 시작하는 회차뿐이고, 목록에 없는 회차는 읽지 않는다", () => {
  const listed = ["2026-3", "2026-2", "2026-1"];
  assert.deepEqual(roundsToPoll(listed, null, null), [], "아무 회차도 펼치지 않았으면 회차 안은 읽지 않는다");
  assert.deepEqual(roundsToPoll(listed, "2026-2", null), ["2026-2"]);
  assert.deepEqual(roundsToPoll(listed, "2026-2", "2026-1"), ["2026-2", "2026-1"], "다른 회차를 펼쳐도 처리 시작 중인 회차의 진행은 계속 읽는다");
  assert.deepEqual(roundsToPoll(listed, "2026-1", "2026-1"), ["2026-1"]);
  assert.deepEqual(roundsToPoll(listed, "2025-5", "2024-1"), [], "사라진 회차");
});

test("화면을 열 때는 아무 회차도 펼치지 않고, 이 탭에서 펼쳤던 회차가 아직 있으면 그 회차만 펼친다", () => {
  assert.equal(initialRound(["2026-2", "2026-1"], null), null);
  assert.equal(initialRound(["2026-2", "2026-1"], "2026-1"), "2026-1");
  assert.equal(initialRound(["2026-2"], "2026-1"), null, "지운 회차는 펼치지 않는다");
});

test("올린 뒤에는 방금 올린 회차 가운데 가장 최근 회차를 펼치고, 회차를 모르는 파일 · 실패한 파일은 따지지 않는다", () => {
  const items = [
    { folder: "원천/2026-1/PM", outcome: "written" },
    { folder: "원천/2026-2", outcome: "reused" },
    { folder: "원천/2026-3/QA", outcome: "failed" },
    { folder: "원천/2026-4/QA", outcome: "refused" },
    { folder: "원천", outcome: "written" },
    { folder: "원천/_미분류", outcome: "written" },
    { folder: "결과지/2026-5", outcome: "written" },
  ];
  assert.deepEqual(uploadedRounds(items), ["2026-2", "2026-1"]);
  assert.equal(focusRound(uploadedRounds(items), "2025-1"), "2026-2");
  assert.equal(focusRound([], "2025-1"), "2025-1", "정리만 했으면 펼친 회차를 그대로 둔다");
  assert.equal(focusRound(undefined, null), null);
});

test("회차 이름 · 회차 하나 읽기: 입구가 가벼운 읽기를 알면 그것만 쓰고, 모르면 예전 read()로 대신한다", async () => {
  const rounds = [round("2026-2"), round("2026-1")];
  let reads = 0, lists = 0;
  const picks: string[] = [];
  const light: InboxSource = { ...fixedInboxSource(rounds), read: async () => { reads++; throw new Error("모든 회차를 읽으면 안 된다"); },
    listRounds: async () => { lists++; return { roundKeys: ["2026-2", "2026-1"], ignoredFolders: [], folderMissing: false }; },
    readRound: async key => { picks.push(key); return rounds.find(item => item.key === key) ?? null; } };
  assert.deepEqual((await readInboxIndex(light)).roundKeys, ["2026-2", "2026-1"]);
  assert.equal((await readInboxRound(light, "2026-1"))?.key, "2026-1");
  assert.equal(await readInboxRound(light, "2025-1"), null);
  assert.deepEqual([reads, lists, picks], [0, 1, ["2026-1", "2025-1"]]);

  const old: InboxSource = { id: "offline-list", label: "예전 입구", location: "-",
    read: async () => { reads++; return { rounds, ignoredFolders: ["업로드함"], folderMissing: false, unsorted: [{ name: "a.xlsx", place: "waiting", modified: null }] }; } };
  assert.deepEqual(await readInboxIndex(old), { roundKeys: ["2026-2", "2026-1"], ignoredFolders: ["업로드함"], folderMissing: false, unsorted: [{ name: "a.xlsx", place: "waiting", modified: null }] });
  assert.equal((await readInboxRound(old, "2026-1"))?.key, "2026-1");
  assert.equal(await readInboxRound(old, "2025-1"), null);
  assert.equal(reads, 3);

  const fixed = fixedInboxSource(rounds, undefined, undefined, ["Forms"]);
  assert.deepEqual(await readInboxIndex(fixed), { roundKeys: ["2026-2", "2026-1"], ignoredFolders: ["Forms"], folderMissing: false });
  assert.equal(await readInboxRound(fixed, "2026-2"), rounds[0]);
});

test("회차 카드: 열 때 회차 이름만 읽고 고른 회차만 읽으며, 자동 다시 읽기도 회차 이름 + 고른 회차뿐이다(J94 약속은 그대로)", () => {
  const cards = read("../src/screens/upload/RoundCards.tsx");
  assert.doesNotMatch(cards, /source\.read\(\)/, "모든 회차를 한꺼번에 읽지 않는다");
  assert.match(cards, /await readInboxIndex\(source\)/);
  assert.match(cards, /for \(const key of keys\) fresh\[key\] = await readInboxRound\(source, key\);/, "고른 회차만 하나씩 읽는다");
  assert.match(cards, /\.\.\.roundsToPoll\(names, openRef\.current, busyRef\.current\)/, "읽는 회차 = 펼친 회차 + 처리 시작 중인 회차(+ 방금 끝난 회차)");
  assert.match(cards, /const shownKeys = roundsToPoll\(listed, openKey, starter\.busyRound\);/, "분야 상태도 보이는 회차만");
  assert.match(cards, /if \(reader && keys\.length\) void reader\(\)/, "읽을 회차가 없으면 실행 목록도 읽지 않는다");
  // J94: 자동 다시 읽기는 탭이 보일 때만 · 429 멈춤을 따르고, 「다시 읽기」 · 「마지막 확인」은 그대로
  assert.match(cards, /useEffect\(\(\) => gatedInterval\(\(\) => void read\("quiet", \{ index: true \}\), REFRESH_SECONDS \* 1000, screenGate\), \[source\]\);/);
  assert.doesNotMatch(cards, /setInterval/);
  assert.match(cards, /<RefreshStatus at=\{readAt\}/);
  assert.match(cards, /const again = \(\) => void read\("manual", \{ index: true \}\);/);
  // 처리 시작이 끝나면 그 회차만 다시 읽고, 올린 뒤에는 올린 회차를 펼친다
  assert.match(cards, /if \(done && !starter\.busyRound\) void read\("shown", \{ index: false, also: \[done\] \}\);/);
  assert.match(cards, /open\(focusRound\(focus\.rounds, openRef\.current\)\)/);
  assert.match(cards, /role="group" aria-label="회차 고르기"/);
  assert.match(cards, /aria-pressed=\{key === openKey\} onClick=\{\(\) => pick\(key\)\}/);
  assert.match(cards, /볼 회차를 고르세요/);
  // 처리 시작 중인 회차는 다른 회차를 골라도 카드가 남아 진행이 보인다
  assert.match(cards, /\{shownKeys\.map\(key => loaded\[key\] === null/);
});

test("화면 배선: 올린 회차를 회차 카드에 넘기고, 「고급」 도착 현황은 열었거나 자동 처리가 켜졌을 때만 읽는다", () => {
  const page = screenSource("UploadScreen");
  assert.match(page, /onChanged=\{rounds => \{ if \(rounds\?\.length\) setFocus\(\{ rounds \}\); reloadInbox\(\); \}\}/);
  assert.match(page, /reloadSignal=\{inboxTick\} focus=\{focus\}/);
  assert.match(page, /onToggle=\{event => \{ if \(event\.currentTarget\.open\) setAdvancedUsed\(true\); \}\}/);
  const drop = read("../src/screens/upload/UploadDrop.tsx");
  assert.match(drop, /await sort\.afterUpload\(rootCount\); changed\.current\?\.\(uploadedRounds\(report\.items\)\);/, "정리가 끝난 뒤 올린 회차를 알린다");
  const table = read("../src/components/IntakeInboxTable.tsx");
  assert.doesNotMatch(table, /source\.read\(\)/, "도착 현황도 모든 회차를 읽지 않는다");
  assert.match(table, /const \[index\] = await Promise\.all\(\[readInboxIndex\(source\), loadActive\(\)\]\);/);
  assert.match(table, /const next = key \? await readInboxRound\(source, key\) : null;/, "고른 회차(없으면 최근 회차) 하나만 읽는다");
  const model = screenSource("useAppModel");
  assert.match(model, /listRounds: listInboxRounds, readRound: loadInboxRound/);
  assert.match(read("../src/domain/sortScreen.ts"), /readInbox\(port, \{ onlyIfFiles: true \}\)/, "정리 화면도 정리할 파일이 없으면 회차 폴더를 열지 않는다");
});
