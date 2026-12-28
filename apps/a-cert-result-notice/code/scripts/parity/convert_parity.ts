// 변환기(TypeScript) ↔ Python 정본 대조. 같은 원본 목록·옵션으로 convertSources 를 돌려 Python 이 만든 inputs/ 파일과
// source-manifest.json 을 바이트 · sha256 단위로 비교한다.
//
// 사용: node scripts/parity/convert_parity.ts [--expected <폴더>] [--work <폴더>] [--dataset <이름>]... [--verbose] [--async]
//   --async     convertSourcesAsync(sliceMs 0: 양보 자리마다 이벤트 루프에 자리를 냄)로 돌려 같은 결과가 나오는지 본다
//   --expected  Python 기대 결과 폴더(기본 %TEMP%\cvt_par\expected; 세트별 inputs\*, source-manifest.json, input_files.json)
//   --work      Python 작업 폴더(기본 <expected 의 부모>\work). 세트별 expected__<세트>\raw\contoso-rules.json 을 규칙 파일 원본으로 쓴다
//   --dataset   비교할 세트(여러 번 줄 수 있음). 없으면 expected 안의 모든 세트
// 종료 코드: 모두 일치 0, 하나라도 다르면 1.
//
// 기대 결과 폴더는 저장소 밖에 있다. 큰 시험 파일은 저장소에 커밋하지 않는다.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { ConvertSourcesError } from "../../src/engine/convert/errors.ts";
import { convertSourcesAsync, convertSourcesSync } from "../../src/engine/convert/convertSources.ts";
import type { ConvertOptions, ConvertResult } from "../../src/engine/convert/convertSources.ts";
import type { SourceFile } from "../../src/engine/convert/types.ts";

interface InputFiles {
  dataset: string;
  options: {
    batchKey: string | null; criteriaVersion: string; expectedExamDate: string | null; criteriaFallback: string | null;
    coreFallback: string | null; rulesFile: string | null; rulesSha256: string | null; droppedFromPlan: string[];
  };
  files: { name: string; serverRelativePath: string; path: string; sha256: string }[];
  expectedError?: { code: string; message: string };
}

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(name);
const values = (name: string): string[] => argv.flatMap((arg, index) => (arg === name && argv[index + 1] ? [argv[index + 1]] : []));
const expectedRoot = values("--expected")[0] ?? join(tmpdir(), "cvt_par", "expected");
const workRoot = values("--work")[0] ?? join(dirname(expectedRoot), "work");
const verbose = flag("--verbose");
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (path: string): Uint8Array => new Uint8Array(readFileSync(path));

function sourcesOf(record: InputFiles, dataset: string): SourceFile[] {
  const files: SourceFile[] = record.files.map((item) => ({ name: item.name, serverRelativePath: item.serverRelativePath, bytes: bytesOf(item.path) }));
  if (record.options.rulesFile) {
    const raw = join(workRoot, `expected__${dataset}`, "raw", "contoso-rules.json");
    if (!existsSync(raw)) throw new Error(`규칙 파일 원본이 없습니다: ${raw}`);
    const bytes = bytesOf(raw);
    if (record.options.rulesSha256 && sha(bytes) !== record.options.rulesSha256) throw new Error("규칙 파일 sha256 이 input_files.json 과 다릅니다.");
    files.push({ name: "contoso-rules.json", serverRelativePath: "/contoso-rules.json", bytes });
  }
  return files;
}

function optionsOf(record: InputFiles) {
  const fallback = record.options.criteriaFallback;
  return {
    criteriaVersion: record.options.criteriaVersion,
    batchKey: record.options.batchKey,
    expectedExamDate: record.options.expectedExamDate,
    criteriaFallback: fallback ? { name: fallback.split(/[\\/]/).pop() as string, serverRelativePath: fallback, bytes: bytesOf(fallback) } : null,
    coreFallback: record.options.coreFallback
      ? { name: record.options.coreFallback.split(/[\\/]/).pop() as string, serverRelativePath: record.options.coreFallback, bytes: bytesOf(record.options.coreFallback) }
      : null,
  };
}

