// 결과 파일을 조각으로 올린 실행의 읽기 (src/data/resultChunks.ts). 수십 명 이하 규모의 안전망이며, 조각 모양은 스킬의 result_chunks.py가 만든 것과 맞춘다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createResultReader, parseChunkManifest, resetResultChunkCache, responseJson, responseTexts, sha256Hex, type ResultFileReaders } from "../src/data/resultChunks.ts";
import { isNotFoundError } from "../src/data/resultIndex.ts";

const RUN = "11111111-2222-4333-8444-555555555555";
const KEY = "2027-1";
const SCRIPT = fileURLToPath(new URL("../agents/certification-operations/behaviors/contoso-processing/scripts/result_chunks.py", import.meta.url));

const people = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `P${String(index).padStart(16, "0")}`, name: `응시자${index}`, review: { required: index % 5 === 0 }, isVibeTrack: false, certBonus: index % 7 === 0 ? 1 : 0,
  skills: Array.from({ length: 12 }, (__, skill) => ({ title: `스킬 ${skill}`, comment: "문항 근거 설명 ".repeat(160) + `🙂${index}` })),
}));
const normalizedText = (count: number) => JSON.stringify({ runId: RUN, batchKey: KEY, candidates: people(count) });
const diagnosticsText = (count: number) => JSON.stringify({ drafts: people(count).map(p => ({ employeeId: p.id, summary: "요약 ".repeat(80) })) });

