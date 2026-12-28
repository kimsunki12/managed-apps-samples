import { appSource } from "./appSource.mjs";
// 확인 창 (검토 C#5·#10·#11·#13): 키 규칙과, 되돌리기 어려운 단추가 모두 공통 확인 창을 거치는지
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dialogKeyAction } from "../src/domain/dialogKeys.ts";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("키 규칙: Esc는 닫고, Tab · Shift+Tab은 창 안에서만 돈다", () => {
  assert.equal(dialogKeyAction("Escape", false, 0, 2), "close");
  assert.equal(dialogKeyAction("Esc", false, 0, 2), "close");
  assert.deepEqual(dialogKeyAction("Tab", false, 0, 2), { focus: 1 });
  assert.deepEqual(dialogKeyAction("Tab", false, 1, 2), { focus: 0 }, "마지막에서 Tab은 처음으로");
  assert.deepEqual(dialogKeyAction("Tab", true, 0, 2), { focus: 1 }, "처음에서 Shift+Tab은 마지막으로");
  assert.deepEqual(dialogKeyAction("Tab", true, 1, 2), { focus: 0 });
  assert.deepEqual(dialogKeyAction("Tab", false, -1, 2), { focus: 0 }, "초점이 창 밖이면 처음으로");
  assert.deepEqual(dialogKeyAction("Tab", true, -1, 2), { focus: 1 });
  assert.deepEqual(dialogKeyAction("Tab", false, 0, 0), { focus: -1 });
  assert.equal(dialogKeyAction("Enter", false, 0, 2), null);
  assert.equal(dialogKeyAction("a", false, 0, 2), null);
});

test("공통 확인 창: 안전한 단추(취소 쪽)에 먼저 초점, 창 밖 초점은 되돌리고, 진행 중에는 Esc로 닫지 않는다", () => {
  const dialog = read("components/ConfirmDialog.tsx");
  assert.match(dialog, /role="alertdialog" aria-modal="true"/);
  assert.match(dialog, /safe\.current\?\.focus\(\);/);
  assert.match(dialog, /<button ref=\{safe\} type="button" className="btn-secondary"[^>]*onClick=\{onCancel\}>\{cancelLabel\}<\/button>/);
  assert.match(dialog, /addEventListener\("focusin", keepInside\)/);
  assert.match(dialog, /removeEventListener\("focusin", keepInside\); before\?\.focus\?\.\(\);/, "닫히면 원래 초점으로");
  assert.match(dialog, /if \(action === "close"\) \{ if \(!busy\) onCancel\(\); return; \}/);
});

test("되돌리기 어려운 단추는 모두 확인 창을 거친다", () => {
  const app = appSource();
  assert.match(app, /onClick=\{askConfirmAll\}/, "사이드바 일괄 확정");
  assert.doesNotMatch(app, /onClick=\{\(\) => void persistReview\(reviewTargets/);
  assert.match(app, /\{targets\.length\}명\(\{field\}\)을 확정합니다\. 열어 보지 않은 사람 \{unopened\}명/);
  assert.match(app, /selected\.aiStatus === "검수완료" \? askResume\(selected\)/, "검수 재개");
  assert.doesNotMatch(app, /cancelTarget/, "옛 흐름 실행 취소 창은 없다(앱 처리 취소는 AppRunPanel이 맡는다)");
  assert.match(app, /\{focusAsk && <ConfirmDialog /);
  assert.match(app, /\{ask && <ConfirmDialog /);
  assert.doesNotMatch(app, /role="dialog"/, "App 안에 따로 만든 창이 남지 않는다");

  const notice = read("components/NoticeListPanel.tsx");
  assert.match(notice, /onClick=\{\(\) => setAsking\(true\)\}/);
  assert.match(notice, /\{asking && target && <ConfirmDialog /);

  const rules = read("components/RulesPage.tsx");
  assert.match(rules, /onClick=\{\(\) => setAsking\(true\)\}>\s*\{busy \? "저장 중…" : saveLabel\}/);
  assert.match(rules, /onConfirm=\{\(\) => \{ setAsking\(false\); void save\(\); \}\}/);

  const ops = read("components/OperationsStatusPanel.tsx");
  assert.match(ops, /onClick=\{\(\) => setAskResend\(chosen\.map/);
  assert.match(ops, /resend\.onResend\(picks\)/);
  assert.doesNotMatch(ops, /onClick=\{\(\) => resend\.onResend/);

  for (const path of ["components/SortInboxPanel.tsx", "components/AutoProcessSwitch.tsx", "components/AppRunPanel.tsx"]) {
    const source = read(path);
    assert.match(source, /<ConfirmDialog /, `${path}: 공통 확인 창`);
    assert.doesNotMatch(source, /role="alertdialog"|role="group" aria-label="취소 확인"/, `${path}: 따로 만든 확인 창이 없다`);
  }
});

test("일괄 확정 확인 창의 「열어 보지 않은 사람」은 검수 화면에서 선택해 본 사람만 열어 본 것으로 센다", () => {
  const app = appSource();
  assert.match(app, /useEffect\(\(\) => \{ if \(selectedKey && nav === "review"\) opened\.current\.add\(selectedKey\); \}, \[selectedKey, nav\]\);/);
  assert.match(app, /const unopened = targets\.filter\(c => !opened\.current\.has\(rowKeyOf\(c\)\)\)\.length;/);
});