let failures = 0;
// --async: 비동기 경로(convertSourcesAsync)로 돌린다. sliceMs 0 이라 양보 자리마다 이벤트 루프에 자리를 내므로 가장 잘게 쪼개 돌리는 셈이다
const useAsync = flag("--async");
let yields = 0;
const convert = async (files: SourceFile[], options: ConvertOptions): Promise<ConvertResult> => {
  if (!useAsync) return convertSourcesSync(files, options);
  const stats = { yields: 0, maxSliceMs: 0, maxSliceAt: "", maxStepMs: 0, maxStepAt: "", totalMs: 0 };
  try {
    return await convertSourcesAsync(files, { ...options, sliceMs: 0, stats });
  } finally {
    yields += stats.yields;
  }
};
const datasets = values("--dataset").length ? values("--dataset") : readdirSync(expectedRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

for (const dataset of datasets) {
  const folder = join(expectedRoot, dataset);
  const record = JSON.parse(readFileSync(join(folder, "input_files.json"), "utf8")) as InputFiles;
  const started = Date.now();
  let result;
  try {
    result = await convert(sourcesOf(record, dataset), optionsOf(record));
  } catch (error) {
    failures += 1;
    const detail = error instanceof ConvertSourcesError ? `${error.code}: ${error.detail}` : String(error instanceof Error ? error.stack : error);
    console.log(`✗ ${dataset}: 변환 실패 — ${detail}`);
    if (verbose && error instanceof Error && error.cause instanceof Error) console.log(error.cause.stack);
    continue;
  }
  const elapsed = Date.now() - started;
  const expectedNames = readdirSync(join(folder, "inputs")).sort();
  const actualNames = [...result.inputs.keys()].sort();
  const problems: string[] = [];
  let same = 0;
  for (const name of new Set([...expectedNames, ...actualNames])) {
    const want = expectedNames.includes(name) ? bytesOf(join(folder, "inputs", name)) : null;
    const got = result.inputs.get(name) ?? null;
    if (want === null) problems.push(`${name}: Python 에 없는 파일`);
    else if (got === null) problems.push(`${name}: TS 에 없는 파일`);
    else if (want.length === got.length && sha(want) === sha(got)) same += 1;
    else problems.push(`${name}: 다름(Python ${want.length}B ${sha(want).slice(0, 12)} / TS ${got.length}B ${sha(got).slice(0, 12)})`);
  }
  // 기준 결과는 Windows 의 Python 이 텍스트 모드로 써서 줄바꿈이 CRLF 다(리눅스 실행 환경에서는 LF). 줄바꿈만 LF 로 맞춰 비교한다
  const wantManifest = readFileSync(join(folder, "source-manifest.json"), "utf8");
  const manifestSame = wantManifest.replace(/\r\n/g, "\n") === result.sourceManifestJson;
  if (!manifestSame) problems.push("source-manifest.json: 다름");
  const total = new Set([...expectedNames, ...actualNames]).size;
  const ok = problems.length === 0;
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${dataset}: 파일 ${same}/${total} 일치, source-manifest ${manifestSame ? "일치" : "불일치"} (${elapsed}ms, 회차 ${result.report.batchKey})`);
  for (const problem of problems) console.log(`    - ${problem}`);
  if (verbose && ok) for (const entry of result.sourceManifest) console.log(`    ${entry.sha256.slice(0, 12)} ${String(entry.size).padStart(7)} ${entry.fileName}`);
}

// 계획 그대로의 파일 묶음(통합파일이 result_links 사본)은 Python 도 CONVERSION_FAILED 로 멈춘다 — 같은 코드로 멈추는지 확인
const exactRoot = join(dirname(expectedRoot), "expected_plan_exact_errors");
if (existsSync(exactRoot) && !values("--dataset").length) {
  for (const dataset of readdirSync(exactRoot)) {
    const record = JSON.parse(readFileSync(join(exactRoot, dataset, "input_files.json"), "utf8")) as InputFiles;
    const want = record.expectedError;
    if (!want) continue;
    try {
      await convert(sourcesOf(record, dataset), optionsOf(record));
      failures += 1;
      console.log(`✗ ${dataset}(계획 그대로): 변환이 성공했습니다(Python 은 ${want.code})`);
    } catch (error) {
      const got = error instanceof ConvertSourcesError ? error : null;
      // 메시지 끝의 로그 경로는 컴퓨터마다 다르므로 앞부분만 비교한다
      const cut = (text: string): string => text.replace(/[A-Za-z]:\\[^\s'"]*/gu, "").replace(/\s+/g, " ").trim();
      const sameCode = got?.code === want.code;
      const sameText = got !== null && cut(got.detail).slice(0, 60) === cut(want.message).slice(0, 60);
      if (sameCode && sameText) console.log(`✓ ${dataset}(계획 그대로): ${got?.code} 로 멈춤 — 문구 앞부분 일치`);
      else {
        failures += 1;
        console.log(`✗ ${dataset}(계획 그대로): Python ${want.code} / TS ${got ? `${got.code}: ${got.detail}` : String(error)}`);
      }
    }
  }
}

console.log(failures === 0 ? "\n전체 일치" : `\n불일치 ${failures}건`);
if (useAsync) console.log(`(비동기 경로: sliceMs 0, 이벤트 루프에 자리를 낸 횟수 ${yields}회)`);
process.exit(failures === 0 ? 0 : 1);
