// 변환기 쓰기 쪽 양보(Job) 시험: 생성기 변형이 기존 동기 구현과 바이트까지 같고, 실제로 중간중간 양보하는지 본다.
// 기대 SHA-256은 양보 장치를 넣기 전(HEAD)의 동기 구현으로 같은 입력을 돌려 얻은 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inflateSync } from "fflate";
// @ts-ignore pako에는 @types가 없다.
import pako from "pako";
import { PyDate, PyDateTime, PyFloat } from "../src/engine/convert/pyvalue.ts";
import type { Cell } from "../src/engine/convert/pyvalue.ts";
import { fixCoreTime, makeReproducible, makeReproducibleJob, spreadsheetBytes, spreadsheetBytesJob } from "../src/engine/convert/xlsxWrite.ts";
import { questionDocBytes, questionDocBytesJob, warmDocxTemplateJob } from "../src/engine/convert/docxWrite.ts";
import { staticPart, staticPartJob } from "../src/engine/convert/docxTemplate.ts";
import { crc32, crc32Job, deflateRaw, deflateRawJob, inflateRawJob, packJob, readZip, readZipJob, writeZip, writeZipJob } from "../src/engine/convert/zipWrite.ts";
import type { ZipEntry } from "../src/engine/convert/zipWrite.ts";
import { emptyStats, runAsync, runSync } from "../src/engine/convert/yielding.ts";
import type { Job } from "../src/engine/convert/yielding.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0;
const noYield = async () => {};

// 틱(양보 자리) 수를 세며 끝까지 돌린다
function drain<T>(job: Job<T>): { value: T; ticks: number } {
  let ticks = 0;
  for (;;) {
    const step = job.next();
    if (step.done) return { value: step.value, ticks };
    ticks++;
  }
}

// ── 입력 만들기 (고정 시드 없이 결정적) ──
function bigSheet(rows: number, cols: number): Cell[][] {
  const grid: Cell[][] = [Array.from({ length: cols }, (_, c) => `열${c}`)];
  for (let r = 1; r < rows; r++) {
    grid.push(
      Array.from({ length: cols }, (_, c): Cell => {
        switch ((r + c) % 8) {
          case 0: return `이름 ${r}-${c} & <x>`;
          case 1: return r * c - 7;
          case 2: return new PyFloat((r + c) / 7);
          case 3: return new PyDate(2026, 1 + (r % 12), 1 + (c % 28));
          case 4: return (r + c) % 2 === 0;
          case 5: return null;
          case 6: return new PyDateTime(2026, 1 + (r % 12), 1 + (c % 28), r % 24, c % 60, 7);
          default: return "😀 long ".repeat(1 + (r % 5)) + " 끝 ";
        }
      }),
    );
  }
  return grid;
}

function specialQuestions(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    title: `문항 ${i} & <t>`,
    skill: "스킬",
    type: i % 3 ? "객관식" : "",
    max: i % 4 === 0 ? 2.5 : 5,
    answer: `정답\t${i}`,
    explanation: `첫 줄\r\n둘째 줄\t탭 😀 &lt; ${"긴 설명 ".repeat(i % 40)} `,
  }));
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['<row r="', '<c r="A', ' s="1" t="inlineStr"><is><t>', "홍길동", "&#54861;", "</t></is></c>", "</row>", "0.123456789", "문항", "abc "];
function textData(size: number, seed: number): Uint8Array {
  const r = rng(seed);
  const out = new Uint8Array(size);
  const encoder = new TextEncoder();
  let at = 0;
  while (at < size) {
    const word = encoder.encode(WORDS[Math.floor(r() * WORDS.length)] + (r() < 0.5 ? Math.floor(r() * 100000) : ""));
    for (let j = 0; j < word.length && at < size; j++) out[at++] = word[j];
  }
  return out;
}
function randomData(size: number, seed: number): Uint8Array {
  const r = rng(seed);
  return Uint8Array.from({ length: size }, () => Math.floor(r() * 256));
}
const repeatData = (size: number) => Uint8Array.from({ length: size }, (_, i) => 65 + (i % 3));
const zeroData = (size: number) => new Uint8Array(size);

