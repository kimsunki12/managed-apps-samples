import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { FIELD_TYPES, NAME_PATTERN, planNoticeLists, renderPlan, run } from "../backend/plan_notice_lists.js";

// backend/plan_notice_lists.js: 목록 만들기 계획 출력(확인 모드).
// 스키마를 실행 시점에 읽어 보여 줄 뿐 SharePoint에 연결하지 않는다. 목록 이름 · 열 이름 · 개수를 코드에 적지 않았다는 것도 여기서 확인한다.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = resolve(root, "backend/plan_notice_lists.js");
const schemaPath = resolve(root, "backend/notice_lists_schema.json");
const realSchema = JSON.parse(readFileSync(schemaPath, "utf8"));
const scratch = mkdtempSync(join(tmpdir(), "plan-notice-lists-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// 실제 스키마와 이름도 개수도 다른 가상 스키마. 이름은 실제 스키마의 어떤 이름과도 겹치지 않게 지었다
const syntheticSchema = {
  version: "synthetic-v9",
  note: "시험용 가상 스키마",
  lists: [
    {
      title: "[Test] Alpha Items",
      url: "TestAlphaItems",
      role: "가상 목록 1",
      fields: [
        { name: "Zeta", type: "Text", required: true, unique: true, display: "첫 열" },
        { name: "Eta", type: "Number" },
        { name: "Theta", type: "Choice", choices: ["하나", "둘", "셋", "넷"], required: true },
        { name: "Iota", type: "Boolean" },
        { name: "Kappa", type: "DateTime", display: "날짜" },
        { name: "Lambda", type: "Note" },
        { name: "Mu_2", type: "Text" },
      ],
    },
    {
      title: "[Test] Beta Rows",
      url: "TestBetaRows",
      fields: [{ name: "Nu", type: "Text" }],
    },
  ],
};

const names = (schema) => schema.lists.flatMap((list) => [list.title, list.url, ...list.fields.map((field) => field.name)]);

test("실제 스키마: 목록 · 열 · 형식 · 필수 · 고유 · 선택지가 스키마와 그대로 같고 문제가 없다", () => {
  const plan = planNoticeLists(realSchema);
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.version, realSchema.version);
  assert.equal(plan.totals.lists, realSchema.lists.length);
  assert.deepEqual(plan.lists.map((list) => list.title), realSchema.lists.map((list) => list.title));
  realSchema.lists.forEach((list, index) => {
    const planned = plan.lists[index];
    assert.equal(planned.url, list.url);
    assert.equal(planned.role, list.role ?? "");
    assert.deepEqual(planned.columns.map((column) => column.name), list.fields.map((field) => field.name));
    list.fields.forEach((field, fieldIndex) => {
      const column = planned.columns[fieldIndex];
      assert.equal(column.type, field.type, `${list.title}.${field.name}`);
      assert.equal(column.required, field.required === true, `${list.title}.${field.name}`);
      assert.equal(column.unique, field.unique === true, `${list.title}.${field.name}`);
      assert.deepEqual(column.choices, field.type === "Choice" ? field.choices : null, `${list.title}.${field.name}`);
    });
  });
  const allFields = realSchema.lists.flatMap((list) => list.fields);
  assert.equal(plan.totals.columns, allFields.length);
  assert.equal(plan.totals.required, allFields.filter((field) => field.required === true).length);
  assert.equal(plan.totals.unique, allFields.filter((field) => field.unique === true).length);
  assert.equal(plan.totals.choice, allFields.filter((field) => field.type === "Choice").length);
});

test("실제 스키마: 출력 글에 모든 목록 제목 · 주소 이름 · 열 이름 · 선택지와 합계가 들어 있다", () => {
  const text = renderPlan(planNoticeLists(realSchema), "schema.json");
  const total = realSchema.lists.reduce((sum, list) => sum + list.fields.length, 0);
  assert.ok(text.includes(`목록 ${realSchema.lists.length}개 · 열 ${total}개`));
  for (const name of names(realSchema)) assert.ok(text.includes(name), `출력에 ${name}이(가) 없다`);
  for (const field of realSchema.lists.flatMap((list) => list.fields)) {
    if (field.type === "Choice") assert.ok(text.includes(field.choices.join(" / ")), `${field.name} 선택지`);
  }
  assert.match(text, /연결하지 않았고 아무것도 만들거나 바꾸지 않았습니다/);
  assert.match(text, /사용자 승인을 받은 뒤 따로 합니다/);
  assert.match(text, /스키마의 문제: 없음/);
});

test("이름도 개수도 다른 가상 스키마를 주면 그 이름과 개수가 그대로 나오고, 실제 스키마의 이름은 하나도 나오지 않는다 (하드코딩 없음)", () => {
  const plan = planNoticeLists(syntheticSchema);
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.totals.lists, 2);
  assert.equal(plan.totals.columns, 8);
  assert.equal(plan.totals.required, 2);
  assert.equal(plan.totals.unique, 1);
  assert.equal(plan.totals.choice, 1);
  const text = renderPlan(plan, "synthetic.json");
  for (const name of names(syntheticSchema)) assert.ok(text.includes(name), `출력에 ${name}이(가) 없다`);
  assert.ok(text.includes("목록 2개 · 열 8개 (필수 2 · 고유 1 · 선택 열 1)"));
  assert.ok(text.includes("하나 / 둘 / 셋 / 넷"));
  assert.ok(text.includes("버전: synthetic-v9"));
  const leftovers = names(realSchema).filter((name) => text.includes(name));
  assert.deepEqual(leftovers, [], "실제 스키마에만 있는 이름이 출력에 남아 있다");
});

