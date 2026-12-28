import { appSource } from "./appSource.mjs";
// 검토 C#12 · C#9 · B#8: 운영자 화면에 개발 용어를 그대로 내보이지 않는다
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { batchKeyLabel, whoseRound } from "../src/domain/roundGroups.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** 주석을 뺀 소스 (주석에는 개발 용어가 남아도 된다) */
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("회차 키는 「2026년 1차 PM」처럼 읽는 이름으로 보인다", () => {
  assert.equal(batchKeyLabel("2026-1-PM"), "2026년 1차 PM");
  assert.equal(batchKeyLabel("2026-2-SW_BA"), "2026년 2차 SW(BA)");
  assert.equal(batchKeyLabel("2026-1"), "2026년 1차");
  assert.equal(batchKeyLabel("demo-x"), "demo-x");
});

test("전체 회차 발송 범위 문구는 분야 회차면 그 분야 이름을 쓴다", () => {
  assert.equal(whoseRound("2026-1-PM"), "PM");
  assert.equal(whoseRound("2026-1"), "이 회차");
  assert.match(code("src/components/NoticeListPanel.tsx"), /\{whoseRound\(batch\.id\)\} 응시자 \{candidates\.length\}명 전원/);
});

test("화면 문구에 개발 용어가 남지 않는다", () => {
  const banned: [string, RegExp[]][] = [
    ["src/App.tsx", [/실제 SharePoint 쓰기/, /SHA256/, /contoso-source-v2/, /Work IQ/, /\d bytes/, /backend 재계산/, /처리 성공이 아닙니다/, /회차 \$\{key\}를/]],
    ["src/components/ExplanationLinksEditor.tsx", [/R1\)/, /node backend/]],
    ["src/components/NoticeMailPreview.tsx", [/SenderMailbox 열/, /R1/, /PA 흐름/, /PA 솔루션/, /HRResultNotice/]],
    ["src/data/sharepoint.ts", [/Queued · \$\{runId\}/]],
  ];
  for (const [path, words] of banned) {
    // App.tsx는 탭 화면(src/screens/)까지 함께 본다
    const text = path === "src/App.tsx" ? appSource().replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") : code(path);
    for (const word of words) assert.doesNotMatch(text, word, `${path}: ${word}`);
  }
});

test("자동 통과였다가 다시 연 사람은 「담당자가 검수를 다시 열었습니다(수동 수정)」로 보인다", () => {
  const app = appSource();
  assert.match(app, /const reopenedManually = !!selected && !reasonsOfSelected\.length && !isAuto\(selected\) && !!diagnosticVersionOf\(selected, snapshot\?\.diagnosticVersions\);/);
  assert.match(app, /reopenedManually \? "담당자가 검수를 다시 열었습니다\(수동 수정\)\."/);
});
