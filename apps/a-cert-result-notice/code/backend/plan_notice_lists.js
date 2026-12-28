// SharePoint 목록 만들기 계획 출력 (확인 모드)
// backend/notice_lists_schema.json을 실행할 때 읽어서, 어떤 목록과 열을 만들어야 하는지 글로 보여 주기만 한다.
// SharePoint나 네트워크에 연결하지 않고 아무것도 만들거나 바꾸지 않는다. 이 파일에는 연결하는 코드가 없고, 시험(tests/planNoticeLists.test.mjs)이 그것을 확인한다.
// 목록 이름 · 열 이름 · 개수는 스키마에서 읽는다. 이 파일에는 적지 않는다.
// 목록을 실제로 만드는 일은 사용자 승인 뒤에 따로 한다 (이 스크립트가 하지 않는다).
//
// 사용: node backend/plan_notice_lists.js [--schema <파일>] [--json]
// 종료 코드: 0 문제 없음 · 1 스키마에 문제가 있음 · 2 사용법이 틀렸거나 파일을 읽을 수 없음
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 열 형식. backend/provision_sharepoint.js가 만들 수 있는 형식과 같아야 한다 (시험이 맞는지 확인한다) */
export const FIELD_TYPES = ["Text", "Note", "Number", "DateTime", "Boolean", "Choice"];
/** 열 내부 이름 규칙. backend/provision_sharepoint.js와 같다 */
export const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
/** backend/provision_sharepoint.js가 만들 수 있는 목록 제목 */
const PROVISIONER_TITLE = /^CONTOSO_[A-Za-z]+$/;
/** 목록을 만들면 SharePoint가 기본으로 넣는 열. 새로 만들지 않고 필수·고유 설정만 맞춘다 */
const BUILTIN_COLUMNS = ["Title"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const DEFAULT_SCHEMA = resolve(dirname(fileURLToPath(import.meta.url)), "notice_lists_schema.json");

/** 스키마 → 만들 목록·열 계획. 스키마가 틀려도 던지지 않고 problems에 모아 돌려준다 */
export function planNoticeLists(schema) {
  const problems = [];
  const lists = [];
  const problem = (where, text) => problems.push(`${where}: ${text}`);
  if (!isObject(schema)) {
    problem("스키마", "JSON 객체가 아닙니다.");
    return finish();
  }
  if (typeof schema.version !== "string" || !schema.version.trim()) problem("스키마", "version이 없습니다.");
  if (!Array.isArray(schema.lists) || schema.lists.length === 0) {
    problem("스키마", "lists가 없거나 비었습니다.");
    return finish();
  }
  const titles = new Set();
  const urls = new Set();
  schema.lists.forEach((list, index) => {
    const label = `목록 ${index + 1}`;
    if (!isObject(list)) { problem(label, "목록 정의가 객체가 아닙니다."); return; }
    const title = typeof list.title === "string" ? list.title.trim() : "";
    const url = typeof list.url === "string" ? list.url.trim() : "";
    const where = title ? `${label} 「${title}」` : label;
    if (!title) problem(label, "title(목록 제목)이 없습니다.");
    else if (titles.has(title.toLowerCase())) problem(where, "다른 목록과 제목이 같습니다.");
    else titles.add(title.toLowerCase());
    if (!url) problem(where, "url(주소 이름)이 없습니다.");
    else if (/[\s/\\]/.test(url)) problem(where, `url(주소 이름)에 공백이나 슬래시가 있습니다: ${url}`);
    else if (urls.has(url.toLowerCase())) problem(where, `다른 목록과 주소 이름이 같습니다: ${url}`);
    else urls.add(url.toLowerCase());
    if (!Array.isArray(list.fields) || list.fields.length === 0) { problem(where, "fields(열 목록)가 없거나 비었습니다."); }
    const columns = [];
    const names = new Set();
    (Array.isArray(list.fields) ? list.fields : []).forEach((field, fieldIndex) => {
      const at = `${where} 열 ${fieldIndex + 1}`;
      if (!isObject(field)) { problem(at, "열 정의가 객체가 아닙니다."); return; }
      const name = typeof field.name === "string" ? field.name : "";
      const type = typeof field.type === "string" ? field.type : "";
      const fieldWhere = name ? `${where} 열 ${name}` : at;
      if (!name) problem(at, "name(열 이름)이 없습니다.");
      else if (!NAME_PATTERN.test(name)) problem(fieldWhere, "열 이름은 영문으로 시작하고 영문·숫자·밑줄만 쓸 수 있습니다 (만들기 스크립트의 규칙).");
      else if (names.has(name.toLowerCase())) problem(fieldWhere, "같은 목록에 이름이 같은 열이 있습니다 (대소문자 무시).");
      else names.add(name.toLowerCase());
      if (!FIELD_TYPES.includes(type)) problem(fieldWhere, `지원하지 않는 형식입니다: ${type || "(없음)"}. 가능한 형식: ${FIELD_TYPES.join(", ")}`);
      for (const flag of ["required", "unique", "indexed"]) {
        if (field[flag] !== undefined && typeof field[flag] !== "boolean") problem(fieldWhere, `${flag}는 true 또는 false여야 합니다.`);
      }
      const choices = Array.isArray(field.choices) ? field.choices : null;
      if (type === "Choice") {
        if (!choices || choices.length === 0) problem(fieldWhere, "선택 열인데 choices(선택지)가 없거나 비었습니다.");
        else if (choices.some((choice) => typeof choice !== "string" || !choice.trim())) problem(fieldWhere, "choices에 비었거나 글이 아닌 선택지가 있습니다.");
        else if (new Set(choices).size !== choices.length) problem(fieldWhere, "choices에 같은 선택지가 두 번 있습니다.");
      } else if (field.choices !== undefined) {
        problem(fieldWhere, "선택 열이 아닌데 choices가 있습니다.");
      }
      if (field.unique === true && type === "Note") problem(fieldWhere, "여러 줄 텍스트(Note) 열에는 인덱스를 걸 수 없어 고유 값으로 만들 수 없습니다.");
      if (field.indexed === true && type === "Note") problem(fieldWhere, "여러 줄 텍스트(Note) 열에는 인덱스를 걸 수 없습니다.");
      columns.push({
        name, type,
        required: field.required === true,
        unique: field.unique === true,
        indexed: field.indexed === true,
        choices: type === "Choice" && choices ? choices.map(String) : null,
        display: typeof field.display === "string" ? field.display : "",
        builtin: BUILTIN_COLUMNS.includes(name),
        needsIndex: field.unique === true || field.indexed === true,
      });
    });
    lists.push({ title, url, role: typeof list.role === "string" ? list.role : "", columns, createableByProvisioner: PROVISIONER_TITLE.test(title) });
  });
  return finish();

  function finish() {
    const columns = lists.flatMap((list) => list.columns);
    return {
      version: isObject(schema) && typeof schema.version === "string" ? schema.version : "",
      note: isObject(schema) && typeof schema.note === "string" ? schema.note : "",
      lists,
      totals: {
        lists: lists.length,
        columns: columns.length,
        required: columns.filter((column) => column.required).length,
        unique: columns.filter((column) => column.unique).length,
        choice: columns.filter((column) => column.type === "Choice").length,
      },
      problems,
    };
  }
}

const flagsOf = (column) => [
  column.required ? "필수" : "",
  column.unique ? "고유(인덱스 필요)" : "",
  column.indexed && !column.unique ? "인덱스" : "",
  column.builtin ? "SharePoint 기본 열" : "",
].filter(Boolean).join(" · ");

/** 계획 → 읽기 쉬운 글 */
export function renderPlan(plan, schemaLabel = "") {
  const out = [];
  out.push("SharePoint 목록 만들기 계획 — 확인 모드");
  out.push("  스키마 파일을 읽어 만들 목록과 열을 보여 줄 뿐입니다. SharePoint에 연결하지 않았고 아무것도 만들거나 바꾸지 않았습니다.");
  out.push("");
  if (schemaLabel) out.push(`스키마: ${schemaLabel}`);
  out.push(`버전: ${plan.version || "(없음)"}`);
  if (plan.note) out.push(`설명: ${plan.note}`);
  const t = plan.totals;
  out.push(`목록 ${t.lists}개 · 열 ${t.columns}개 (필수 ${t.required} · 고유 ${t.unique} · 선택 열 ${t.choice})`);
  plan.lists.forEach((list, index) => {
    out.push("", `[${index + 1}/${t.lists}] ${list.title || "(제목 없음)"}`);
    out.push(`  주소 이름: ${list.url || "(없음)"}`);
    if (list.role) out.push(`  역할: ${list.role}`);
    out.push(`  열 ${list.columns.length}개`);
    const nameWidth = Math.max(0, ...list.columns.map((column) => column.name.length));
    const typeWidth = Math.max(0, ...list.columns.map((column) => column.type.length));
    list.columns.forEach((column, i) => {
      const flags = flagsOf(column);
      out.push(`    ${String(i + 1).padStart(2)}. ${column.name.padEnd(nameWidth)}  ${column.type.padEnd(typeWidth)}${flags ? `  ${flags}` : ""}`);
      if (column.choices) out.push(`        선택지: ${column.choices.join(" / ")}`);
      if (column.display) out.push(`        설명: ${column.display}`);
    });
  });
  out.push("", "만들기 전에 확인할 것");
  out.push("  1. 목록 제목은 스키마에 적힌 그대로 만들어야 합니다. 앱과 흐름이 제목으로 목록을 찾습니다.");
  out.push("  2. 「고유」 열은 인덱스를 걸어야 값 중복을 막을 수 있으므로, 만들 때 인덱스와 고유 설정을 함께 해야 합니다.");
  out.push("  3. 대상자처럼 행이 많아질 수 있는 목록은 5,000행을 넘기 전에 흐름이 조회 조건으로 쓰는 열에 인덱스를 걸어야 합니다 (docs\\발송흐름_설계서.md 5-2절 「한계」 6번). 스키마에서 「인덱스」로 표시한 열은 만들 때 함께 겁니다.");
  const blocked = plan.lists.filter((list) => !list.createableByProvisioner).map((list) => list.title).filter(Boolean);
  if (blocked.length) {
    out.push(`  4. 위 목록 ${blocked.length}개의 제목은 CONTOSO_로 시작하지 않아 기존 backend\\provision_sharepoint.js(CONTOSO_ 자원만 허용)로는 만들 수 없습니다.`);
    out.push("     이 목록들은 backend\\provision_notice_lists_command.js가 만드는 붙여넣기용 스크립트(backend\\provision_notice_lists.js)로 만듭니다.");
    out.push("     그 스크립트도 기본은 확인 모드이고 반영 모드(--apply)에서만 씁니다. 순서와 승인 단계는 docs\\라이브_반영_절차.md를 봅니다.");
  }
  out.push("  목록을 실제로 만드는 일은 사용자 승인을 받은 뒤 따로 합니다. 이 스크립트는 만들지 않습니다.");
  if (plan.problems.length) {
    out.push("", `스키마의 문제 ${plan.problems.length}건 (고친 뒤 다시 실행하세요)`);
    plan.problems.forEach((text) => out.push(`  - ${text}`));
  } else {
    out.push("", "스키마의 문제: 없음");
  }
  return `${out.join("\n")}\n`;
}

const USAGE = [
  "SharePoint 목록 만들기 계획 출력 (확인 모드. 연결하지 않고 아무것도 만들지 않습니다)",
  "사용: node backend/plan_notice_lists.js [--schema <파일>] [--json]",
  "  --schema <파일>  읽을 스키마 JSON (기본: backend/notice_lists_schema.json)",
  "  --json           글 대신 JSON으로 출력",
  "  --help           이 도움말",
  "종료 코드: 0 문제 없음 · 1 스키마에 문제가 있음 · 2 사용법이 틀렸거나 파일을 읽을 수 없음",
  "",
].join("\n");

/** 명령줄 처리. 파일 읽기만 한다. { code, stdout, stderr }를 돌려주며 출력은 호출한 쪽이 한다 */
export function run(argv, { readFile = readFileSync, defaultSchema = DEFAULT_SCHEMA } = {}) {
  let schemaPath = defaultSchema;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { code: 0, stdout: USAGE, stderr: "" };
    if (arg === "--json") json = true;
    else if (arg === "--schema") {
      if (i + 1 >= argv.length) return { code: 2, stdout: "", stderr: `--schema 뒤에 파일 경로가 필요합니다.\n${USAGE}` };
      schemaPath = resolve(argv[(i += 1)]);
    } else return { code: 2, stdout: "", stderr: `알 수 없는 옵션입니다: ${arg}\n${USAGE}` };
  }
  let schema;
  try {
    schema = JSON.parse(String(readFile(schemaPath, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    return { code: 2, stdout: "", stderr: `스키마를 읽을 수 없습니다: ${schemaPath}\n  ${error instanceof Error ? error.message : String(error)}\n` };
  }
  const plan = planNoticeLists(schema);
  const stdout = json ? `${JSON.stringify({ schema: schemaPath, connected: false, ...plan }, null, 2)}\n` : renderPlan(plan, schemaPath);
  return { code: plan.problems.length ? 1 : 0, stdout, stderr: "" };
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
