// 회차 드롭다운에서 샘플 회차(2026년 1차 읽기 전용 · 2026년 2차 시연용)를 뺐다. 실제 회차만 고를 수 있고, 회차가 0개여도 화면이 깨지지 않아야 한다.
import { appSource, screenSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_ROUND, autoRoundPick } from "../src/domain/roundView.ts";
import { groupBatchesByRound } from "../src/domain/roundGroups.ts";
import { NO_ROUND_MESSAGE } from "../src/domain/uploadSteps.ts";
import type { BatchRound } from "../src/data/store.ts";

const batch = (id: string, year: number, round: number, activeRunId?: string): BatchRound =>
  ({ id, year, round, examDate: "2026-05-01", status: "Batch Review", activeRunId } as BatchRound);

test("드롭다운에는 실제 회차만 있다: 샘플 옵션 · 샘플 배지가 없다", () => {
  const app = screenSource("App");
  assert.doesNotMatch(app, /읽기 전용 샘플 미리보기|시연용 샘플|PREVIEW_ID|DEMO_ROUND2_ID/);
  assert.match(app, /\{groups\.map\(g => <option key=\{g\.roundKey\} value=\{g\.roundKey\}>/);
  assert.match(app, /\{noRound && <option value="" disabled>/, "회차를 고르기 전에는 고를 수 없는 자리 표시만 있다");
});

test("처음 열면 회차 없이 시작하고, 목록을 읽으면 첫 실제 회차(공개 결과가 있는 분야)를 연다", () => {
  const groups = groupBatchesByRound([batch("2026-1-PM", 2026, 1), batch("2026-1-SW", 2026, 1, "run-1"), batch("2025-2-PM", 2025, 2)]);
  assert.equal(autoRoundPick(NO_ROUND, true, groups), "2026-1-SW");
  assert.equal(autoRoundPick(NO_ROUND, false, groups), null, "목록을 다 읽기 전에는 고르지 않는다");
  assert.equal(autoRoundPick("2025-2-PM", true, groups), null, "이미 고른 회차는 바꾸지 않는다");
  assert.equal(autoRoundPick(NO_ROUND, true, []), null, "회차가 0개면 빈 상태로 둔다");
  const model = screenSource("useAppModel");
  assert.match(model, /useState\(NO_ROUND\)/);
  assert.doesNotMatch(model, /useState\(PREVIEW_ID\)/);
  assert.match(model, /useEffect\(\(\) => \{ if \(autoPick\) openBatch\(autoPick\); \}, \[autoPick\]\)/);
});

test("회차 0개: 회차를 읽지 않고(오류 없음), 업로드 · 관리 밖의 화면은 안내 한 줄로 바뀐다", () => {
  const model = screenSource("useAppModel");
  assert.match(model, /if \(preview \|\| noRound \|\| deleting\) return;/, "빈 선택이면 5초 조회를 돌리지 않는다");
  assert.match(model, /const progressPanel = !preview && !noRound &&/);
  const app = appSource();
  assert.match(app, /const emptyRounds = noRound && nav !== "upload" && nav !== "admin";/);
  assert.match(app, /NO_ROUND_MESSAGE/);
  assert.match(app, /\{!emptyRounds && <>[\s\S]*<StatusScreen[\s\S]*<ReviewScreen[\s\S]*<MailScreen[\s\S]*<DashboardScreen[\s\S]*<\/>\}/);
  assert.equal(NO_ROUND_MESSAGE, "아직 회차가 없습니다. 「자료 올리기」 탭에서 파일을 올려 주세요.");
});

test("첫 업로드는 지금처럼 회차를 만든다: 처리 시작이 만든 회차로 옮겨 간다", () => {
  const app = appSource();
  assert.match(app, /openBatch\(request\.key, \(\) => \{ setNav\("status"\); scrollToProgress\(\); \}\)/);
  assert.doesNotMatch(screenSource("UploadScreen"), /noRound/, "올리기 화면은 회차 선택과 상관없이 그대로다");
});
