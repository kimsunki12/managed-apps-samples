// 파이프라인 시험용 가짜들: 계산 엔진·메모리 저장소·메모리 RunLedger·에이전트·타이머. SharePoint·네트워크를 쓰지 않는다.
// (타입 제거 방식으로 실행되므로 매개변수 속성·enum은 쓰지 않는다.)
import { createHash } from "node:crypto";
import { chunkMetaName, commonFileName, indexPartName } from "../../src/data/resultIndex.ts";
import type {
  AssembledIndex, BuiltChunk, ChunkRecord, ComputeEngine, ConvertRequest, DiagnosisCheck, DiagSource, FlaggedPerson, LedgerPort, LogSeverity,
  ManifestFile, Obj, PlanOutput, ProducedFile, ResumableRun, RunHandle, StoreListEntry, StorePort, StorePutOptions,
} from "../../src/pipeline/ports.ts";
import { DiagnosisError, type AgentCaller } from "../../src/pipeline/diagnosis.ts";

export const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const asyncSha = async (bytes: Uint8Array): Promise<string> => sha(bytes);
const enc = new TextEncoder();
const dec = new TextDecoder();
export const jsonBytes = (value: unknown): Uint8Array => enc.encode(JSON.stringify(value));
export const readJson = (bytes: Uint8Array): any => JSON.parse(dec.decode(bytes));
const produced = (name: string, value: unknown): ProducedFile => {
  const bytes = jsonBytes(value);
  return { name, bytes, sha256: sha(bytes), size: bytes.byteLength };
};

export function codedError(code: string, message = code): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

// ───────────── 계산 엔진 ─────────────

export interface FakeEngineOptions {
  people?: number;
  /** 진단 summary에 이 글이 들어 있으면 문장 점검에 걸린다 */
  flagWord?: string;
  /** 검수 대상 합이 이 값을 넘으면 Step 5 보류 */
  reviewLimit?: number;
  /** 계획 단계에서 바로 보류(RunError 글). 파일은 하나도 저장하지 않는다 */
  planHold?: string;
}

const FAKE_SKILLS = ["스킬A", "스킬B"];
/** 가짜 응시자: 규약 요청이 읽는 필드만 갖는다. track에 식별 키를 넣어 가짜 에이전트가 사람을 알아보게 한다(실제 요청에는 식별 정보가 없다) */
const fakeCandidate = (id: string): Obj => ({
  id, track: id, finalGrade: "Basic", nextGradeName: "Advanced", targetGrade: "Advanced", targetAchieved: false, yearlyTrend: [],
  skills: FAKE_SKILLS.map((title, offset) => ({ title, level: offset === 0 ? "강점" : "보완", rate: offset === 0 ? 0.9 : 0.4, max: 10, earned: offset === 0 ? 9 : 4, correctCount: offset === 0 ? 9 : 4, totalCount: 10 })),
});
const fakeEvidence = (id: string): Obj[] => FAKE_SKILLS.map(skill => ({
  employeeId: id, skill, questions: [{ questionKey: `Q-${id}-${skill}`, title: `${skill} 문항`, explanation: "해설", correct: skill === FAKE_SKILLS[0] }],
}));

export const fakeDiagSource = (ids: readonly string[]): DiagSource => ({
  candidates: ids.map(fakeCandidate), diagnosticEvidence: ids.flatMap(fakeEvidence), skillDefinitions: {},
});

