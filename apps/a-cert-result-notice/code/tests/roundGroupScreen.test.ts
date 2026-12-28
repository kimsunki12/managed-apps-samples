import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const app = appSource();
const slice = (from: string, to: string) => {
  const start = app.indexOf(from);
  assert.ok(start >= 0, `${from} 없음`);
  const end = app.indexOf(to, start);
  assert.ok(end > start, `${to} 없음`);
  return app.slice(start, end);
};

test("화면 연결: 회차 목록은 연 · 차수 묶음 한 줄씩이고, 사람 행은 rowKey로 구분한다", () => {
  assert.match(app, /groups\.map\(g => <option key=\{g\.roundKey\} value=\{g\.roundKey\}>\{roundOptionLabel\(g\)\}<\/option>\)/);
  assert.match(app, /pageItems\.map\(c => <button key=\{rowKeyOf\(c\)\}/);
  assert.match(app, /const candidates = useMemo\(\(\) => baseCandidates\.map\(c => drafts\[rowKeyOf\(c\)\] \?\? c\)/);
});

test("쓰기 분기: 저장은 자기 분야 회차로만 가고(viaOwner), 다른 분야 행이 섞이면 저장 전에 막는다(assertOwnedBy)", () => {
  const saveOne = slice("function saveOne", "async function persistReview");
  assert.match(saveOne, /viaOwner\(candidate, \(owner, plain\)/);
  assert.match(saveOne, /saveReview\(/);
  const persist = app.slice(app.indexOf("async function persistReview"));
  assert.ok(persist.indexOf("assertOwnedBy(targets, key)") < persist.indexOf("saveOne("), "저장 호출 전에 분야 확인");
  assert.match(app, /const draftsOfActive = Object\.fromEntries\(activePeople\.filter/);
  assert.match(app, /planBulkPdf\(activePeople, draftsOfActive/);
});

test("결과지 · PDF · 메일 원문에는 owner 값을 뗀 응시자(plainOf)만 넘긴다", () => {
  assert.match(app, /const selectedPlain = selected \? plainOf\(selected\) : null/);
  assert.match(app, /reportSourceText\(activeBatch, selectedPlain, currentRunId/);
  assert.match(app, /reportInputFromCandidate\(selectedPlain, selectedBatch \?\? activeBatch\)/);
  assert.match(app, /<NoticeListPanel key=\{batchId\} batch=\{activeBatch\} candidates=\{activePlain\}/);
  assert.doesNotMatch(app, /reportInputFromCandidate\(selected,/);
});

test("활성 분야 전환: 미저장 편집이 있으면 확인을 받고, 저장 중에는 막는다", () => {
  const modal = slice("{focusAsk && <ConfirmDialog", "</ConfirmDialog>}");
  assert.match(modal, /cancelLabel="계속 편집"/);
  assert.match(modal, /confirmLabel="폐기하고 이동"/);
  assert.match(app, /planFocusSwitch\(\{ activeKey: batchId, targetKey: target, draftCount: Object\.keys\(drafts\)\.length, busy \}\)/);
  assert.match(app, /if \(plan === "confirm" && target\) \{ setFocusAsk\(/);
});

test("확정 뒤 분야 유지: 선택은 pickSelected로 같은 분야 안에서만 옮기고, 분야 전환은 안내를 지우지 않는다 (검토 C#1·#15)", () => {
  assert.match(app, /const picked = pickSelected\(shown, selectedId, batchId, selectedAt\.current\)/);
  assert.doesNotMatch(app, /\?\? shown\[0\] \?\? null/);
  // 선택을 따라 분야를 바꾸던 effect(확정 뒤 다른 분야로 넘어가며 확정 안내를 지움)는 없앴다
  assert.doesNotMatch(app, /focusMember\(selectedOwner\)/);
  assert.doesNotMatch(app, /pinnedKey/);
  const focus = slice("function focusMember(", "\n  }");
  assert.doesNotMatch(focus, /setNotice\(|setError\(/);
  assert.match(focus, /setReadError\(""\)/);
});

test("미저장 편집 유지: 초안이 있는 사람은 필터와 상관없이 목록에 남고 「미저장」 표시가 붙는다 (검토 C#2)", () => {
  assert.match(app, /const filtered = rosterBase\.filter\(c => passesFilters\(c\) \|\| hasDraft\(c\)\)/);
  assert.match(app, /const shown = filtered\.filter\(c => statusFilter === "ALL" \|\| statusOf\(c\) === statusFilter \|\| hasDraft\(c\) \|\|/);
  assert.match(slice("pageItems.map(c =>", "</button>)}"), /hasDraft\(c\) && <span className="draft-tag"[^>]*>미저장<\/span>/);
});

test("단추 문구: 분야가 둘 이상이면 확정 · 일괄 PDF 단추에 분야 이름이 붙고 활성 분야만 대상이다", () => {
  assert.match(app, /const fieldTag = fieldPrefix\(activeLabel, group\?\.members\.length \?\? 1\)/);
  assert.match(app, /\$\{fieldTag\}검수 대상 \$\{reviewTargets\.length\}명 저장 후 확정/);
  assert.match(app, /\$\{fieldTag\}전체 PDF 일괄 생성 \(\$\{bulkPlan\.targets\.length\}명\)/);
  assert.match(app, /const reviewTargets = activePeople\.filter/);
});

test("메일 탭은 활성 분야 사람만 쓰고, 42명 전체 발송으로 오해되지 않게 안내한다", () => {
  assert.match(app, /const rosterBase = mailTab \? activePeople : candidates/);
  assert.match(app, /group-mail-note[^>]*>메일 미리보기 · 발송 목록은 지금 고른 \{activeLabel\} 분야 \{activePeople\.length\}명만 대상입니다/);
});

test("분야별 한 줄 요약과 일부만 읽힌 상태 · 중복 응시자 경고가 화면에 나온다", () => {
  assert.match(app, /<GroupSummary group=\{group\} snaps=\{snaps\} failures=\{groupFailures\} activeKey=\{batchId\} onSelect=\{requestFocus\}/);
  assert.match(app, /duplicateNotice\(merged\.duplicates\)/);
  assert.match(app, /mergeError/);
  assert.match(app, /const reviewReady = [^;]*!mergeError/);
  assert.match(app, /const canReview = reviewReady && !loading;/);
});

test("다른 분야를 읽는 훅은 데이터층 loadRoundSnapshots 위에 얹고, 지금 분야는 읽지 않는다(선택 회차 조회가 읽는다)", () => {
  const hook = read("data/useGroupSnapshots.ts");
  assert.match(hook, /b\.id !== latest\.current\.activeKey/);
  assert.match(hook, /startGroupPoll/);
  assert.match(hook, /gatedTimers\(screenGate\)/, "탭 숨김 · 429 멈춤 동안은 읽지 않는다(J94)");
  const poll = read("data/groupPoll.ts");
  assert.match(poll, /loadRoundSnapshots/);
  assert.match(poll, /OTHER_FIELDS_POLL_MS = IDLE_POLL_MS/);
  assert.match(poll, /OTHER_FIELDS_BUSY_POLL_MS = BUSY_ELSEWHERE_POLL_MS/);
});

test("대시보드는 연도 단위로 모든 분야 회차를 합치되 사람마다 자기 분야 회차를 들고 다닌다", () => {
  // 새 대시보드(1인 1행): 행마다 자기 분야 회차(batch)를 들고 다닌다 — MemberRow.source = { candidate, batch }
  assert.match(app, /s\.candidates\.map\(\(candidate\) => \(\{ candidate, batch: s\.batch \}\)\)/);
  assert.match(app, /useYearSnapshots\(\{ batches, year, activeKey: batchId, loaded: snaps, refreshTick, enabled: !preview \}\)/);
  // 같은 해 여러 차수는 연도-차수 묶음(mergeRoundPeople)을 거치지 않고 회차 목록에서 연도로 바로 고른다
  assert.doesNotMatch(read("screens/DashboardScreen.tsx"), /mergeRoundPeople|shownSnaps|groupBatchesByRound/);
  const rows = read("domain/dashboardRows.ts");
  assert.match(rows, /batchOf\?: \(c: CandidateRecord\) => BatchRound/);
  assert.match(rows, /reportInputFromCandidate\(c, batchOf\?\.\(c\) \?\? batch\)/);
});

test("전년도 결과 읽기는 읽는 중인 것만 합치고(확정 여부는 조회마다 다시 본다), 결과 파일 캐시는 분야 수를 감당한다", () => {
  const source = read("data/sharepoint.ts");
  assert.match(source, /const PREVIOUS_YEAR_SHARE_MS = 0;/);
  assert.match(source, /const RESULT_FILE_CACHE_LIMIT = 64;/);
});

test("회차 바꾸기: 드롭다운 · 진행 보기 · 처리 시작 · 삭제 뒤 모두 openBatch로 편집 확인을 거치고, 닫기 전 경고를 건다 (검토 C#6·#7)", () => {
  const calls = app.match(/selectBatch\(/g) ?? [];
  // 정의 1곳 + openBatch 안 1곳 + 확인 뒤(confirmFocus) 1곳뿐. 그 밖에서 바로 부르지 않는다
  assert.equal(calls.length, 3, "selectBatch는 openBatch · confirmFocus를 거쳐서만 부른다");
  assert.match(app, /openBatch\(picked \? defaultMemberKey\(picked\) : value\)/, "회차 드롭다운");
  assert.match(app, /if \(key !== batchId\) openBatch\(key, go\); else go\(\);/, "진행 보기");
  assert.match(app, /openBatch\(request\.key, \(\) => \{ setNav\("status"\); scrollToProgress\(\); \}\)/, "처리 시작");
  assert.match(app, /openBatch\(NO_ROUND\); setRefreshTick/, "삭제 뒤(빈 선택 → 첫 실제 회차를 다시 연다)");
  assert.match(app, /if \(planBatchSwitch\(draftCount\.current\) === "confirm"\) \{ setFocusAsk\(\{ key, rowKey: null, batch: true, then \}\); return; \}/);
  assert.match(app, /if \(ask\?\.batch\) \{ selectBatch\(ask\.key\); ask\.then\?\.\(\); \}/);
  assert.match(app, /저장하지 않은 검수 편집 \$\{Object\.keys\(drafts\)\.length\}명이 있습니다\. 저장하거나 버린 뒤 지우세요\./, "편집이 있으면 삭제를 시작하지 않는다");
  assert.match(app, /const leaveRisk = shouldWarnOnLeave\(\{ draftCount: draftCount\.current, busy, pdfWorking: !!pdfProgress \}\);/);
  assert.match(app, /if \(!leaveRisk\) return;\s*const warn = [^\n]*\n\s*window\.addEventListener\("beforeunload", warn\);/);
});