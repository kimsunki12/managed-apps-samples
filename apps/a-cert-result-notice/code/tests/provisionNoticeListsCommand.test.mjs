import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { buildBlock, normalizeSite, readSiteUrl, run } from "../backend/provision_notice_lists_command.js";
import { ORIGIN, SITE, USER, fakeSite, assertSiteMatchesSchema } from "./support/fakeNoticeSite.mjs";

// backend/provision_notice_lists_command.js 는 브라우저 콘솔에 붙여 넣을 블록을 만들어 출력하는 오프라인 도우미다.
// 여기서는 (1) 명령줄 처리 · 종료 코드 · 안전장치 (2) 출력 블록의 모양(한 줄 ASCII 스키마) (3) 블록을 콘솔에 붙인 것처럼 가짜 SharePoint에서 실행한 결과를 확인한다.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "backend/provision_notice_lists_command.js");
const scriptText = readFileSync(resolve(root, "backend/provision_notice_lists.js"), "utf8").replace(/\r\n/g, "\n").trim();
const schemaText = readFileSync(resolve(root, "backend/notice_lists_schema.json"), "utf8");
const schema = JSON.parse(schemaText);
const launcherSource = readFileSync(entry, "utf8");
const environmentText = (siteUrl) => `export const SITE_URL = "${siteUrl}";\nexport const OTHER_VALUE = 1;\n`;
const PATHS = { script: "script.js", schema: "schema.json", environment: "environment.ts" };
const BASE = ["--site", SITE, "--user", USER];

/** 파일 읽기를 가짜로 바꿔 run()을 부른다. 지정하지 않은 파일을 읽으면 시험이 실패한다 */
function launch(argv, { environment = environmentText(SITE), schemaFile = schemaText, unreadable = null, extraFiles = {} } = {}) {
  const files = { [PATHS.script]: scriptText, [PATHS.schema]: schemaFile, [PATHS.environment]: environment, ...extraFiles };
  const readFile = (path) => {
    if (path === unreadable) throw new Error(`ENOENT: ${path}`);
    assert.ok(Object.hasOwn(files, path), `예상하지 못한 파일을 읽었습니다: ${path}`);
    return files[path];
  };
  return run(argv, { readFile, paths: PATHS });
}

/** 출력한 블록을 브라우저 콘솔에 붙여 넣은 것처럼 가짜 사이트에서 실행한다 */
async function paste(block, site) {
  const logs = [];
  const errors = [];
  const sandbox = { URL, fetch: site.fetch, location: { origin: ORIGIN }, console: { log: (text) => logs.push(String(text)), error: (...parts) => errors.push(parts.join(" ")) } };
  await vm.runInNewContext(`(async () => {\n${block}\n})()`, sandbox);
  assert.equal(logs.length, 1, "블록은 결과를 한 번만 출력한다");
  return { result: JSON.parse(logs[0]), errors };
}
const lineOf = (block, prefix) => block.split("\n").find((line) => line.startsWith(prefix));