test("Title은 SharePoint 기본 열로 표시하고, 고유 열에는 인덱스가 필요하다고 표시한다", () => {
  const schema = { version: "v", lists: [{ title: "T1", url: "u1", fields: [{ name: "Title", type: "Text", required: true, unique: true }, { name: "Other", type: "Text" }] }] };
  const plan = planNoticeLists(schema);
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.lists[0].columns[0].builtin, true);
  assert.equal(plan.lists[0].columns[0].needsIndex, true);
  assert.equal(plan.lists[0].columns[1].builtin, false);
  assert.equal(plan.lists[0].columns[1].needsIndex, false);
  assert.match(renderPlan(plan), /필수 · 고유\(인덱스 필요\) · SharePoint 기본 열/);
});

test("제목이 CONTOSO_로 시작하는 목록만 기존 만들기 스크립트로 만들 수 있다고 표시한다", () => {
  const ours = { version: "v", lists: [{ title: "CONTOSO_Lab", url: "a", fields: [{ name: "Title", type: "Text" }] }] };
  const plan = planNoticeLists(ours);
  assert.equal(plan.lists[0].createableByProvisioner, true);
  assert.doesNotMatch(renderPlan(plan), /CONTOSO_로 시작하지 않아/);
  const real = planNoticeLists(realSchema);
  assert.ok(real.lists.every((list) => list.createableByProvisioner === /^CONTOSO_[A-Za-z]+$/.test(list.title)));
});

