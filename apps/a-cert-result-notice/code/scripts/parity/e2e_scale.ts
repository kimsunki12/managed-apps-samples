// 규모 측정: 합성 N명 원본을 실제 TS 엔진으로 전 구간(변환 → 채점 → 구간 계획·저장 파일·색인 → 자기 검증) 돌려
// 단계별 시간 · 메모리 최대치 · 구간 수 · 파일 수를 잰다. 앱 메인 스레드에서 도는 것을 가정해 한 단계가 끊김 없이 이어지는 최대 시간도 적는다.
// 진단 문장은 AI가 쓰는 값이라 결정적 템플릿(scripts/scale_test/make_diagnostics.py 와 같은 문장)으로 대신한다 — 시간에는 넣지 않는다.
//
// 실행:  node scripts/parity/e2e_scale.ts [--sizes 300,500] [--baseline 2096-1-PM,…] [--data <합성 폴더>] [--repeat 1] [--json <파일>] [--convert <폴더>] [--score <폴더>]
//   합성 원본:  python scripts/parity/e2e_scale_prep.py   (저장소 밖 %TEMP%\e2e_scale\synth\raw-ok\n<N>\raw 에 만든다)
//   --baseline: 합성이 아닌 실제 기준 회차(예: 2096-1-PM 100명)를 같은 방법으로 잰다. 진단 문장은 기준 diag 파일을 고정해 쓴다. 지정하면 --sizes 기본값은 쓰지 않는다.
// 크기마다 별도 프로세스(node --expose-gc)로 돌려 최대 메모리가 크기별로 따로 나오게 한다.
// 최대 메모리: process.resourceUsage().maxRSS(윈도우에서는 PeakWorkingSetSize) — Node 자체 기본 사용량도 들어 있다.
// 종료 코드: 0 정상, 1 정합성(인원·정렬 해시·selfVerify) 이상, 2 실행 실패.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { textCheckResults, skillOutcome } from "../../src/data/reviewPolicy.ts";
import { reviewTargets } from "../../src/engine/artifacts/index.ts";
import {
  CRITERIA_VERSION, convertOptions, describeOrigins, loadBaselineSet, loadEngines, ms, runArtifacts, runConvert, runScore, stamp, type BaselineSet, type Json, type SourceFile, type StepTime,
} from "./e2e_lib.ts";

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_DATA = join(process.env.CONTOSO_SCALE_DATA ?? join(tmpdir(), "e2e_scale", "synth"));
const RUN_ID = "00000000-0000-4000-8000-0000000000e2";
const MB = 1024 * 1024;

// ── 가상 진단(문장 틀은 scripts/scale_test/make_diagnostics.py 와 같다) ─────────────────────────────

const STRENGTH_TEXTS = [
  "{title} 영역이 가장 탄탄합니다. 제시된 문항에서 핵심 개념을 정확히 짚어 내셔서 새로운 업무 상황에서도 팀의 판단을 돕는 든든한 기준이 되어 줄 것으로 보입니다.",
  "{title} 영역도 탄탄합니다. 쉬운 개념부터 응용까지 고르게 이해하신 점이 팀의 다양한 업무 상황을 안정적으로 풀어 가는 든든하고 좋은 바탕이 될 것으로 보입니다.",
];
const WEAKNESS_TEXTS = [
  "{title} 영역이 가장 먼저 보완할 영역입니다. 해설을 바탕으로 개념을 한 번 더 정리해 보시면 실제 업무에서 적용하는 과정이 한층 수월해질 것으로 기대됩니다.",
  "{title} 영역도 함께 보완할 영역입니다. 놓치신 부분을 차분히 짚어 보시면 실제 업무에서 판단의 근거가 더 선명해져 자신감 있게 일하실 수 있을 것으로 기대됩니다.",
];
const ALL_CORRECT = "{title} 영역은 제시된 문항의 핵심 개념을 빠짐없이 정확하게 짚어 내셔서 기본기가 안정적으로 확인됩니다. "
  + "지금의 접근 방식을 실제 업무에서도 꾸준히 이어 가시면 이 영역의 완성도가 한층 높아지고 동료에게도 든든한 기준이 될 것으로 기대됩니다.";
