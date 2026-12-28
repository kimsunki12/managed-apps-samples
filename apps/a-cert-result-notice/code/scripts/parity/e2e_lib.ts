// 전 구간 대조(e2e_parity.ts)와 규모 측정(e2e_scale.ts)이 같이 쓰는 도구: 엔진 불러오기, 기준 세트 읽기, 단계별 실행.
// 변환·채점 엔진은 이 저장소(src/engine/convert, src/engine/score)에 있으면 그것을, 없으면 옵션·환경변수·형제 작업 폴더에서 찾는다.
// 다른 조각의 소스를 이 저장소에 복사하지 않는다. 읽은 위치와 커밋은 결과 맨 위에 찍는다.
//
// 가정한 진입점 모양(코드에서 읽어 확인한 것):
//   convert: convertSources(files: {name, serverRelativePath, bytes}[], {criteriaVersion, batchKey?, expectedExamDate?, criteriaFallback?, coreFallback?})
//            → {inputs: Map<이름, Uint8Array>, sourceManifest, sourceManifestJson, report}   (Promise 또는 값)
//   score:   scoreInputs(inputs: Map<이름, Uint8Array>, {batchKey?, runId?, sourceManifest?}) → {fullText, fullSha256, ...}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unzipSync } from "fflate";

import {
  assembleIndex, buildChunkFiles, ChunkError, claimOf, planChunks, selectChunk, selfVerify,
  type ArtifactFile, type MetaFiles, type VerifyReport,
} from "../../src/engine/artifacts/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const BASELINE_ROOT = process.env.CONTOSO_BASELINE ?? String.raw`C:\Contoso_Contoso\이관묶음_B프라임\_baseline`;
export const FALLBACK_DIR = process.env.CONTOSO_FALLBACKS ?? String.raw`C:\Contoso_Contoso\이관묶음_B프라임\_zip8_cmp\z9\contoso-processing\scripts`;
export const CRITERIA_VERSION = "DEMO-NOT-CUSTOMER-APPROVED-v1";

export interface SourceFile { name: string; serverRelativePath: string; bytes: Uint8Array }
export interface ConvertOutput { inputs: Map<string, Uint8Array>; sourceManifestJson: string; sourceManifest: Json[]; report: Json }
export interface ScoreOutput { fullText: string; fullSha256: string }
export interface EngineOrigin { kind: "convert" | "score"; index: string; via: string; branch: string; head: string; dirty: boolean }
export interface Engines {
  convert: (files: SourceFile[], options: Json) => Promise<ConvertOutput> | ConvertOutput;
  score: (inputs: Map<string, Uint8Array>, options: Json) => ScoreOutput;
  origins: EngineOrigin[];
}

// ── 엔진 찾기 ──────────────────────────────────────────────────────────

function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function indexOf(path: string, kind: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute) && statSync(absolute).isFile()) return absolute;
  for (const relative of ["index.ts", join("src", "engine", kind, "index.ts")]) {
    const candidate = join(absolute, relative);
    if (existsSync(candidate)) return candidate;
  }
  return join(absolute, "index.ts");
}

function originOf(kind: "convert" | "score", index: string, via: string): EngineOrigin {
  const folder = dirname(index);
  return {
    kind, index, via, branch: git(folder, "rev-parse", "--abbrev-ref", "HEAD"), head: git(folder, "rev-parse", "--short", "HEAD"),
    dirty: git(folder, "status", "--porcelain", "--", ".") !== "",
  };
}

export function locateEngine(kind: "convert" | "score", given?: string): EngineOrigin {
  const tried: string[] = [];
  const take = (index: string, via: string): EngineOrigin | null => {
    tried.push(`${via}: ${index}`);
    return existsSync(index) ? originOf(kind, index, via) : null;
  };
  if (given) {
    const found = take(indexOf(given, kind), "옵션");
    if (found) return found;
  }
  const fromEnv = process.env[`CONTOSO_${kind.toUpperCase()}_ENGINE`];
  if (fromEnv) {
    const found = take(indexOf(fromEnv, kind), "환경변수");
    if (found) return found;
  }
  const own = take(join(REPO, "src", "engine", kind, "index.ts"), "이 저장소");
  if (own) return own;
  const parent = dirname(REPO);
  const siblings = readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory() && join(parent, entry.name) !== REPO)
    .map(entry => originOf(kind, join(parent, entry.name, "src", "engine", kind, "index.ts"), `형제 작업 폴더 ${entry.name}`))
    .filter(origin => existsSync(origin.index));
  for (const origin of siblings) tried.push(`${origin.via}: ${origin.index} (${origin.branch})`);
  const preferred = siblings.find(origin => origin.branch.includes(kind)) ?? siblings[0];
  if (preferred) return preferred;
  throw new Error(`${kind} 엔진을 찾지 못했습니다.\n  찾은 곳: ${tried.join("\n          ") || "(없음)"}\n  --${kind} <폴더|index.ts> 또는 환경변수 CONTOSO_${kind.toUpperCase()}_ENGINE 로 알려 주세요.`);
}

