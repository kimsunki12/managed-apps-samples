// J55-b: 발송 패널 맨 위 한 줄 상태(표시만)와 화면 배치. 버튼 활성 조건 · 쓰기 동작은 그대로임을 소스로 고정한다
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { panelStatus, type PanelStatusInput } from "../src/domain/noticePanelStatus.ts";
import { runStartBlockReason } from "../src/domain/noticeRun.ts";
import { describeSendChoice, type NoticeRowView } from "../src/domain/sendMode.ts";

const panel = readFileSync(new URL("../src/components/NoticeListPanel.tsx", import.meta.url), "utf8");
const preview = readFileSync(new URL("../src/components/NoticeMailPreview.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/components/noticeSendMode.css", import.meta.url), "utf8");

const ready = (status: string, runRequest = ""): NoticeRowView => ({ kind: "ready", found: true, status, scheduledAt: "", column: true, runRequest });

/** 패널이 하는 것과 같은 순서로 입력을 만든다 (판단은 기존 함수 그대로) */
function input(row: NoticeRowView, over: Partial<PanelStatusInput> = {}): PanelStatusInput {
  const runBlock = row.kind === "ready" ? runStartBlockReason({ found: row.found, status: row.status, runRequest: row.runRequest ?? "" }) : null;
  const view = describeSendChoice({ choice: { mode: "immediate" }, row, nowMs: Date.now() });
  const canWrite = view.canWrite;
  return { hasScope: true, targets: 3, row, overlap: { kind: "ready", reason: null }, problems: view.problems, canWrite, canRun: canWrite && !runBlock, running: false, busy: false, runBlock, ...over };
}

test("승인요청이면 맨 위에 승인 대기 문구, 버튼 옆 이유는 기존 판단 문구 그대로", () => {
  const s = panelStatus(input(ready("승인요청")));
  assert.equal(s.headline, "이 회차는 승인 대기 중이라 지금은 발송할 수 없습니다");
  assert.equal(s.tone, "warn");
  assert.equal(s.reason, runStartBlockReason({ found: true, status: "승인요청", runRequest: "" }));
});

test("막힌 상태마다 한 줄과 이유가 있고 이유는 runStartBlockReason과 같다", () => {
  for (const status of ["앱쓰기중", "예약됨", "발송중", "발송종료", "중단"]) {
    const s = panelStatus(input(ready(status)));
    assert.ok(s.headline.length > 0, status);
    assert.equal(s.reason, runStartBlockReason({ found: true, status, runRequest: "" }), status);
  }
  const withRequest = panelStatus(input(ready("작성중", "검증 요청")));
  assert.match(withRequest.headline, /실행 요청/);
  assert.equal(withRequest.reason, runStartBlockReason({ found: true, status: "작성중", runRequest: "검증 요청" }));
});

test("풀린 상태는 진행할 수 있다는 한 줄이고 이유가 없다", () => {
  for (const status of ["작성중", "검증완료", ""]) {
    const s = panelStatus(input(ready(status)));
    assert.equal(s.tone, "ok", status);
    assert.match(s.headline, /승인 요청까지 진행할 수 있습니다/);
    assert.equal(s.reason, null);
  }
  assert.equal(panelStatus(input({ kind: "ready", found: false, status: "", scheduledAt: "", column: true })).tone, "ok");
});

test("범위 · 읽기 · 대상자 · 겹침 · 방식이 막을 때의 한 줄", () => {
  assert.match(panelStatus(input(ready("작성중"), { hasScope: false })).headline, /범위/);
  assert.equal(panelStatus(input({ kind: "loading" })).tone, "info");
  const err = panelStatus(input({ kind: "error", message: "읽기 실패" }));
  assert.equal(err.tone, "err");
  assert.equal(err.reason, "읽기 실패");
  assert.match(panelStatus(input(ready("작성중"), { targets: 0, canWrite: false, canRun: false })).headline, /대상자가 없습니다/);
  assert.equal(panelStatus(input(ready("작성중"), { overlap: { kind: "loading" }, canWrite: false, canRun: false })).tone, "info");
  assert.equal(panelStatus(input(ready("작성중"), { overlap: { kind: "error", message: "겹침 읽기 실패" }, canWrite: false, canRun: false })).reason, "겹침 읽기 실패");
  const overlap = panelStatus(input(ready("작성중"), { overlap: { kind: "ready", reason: "겹치는 사람이 있습니다" }, canWrite: false, canRun: false }));
  assert.equal(overlap.tone, "err");
  assert.equal(overlap.reason, "겹치는 사람이 있습니다");
  const noMode = panelStatus(input(ready("작성중"), { canWrite: false, canRun: false, problems: ["발송 방식을 고르세요"] }));
  assert.match(noMode.headline, /발송 방식/);
  assert.equal(noMode.reason, "발송 방식을 고르세요");
});

test("쓰는 중이거나 이 화면에서 진행 중이면 막힘 이유보다 진행 중이 먼저다", () => {
  const busy = panelStatus(input(ready("작성중", "검증 요청"), { busy: true }));
  assert.equal(busy.tone, "info");
  assert.equal(busy.reason, null);
  const running = panelStatus(input(ready("작성중", "검증 요청"), { running: true }));
  assert.match(running.headline, /진행 중/);
});