const ALL_MISSED = "{title} 영역을 다루는 문항은 이번에 새로 다져 갈 부분으로 보입니다. "
  + "기본 개념과 용어부터 해설과 함께 차례로 정리해 보시면 이 영역을 든든하게 다져 가는 쉬운 첫걸음이 되고 다음 학습에 임하는 자신감도 한층 커질 것으로 기대됩니다.";
const SOME = "{title} 영역은 기본 개념을 이해하고 문제의 핵심을 파악하신 점이 확인됩니다. "
  + "다만 일부 문항에서는 개념을 실제 상황에 적용하는 판단을 놓치신 것으로 보입니다. 해설에서 확인한 원리를 업무 사례와 연결해 한 번 더 정리해 보시기를 권합니다.";
const EVIDENCE_KEYS_PER_SKILL = 2;

const gradeLabel = (grade: string): string => (grade === "무등급" ? grade : `${grade} 등급`);
// 합성 영역 이름에는 숫자가 들어 있어(문장에 숫자를 쓸 수 없다는 규칙에 걸린다) 문장에 쓸 때만 한글 숫자로 바꾼다
const plain = (title: string): string => title.replace(/[0-9]/g, digit => "영일이삼사오육칠팔구"[Number(digit)] as string);

function growthGuide(candidate: Json, weak: Json[]): string {
  const grade = candidate.finalGrade as string;
  const next = candidate.nextGradeName as string | null;
  const names = weak.map(skill => plain(skill.title)).join(", ");
  const first = `이번 시험으로 확인된 현재 위치는 **${gradeLabel(grade)}**이며, 그동안 기본 개념을 꾸준히 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.`;
  let second: string;
  let third: string;
  if (next) {
    second = `${names} 영역을 해설 내용 중심으로 먼저 하나씩 차근차근 보완해 가신다면 다음 목표인 **${gradeLabel(next)}**에 한결 가까워지실 것으로 보입니다.`;
    const outlook = next === "Expert" ? "Expert 등급에 오르시면" : "이후 Expert 등급까지 성장하시면";
    third = `${outlook} 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다.`;
  } else {
    second = `${names} 영역을 해설 내용 중심으로 하나씩 함께 다져 가신다면 전문가로서의 시야와 활용 범위가 한층 더 넓어지실 것으로 보입니다.`;
    third = "앞으로도 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 역할을 이어 가시면 후배 구성원의 성장에도 큰 힘이 되어 주실 것으로 기대됩니다.";
  }
  return `${first} ${second} ${third}`;
}

function draftFor(candidate: Json, evidence: Map<string, Json>): Json {
  const skills = candidate.skills as Json[];
  const ranked = [...skills].sort((a, b) => b.rate - a.rate);
  const weak = [...ranked].reverse().slice(0, 2);
  const fill = (text: string, skill: Json): string => text.replaceAll("{title}", plain(skill.title));
  return {
    employeeId: candidate.id,
    summary: growthGuide(candidate, weak),
    strengths: STRENGTH_TEXTS.map((text, at) => fill(text, ranked[at] as Json)),
    weaknesses: WEAKNESS_TEXTS.map((text, at) => fill(text, weak[at] as Json)),
    skills: skills.map(skill => {
      const outcome = skillOutcome(skill);
      const comment = outcome === "all" ? ALL_CORRECT : outcome === "none" ? ALL_MISSED : SOME;
      const questions = (evidence.get(`${candidate.id}\n${skill.title}`)?.questions ?? []) as Json[];
      return { title: skill.title, comment: fill(comment, skill), evidenceQuestionKeys: questions.slice(0, EVIDENCE_KEYS_PER_SKILL).map(question => question.questionKey) };
    }),
  };
}

