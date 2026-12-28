// B′ 방식(색인 + 사람 구간 조각)으로 올린 실행의 읽기. 모듈은 src/data/resultIndex.ts, 진입은 createResultReader의 세 번째 방식(단일 파일 → ㉮ 조각 명세 → 색인).
// 파일 규칙은 C:\Contoso_Contoso\성능시험\B프라임_계약서.md §1·§4. 이 파일 안의 합성 조각은 같은 규칙으로 만들고(SHA-256은 실제 값),
// 실제 G-0 픽스처(C:\Contoso_Contoso\성능시험\b프라임_픽스처)가 있는 환경에서는 같은 확인을 그 파일로도 한다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { applyFileDiagnostic, parseFileResults } from "../src/data/artifactResults.ts";
import { createResultReader, resetResultChunkCache, type ResultFileReaders } from "../src/data/resultChunks.ts";
import { chunkMetaName, commonFileName, indexPartName, MAX_SESSIONS, parseResultIndex, RESULT_INDEX_NAME, RESULT_INDEX_SCHEMA } from "../src/data/resultIndex.ts";
import type { CandidateRecord } from "../src/data/store.ts";

type Json = Record<string, any>;

const RUN = "11111111-2222-4333-8444-555555555555";
const KEY = "2029-1";
const CRITERIA = "SCALE-TEST-v1";
const INPUT_HASH = "a".repeat(64);
const PLAN_HASH = "b".repeat(64);
const TRACKS = ["Cloud", "Data", "AI"];
const SKILLS_PER_TRACK = 3;
const QUESTIONS_PER_SKILL = 3;
const runIdOf = (n: number) => `${String(n).padStart(8, "0")}-2222-4333-8444-555555555555`;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const size = (text: string) => Buffer.byteLength(text, "utf8");
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const missing = (name: string) => new Error(`SharePoint HTTP: 404 ${name}`);
// 같은 seed는 같은 순서(시험이 매번 같은 결과를 내도록)
function shuffled<T>(list: readonly T[], seed: number): T[] {
  const out = [...list];
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const spec = (name: string, run: () => Promise<void> | void, options: { skip?: boolean } = {}) =>
  test(name, options, async () => { resetResultChunkCache(); await run(); });

// ---------- 합성 입력: 사람 n명, 직무 3개, 직무마다 스킬 3개 · 문항 9개 ----------
interface Person { candidate: Json; responses: Json[]; evidence: Json[]; draft: Json }
function world(count: number, pad: number) {
  const questions = TRACKS.flatMap(track => Array.from({ length: SKILLS_PER_TRACK * QUESTIONS_PER_SKILL }, (_, i) => ({
    key: `${track}-q${i}`, track, skill: `${track} 스킬 ${Math.floor(i / QUESTIONS_PER_SKILL)}`, title: `${track} 문항 ${i}`, max: 5,
  })));
  const people = Array.from({ length: count }, (_, index): Person => {
    const id = `P${index.toString(16).padStart(16, "0")}`; // 번호가 곧 키 순서(personKey 오름차순)
    const track = TRACKS[index % TRACKS.length];
    const own = questions.filter(q => q.track === track);
    let correct = 0;
    const responses = own.map((q, i) => {
      const right = (index * 7 + i * 3) % 5 !== 0;
      if (right) correct += 1;
      return { employeeId: id, questionKey: q.key, earned: right ? q.max : 0, correct: right };
    });
    const titles = [...new Set(own.map(q => q.skill))];
    return {
      candidate: { id, name: `응시자 ${index}`, track, totalQuestions: own.length, correctQuestionsCount: correct, skills: titles.map(title => ({ title })), memo: "x".repeat(pad) },
      responses,
      evidence: titles.map(title => ({ employeeId: id, track, skill: title, questions: own.filter(q => q.skill === title).map(q => ({ questionKey: q.key })) })),
      draft: { employeeId: id, summary: `요약 ${index}`, strengths: ["강점"], weaknesses: ["보완점"],
        skills: titles.map(title => ({ title, comment: `해설 ${title} ${"y".repeat(Math.floor(pad / 4))}`, evidenceQuestionKeys: own.filter(q => q.skill === title).map(q => q.key) })) },
    };
  });
  return { questions, people };
}
const fieldsOf = (runId: string, batchKey: string): Json => ({
  schemaVersion: "contoso-processing-v1", batchKey, runId, inputHash: INPUT_HASH, criteriaVersion: CRITERIA, demoOnly: true, rulesVersion: null,
  completedStep: 3, status: "awaiting-diagnosis", manifest: [{ name: "01_응시자.xlsx", sha256: "c".repeat(64), bytes: 1234 }],
  validation: { employeeUnmatched: 0, questionUnmatched: 0, totalsMatch: true, rowCountsMatch: true },
});

// ---------- 합성 조각 만들기(계약서 §1 모양). tweak은 서명 전에 값을 바꾸고, late는 구간 명세에 파일 목록이 채워진 뒤에 바꾼다 ----------
interface ChunkDocs { no: number; attempt: number; first: number; last: number; ids: string[]; people: Json[]; diag: Json[]; meta: Json }
interface Docs { common: Json[]; chunks: ChunkDocs[] }
interface Options {
  runId?: string; batchKey?: string; perChunk?: number; perPart?: number; commonParts?: number; pad?: number;
  warnings?: boolean; notTaken?: boolean; attempts?: Record<number, number>;
  /** 사람이 구간에 담기는 순서. 기본은 키 오름차순(world가 만든 순서), 바꾸면 변환 순서가 키 순서가 아닌 경우를 흉내 낸다 */
  order?: (people: Person[]) => Person[];
  tweak?: (docs: Docs) => void; late?: (docs: Docs) => void; text?: (name: string, text: string) => string;
}
function build(count: number, options: Options = {}) {
  const runId = options.runId ?? RUN;
  const batchKey = options.batchKey ?? KEY;
  const perChunk = options.perChunk ?? 10;
  const perPart = options.perPart ?? perChunk;
  const parts = options.commonParts ?? 1;
  const data = world(count, options.pad ?? 0);
  const roster = options.order ? options.order(data.people) : data.people;
  const fields = fieldsOf(runId, batchKey);
  const warnings = options.warnings ? Array.from({ length: parts }, (_, i) => `경고 ${i + 1}`) : undefined;
  const notTaken = options.notTaken ? Array.from({ length: parts }, (_, i) => ({ employeeId: data.people[i % count].candidate.id, note: `미응시 ${i + 1}` })) : undefined;
  const common = Array.from({ length: parts }, (_, offset) => ({
    schemaVersion: "contoso-chunk-common-v1", runId, seq: offset + 1, ...(offset === 0 ? { fields } : {}),
    questions: data.questions.slice(Math.floor(data.questions.length * offset / parts), Math.floor(data.questions.length * (offset + 1) / parts)),
    ...(warnings ? { warnings: [warnings[offset]] } : {}), ...(notTaken ? { notTaken: [notTaken[offset]] } : {}),
  } as Json));
  const chunks: ChunkDocs[] = [];
  for (let from = 0, no = 1; from < count; from += perChunk, no += 1) {
    const slice = roster.slice(from, from + perChunk);
    const attempt = options.attempts?.[no] ?? 1;
    const people: Json[] = [];
    const diag: Json[] = [];
    for (let at = 0, seq = 1; at < slice.length; at += perPart, seq += 1) {
      const part = slice.slice(at, at + perPart);
      people.push({ schemaVersion: "contoso-chunk-people-v1", runId, chunkNo: no, attempt, seq, candidates: part.map(p => p.candidate),
        responses: part.flatMap(p => p.responses), diagnosticEvidence: part.flatMap(p => p.evidence) });
      diag.push({ schemaVersion: "contoso-chunk-diag-v1", runId, chunkNo: no, attempt, seq, diagnostics: part.map(p => p.draft) });
    }
    const ids = slice.map(p => p.candidate.id as string);
    chunks.push({ no, attempt, first: from + 1, last: from + slice.length, ids, people, diag, meta: {
      schemaVersion: "contoso-chunk-meta-v1", runId, childRunId: null, batchKey, chunkNo: no, attempt, first: from + 1, last: from + slice.length,
      planSha256: PLAN_HASH, orderHash: "d".repeat(64), inputHash: INPUT_HASH, criteriaVersion: CRITERIA, personKeys: [...ids],
      counts: { candidates: slice.length, responses: slice.reduce((n, p) => n + p.responses.length, 0), evidence: slice.reduce((n, p) => n + p.evidence.length, 0), diagnostics: slice.length },
      reviewTargetCount: slice.filter((_, i) => (from + i) % 3 === 0).length, reviewLimitCount: 0, textCheckFailed: 0, files: [], encoding: "json", maxFileBytes: 60000 } });
  }
  const docs: Docs = { common, chunks };
  options.tweak?.(docs);
  const { files, index } = seal(docs, { runId, batchKey, headcount: count }, options);
  const normalized: Json = { ...fields, questions: data.questions, ...(warnings ? { warnings } : {}), ...(notTaken ? { notTaken } : {}),
    responses: roster.flatMap(p => p.responses), candidates: roster.map(p => p.candidate), diagnosticEvidence: roster.flatMap(p => p.evidence) };
  return { files, index, docs, normalized, diagnostics: roster.map(p => p.draft) as unknown[], runId, batchKey };
}
type Published = ReturnType<typeof build>;
function seal(docs: Docs, context: { runId: string; batchKey: string; headcount: number }, options: Options) {
  const files = new Map<string, string>();
  const put = (name: string, doc: unknown) => {
    const text = options.text ? options.text(name, JSON.stringify(doc)) : JSON.stringify(doc);
    files.set(name, text);
    return { name, bytes: size(text), sha256: sha(text) };
  };
  const common = docs.common.map((doc, offset) => put(commonFileName(offset + 1), doc));
  const listed = docs.chunks.map(chunk => [
    ...chunk.people.map((doc, offset) => ({ ...put(indexPartName(chunk.no, chunk.attempt, "people", offset + 1), doc), kind: "people", seq: offset + 1, items: doc.candidates.length })),
    ...chunk.diag.map((doc, offset) => ({ ...put(indexPartName(chunk.no, chunk.attempt, "diagnostics", offset + 1), doc), kind: "diagnostics", seq: offset + 1, items: doc.diagnostics.length })),
  ]);
  docs.chunks.forEach((chunk, offset) => { chunk.meta.files = clone(listed[offset]); });
  options.late?.(docs);
  const chunks = docs.chunks.map((chunk, offset) => ({ no: chunk.no, attempt: chunk.attempt, first: chunk.first, last: chunk.last, candidateCount: chunk.ids.length,
    reviewTargetCount: chunk.meta.reviewTargetCount, reviewLimitCount: chunk.meta.reviewLimitCount, meta: put(chunkMetaName(chunk.no, chunk.attempt), chunk.meta), files: listed[offset] }));
  const everything = [...common, ...chunks.flatMap(chunk => [chunk.meta, ...chunk.files])];
  const index: Json = { schemaVersion: RESULT_INDEX_SCHEMA, runId: context.runId, batchKey: context.batchKey, inputHash: INPUT_HASH, planSha256: PLAN_HASH,
    criteriaVersion: CRITERIA, headcount: context.headcount, chunkCount: chunks.length, common: { files: common }, chunks,
    summary: { candidateCount: context.headcount, reviewTargetCount: chunks.reduce((n, c) => n + c.reviewTargetCount, 0),
      reviewLimitCount: chunks.reduce((n, c) => n + c.reviewLimitCount, 0), totalBytes: everything.reduce((n, file) => n + file.bytes, 0) } };
  files.set(RESULT_INDEX_NAME, JSON.stringify(index));
  return { files, index };
}
const reindex = (set: Published) => set.files.set(RESULT_INDEX_NAME, JSON.stringify(set.index));
const listedNames = (index: Json): string[] => [...index.common.files.map((f: Json) => f.name),
  ...index.chunks.flatMap((chunk: Json) => [chunk.meta.name, ...chunk.files.map((f: Json) => f.name)])];

// ---------- 읽기 장치: 저장소 읽기를 흉내 낸다. raw 응답 모양은 실제 연결 도구가 무엇을 주는지 확인되지 않아 여러 모양으로 시험한다 ----------
type Form = "string" | "bytes" | "arrayBuffer" | "envelope" | "base64" | "object";
function shaped(text: string, form: Form): unknown {
  if (form === "string") return text;
  const view = new TextEncoder().encode(text);
  if (form === "bytes") return view;
  if (form === "arrayBuffer") return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  if (form === "envelope") return { statusCode: 200, body: text };
  if (form === "base64") return { "$content-type": "application/json", "$content": Buffer.from(text, "utf8").toString("base64") };
  return JSON.parse(text);
}
// json 읽기(단일 파일 · 명세 · 색인)의 응답 모양. SharePoint는 $value를 octet-stream으로 주므로 base64 {"$content"} 껍질이 실제로 올 수 있다
type JsonForm = "parsed" | "string" | "bomString" | "bomBytes" | "base64" | "base64Bom" | "envelope" | "envelopeBase64";
const BOM_BYTES = [0xef, 0xbb, 0xbf];
function jsonShaped(text: string, form: JsonForm): unknown {
  const bytes = new TextEncoder().encode(text);
  const bom = new Uint8Array([...BOM_BYTES, ...bytes]);
  const base64 = (view: Uint8Array) => ({ "$content-type": "application/octet-stream", "$content": Buffer.from(view).toString("base64") });
  if (form === "string") return text;
  if (form === "bomString") return `\uFEFF${text}`;
  if (form === "bomBytes") return bom;
  if (form === "base64") return base64(bytes);
  if (form === "base64Bom") return base64(bom);
  if (form === "envelope") return { statusCode: 200, body: text };
  if (form === "envelopeBase64") return { statusCode: 200, body: base64(bytes) };
  return JSON.parse(text);
}
interface Harness extends ResultFileReaders { calls: string[]; peak: number; raws: () => string[] }
function readersOf(files: Map<string, string>, options: { form?: Form; jsonForm?: JsonForm; yieldTurn?: boolean; override?: (name: string, attempt: number) => unknown } = {}): Harness {
  const counts = new Map<string, number>();
  let active = 0;
  const harness: Harness = {
    calls: [], peak: 0,
    raws: () => harness.calls.filter(call => call.startsWith("raw:")).map(call => call.slice(4)),
    async json(name) {
      harness.calls.push(`json:${name}`);
      const text = files.get(name);
      if (text === undefined) throw missing(name);
      return jsonShaped(text, options.jsonForm ?? "parsed");
    },
    async raw(name) {
      harness.calls.push(`raw:${name}`);
      const attempt = (counts.get(name) ?? 0) + 1;
      counts.set(name, attempt);
      active += 1;
      harness.peak = Math.max(harness.peak, active);
      try {
        if (options.yieldTurn) await new Promise(resolve => setTimeout(resolve, 1));
        const replaced = options.override?.(name, attempt);
        if (replaced !== undefined) return replaced;
        const text = files.get(name);
        if (text === undefined) throw missing(name);
        return shaped(text, options.form ?? "string");
      } finally { active -= 1; }
    },
  };
  return harness;
}
async function readBoth(readers: ResultFileReaders, runId = RUN, batchKey = KEY) {
  const read = createResultReader(readers, batchKey, runId);
  const [normalized, diagnostics] = await Promise.all([read("normalized.json"), read("diagnostics.json")]);
  return { normalized: normalized as Json, diagnostics: diagnostics as unknown[] };
}
// T-3: 기존 parseFileResults를 그대로 부른다(후보는 normalized.candidates 그대로)
const contextOf = (normalized: Json) => ({ runId: normalized.runId, batchKey: normalized.batchKey, criteriaVersion: normalized.criteriaVersion,
  resultCount: normalized.candidates.length, manifest: normalized.manifest.map((f: Json) => ({ fileName: f.name, sha256: f.sha256, size: f.bytes })) });
const parse = (normalized: Json, diagnostics: unknown) => parseFileResults(normalized, diagnostics, contextOf(normalized), normalized.candidates as CandidateRecord[]);

// ================= 이름 규칙 =================
test("파일 이름은 계약서 §1 규칙(번호 0채움)대로 만들어진다", () => {
  assert.equal(commonFileName(1), "common.p01.json");
  assert.equal(chunkMetaName(1, 1), "c001.a1.meta.json");
  assert.equal(indexPartName(12, 2, "people", 3), "c012.a2.people.p03.json");
  assert.equal(indexPartName(1, 1, "diagnostics", 1), "c001.a1.diag.p01.json");
  assert.equal(chunkMetaName(1000, 1), "c1000.a1.meta.json");
  assert.equal(RESULT_INDEX_NAME, "result-index.json");
  assert.equal(RESULT_INDEX_SCHEMA, "contoso-result-index-v2");
});

// ================= 읽기와 조립 =================
spec("색인 방식 실행은 단일 파일이 없을 때 조각을 합쳐 단일 파일과 같은 결과를 돌려준다 (사람 25명 · 구간 10명씩 · 조각 4명씩)", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2, warnings: true, notTaken: true });
  assert.equal(set.index.chunks.length, 3);
  assert.equal(set.index.chunks[0].files.filter((f: Json) => f.kind === "people").length, 3);
  const result = await readBoth(readersOf(set.files));
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.deepStrictEqual(result.diagnostics, set.diagnostics);
});

