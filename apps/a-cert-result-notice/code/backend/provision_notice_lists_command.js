// SharePoint 목록 만들기 도우미 (확인 모드가 기본)
// backend/provision_notice_lists.js(브라우저 콘솔용 async 함수)에 스키마 · 사이트 · 앱 SITE_URL을 채워 붙여 넣을 한 덩어리로 출력한다.
// Node는 SharePoint에 로그인할 수 없으므로 여기서는 연결하지 않는다. 이 파일에는 네트워크 코드가 없고, 시험(tests/provisionNoticeListsCommand.test.mjs)이 그것을 확인한다.
// 출력 블록을 승인된 SharePoint 사이트 탭의 브라우저 콘솔에 붙여 넣으면 그 탭의 로그인 세션으로 실행된다.
// 앱 SITE_URL은 src/data/environment.ts에서 읽기만 한다 (앱 파일을 고치지 않는다).
// --apply 를 붙였을 때만 반영 모드(apply: true) 블록을 만든다. 이 파일은 어느 쪽이든 아무것도 만들거나 바꾸지 않는다.
// 스키마는 \uXXXX 로 바꿔 한 줄 ASCII로 넣는다: 클립보드나 터미널 인코딩이 한글을 깨뜨려도 SharePoint에 쓰는 이름 · 선택지가 바뀌지 않게 한다.
//
// 사용: node backend/provision_notice_lists_command.js --site <사이트 주소> --user <로그인 계정> [--flow-site <흐름 환경 변수 cto_HRNoticeSite 값>] [--apply]
// 종료 코드: 0 블록을 만들었음 · 1 스키마에 문제가 있거나 반영 모드에서 사이트가 어긋남(블록을 만들지 않음) · 2 사용법이 틀렸거나 파일을 읽을 수 없음
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planNoticeLists } from "./plan_notice_lists.js";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATHS = {
  script: resolve(here, "provision_notice_lists.js"),
  schema: resolve(here, "notice_lists_schema.json"),
  environment: resolve(here, "..", "src", "data", "environment.ts"),
};
const SITE_URL_PATTERN = /^\s*export\s+const\s+SITE_URL\s*(?::\s*string\s*)?=\s*"([^"]+)"/m;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 앱 환경 설정 파일에서 SITE_URL 값을 읽는다(주석 처리된 선언은 무시). 없으면 빈 글 */
export function readSiteUrl(text) {
  const match = SITE_URL_PATTERN.exec(String(text).replace(/\/\*[\s\S]*?\*\//g, ""));
  return match ? match[1] : "";
}

/** 사이트 주소 비교용 정규화(https만 · 호스트와 경로 대소문자 무시 · 끝 슬래시 · 쿼리 · 해시 무시). 읽을 수 없으면 null. 브라우저 스크립트의 규칙과 같다 */
export function normalizeSite(value) {
  try {
    const parsed = new URL(String(value).trim());
    if (parsed.protocol !== "https:") return null;
    return `${parsed.origin}${decodeURIComponent(parsed.pathname).replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return null;
  }
}

const toAscii = (text) => text.replace(/[^\u0020-\u007e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
const quote = (value) => toAscii(JSON.stringify(String(value)));

/** 붙여 넣을 블록. 앞의 주석은 안내이고, 본문은 console.log(JSON.stringify(await (스크립트)({...}), null, 2)) 한 문장이다 */
export function buildBlock({ script, schema, siteUrl, expectedUser, appSiteUrl, flowSiteValue = "", apply = false }) {
  const header = [
    `// SharePoint 목록 만들기 — ${apply ? "반영 모드: 없는 목록 · 열 · 선택지를 SharePoint에 만듭니다" : "확인 모드: 읽기만 하고 아무것도 바꾸지 않습니다"}`,
    "// 1) 승인된 SharePoint 사이트를 로그인한 탭으로 열고, F12 → 콘솔에 이 블록 전체를 붙여 넣습니다 (붙여넣기가 막히면 콘솔에 allow pasting 을 입력).",
    "// 2) 결과 JSON이 콘솔에 출력됩니다. ok · problems · warnings · siteCheck · toAdd · written을 확인합니다.",
    apply
      ? "// 3) 승인된 뒤에만 실행합니다. 같은 블록을 다시 실행해도 이미 있는 것은 건너뜁니다."
      : "// 3) 이 블록은 몇 번 실행해도 아무것도 바꾸지 않습니다. 반영 블록은 --apply 를 붙여 따로 만듭니다.",
  ];
  const args = [
    `  schema: ${toAscii(JSON.stringify(schema))},`,
    `  siteUrl: ${quote(siteUrl)},`,
    `  expectedUser: ${quote(expectedUser)},`,
    `  appSiteUrl: ${quote(appSiteUrl)},`,
    ...(flowSiteValue ? [`  flowSiteValue: ${quote(flowSiteValue)},`] : []),
    `  apply: ${apply ? "true" : "false"},`,
  ];
  return `${header.join("\n")}\nconsole.log(JSON.stringify(await (\n${script}\n)({\n${args.join("\n")}\n}), null, 2));\n`;
}

const USAGE = [
  "SharePoint 목록 만들기 도우미 (브라우저 콘솔에 붙여 넣을 블록을 출력합니다. 이 도우미는 연결하지 않고 아무것도 만들지 않습니다)",
  "사용: node backend/provision_notice_lists_command.js --site <사이트 주소> --user <로그인 계정> [--flow-site <값>] [--apply]",
  "  --site <주소>       목록을 만들 SharePoint 사이트 주소 (https)",
  "  --user <이메일>     그 사이트에 로그인한 계정. 다르면 스크립트가 멈춥니다",
  "  --flow-site <값>    흐름 환경 변수 cto_HRNoticeSite의 현재 값 (솔루션을 가져오기 전에는 생략)",
  "  --apply             반영 블록을 만듭니다 (기본은 확인 블록). 반영 모드는 앱 SITE_URL과 사이트가 같을 때만 만듭니다",
  "  --schema <파일>     스키마 JSON (기본: backend/notice_lists_schema.json)",
  "  --environment <파일> 앱 SITE_URL을 읽을 파일 (기본: src/data/environment.ts, 읽기만 합니다)",
  "  --help              이 도움말",
  "종료 코드: 0 블록을 만들었음 · 1 스키마에 문제가 있거나 반영 모드에서 사이트가 어긋남 · 2 사용법이 틀렸거나 파일을 읽을 수 없음",
  "",
].join("\n");

const fail = (code, text, withUsage = false) => ({ code, stdout: "", stderr: `${text}\n${withUsage ? USAGE : ""}` });
const readText = (readFile, path) => String(readFile(path, "utf8")).replace(/^\uFEFF/, "");

/** 명령줄 처리. 파일 읽기만 한다. { code, stdout, stderr }를 돌려주며 출력은 호출한 쪽이 한다 */
export function run(argv, { readFile = readFileSync, paths = DEFAULT_PATHS } = {}) {
  const options = { site: "", user: "", flowSite: "", apply: false, schema: paths.schema, environment: paths.environment };
  const valueOptions = { "--site": "site", "--user": "user", "--flow-site": "flowSite", "--schema": "schema", "--environment": "environment" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { code: 0, stdout: USAGE, stderr: "" };
    if (arg === "--apply") options.apply = true;
    else if (Object.hasOwn(valueOptions, arg)) {
      if (i + 1 >= argv.length || String(argv[i + 1]).startsWith("--")) return fail(2, `${arg} 뒤에 값이 필요합니다.`, true);
      const value = argv[(i += 1)];
      options[valueOptions[arg]] = arg === "--schema" || arg === "--environment" ? resolve(value) : value;
    } else return fail(2, `알 수 없는 옵션입니다: ${arg}`, true);
  }
  if (!options.site || !options.user) return fail(2, "--site 와 --user 가 모두 필요합니다.", true);
  if (normalizeSite(options.site) === null) return fail(2, `--site는 https 주소여야 합니다: ${options.site}`);
  if (!EMAIL_PATTERN.test(options.user)) return fail(2, "--user는 이메일 주소여야 합니다.");

  let script;
  let schema;
  let environment;
  try {
    script = readText(readFile, paths.script).replace(/\r\n/g, "\n").trim();
    schema = JSON.parse(readText(readFile, options.schema));
    environment = readText(readFile, options.environment);
  } catch (error) {
    return fail(2, `파일을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!script.startsWith("async (")) return fail(2, "provision_notice_lists.js가 async 함수 식으로 시작하지 않습니다.");
  const appSiteUrl = readSiteUrl(environment);
  if (!appSiteUrl) return fail(2, `앱 SITE_URL을 읽을 수 없습니다: ${options.environment}`);

  const plan = planNoticeLists(schema);
  if (plan.problems.length) {
    return fail(1, `스키마에 문제가 있어 블록을 만들지 않았습니다 (${plan.problems.length}건)\n${plan.problems.map((text) => `  - ${text}`).join("\n")}`);
  }

  const here = normalizeSite(options.site);
  const mismatches = [];
  if (normalizeSite(appSiteUrl) !== here) mismatches.push(`앱 SITE_URL(src/data/environment.ts)이 --site와 다릅니다: ${appSiteUrl} ≠ ${options.site}`);
  if (options.flowSite && normalizeSite(options.flowSite) !== here) mismatches.push(`흐름 환경 변수 cto_HRNoticeSite 값이 --site와 다릅니다: ${options.flowSite} ≠ ${options.site}`);
  if (mismatches.length && options.apply) {
    return fail(1, `사이트 일치 점검에 실패해 반영 블록을 만들지 않았습니다\n${mismatches.map((text) => `  - ${text}`).join("\n")}`);
  }
  const warning = mismatches.length
    ? `⚠ 사이트 일치 점검: 어긋남이 있습니다 (확인 모드라 블록은 만들었습니다. 반영 블록은 이 어긋남을 해결해야 만들어집니다)\n${mismatches.map((text) => `  - ${text}`).join("\n")}\n`
    : "";
  return {
    code: 0,
    stdout: buildBlock({
      script, schema, siteUrl: options.site, expectedUser: options.user, appSiteUrl, flowSiteValue: options.flowSite, apply: options.apply,
    }),
    stderr: warning,
  };
}

const invokedDirectly = (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1] ?? "")); } catch { return false; }
})();
if (invokedDirectly) {
  const { code, stdout, stderr } = run(process.argv.slice(2));
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = code;
}
