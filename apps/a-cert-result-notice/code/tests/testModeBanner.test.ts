import { appSource } from "./appSource.mjs";
// 테스트 모드 배너와 「테스트 모드는 빌드 상수로만 정한다」(검토 D S6)를 점검한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_MODE_BANNER_TEXT, testModeBannerText } from "../src/domain/testModeBanner.ts";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (...p: string[]) => readFileSync(join(srcDir, ...p), "utf8").replace(/\r\n/g, "\n");

test("배너 문구: 테스트 모드면 「테스트 모드: 메일이 시험 주소로만 갑니다」, 운영이면 배너 없음", () => {
  assert.equal(TEST_MODE_BANNER_TEXT, "테스트 모드: 메일이 시험 주소로만 갑니다");
  assert.equal(testModeBannerText(true), TEST_MODE_BANNER_TEXT);
  assert.equal(testModeBannerText(false), null);
});

test("배너 컴포넌트는 실행 중 모드(「관리」 탭 설정)를 따르고, 주소 쿼리 · 브라우저 저장소로 바꾸지 않는다", () => {
  const banner = read("components", "TestModeBanner.tsx");
  assert.match(banner, /import \{ useNoticeMode \} from "\.\.\/data\/useNoticeMode";/);
  assert.match(banner, /noticeModeBanner\(useNoticeMode\(\)\)/);
  assert.match(banner, /role="alert"/);
  assert.doesNotMatch(banner, /NOTICE_TEST_MODE|useState|localStorage|sessionStorage|URLSearchParams|location\./);
  const css = read("components", "testModeBanner.css");
  assert.match(css, /\.test-mode-banner \{/);
  assert.doesNotMatch(css, /display:\s*none|visibility:\s*hidden/);
});

test("App.tsx는 배너를 맨 위(머리글보다 먼저)에 한 번 그린다", () => {
  const app = appSource();
  assert.match(app, /import \{ TestModeBanner \} from "\.\/components\/TestModeBanner";/);
  assert.equal(app.match(/<TestModeBanner \/>/g)?.length, 1);
  assert.match(app, /<div className="app-shell">\n\s*<TestModeBanner \/>\n\s*<header className="top-bar/);
});

test("테스트 모드를 바꾸는 길은 「관리」 탭 설정 저장 하나뿐이다: 빌드 상수는 const 기본값이고, 주소 쿼리 · 브라우저 저장소로 바꾸지 않는다", () => {
  assert.match(read("data", "environment.ts"), /^export const NOTICE_TEST_MODE = (true|false);/m);
  const files = (readdirSync(srcDir, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => ({ file: f.replaceAll("\\", "/"), text: read(f) }));
  assert.ok(files.length > 20, "소스를 읽지 못했다");
  const toggles = files.flatMap(({ file, text }) => text.split("\n").map((line, i) => ({ file, line, no: i + 1 })))
    .filter(({ file, line }) =>
      (/\bNOTICE_TEST_MODE\s*=[^=]/.test(line) && file !== "data/environment.ts")
      || /\b(let|var)\s+NOTICE_TEST_MODE\b/.test(line)
      || /useState[^(]*\(\s*NOTICE_TEST_MODE\b/.test(line)
      || (/localStorage|sessionStorage|URLSearchParams|searchParams/.test(line) && /test.?mode/i.test(line)))
    .map(({ file, no, line }) => `${file}:${no}: ${line.trim()}`);
  assert.deepEqual(toggles, []);
  // 실행 중 상태를 바꾸는 곳(publishNoticeMode)은 설정 읽기(loadNoticeRecipients) 하나뿐이다
  const publishers = files.filter(({ file, text }) => file !== "domain/noticeMode.ts" && /publishNoticeMode\(/.test(text)).map(({ file }) => file);
  assert.deepEqual(publishers, ["data/sharepoint.ts"]);
});