export function createFakeEngine(options: FakeEngineOptions = {}) {
  const total = options.people ?? 25;
  const flagWord = options.flagWord ?? "미흡";
  const reviewLimit = options.reviewLimit ?? 100;
  const ids = Array.from({ length: total }, (_, index) => `P${String(index + 1).padStart(4, "0")}`);
  const chunkSpans = Array.from({ length: Math.ceil(total / 10) }, (_, index) => ({ no: index + 1, first: index * 10 + 1, last: Math.min(total, index * 10 + 10) }));
  const calls = { compute: 0, built: [] as { no: number; attempt: number }[], computeRequests: [] as ConvertRequest[] };
  let context = { runId: "", batchKey: "", inputHash: "" };

  const flaggedOf = (diagnostics: Obj[]) => diagnostics.filter(item => typeof item?.summary === "string" && item.summary.includes(flagWord));
  const flagsOf = (diagnostics: Obj[]): FlaggedPerson[] =>
    flaggedOf(diagnostics).map(item => ({ employeeId: item.employeeId, flags: [{ field: "summary", code: "FORBIDDEN_WORD", message: `금지 표현 '${flagWord}'` }] }));

  const engine: ComputeEngine = {
    compute(request) {
      calls.compute += 1;
      calls.computeRequests.push(request);
      context = { runId: request.runId, batchKey: request.batchKey, inputHash: request.inputHash };
      return { ids, sources: request.sources.map(source => source.name) };
    },
    plan() {
      const planFile = produced("plan.json", { schemaVersion: "contoso-chunk-plan-v1", chunks: chunkSpans });
      const commonFiles = [produced(commonFileName(1), { schemaVersion: "contoso-chunk-common-v1", headcount: total })];
      return { plan: { chunks: chunkSpans }, planFile, commonFiles, chunkNos: chunkSpans.map(span => span.no), ...(options.planHold ? { hold: options.planHold, commonFiles: [] } : {}) } as PlanOutput;
    },
    chunkInput(_plan, _normalized, chunkNo) {
      const span = chunkSpans[chunkNo - 1];
      return { no: chunkNo, first: span.first, last: span.last, ids: ids.slice(span.first - 1, span.last) };
    },
    employeeIds: (input: any) => [...input.ids],
    diagnosisSource: (input: any): DiagSource => fakeDiagSource(input.ids),
    textFlags: (_input, diagnostics) => flagsOf(diagnostics),
    checkDiagnostics(_plan, _input, diagnostics): DiagnosisCheck {
      for (const item of diagnostics) {
        if (!item || typeof item.summary !== "string" || !item.summary) return { ok: false, code: "INVALID_DIAGNOSIS", detail: `${item?.employeeId ?? "?"}: summary 문장이 없습니다.` };
      }
      return { ok: true, flagged: flagsOf(diagnostics) };
    },
    buildChunk(_plan, input: any, diagnostics, attempt): BuiltChunk {
      calls.built.push({ no: input.no, attempt });
      const reviewTargets = flaggedOf(diagnostics).map(item => item.employeeId as string);
      const people = produced(indexPartName(input.no, attempt, "people", 1), { chunkNo: input.no, attempt, ids: input.ids });
      const diag = produced(indexPartName(input.no, attempt, "diagnostics", 1), { chunkNo: input.no, attempt, diagnostics });
      const parts = [
        { ...people, kind: "people", seq: 1, items: input.ids.length },
        { ...diag, kind: "diagnostics", seq: 1, items: input.ids.length },
      ];
      const meta = produced(chunkMetaName(input.no, attempt), {
        schemaVersion: "contoso-chunk-meta-v1", runId: context.runId, batchKey: context.batchKey, chunkNo: input.no, attempt,
        first: input.first, last: input.last, reviewTargetCount: reviewTargets.length,
        files: parts.map(part => ({ name: part.name, bytes: part.size, sha256: part.sha256, kind: part.kind, seq: part.seq, items: part.items })),
      });
      return { chunkNo: input.no, attempt, files: [people, diag], meta, reviewTargets };
    },
    assemble(planOutput, chunks: ChunkRecord[]): AssembledIndex {
      let reviewTotal = 0;
      let totalBytes = planOutput.planFile.size;
      const indexChunks = chunks.map(record => {
        const meta = readJson(record.meta.bytes);
        const span = chunkSpans[record.chunkNo - 1];
        reviewTotal += meta.reviewTargetCount;
        for (const file of [record.meta, ...record.files]) totalBytes += file.size;
        return {
          no: record.chunkNo, attempt: record.attempt, first: span.first, last: span.last, candidateCount: span.last - span.first + 1,
          reviewTargetCount: meta.reviewTargetCount, reviewLimitCount: meta.reviewTargetCount,
          meta: { name: record.meta.name, bytes: record.meta.size, sha256: record.meta.sha256 },
          files: meta.files.map((file: any) => ({ name: file.name, bytes: file.bytes, sha256: file.sha256, kind: file.kind, seq: file.seq, items: file.items })),
        };
      });
      for (const file of planOutput.commonFiles) totalBytes += file.size;
      const index = {
        schemaVersion: "contoso-result-index-v2", runId: context.runId, batchKey: context.batchKey, inputHash: context.inputHash,
        planSha256: planOutput.planFile.sha256, criteriaVersion: "test-criteria", headcount: total, chunkCount: chunkSpans.length,
        common: { files: planOutput.commonFiles.map(file => ({ name: file.name, bytes: file.size, sha256: file.sha256 })) },
        chunks: indexChunks,
        summary: { candidateCount: total, reviewTargetCount: reviewTotal, reviewLimitCount: reviewTotal, totalBytes },
      };
      const step = reviewTotal > reviewLimit ? 5 : 3;
      return {
        indexFile: produced("result-index.json", index), index, step, resultCount: total,
        runError: step === 5 ? `[REVIEW_LIMIT_EXCEEDED] 검수 대상 ${reviewTotal}명이 상한 ${reviewLimit}명을 넘었습니다.` : "",
      };
    },
  };
  return { engine, calls, ids };
}

