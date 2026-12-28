// 앱 산출물 TS 포팅 ↔ 정본(파이썬) 파일 단위 대조. 파이썬 쪽 기대 파일은 `python scripts/parity/artifacts_parity.py gen`이 임시 폴더에 만든다.
//   node scripts/parity/artifacts_parity_run.ts [<gen 출력 폴더>] [<데이터 세트 이름(쉼표로 여러 개)>]
// 데이터 세트마다: 부모 파일(common·plan, python·js 숫자 모드) · 구간 입력 · 변형(plain/flagged/retry/js)별 저장 파일·meta·색인을 바이트와 sha256까지 비교하고,
// CHUNKS_INCOMPLETE(마지막 구간 meta 없음) 결과와 자기 검증(selfVerify)도 확인한다. 큰 데이터는 저장소 밖(%TEMP%)에 있고 저장소에는 두지 않는다.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";

import {
  assembleIndex, buildChunkFiles, ChunkError, planChunks, selectChunk, selfVerify,
  type ArtifactFile, type MetaFiles, type NumberMode, type PlanResult,
} from "../../src/engine/artifacts/index.ts";
import { dumps } from "../../src/engine/artifacts/pyjson.ts";
import { artifactJsonOptions } from "../../src/engine/artifacts/numberPaths.ts";
import { reviewTargets, textCheckResultsOf, textCheckSummary } from "../../src/engine/artifacts/validateDiagnostics.ts";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const root = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : join(env.TEMP ?? ".", "artifacts_parity", "parity");
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const encoder = new TextEncoder();
const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf8"));
const readBytes = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
const nodeSha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

class Tally {
  files = 0;
  fileMismatch = 0;
  checks = 0;
  checkMismatch = 0;
  notes: string[] = [];

  file(label: string, actual: Uint8Array | undefined, expected: Uint8Array | undefined): void {
    this.files += 1;
    if (actual === undefined || expected === undefined) return this.badFile(label, actual === undefined ? "TS가 이 파일을 만들지 않았습니다" : "기대 파일이 없습니다(TS가 더 만들었습니다)");
    if (actual.length === expected.length && Buffer.compare(actual, expected) === 0) return;
    let at = 0;
    while (at < actual.length && at < expected.length && actual[at] === expected[at]) at += 1;
    const show = (bytes: Uint8Array) => Buffer.from(bytes.slice(Math.max(0, at - 30), at + 50)).toString("utf8").replaceAll("\n", "\\n");
    this.badFile(label, `바이트 ${actual.length}≠${expected.length}, 첫 차이 오프셋 ${at}\n      TS : …${show(actual)}\n      PY : …${show(expected)}`);
  }

  private badFile(label: string, detail: string): void {
    this.fileMismatch += 1;
    if (this.notes.length < 40) this.notes.push(`  ✗ ${label}: ${detail}`);
  }

