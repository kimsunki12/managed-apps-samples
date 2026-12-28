// 전 구간 대조 하니스: 기준 세트(30명 2099 · 100명 2096 · BA 2088)의 원본 파일 + contoso-rules.json.bin 을 넣고
//   convertSources → scoreInputs → planChunks → buildChunkFiles → assembleIndex → selfVerify
// 전 구간을 실제 TS 엔진으로 돌려, 만든 파일을 기준(CDX 실행에서 읽어 온 결과) 바이트·sha256 과 대조한다.
// 진단 문장(AI)은 결정적이지 않아 기준의 diag 파일 내용을 고정 입력으로 쓴다.
//
// 어긋나면 단계별 첫 불일치를 보여 준다: 변환(inputs·source-manifest) → 채점(normalized.full.json·inputHash) → 산출물(plan·common·people·diag·meta·index).
//   · 변환·채점 단계는 Python 이 같은 원본에서 만든 중간 결과(prep)와 비교한다: python scripts/parity/artifacts_baseline.py prep (없으면 e2e_parity_run.py 가 만든다)
//   · 앞 단계가 어긋나면 그 단계 단독 실행(Python 중간 결과를 입력으로)도 돌려, 그 단계 자체의 문제인지 앞 단계에서 넘어온 문제인지 가른다.
//
// 사용: node scripts/parity/e2e_parity.ts [--sets 2099-1-PM,2096-1-PM,2088-1-SW_BA] [--convert <폴더|index.ts>] [--score <폴더|index.ts>]
//                                         [--prep <Python 중간 결과 폴더>] [--isolate] [--strict] [--tamper convert|score|artifacts] [--json <요약 파일>] [--verbose]
//   --convert/--score  엔진 위치(기본: 이 저장소 src/engine/*, 없으면 형제 작업 폴더; 환경변수 CONTOSO_CONVERT_ENGINE · CONTOSO_SCORE_ENGINE 도 가능)
//   --isolate          어긋나지 않아도 단계 단독 실행을 항상 돌린다
//   --strict           알려진 기준 쪽 예외(아래 KNOWN)도 실패로 센다
//   --tamper <단계>    시험용: 그 단계 출력을 일부러 바꿔 「처음 갈라지는 단계」 표시를 확인한다(종료 코드 1 이 정상)
// 종료 코드: 0 일치(알려진 예외만 있어도 0) · 1 불일치 · 2 엔진·입력 준비 실패.
// 기준 파일은 저장소에 복사하지 않고 경로로만 읽는다. SharePoint·CDX·Contoso 에는 접속하지 않는다.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";

import {
  baselineKeys, convertOptions, describeOrigins, firstDiff, firstJsonPath, firstZipDiff, loadBaselineSet, loadEngines, ms, readBytes, readJson,
  runArtifacts, runConvert, runScore, sameBytes, showAround, type ArtifactsRun, type BaselineSet, type ConvertOutput, type Engines, type Json, type StepTime,
} from "./e2e_lib.ts";

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(name);
const value = (name: string): string | undefined => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
const PREP = value("--prep") ?? join(env.TEMP ?? ".", "artifacts_parity", "baseline");
const verbose = flag("--verbose");
const strict = flag("--strict");
const isolateAlways = flag("--isolate");
// 시험용: 한 단계의 출력을 일부러 바꿔 「처음 갈라지는 단계」 표시가 제대로 나오는지 확인한다(--tamper convert|score|artifacts)
const tamper = value("--tamper");
if (tamper !== undefined && !["convert", "score", "artifacts"].includes(tamper)) throw new Error("--tamper 는 convert · score · artifacts 중 하나");

// 기준(CDX 실행) 쪽에 있는 알려진 예외. 앱·정본의 오류가 아니라 기준 파일 자체가 색인과 다른 경우만 적는다.
const KNOWN: { key: string; name: RegExp; why: string; test: (ts: Uint8Array, baseline: Uint8Array) => boolean }[] = [{
  key: "2096-1-PM",
  name: /^c002\.a1\.meta\.json$/,
  why: "기준 파일 끝에 줄바꿈 1바이트가 더 붙어 있다(에이전트가 받아 적은 흔적으로 추정 [추정]). Python 정본도 줄바꿈 없는 같은 바이트를 만든다. selfVerify 는 이 파일을 색인과 불일치로 잡는다.",
  test: (ts, baseline) => baseline.length === ts.length + 1 && baseline[baseline.length - 1] === 0x0a && sameBytes(baseline.subarray(0, ts.length), ts),
}];