test("앱 SITE_URL 읽기: 선언 모양이 달라도 읽고, 없으면 빈 글", () => {
  assert.equal(readSiteUrl('export const SITE_URL = "https://example.com/sites/hr";'), "https://example.com/sites/hr");
  assert.equal(readSiteUrl('export const SITE_URL: string = "https://example.com/sites/hr";'), "https://example.com/sites/hr");
  assert.equal(readSiteUrl('// export const SITE_URL = "x"\nexport  const  SITE_URL="https://example.com/a";'), "https://example.com/a");
  assert.equal(readSiteUrl('/* export const SITE_URL = "x"; */\nexport const SITE_URL = "https://example.com/b";'), "https://example.com/b");
  assert.equal(readSiteUrl('// export const SITE_URL = "x";'), "");
  assert.equal(readSiteUrl('export const COMMON_EXPLANATION_URL = SITE_URL;'), "");
  assert.equal(readSiteUrl(""), "");
  const real = readSiteUrl(readFileSync(resolve(root, "src/data/environment.ts"), "utf8"));
  assert.match(real, /^https:\/\/[^"\s]+$/, "실제 환경 파일에서 SITE_URL을 읽어야 한다(읽기 전용)");
});

const SITE_CASES = [
  ["https://example.com/sites/hr", true],
  ["https://example.com/sites/hr/", true],
  ["HTTPS://EXAMPLE.COM/Sites/HR", true],
  ["https://example.com/sites/hr?a=1#top", true],
  ["https://example.com:443/sites/hr", true],
  ["https://example.com/sites/h%72", true],
  ["  https://example.com/sites/hr  ", true],
  ["https://example.com/sites/hr2", false],
  ["https://example.com/sites/hr/Lists", false],
  ["https://example.com/", false],
  ["https://other.example.com/sites/hr", false],
  ["http://example.com/sites/hr", false],
  ["주소가 아님", false],
];

test("사이트 주소 비교 규칙: 도우미와 브라우저 스크립트(F5)가 같은 표에서 같은 결과를 낸다", async () => {
  const load = (site) => vm.runInNewContext(`(${scriptText})`, { URL, fetch: site.fetch, location: { origin: ORIGIN }, console: { error() {} } });
  for (const [value, same] of SITE_CASES) {
    assert.equal(normalizeSite(value) !== null && normalizeSite(value) === normalizeSite(SITE), same, `도우미: ${JSON.stringify(value)}`);
    const result = await load(fakeSite())({ schema: structuredClone(schema), siteUrl: SITE, expectedUser: USER, appSiteUrl: value });
    const app = result.siteCheck.compared.find((item) => item.name.startsWith("앱 SITE_URL"));
    assert.equal(app.same, same, `스크립트: ${JSON.stringify(value)}`);
  }
  assert.equal(normalizeSite(""), null);
  const empty = await load(fakeSite())({ schema: structuredClone(schema), siteUrl: SITE, expectedUser: USER, appSiteUrl: "  " });
  assert.equal(empty.siteCheck.compared.some((item) => item.name.startsWith("앱 SITE_URL")), false, "빈 값은 비교하지 않았다고 알린다");
  assert.ok(empty.siteCheck.notCompared.some((text) => text.startsWith("앱 SITE_URL")));
});

test("사용법이 틀리면 종료 코드 2와 사용법만 내고 블록은 만들지 않는다", () => {
  const cases = [
    [[], /--site 와 --user/],
    [["--site", SITE], /--site 와 --user/],
    [["--user", USER], /--site 와 --user/],
    [["--site", "http://example.com/sites/hr", "--user", USER], /https 주소여야 합니다/],
    [["--site", "주소가 아님", "--user", USER], /https 주소여야 합니다/],
    [["--site", SITE, "--user", "not-an-email"], /이메일 주소여야 합니다/],
    [[...BASE, "--bogus"], /알 수 없는 옵션입니다: --bogus/],
    [[...BASE, "--flow-site"], /--flow-site 뒤에 값이 필요합니다/],
    [["--site", "--user", USER], /--site 뒤에 값이 필요합니다/],
    [[...BASE, "extra"], /알 수 없는 옵션입니다: extra/],
  ];
  for (const [argv, message] of cases) {
    const outcome = launch(argv);
    assert.equal(outcome.code, 2, JSON.stringify(argv));
    assert.equal(outcome.stdout, "", `블록을 만들면 안 된다: ${JSON.stringify(argv)}`);
    assert.match(outcome.stderr, message, JSON.stringify(argv));
  }
  const help = launch(["--help"]);
  assert.equal(help.code, 0);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /사용: node backend\/provision_notice_lists_command\.js --site/);
  assert.match(help.stdout, /--apply\s+반영 블록을 만듭니다 \(기본은 확인 블록\)/);
});

test("파일을 읽을 수 없거나 앱 SITE_URL이 없으면 종료 코드 2", () => {
  for (const unreadable of [PATHS.script, PATHS.schema, PATHS.environment]) {
    const outcome = launch(BASE, { unreadable });
    assert.equal(outcome.code, 2, unreadable);
    assert.equal(outcome.stdout, "");
    assert.match(outcome.stderr, /파일을 읽을 수 없습니다: ENOENT/, unreadable);
  }
  const notJson = launch(BASE, { schemaFile: "{ not json" });
  assert.equal(notJson.code, 2);
  assert.match(notJson.stderr, /파일을 읽을 수 없습니다/);
  const noSite = launch(BASE, { environment: "export const OTHER = 1;\n" });
  assert.equal(noSite.code, 2);
  assert.equal(noSite.stdout, "");
  assert.match(noSite.stderr, /앱 SITE_URL을 읽을 수 없습니다/);
  const notScript = launch(BASE, { extraFiles: { [PATHS.script]: "const x = 1;" } });
  assert.equal(notScript.code, 2);
  assert.match(notScript.stderr, /async 함수 식으로 시작하지 않습니다/);
});

test("--schema · --environment 는 지정한 파일을 읽는다", () => {
  const customSchema = resolve("custom_schema.json");
  const customEnvironment = resolve("custom_environment.ts");
  const outcome = launch([...BASE, "--schema", "custom_schema.json", "--environment", "custom_environment.ts"], {
    extraFiles: { [customSchema]: schemaText, [customEnvironment]: environmentText(SITE) },
  });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.ok(outcome.stdout.includes("apply: false,"));
});

test("스키마에 문제가 있으면 블록을 만들지 않고 종료 코드 1", () => {
  const broken = structuredClone(schema);
  broken.lists[0].fields.push({ name: "Body", type: "Note", unique: true });
  for (const flags of [[], ["--apply"]]) {
    const outcome = launch([...BASE, ...flags], { schemaFile: JSON.stringify(broken) });
    assert.equal(outcome.code, 1, JSON.stringify(flags));
    assert.equal(outcome.stdout, "");
    assert.match(outcome.stderr, /스키마에 문제가 있어 블록을 만들지 않았습니다/);
    assert.match(outcome.stderr, /Note\) 열에는 인덱스를 걸 수 없어/);
  }
});

