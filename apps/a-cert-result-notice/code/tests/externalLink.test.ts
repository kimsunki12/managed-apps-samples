// 「저장 PDF 열기」 같은 SharePoint 링크가 Managed App sandbox iframe 안에서 조용히 막히던 결함(CDX smoke) 회귀 시험
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyToClipboard, openInNewTab } from "../src/domain/openLink.ts";
import { screenSource } from "./appSource.mjs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const URL_ = "https://example.sharepoint.com/sites/x/doc.pdf";

test("openInNewTab: 새 탭이 열리면 true이고 opener를 끊는다", () => {
  const calls: unknown[][] = [];
  const win = { opener: {} as unknown };
  assert.equal(openInNewTab(URL_, (...a) => { calls.push(a); return win; }), true);
  assert.deepEqual(calls, [[URL_, "_blank"]]);
  assert.equal(win.opener, null);
});

test("openInNewTab: 팝업이 막히거나(null) 예외가 나거나 window.open이 없으면 false", () => {
  assert.equal(openInNewTab(URL_, () => null), false);
  assert.equal(openInNewTab(URL_, () => undefined), false);
  assert.equal(openInNewTab(URL_, () => { throw new Error("blocked by sandbox"); }), false);
  assert.equal(openInNewTab(URL_, undefined), false);
});

test("copyToClipboard: 성공·권한 거부·클립보드 없음", async () => {
  let got = "";
  assert.equal(await copyToClipboard(URL_, { writeText: async (t) => { got = t; } }), true);
  assert.equal(got, URL_);
  assert.equal(await copyToClipboard(URL_, { writeText: async () => { throw new Error("NotAllowedError"); } }), false);
  assert.equal(await copyToClipboard(URL_, undefined), false);
});

test("ExternalLink: 클릭 때 새 탭 열기를 시도하고, 막히면 주소 복사와 붙여 넣기 안내를 보여 준다", () => {
  const src = read("src/components/ExternalLink.tsx");
  assert.match(src, /e\.preventDefault\(\);[\s\S]*openInNewTab\(href, window\.open/);
  assert.match(src, /help === "blocked"[\s\S]*새 탭에 붙여 넣어 여세요/);
  assert.match(src, /주소 복사/);
  assert.match(src, /document\.execCommand\("copy"\)/, "클립보드 API가 막혔을 때 대체 복사");
  assert.match(src, /readOnly value=\{href\}/, "복사도 막히면 직접 고를 수 있게 주소를 보여 준다");
});

test("SharePoint 링크는 모두 ExternalLink를 쓰고 맨 <a target=_blank>를 남기지 않는다", () => {
  const sources = {
    ReviewScreen: screenSource("ReviewScreen"),
    MailScreen: screenSource("MailScreen"),
    SourceBoardPanel: read("src/components/SourceBoardPanel.tsx"),
  };
  for (const [name, src] of Object.entries(sources)) {
    assert.doesNotMatch(src, /<a\b[^>]*target="_blank"/, `${name}에 sandbox에서 막히는 링크가 남아 있다`);
    assert.match(src, /<ExternalLink\b[^>]*href=\{new URL\(/, `${name}이 ExternalLink로 SharePoint 주소를 연다`);
  }
  assert.match(sources.ReviewScreen, /<ExternalLink[^>]*>저장 PDF 열기<\/ExternalLink>/);
  assert.match(sources.MailScreen, /<ExternalLink[^>]*>저장 PDF 열기<\/ExternalLink>/);
});