function fakeDiagnostics(full: Json): { byId: Map<string, Json>; flagged: number; firstFlag: string } {
  const evidence = new Map<string, Json>();
  for (const item of full.diagnosticEvidence as Json[]) evidence.set(`${item.employeeId}\n${item.skill}`, item);
  const byId = new Map<string, Json>();
  let flagged = 0;
  let firstFlag = "";
  for (const candidate of full.candidates as Json[]) {
    const draft = draftFor(candidate, evidence);
    byId.set(candidate.id, draft);
    const flags = textCheckResults(draft, candidate);
    if (flags.length > 0) {
      flagged += 1;
      firstFlag ||= flags.map(flag => `${flag.field}:${flag.code}`).join(", ");
    }
  }
  return { byId, flagged, firstFlag };
}

// ── 한 크기 측정(자식 프로세스) ─────────────────────────────────────────────────────────────────────

interface ScaleResult {
  size: number;
  label: string;
  ok: boolean;
  failure?: string;
  origins: string[];
  rawFiles: number;
  rawBytes: number;
  runs: { convertMs: number; scoreMs: number; artifactsMs: number; totalMs: number; longestStep: { stage: string; name: string; ms: number } }[];
  stages: { name: string; ms: number; rssMB: number; heapMB: number; arrayBuffersMB: number }[];
  startRssMB: number;
  maxRssMB: number;
  headcount: number;
  chunkCount: number;
  fileCount: number;
  bytesByRole: Record<string, { files: number; bytes: number }>;
  totalBytes: number;
  largestFile: { name: string; bytes: number };
  fullJsonMB: number;
  reviewTargets: number;
  fakeDiagnostics: { drafts: number; flagged: number; ms: number };
  selfVerify: { ok: boolean; problems: number; ms: number };
  checks: { name: string; ok: boolean; detail: string }[];
  slowestSteps: { stage: string; name: string; ms: number }[];
  buildChunkMs: { min: number; median: number; max: number };
}

const mb = (bytes: number): number => Math.round((bytes / MB) * 10) / 10;

function snapshot(name: string, ms: number, stages: ScaleResult["stages"]): void {
  (globalThis as { gc?: () => void }).gc?.();
  const usage = process.memoryUsage();
  stages.push({ name, ms, rssMB: mb(usage.rss), heapMB: mb(usage.heapUsed), arrayBuffersMB: mb(usage.arrayBuffers) });
}

