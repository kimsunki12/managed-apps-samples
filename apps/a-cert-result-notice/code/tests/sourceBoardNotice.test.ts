import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("기본 화면은 원천 파일 현황판을 그리지 않고, 「원본 업로드 현황이 정본」 안내 카드도 없앴다(4단계 화면이 대신한다)", () => {
  const app = appSource();
  assert.doesNotMatch(app, /SourceBoardNotice/);
  assert.doesNotMatch(app, /<SourceBoardPanel/);
  assert.doesNotMatch(app, /원천 파일 현황/);
  assert.ok(!existsSync(new URL("../src/components/SourceBoardNotice.tsx", import.meta.url)));
  assert.ok(!existsSync(new URL("../src/domain/sourceBoardNotice.ts", import.meta.url)));
});

test("현황판 파일과 읽기 함수는 지우지 않고 그대로 둔다", () => {
  assert.match(read("src/components/SourceBoardPanel.tsx"), /export function SourceBoardPanel/);
  assert.match(read("src/data/sharepoint.ts"), /export async function loadSourceFolder|export function loadSourceFolder|loadSourceFolder/);
});