spec("구간 · 조각 · 공통 파일을 어떻게 나눠도 같은 결과다 (나누어떨어지지 않는 경계 포함)", async () => {
  const shapes: [number, Options][] = [
    [1, { perChunk: 10 }], [7, { perChunk: 10 }], [10, { perChunk: 10, perPart: 8 }], [13, { perChunk: 10 }], [13, { perChunk: 1 }],
    [13, { perChunk: 100, perPart: 5 }], [30, { perChunk: 7, perPart: 3, commonParts: 3, warnings: true }], [20, { perChunk: 10, attempts: { 1: 3, 2: 2 } }],
  ];
  for (const [count, options] of shapes) {
    resetResultChunkCache();
    const set = build(count, options);
    const result = await readBoth(readersOf(set.files));
    assert.deepStrictEqual(result.normalized, set.normalized, JSON.stringify([count, options]));
    assert.deepStrictEqual(result.diagnostics, set.diagnostics, JSON.stringify([count, options]));
  }
});

spec("색인에 적힌 파일만 읽고, 색인에 없는 파일(옛 시도 · 계획 · 잡파일)은 읽지도 않고 틀려도 상관없다", async () => {
  const set = build(25, { perChunk: 10, perPart: 5 });
  for (const stray of ["c001.a2.people.p01.json", "c099.a1.meta.json", "plan.json", "notes.txt", "result-index.json.bak", "normalized.part0001.txt"]) set.files.set(stray, "{ 깨진 글자");
  const harness = readersOf(set.files);
  const result = await readBoth(harness);
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.deepEqual(harness.raws().sort(), listedNames(set.index).sort());
});

spec("색인이 없으면 원래의 단일 파일 읽기 오류를 그대로 던지고, 이 방식이 아닌 색인 글자는 없는 것으로 본다", async () => {
  await assert.rejects(createResultReader(readersOf(new Map()), KEY, RUN)("normalized.json"), /404 normalized\.json/);
  resetResultChunkCache();
  const other = new Map([[RESULT_INDEX_NAME, JSON.stringify({ schemaVersion: "something-else-v1", runId: RUN })]]);
  await assert.rejects(createResultReader(readersOf(other), KEY, RUN)("diagnostics.json"), /404 diagnostics\.json/);
});

spec("색인 · 단일 파일 json 응답이 base64 {\"$content\"} 껍질 · 글자 · BOM · {statusCode, body} 어느 모양이어도 색인 방식 회차가 열린다 (CDX 404 회귀)", async () => {
  const set = build(13, { perChunk: 5, perPart: 3, commonParts: 2 });
  const forms: JsonForm[] = ["base64", "base64Bom", "string", "bomString", "bomBytes", "envelope", "envelopeBase64"];
  for (const jsonForm of forms) for (const form of ["string", "base64"] as Form[]) {
    resetResultChunkCache();
    const result = await readBoth(readersOf(set.files, { jsonForm, form }));
    assert.deepStrictEqual(result.normalized, set.normalized, `${jsonForm}/${form}`);
    assert.deepStrictEqual(result.diagnostics, set.diagnostics, `${jsonForm}/${form}`);
  }
  // 단일 파일 방식도 같은 모양을 푼다
  for (const jsonForm of forms) {
    resetResultChunkCache();
    const single = new Map([["normalized.json", JSON.stringify({ single: "한글" })]]);
    assert.deepEqual(await createResultReader(readersOf(single, { jsonForm }), KEY, RUN)("normalized.json"), { single: "한글" }, jsonForm);
  }
});