test("기본은 확인 블록(apply: false), --apply 를 붙일 때만 반영 블록(apply: true)이다", () => {
  const check = launch(BASE);
  assert.equal(check.code, 0, check.stderr);
  assert.equal(check.stderr, "");
  assert.match(check.stdout, /^\/\/ SharePoint 목록 만들기 — 확인 모드: 읽기만 하고 아무것도 바꾸지 않습니다\n/);
  assert.match(check.stdout, /\n {2}apply: false,\n/);
  assert.doesNotMatch(check.stdout, /\n {2}apply: true,\n/);
  assert.match(check.stdout, /allow pasting/);

  const apply = launch([...BASE, "--apply"]);
  assert.equal(apply.code, 0, apply.stderr);
  assert.equal(apply.stderr, "");
  assert.match(apply.stdout, /^\/\/ SharePoint 목록 만들기 — 반영 모드: 없는 목록 · 열 · 선택지를 SharePoint에 만듭니다\n/);
  assert.match(apply.stdout, /\n {2}apply: true,\n/);
  assert.doesNotMatch(apply.stdout, /\n {2}apply: false,\n/);

  assert.equal(launch(BASE).stdout, check.stdout, "같은 입력이면 같은 블록");
});

test("블록에는 스크립트 본문이 그대로 들어가고, 스키마 · 주소 · 계정은 한 줄 ASCII로 들어간다", () => {
  const outcome = launch([...BASE, "--flow-site", SITE]);
  assert.equal(outcome.code, 0, outcome.stderr);
  const block = outcome.stdout;
  assert.ok(block.includes(`await (\n${scriptText}\n)({\n`), "스크립트 본문이 그대로 들어간다");
  const schemaLine = lineOf(block, "  schema: ");
  assert.ok(schemaLine.endsWith(","));
  assert.match(schemaLine, /^[\x20-\x7e]*$/, "스키마 줄에는 ASCII만 있다(클립보드 · 터미널 인코딩이 한글을 깨도 이름이 바뀌지 않는다)");
  assert.deepEqual(JSON.parse(schemaLine.slice("  schema: ".length, -1)), schema, "되돌리면 스키마와 같다(한글 · 줄바꿈 포함)");
  for (const prefix of ["  siteUrl: ", "  expectedUser: ", "  appSiteUrl: ", "  flowSiteValue: ", "  apply: "]) {
    const line = lineOf(block, prefix);
    assert.ok(line, prefix);
    assert.match(line, /^[\x20-\x7e]*$/, prefix);
  }
  assert.deepEqual(JSON.parse(lineOf(block, "  siteUrl: ").slice("  siteUrl: ".length, -1)), SITE);
  assert.deepEqual(JSON.parse(lineOf(block, "  expectedUser: ").slice("  expectedUser: ".length, -1)), USER);
  assert.deepEqual(JSON.parse(lineOf(block, "  appSiteUrl: ").slice("  appSiteUrl: ".length, -1)), SITE);
  assert.deepEqual(JSON.parse(lineOf(block, "  flowSiteValue: ").slice("  flowSiteValue: ".length, -1)), SITE);
});