// ───────────── 메모리 저장소 ─────────────

export interface PutRecord { path: string; atomic: boolean; overwrite: boolean; reused: boolean; order: number }

export function createFakeStore() {
  const files = new Map<string, Uint8Array>();
  const puts: PutRecord[] = [];
  const hooks: { beforePut?: (path: string, nth: number) => void | Promise<void>; beforeGet?: (path: string) => void | Promise<void> } = {};
  let order = 0;
  const store: StorePort = {
    async ensureFolder() { /* 폴더는 경로로만 있다 */ },
    async putFile(path, bytes, options: StorePutOptions = {}) {
      if (options.signal?.aborted) throw codedError("ABORTED");
      if (hooks.beforePut) await hooks.beforePut(path, puts.length + 1);
      if (options.signal?.aborted) throw codedError("ABORTED");
      const current = files.get(path);
      const same = current !== undefined && sha(current) === sha(bytes);
      if (current && !same && !options.overwrite) throw codedError("EXISTS", `${path} 이미 있음`);
      if (!same) files.set(path, bytes.slice());
      puts.push({ path, atomic: !!options.atomic, overwrite: !!options.overwrite, reused: same, order: (order += 1) });
      return { size: bytes.byteLength, sha256: sha(bytes), attempts: 1, replaced: !!current && !same, reused: same };
    },
    async getFile(path, expect) {
      if (hooks.beforeGet) await hooks.beforeGet(path);
      const bytes = files.get(path);
      if (!bytes) throw codedError("NOT_FOUND", `${path} 없음`);
      if ((expect?.size !== undefined && expect.size !== bytes.byteLength) || (expect?.sha256 !== undefined && expect.sha256 !== sha(bytes))) throw codedError("VERIFY_MISMATCH", `${path} 내용이 다름`);
      return bytes.slice();
    },
    async list(path) {
      const prefix = `${path}/`;
      const entries: StoreListEntry[] = [];
      for (const [name, bytes] of files) {
        if (!name.startsWith(prefix) || name.slice(prefix.length).includes("/")) continue;
        entries.push({ path: name, name: name.slice(prefix.length), isFolder: false, size: bytes.byteLength });
      }
      return entries;
    },
    async exists(path) { return files.has(path); },
  };
  return { store, files, puts, hooks };
}