// size 가 합성 인원이면 합성 원본을, baselineKey 가 있으면 실제 기준 회차(원본 + 그 회차의 규칙 파일, 진단 문장은 기준 diag 고정)를 잰다
async function measure(size: number, dataRoot: string, repeat: number, engineArgs: { convert?: string; score?: string }, baselineKey?: string): Promise<ScaleResult> {
  const stages: ScaleResult["stages"] = [];
  const startRssMB = mb(process.memoryUsage().rss);
  const result: ScaleResult = {
    size, label: baselineKey ?? `${size}명`, ok: false, origins: [], rawFiles: 0, rawBytes: 0, runs: [], stages, startRssMB, maxRssMB: 0, headcount: 0, chunkCount: 0, fileCount: 0,
    bytesByRole: {}, totalBytes: 0, largestFile: { name: "", bytes: 0 }, fullJsonMB: 0, reviewTargets: 0, fakeDiagnostics: { drafts: 0, flagged: 0, ms: 0 },
    selfVerify: { ok: false, problems: 0, ms: 0 }, checks: [], slowestSteps: [], buildChunkMs: { min: 0, median: 0, max: 0 },
  };
  let sources: SourceFile[];
  let expected: Json;
  let ownCriteria: string | null = null;
  let runId = RUN_ID;
  let baseline: BaselineSet | null = null;
  if (baselineKey) {
    baseline = loadBaselineSet(baselineKey);
    sources = baseline.sources;
    runId = baseline.runId;
    expected = { batchKey: baselineKey, headcount: baseline.people, orderHash: baseline.plan.orderHash, inputHash: baseline.plan.inputHash };
    result.size = baseline.people;
  } else {
    const folder = join(dataRoot, "raw-ok", `n${size}`);
    const rawDir = join(folder, "raw");
    if (!existsSync(rawDir)) throw new Error(`합성 원본이 없습니다: ${rawDir}  (python scripts/parity/e2e_scale_prep.py 로 만드세요)`);
    expected = JSON.parse(readFileSync(join(folder, "expected.json"), "utf8")) as Json;
    // 파이썬 생성기가 변환에 쓴 기준 정보 사본이 있으면 그것을 써야 inputHash 가 파이썬과 같다(e2e_scale_prep.py 가 꺼내 둔다)
    ownCriteria = existsSync(join(dataRoot, "criteria_fallback.xlsx")) ? join(dataRoot, "criteria_fallback.xlsx") : null;
    sources = readdirSync(rawDir).sort().map(name => ({ name, serverRelativePath: `/raw/${name}`, bytes: new Uint8Array(readFileSync(join(rawDir, name))) }));
  }

  const engines = await loadEngines(engineArgs);
  result.origins = describeOrigins(engines.origins);
  result.rawFiles = sources.length;
  result.rawBytes = sources.reduce((sum, source) => sum + source.bytes.length, 0);
  snapshot("원본 읽음", 0, stages);

  for (let round = 0; round < repeat; round += 1) {
    const steps: StepTime[] = [];
    const last = round === repeat - 1;
    const started = stamp();

    const convertStarted = stamp();
    const options = { ...convertOptions(expected.batchKey), criteriaVersion: CRITERIA_VERSION };
    if (ownCriteria) options.criteriaFallback = { name: "criteria_fallback.xlsx", serverRelativePath: "/criteria_fallback.xlsx", bytes: new Uint8Array(readFileSync(ownCriteria)) };
    const converted = await runConvert(engines, sources, options, steps);
    const convertMs = stamp() - convertStarted;
    if (last) snapshot("변환 뒤", convertMs, stages);

    const scoreStarted = stamp();
    const scored = runScore(engines, converted.inputs, { batchKey: expected.batchKey, runId, sourceManifest: converted.sourceManifestJson }, steps);
    const scoreMs = stamp() - scoreStarted;
    if (last) snapshot("채점 뒤(+JSON.parse)", scoreMs, stages);

    // 가상 진단은 AI가 쓰는 값이므로 측정 시간에서 뺀다. 기준 회차는 기록된 진단 구간 파일을 그대로 쓴다
    const fakeStarted = stamp();
    const fake = baseline
      ? { byId: new Map<string, Json>(baseline.chunks.flatMap(chunk => chunk.diagnostics).map(draft => [draft.employeeId as string, draft] as const)), flagged: 0, firstFlag: "" }
      : fakeDiagnostics(scored.full);
    result.fakeDiagnostics = { drafts: fake.byId.size, flagged: fake.flagged, ms: stamp() - fakeStarted };

    const artifactsStarted = stamp();
    const chunkMs: number[] = [];
    const run = await runArtifacts(
      scored.full,
      (no, chunk) => {
        const recorded = baseline?.chunks.find(item => item.no === no);
        if (baseline && !recorded) throw new Error(`기준 색인에 구간 ${no} 가 없습니다`);
        return {
          diagnostics: recorded ? recorded.diagnostics : (chunk.candidates as Json[]).map(candidate => fake.byId.get(candidate.id) as Json),
          attempt: recorded ? recorded.attempt : 1,
          childRunId: recorded ? recorded.childRunId : null,
        };
      },
      { steps, onChunk: (_no, took) => chunkMs.push(took) },
    );
    const artifactsMs = stamp() - artifactsStarted;
    const totalMs = stamp() - started - result.fakeDiagnostics.ms;
    const longest = [...steps].sort((a, b) => b.ms - a.ms)[0] as StepTime;
    result.runs.push({ convertMs, scoreMs, artifactsMs, totalMs, longestStep: { stage: longest.stage, name: longest.name, ms: longest.ms } });

    if (last) {
      snapshot("산출물 뒤", artifactsMs, stages);
      const sortedSteps = [...steps].sort((a, b) => b.ms - a.ms);
      result.slowestSteps = sortedSteps.slice(0, 6);
      const sortedChunks = [...chunkMs].sort((a, b) => a - b);
      result.buildChunkMs = { min: sortedChunks[0] ?? 0, median: sortedChunks[Math.floor(sortedChunks.length / 2)] ?? 0, max: sortedChunks[sortedChunks.length - 1] ?? 0 };
      result.headcount = (scored.full.candidates as Json[]).length;
      result.chunkCount = run.chunkCount;
      result.fileCount = run.files.size;
      result.fullJsonMB = mb(scored.output.fullText.length);
      for (const [name, file] of run.files) {
        const role = run.roles.get(name) as string;
        const slot = (result.bytesByRole[role] ??= { files: 0, bytes: 0 });
        slot.files += 1;
        slot.bytes += file.size;
        result.totalBytes += file.size;
        if (file.size > result.largestFile.bytes) result.largestFile = { name, bytes: file.size };
      }
      result.reviewTargets = reviewTargets(scored.full, [...fake.byId.values()]).length;
      result.selfVerify = { ok: run.verify?.ok ?? false, problems: run.verify?.problems.length ?? -1, ms: steps.find(step => step.name === "selfVerify")?.ms ?? 0 };

      const check = (name: string, ok: boolean, detail: string): void => void result.checks.push({ name, ok, detail });
      check("변환 인원 = 기대 인원", result.headcount === expected.headcount, `${result.headcount} / ${expected.headcount}`);
      check("구간 오류 없음", run.chunkErrors.length === 0, run.chunkErrors.map(error => `c${error.no} ${error.code}`).join(", ") || "없음");
      check("색인 만들어짐", run.index !== null, run.index ? run.index.name : `missing ${run.missingChunks.join(",")}`);
      check("selfVerify 통과", run.verify?.ok === true, `문제 ${run.verify?.problems.length ?? "?"}건`);
      check(baseline ? "가상 진단 문장 점검 0건(기준 diag 사용 → 해당 없음)" : "가상 진단 문장 점검 0건", fake.flagged === 0, fake.flagged === 0 ? "0명" : `${fake.flagged}명 (첫 사람: ${fake.firstFlag})`);
      const planOrderHash = (run.plan as Json).orderHash;
      const baseName = baseline ? "기준 plan.json" : "파이썬 합성 기준";
      check(`정렬 해시 = ${baseName}`, planOrderHash === expected.orderHash, `${String(planOrderHash).slice(0, 12)}… / ${String(expected.orderHash).slice(0, 12)}…`);
      check(ownCriteria || baseline ? `inputHash = ${baseName}` : `inputHash = ${baseName}(참고)`, scored.full.inputHash === expected.inputHash, `${String(scored.full.inputHash).slice(0, 12)}… / ${String(expected.inputHash).slice(0, 12)}…`);
    }
  }
  result.maxRssMB = mb(process.resourceUsage().maxRSS * 1024);
  result.ok = result.checks.every(item => item.ok || item.name.endsWith("(참고)"));
  return result;
}