test("--flow-site 를 주지 않으면 flowSiteValue 줄이 없다 (솔루션을 가져오기 전)", () => {
  const outcome = launch(BASE);
  assert.equal(lineOf(outcome.stdout, "  flowSiteValue: "), undefined);
  assert.ok(lineOf(outcome.stdout, "  appSiteUrl: "));
});

test("한글이 든 주소도 이스케이프되어 되돌릴 수 있다", () => {
  const hangul = `${ORIGIN}/sites/인사`;
  const outcome = launch(["--site", hangul, "--user", USER, "--flow-site", hangul], { environment: environmentText(hangul) });
  assert.equal(outcome.code, 0, outcome.stderr);
  const line = lineOf(outcome.stdout, "  siteUrl: ");
  assert.match(line, /^[\x20-\x7e]*$/);
  assert.equal(JSON.parse(line.slice("  siteUrl: ".length, -1)), hangul);
});

test("사이트 일치 점검: 확인 모드는 어긋나도 블록을 만들되 크게 경고하고, 반영 모드는 블록을 만들지 않는다", () => {
  const other = "https://example.com/sites/other";
  const cases = [
    ["앱 SITE_URL이 다름", [...BASE], environmentText(other), /앱 SITE_URL\(src\/data\/environment\.ts\)이 --site와 다릅니다/],
    ["흐름 환경 변수가 다름", [...BASE, "--flow-site", other], environmentText(SITE), /흐름 환경 변수 cto_HRNoticeSite 값이 --site와 다릅니다/],
  ];
  for (const [name, argv, environment, message] of cases) {
    const check = launch(argv, { environment });
    assert.equal(check.code, 0, name);
    assert.match(check.stdout, /apply: false/, name);
    assert.match(check.stderr, /^⚠ 사이트 일치 점검: 어긋남이 있습니다/, name);
    assert.match(check.stderr, message, name);

    const apply = launch([...argv, "--apply"], { environment });
    assert.equal(apply.code, 1, name);
    assert.equal(apply.stdout, "", `${name}: 반영 블록을 만들면 안 된다`);
    assert.match(apply.stderr, /사이트 일치 점검에 실패해 반영 블록을 만들지 않았습니다/, name);
    assert.match(apply.stderr, message, name);
  }
  const both = launch([...BASE, "--flow-site", other, "--apply"], { environment: environmentText(other) });
  assert.equal(both.code, 1);
  assert.match(both.stderr, /앱 SITE_URL/);
  assert.match(both.stderr, /cto_HRNoticeSite/);

  const equivalent = launch(["--site", `${SITE}/`, "--user", USER, "--flow-site", "HTTPS://EXAMPLE.COM/Sites/HR", "--apply"]);
  assert.equal(equivalent.code, 0, "대소문자 · 끝 슬래시 차이는 같은 사이트");
});