type Status = "일치" | "불일치" | "알려진 예외";
interface FileRow { name: string; role: string; status: Status; detail?: string }
interface StageResult {
  stage: 1 | 2 | 3;
  label: string;
  state: "일치" | "불일치" | "실패" | "판정 불가";
  same: number;
  total: number;
  first?: string;
  lines: string[];
  isolated?: string;
}

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function describeDiff(ts: Uint8Array, baseline: Uint8Array, textual: boolean): string {
  const at = firstDiff(ts, baseline);
  let detail = `TS ${ts.length}B ${sha(ts).slice(0, 12)} ≠ 기준 ${baseline.length}B ${sha(baseline).slice(0, 12)}, 첫 차이 오프셋 ${at}\n        TS  : …${showAround(ts, at)}\n        기준: …${showAround(baseline, at)}`;
  if (textual) {
    const path = firstJsonPath(Buffer.from(ts).toString("utf8").replace(/^\uFEFF/, ""), Buffer.from(baseline).toString("utf8").replace(/^\uFEFF/, ""));
    if (path) detail += `\n        JSON 처음 다른 자리: ${path}`;
  }
  return detail;
}

// ── 1단계: 변환 ────────────────────────────────────────────────────────

function pythonInputs(key: string): { inputs: Map<string, Uint8Array>; manifest: string } | null {
  const folder = join(PREP, key);
  if (!existsSync(join(folder, "inputs")) || !existsSync(join(folder, "source-manifest.json"))) return null;
  return {
    inputs: new Map(readdirSync(join(folder, "inputs")).sort().map(name => [name, readBytes(join(folder, "inputs", name))] as [string, Uint8Array])),
    manifest: readFileSync(join(folder, "source-manifest.json"), "utf8").replaceAll("\r\n", "\n"),
  };
}

function compareConvert(output: ConvertOutput, reference: NonNullable<ReturnType<typeof pythonInputs>>): StageResult {
  const stage: StageResult = { stage: 1, label: "변환", state: "일치", same: 0, total: 0, lines: [] };
  const names = [...new Set([...reference.inputs.keys(), ...output.inputs.keys()])].sort();
  const problems: string[] = [];
  for (const name of names) {
    const want = reference.inputs.get(name);
    const got = output.inputs.get(name);
    stage.total += 1;
    if (!want) problems.push(`${name}: Python 에 없는 파일을 TS 가 만들었음`);
    else if (!got) problems.push(`${name}: TS 가 만들지 않았음`);
    else if (sameBytes(got, want)) stage.same += 1;
    else {
      const inner = /\.(xlsx|docx)$/i.test(name) ? firstZipDiff(got, want) : null;
      problems.push(`${name}: ${describeDiff(got, want, /\.json$/i.test(name))}${inner ? `\n        zip 안쪽 처음 다른 항목: ${inner}` : ""}`);
    }
  }
  stage.total += 1;
  if (output.sourceManifestJson === reference.manifest) stage.same += 1;
  else problems.push(`source-manifest.json: ${describeDiff(new TextEncoder().encode(output.sourceManifestJson), new TextEncoder().encode(reference.manifest), true)}`);
  if (problems.length) {
    stage.state = "불일치";
    stage.first = problems[0].split("\n")[0];
    stage.lines.push(...problems.slice(0, verbose ? problems.length : 5).map(problem => `✗ ${problem}`));
  }
  return stage;
}

// ── 3단계: 산출물 ──────────────────────────────────────────────────────

function chunkOf(name: string): number | null {
  const found = /^c(\d+)\./.exec(name);
  return found ? Number(found[1]) : null;
}

