// 실제 CDX 실행에서 읽어 온 기준 결과(_baseline\results\<회차>)와 앱 산출물 TS 포팅의 바이트 대조. 준비는 `python scripts/parity/artifacts_baseline.py prep|py|all`.
//   node scripts/parity/artifacts_baseline_run.ts [<prep 출력 폴더>] [<회차(쉼표로 여러 개)>]
// 입력: 원본에서 다시 만든 normalized.full.json(prep) + 색인이 가리키는 기준 diag 파일의 diagnostics(고정 입력, AI 문장이라 결정적이지 않음).
// 비교: plan.json · common · people · diag · meta · result-index.json 을 기준 파일 바이트와 대조하고, 만든 파일 묶음과 기준 파일 묶음 각각에 selfVerify를 돌린다.
// 기준 파일은 저장소에 복사하지 않고 경로로만 읽는다. SharePoint·CDX·Contoso에는 접속하지 않는다.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";

import {
  assembleIndex, buildChunkFiles, ChunkError, claimOf, makeFile, planChunks, selectChunk, selfVerify,
  type ArtifactFile, type MetaFiles,
} from "../../src/engine/artifacts/index.ts";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BASELINE = String.raw`C:\Contoso_Contoso\이관묶음_B프라임\_baseline\results`;
const root = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : join(env.TEMP ?? ".", "artifacts_parity", "baseline");
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
const readBytes = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
const nodeSha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface Row { file: string; kind: string; status: "일치" | "불일치" | "없음"; detail?: string }

function show(bytes: Uint8Array, at: number): string {
  return Buffer.from(bytes.slice(Math.max(0, at - 25), at + 40)).toString("utf8").replaceAll("\n", "\\n");
}

function compare(rows: Row[], kind: string, file: ArtifactFile | undefined, folder: string, name: string): void {
  const path = join(folder, name);
  if (!existsSync(path)) return void rows.push({ file: name, kind, status: "없음", detail: "기준 폴더에 없음" });
  const expected = readBytes(path);
  if (file === undefined) return void rows.push({ file: name, kind, status: "불일치", detail: "TS가 만들지 않음" });
  if (file.bytes.length === expected.length && Buffer.compare(file.bytes, expected) === 0) return void rows.push({ file: name, kind, status: "일치" });
  let at = 0;
  while (at < file.bytes.length && at < expected.length && file.bytes[at] === expected[at]) at += 1;
  rows.push({ file: name, kind, status: "불일치", detail: `TS ${file.bytes.length}B ≠ 기준 ${expected.length}B, 첫 차이 오프셋 ${at}\n      TS  : …${show(file.bytes, at)}\n      기준: …${show(expected, at)}` });
}