spec("색인 파일을 읽다 난 오류가 「파일 없음(404)」이 아니면 삼키지 않고, 처음 받은 단일 파일 404 뒤에 붙여 보인다", async () => {
  const set = build(6, { perChunk: 3 });
  const cases: [string, (name: string) => unknown, RegExp][] = [
    ["HTTP 503", name => { if (name === RESULT_INDEX_NAME) throw new Error(`SharePoint HTTP 503 ${name}`); return undefined; }, /404 normalized\.json · 결과 색인\(result-index\.json\)을 읽지 못했습니다: SharePoint HTTP 503/],
    ["깨진 UTF-8", name => name === RESULT_INDEX_NAME ? new Uint8Array([0xff, 0xfe]) : undefined, /404 normalized\.json · 결과 색인\(result-index\.json\)을 읽지 못했습니다: result-index\.json UTF-8/],
    ["깨진 base64", name => name === RESULT_INDEX_NAME ? { "$content": "@@@" } : undefined, /404 normalized\.json · 결과 색인.*result-index\.json base64/],
    ["HTTP 500 껍질", name => name === RESULT_INDEX_NAME ? { statusCode: 500, body: "" } : undefined, /404 normalized\.json · 결과 색인.*result-index\.json: HTTP 500/],
  ];
  for (const [label, override, expected] of cases) {
    resetResultChunkCache();
    const harness = readersOf(set.files);
    const plain = harness.json.bind(harness);
    const reader = createResultReader({ ...harness, json: async name => {
      if (name === "normalized.json" || name === "diagnostics.json") throw missing(name);
      return override(name) ?? plain(name);
    } }, KEY, RUN);
    await assert.rejects(reader("normalized.json"), expected, label);
  }
  // 색인 404(… does not exist)는 지금처럼 단일 파일 오류만
  resetResultChunkCache();
  const gone = createResultReader({ json: async name => { throw new Error(`SharePoint HTTP 404: ${name} does not exist.`); }, raw: async name => { throw missing(name); } }, KEY, RUN);
  await assert.rejects(gone("normalized.json"), error => /normalized\.json does not exist/.test((error as Error).message) && !/결과 색인/.test((error as Error).message));
});

spec("㉮ 조각 명세를 읽다 난 404가 아닌 오류도 삼키지 않는다", async () => {
  resetResultChunkCache();
  const reader = createResultReader({ json: async name => {
    if (name === "result-chunks.json") throw new Error("SharePoint HTTP 503 throttled");
    throw missing(name);
  }, raw: async name => { throw missing(name); } }, KEY, RUN);
  await assert.rejects(reader("normalized.json"), /404 normalized\.json · 결과 조각 명세\(result-chunks\.json\)를 읽지 못했습니다: SharePoint HTTP 503/);
});

spec("단일 파일이 있으면 색인을 쓰지 않는다 (기존 단일 파일 실행과 같은 동작). 다음 읽기부터는 단일 파일만 읽는다", async () => {
  const set = build(12, { perChunk: 6 });
  const harness = readersOf(set.files);
  const read = createResultReader({ ...harness, json: async name => { harness.calls.push(`json:${name}`); return name === "normalized.json" ? { single: true } : JSON.parse(set.files.get(name) ?? "null"); } }, KEY, RUN);
  assert.deepEqual(await read("normalized.json"), { single: true });
  assert.equal(harness.calls[0], "json:normalized.json");
  assert.ok(!harness.calls.some(call => call.startsWith("raw:")), `색인 조각은 받지 않는다: ${harness.calls.join(",")}`);
  harness.calls.length = 0;
  assert.deepEqual(await read("normalized.json"), { single: true });
  assert.deepEqual(harness.calls, ["json:normalized.json"]);
});

spec("㉮ 조각 명세(result-chunks.json)가 있으면 ㉮가 먼저이고 색인 조각은 받지 않는다", async () => {
  const set = build(12, { perChunk: 6 });
  const files = new Map(set.files);
  const entry = (kind: "normalized" | "diagnostics", whole: string) => {
    const half = Math.ceil(whole.length / 2);
    const pieces = [whole.slice(0, half), whole.slice(half)];
    pieces.forEach((text, i) => files.set(`${kind}.part${String(i + 1).padStart(4, "0")}.txt`, text));
    return { size: size(whole), sha256: sha(whole), parts: pieces.map((text, i) => ({ name: `${kind}.part${String(i + 1).padStart(4, "0")}.txt`, size: size(text), sha256: sha(text) })) };
  };
  const normalizedText = JSON.stringify({ marker: "㉮ 조각" });
  files.set("result-chunks.json", JSON.stringify({ schemaVersion: "contoso-result-chunks-v1", runId: RUN, batchKey: KEY,
    files: { normalized: entry("normalized", normalizedText), diagnostics: entry("diagnostics", JSON.stringify([])) } }));
  const harness = readersOf(files);
  assert.deepEqual(await createResultReader(harness, KEY, RUN)("normalized.json"), { marker: "㉮ 조각" });
  assert.deepEqual(harness.calls.filter(call => call.startsWith("raw:") && !/^raw:(normalized|diagnostics)\.part/.test(call)), [], harness.calls.join(","));
});

spec("색인 방식으로 확인된 실행은 다음 읽기부터 단일 파일을 먼저 찾지 않고 색인만 읽는다 (5초 폴링). 색인이 사라지면 단일 파일 오류로 돌아간다", async () => {
  const set = build(25, { perChunk: 10, perPart: 5 });
  const first = readersOf(set.files);
  await readBoth(first);
  assert.ok(first.calls.includes("json:normalized.json") && first.calls.includes("json:result-chunks.json") && first.calls.includes("json:result-index.json"));
  const poll = readersOf(set.files);
  const again = await readBoth(poll);
  assert.deepEqual(poll.calls, ["json:result-index.json"], "조각은 이름 · SHA-256이 같으면 다시 받지 않는다");
  assert.deepStrictEqual(again.normalized, set.normalized);
  const gone = readersOf(new Map());
  await assert.rejects(createResultReader(gone, KEY, RUN)("normalized.json"), /404 normalized\.json/);
  assert.deepEqual(gone.calls, ["json:result-index.json", "json:normalized.json"]);
});

// ================= 검증: 변조 · 누락 · 순서 · 다른 실행 =================
spec("조각 · 구간 명세 · 공통 파일의 값이 한 글자라도 바뀌면(크기가 같아도 · 잘려도 · 뒤에 붙어도) 던지고, 틀린 값을 일부라도 돌려주지 않는다", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  const names = ["common.p02.json", "c002.a1.meta.json", "c002.a1.people.p02.json", "c003.a1.diag.p01.json"];
  for (const name of names) {
    const original = set.files.get(name)!;
    const flipped = original.replace(/"([a-zA-Z]+)":/, (_, key: string) => `"${key === "q" ? "r" : "q"}${key.slice(1)}":`);
    assert.equal(size(flipped), size(original));
    assert.notEqual(flipped, original);
    for (const bad of [flipped, original.slice(0, -2), `${original}x`, `x${original}`]) {
      resetResultChunkCache();
      const files = new Map(set.files);
      files.set(name, bad);
      await assert.rejects(readBoth(readersOf(files)), /읽어 온 조각이 명세와 다릅니다/, `${name} ${bad.length}`);
    }
  }
});

spec("공백만 더해진 글자는 값이 같으므로 받아들인다 (연결 도구가 JSON을 풀었다 다시 써서 주는 경우와 같은 이유: 서명은 값의 글자에 대한 것)", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  for (const name of ["common.p02.json", "c002.a1.meta.json", "c002.a1.people.p02.json", "c003.a1.diag.p01.json"]) {
    resetResultChunkCache();
    const files = new Map(set.files);
    files.set(name, ` \n${set.files.get(name)} \r\n`);
    assert.deepStrictEqual(await readBoth(readersOf(files)), { normalized: set.normalized, diagnostics: set.diagnostics }, name);
  }
});

// 구간 명세(meta)만 끝 줄바꿈 1바이트를 봐준다. 들여쓴 JSON은 값을 풀었다 다시 써도 글자가 달라지므로 일반 검증으로는 통과하지 못해, 이 예외가 실제로 일하는 경우를 만든다.
const indented = (_name: string, text: string) => JSON.stringify(JSON.parse(text), null, 1);
const META_FILE = "c002.a1.meta.json";
const TEXT_FORMS: Form[] = ["string", "bytes", "arrayBuffer", "envelope", "base64"];
function indentedSet() {
  return build(25, { perChunk: 10, perPart: 4, commonParts: 2, text: indented });
}
const listedBytes = (set: Published, name: string): number => {
  const all: Json[] = [...set.index.common.files, ...set.index.chunks.flatMap((chunk: Json) => [chunk.meta, ...chunk.files])];
  return all.find(file => file.name === name)!.bytes;
};

spec("구간 명세(meta)는 끝에 줄바꿈 1바이트가 더 있어도, 그것을 뺀 글자가 색인의 크기·SHA-256과 맞으면 받아들인다 (어떤 응답 모양이든)", async () => {
  const set = indentedSet();
  for (const form of TEXT_FORMS) {
    resetResultChunkCache();
    const files = new Map(set.files);
    files.set(META_FILE, `${set.files.get(META_FILE)}\n`);
    assert.equal(size(files.get(META_FILE)!), listedBytes(set, META_FILE) + 1, "시험 준비: 색인보다 정확히 1바이트 많다");
    assert.deepStrictEqual(await readBoth(readersOf(files, { form })), { normalized: set.normalized, diagnostics: set.diagnostics }, form);
  }
});