test("도우미는 읽기만 한다: 가져오는 모듈은 파일 읽기 · 경로 · 주소 · 계획 도구뿐이고 네트워크 · 쓰기 · 프로세스 코드가 없다", () => {
  const imports = [...launcherSource.matchAll(/^import .+ from "(.+)";\r?$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ["node:fs", "node:path", "node:url", "./plan_notice_lists.js"]);
  assert.match(launcherSource, /import \{ readFileSync, realpathSync \} from "node:fs";/);
  assert.match(launcherSource, /import \{ dirname, resolve \} from "node:path";/);
  for (const forbidden of [/\bfetch\b/, /XMLHttpRequest/, /node:https?/, /node:net/, /node:dgram/, /child_process/, /\bwriteFile/, /\bappendFile/, /\bcreateWriteStream/, /\bunlink/, /\brmSync/, /\bmkdir/, /\brename/, /process\.env/, /\beval\b/, /new Function/]) {
    assert.doesNotMatch(launcherSource, forbidden);
  }
});

test("출력한 블록을 콘솔에 붙여 넣은 것처럼 실행: 확인 블록은 읽기만 하고, 반영 블록은 스키마대로 만들고, 한 번 더 붙이면 변화가 없다", async () => {
  const site = fakeSite();

  const checked = await paste(launch([...BASE, "--flow-site", SITE]).stdout, site);
  assert.equal(checked.result.mode, "dry-run");
  assert.equal(checked.result.ok, true);
  assert.equal(checked.result.siteCheck.ok, true);
  assert.deepEqual(checked.result.siteCheck.notCompared, []);
  assert.equal(checked.result.toAdd.lists.length, 3);
  assert.equal(checked.result.toAdd.columns.length, schema.lists.reduce((sum, list) => sum + list.fields.length, 0));
  assert.deepEqual(checked.result.written, []);
  assert.equal(site.writes().length, 0, "확인 블록은 쓰지 않는다");
  assert.equal(site.lists.length, 0);

  const applied = await paste(launch([...BASE, "--flow-site", SITE, "--apply"]).stdout, site);
  assert.equal(applied.result.mode, "apply");
  assert.equal(applied.result.ok, true);
  assert.match(applied.result.note, /반영하고 다시 읽어 확인했습니다/);
  assert.equal(site.lists.length, 3);
  assertSiteMatchesSchema(site, schema);

  const writesAfterFirst = site.writes().length;
  const again = await paste(launch([...BASE, "--flow-site", SITE, "--apply"]).stdout, site);
  assert.equal(again.result.ok, true);
  assert.deepEqual(again.result.toAdd, { lists: [], columns: [], choices: [] });
  assert.match(again.result.note, /추가할 것이 없어 아무것도 바꾸지 않았습니다/);
  assert.equal(site.writes().length, writesAfterFirst, "두 번째 반영 블록은 아무것도 쓰지 않는다");
  assertSiteMatchesSchema(site, schema);
});

test("블록의 사이트 일치 점검: 접속한 사이트가 다르면 반영 블록은 쓰기 없이 멈춘다", async () => {
  const wrongTab = fakeSite({ webUrl: `${ORIGIN}/sites/other` });
  const checked = await paste(launch(BASE).stdout, wrongTab);
  assert.equal(checked.result.ok, false);
  assert.equal(checked.result.siteCheck.ok, false);
  assert.ok(checked.errors.some((text) => text.includes("⚠")), "확인 모드는 크게 알린다");
  assert.equal(wrongTab.writes().length, 0);

  const site = fakeSite({ webUrl: `${ORIGIN}/sites/other` });
  await assert.rejects(paste(launch([...BASE, "--apply"]).stdout, site), /반영하지 않았습니다/);
  assert.equal(site.writes().length, 0);
  assert.equal(site.lists.length, 0);
});

test("buildBlock: 반영 여부를 직접 줘도 같은 모양이다 (apply 기본값은 false)", () => {
  const args = { script: scriptText, schema: { version: "x", lists: [] }, siteUrl: SITE, expectedUser: USER, appSiteUrl: SITE };
  assert.match(buildBlock(args), /\n {2}apply: false,\n/);
  assert.match(buildBlock({ ...args, apply: true }), /\n {2}apply: true,\n/);
  assert.match(buildBlock({ ...args, flowSiteValue: SITE }), /flowSiteValue: /);
  assert.ok(buildBlock(args).endsWith("}), null, 2));\n"));
});

test("명령줄로 실행: 도움말 · 사용법 오류 · 실제 앱 SITE_URL로 만든 확인 블록 · 반영 거부", () => {
  const exec = (argv) => spawnSync(process.execPath, [entry, ...argv], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, cwd: root });

  const help = exec(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /사용: node backend\/provision_notice_lists_command\.js/);

  const missing = exec([]);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /--site 와 --user/);

  const appSite = readSiteUrl(readFileSync(resolve(root, "src/data/environment.ts"), "utf8"));
  const check = exec(["--site", appSite, "--user", USER]);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stderr, "", "실제 SITE_URL과 같은 주소면 경고가 없다");
  assert.match(check.stdout, /^\/\/ SharePoint 목록 만들기 — 확인 모드/);
  assert.match(check.stdout, /\n {2}apply: false,\n/);
  assert.deepEqual(JSON.parse(lineOf(check.stdout, "  schema: ").slice("  schema: ".length, -1)), schema);

  const refused = exec(["--site", `${ORIGIN}/sites/hr`, "--user", USER, "--apply"]);
  assert.equal(refused.status, 1, "앱 SITE_URL과 다른 사이트로는 반영 블록을 만들지 않는다");
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /앱 SITE_URL\(src\/data\/environment\.ts\)이 --site와 다릅니다/);
});