function compareArtifacts(set: BaselineSet, run: ArtifactsRun): { rows: FileRow[]; missing: string[] } {
  const rows: FileRow[] = [];
  const indexed = new Set<string>(["plan.json", "result-index.json", ...(set.index.common.files as Json[]).map(file => file.name as string),
    ...(set.index.chunks as Json[]).flatMap(row => [row.meta.name as string, ...(row.files as Json[]).map(file => file.name as string)])]);
  for (const name of run.order) {
    const file = run.files.get(name)!;
    const role = run.roles.get(name)!;
    const path = join(set.folder, name === "result-index.json" ? "result-index.json" : name);
    if (!existsSync(path)) { rows.push({ name, role, status: "불일치", detail: "기준 폴더에 없는 파일을 TS 가 만들었음" }); continue; }
    const want = readBytes(path);
    if (sameBytes(file.bytes, want)) { rows.push({ name, role, status: "일치" }); continue; }
    const known = KNOWN.find(item => item.key === set.key && item.name.test(name) && item.test(file.bytes, want));
    rows.push({ name, role, status: known ? "알려진 예외" : "불일치", detail: known ? known.why : describeDiff(file.bytes, want, true) });
  }
  const missing = [...indexed].filter(name => !run.files.has(name));
  return { rows, missing };
}

function artifactStage(set: BaselineSet, run: ArtifactsRun): StageResult {
  const stage: StageResult = { stage: 3, label: "산출물", state: "일치", same: 0, total: 0, lines: [] };
  if (run.status !== "ok") {
    return { ...stage, state: "실패", first: `planChunks 가 ${run.status}: ${run.holdDetail ?? ""}`, lines: [`✗ planChunks 가 ${run.status}: ${run.holdDetail ?? ""}`] };
  }
  if (run.chunkErrors.length) {
    const error = run.chunkErrors[0];
    return { ...stage, state: "실패", first: `구간 ${error.no} buildChunkFiles: ${error.code}`, lines: run.chunkErrors.map(item => `✗ 구간 ${item.no}: ${item.code} ${item.message}`) };
  }
  const { rows, missing } = compareArtifacts(set, run);
  const byKind = new Map<string, { same: number; total: number }>();
  for (const row of rows) {
    const tally = byKind.get(row.role) ?? { same: 0, total: 0 };
    tally.total += 1;
    if (row.status === "일치") tally.same += 1;
    byKind.set(row.role, tally);
  }
  stage.total = rows.length + missing.length;
  stage.same = rows.filter(row => row.status === "일치").length;
  const known = rows.filter(row => row.status === "알려진 예외");
  const bad = rows.filter(row => row.status === "불일치");
  stage.lines.push(`파일 ${stage.same}/${stage.total} 일치  [${[...byKind].map(([role, tally]) => `${role} ${tally.same}/${tally.total}`).join(" · ")}]`);

  // 구간별 첫 불일치
  const perChunk: string[] = [];
  for (let no = 1; no <= run.chunkCount; no += 1) {
    const mine = rows.filter(row => chunkOf(row.name) === no);
    const wrong = mine.find(row => row.status !== "일치");
    perChunk.push(`c${String(no).padStart(3, "0")} ${mine.filter(row => row.status === "일치").length}/${mine.length}${wrong ? ` ✗${wrong.name}${wrong.status === "알려진 예외" ? "(알려진 예외)" : ""}` : ""}`);
  }
  stage.lines.push(`구간별: ${perChunk.join(" · ")}`);
  const other = rows.filter(row => chunkOf(row.name) === null);
  stage.lines.push(`공통·계획·색인: ${other.map(row => `${row.name} ${row.status === "일치" ? "✓" : row.status === "알려진 예외" ? "(예외)" : "✗"}`).join(" · ")}`);
  for (const name of missing) stage.lines.push(`✗ ${name}: 기준 색인이 가리키는 파일을 TS 가 만들지 않았음`);
  for (const row of known) stage.lines.push(`△ ${row.name}(알려진 기준 쪽 예외): ${row.detail}`);
  for (const row of bad.slice(0, verbose ? bad.length : 5)) stage.lines.push(`✗ ${row.name}(${row.role}): ${row.detail}`);
  if (run.index && run.indexByClaims) stage.lines.push(`색인(자식 행 값 claims 방식): ${sameBytes(run.index.bytes, run.indexByClaims.bytes) ? "meta 방식과 같음" : "meta 방식과 다름(!)"}`);
  const verify = run.verify;
  stage.lines.push(`selfVerify(만든 파일 묶음): ${verify ? (verify.ok ? "통과" : `실패 ${verify.problems.length}건 — ${verify.problems.slice(0, 3).map(item => `${item.stage}/${item.code}`).join(", ")}`) : "(돌리지 않음)"}`);
  for (const file of run.files.values()) if (sha(file.bytes) !== file.sha256) stage.lines.push(`✗ ${file.name}: TS sha256 이 node crypto 와 다름`);

  if (bad.length || missing.length) {
    stage.state = "불일치";
    const first = bad[0];
    stage.first = first ? `${first.name}(${first.role})` : `${missing[0]} 없음`;
  } else if (verify && !verify.ok) {
    stage.state = "불일치";
    stage.first = `selfVerify ${verify.problems[0].stage}/${verify.problems[0].code}`;
  }
  if (known.length && stage.state === "일치" && strict) stage.state = "불일치";
  return stage;
}