spec("meta 끝 줄바꿈 예외는 정확히 줄바꿈(LF) 1바이트만 받는다 — 둘 이상 · CRLF · 공백 섞임 · 앞쪽 줄바꿈 · 내용이 바뀐 경우는 그대로 던진다", async () => {
  const set = indentedSet();
  const original = set.files.get(META_FILE)!;
  const flipped = original.replace(/"([a-zA-Z]+)":/, (_, key: string) => `"${key === "q" ? "r" : "q"}${key.slice(1)}":`);
  assert.equal(size(flipped), size(original));
  assert.notEqual(flipped, original);
  const variants: [string, string][] = [
    ["LF 2개", `${original}\n\n`], ["CRLF", `${original}\r\n`], ["공백 + LF", `${original} \n`], ["CR만", `${original}\r`], ["앞쪽 LF", `\n${original}`],
    ["LF 1개 + 내용 변경(크기 같음)", `${flipped}\n`], ["LF 1개 + 끝 글자 잘림", `${original.slice(0, -1)}\n`], ["LF 1개 + 뒤에 글자", `${original}x\n`],
  ];
  for (const form of TEXT_FORMS) {
    for (const [label, bad] of variants) {
      resetResultChunkCache();
      const files = new Map(set.files);
      files.set(META_FILE, bad);
      await assert.rejects(readBoth(readersOf(files, { form })), /읽어 온 조각이 명세와 다릅니다/, `${form} ${label}`);
    }
  }
});

spec("끝 줄바꿈 예외는 meta에만 적용된다 — 사람 · 진단 · 공통 파일은 같은 모양이라도 던진다", async () => {
  const set = indentedSet();
  for (const name of ["common.p02.json", "c002.a1.people.p02.json", "c003.a1.diag.p01.json"]) {
    for (const form of TEXT_FORMS) {
      resetResultChunkCache();
      const files = new Map(set.files);
      files.set(name, `${set.files.get(name)}\n`);
      await assert.rejects(readBoth(readersOf(files, { form })), /읽어 온 조각이 명세와 다릅니다/, `${name} ${form}`);
    }
  }
});

spec("meta가 색인과 정확히 같으면(줄바꿈 없음) 예외 없이 통과하고, 색인의 meta 글자 자체가 줄바꿈으로 끝나면 그대로 통과한다", async () => {
  const set = indentedSet();
  assert.deepStrictEqual(await readBoth(readersOf(set.files)), { normalized: set.normalized, diagnostics: set.diagnostics });
  resetResultChunkCache();
  const withLf = build(25, { perChunk: 10, perPart: 4, commonParts: 2, text: (name, text) => name === META_FILE ? `${indented(name, text)}\n` : indented(name, text) });
  assert.ok(withLf.files.get(META_FILE)!.endsWith("\n"));
  assert.deepStrictEqual(await readBoth(readersOf(withLf.files)), { normalized: withLf.normalized, diagnostics: withLf.diagnostics });
});

spec("조각이 빠지면 던진다. 진단 조각이 빠져도 normalized.json은 읽히고 diagnostics.json만 막힌다", async () => {
  const set = build(25, { perChunk: 10, perPart: 4 });
  for (const name of ["c002.a1.people.p01.json", "c002.a1.meta.json", "common.p01.json"]) {
    resetResultChunkCache();
    const files = new Map(set.files);
    files.delete(name);
    await assert.rejects(readBoth(readersOf(files)), new RegExp(`404 ${name.replace(/\./g, "\\.")}`));
  }
  resetResultChunkCache();
  const files = new Map(set.files);
  files.delete("c002.a1.diag.p01.json");
  const read = createResultReader(readersOf(files), KEY, RUN);
  assert.deepStrictEqual(await read("normalized.json"), set.normalized);
  await assert.rejects(read("diagnostics.json"), /404 c002\.a1\.diag\.p01\.json/);
});

spec("색인의 구간 순서가 뒤바뀌거나 범위가 겹치거나 비면 던진다", async () => {
  const swapped = build(25, { perChunk: 10 });
  [swapped.index.chunks[0], swapped.index.chunks[1]] = [swapped.index.chunks[1], swapped.index.chunks[0]];
  reindex(swapped);
  await assert.rejects(readBoth(readersOf(swapped.files)), /번호·순서가 올바르지 않습니다/);
  resetResultChunkCache();
  const gap = build(25, { perChunk: 10 });
  gap.index.chunks[1].first = 12;
  gap.index.chunks[1].candidateCount = 9;
  reindex(gap);
  await assert.rejects(readBoth(readersOf(gap.files)), /이어지지 않습니다/);
});

spec("다른 회차 · 다른 실행의 색인은 받아들이지 않는다", async () => {
  const other = build(12, { perChunk: 6, runId: runIdOf(9) });
  await assert.rejects(readBoth(readersOf(other.files), RUN, KEY), /회차·실행이 요청과 다릅니다/);
  resetResultChunkCache();
  const otherRound = build(12, { perChunk: 6, batchKey: "2030-1" });
  await assert.rejects(readBoth(readersOf(otherRound.files), RUN, KEY), /회차·실행이 요청과 다릅니다/);
  resetResultChunkCache();
  assert.deepStrictEqual((await readBoth(readersOf(other.files), runIdOf(9), KEY)).normalized, other.normalized);
});

spec("색인의 형식 버전이 다르면(과거 v1 · 미래 v3) 없는 것으로 넘기지 않고 던진다", async () => {
  for (const version of ["contoso-result-index-v1", "contoso-result-index-v3", "contoso-result-index-v2.1"]) {
    resetResultChunkCache();
    const set = build(12, { perChunk: 6 });
    set.index.schemaVersion = version;
    reindex(set);
    await assert.rejects(readBoth(readersOf(set.files)), /형식 버전이 다릅니다/, version);
  }
});

const INDEX_CASES: [string, (index: Json) => void, RegExp][] = [
  ["형식 버전", i => { i.schemaVersion = "contoso-result-index-v1"; }, /형식 버전이 다릅니다/],
  ["실행 ID", i => { i.runId = "other"; }, /회차·실행이 요청과 다릅니다/],
  ["회차", i => { i.batchKey = "2030-1"; }, /회차·실행이 요청과 다릅니다/],
  ["inputHash 형식", i => { i.inputHash = "xyz"; }, /검증값이 올바르지 않습니다/],
  ["planSha256 대문자", i => { i.planSha256 = "B".repeat(64); }, /검증값이 올바르지 않습니다/],
  ["criteriaVersion 빈 값", i => { i.criteriaVersion = ""; }, /criteriaVersion/],
  ["headcount 0", i => { i.headcount = 0; }, /headcount/],
  ["headcount가 구간 합과 다름", i => { i.headcount = 24; }, /올바른 정수|headcount/],
  ["chunkCount가 구간 수와 다름", i => { i.chunkCount = 4; }, /chunkCount가 구간 수와 다릅니다/],
  ["chunks 비어 있음", i => { i.chunks = []; i.chunkCount = 0; }, /chunkCount|목록이 올바르지 않습니다/],
  ["공통 파일 이름이 경로를 넘나듦", i => { i.common.files[0].name = "../common.p01.json"; }, /파일 이름이 올바르지 않습니다/],
  ["공통 파일 순번을 건너뜀", i => { i.common.files[1].name = "common.p03.json"; }, /파일 이름이 올바르지 않습니다/],
  ["공통 파일 없음", i => { i.common.files = []; }, /common 파일: 목록이 올바르지 않습니다/],
  ["크기 0", i => { i.chunks[0].files[0].bytes = 0; }, /올바른 정수/],
  ["크기 소수", i => { i.chunks[0].files[0].bytes = 1.5; }, /올바른 정수/],
  ["크기 상한 초과", i => { i.chunks[0].files[0].bytes = 5_000_000; }, /올바른 정수/],
  ["파일 검증값 형식", i => { i.chunks[0].meta.sha256 = "0"; }, /검증값이 올바르지 않습니다/],
  ["명세 크기를 글자로 옮김(흐름이 열 값을 글자로 옮긴 경우)", i => { i.chunks[0].meta.bytes = String(i.chunks[0].meta.bytes); }, /올바른 정수/],
  ["명세 검증값을 대문자로 옮김", i => { i.chunks[0].meta.sha256 = i.chunks[0].meta.sha256.toUpperCase(); }, /검증값이 올바르지 않습니다/],
  ["명세 파일 이름이 다른 구간 것", i => { i.chunks[1].meta.name = "c001.a1.meta.json"; }, /파일 이름이 올바르지 않습니다/],
  ["조각 이름 번호 형식", i => { i.chunks[0].files[0].name = "c001.a1.people.p1.json"; }, /파일 이름이 올바르지 않습니다/],
  ["구간 번호가 어긋남", i => { i.chunks[1].no = 3; }, /번호·순서가 올바르지 않습니다/],
  ["구간 이음새", i => { i.chunks[1].first = 12; }, /이어지지 않습니다/],
  ["구간 인원 수", i => { i.chunks[0].candidateCount = 9; }, /이어지지 않습니다/],
  ["시도 번호 0", i => { i.chunks[0].attempt = 0; }, /attempt/],
  ["시도 번호 100", i => { i.chunks[0].attempt = 100; }, /attempt/],
  ["조각 순번을 건너뜀", i => { i.chunks[0].files[1].seq = 3; }, /순번이 올바르지 않습니다/],
  ["조각 종류", i => { i.chunks[0].files[0].kind = "other"; }, /종류가 올바르지 않습니다/],
  ["진단 조각이 없음", i => { i.chunks[0].files = i.chunks[0].files.filter((f: Json) => f.kind !== "diagnostics"); }, /다 덮지 않습니다/],
  ["사람 조각 인원 합이 다름", i => { i.chunks[0].files[0].items = 3; }, /다 덮지 않습니다/],
  ["요약 인원", i => { i.summary.candidateCount = 24; }, /summary가 구간 합과 다릅니다/],
  ["요약 검수 대상 수", i => { i.summary.reviewTargetCount += 1; }, /summary가 구간 합과 다릅니다/],
  ["요약 크기 음수", i => { i.summary.totalBytes = -1; }, /올바른 정수/],
  ["검수 건수가 구간 인원보다 큼", i => { i.chunks[0].reviewTargetCount = 11; }, /올바른 정수/],
];
test("색인이 규칙에 맞지 않으면 어떤 경우든 던진다 (이름 · 번호 · 이음새 · 합계 · 검증값)", () => {
  const base = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  const ok = parseResultIndex(clone(base.index), RUN, KEY);
  assert.equal(ok.headcount, 25);
  assert.equal(ok.chunks.length, 3);
  assert.equal(ok.common.length, 2);
  assert.equal(ok.summary.totalBytes, base.index.summary.totalBytes);
  for (const value of [null, [], "text", 7]) assert.throws(() => parseResultIndex(value, RUN, KEY), /객체가 필요합니다/);
  for (const [label, mutate, pattern] of INDEX_CASES) {
    const mutated = clone(base.index);
    mutate(mutated);
    assert.throws(() => parseResultIndex(mutated, RUN, KEY), pattern, label);
  }
});