// ───────────── 메모리 RunLedger(두 탭이 상태를 공유할 수 있다) ─────────────

export interface FakeRun {
  runId: string; batchKey: string; status: string; step: number; manifest: ManifestFile[]; inputHash: string;
  lockOwner: string | null; publishPending: boolean; error: string; logs: { stage: number; severity: string; code: string; detail: string }[];
  resultCount?: number; chunkCount?: number;
}
export interface FakeLedgerState { runs: Map<string, FakeRun>; counter: number }
export const createLedgerState = (): FakeLedgerState => ({ runs: new Map(), counter: 0 });

const ACTIVE = new Set(["Uploaded", "Running"]);

export function createFakeLedger(state: FakeLedgerState, owner = "tab-A", hooks: { heartbeat?: () => void; complete?: () => void } = {}) {
  const calls: string[] = [];
  const active = (batchKey: string) => [...state.runs.values()].find(run => run.batchKey === batchKey && (ACTIVE.has(run.status) || run.publishPending));
  const need = (runId: string): FakeRun => {
    const run = state.runs.get(runId);
    if (!run) throw codedError("RUN_NOT_FOUND");
    return run;
  };
  const own = (runId: string): FakeRun => {
    const run = need(runId);
    if (!ACTIVE.has(run.status)) throw codedError("RUN_NOT_ACTIVE", "Run이 이미 끝났습니다.");
    if (run.lockOwner !== owner) throw codedError("RUN_LOCK_LOST", "잠금을 잃었습니다.");
    return run;
  };
  const ledger: LedgerPort = {
    async claimBatch(batchKey): Promise<RunHandle> {
      calls.push("claimBatch");
      const blocking = active(batchKey);
      if (blocking) throw Object.assign(codedError("RUN_LOCKED", "진행 중인 실행이 있습니다."), { blockingRunId: blocking.runId });
      state.counter += 1;
      const runId = `run-${state.counter}`;
      state.runs.set(runId, { runId, batchKey, status: "Uploaded", step: 0, manifest: [], inputHash: "", lockOwner: owner, publishPending: false, error: "", logs: [] });
      return { runId, batchKey, owner };
    },
    async findResumable(batchKey): Promise<ResumableRun | null> {
      const run = active(batchKey);
      if (!run) return null;
      return {
        runId: run.runId, batchKey, status: run.status as ResumableRun["status"], step: run.step, manifest: run.manifest, inputHash: run.inputHash || undefined,
        lock: run.lockOwner === owner ? "mine" : run.lockOwner ? "other-live" : "free", publishPending: run.publishPending,
      };
    },
    async resume(runId) {
      calls.push("resume");
      const run = need(runId);
      if (run.lockOwner && run.lockOwner !== owner) throw Object.assign(codedError("RUN_LOCKED"), { blockingRunId: runId });
      run.lockOwner = owner;
      return { runId, batchKey: run.batchKey, owner };
    },
    async heartbeat(runId) { calls.push("heartbeat"); hooks.heartbeat?.(); own(runId); },
    async recordManifest(runId, files) {
      calls.push("recordManifest");
      const run = own(runId);
      run.manifest = files.map(file => ({ ...file }));
      run.inputHash = sha(enc.encode(JSON.stringify(files)));
      return { inputHash: run.inputHash };
    },
    async setStep(runId, step, status) {
      calls.push(`setStep:${step}`);
      const run = own(runId);
      run.step = Math.max(run.step, step);
      if (status) run.status = status;
    },
    async log(runId, stage, severity: LogSeverity, code, detail, options) {
      calls.push(`log:${code}`);
      const run = own(runId);
      if (!code || !detail) throw codedError("INVALID_ARGUMENT");
      if (options?.unique && run.logs.some(item => item.code === code)) return;
      run.logs.push({ stage, severity, code, detail });
    },
    async recordFailure(runId, code, detail) {
      calls.push(`recordFailure:${code}`);
      const run = own(runId);
      run.status = "Failed";
      run.error = `[${code}] ${detail}`;
      run.lockOwner = null;
      run.logs.push({ stage: run.step, severity: "Error", code, detail });
    },
    async complete(runId, input) {
      calls.push("complete");
      hooks.complete?.();
      const run = need(runId);
      if (!run.publishPending) own(runId);
      run.status = "AwaitingReview";
      run.step = 4;
      run.publishPending = false;
      run.lockOwner = null;
      run.resultCount = input.resultCount;
      run.chunkCount = input.chunkCount;
    },
    async cancel(runId) {
      calls.push("cancel");
      const run = need(runId);
      run.status = "Cancelled";
      run.lockOwner = null;
      return { runId, batchStatus: "Cancelled" };
    },
    async release(batchKey) {
      calls.push("release");
      const run = active(batchKey);
      if (run && run.lockOwner === owner) run.lockOwner = null;
    },
  };
  return { ledger, calls };
}