test("막힘 판단이 같은 입력이면 canRun이 거짓일 때 한 줄이 ok로 나오지 않는다", () => {
  for (const status of ["승인요청", "예약됨", "발송중", "앱쓰기중"]) {
    const s = panelStatus(input(ready(status)));
    assert.notEqual(s.tone, "ok", status);
  }
});

test("버튼 활성 조건 · 쓰기 동작은 그대로다 (표시만 바꿈. 검수 확정 게이트만 더함)", () => {
  // 범위(전체 회차 · 분야)와 묶음(J112)은 Target 하나로 읽고 쓴다
  assert.match(panel, /const canWrite = !!target && targets\.length > 0 && !reviewGate && view\.canWrite && overlap\.kind === "ready" && overlap\.reason === null && modeReady;/);
  assert.match(panel, /const gateOf = \(batch: BatchRound, people: readonly CandidateRecord\[\]\) => noticeGateReason\(\{ batchStatus: batch\.status, activeRunId: batch\.activeRunId \?\? "",\s*targets: people\.map\(\(c\) => \(\{ id: c\.id, name: c\.name, aiStatus: c\.aiStatus, staleVibe: staleVibeOf\(c, batch\.year\) \}\)\) \}\);/);
  assert.match(panel, /const reviewGate = target\?\.gate \?\? "";/);
  assert.match(panel, /gate: gateOf\(batch, scopePeople\),/);
  assert.match(panel, /gate: chosen\.map\(\(m\) => \{ const why = gateOf\(m\.batch, m\.candidates\);/, "묶음은 담은 회차마다 게이트를 본다");
  assert.match(panel, /const runBlock = row\.kind === "ready" \? runStartBlockReason\(\{ found: row\.found, status: row\.status, runRequest: row\.runRequest \?\? "" \}\) : null;/);
  assert.match(panel, /const running = !!target && target\.running;/);
  assert.match(panel, /running: isNoticeRunActive\(batch, scope\),/);
  assert.match(panel, /running: isBundleRunActive\(chosen\),/);
  assert.match(panel, /const canRun = canWrite && !runBlock && !running;/);
  assert.match(panel, /className="btn-primary nm-main-btn" disabled=\{state\.busy \|\| !canRun\} onClick=\{\(\) => setAsking\(true\)\}/);
  assert.match(panel, /onConfirm=\{\(\) => \{ setAsking\(false\); void runAll\(\); \}\}/);
  assert.match(panel, /className="btn-secondary" disabled=\{state\.busy \|\| !canWrite\} onClick=\{\(\) => void run\(\)\}/);
  assert.match(panel, /"목록 쓰기부터 승인 요청까지 한 번에"/);
  assert.match(panel, /showRunBlock\(runBlock, state\.busy, running\) && <p className="nm-warn">한 번에 진행할 수 없습니다/);
});

test("배치: 2단계 발송 범위·방식 → 3단계 한 줄 상태 → 주 버튼 순이고 기술 내용은 기본 접힘", () => {
  const at = (s: string) => panel.indexOf(s);
  // 메일 발송 화면의 4단계 흐름(점검 → 범위·방식 → 승인 요청 → 결과): 범위·방식을 먼저 고르고, 상태 한 줄은 주 버튼 바로 위에 둔다
  assert.ok(at("<legend>발송 범위</legend>") > 0 && at("<legend>발송 범위</legend>") < at("<legend>발송 방식"));
  assert.ok(at("<legend>발송 방식") < at("nm-status"));
  assert.ok(at("nm-status") < at("nm-main-btn"));
  // 주 버튼 옆 이유
  assert.match(panel, /<span className="nm-why">\{status\.reason\}<\/span>/);
  // 맨 위는 이 패널, 기술 내용(PA 흐름 입력값 · 결과지 주소)은 그 아래 접힘
  assert.ok(preview.indexOf("{extra}") < preview.indexOf('<details className="nm-tech">'));
  assert.doesNotMatch(preview, /<details className="nm-tech"[^>]*\sopen/);
  const tech = preview.slice(preview.indexOf('<details className="nm-tech">'), preview.indexOf("</details>"));
  for (const word of ["메일 흐름(Power Automate) 입력값", "결과지 PDF:", "정오답(Monito):", "해설지("]) assert.ok(tech.includes(word), word);
  assert.match(tech, /<summary>메일 흐름\(Power Automate\) 입력값 · 결과지 주소/);
});

test("새 CSS: 상태 4색과 주 버튼 · 이유 · 기술 접힘 스타일이 있고 글자 대비를 위해 어두운 글자를 쓴다", () => {
  for (const cls of [".nm-status-ok", ".nm-status-warn", ".nm-status-err", ".nm-status-info", ".nm-main-btn", ".nm-why", ".nm-tech"]) assert.ok(css.includes(cls), cls);
  assert.match(css, /\.nm-lists \.nm-main-btn \{[^}]*color:#111827/);
});