spec("색인 안의 모르는 키(최상위 · 구간 · 파일 항목)는 무시하고 읽는다 (흐름이 childRunId · 생성 시각 같은 값을 더해 써도 된다)", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  set.index.generatedAt = "2029-01-01T00:00:00Z";
  set.index.common.note = "x";
  for (const chunk of set.index.chunks) {
    chunk.childRunId = RUN;
    chunk.meta.extra = 1;
    for (const file of chunk.files) file.extra = 1;
  }
  reindex(set);
  const result = await readBoth(readersOf(set.files));
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.deepStrictEqual(result.diagnostics, set.diagnostics);
});

// 서명(SHA-256)은 맞지만 안의 값이 색인과 모순인 경우: 색인 검사가 아닌 교차 검사가 잡는다
const CROSS_CASES: [string, "normalized.json" | "diagnostics.json", Pick<Options, "tweak" | "late">, RegExp][] = [
  ["사람 조각의 실행 ID", "normalized.json", { tweak: d => { d.chunks[0].people[0].runId = "other"; } }, /실행이 색인과 다릅니다/],
  ["사람 조각의 구간 번호", "normalized.json", { tweak: d => { d.chunks[0].people[0].chunkNo = 2; } }, /구간·시도·순번이 색인과 다릅니다/],
  ["사람 조각의 시도 번호", "normalized.json", { tweak: d => { d.chunks[0].people[0].attempt = 2; } }, /구간·시도·순번이 색인과 다릅니다/],
  ["사람 조각의 순번", "normalized.json", { tweak: d => { d.chunks[0].people[1].seq = 1; } }, /구간·시도·순번이 색인과 다릅니다/],
  ["사람 조각의 형식 버전", "normalized.json", { tweak: d => { d.chunks[0].people[0].schemaVersion = "contoso-chunk-people-v2"; } }, /형식 버전이 다릅니다/],
  ["사람 조각의 계약에 없는 항목", "normalized.json", { tweak: d => { d.chunks[0].people[0].extra = 1; } }, /계약에 없는 항목\(extra\)/],
  ["조각 안에서 사람 순서가 바뀜", "normalized.json", { tweak: d => { const c = d.chunks[0].people[0].candidates; [c[0], c[1]] = [c[1], c[0]]; } }, /사람 순서가 구간 명세와 다릅니다/],
  ["다른 구간의 사람 조각과 바뀜", "normalized.json", { tweak: d => {
    const a = d.chunks[0].people[0], b = d.chunks[1].people[0];
    [a.candidates, b.candidates] = [b.candidates, a.candidates];
  } }, /사람 순서가 구간 명세와 다릅니다/],
  ["다른 구간과 같은 사람이 겹침", "normalized.json", { tweak: d => {
    const first = d.chunks[0].ids[0];
    d.chunks[1].people[0].candidates[0].id = first;
    d.chunks[1].meta.personKeys[0] = first;
  } }, /식별 키가 겹칩니다/],
  ["다른 사람의 응답이 섞임", "normalized.json", { tweak: d => { d.chunks[0].people[0].responses[0].employeeId = d.chunks[1].ids[0]; } }, /이 조각 사람이 아닌 응답/],
  ["다른 사람의 진단 근거가 섞임", "normalized.json", { tweak: d => { d.chunks[0].people[0].diagnosticEvidence[0].employeeId = d.chunks[1].ids[0]; } }, /이 조각 사람이 아닌 진단 근거/],
  ["사람 한 명이 빠짐(조각 안 인원이 색인과 다름)", "normalized.json", { tweak: d => { d.chunks[0].people[0].candidates.pop(); } }, /다 덮지 않습니다/],
  ["명세의 응답 건수", "normalized.json", { tweak: d => { d.chunks[0].meta.counts.responses += 1; } }, /건수가 조각과 다릅니다/],
  ["명세의 근거 건수", "normalized.json", { tweak: d => { d.chunks[0].meta.counts.evidence -= 1; } }, /건수가 조각과 다릅니다/],
  ["명세의 실행 ID", "normalized.json", { tweak: d => { d.chunks[0].meta.runId = "other"; } }, /회차·실행이 색인과 다릅니다/],
  ["명세의 회차", "normalized.json", { tweak: d => { d.chunks[0].meta.batchKey = "2030-1"; } }, /회차·실행이 색인과 다릅니다/],
  ["명세의 구간 번호", "diagnostics.json", { tweak: d => { d.chunks[0].meta.chunkNo = 2; } }, /구간 번호·범위가 색인과 다릅니다/],
  ["명세의 시도 번호", "normalized.json", { tweak: d => { d.chunks[0].meta.attempt = 2; } }, /구간 번호·범위가 색인과 다릅니다/],
  ["명세의 first", "normalized.json", { tweak: d => { d.chunks[0].meta.first = 2; } }, /구간 번호·범위가 색인과 다릅니다/],
  ["명세의 last", "diagnostics.json", { tweak: d => { d.chunks[1].meta.last += 1; } }, /구간 번호·범위가 색인과 다릅니다/],
  ["명세의 계획 해시", "normalized.json", { tweak: d => { d.chunks[0].meta.planSha256 = "e".repeat(64); } }, /계획·입력·기준 버전이 색인과 다릅니다/],
  ["명세의 입력 해시", "diagnostics.json", { tweak: d => { d.chunks[0].meta.inputHash = "e".repeat(64); } }, /계획·입력·기준 버전이 색인과 다릅니다/],
  ["명세의 기준 버전", "normalized.json", { tweak: d => { d.chunks[0].meta.criteriaVersion = "다른-기준"; } }, /계획·입력·기준 버전이 색인과 다릅니다/],
  ["명세의 형식 버전", "normalized.json", { tweak: d => { d.chunks[0].meta.schemaVersion = "contoso-chunk-meta-v2"; } }, /형식 버전이 다릅니다/],
  ["명세의 사람 목록이 짧음", "diagnostics.json", { tweak: d => { d.chunks[0].meta.personKeys.pop(); } }, /인원 수가 색인과 다릅니다/],
  ["명세의 건수 인원", "normalized.json", { tweak: d => { d.chunks[0].meta.counts.candidates = 99; } }, /인원 수가 색인과 다릅니다/],
  ["명세가 적은 파일 검증값", "normalized.json", { late: d => { d.chunks[0].meta.files[0].sha256 = "f".repeat(64); } }, /파일 정보가 색인과 다릅니다/],
  ["명세가 적은 파일 수", "diagnostics.json", { late: d => { d.chunks[0].meta.files.pop(); } }, /파일 목록이 색인과 다릅니다/],
  ["공통 둘째 파일에 fields", "normalized.json", { tweak: d => { d.common[1].fields = {}; } }, /첫 파일에만 있어야 합니다/],
  ["공통 fields의 실행 ID", "normalized.json", { tweak: d => { d.common[0].fields.runId = "other"; } }, /fields\.runId가 색인과 다릅니다/],
  ["공통 fields의 입력 해시", "normalized.json", { tweak: d => { d.common[0].fields.inputHash = "e".repeat(64); } }, /fields\.inputHash가 색인과 다릅니다/],
  ["공통 fields의 기준 버전", "normalized.json", { tweak: d => { d.common[0].fields.criteriaVersion = "다른-기준"; } }, /fields\.criteriaVersion가 색인과 다릅니다/],
  ["공통 fields에 예약 이름", "normalized.json", { tweak: d => { d.common[0].fields.candidates = []; } }, /쓸 수 없는 이름/],
  ["공통 fields의 __proto__", "normalized.json", { tweak: d => {
    Object.defineProperty(d.common[0].fields, "__proto__", { value: { polluted: true }, enumerable: true, configurable: true, writable: true });
  } }, /쓸 수 없는 이름/],
  ["공통 fields 없음", "normalized.json", { tweak: d => { delete d.common[0].fields; } }, /객체가 필요합니다/],
  ["공통 문항 없음", "normalized.json", { tweak: d => { delete d.common[0].questions; delete d.common[1].questions; } }, /문항\(questions\)이 없습니다/],
  ["공통 순번", "normalized.json", { tweak: d => { d.common[1].seq = 5; } }, /실행·순번이 색인과 다릅니다/],
  ["공통 실행 ID", "normalized.json", { tweak: d => { d.common[1].runId = "other"; } }, /실행·순번이 색인과 다릅니다/],
  ["공통 형식 버전", "normalized.json", { tweak: d => { d.common[0].schemaVersion = "contoso-chunk-common-v2"; } }, /형식 버전이 다릅니다/],
  ["공통의 계약에 없는 항목", "normalized.json", { tweak: d => { d.common[0].extra = 1; } }, /계약에 없는 항목\(extra\)/],
  ["진단 조각의 실행 ID", "diagnostics.json", { tweak: d => { d.chunks[1].diag[0].runId = "other"; } }, /실행이 색인과 다릅니다/],
  ["진단 조각의 구간 번호", "diagnostics.json", { tweak: d => { d.chunks[0].diag[0].chunkNo = 2; } }, /구간·시도·순번이 색인과 다릅니다/],
  ["진단 조각의 순번", "diagnostics.json", { tweak: d => { d.chunks[0].diag[1].seq = 1; } }, /구간·시도·순번이 색인과 다릅니다/],
  ["진단 조각의 형식 버전", "diagnostics.json", { tweak: d => { d.chunks[0].diag[0].schemaVersion = "contoso-chunk-diag-v2"; } }, /형식 버전이 다릅니다/],
  ["진단 조각의 계약에 없는 항목", "diagnostics.json", { tweak: d => { d.chunks[0].diag[0].extra = 1; } }, /계약에 없는 항목\(extra\)/],
  ["진단 순서가 바뀜", "diagnostics.json", { tweak: d => { const c = d.chunks[0].diag[0].diagnostics; [c[0], c[1]] = [c[1], c[0]]; } }, /진단 순서가 구간 명세와 다릅니다/],
  ["진단이 다른 구간 사람과 겹침", "diagnostics.json", { tweak: d => {
    const first = d.chunks[0].ids[0];
    d.chunks[1].diag[0].diagnostics[0].employeeId = first;
    d.chunks[1].meta.personKeys[0] = first;
  } }, /진단 식별 키가 겹칩니다/],
  ["진단 한 건이 빠짐", "diagnostics.json", { tweak: d => { d.chunks[1].diag[0].diagnostics.pop(); } }, /다 덮지 않습니다/],
];
spec("서명(SHA-256)은 맞아도 조각 · 명세 · 공통 안의 값이 색인과 모순이면 던진다 (실행 · 구간 · 순서 · 중복 · 건수 · 해시 · 형식)", async () => {
  const baseline = build(12, { perChunk: 6, perPart: 3, commonParts: 2 });
  assert.deepStrictEqual((await readBoth(readersOf(baseline.files))).normalized, baseline.normalized);
  for (const [label, target, hooks, pattern] of CROSS_CASES) {
    resetResultChunkCache();
    const set = build(12, { perChunk: 6, perPart: 3, commonParts: 2, ...hooks });
    const read = createResultReader(readersOf(set.files), KEY, RUN);
    await assert.rejects(read(target), pattern, label);
  }
});

