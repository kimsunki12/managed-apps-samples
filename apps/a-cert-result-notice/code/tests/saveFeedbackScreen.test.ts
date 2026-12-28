import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = appSource();
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("합친 회차의 목록 위 문구는 분야를 모두 보인다고 알리고, 분야가 하나뿐이면 기존 문구를 둔다", () => {
  assert.match(app, /preview \? "읽기 전용 예시 인물" : grouped \? "선택한 연·차수의 모든 분야를 표시" : "현재 처리 중인 회차의 결과만 표시"/);
});

test("저장 결과(오류 · 완료)는 맨 위 안내줄과 함께 저장 단추가 있는 도구줄 아래에도 나온다", () => {
  const persist = app.slice(app.indexOf("async function persistReview"));
  const body = persist.slice(0, persist.indexOf("finally {"));
  assert.match(body, /setSaveResult\(\{ ok: true, text \}\)/);
  assert.equal((body.match(/setSaveResult\(\{ ok: false, text \}\)/g) ?? []).length, 2, "분야 불일치와 저장 실패 모두 표시");
  assert.match(body, /setBusy\(true\); setSaving\(kind\); setError\(""\); setNotice\(""\); setSaveResult\(null\);/);
  const toolbar = app.indexOf('className="stage-toolbar no-print"');
  const feedback = app.indexOf('className={`save-feedback no-print');
  assert.ok(toolbar > 0 && feedback > toolbar, "도구줄 아래");
  assert.match(app, /role=\{saveResult\.ok \? "status" : "alert"\}/);
  assert.match(app, /useEffect\(\(\) => \{ setSaveResult\(null\); \}, \[selectedKey\]\)/);
  assert.match(css, /\.save-feedback\.error \{/);
});

test("조회 중이라 저장 단추가 꺼진 때만 한 줄 안내를 보인다", () => {
  assert.match(app, /const reviewReady = !preview && !busy && !readError && !catalogError && !mergeError && !!currentRunId && !pending && reviewableActive;/);
  assert.match(app, /const canReview = reviewReady && !loading;/);
  assert.match(app, /const saveHintSlot = reviewReady && ownedActive;/);
  assert.match(app, /const savePausedByLoading = saveHintSlot && loading;/);
  assert.match(app, /const saveHintShown = nav === "review" && saveHintSlot && \(editing \|\| !!drafts\[selectedKey\]\);/);
  assert.match(app, /\{saveHintShown && <p className=\{`save-hint no-print\$\{savePausedByLoading \? "" : " is-idle"\}`\} role="status" aria-hidden=\{!savePausedByLoading\}>조회 중이라 잠시 후 저장할 수 있습니다<\/p>/);
});

test("뒤쪽 자동 조회는 단추를 잠그지 않는다: 회차를 고른 뒤 첫 조회만 loading을 올린다 (검토 C#4)", () => {
  const start = app.indexOf("let first = true;");
  assert.ok(start > 0);
  const end = app.indexOf("}, [batchId, preview, noRound, refreshTick, deleting]);", start);
  assert.ok(end > start);
  const effect = app.slice(start, end);
  assert.match(effect, /if \(first\) setLoading\(true\);/);
  assert.match(effect, /if \(first\) setLoading\(false\); first = false;/);
  assert.equal((effect.match(/setLoading\(true\)/g) ?? []).length, 1, "loading을 올리는 곳은 첫 조회 한 곳");
  assert.match(effect, /return \(\) => \{ cancelled = true; offRunner\(\); timers\.cancel\(timer\); setLoading\(false\); \};/, "회차를 바꾸면 남은 loading을 내린다");
});

test("꺼진 검수 단추 아래에 처음 걸린 이유 한 줄을 보이고, 저장 · 확정 중에는 단추 글자가 바뀐다 (검토 C#3)", () => {
  assert.match(app, /const listBlock = reviewBlockReason\(gateInput\);/);
  assert.match(app, /const rowBlock = reviewBlockReason\(\{ \.\.\.gateInput, owned: ownedActive \}\);/);
  assert.match(app, /\{!canReview && listBlock && listBlock\.kind !== "preview" && <p className="disabled-reason" role="status">\{listBlock\.text\}<\/p>\}/);
  assert.match(app, /rowBlockShown && <p className="disabled-reason no-print" role="status">\{rowBlockShown\.text\}<\/p>/);
  assert.match(app, /saving === "save" \? "저장 중…" : "초안 저장"/);
  assert.match(app, /saving === "confirm" \? "확정 중…"/);
  assert.match(app, /saving === "bulk" \? "확정 중…"/);
  assert.match(app, /persistReview\(\[c\], false, false, "reopen"\)/);
  const persist = app.slice(app.indexOf("async function persistReview"));
  assert.match(persist.slice(persist.indexOf("finally {"), persist.indexOf("finally {") + 80), /setBusy\(false\); setSaving\(null\);/);
  assert.match(css, /\.disabled-reason \{/);
});

test("편집 중 안내 자리는 늘 잡아 두고 조회 때만 보여, 5초 조회마다 입력란이 밀리지 않는다", () => {
  assert.match(css, /\.save-hint\.is-idle \{ visibility: hidden; \}/);
});

test("동시 편집: 편집을 시작할 때 본 버전을 기억해 저장에 넘기고, 충돌이면 「편집 버리기」로 서버 값을 다시 읽는다 (검토 B#3)", () => {
  assert.match(app, /if \(!drafts\[selectedKey\]\) draftBase\.current\[selectedKey\] = versionNow\(selected\)/, "첫 편집 때 버전을 기억한다");
  assert.match(app, /const expected = targets\.map\(expectedVersionOf\)/, "저장 직전이 아니라 편집 시작 때 본 버전을 넘긴다");
  assert.match(app, /saveReview\([^)]*expected/, "saveReview에 기대 버전을 넘긴다");
  assert.match(app, /delete draftBase\.current\[saveKey\]/, "저장이 끝나면 기억한 버전을 비운다");
  assert.match(app, /onClick=\{\(\) => askDiscard\(selected\)\}>편집 버리기</);
  assert.match(app, /delete draftBase\.current\[k\]; setEditing\(false\); setRefreshTick/, "버리면 초안·기억한 버전을 지우고 다시 읽는다");
});