// ── 세트 실행 ──────────────────────────────────────────────────────────

interface SetResult { key: string; people: number; stages: StageResult[]; divergence: string | null; steps: StepTime[]; knownExceptions: number; warnings: string[] }

async function runSet(key: string, engines: Engines): Promise<SetResult> {
  const set = loadBaselineSet(key);
  const steps: StepTime[] = [];
  const reference = pythonInputs(key);
  const pythonFullPath = join(PREP, key, "full.json");
  const pythonFull = existsSync(pythonFullPath) ? readFileSync(pythonFullPath, "utf8").replaceAll("\r\n", "\n") : null;
  const result: SetResult = { key, people: set.people, stages: [], divergence: null, steps, knownExceptions: 0, warnings: [...set.sourceProblems] };
  if (!reference) result.warnings.push(`Python 중간 결과(${join(PREP, key)})가 없어 변환·채점 단계별 대조는 inputHash 로만 합니다(python scripts/parity/artifacts_baseline.py prep).`);

  // 1 변환
  let output: ConvertOutput | null = null;
  const convertStage: StageResult = { stage: 1, label: "변환", state: "판정 불가", same: 0, total: 0, lines: [] };
  try {
    output = await runConvert(engines, set.sources, convertOptions(key), steps);
    if (tamper === "convert") output = { ...output, sourceManifestJson: output.sourceManifestJson.replace('"fileName"', '"fileNamE"') };
    const stage = reference ? compareConvert(output, reference) : { ...convertStage, state: "판정 불가" as const, lines: [`inputs ${output.inputs.size}개 · source-manifest 만들어짐(Python 기준 없음)`] };
    stage.lines.unshift(`원본 ${set.sources.length}개(규칙 파일 포함) → inputs ${output.inputs.size}개`);
    result.stages.push(stage);
  } catch (error) {
    const code = (error as Json)?.code ? `${(error as Json).code}: ${(error as Json).detail ?? (error as Error).message}` : String((error as Error)?.stack ?? error);
    result.stages.push({ ...convertStage, state: "실패", first: code, lines: [`✗ 변환 실패 — ${code}`] });
  }

  // 2 채점 (변환이 실패하면 Python 중간 결과를 입력으로 이어 간다)
  const scoreStage: StageResult = { stage: 2, label: "채점", state: "일치", same: 0, total: 1, lines: [] };
  const scoreInput = output ? { inputs: output.inputs, manifest: output.sourceManifestJson } : reference ? { inputs: reference.inputs, manifest: reference.manifest } : null;
  let full: Json | null = null;
  if (!scoreInput) {
    result.stages.push({ ...scoreStage, state: "판정 불가", lines: ["입력이 없어 건너뜀"] });
  } else {
    try {
      const scored = runScore(engines, scoreInput.inputs, { batchKey: key, runId: set.runId, sourceManifest: scoreInput.manifest }, steps);
      if (tamper === "score") {
        scored.output = { ...scored.output, fullText: scored.output.fullText.replace('"finalScore": ', '"finalScore": 1') };
        scored.full = JSON.parse(scored.output.fullText) as Json;
      }
      full = scored.full;
      if (!output) scoreStage.lines.push("(변환 실패: Python 중간 결과를 입력으로 사용)");
      const hashSame = full.inputHash === set.plan.inputHash;
      scoreStage.lines.push(`inputHash ${String(full.inputHash).slice(0, 12)}… ${hashSame ? "= 기준 plan.json 의 inputHash" : `≠ 기준 ${String(set.plan.inputHash).slice(0, 12)}…(!)`} · 인원 ${full.candidates?.length}`);
      const problems: string[] = [];
      if (!hashSame) problems.push("inputHash 가 기준과 다름");
      if (pythonFull !== null) {
        const same = scored.output.fullText === pythonFull;
        scoreStage.lines.push(`normalized.full.json ↔ Python 중간 결과(CRLF→LF 정규화): ${same ? `일치 sha256 ${scored.output.fullSha256.slice(0, 12)}…` : "불일치"}`);
        if (!same) {
          const want = new TextEncoder().encode(pythonFull);
          const got = new TextEncoder().encode(scored.output.fullText);
          problems.push(describeDiff(got, want, true));
        }
        scoreStage.total = 2;
        scoreStage.same = (hashSame ? 1 : 0) + (same ? 1 : 0);
      } else {
        scoreStage.lines.push("normalized.full.json ↔ Python 중간 결과: (Python 중간 결과 없음)");
        scoreStage.same = hashSame ? 1 : 0;
      }
      if (problems.length) {
        scoreStage.state = "불일치";
        scoreStage.first = problems[0].split("\n")[0];
        scoreStage.lines.push(...problems.map(problem => `✗ ${problem}`));
      }
      result.stages.push(scoreStage);
    } catch (error) {
      const code = (error as Json)?.code ? `${(error as Json).code}: ${(error as Json).detail ?? (error as Error).message}` : String((error as Error)?.stack ?? error);
      result.stages.push({ ...scoreStage, state: "실패", first: code, lines: [`✗ 채점 실패 — ${code}`] });
    }
  }

  // 3 산출물 (채점이 실패하면 Python full.json 을 입력으로 이어 간다)
  const artifactsFull: Json | null = full ?? (pythonFull !== null ? (JSON.parse(pythonFull) as Json) : null);
  const byIndex = (no: number) => set.chunks.find(chunk => chunk.no === no);
  const chunkInput = (no: number) => {
    const chunk = byIndex(no);
    if (!chunk) throw new Error(`기준 색인에 구간 ${no} 가 없습니다`);
    if (tamper === "artifacts" && no === 1) {
      const diagnostics = structuredClone(chunk.diagnostics);
      diagnostics[0].summary = `${diagnostics[0].summary}.`;
      return { diagnostics, attempt: chunk.attempt, childRunId: chunk.childRunId };
    }
    return { diagnostics: chunk.diagnostics, attempt: chunk.attempt, childRunId: chunk.childRunId };
  };
  if (!artifactsFull) {
    result.stages.push({ stage: 3, label: "산출물", state: "판정 불가", same: 0, total: 0, lines: ["입력이 없어 건너뜀"] });
  } else {
    const run = await runArtifacts(artifactsFull, chunkInput, { steps });
    const stage = artifactStage(set, run);
    if (!full) stage.lines.unshift("(채점 실패: Python 중간 결과를 입력으로 사용)");
    result.knownExceptions = stage.lines.filter(line => line.startsWith("△")).length;
    result.stages.push(stage);
    // 산출물 단계 단독 실행: 어긋났고 앞 단계 값이 Python 것과 다를 수 있을 때, Python full.json 으로 다시 돌려 이 단계 자체를 가른다
    if (pythonFull !== null && full && (stage.state !== "일치" || isolateAlways) && result.stages[1].state !== "일치") {
      const alone = artifactStage(set, await runArtifacts(JSON.parse(pythonFull) as Json, chunkInput, { steps: [] }));
      stage.isolated = `산출물 단독(Python full.json 입력): ${alone.state} ${alone.same}/${alone.total}${alone.first ? ` · 첫 불일치 ${alone.first}` : ""}`;
    }
  }

  // 채점 단독: 어긋났고 변환 결과가 Python 것과 다를 때 Python inputs 로 다시 돌린다
  const scoreResult = result.stages[1];
  if (reference && pythonFull !== null && scoreResult && (scoreResult.state !== "일치" || isolateAlways) && result.stages[0].state !== "일치") {
    try {
      const alone = runScore(engines, reference.inputs, { batchKey: key, runId: set.runId, sourceManifest: reference.manifest }, []);
      scoreResult.isolated = `채점 단독(Python inputs 입력): ${alone.output.fullText === pythonFull ? "일치" : `불일치 — ${firstJsonPath(alone.output.fullText, pythonFull) ?? "글자만 다름"}`}`;
    } catch (error) {
      scoreResult.isolated = `채점 단독(Python inputs 입력): 실패 ${(error as Json)?.code ?? String(error)}`;
    }
  }

  const first = result.stages.find(stage => stage.state === "불일치" || stage.state === "실패");
  result.divergence = first ? `${first.stage} ${first.label}${first.first ? ` — ${first.first}` : ""}` : null;
  return result;
}