spec("색인의 구간 검수 건수가 구간 명세와 다르면 던진다", async () => {
  const set = build(12, { perChunk: 6 });
  set.index.chunks[0].reviewTargetCount += 1;
  set.index.summary.reviewTargetCount += 1;
  reindex(set);
  await assert.rejects(readBoth(readersOf(set.files)), /검수 건수가 색인과 다릅니다/);
});

spec("래퍼 키 이름이 schema여도(계약서 글자) schemaVersion(픽스처 글자)과 같게 받아들인다", async () => {
  const set = build(12, { perChunk: 6, commonParts: 2, tweak: d => {
    const rename = (doc: Json) => { doc.schema = doc.schemaVersion; delete doc.schemaVersion; };
    rename(d.common[0]);
    rename(d.chunks[0].people[0]);
    rename(d.chunks[0].diag[0]);
    rename(d.chunks[0].meta);
  } });
  const result = await readBoth(readersOf(set.files));
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.deepStrictEqual(result.diagnostics, set.diagnostics);
});

// ================= 응답 모양 =================
spec("조각 읽기 응답이 날 글자 · 바이트 · ArrayBuffer · {statusCode, body} · base64($content) · 파싱된 객체 어느 모양이어도 같은 결과다", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  for (const form of ["string", "bytes", "arrayBuffer", "envelope", "base64", "object"] as const) {
    resetResultChunkCache();
    const result = await readBoth(readersOf(set.files, { form }));
    assert.deepStrictEqual(result.normalized, set.normalized, form);
    assert.deepStrictEqual(result.diagnostics, set.diagnostics, form);
  }
});

spec("파이썬이 쓴 글자가 JS의 정규 모양과 다르면(5.0 같은 소수 표기) 글자 · 바이트 · base64로는 읽히고, 파싱된 객체로 오면 조용히 틀린 값을 주지 않고 던진다", async () => {
  const set = build(12, { perChunk: 6, text: (name, text) => name === "common.p01.json" ? text.replace(/"max":5/g, `"max":5.0`) : text });
  assert.ok(set.files.get("common.p01.json")!.includes(`"max":5.0`));
  for (const form of ["string", "bytes", "envelope", "base64"] as const) {
    resetResultChunkCache();
    assert.deepStrictEqual((await readBoth(readersOf(set.files, { form }))).normalized, set.normalized, form);
  }
  resetResultChunkCache();
  await assert.rejects(readBoth(readersOf(set.files, { form: "object" })), /common\.p01\.json: 읽어 온 조각이 명세와 다릅니다/);
});

spec("읽기 오류 껍질({statusCode 4xx · 5xx})은 파일 이름과 함께 던지고, 일시 실패 뒤에는 다시 읽어 성공한다", async () => {
  const set = build(25, { perChunk: 10, perPart: 5 });
  for (const status of [404, 500, 503]) {
    resetResultChunkCache();
    const harness = readersOf(set.files, { override: name => name === "c001.a1.people.p01.json" ? { statusCode: status, body: "" } : undefined });
    await assert.rejects(readBoth(harness), new RegExp(`c001\\.a1\\.people\\.p01\\.json: HTTP ${status}`));
  }
});

spec("내려받은 글자가 JSON이 아니면(서명은 그 글자의 것이어도) 파일 이름과 함께 던진다", async () => {
  const set = build(12, { perChunk: 6, text: (name, text) => name === "c001.a1.people.p01.json" ? "<html>로그인 필요</html>" : text });
  await assert.rejects(readBoth(readersOf(set.files)), /c001\.a1\.people\.p01\.json: /);
});

// ================= 동시성 · 기억 · 재시도 =================
spec("동시 읽기는 6개를 넘지 않는다 (normalized와 diagnostics를 동시에 읽어도 합쳐서)", async () => {
  const set = build(60, { perChunk: 5, perPart: 5 });
  const harness = readersOf(set.files, { yieldTurn: true });
  const result = await readBoth(harness);
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.equal(harness.peak, 6);
});

spec("normalized와 diagnostics를 동시에 읽어도 색인 · 구간 명세 · 공통 파일은 한 번씩만 읽는다", async () => {
  const set = build(25, { perChunk: 10, perPart: 5, commonParts: 2 });
  const harness = readersOf(set.files);
  await readBoth(harness);
  const raws = harness.raws();
  assert.equal(new Set(raws).size, raws.length, raws.join(","));
  assert.equal(raws.length, listedNames(set.index).length);
  for (const name of ["normalized.json", "diagnostics.json", "result-chunks.json", "result-index.json"]) assert.equal(harness.calls.filter(c => c === `json:${name}`).length, 1, name);
});

spec("5초 폴링: 다시 읽을 때 색인만 받고, 파싱한 값을 그대로 쓴다 (같은 객체)", async () => {
  const set = build(25, { perChunk: 10, perPart: 4 });
  const first = await readBoth(readersOf(set.files));
  const poll = readersOf(set.files);
  const second = await readBoth(poll);
  assert.deepEqual(poll.calls, ["json:result-index.json"]);
  assert.deepStrictEqual(second.normalized, first.normalized);
  assert.equal(second.normalized.candidates[0], first.normalized.candidates[0]);
  assert.equal(second.diagnostics[0], first.diagnostics[0]);
});

spec("한 구간이 다시 올라오면(시도 번호가 오름) 그 구간 파일만 새로 받고, 색인에서 빠진 옛 파일의 기억은 버린다", async () => {
  const v1 = build(30, { perChunk: 10, perPart: 5 });
  const v2 = build(30, { perChunk: 10, perPart: 5, attempts: { 2: 2 } });
  assert.deepStrictEqual(v2.normalized, v1.normalized);
  const chunkTwo = (set: Published, attempt: number) => listedNames(set.index).filter(name => name.startsWith(`c002.a${attempt}.`)).sort();
  await readBoth(readersOf(v1.files));
  const second = readersOf(v2.files);
  assert.deepStrictEqual((await readBoth(second)).normalized, v2.normalized);
  assert.deepEqual(second.raws().sort(), chunkTwo(v2, 2));
  const back = readersOf(v1.files);
  await readBoth(back);
  assert.deepEqual(back.raws().sort(), chunkTwo(v1, 1), "빠진 파일의 기억은 버려져 다시 받는다");
});

spec("일시 실패 뒤 다시 읽으면 이미 검증한 조각은 다시 받지 않고 실패한 조각만 다시 받는다", async () => {
  const set = build(30, { perChunk: 10, perPart: 5 });
  const flaky = readersOf(set.files, { yieldTurn: true, override: (name, attempt) => {
    if (name === "c002.a1.people.p01.json" && attempt === 1) throw new Error("SharePoint HTTP: 503 일시 오류");
    return undefined;
  } });
  await assert.rejects(readBoth(flaky), /503 일시 오류/);
  const result = await readBoth(flaky);
  assert.deepStrictEqual(result.normalized, set.normalized);
  const counts = new Map<string, number>();
  for (const name of flaky.raws()) counts.set(name, (counts.get(name) ?? 0) + 1);
  assert.equal(counts.get("c002.a1.people.p01.json"), 2);
  assert.deepEqual([...counts].filter(([name, n]) => name !== "c002.a1.people.p01.json" && n !== 1), [], "나머지는 한 번씩만");
});

spec("실행별 기억은 최근 MAX_SESSIONS개(분야 26개보다 넉넉히) 실행만 둔다 (메모리 상한). 그 안에서는 돌아가며 읽어도 다시 받지 않는다", async () => {
  assert.ok(MAX_SESSIONS >= 30, "③ 묶음 화면이 분야 회차(운영 26개)를 돌아가며 읽어도 밀려나지 않는다");
  const sets = Array.from({ length: MAX_SESSIONS + 1 }, (_, n) => build(6, { perChunk: 6, runId: runIdOf(n + 1) }));
  const total = listedNames(sets[0].index).length;
  const rawsOf = async (set: Published) => { const h = readersOf(set.files); await readBoth(h, set.runId); return h.raws().length; };
  for (const set of sets.slice(0, MAX_SESSIONS)) assert.equal(await rawsOf(set), total);
  for (const set of sets.slice(0, MAX_SESSIONS)) assert.equal(await rawsOf(set), 0, "한 바퀴 돌아도 기억이 남아 있다");
  const [a, b] = sets;
  assert.equal(await rawsOf(sets[MAX_SESSIONS]), total, "새 실행 하나가 들어오면");
  assert.equal(await rawsOf(a), total, "가장 오래된 a의 기억은 버려졌다");
  assert.equal(await rawsOf(b), total, "그다음 오래된 b도 밀려났다");
});