export async function loadEngines(options: { convert?: string; score?: string } = {}): Promise<Engines> {
  const convertOrigin = locateEngine("convert", options.convert);
  const scoreOrigin = locateEngine("score", options.score);
  const convertModule = await import(pathToFileURL(convertOrigin.index).href);
  const scoreModule = await import(pathToFileURL(scoreOrigin.index).href);
  const convert = convertModule.convertSources ?? convertModule.convertSourcesSync;
  if (typeof convert !== "function") throw new Error(`${convertOrigin.index} 에 convertSources 가 없습니다(가정한 모양은 이 파일 맨 위 주석).`);
  if (typeof scoreModule.scoreInputs !== "function") throw new Error(`${scoreOrigin.index} 에 scoreInputs 가 없습니다(가정한 모양은 이 파일 맨 위 주석).`);
  return { convert, score: scoreModule.scoreInputs, origins: [convertOrigin, scoreOrigin] };
}

export function describeOrigins(origins: EngineOrigin[]): string[] {
  return origins.map(origin => `  ${origin.kind === "convert" ? "변환" : "채점"} 엔진: ${origin.index}  [${origin.via} · 브랜치 ${origin.branch || "?"} · ${origin.head || "?"}${origin.dirty ? " · 커밋 안 된 변경 있음(WIP)" : ""}]`);
}

// ── 기준 세트 ──────────────────────────────────────────────────────────

export const readBytes = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
export const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));

export interface BaselineChunk { no: number; attempt: number; childRunId: string | null; diagnostics: Json[] }
export interface BaselineSet {
  key: string;
  runId: string;
  people: number;
  folder: string;
  sources: SourceFile[];
  index: Json;
  plan: Json;
  chunks: BaselineChunk[];
  sourceProblems: string[];
}

export function baselineKeys(only?: Set<string> | null): string[] {
  const tests = readJson(join(BASELINE_ROOT, "baseline_list.json")).tests as Json[];
  return tests.map(test => test.batchKey as string).filter(key => (!only || only.has(key)) && existsSync(join(BASELINE_ROOT, "results", key, "result-index.json")));
}

export function fallbackFile(name: string): SourceFile {
  const path = join(FALLBACK_DIR, name);
  return { name, serverRelativePath: `/${name}`, bytes: readBytes(path) };
}

export function convertOptions(batchKey: string): Json {
  return { criteriaVersion: CRITERIA_VERSION, batchKey, criteriaFallback: fallbackFile("criteria_fallback.xlsx"), coreFallback: fallbackFile("core_skills_fallback.xlsx") };
}

export function loadBaselineSet(key: string): BaselineSet {
  const test = (readJson(join(BASELINE_ROOT, "baseline_list.json")).tests as Json[]).find(item => item.batchKey === key);
  if (!test) throw new Error(`baseline_list.json 에 ${key} 가 없습니다.`);
  const folder = join(BASELINE_ROOT, "results", key);
  const sourceProblems: string[] = [];
  const sources: SourceFile[] = (test.sources as Json[]).map(source => {
    const bytes = readBytes(source.localFile);
    if (source.sha256 && createHash("sha256").update(bytes).digest("hex") !== source.sha256) sourceProblems.push(`${source.name}: 로컬 파일 sha256 이 baseline_list.json 과 다릅니다`);
    return { name: source.name, serverRelativePath: `${test.inputFolder}/${source.name}`, bytes };
  });
  // 실제 실행은 그 회차의 운영 규칙(contoso-rules.json)을 원본 옆에 두고 변환기에 같이 넣는다
  sources.push({ name: "contoso-rules.json", serverRelativePath: `${test.inputFolder}/contoso-rules.json`, bytes: readBytes(join(folder, "contoso-rules.json.bin")) });

  const index = readJson(join(folder, "result-index.json"));
  const chunks: BaselineChunk[] = [];
  for (const row of index.chunks as Json[]) {
    const meta = readJson(join(folder, row.meta.name));
    const diagnostics: Json[] = [];
    for (const part of (row.files as Json[]).filter(item => item.kind === "diagnostics").sort((a, b) => a.seq - b.seq)) {
      diagnostics.push(...readJson(join(folder, part.name)).diagnostics);
    }
    chunks.push({ no: row.no, attempt: row.attempt, childRunId: meta.childRunId ?? null, diagnostics });
  }
  return { key, runId: test.runId, people: test.people, folder, sources, index, plan: readJson(join(folder, "plan.json")), chunks, sourceProblems };
}