// ── A. deflate ──
test("deflateRawJob = pako.deflateRaw(level 6) 바이트 일치 (크기 × 데이터 종류)", () => {
  const sizes = [0, 1, 2, 100, 4096, 16383, 16384, 16385, 32767, 32768, 32769, 65535, 65536, 65537, 100_001, 262_145, 1_048_577, 5 * 1024 * 1024];
  const generators: Array<[string, (size: number, seed: number) => Uint8Array, number]> = [
    ["text", textData, 5 * 1024 * 1024],
    ["random", randomData, 1_048_577],
    ["repeat", (size) => repeatData(size), 1_048_577],
    ["zeros", (size) => zeroData(size), 1_048_577],
  ];
  let checked = 0;
  for (const size of sizes) {
    for (const [name, make, limit] of generators) {
      if (size > limit) continue;
      const data = make(size, size + 7);
      const want = pako.deflateRaw(data, { level: 6 });
      assert.ok(same(want, runSync(deflateRawJob(data))), `${name} ${size} (runSync)`);
      assert.ok(same(want, deflateRaw(data)), `${name} ${size} (deflateRaw)`);
      checked++;
    }
  }
  assert.ok(checked > 50);
});

test("deflateRawJob: 큰 입력은 중간에 양보하고, 작은 입력은 양보하지 않는다", async () => {
  const big = textData(1_000_000, 5);
  const { value, ticks } = drain(deflateRawJob(big));
  assert.ok(ticks >= 30, `ticks=${ticks}`);
  assert.ok(same(value, pako.deflateRaw(big, { level: 6 })));
  assert.equal(drain(deflateRawJob(textData(1000, 1))).ticks, 0);
  const stats = emptyStats();
  const viaAsync = await runAsync(deflateRawJob(big), { yield: noYield, sliceMs: 0, stats });
  assert.ok(same(viaAsync, value));
  assert.ok(stats.yields >= 30);
});

test("deflateRawJob: 조각 크기와 무관하게 zlib 출력이 같다 (pako 스트리밍 직접 확인)", () => {
  const data = textData(300_000, 11);
  const want = pako.deflateRaw(data, { level: 6 });
  for (const slice of [1, 997, 4096, 16384, 65537, 123_457]) {
    if (slice === 1 && data.length > 50_000) continue;
    const deflator = new pako.Deflate({ raw: true, level: 6 });
    for (let at = 0; at < data.length; at += slice) deflator.push(data.subarray(at, Math.min(at + slice, data.length)), at + slice >= data.length);
    assert.ok(same(want, deflator.result), `slice ${slice}`);
  }
});

test("crc32Job·packJob = crc32 / (deflateRaw, crc32)", () => {
  const data = textData(900_000, 3);
  assert.equal(runSync(crc32Job(data)), crc32(data));
  assert.equal(crc32(new Uint8Array(0)), 0);
  assert.ok(drain(crc32Job(data)).ticks >= 2);
  const packed = runSync(packJob(data));
  assert.ok(same(packed.compressed, pako.deflateRaw(data, { level: 6 })));
  assert.equal(packed.crc, crc32(data));
});

// ── A. zip 읽기·쓰기 ──
const MIXED: Array<ZipEntry | [string, Uint8Array]> = [
  { name: "a.txt", data: new TextEncoder().encode("hello ".repeat(50_000)) },
  { name: "b.bin", data: Uint8Array.from({ length: 70_000 }, (_, i) => (i * 2654435761) >>> 24) },
  { name: "c.txt", data: new Uint8Array(0) },
  { name: "d/e.xml", data: new TextEncoder().encode("<a>한글</a>".repeat(30_000)), method: 0 },
  ["f.txt", new TextEncoder().encode("tuple entry ".repeat(10_000))],
];
const ZIP_MIXED_SHA = "eaa9274884c43146a257a5e3d92750816f8a6b94f33cc2f7e0a0ae2cf1b848ee";