async function runSet(key: string): Promise<{ lines: string[]; bad: number }> {
  const folder = join(BASELINE, key);
  const full = readJson(join(root, key, "full.json"));
  const index = readJson(join(folder, "result-index.json"));
  const rows: Row[] = [];
  const lines: string[] = [];
  const produced = new Map<string, ArtifactFile>();
  const metas: MetaFiles = new Map();
  const attempts = new Map<number, number>();
  const claims = new Map<number, ReturnType<typeof claimOf>>();

  const planned = planChunks(full);
  if (planned.status !== "ok") return { lines: [`${key}: TS planChunks가 ${planned.status}`], bad: 1 };
  for (const file of planned.files) {
    produced.set(file.name, file);
    compare(rows, file.name === "plan.json" ? "plan" : "common", file, folder, file.name);
  }
  lines.push(`  plan sha256 ${planned.planSha256 === index.planSha256 ? "= 색인 planSha256" : "≠ 색인 planSha256(!)"} · 구간 ${planned.chunkCount}개 · 인원 ${planned.headcount}`);

  for (const row of index.chunks as Json[]) {
    const meta = readJson(join(folder, row.meta.name));
    const diagnostics: Json[] = [];
    for (const part of (row.files as Json[]).filter(item => item.kind === "diagnostics").sort((a, b) => a.seq - b.seq)) {
      diagnostics.push(...readJson(join(folder, part.name)).diagnostics);
    }
    let built;
    try {
      built = buildChunkFiles(planned.planFile.bytes, selectChunk(full, planned.plan, row.no, planned.planSha256), diagnostics, row.attempt, { childRunId: meta.childRunId ?? null });
    } catch (error) {
      rows.push({ file: `c${row.no}`, kind: "build", status: "불일치", detail: error instanceof ChunkError ? `${error.code}: ${error.message}` : String(error) });
      continue;
    }
    for (const [at, file] of built.files.entries()) {
      produced.set(file.name, file);
      compare(rows, built.roles[at] === "people" ? "people" : built.roles[at] === "diagnostics" ? "diag" : "meta", file, folder, file.name);
    }
    const bytes = new Map<number, Uint8Array>([[row.attempt, built.metaFile.bytes]]);
    metas.set(row.no, bytes);
    attempts.set(row.no, row.attempt);
    claims.set(row.no, claimOf(built.metaFile));
  }

  const indexed = assembleIndex(planned.planFile.bytes, metas, { rowAttempts: attempts });
  const claimed = assembleIndex(planned.planFile.bytes, metas, { rowAttempts: attempts, claims });
  if (indexed.status === "ok") {
    produced.set(indexed.indexFile.name, indexed.indexFile);
    compare(rows, "index", indexed.indexFile, folder, "result-index.json");
    lines.push(`  색인(meta 파일에서) Step ${indexed.Step} · ResultCount ${indexed.ResultCount}`);
  } else {
    rows.push({ file: "result-index.json", kind: "index", status: "불일치", detail: `TS는 incomplete: ${indexed.detail}` });
  }
  if (claimed.status === "ok") {
    const expected = readBytes(join(folder, "result-index.json"));
    const same = claimed.indexFile.bytes.length === expected.length && Buffer.compare(claimed.indexFile.bytes, expected) === 0;
    lines.push(`  색인(자식 행 값 claims 방식) ${same ? "일치" : "불일치(!)"}`);
    if (!same) rows.push({ file: "result-index.json(claims)", kind: "index", status: "불일치", detail: "claims로 합친 색인이 기준과 다릅니다" });
  }

  for (const file of produced.values()) if (nodeSha(file.bytes) !== file.sha256) rows.push({ file: file.name, kind: "sha", status: "불일치", detail: "TS sha256이 node crypto와 다릅니다" });
  const report = await selfVerify([...produced.values()], { final: true });
  lines.push(`  TS가 만든 묶음 selfVerify ${report.ok ? "통과" : `실패 ${report.problems.length}건: ${report.problems.slice(0, 3).map(p => `${p.stage}/${p.code}`).join(", ")}`}`);

  // 기준 파일 묶음 자체(색인이 가리키는 것만)도 같은 자기 검증을 돌려 본다: 올린 파일이 색인과 다르면 여기서 잡혀야 한다.
  const baselineFiles: ArtifactFile[] = [];
  const names = ["plan.json", "result-index.json", ...index.common.files.map((f: Json) => f.name),
    ...(index.chunks as Json[]).flatMap(row => [row.meta.name, ...(row.files as Json[]).map(f => f.name)])];
  for (const name of names) if (existsSync(join(folder, name))) baselineFiles.push(makeFile(name, readBytes(join(folder, name))));
  const baselineReport = await selfVerify(baselineFiles, { final: true });
  lines.push(`  기준 파일 묶음 selfVerify ${baselineReport.ok ? "통과" : `문제 ${baselineReport.problems.length}건: ${baselineReport.problems.slice(0, 4).map(p => `${p.stage}/${p.code} ${p.file ?? ""}`).join(" | ")}`}`);

  const kinds = new Map<string, { same: number; bad: number }>();
  for (const row of rows) {
    const tally = kinds.get(row.kind) ?? { same: 0, bad: 0 };
    if (row.status === "일치") tally.same += 1;
    else tally.bad += 1;
    kinds.set(row.kind, tally);
  }
  const same = rows.filter(row => row.status === "일치").length;
  const bad = rows.length - same;
  lines.unshift(`${key}: 파일 ${same}/${rows.length} 일치 · 불일치 ${bad}  [${[...kinds].map(([kind, t]) => `${kind} ${t.same}/${t.same + t.bad}`).join(" · ")}]`);
  for (const row of rows) if (row.status !== "일치") lines.push(`  ✗ ${row.file}(${row.kind}) ${row.status}: ${row.detail ?? ""}`);
  return { lines, bad };
}

async function main(): Promise<number> {
  const keys = (readJson(join(String.raw`C:\Contoso_Contoso\이관묶음_B프라임\_baseline`, "baseline_list.json")).tests as Json[]).map(test => test.batchKey as string).filter(key => (!only || only.has(key)) && existsSync(join(BASELINE, key, "result-index.json")));
  let failed = 0;
  const out: string[] = [];
  for (const key of keys) {
    if (!existsSync(join(root, key, "full.json"))) {
      out.push(`${key}: (건너뜀: prep이 만든 full.json 없음)`);
      continue;
    }
    const started = Date.now();
    const result = await runSet(key);
    failed += result.bad;
    out.push(...result.lines, `  (${((Date.now() - started) / 1000).toFixed(1)}초)`);
  }
  console.log(out.join("\n"));
  console.log(failed === 0 ? "\n기준 결과와 전체 일치" : `\n불일치 ${failed}건`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = await main();