// ================= 구간 시도 번호 (부분 실패 정책 B: 끝난 구간은 보존하고 실패 구간만 다시 돌려 색인을 게시) =================
// 앱은 시도 번호를 1~99로만 확인한다. 흐름의 상한(MAX_ATTEMPTS=3)은 앱이 강제하지 않으므로, 수동 재실행으로 a4 · a5 파일이 색인에 들어와도 읽는다.
spec("구간 시도 번호 4 ~ 9 · 10 · 99도 읽는다 (수동 재실행). 구간마다 시도 번호가 달라도 된다", async () => {
  const shapes: Record<number, number>[] = [
    { 1: 4 }, { 2: 5 }, { 1: 6 }, { 2: 7 }, { 3: 8 }, { 1: 9 },
    { 1: 10, 2: 1, 3: 99 }, { 1: 4, 2: 5, 3: 6 }, { 1: 4, 2: 7, 3: 9 }, { 3: 99 },
  ];
  for (const attempts of shapes) {
    resetResultChunkCache();
    const set = build(25, { perChunk: 10, perPart: 4, attempts });
    for (const [no, attempt] of Object.entries(attempts)) {
      const prefix = `c${no.padStart(3, "0")}.a${attempt}.`;
      assert.ok(listedNames(set.index).some(name => name.startsWith(prefix)), `${prefix} 파일이 색인에 있어야 한다`);
      assert.equal(set.index.chunks[Number(no) - 1].attempt, attempt);
    }
    const result = await readBoth(readersOf(set.files));
    assert.deepStrictEqual(result.normalized, set.normalized, JSON.stringify(attempts));
    assert.deepStrictEqual(result.diagnostics, set.diagnostics, JSON.stringify(attempts));
  }
});

spec("실패 구간을 다시 돌려(a4) 게시한 색인은 그 구간의 옛 시도(a1~a3) 파일이 폴더에 남아 있어도(깨졌어도) 읽지 않는다", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, attempts: { 2: 4 } });
  const stale = [1, 2, 3].flatMap(a => [`c002.a${a}.meta.json`, `c002.a${a}.people.p01.json`, `c002.a${a}.diag.p01.json`]);
  for (const name of stale) set.files.set(name, "{ 깨진 글자");
  const harness = readersOf(set.files);
  const result = await readBoth(harness);
  assert.deepStrictEqual(result.normalized, set.normalized);
  assert.deepEqual(harness.raws().sort(), listedNames(set.index).sort());
  assert.ok(harness.raws().every(name => !stale.includes(name)));
});

spec("끝난 구간은 보존하고 실패 구간만 다시 돌려 색인을 다시 게시하면(a1 → a4) 그 구간 파일만 새로 받는다", async () => {
  const before = build(30, { perChunk: 10, perPart: 5 });
  const after = build(30, { perChunk: 10, perPart: 5, attempts: { 2: 4 } });
  assert.deepStrictEqual(after.normalized, before.normalized);
  const chunkTwo = after.index.chunks[1];
  assert.equal(chunkTwo.attempt, 4);
  await readBoth(readersOf(before.files));
  const second = readersOf(after.files);
  assert.deepStrictEqual((await readBoth(second)).normalized, after.normalized);
  assert.deepEqual(second.raws().sort(), listedNames(after.index).filter(name => name.startsWith("c002.a4.")).sort());
});

spec("색인이 a5라고 한 조각의 안쪽 시도 번호가 a4이면(수동 재실행 때 파일만 복사한 경우) 던진다", async () => {
  const set = build(12, { perChunk: 6, perPart: 6, attempts: { 1: 5 }, tweak: docs => { docs.chunks[0].people[0].attempt = 4; } });
  await assert.rejects(readBoth(readersOf(set.files)), /구간·시도·순번이 색인과 다릅니다/);
});

// ================= 사람 순서: 앱은 구간 명세(meta.personKeys)가 말한 순서를 그대로 보존한다 =================
// 조각은 personKey 오름차순으로 올라오지만 앱이 그것을 요구하지는 않는다(구간 이음새 first · last만 확인). 단일 파일(전체 계산)은 변환 순서다.
spec("사람 순서가 키 오름차순이 아니어도(변환 순서) 읽고, 구간 안 · 구간 사이 순서를 그대로 보존한다", async () => {
  const orders: [string, (people: Person[]) => Person[]][] = [
    ["거꾸로", people => [...people].reverse()], ["섞기 1", people => shuffled(people, 1)], ["섞기 2", people => shuffled(people, 2)],
  ];
  for (const [label, order] of orders) {
    resetResultChunkCache();
    const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2, order });
    const ids = set.normalized.candidates.map((c: Json) => c.id as string);
    assert.notDeepEqual(ids, [...ids].sort(), `${label}: 키 오름차순이 아니어야 시험이 의미가 있다`);
    const result = await readBoth(readersOf(set.files));
    assert.deepStrictEqual(result.normalized, set.normalized, label);
    assert.deepStrictEqual(result.diagnostics, set.diagnostics, label);
    assert.deepEqual(result.normalized.candidates.map((c: Json) => c.id), ids, label);
    assert.deepEqual((result.diagnostics as Json[]).map(d => d.employeeId), ids, label);
    const parsed = parse(result.normalized, result.diagnostics);
    assert.deepEqual(parsed.drafts.map(d => d.employeeId), ids, label);
  }
});

// ================= T-3: 조립 결과가 기존 parseFileResults를 무수정으로 통과 =================
spec("T-3 조립 결과(슬림 근거)는 기존 parseFileResults를 그대로 통과하고 단일 파일 결과와 같은 값을 낸다", async () => {
  const set = build(25, { perChunk: 10, perPart: 4, commonParts: 2 });
  const { normalized, diagnostics } = await readBoth(readersOf(set.files));
  const viaIndex = parse(normalized, diagnostics);
  const viaSingle = parse(set.normalized, set.diagnostics);
  assert.deepStrictEqual(viaIndex, viaSingle);
  assert.equal(viaIndex.drafts.length, 25);
  assert.equal(viaIndex.evidence.length, 25 * SKILLS_PER_TRACK);
  assert.equal(viaIndex.questions.length, TRACKS.length * SKILLS_PER_TRACK * QUESTIONS_PER_SKILL);
});

// parseFileResults는 사람 · 응답 · 근거 · 진단을 사람 키 색인(Map)으로 맞춘다. 위치로 비교하는 곳은 응시자 배열과 normalized.candidates 사이 하나뿐이고,
// sharepoint.ts가 둘에 같은 배열을 넘기므로 사람 순서가 키 오름차순이든 변환 순서든 통과한다.
spec("T-3 parseFileResults: 사람 순서가 달라도 사람별 진단 · 근거 · 문항 통계는 같고, 응시자 배열이 normalized.candidates와 다른 순서면 던진다", () => {
  const sorted = build(18, { perChunk: 7, perPart: 4 });
  const base = parse(sorted.normalized, sorted.diagnostics);
  const byPerson = (parsed: ReturnType<typeof parse>) => ({
    drafts: new Map(parsed.drafts.map(draft => [draft.employeeId, draft])),
    evidence: new Map(parsed.evidence.map((e: Json) => [`${e.employeeId}|${e.skill}`, e])),
  });
  const expected = byPerson(base);
  for (const seed of [1, 2, 3, 4, 5]) {
    const set = build(18, { perChunk: 7, perPart: 4, order: people => shuffled(people, seed) });
    const ids = set.normalized.candidates.map((c: Json) => c.id);
    assert.notDeepEqual(ids, [...ids].sort(), `seed ${seed}: 키 오름차순이 아니어야 시험이 의미가 있다`);
    const parsed = parse(set.normalized, set.diagnostics);
    assert.deepStrictEqual(byPerson(parsed), expected, `seed ${seed}`);
    assert.deepStrictEqual(parsed.questions, base.questions, `seed ${seed} 문항 통계`);
    assert.deepEqual(parsed.drafts.map(d => d.employeeId), ids, "진단 목록은 입력 진단 순서를 따른다");
    // 응답 · 근거 · 진단 배열이 따로 섞여도 사람 키로 맞춘다
    const loose = { ...sorted.normalized, responses: shuffled(sorted.normalized.responses as Json[], seed),
      diagnosticEvidence: shuffled(sorted.normalized.diagnosticEvidence as Json[], seed + 10) };
    assert.deepStrictEqual(byPerson(parse(loose, shuffled(sorted.diagnostics, seed + 20))), expected, `seed ${seed} 응답 · 근거 · 진단만 섞음`);
  }
  const reordered = shuffled(sorted.normalized.candidates as CandidateRecord[], 3);
  assert.throws(() => parseFileResults(sorted.normalized, sorted.diagnostics, contextOf(sorted.normalized), reordered), /응시자 누락·중복·건수 불일치/);
});

// 조립 결과의 사람 · 진단 객체는 실행별 기억에 든 객체와 같은 것이다(복사 없음: 1,000명에서 조립이 힙을 거의 늘리지 않는 이유).
// 그래서 읽는 쪽이 값을 바꾸면 다음 5초 재조회가 오염된다. 깊게 얼린 입력으로 읽는 쪽이 값을 바꾸지 않는다는 것을 고정한다.
spec("T-3 조립 결과는 기억과 같은 객체를 나눠 쓴다: 깊게 얼려도 parseFileResults · applyFileDiagnostic이 통과하고 다시 읽은 값은 그대로다", async () => {
  const set = build(14, { perChunk: 5, perPart: 3, commonParts: 2 });
  const first = await readBoth(readersOf(set.files));
  const frozen = new Set<unknown>();
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== "object" || frozen.has(value)) return;
    frozen.add(value);
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  };
  freeze(first.normalized);
  freeze(first.diagnostics);
  const parsed = parse(first.normalized, first.diagnostics);
  const draftById = new Map(parsed.drafts.map(draft => [draft.employeeId, draft]));
  const applied = (first.normalized.candidates as CandidateRecord[]).map(c => applyFileDiagnostic(c, draftById.get(c.id)!, true));
  assert.equal(applied.length, 14);
  assert.ok(applied.every(c => c.aiStatus === "검수완료"));
  const again = await readBoth(readersOf(set.files));
  assert.deepStrictEqual(again.normalized, set.normalized);
  assert.deepStrictEqual(again.diagnostics, set.diagnostics);
});