// ── 단계 실행 ──────────────────────────────────────────────────────────

export interface StepTime { stage: "변환" | "채점" | "산출물"; name: string; ms: number }
export const stamp = (): number => performance.now();

export async function runConvert(engines: Engines, sources: SourceFile[], options: Json, steps?: StepTime[]): Promise<ConvertOutput> {
  const started = stamp();
  const output = await engines.convert(sources, options);
  steps?.push({ stage: "변환", name: "convertSources", ms: stamp() - started });
  return output;
}

export function runScore(engines: Engines, inputs: Map<string, Uint8Array>, options: Json, steps?: StepTime[]): { output: ScoreOutput; full: Json } {
  const started = stamp();
  const output = engines.score(inputs, options);
  steps?.push({ stage: "채점", name: "scoreInputs", ms: stamp() - started });
  const parsed = stamp();
  const full = JSON.parse(output.fullText) as Json;
  steps?.push({ stage: "채점", name: "JSON.parse(fullText)", ms: stamp() - parsed });
  return { output, full };
}

export type Role = "plan" | "common" | "people" | "diag" | "meta" | "index";
export interface ChunkInput { diagnostics: Json[]; attempt: number; childRunId: string | null }
export interface ArtifactsRun {
  status: "ok" | "hold";
  holdDetail?: string;
  plan: Json;
  planSha256: string;
  chunkCount: number;
  files: Map<string, ArtifactFile>;
  roles: Map<string, Role>;
  chunkFiles: Map<number, ArtifactFile[]>;
  chunkErrors: { no: number; code: string; message: string }[];
  index: ArtifactFile | null;
  indexByClaims: ArtifactFile | null;
  missingChunks: number[];
  verify: VerifyReport | null;
  /** 파일이 만들어진 순서(올리는 순서) */
  order: string[];
}

export async function runArtifacts(
  full: Json,
  chunkInput: (no: number, chunk: Json) => ChunkInput,
  options: { selfVerify?: boolean; steps?: StepTime[]; onChunk?: (no: number, ms: number) => void } = {},
): Promise<ArtifactsRun> {
  const steps = options.steps;
  const timed = <T>(name: string, fn: () => T): T => {
    const started = stamp();
    const value = fn();
    steps?.push({ stage: "산출물", name, ms: stamp() - started });
    return value;
  };
  const planned = timed("planChunks", () => planChunks(full));
  const run: ArtifactsRun = {
    status: planned.status, plan: planned.plan, planSha256: planned.planSha256, chunkCount: planned.chunkCount, files: new Map(), roles: new Map(),
    chunkFiles: new Map(), chunkErrors: [], index: null, indexByClaims: null, missingChunks: [], verify: null, order: [],
  };
  if (planned.status !== "ok") {
    run.holdDetail = String(planned.parentRow && "RunError" in planned.parentRow ? planned.parentRow.RunError : "");
    return run;
  }
  const add = (file: ArtifactFile, role: Role): void => {
    run.files.set(file.name, file);
    run.roles.set(file.name, role);
    run.order.push(file.name);
  };
  for (const file of planned.files) add(file, file.name === "plan.json" ? "plan" : "common");

  const metas: MetaFiles = new Map();
  const attempts = new Map<number, number>();
  const claims = new Map<number, ReturnType<typeof claimOf>>();
  for (let no = 1; no <= planned.chunkCount; no += 1) {
    const started = stamp();
    try {
      const chunk = selectChunk(full, planned.plan, no, planned.planSha256);
      const input = chunkInput(no, chunk);
      const built = buildChunkFiles(planned.planFile.bytes, chunk, input.diagnostics, input.attempt, { childRunId: input.childRunId });
      built.files.forEach((file, at) => add(file, built.roles[at] === "people" ? "people" : built.roles[at] === "diagnostics" ? "diag" : "meta"));
      run.chunkFiles.set(no, built.files);
      metas.set(no, new Map([[input.attempt, built.metaFile.bytes]]));
      attempts.set(no, input.attempt);
      claims.set(no, claimOf(built.metaFile));
    } catch (error) {
      run.chunkErrors.push({ no, code: error instanceof ChunkError ? error.code : "UNEXPECTED", message: error instanceof Error ? error.message : String(error) });
    }
    const ms = stamp() - started;
    steps?.push({ stage: "산출물", name: `구간 ${no} buildChunkFiles`, ms });
    options.onChunk?.(no, ms);
  }
  if (run.chunkErrors.length === 0) {
    const assembled = timed("assembleIndex", () => assembleIndex(planned.planFile.bytes, metas, { rowAttempts: attempts }));
    if (assembled.status === "ok") {
      run.index = assembled.indexFile;
      add(assembled.indexFile, "index");
      const byClaims = assembleIndex(planned.planFile.bytes, metas, { rowAttempts: attempts, claims });
      if (byClaims.status === "ok") run.indexByClaims = byClaims.indexFile;
    } else {
      run.missingChunks = assembled.missingChunks;
    }
    if (options.selfVerify !== false && run.index) {
      const started = stamp();
      run.verify = await selfVerify([...run.files.values()], { final: true });
      steps?.push({ stage: "산출물", name: "selfVerify", ms: stamp() - started });
    }
  }
  return run;
}