// 스키마가 틀린 경우: 던지지 않고 문제로 모아서 알려 준다
const column = (extra) => ({ version: "v", lists: [{ title: "L", url: "l", fields: [{ name: "Title", type: "Text" }, extra] }] });
const invalidCases = [
  ["JSON 객체가 아님(null)", null, /JSON 객체가 아닙니다/],
  ["JSON 객체가 아님(배열)", [], /JSON 객체가 아닙니다/],
  ["JSON 객체가 아님(글)", "schema", /JSON 객체가 아닙니다/],
  ["version 없음", { lists: [{ title: "L", url: "l", fields: [{ name: "Title", type: "Text" }] }] }, /version이 없습니다/],
  ["lists 없음", { version: "v" }, /lists가 없거나 비었습니다/],
  ["lists 비어 있음", { version: "v", lists: [] }, /lists가 없거나 비었습니다/],
  ["목록 정의가 객체가 아님", { version: "v", lists: [null] }, /목록 정의가 객체가 아닙니다/],
  ["목록 제목 없음", { version: "v", lists: [{ url: "l", fields: [{ name: "Title", type: "Text" }] }] }, /title\(목록 제목\)이 없습니다/],
  ["목록 주소 이름 없음", { version: "v", lists: [{ title: "L", fields: [{ name: "Title", type: "Text" }] }] }, /url\(주소 이름\)이 없습니다/],
  ["목록 주소 이름에 공백", { version: "v", lists: [{ title: "L", url: "a b", fields: [{ name: "Title", type: "Text" }] }] }, /공백이나 슬래시/],
  ["열 목록 없음", { version: "v", lists: [{ title: "L", url: "l" }] }, /fields\(열 목록\)가 없거나 비었습니다/],
  ["목록 제목이 겹침(대소문자 무시)", { version: "v", lists: [{ title: "L", url: "a", fields: [{ name: "Title", type: "Text" }] }, { title: "l", url: "b", fields: [{ name: "Title", type: "Text" }] }] }, /다른 목록과 제목이 같습니다/],
  ["목록 주소 이름이 겹침", { version: "v", lists: [{ title: "A", url: "same", fields: [{ name: "Title", type: "Text" }] }, { title: "B", url: "SAME", fields: [{ name: "Title", type: "Text" }] }] }, /다른 목록과 주소 이름이 같습니다/],
  ["열 이름이 겹침(대소문자 무시)", column({ name: "title", type: "Text" }), /이름이 같은 열이 있습니다/],
  ["열 이름 규칙 위반(숫자로 시작)", column({ name: "1abc", type: "Text" }), /영문으로 시작하고 영문·숫자·밑줄만/],
  ["열 이름 규칙 위반(하이픈)", column({ name: "a-b", type: "Text" }), /영문으로 시작하고 영문·숫자·밑줄만/],
  ["열 이름 규칙 위반(한글)", column({ name: "한글", type: "Text" }), /영문으로 시작하고 영문·숫자·밑줄만/],
  ["열 이름 없음", column({ type: "Text" }), /name\(열 이름\)이 없습니다/],
  ["지원하지 않는 형식", column({ name: "A", type: "Lookup" }), /지원하지 않는 형식입니다: Lookup/],
  ["형식 없음", column({ name: "A" }), /지원하지 않는 형식입니다: \(없음\)/],
  ["선택 열에 선택지 없음", column({ name: "A", type: "Choice" }), /선택지\)가 없거나 비었습니다/],
  ["선택 열의 선택지가 비어 있음", column({ name: "A", type: "Choice", choices: [] }), /선택지\)가 없거나 비었습니다/],
  ["선택지에 빈 글", column({ name: "A", type: "Choice", choices: ["x", " "] }), /비었거나 글이 아닌 선택지/],
  ["선택지가 글이 아님", column({ name: "A", type: "Choice", choices: ["x", 2] }), /비었거나 글이 아닌 선택지/],
  ["선택지가 겹침", column({ name: "A", type: "Choice", choices: ["x", "x"] }), /같은 선택지가 두 번/],
  ["선택 열이 아닌데 선택지가 있음", column({ name: "A", type: "Text", choices: ["x"] }), /선택 열이 아닌데 choices가 있습니다/],
  ["required가 true/false가 아님", column({ name: "A", type: "Text", required: "yes" }), /required는 true 또는 false여야 합니다/],
  ["unique가 true/false가 아님", column({ name: "A", type: "Text", unique: 1 }), /unique는 true 또는 false여야 합니다/],
  ["여러 줄 텍스트 열을 고유로 지정", column({ name: "A", type: "Note", unique: true }), /Note\) 열에는 인덱스를 걸 수 없어/],
];
for (const [label, schema, pattern] of invalidCases) {
  test(`틀린 스키마(${label})는 던지지 않고 문제로 알린다`, () => {
    const plan = planNoticeLists(schema);
    assert.ok(plan.problems.length > 0, "문제가 있어야 한다");
    assert.ok(plan.problems.some((text) => pattern.test(text)), `기대한 문제가 없다: ${plan.problems.join(" | ")}`);
    const text = renderPlan(plan, "bad.json");
    assert.match(text, new RegExp(`스키마의 문제 ${plan.problems.length}건`));
  });
}

test("지원하는 열 형식과 열 이름 규칙은 backend/provision_sharepoint.js와 같다 (한쪽만 바뀌면 여기서 걸린다)", () => {
  const source = readFileSync(resolve(root, "backend/provision_sharepoint.js"), "utf8");
  const block = source.match(/const options = \{([\s\S]*?)\n\s*\};/);
  assert.ok(block, "provision_sharepoint.js에서 options 정의를 찾지 못했다");
  const provisionerTypes = [...block[1].matchAll(/^\s*([A-Za-z]+):/gm)].map((match) => match[1]);
  assert.deepEqual([...FIELD_TYPES].sort(), provisionerTypes.sort());
  assert.ok(source.includes(NAME_PATTERN.source), "열 이름 규칙이 provision_sharepoint.js와 다르다");
});