test("writeZipJob: 이전 구현과 같은 바이트, 항목 사이에서 양보", async () => {
  assert.equal(sha256(writeZip(MIXED)), ZIP_MIXED_SHA);
  const { value, ticks } = drain(writeZipJob(MIXED));
  assert.equal(sha256(value), ZIP_MIXED_SHA);
  assert.ok(ticks >= MIXED.length);
  assert.equal(sha256(await runAsync(writeZipJob(MIXED), { yield: noYield, sliceMs: 0 })), ZIP_MIXED_SHA);
  // 제너레이터를 항목으로 받아도 된다
  function* gen() {
    yield* MIXED;
  }
  assert.equal(sha256(writeZip(gen())), ZIP_MIXED_SHA);
});

test("writeZipJob: 미리 압축한 항목(packed)은 같은 바이트를 내고 다시 압축하지 않는다", () => {
  const data = textData(200_000, 8);
  const plain = writeZip([{ name: "x.xml", data }]);
  const packed = writeZip([{ name: "x.xml", data, packed: runSync(packJob(data)) }]);
  assert.ok(same(plain, packed));
  assert.equal(readZip(plain)[0].data.length, data.length);
});

test("readZipJob·inflateRawJob = readZip·inflateSync (압축비가 큰 데이터 포함)", async () => {
  const entries: ZipEntry[] = [
    { name: "text.xml", data: textData(700_000, 21) },
    { name: "zeros.bin", data: zeroData(3_000_000) },
    { name: "random.bin", data: randomData(300_000, 4) },
    { name: "small.txt", data: new TextEncoder().encode("작은 파일") },
    { name: "empty", data: new Uint8Array(0) },
    { name: "stored.xml", data: textData(50_000, 2), method: 0 },
  ];
  const zip = writeZip(entries);
  const sync = readZip(zip);
  const job = await runAsync(readZipJob(zip), { yield: noYield, sliceMs: 0 });
  assert.equal(job.length, entries.length);
  job.forEach((entry, i) => {
    assert.equal(entry.name, entries[i].name);
    assert.equal(entry.method, entries[i].method ?? 8);
    assert.ok(same(entry.data, entries[i].data), entry.name);
    assert.ok(same(entry.data, sync[i].data), entry.name);
  });
  for (const size of [0, 1, 5000, 100_000, 2_000_000]) {
    const raw = pako.deflateRaw(textData(size, size), { level: 6 });
    if (size === 0) continue;
    assert.ok(same(runSync(inflateRawJob(raw)), inflateSync(raw)), `inflate ${size}`);
  }
  const zerosRaw = pako.deflateRaw(zeroData(4_000_000), { level: 6 });
  const zerosJob = drain(inflateRawJob(zerosRaw, 4_000_000));
  assert.ok(same(zerosJob.value, zeroData(4_000_000)));
  assert.ok(zerosJob.ticks >= 10, `zeros ticks=${zerosJob.ticks}`);
  assert.ok(same(runSync(inflateRawJob(zerosRaw)), zerosJob.value)); // 힌트가 없으면 한 번에 풀지만 바이트는 같다
  const zerosZip = writeZip([{ name: "zeros.bin", data: zeroData(4_000_000) }]);
  assert.ok(drain(readZipJob(zerosZip)).ticks >= 10); // 압축이 아주 잘 되는 항목도 헤더의 풀린 크기를 보고 잘게 푼다
  assert.throws(() => readZip(new Uint8Array(10)), /not a zip file/);
});

// ── B. xlsx ──
const SHEETS_A = (): Array<[string, Cell[][]]> => [["Data", bigSheet(500, 60)], ["Second", bigSheet(40, 5)], ["빈", []]];
const XLSX_A_SHA = "2d4889053c80e4f09f4f4ddb3980650b69c6f374a3facf4fe008df4afbdfe4fa";
const XLSX_B_SHA = "96c76de165c2625b7007003d13af5fe917dd0da0f915a0bc349eab83771c712c";

