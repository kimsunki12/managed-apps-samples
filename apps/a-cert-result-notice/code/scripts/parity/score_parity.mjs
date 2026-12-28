// 채점 TS 포팅 대조: Python process_inputs.py가 만든 기대 결과와 scoreInputs()의 결과를 글자 단위로 비교한다.
// 사용: node scripts/parity/score_parity.mjs --base <기대 결과 폴더> [--only t1_30,ba_11] [--quiet]
// 기대 결과 폴더는 scripts/parity/make_score_baseline.py가 만든다(저장소 밖). 변형마다
//   inputs/ , source-manifest.json , normalized.full.json , normalized.compact.json , meta.json

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const base = option("--base") ?? process.env.SCORE_PARITY_BASE;
const only = option("--only")?.split(",");
const quiet = args.includes("--quiet");
if (!base || !existsSync(base)) {
  console.error("기대 결과 폴더가 필요합니다: --base <폴더> (또는 SCORE_PARITY_BASE)");
  process.exit(2);
}

const { scoreInputs, ScoreError } = await import(pathToFileURL(join(import.meta.dirname, "../../src/engine/score/index.ts")).href);

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const lf = (text) => text.replace(/\r\n/g, "\n");

function firstDifference(a, b) {
  const limit = Math.min(a.length, b.length);
  let at = 0;
  while (at < limit && a[at] === b[at]) at += 1;
  const line = a.slice(0, at).split("\n").length;
  const clip = (text) => JSON.stringify(text.slice(Math.max(0, at - 40), at + 80));
  return `위치 ${at} (줄 ${line})\n    기대: ${clip(a)}\n    결과: ${clip(b)}`;
}

function compare(label, expected, actual) {
  if (expected === actual) return { label, ok: true, detail: `일치 sha256=${sha(actual).slice(0, 16)} 길이=${actual.length}` };
  return { label, ok: false, detail: `불일치 ${firstDifference(expected, actual)}` };
}

const variants = readdirSync(base, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && (!only || only.includes(entry.name)))
  .map((entry) => entry.name)
  .sort();

let failures = 0;
for (const name of variants) {
  const dir = join(base, name);
  const inputsDir = join(dir, "inputs");
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const files = new Map();
  for (const file of readdirSync(inputsDir)) files.set(file, new Uint8Array(readFileSync(join(inputsDir, file))));
  const manifestPath = join(dir, "source-manifest.json");
  const sourceManifest = existsSync(manifestPath) ? new Uint8Array(readFileSync(manifestPath)) : null;

  const started = performance.now();
  let results;
  try {
    const output = scoreInputs(files, { batchKey: meta.batchKey, runId: meta.runId, sourceManifest });
    const elapsed = Math.round(performance.now() - started);
    results = [
      compare("full", lf(readFileSync(join(dir, "normalized.full.json"), "utf8")), output.fullText),
      compare("compact", readFileSync(join(dir, "normalized.compact.json"), "utf8"), output.compactText),
    ];
    results.push({ label: "time", ok: true, detail: `${elapsed} ms` });
  } catch (error) {
    const detail = error instanceof ScoreError ? `${error.code}: ${error.detail}` : `${error?.stack ?? error}`;
    results = [{ label: "run", ok: false, detail: `채점 실패 ${detail}` }];
  }
  const ok = results.every((item) => item.ok);
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name} (${meta.batchKey}, ${meta.participants}명)`);
  if (!quiet || !ok) for (const item of results) console.log(`  ${item.label}: ${item.detail}`);
}

console.log(`\n${variants.length - failures}/${variants.length} 일치`);
process.exit(failures ? 1 : 0);