// ── 명령줄 ──────────────────────────────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): Record<string, string | true> {
  const options: Record<string, string | true> = {};
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at] as string;
    if (!arg.startsWith("--")) continue;
    const next = argv[at + 1];
    if (next === undefined || next.startsWith("--")) options[arg.slice(2)] = true;
    else {
      options[arg.slice(2)] = next;
      at += 1;
    }
  }
  return options;
}

const secs = (value: number): string => `${(value / 1000).toFixed(2)}초`;
const baselineLabel = (result: ScaleResult): string => (result.label.endsWith("명") ? "" : `(실제 ${result.size}명)`);

function printResult(result: ScaleResult): void {
  const last = result.runs[result.runs.length - 1];
  console.log(`\n══ ${result.label}${baselineLabel(result)} ══  ${result.ok ? "정상" : "이상 있음"}`);
  if (!last) return;
  console.log(`  원본 ${result.rawFiles}개 ${mb(result.rawBytes)}MB → 채점 결과(normalized.full.json) ${result.fullJsonMB}MB · 인원 ${result.headcount}`);
  const runLines = result.runs.map((run, at) => `    ${at + 1}회차: 변환 ${secs(run.convertMs)} · 채점 ${secs(run.scoreMs)} · 산출물 ${secs(run.artifactsMs)} · 합계 ${secs(run.totalMs)}`);
  console.log(`  시간${result.runs.length > 1 ? "(1회차=처음 실행, 마지막=예열 뒤)" : ""}`);
  console.log(runLines.join("\n"));
  console.log(`  끊김 없이 이어지는 가장 긴 한 덩어리(메인 스레드 고정 시간 근사): ${last.longestStep.stage} ${last.longestStep.name} ${ms(last.longestStep.ms)}`);
  console.log(`  느린 단계: ${result.slowestSteps.map(step => `${step.name} ${ms(step.ms)}`).join(" · ")}`);
  console.log(`  구간 ${result.chunkCount}개 buildChunkFiles 구간당 최소 ${ms(result.buildChunkMs.min)} · 중앙 ${ms(result.buildChunkMs.median)} · 최대 ${ms(result.buildChunkMs.max)}`);
  console.log(`  파일 ${result.fileCount}개 ${mb(result.totalBytes)}MB (가장 큰 파일 ${result.largestFile.name} ${mb(result.largestFile.bytes)}MB)`);
  console.log(`    ${Object.entries(result.bytesByRole).map(([role, slot]) => `${role} ${slot.files}개 ${mb(slot.bytes)}MB`).join(" · ")}`);
  console.log(`  메모리(MB): 시작 RSS ${result.startRssMB} → 최대 RSS ${result.maxRssMB} (+${Math.round((result.maxRssMB - result.startRssMB) * 10) / 10})`);
  console.log(`    ${result.stages.map(stage => `${stage.name}: RSS ${stage.rssMB} · 힙 ${stage.heapMB} · 버퍼 ${stage.arrayBuffersMB}`).join("\n    ")}`);
  console.log(`  selfVerify ${result.selfVerify.ok ? "통과" : `문제 ${result.selfVerify.problems}건`} (${ms(result.selfVerify.ms)}) · 검수 대상 ${result.reviewTargets}명(가상 진단 점검 걸림 ${result.fakeDiagnostics.flagged}명) · 가상 진단 ${result.fakeDiagnostics.drafts}명 ${ms(result.fakeDiagnostics.ms)}(시간 제외)`);
  for (const item of result.checks) console.log(`  ${item.ok ? "✓" : item.name.endsWith("(참고)") ? "△" : "✗"} ${item.name}: ${item.detail}`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const dataRoot = typeof options.data === "string" ? options.data : DEFAULT_DATA;
  const repeat = typeof options.repeat === "string" ? Math.max(1, Number(options.repeat)) : 1;
  const engineArgs = { convert: typeof options.convert === "string" ? options.convert : undefined, score: typeof options.score === "string" ? options.score : undefined };

  if (options.child) {
    const size = Number(options.size);
    const baselineKey = typeof options.baseline === "string" ? options.baseline : undefined;
    try {
      const result = await measure(size, dataRoot, repeat, engineArgs, baselineKey);
      console.log(`SCALE_RESULT ${JSON.stringify(result)}`);
    } catch (error) {
      console.log(`SCALE_FAILED ${JSON.stringify({ size, label: baselineKey ?? `${size}명`, message: error instanceof Error ? (error.stack ?? error.message) : String(error), code: (error as Json)?.code ?? null })}`);
      process.exitCode = 2;
    }
    return;
  }

  // --baseline 2096-1-PM,… 은 합성이 아닌 실제 기준 회차를 같은 방법으로 잰다(기록된 진단 문장 사용). 지정하면 --sizes 기본값(300,500)은 쓰지 않는다
  const baselineKeys = typeof options.baseline === "string" ? options.baseline.split(",").filter(Boolean) : [];
  const sizes = typeof options.sizes === "string" || baselineKeys.length === 0
    ? (typeof options.sizes === "string" ? options.sizes : "300,500").split(",").map(Number).filter(Number.isFinite)
    : [];
  const targets: { size: number; baselineKey?: string; label: string }[] = [
    ...baselineKeys.map(key => ({ size: 0, baselineKey: key, label: key })),
    ...sizes.map(size => ({ size, label: `${size}명` })),
  ];
  console.log(`규모 측정(Node ${process.version}, ${process.platform}/${process.arch}) — 합성 데이터 ${dataRoot}`);
  console.log("앱 메인 스레드 처리를 가정한 값이다. 브라우저는 JIT·메모리 한도·PC 성능이 달라 같지 않다 [추정].");
  const results: ScaleResult[] = [];
  let failed = 0;
  let printedOrigins = false;
  for (const target of targets) {
    const child = spawnSync(process.execPath, ["--expose-gc", SELF, "--child", "--size", String(target.size), "--data", dataRoot, "--repeat", String(repeat),
      ...(target.baselineKey ? ["--baseline", target.baselineKey] : []),
      ...(engineArgs.convert ? ["--convert", engineArgs.convert] : []), ...(engineArgs.score ? ["--score", engineArgs.score] : [])],
    { encoding: "utf8", maxBuffer: 256 * MB });
    const lines = `${child.stdout ?? ""}`.split(/\r?\n/);
    const done = lines.find(line => line.startsWith("SCALE_RESULT "));
    const broke = lines.find(line => line.startsWith("SCALE_FAILED "));
    if (done) {
      const result = JSON.parse(done.slice("SCALE_RESULT ".length)) as ScaleResult;
      results.push(result);
      if (!printedOrigins) {
        result.origins.forEach(line => console.log(line));
        printedOrigins = true;
      }
      printResult(result);
      if (!result.ok) failed = Math.max(failed, 1);
    } else {
      const info = broke ? (JSON.parse(broke.slice("SCALE_FAILED ".length)) as Json) : { message: `${child.stderr ?? ""}`.trim() || `종료 코드 ${child.status}` };
      console.log(`\n══ ${target.label} ══  실행 실패\n  ${String(info.message).split("\n").slice(0, 8).join("\n  ")}`);
      failed = 2;
    }
  }

  if (results.length > 0) {
    console.log("\n══ 요약 ══");
    console.log("  대상             인원   구간  파일   변환      채점      산출물    합계      최대 한 덩어리      최대 RSS   파일 합계");
    for (const result of results) {
      const run = result.runs[result.runs.length - 1] as ScaleResult["runs"][number];
      console.log(`  ${result.label.padEnd(15)}  ${String(result.size).padEnd(5)}  ${String(result.chunkCount).padEnd(4)}  ${String(result.fileCount).padEnd(5)}  ${secs(run.convertMs).padEnd(8)}  ${secs(run.scoreMs).padEnd(8)}  ${secs(run.artifactsMs).padEnd(8)}  ${secs(run.totalMs).padEnd(8)}  ${ms(run.longestStep.ms).padEnd(18)}  ${String(result.maxRssMB).padEnd(9)}  ${mb(result.totalBytes)}MB`);
    }
  }
  if (typeof options.json === "string") writeFileSync(options.json, JSON.stringify(results, null, 2), "utf8");
  process.exitCode = failed;
}

await main();