// ── 비교 도구 ──────────────────────────────────────────────────────────

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}

export function firstDiff(a: Uint8Array, b: Uint8Array): number {
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
  return at;
}

export function showAround(bytes: Uint8Array, at: number): string {
  return Buffer.from(bytes.slice(Math.max(0, at - 25), at + 40)).toString("utf8").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
}

/** 두 JSON 글자에서 처음 다른 자리(경로). 키 순서까지 본다. 같으면 null. */
export function firstJsonPath(a: string, b: string): string | null {
  const walk = (x: unknown, y: unknown, path: string): string | null => {
    if (Array.isArray(x) && Array.isArray(y)) {
      for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
        if (i >= x.length || i >= y.length) return `${path}[${i}] (길이 ${x.length} ≠ ${y.length})`;
        const found = walk(x[i], y[i], `${path}[${i}]`);
        if (found) return found;
      }
      return null;
    }
    if (x !== null && y !== null && typeof x === "object" && typeof y === "object" && !Array.isArray(x) && !Array.isArray(y)) {
      const kx = Object.keys(x as object);
      const ky = Object.keys(y as object);
      for (let i = 0; i < Math.max(kx.length, ky.length); i += 1) {
        if (kx[i] !== ky[i]) return `${path}.{키 ${i}번째: ${kx[i] ?? "(없음)"} ≠ ${ky[i] ?? "(없음)"}}`;
        const found = walk((x as Json)[kx[i]], (y as Json)[ky[i]], `${path}.${kx[i]}`);
        if (found) return found;
      }
      return null;
    }
    return Object.is(x, y) ? null : `${path}: ${JSON.stringify(x)} ≠ ${JSON.stringify(y)}`;
  };
  try {
    return walk(JSON.parse(a), JSON.parse(b), "$");
  } catch {
    return null;
  }
}

/** xlsx·docx(zip)가 다를 때 처음 다른 안쪽 항목과 그 안의 오프셋. */
export function firstZipDiff(a: Uint8Array, b: Uint8Array): string | null {
  try {
    const x = unzipSync(a);
    const y = unzipSync(b);
    const names = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort();
    for (const name of names) {
      if (!(name in x)) return `${name}: TS 에 없음`;
      if (!(name in y)) return `${name}: 기준에 없음`;
      if (!sameBytes(x[name], y[name])) return `${name}: 오프셋 ${firstDiff(x[name], y[name])}…${showAround(x[name], firstDiff(x[name], y[name]))} ≠ ${showAround(y[name], firstDiff(x[name], y[name]))}`;
    }
    return "zip 안쪽 내용은 같고 바깥(압축·순서·시각)만 다름";
  } catch {
    return null;
  }
}

export function ms(value: number): string {
  return value >= 10_000 ? `${(value / 1000).toFixed(1)}초` : value >= 1000 ? `${(value / 1000).toFixed(2)}초` : `${value.toFixed(0)}ms`;
}