// ───────────── 에이전트 ─────────────

export interface AgentCall {
  prompt: string;
  /** 규약 요청(한 줄 JSON을 읽은 값) */
  request: any;
  index: number;
  /** 요청 사람들의 employeeId(가짜 응시자는 track에 id를 담는다) */
  ids: string[];
  /** 문장 점검에 걸려 다시 묻는 요청이면 true */
  retry: boolean;
}
export interface FakeAgentOptions {
  /** 호출 번호(1부터)와 요청을 보고 답 글을 정한다. 던지면 호출 실패. 기본: 모두에게 정상 진단 */
  respond?: (call: AgentCall) => string | Promise<string>;
  summaryFor?: (employeeId: string, call: AgentCall) => string;
}

const defaultSummary = (id: string): string => `${id}의 성장 방향을 제안합니다.`;

/** 규약 요청(people[].ref·skills[].s)에 맞는 정상 답 */
export const goodAnswer = (request: any, summaryFor: (id: string) => string = defaultSummary): string =>
  JSON.stringify({
    diagnostics: request.people.map((person: any) => ({
      ref: person.ref,
      summary: summaryFor(person.track),
      strengths: ["강점 하나", "강점 둘"],
      weaknesses: ["보완 하나", "보완 둘"],
      skills: person.skills.map((skill: any) => ({ s: skill.s, comment: `${skill.title} 코멘트` })),
    })),
  });

export function createFakeAgent(options: FakeAgentOptions = {}) {
  const calls: AgentCall[] = [];
  const caller: AgentCaller = async (prompt, signal) => {
    const request = JSON.parse(prompt);
    const call: AgentCall = { prompt, request, index: calls.length + 1, ids: request.people.map((person: any) => person.track), retry: !!request.retry };
    calls.push(call);
    if (signal?.aborted) throw new DiagnosisError("aborted", "aborted");
    return options.respond ? options.respond(call) : goodAnswer(request, id => options.summaryFor?.(id, call) ?? defaultSummary(id));
  };
  return { caller, calls };
}

// ───────────── 타이머 ─────────────

export function createFakeTimers() {
  const callbacks = new Set<() => void>();
  return {
    timers: { every(callback: () => void) { callbacks.add(callback); return () => { callbacks.delete(callback); }; } },
    tick: () => { for (const callback of [...callbacks]) callback(); },
    count: () => callbacks.size,
  };
}

export const RULES = enc.encode(JSON.stringify({ rules: "pinned" }));
export const sourceInput = (name: string, text: string) => {
  const bytes = enc.encode(text);
  return { name, path: `/sites/x/CONTOSO/원천/2099-1/PM/${name}`, size: bytes.byteLength, sha256: sha(bytes), bytes };
};