test("이 스크립트에는 네트워크 · 프로세스 · 파일 쓰기 코드가 없고, 가져오는 것은 파일 읽기 · 경로 · 주소 변환뿐이다", () => {
  const source = readFileSync(scriptPath, "utf8");
  const imports = [...source.matchAll(/^import\s+(.+?)\s+from\s+"([^"]+)";/gm)].map((match) => [match[2], match[1].replace(/[{}\s]/g, "").split(",").sort()]);
  assert.deepEqual(imports, [
    ["node:fs", ["readFileSync", "realpathSync"]],
    ["node:path", ["dirname", "resolve"]],
    ["node:url", ["fileURLToPath"]],
  ]);
  const code = source.replace(/\/\/.*$/gm, "");
  for (const word of ["fetch(", "XMLHttpRequest", "WebSocket", "http.request", "https.request", "child_process", "process.env", "writeFile", "appendFile", "createWriteStream", "mkdir", "unlink", "rmSync", "rename(", "import("]) {
    assert.ok(!code.includes(word), `${word}이(가) 있다`);
  }
});

test("run(): 파일 읽기만 하고 BOM이 있어도 읽으며, 문제가 있으면 코드 1로 알리되 계획은 그대로 보여 준다", () => {
  const reads = [];
  const readFile = (path, encoding) => { reads.push([path, encoding]); return `\uFEFF${JSON.stringify(syntheticSchema)}`; };
  const ok = run(["--schema", "x.json"], { readFile });
  assert.equal(ok.code, 0);
  assert.equal(ok.stderr, "");
  assert.deepEqual(reads, [[resolve("x.json"), "utf8"]]);
  assert.ok(ok.stdout.includes("[Test] Alpha Items"));

  const bad = run(["--schema", "x.json"], { readFile: () => JSON.stringify(column({ name: "A", type: "Lookup" })) });
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /목록 1개 · 열 2개/);
  assert.match(bad.stdout, /스키마의 문제 1건/);

  const json = run(["--json"], { readFile: () => JSON.stringify(syntheticSchema), defaultSchema: "d.json" });
  const parsed = JSON.parse(json.stdout);
  assert.equal(json.code, 0);
  assert.equal(parsed.connected, false);
  assert.equal(parsed.lists.length, 2);
  assert.deepEqual(parsed.problems, []);
});

test("run(): 파일이 없거나 JSON이 아니면 코드 2, 알 수 없는 옵션 · --schema 값 누락도 코드 2, --help는 코드 0", () => {
  const missing = run(["--schema", "none.json"], { readFile: () => { throw new Error("ENOENT: no such file"); } });
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /스키마를 읽을 수 없습니다/);
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(missing.stdout, "");
  const notJson = run([], { readFile: () => "not json", defaultSchema: "d.json" });
  assert.equal(notJson.code, 2);
  assert.equal(run(["--bogus"]).code, 2);
  assert.match(run(["--bogus"]).stderr, /알 수 없는 옵션입니다: --bogus/);
  assert.equal(run(["--schema"]).code, 2);
  const help = run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /연결하지 않고 아무것도 만들지 않습니다/);
});

const runCli = (args, cwd = scratch) => spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: "utf8", timeout: 30000 });

test("명령줄: 다른 폴더에서 실행해도 기본 스키마(backend/notice_lists_schema.json)를 읽고, 코드 0과 목록 제목을 출력한다", () => {
  const result = runCli([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const list of realSchema.lists) assert.ok(result.stdout.includes(list.title), list.title);
  assert.match(result.stdout, /연결하지 않았고/);
});

test("명령줄: --json은 JSON으로 출력하고 connected가 false다", () => {
  const result = runCli(["--json"]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.connected, false);
  assert.equal(parsed.lists.length, realSchema.lists.length);
  assert.equal(parsed.totals.columns, realSchema.lists.reduce((sum, list) => sum + list.fields.length, 0));
});

test("명령줄: --schema로 준 가상 스키마의 이름과 개수가 그대로 나오고, 스키마가 틀리면 코드 1, 없는 파일이면 코드 2", () => {
  const good = join(scratch, "good.json");
  writeFileSync(good, JSON.stringify(syntheticSchema));
  const ok = runCli(["--schema", good]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes("목록 2개 · 열 8개"));
  assert.ok(ok.stdout.includes("[Test] Beta Rows"));

  const bad = join(scratch, "bad.json");
  writeFileSync(bad, JSON.stringify(column({ name: "A", type: "Lookup" })));
  const failed = runCli(["--schema", bad]);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /스키마의 문제 1건/);

  const none = runCli(["--schema", join(scratch, "none.json")]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /스키마를 읽을 수 없습니다/);
});

test("가져오기만 하면 아무것도 출력하거나 실행하지 않는다 (직접 실행할 때만 동작)", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `import ${JSON.stringify(new URL(`file:///${scriptPath.replace(/\\/g, "/")}`).href)}; console.log("loaded");`], { cwd: scratch, encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "loaded");
});