interface Folder { files: Map<string, string>; calls: string[] }
function pythonSplit(normalized: string, diagnostics: string): Folder {
  const dir = mkdtempSync(join(tmpdir(), "chunks-"));
  try {
    writeFileSync(join(dir, "n.json"), normalized, "utf8");
    writeFileSync(join(dir, "d.json"), diagnostics, "utf8");
    const out = spawnSync("python", [SCRIPT, "split", "--normalized", join(dir, "n.json"), "--diagnostics", join(dir, "d.json"),
      "--run-id", RUN, "--batch-key", KEY, "--output-dir", join(dir, "out")], { encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
    assert.equal(out.status, 0, out.stderr);
    const files = new Map<string, string>();
    for (const name of readdirSync(join(dir, "out"))) files.set(name, readFileSync(join(dir, "out", name), "utf8"));
    return { files, calls: [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const missing = (name: string) => new Error(`SharePoint HTTP: 404 ${name}`);
function readersOf(folder: Folder, extra: { single?: Map<string, string> } = {}): ResultFileReaders {
  return {
    async json(name) {
      folder.calls.push(`json:${name}`);
      const text = extra.single?.get(name) ?? folder.files.get(name);
      if (text === undefined) throw missing(name);
      return JSON.parse(text);
    },
    async raw(name) {
      folder.calls.push(`raw:${name}`);
      const text = folder.files.get(name);
      if (text === undefined) throw missing(name);
      return text;
    },
  };
}

const normalized = normalizedText(31);
const diagnostics = diagnosticsText(31);
const folder = pythonSplit(normalized, diagnostics);

test("31명 규모(약 수백 KB)가 여러 조각으로 갈라지고, 파이썬이 만든 명세를 앱이 그대로 읽는다", () => {
  assert.ok(normalized.length > 300_000);
  const manifest = parseChunkManifest(JSON.parse(folder.files.get("result-chunks.json")!), RUN, KEY);
  assert.ok(manifest.files.normalized.parts.length >= 5);
  assert.equal(manifest.files.normalized.size, new TextEncoder().encode(normalized).length);
  assert.equal(manifest.summary?.candidateCount, 31);
  assert.equal(manifest.summary?.reviewTargetCount, people(31).filter(p => p.review.required || p.certBonus > 0).length);
});

test("조각만 있는 실행은 단일 파일이 없을 때 조각을 합쳐 원본과 같은 JSON을 돌려준다", async () => {
  resetResultChunkCache();
  const read = createResultReader(readersOf({ ...folder, calls: [] }), KEY, RUN);
  assert.deepEqual(await read("normalized.json"), JSON.parse(normalized));
  assert.deepEqual(await read("diagnostics.json"), JSON.parse(diagnostics));
});

test("단일 파일이 있으면 조각을 읽지 않는다 (기존 단일 파일 실행과 같은 동작). 처음엔 명세 · 색인을 함께 물어보고, 다음부터는 단일 파일만 읽는다", async () => {
  resetResultChunkCache();
  const calls: string[] = [];
  const read = createResultReader(readersOf({ files: folder.files, calls }, { single: new Map([["normalized.json", normalized], ["diagnostics.json", diagnostics]]) }), KEY, RUN);
  assert.deepEqual(await read("normalized.json"), JSON.parse(normalized));
  assert.equal(calls[0], "json:normalized.json");
  assert.ok(!calls.some(c => c.startsWith("raw:")), `조각은 받지 않는다: ${calls.join(",")}`);
  calls.length = 0;
  assert.deepEqual(await read("diagnostics.json"), JSON.parse(diagnostics));
  assert.deepEqual(calls, ["json:diagnostics.json"], "단일 파일로 확인된 실행은 단일 파일만 읽는다");
});

test("단일 파일도 조각 명세도 없으면 단일 파일 읽기 오류를 그대로 던진다", async () => {
  resetResultChunkCache();
  const read = createResultReader(readersOf({ files: new Map(), calls: [] }), KEY, RUN);
  await assert.rejects(read("normalized.json"), /404 normalized\.json/);
});

test("조각 방식으로 확인된 실행은 다음 읽기부터 단일 파일을 먼저 찾지 않고, 합친 글자는 명세가 같으면 다시 받지 않는다", async () => {
  resetResultChunkCache();
  const first: string[] = [];
  await createResultReader(readersOf({ files: folder.files, calls: first }), KEY, RUN)("normalized.json");
  assert.equal(first[0], "json:normalized.json");
  const second: string[] = [];
  const value = await createResultReader(readersOf({ files: folder.files, calls: second }), KEY, RUN)("normalized.json");
  assert.deepEqual(value, JSON.parse(normalized));
  assert.deepEqual(second, ["json:result-chunks.json"]);
});

test("합쳐 읽은 JSON은 명세가 같으면 다시 해석하지 않고 같은 값을 돌려준다", async () => {
  resetResultChunkCache();
  const calls: string[] = [];
  const first = await createResultReader(readersOf({ files: folder.files, calls }), KEY, RUN)("normalized.json");
  const again = await createResultReader(readersOf({ files: folder.files, calls }), KEY, RUN)("normalized.json");
  assert.equal(again, first);
  const rawReads = calls.filter(call => call.startsWith("raw:")).length;
  await createResultReader(readersOf({ files: folder.files, calls }), KEY, RUN)("normalized.json");
  assert.equal(calls.filter(call => call.startsWith("raw:")).length, rawReads, "조각을 다시 내려받지 않습니다");
});

test("명세가 바뀌면(같은 실행에 다시 올림) 합친 글자를 새로 읽는다", async () => {
  resetResultChunkCache();
  await createResultReader(readersOf({ files: folder.files, calls: [] }), KEY, RUN)("normalized.json");
  const other = pythonSplit(normalizedText(12), diagnosticsText(12));
  const value = await createResultReader(readersOf({ files: other.files, calls: [] }), KEY, RUN)("normalized.json") as { candidates: unknown[] };
  assert.equal(value.candidates.length, 12);
});

test("조각 하나가 바뀌거나 빠지면 던진다", async () => {
  resetResultChunkCache();
  const tampered = new Map(folder.files);
  const name = "normalized.part0002.txt";
  tampered.set(name, tampered.get(name)!.replace("스킬", "스컬"));
  await assert.rejects(createResultReader(readersOf({ files: tampered, calls: [] }), KEY, RUN)("normalized.json"), /명세와 다릅니다/);
  resetResultChunkCache();
  const lost = new Map(folder.files);
  lost.delete(name);
  await assert.rejects(createResultReader(readersOf({ files: lost, calls: [] }), KEY, RUN)("normalized.json"), /404/);
});

test("다른 실행·회차의 명세는 받아들이지 않는다", async () => {
  resetResultChunkCache();
  const manifest = JSON.parse(folder.files.get("result-chunks.json")!);
  assert.throws(() => parseChunkManifest(manifest, "99999999-2222-4333-8444-555555555555", KEY), /회차·실행/);
  assert.throws(() => parseChunkManifest(manifest, RUN, "2027-2"), /회차·실행/);
  assert.throws(() => parseChunkManifest({ ...manifest, schemaVersion: "other" }, RUN, KEY), /형식 버전/);
  const unrelated = new Map<string, string>([["result-chunks.json", JSON.stringify({ candidates: [] })]]);
  await assert.rejects(createResultReader(readersOf({ files: unrelated, calls: [] }), KEY, RUN)("normalized.json"), /404 normalized\.json/);
  const other = new Map(folder.files);
  other.set("result-chunks.json", JSON.stringify({ ...manifest, runId: "99999999-2222-4333-8444-555555555555" }));
  await assert.rejects(createResultReader(readersOf({ files: other, calls: [] }), KEY, RUN)("normalized.json"), /회차·실행/);
});

test("조각 읽기 응답이 {statusCode, body} 껍질이거나 바이트여도 읽고, 오류 상태는 던진다", async () => {
  resetResultChunkCache();
  const wrapped: ResultFileReaders = {
    json: readersOf({ files: folder.files, calls: [] }).json,
    raw: async name => (name.endsWith("1.txt") ? new TextEncoder().encode(folder.files.get(name)!) : { statusCode: 200, body: folder.files.get(name) }),
  };
  assert.deepEqual(await createResultReader(wrapped, KEY, RUN)("normalized.json"), JSON.parse(normalized));
  resetResultChunkCache();
  const failing: ResultFileReaders = { ...wrapped, raw: async () => ({ statusCode: 503, body: "busy" }) };
  await assert.rejects(createResultReader(failing, KEY, RUN)("normalized.json"), /HTTP 503/);
});

test("sha256Hex는 알려진 값과 같다", async () => {
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

// ---------- JSON 읽기 응답 풀이 (readRunJson · 규칙 파일 · 결과 읽기 공통) ----------
test("responseJson은 글자 · BOM · 바이트 · ArrayBuffer · {statusCode, body} · base64 {\"$content\"} 껍질을 겹쳐 와도 같은 값으로 푼다", () => {
  const value = { schemaVersion: "contoso-result-index-v2", 이름: "한글 🙂", list: [1, 2] };
  const text = JSON.stringify(value);
  const bytes = new TextEncoder().encode(text);
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]);
  const b64 = (view: Uint8Array) => Buffer.from(view).toString("base64");
  const shapes: [string, unknown][] = [
    ["글자", text], ["BOM 글자", `\uFEFF${text}`], ["바이트", bytes], ["BOM 바이트", bom], ["ArrayBuffer", bytes.buffer.slice(0)],
    ["껍질+글자", { statusCode: 200, body: text }], ["껍질+바이트", { statusCode: 200, body: bytes }],
    ["base64", { "$content-type": "application/octet-stream", "$content": b64(bytes) }],
    ["base64+BOM", { "$content-type": "application/octet-stream", "$content": b64(bom) }],
    ["껍질+base64", { statusCode: 200, body: { "$content-type": "application/octet-stream", "$content": b64(bytes) } }],
    ["base64 껍질을 글자로", JSON.stringify({ "$content-type": "application/octet-stream", "$content": b64(bytes) })],
    ["JSON 글자로 한 번 더 싼 것", JSON.stringify(text)],
    ["이미 해석된 값", value],
  ];
  for (const [label, raw] of shapes) assert.deepStrictEqual(responseJson(raw, "result-index.json"), value, label);
  assert.deepStrictEqual(responseJson([1, 2], "x.json"), [1, 2]);
  assert.equal(responseJson(JSON.stringify("평문"), "x.json"), "평문");
});

test("responseJson 오류는 파일 이름과 원인을 보이고, 404는 「파일 없음」으로 알아본다", () => {
  assert.throws(() => responseJson(new Uint8Array([0xff]), "a.json"), /a\.json UTF-8/);
  assert.throws(() => responseJson("{", "a.json"), /^Error: a\.json: /);
  assert.throws(() => responseJson({ statusCode: 404, body: {} }, "a.json"), /a\.json: HTTP 404/);
  assert.throws(() => responseJson({ "$content": "@@@" }, "a.json"), /a\.json base64/);
  assert.ok(isNotFoundError(new Error("a.json: HTTP 404")));
  assert.ok(isNotFoundError(new Error("SharePoint HTTP 404: File Not Found. result-index.json does not exist.")));
  assert.ok(isNotFoundError(new Error("SharePoint HTTP: 404 result-index.json")));
  assert.ok(!isNotFoundError(new Error("SharePoint HTTP 503 throttled")));
  assert.ok(!isNotFoundError(new Error("result-index.json UTF-8: The encoded data was not valid")));
});

test("조각 글자 후보(responseTexts)도 base64 {\"$content\"} 껍질을 푼다", () => {
  const text = "조각 글자 🙂";
  const candidates = responseTexts({ "$content-type": "application/octet-stream", "$content": Buffer.from(text, "utf8").toString("base64") }, "p.txt");
  assert.ok(candidates.includes(text), JSON.stringify(candidates));
});