// ================= T-4: 읽기 성능 =================
function collector(): (() => void) | undefined {
  try { setFlagsFromString("--expose_gc"); return runInNewContext("gc") as () => void; } catch { return undefined; }
}
// 합성 조각을 만든 뒤 파일 글자만 남긴다(만드는 데 쓴 객체가 힙 측정에 섞이지 않도록 함수로 뺀다)
function syntheticFiles(count: number) {
  const set = build(count, { perChunk: 10, perPart: 8, pad: 5000 });
  const listed = listedNames(set.index);
  return { files: set.files, runId: set.runId, batchKey: set.batchKey, listedCount: listed.length, maxFile: Math.max(...listed.map(name => size(set.files.get(name)!))) };
}
// 같은 순서로 잰다: 처음 읽기(결과를 쥔 채 힙) → parseFileResults(그 결과를 쥔 채 힙) → 결과를 놓고 기억만 → 5초 폴링 재조회 → 기억도 비운 뒤.
// 값을 만드는 단계는 따로 함수로 빼서, 그 함수가 끝나면 쥐고 있던 값이 함께 사라지게 한다(호출 중인 함수 안의 임시 값은 GC가 살아 있는 것으로 본다).
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value)); // 큰 글자는 이 함수 안에서만 만들어져 곧 버려진다
async function coldPhase(files: Map<string, string>, runId: string, batchKey: string, heapMb: () => number) {
  let t = performance.now();
  const result = await readBoth(readersOf(files), runId, batchKey);
  const cold = performance.now() - t;
  const bytes = bytesOf(result.normalized);
  const withResult = heapMb();
  t = performance.now();
  const parsed = parse(result.normalized, result.diagnostics);
  const parseMs = performance.now() - t;
  const withParsed = heapMb();
  return { cold, bytes, parseMs, drafts: parsed.drafts.length, withResult, withParsed };
}
async function pollPhase(files: Map<string, string>, runId: string, batchKey: string) {
  const poll = readersOf(files);
  const t = performance.now();
  const result = await readBoth(poll, runId, batchKey);
  return { reread: performance.now() - t, polled: result.normalized.candidates.length, pollCalls: poll.calls };
}
async function measure(files: Map<string, string>, runId: string, batchKey: string) {
  const gc = collector();
  const heapMb = () => { gc?.(); gc?.(); return process.memoryUsage().heapUsed / 1_048_576; };
  resetResultChunkCache();
  const base = heapMb();
  const first = await coldPhase(files, runId, batchKey, heapMb);
  const cacheOnly = heapMb() - base;
  const again = await pollPhase(files, runId, batchKey);
  resetResultChunkCache();
  const released = heapMb() - base;
  return { ...first, ...again, gc: Boolean(gc), resultAndCache: first.withResult - base, parsedAlso: first.withParsed - first.withResult, cacheOnly, released };
}
type Measured = Awaited<ReturnType<typeof measure>>;
const delta = (mb: number) => `${mb < 0 ? "-" : "+"}${Math.abs(mb).toFixed(0)}MB`;
const describeMeasure = (m: Measured) => `조립 normalized ${(m.bytes / 1_048_576).toFixed(1)}MB · 첫 읽기 ${m.cold.toFixed(0)}ms · 폴링 재조회 ${m.reread.toFixed(0)}ms · parseFileResults ${m.parseMs.toFixed(0)}ms · `
  + (m.gc ? `힙: 기억만 ${m.cacheOnly.toFixed(0)}MB · 조립 결과를 더 쥐면 ${delta(m.resultAndCache - m.cacheOnly)} · parseFileResults 결과를 더 쥐면 ${delta(m.parsedAlso)} · 기억을 비운 뒤 기준선 대비 ${delta(m.released)}` : "힙 측정 못 함(gc 없음)");
function assertMeasured(m: Measured, count: number, floorMb: number) {
  assert.deepEqual(m.pollCalls, ["json:result-index.json"], "5초 폴링은 색인만 다시 받는다");
  assert.equal(m.drafts, count);
  assert.equal(m.polled, count);
  assert.ok(m.bytes > floorMb * 1_048_576, `조립 크기가 실제 규모(사람당 약 7KB)에 가까워야 한다: ${m.bytes}`);
  assert.ok(m.cold < 20_000, `첫 읽기 ${m.cold}ms`);
  assert.ok(m.reread < Math.max(m.cold, 100), `폴링 재조회 ${m.reread}ms는 첫 읽기 ${m.cold}ms보다 빨라야 한다`);
  assert.ok(m.parseMs < 10_000, `parseFileResults ${m.parseMs}ms`);
  if (m.gc) {
    assert.ok(m.resultAndCache < 1000, `힙 ${m.resultAndCache}MB`);
    assert.ok(m.released < Math.max(5, m.cacheOnly * 0.25), `기억을 비운 뒤에도 힙이 ${m.released}MB 남았다(기억만 ${m.cacheOnly}MB)`);
  }
}
spec("T-4 측정: 합성 500 · 1,000명(사람당 약 7KB · 진단 약 4KB, 조각 8명씩) 읽기 · 폴링 재조회 · parseFileResults · 메모리", async () => {
  const rows: string[] = [];
  for (const count of [500, 1000]) {
    const { files, runId, batchKey, listedCount, maxFile } = syntheticFiles(count);
    const m = await measure(files, runId, batchKey);
    rows.push(`${count}명(합성): 파일 ${listedCount}개(최대 ${(maxFile / 1000).toFixed(0)}KB) · ${describeMeasure(m)}`);
    assert.ok(maxFile <= 200_000);
    assertMeasured(m, count, count === 1000 ? 5 : 2.5);
  }
  console.log(rows.join("\n"));
});

// ================= sharepoint.ts 연결(원본 글자 확인: 이 파일은 노드 시험에서 불러올 수 없다) =================
test("sharepoint.ts는 색인 방식 실행의 폴링에서 폴더 목록을 받지 않고, 색인과 명세는 수정 시각 기억 없이 매번 읽는다", () => {
  const source = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ RESULT_INDEX_NAME \} from "\.\/resultIndex";/);
  assert.match(source, /if \(file === CHUNK_MANIFEST_NAME \|\| file === RESULT_INDEX_NAME\) return readRunJson\(key, runId, file\);/);
  assert.match(source, /stamps \?\?= runFileStamps\(key, runId\)/);
  assert.doesNotMatch(source, /const stamps = await runFileStamps\(key, runId\)/);
});

// ================= 실제 G-0 픽스처(읽기만 한다. 저장소로 복사하지 않는다) =================
const FIXTURES = "C:/Contoso_Contoso/성능시험/b프라임_픽스처";
const SETS = ["edge01", "edge07", "edge10", "edge13", "edge13-retry", "n100", "n300", "n1000"];
const haveFixtures = SETS.every(set => existsSync(`${FIXTURES}/${set}/${RESULT_INDEX_NAME}`)
  && existsSync(`${FIXTURES}/_expected/${set}.normalized.json`) && existsSync(`${FIXTURES}/_expected/${set}.diagnostics.json`));
const loadSet = (set: string) => new Map(readdirSync(`${FIXTURES}/${set}`).map(name => [name, readFileSync(`${FIXTURES}/${set}/${name}`, "utf8")] as const));
const loadExpected = (set: string) => ({ normalized: JSON.parse(readFileSync(`${FIXTURES}/_expected/${set}.normalized.json`, "utf8")) as Json,
  diagnostics: JSON.parse(readFileSync(`${FIXTURES}/_expected/${set}.diagnostics.json`, "utf8")) as unknown[] });

for (const set of SETS) {
  spec(`G-0 픽스처 ${set}: 합쳐 읽은 결과가 기대 결과와 같고, 색인에 적힌 파일만 한 번씩 읽고, parseFileResults를 그대로 통과한다`, async () => {
    const files = loadSet(set);
    const index = JSON.parse(files.get(RESULT_INDEX_NAME)!);
    const harness = readersOf(files);
    const { normalized, diagnostics } = await readBoth(harness, index.runId, index.batchKey);
    const expected = loadExpected(set);
    assert.deepStrictEqual(normalized, expected.normalized);
    assert.deepStrictEqual(diagnostics, expected.diagnostics);
    assert.deepEqual(harness.raws().sort(), listedNames(index).sort());
    const listed = new Set(listedNames(index));
    if (set === "edge13-retry") assert.ok([...files.keys()].some(name => !listed.has(name) && name.startsWith("c002.a1.")), "색인에 없는 옛 시도 파일이 폴더에 있어야 시험이 의미가 있다");
    const parsed = parse(normalized, diagnostics);
    assert.equal(parsed.drafts.length, index.headcount);
    assert.deepStrictEqual(parsed, parse(expected.normalized, expected.diagnostics));
  }, { skip: !haveFixtures });
}

spec("G-0 픽스처 n100: 조각 한 글자 변조 · 파일 누락 · 다른 세트의 색인 · 다른 실행으로 읽기는 모두 막힌다", async () => {
  const files = loadSet("n100");
  const index = JSON.parse(files.get(RESULT_INDEX_NAME)!);
  const victim = index.chunks[3].files[0].name as string;
  const tampered = new Map(files);
  tampered.set(victim, files.get(victim)!.replace(/"P/, `"Q`));
  await assert.rejects(readBoth(readersOf(tampered), index.runId, index.batchKey), /읽어 온 조각이 명세와 다릅니다/);
  resetResultChunkCache();
  const lost = new Map(files);
  lost.delete(victim);
  await assert.rejects(readBoth(readersOf(lost), index.runId, index.batchKey), /404/);
  resetResultChunkCache();
  await assert.rejects(readBoth(readersOf(files), runIdOf(7), index.batchKey), /회차·실행이 요청과 다릅니다/);
  // 같은 실행 ID를 쓰는 다른 세트(edge10)의 색인만 섞으면 구간 파일 이름은 같아도 SHA-256이 달라 막힌다(파일까지 바꿔 섞으면 그냥 그 세트다)
  resetResultChunkCache();
  const mixed = new Map(files);
  mixed.set(RESULT_INDEX_NAME, readFileSync(`${FIXTURES}/edge10/${RESULT_INDEX_NAME}`, "utf8"));
  await assert.rejects(readBoth(readersOf(mixed), index.runId, index.batchKey), /읽어 온 조각이 명세와 다릅니다|404/);
  resetResultChunkCache();
  const foreign = new Map(files);
  foreign.set(RESULT_INDEX_NAME, readFileSync(`${FIXTURES}/n300/${RESULT_INDEX_NAME}`, "utf8"));
  await assert.rejects(readBoth(readersOf(foreign), index.runId, index.batchKey), /회차·실행이 요청과 다릅니다/);
}, { skip: !haveFixtures });

spec("T-4 측정: 실제 G-0 픽스처 n1000(파일 403개 · 11.4MB)의 읽기 시간 · 폴링 재조회 · parseFileResults · 힙", async () => {
  const files = loadSet("n1000");
  const index = JSON.parse(files.get(RESULT_INDEX_NAME)!);
  const m = await measure(files, index.runId, index.batchKey);
  console.log(`1000명(실제 G-0 픽스처 n1000): ${describeMeasure(m)}`);
  assertMeasured(m, 1000, 5);
}, { skip: !haveFixtures });