function printSet(result: SetResult): void {
  const total = result.steps.reduce((sum, step) => sum + step.ms, 0);
  const byStage = (stage: StepTime["stage"]): number => result.steps.filter(step => step.stage === stage).reduce((sum, step) => sum + step.ms, 0);
  console.log(`\n══ ${result.key}(${result.people}명) ══  변환 ${ms(byStage("변환"))} · 채점 ${ms(byStage("채점"))} · 산출물 ${ms(byStage("산출물"))} · 합계 ${ms(total)}`);
  for (const warning of result.warnings) console.log(`  ⚠ ${warning}`);
  for (const stage of result.stages) {
    const mark = stage.state === "일치" ? "✓" : stage.state === "판정 불가" ? "?" : "✗";
    console.log(`  [${stage.stage} ${stage.label}] ${mark} ${stage.state}${stage.total ? ` ${stage.same}/${stage.total}` : ""}`);
    for (const line of stage.lines) console.log(`      ${line}`);
    if (stage.isolated) console.log(`      → ${stage.isolated}`);
  }
  console.log(result.divergence ? `  ▶ 처음 갈라지는 단계: ${result.divergence}` : `  ▶ 처음 갈라지는 단계: 없음(전 구간 일치${result.knownExceptions ? `, 알려진 기준 쪽 예외 ${result.knownExceptions}건 제외` : ""})`);
}