test("spreadsheetBytesJob = 이전 동기 구현 (runSync·runAsync·동기 래퍼 모두)", async () => {
  assert.equal(sha256(spreadsheetBytes(SHEETS_A(), "src", 2026, "cls", 2, null)), XLSX_A_SHA);
  assert.equal(sha256(runSync(spreadsheetBytesJob(SHEETS_A(), "src", 2026, "cls", 2, null))), XLSX_A_SHA);
  const stats = emptyStats();
  const viaAsync = await runAsync(spreadsheetBytesJob(SHEETS_A(), "src", 2026, "cls", 2, null), { yield: noYield, sliceMs: 0, stats });
  assert.equal(sha256(viaAsync), XLSX_A_SHA);
  assert.ok(stats.yields > 5);
  assert.equal(sha256(await runAsync(spreadsheetBytesJob(SHEETS_A(), "src", 2026, "cls", 2, null))), XLSX_A_SHA); // 기본 양보 설정
});

test("spreadsheetBytesJob: 5000행 시트에서 여러 번 양보하고 같은 바이트", async () => {
  const sheets = (): Array<[string, Cell[][]]> => [["Big", bigSheet(5000, 6)]];
  const { value, ticks } = drain(spreadsheetBytesJob(sheets(), "src", 2026, "cls", 1, "k"));
  assert.equal(sha256(value), XLSX_B_SHA);
  assert.ok(ticks > 20, `ticks=${ticks}`);
  const stats = emptyStats();
  const viaAsync = await runAsync(spreadsheetBytesJob(sheets(), "src", 2026, "cls", 1, "k"), { yield: noYield, sliceMs: 0, stats });
  assert.equal(sha256(viaAsync), XLSX_B_SHA);
  assert.equal(stats.yields, ticks);
});

test("spreadsheetBytesJob: 오류도 동기 구현과 같다 (잘못된 글자·시트 이름·변환 못 하는 값)", () => {
  const bad = (sheets: Array<[string, Cell[][]]>) => () => runSync(spreadsheetBytesJob(sheets, "s", 2026, "c"));
  assert.throws(bad([["x", [["a\u0001"]]]]), { name: "IllegalCharacterError" });
  assert.throws(bad([["a/b", [["a"]]]]), /Invalid character \/ found in sheet title/);
  assert.throws(bad([["x", [["\ufffe"]]]]), /All strings must be XML compatible/);
  assert.throws(() => spreadsheetBytes([["x", [["a\u0001"]]]], "s", 2026, "c"), { name: "IllegalCharacterError" });
});

test("makeReproducibleJob = makeReproducible, fixCoreTime", async () => {
  const source = spreadsheetBytes(SHEETS_A(), "src", 2026, "cls", 2, null);
  assert.equal(sha256(makeReproducible(source)), XLSX_A_SHA);
  assert.equal(sha256(runSync(makeReproducibleJob(source))), XLSX_A_SHA);
  assert.equal(sha256(await runAsync(makeReproducibleJob(source), { yield: noYield, sliceMs: 0 })), XLSX_A_SHA);
  const core = new TextEncoder().encode('<x><dcterms:created a="b">2020-05-06T07:08:09Z</dcterms:created><dcterms:modified>x</dcterms:modified></x>');
  assert.equal(new TextDecoder().decode(fixCoreTime(core)), '<x><dcterms:created a="b">2000-01-01T00:00:00Z</dcterms:created><dcterms:modified>2000-01-01T00:00:00Z</dcterms:modified></x>');
});

// ── C. docx ──
const DOCX_60_SHA = "07f7dafbd526e7c1792cf84dfedcda838c11f911bb6ebd278af6a84c8f311bad";
const DOCX_1200_SHA = "26bf9a68fd031c2e2b4b495bb175ae4adc793e6285605c7650190b02ef4159d4";