  check(label: string, condition: boolean, detail = ""): void {
    this.checks += 1;
    if (condition) return;
    this.checkMismatch += 1;
    if (this.notes.length < 40) this.notes.push(`  ✗ ${label}${detail ? `: ${detail}` : ""}`);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function compareParent(tally: Tally, label: string, result: PlanResult, expectedDir: string, summary: Json): void {
  tally.check(`${label} status`, result.status === (summary.status === "hold" ? "hold" : "ok"), `${result.status} vs ${summary.status}`);
  tally.check(`${label} runId·headcount·chunkCount·reviewRequiredCount`,
    result.runId === summary.runId && result.headcount === summary.headcount && result.chunkCount === summary.chunkCount && result.reviewRequiredCount === summary.reviewRequiredCount);
  tally.check(`${label} params`, same(result.params, summary.params));
  tally.check(`${label} parentRow`, same(result.parentRow, summary.parentRow), `${JSON.stringify(result.parentRow)} vs ${JSON.stringify(summary.parentRow)}`);
  if (summary.status === "hold") {
    tally.check(`${label} hold는 파일을 만들지 않는다`, result.files.length === 0);
    return;
  }
  tally.check(`${label} planSha256`, result.planSha256 === summary.planSha256);
  tally.check(`${label} uploadOrder(이름·바이트·sha256·순서)`,
    same(result.files.map(file => ({ name: file.name, bytes: file.size, sha256: file.sha256 })), summary.uploadOrder));
  const expectedNames = readdirSync(expectedDir);
  for (const name of expectedNames) tally.file(`${label}/${name}`, result.files.find(file => file.name === name)?.bytes, readBytes(join(expectedDir, name)));
  for (const file of result.files) if (!expectedNames.includes(file.name)) tally.file(`${label}/${file.name}`, file.bytes, undefined);
  for (const file of result.files) tally.check(`${label}/${file.name} sha256(node crypto와 일치)`, nodeSha(file.bytes) === file.sha256);
}

const DETAIL_KEYS = new Set(["detail"]);
function sameExpect(actual: Json, expected: Json): boolean {
  return same(Object.fromEntries(Object.entries(actual).filter(([key]) => !DETAIL_KEYS.has(key))), Object.fromEntries(Object.entries(expected).filter(([key]) => !DETAIL_KEYS.has(key))));
}

async function compareVariant(tally: Tally, dataset: string, dir: string, name: string, mode: NumberMode, full: Json, planRaw: Uint8Array, plan: Json, planSha: string): Promise<void> {
  const label = `${dataset}/${name}`;
  const vdir = join(dir, "variants", name);
  const spec = readJson(join(vdir, "spec.json"));
  const expect = readJson(join(vdir, "expect.json"));
  const store = join(vdir, "store");
  const produced = new Map<string, ArtifactFile>();
  const metas: MetaFiles = new Map();
  const chunks = new Map<number, Json>();
  for (let no = 1; no <= plan.chunkCount; no += 1) chunks.set(no, selectChunk(full, plan, no, planSha));
  for (const item of spec.chunks as Json[]) {
    const key = `${item.no}.${item.attempt}`;
    const diagnostics = readJson(join(vdir, "diag", item.diagFile));
    let built;
    try {
      built = buildChunkFiles(planRaw, chunks.get(item.no) as Json, diagnostics, item.attempt, { childRunId: item.childRunId ?? null, numberMode: mode });
    } catch (error) {
      const want = expect.slim[key];
      const got = error instanceof ChunkError ? { status: "failed", code: error.code, detail: error.message } : { status: "failed", code: "TS_ERROR", detail: String(error) };
      tally.check(`${label} 구간 ${key} 실패 결과`, want.status === "failed" && sameExpect(got, want), `${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
      if (want.status === "failed") tally.check(`${label} 구간 ${key} 실패 문구`, got.detail === want.detail, `${got.detail} | ${want.detail}`);
      continue;
    }
    tally.check(`${label} 구간 ${key} 요약(uploadOrder 포함)`, same(built.summary, expect.slim[key]), `${JSON.stringify(built.summary).slice(0, 200)}`);
    tally.check(`${label} 구간 ${key} uploadOrder: meta가 마지막`, built.files[built.files.length - 1].name === built.metaFile.name && built.roles[built.roles.length - 1] === "meta");
    for (const file of built.files) {
      produced.set(file.name, file);
      tally.check(`${label}/${file.name} sha256(node crypto와 일치)`, nodeSha(file.bytes) === file.sha256);
    }
    if (!metas.has(item.no)) metas.set(item.no, new Map());
    metas.get(item.no)?.set(item.attempt, built.metaFile.bytes);
  }
  const parentFiles = planChunks(full, { numberMode: mode }).files;
  for (const file of parentFiles) produced.set(file.name, file);
  const rowAttempts = spec.rowAttempts ? new Map<number, number>(Object.entries(spec.rowAttempts as Record<string, number>).map(([no, attempt]) => [Number(no), attempt])) : null;
  const indexed = assembleIndex(planRaw, metas, { rowAttempts, numberMode: mode });
  if (expect.index.status === "ok") {
    if (indexed.status !== "ok") {
      tally.check(`${label} 색인`, false, `TS는 ${indexed.status}(${indexed.detail})`);
    } else {
      produced.set(indexed.indexFile.name, indexed.indexFile);
      tally.check(`${label} Step·RunError·ResultCount`, indexed.Step === expect.index.Step && indexed.RunError === expect.index.RunError && indexed.ResultCount === expect.index.ResultCount,
        `${indexed.Step}/${indexed.RunError}/${indexed.ResultCount} vs ${JSON.stringify(expect.index)}`);
    }
  } else {
    tally.check(`${label} 색인 실패 기대`, indexed.status === "incomplete" ? expect.index.code === "CHUNKS_INCOMPLETE" : false, JSON.stringify(expect.index));
  }
  const storeNames = readdirSync(store).filter(file => file !== "plan.json" || true);
  for (const fileName of storeNames) tally.file(`${label}/${fileName}`, produced.get(fileName)?.bytes, readBytes(join(store, fileName)));
  for (const [fileName, file] of produced) if (!storeNames.includes(fileName)) tally.file(`${label}/${fileName}`, file.bytes, undefined);
  if (expect.incomplete) {
    const lastNo = plan.chunkCount as number;
    const partial: MetaFiles = new Map([...metas].filter(([no]) => no !== lastNo));
    const result = assembleIndex(planRaw, partial, { rowAttempts, numberMode: mode });
    if (expect.incomplete.status === "failed") {
      tally.check(`${label} CHUNKS_INCOMPLETE 빠진 구간`, result.status === "incomplete" && same(result.missingChunks, expect.incomplete.missing) && expect.incomplete.code === "CHUNKS_INCOMPLETE",
        `${JSON.stringify(result)} vs ${JSON.stringify(expect.incomplete)}`);
    }
  }
  if (expect.index.status === "ok") {
    const report = await selfVerify([...produced.values()], { numberMode: mode });
    tally.check(`${label} 자기 검증(selfVerify)`, report.ok, report.problems.slice(0, 3).map(problem => `${problem.stage}:${problem.detail}`).join(" | "));
  }
}

function compareMutations(tally: Tally, dataset: string, dir: string, mutations: string, planRaw: Uint8Array): { cases: number; crashes: number } {
  const baseChunk = readJson(join(dir, "chunks", "n_001.json"));
  const names = readdirSync(mutations).filter(file => /^\d+\.json$/.test(file)).sort();
  let crashes = 0;
  for (const file of names) {
    const item = readJson(join(mutations, file));
    const label = `${dataset}/mutation/${item.name}`;
    let result: { summary: Json } | { error: unknown };
    try {
      result = { summary: buildChunkFiles(planRaw, item.chunk ?? baseChunk, item.diag, item.attempt, { childRunId: item.childRunId ?? null, numberMode: "python" }).summary };
    } catch (error) {
      result = { error };
    }
    const want = item.expect as Json;
    if (want.status === "ok" && item.extra) {
      const chunk = (item.chunk ?? baseChunk) as Json;
      const byId = new Map<string, Json>((chunk.candidates as Json[]).map(candidate => [candidate.id as string, candidate]));
      const actualChecks = Object.fromEntries((item.diag as Json[]).map(diagnostic => [diagnostic.employeeId as string,
        textCheckResultsOf(diagnostic, byId.get(diagnostic.employeeId as string)).map(r => [r.field, r.label, r.code, r.message])]));
      tally.check(`${label} 문장 점검 결과(필드·항목·코드·사유)`, same(actualChecks, item.extra.textChecks));
      tally.check(`${label} 검수 대상`, same(reviewTargets(chunk, item.diag), item.extra.reviewTargets));
      tally.check(`${label} 문장 점검 요약`, same(textCheckSummary(chunk, item.diag), item.extra.textCheckSummary));
    }
    if (want.status === "ok") {
      tally.check(label, "summary" in result && same(result.summary, want), "summary" in result ? "요약(uploadOrder sha256) 불일치" : `TS 오류: ${String((result as { error: unknown }).error)}`);
    } else if (want.status === "failed") {
      const error = "error" in result ? result.error : null;
      tally.check(label, error instanceof ChunkError && error.code === want.code && error.message === want.detail,
        error instanceof ChunkError ? `TS ${error.code} ${error.message} | PY ${want.code} ${want.detail}` : `TS는 ${"summary" in result ? "성공" : String(error)} | PY ${want.code} ${want.detail}`);
    } else {
      crashes += 1;
      tally.check(label, "error" in result, `정본은 ${want.error}로 터졌는데 TS는 성공했습니다`);
    }
  }
  return { cases: names.length, crashes };
}

async function main(): Promise<number> {
  const report = readJson(join(root, "gen_report.json")) as Json[];
  let failed = 0;
  const rows: string[] = [];
  for (const info of report) {
    if (only && !only.has(info.name)) continue;
    if (info.status === "process_failed") {
      rows.push(`${info.name.padEnd(30)} (건너뜀: 원본 처리 실패 — ${String(info.detail).slice(-60).replaceAll("\n", " ")})`);
      continue;
    }
    const tally = new Tally();
    const dir = join(root, info.name);
    const full = readJson(join(dir, "full.json"));
    const started = Date.now();
    const planned = planChunks(full);
    compareParent(tally, `${info.name}/parent`, planned, join(dir, "parent"), readJson(join(dir, "plan.summary.json")));
    if (planned.status === "ok") {
      const jsPlanned = planChunks(full, { numberMode: "js" });
      compareParent(tally, `${info.name}/parent_js`, jsPlanned, join(dir, "parent_js"), readJson(join(dir, "plan_js.summary.json")));
      const planRaw = planned.planFile.bytes;
      for (let no = 1; no <= planned.chunkCount; no += 1) {
        const chunk = selectChunk(full, planned.plan, no, planned.planSha256);
        const text = dumps(chunk, artifactJsonOptions("python"));
        tally.file(`${info.name}/chunks/n_${String(no).padStart(3, "0")}.json(구간 입력)`, encoder.encode(text), readBytes(join(dir, "chunks", `n_${String(no).padStart(3, "0")}.json`)));
      }
      for (const variant of info.variants as string[]) {
        const mode: NumberMode = variant === "js" ? "js" : "python";
        const target = mode === "js" ? jsPlanned : planned;
        await compareVariant(tally, info.name, dir, variant, mode, full, mode === "js" ? target.planFile.bytes : planRaw, target.plan, target.planSha256);
      }
    }
    let mutationNote = "";
    const mutations = join(root, "mutations", info.name);
    if (planned.status === "ok" && existsSync(mutations)) {
      const { cases, crashes } = compareMutations(tally, info.name, dir, mutations, planned.planFile.bytes);
      mutationNote = ` | 이상 입력 ${cases}건(정본 오류종료 ${crashes})`;
    }
    const bad = tally.fileMismatch + tally.checkMismatch;
    failed += bad;
    rows.push(`${info.name.padEnd(30)} 파일 ${String(tally.files - tally.fileMismatch).padStart(4)}/${String(tally.files).padEnd(4)} 일치 · 불일치 ${tally.fileMismatch} | 검사 ${tally.checks - tally.checkMismatch}/${tally.checks} 통과${mutationNote} | ${((Date.now() - started) / 1000).toFixed(1)}초${planned.status === "hold" ? " (보류 기대)" : ""}${bad ? "  ← 불일치" : ""}`);
    for (const note of tally.notes) rows.push(note);
  }
  console.log(rows.join("\n"));
  console.log(failed === 0 ? "\n전체 일치" : `\n불일치 ${failed}건`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = await main();