async function main(): Promise<number> {
  let engines: Engines;
  try {
    engines = await loadEngines({ convert: value("--convert"), score: value("--score") });
  } catch (error) {
    console.error(`엔진 준비 실패: ${(error as Error).message}`);
    return 2;
  }
  console.log("전 구간 대조(원본 → 변환 → 채점 → 구간 계획·저장 파일·색인 → 기준 결과)");
  console.log(describeOrigins(engines.origins).join("\n"));
  console.log(`  기준: ${join(String.raw`C:\Contoso_Contoso\이관묶음_B프라임\_baseline`, "results")} · Python 중간 결과: ${existsSync(PREP) ? PREP : "(없음)"}`);
  const only = value("--sets") ? new Set(value("--sets")!.split(",")) : null;
  const keys = baselineKeys(only);
  if (keys.length === 0) { console.error("대조할 기준 세트가 없습니다."); return 2; }

  const results: SetResult[] = [];
  for (const key of keys) {
    try {
      const result = await runSet(key, engines);
      results.push(result);
      printSet(result);
    } catch (error) {
      console.error(`\n══ ${key}: 준비 실패 — ${(error as Error).stack ?? error}`);
      return 2;
    }
  }
  console.log("\n══ 요약 ══");
  for (const result of results) {
    const marks = result.stages.map(stage => `${stage.label} ${stage.state === "일치" ? "✓" : stage.state === "판정 불가" ? "?" : "✗"}`).join(" · ");
    console.log(`  ${result.key.padEnd(14)} ${marks}  ${result.divergence ? `▶ ${result.divergence}` : "▶ 전 구간 일치"}${result.knownExceptions ? ` (알려진 예외 ${result.knownExceptions})` : ""}`);
  }
  const failed = results.filter(result => result.divergence !== null).length;
  if (value("--json")) {
    writeFileSync(value("--json")!, JSON.stringify({ engines: engines.origins, results: results.map(({ steps, ...rest }) => ({ ...rest, steps })) }, null, 1), "utf8");
  }
  console.log(failed === 0 ? "\n전 세트 일치" : `\n불일치 세트 ${failed}개`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = await main();