test("questionDocBytesJob = 이전 동기 구현 (탭·줄바꿈·비 BMP 글자 포함)", async () => {
  assert.equal(sha256(questionDocBytes("트랙", specialQuestions(60), "분야", "b1")), DOCX_60_SHA);
  assert.equal(sha256(runSync(questionDocBytesJob("트랙", specialQuestions(60), "분야", "b1"))), DOCX_60_SHA);
  const stats = emptyStats();
  const viaAsync = await runAsync(questionDocBytesJob("트랙", specialQuestions(60), "분야", "b1"), { yield: noYield, sliceMs: 0, stats });
  assert.equal(sha256(viaAsync), DOCX_60_SHA);
  assert.ok(stats.yields >= 10);
});

test("questionDocBytesJob: 문항 1200개는 여러 번 양보하고 같은 바이트", async () => {
  const { value, ticks } = drain(questionDocBytesJob("트랙", specialQuestions(1200), null, null));
  assert.equal(sha256(value), DOCX_1200_SHA);
  assert.ok(ticks > 20, `ticks=${ticks}`);
  assert.equal(sha256(await runAsync(questionDocBytesJob("트랙", specialQuestions(1200), null, null), { yield: noYield, sliceMs: 0 })), DOCX_1200_SHA);
});

test("questionDocBytesJob: 오류가 동기 구현과 같다", () => {
  const run = (questions: Array<Record<string, unknown>>) => () => runSync(questionDocBytesJob("t", questions));
  const ok = { title: "a", skill: "s", type: "t", max: 1, answer: "x", explanation: "y" };
  assert.throws(run([{ ...ok, explanation: "나쁜\u0001글자" }]), /All strings must be XML compatible/);
  assert.throws(run([{ ...ok, explanation: "짝 없는 \ud800 서로게이트" }]), /All strings must be XML compatible/);
  assert.throws(run([{ ...ok, explanation: "탭\t다음 줄\n\ufffe" }]), /All strings must be XML compatible/);
  assert.throws(run([{ ...ok, answer: null }]), TypeError);
  const { title: _title, ...noTitle } = ok;
  assert.throws(run([noTitle]), /KeyError: 'title'/);
  assert.throws(() => questionDocBytes("t", [{ ...ok, answer: 3 }]), TypeError);
});

test("템플릿 정적 파트: 한 번만 풀고 Job 변형과 같은 바이트, 이후 호출은 빠르다", async () => {
  const fromJob = await runAsync(staticPartJob("word/styles.xml"), { yield: noYield, sliceMs: 0 });
  const fromSync = staticPart("word/styles.xml");
  assert.ok(fromJob && fromSync && same(fromJob, fromSync));
  assert.equal(staticPart("word/styles.xml"), fromSync); // 캐시된 같은 객체
  assert.equal(staticPart("word/document.xml"), null);
  assert.equal(drain(warmDocxTemplateJob()).ticks, 0); // 이미 데워졌다면 양보 없이 끝난다
  const t = performance.now();
  for (let i = 0; i < 5; i++) questionDocBytes("트랙", specialQuestions(17), "분야", "b");
  assert.ok(performance.now() - t < 1500);
});

test("두 작업을 동시에 돌려도(서로 끼어들어도) 결과가 그대로다", async () => {
  const [x, d, y, e] = await Promise.all([
    runAsync(spreadsheetBytesJob(SHEETS_A(), "src", 2026, "cls", 2, null), { yield: noYield, sliceMs: 0 }),
    runAsync(questionDocBytesJob("트랙", specialQuestions(60), "분야", "b1"), { yield: noYield, sliceMs: 0 }),
    runAsync(spreadsheetBytesJob([["Big", bigSheet(5000, 6)]], "src", 2026, "cls", 1, "k"), { yield: noYield, sliceMs: 0 }),
    runAsync(questionDocBytesJob("트랙", specialQuestions(1200), null, null), { yield: noYield, sliceMs: 0 }),
  ]);
  assert.equal(sha256(x), XLSX_A_SHA);
  assert.equal(sha256(d), DOCX_60_SHA);
  assert.equal(sha256(y), XLSX_B_SHA);
  assert.equal(sha256(e), DOCX_1200_SHA);
});
