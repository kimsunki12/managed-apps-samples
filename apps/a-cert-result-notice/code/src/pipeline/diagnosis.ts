// 진단 에이전트 호출 클라이언트. 입출력 규칙의 정본은 docs/진단_호출_규약.md(⑥)와 diagContract.ts(요청 만들기·응답 읽기·조립)이고,
// 여기서는 그 규약에 맞춰 부르는 길(J53: InvokeAgent → 3초 간격 GetConversationStatus)과 호출 한도·재시도·동시 호출 수를 맡는다.
// 원칙: 진단을 비워서 통과시키지 않는다. 한도를 다 쓰면 DiagnosisExhaustedError로 멈추고, 문장 점검에 걸린 사람만 검수 대상으로 남긴다.
import { AGENT_POLL_MS, type AgentStatus, type AgentTransport } from "../data/chatAgent.ts";
import {
  assemble, buildRequest, buildRetryRequest, ContractError, defaultRefs, parseResponse, retryProblems, toText,
  type DiagSource, type FlaggedPerson, type Obj, type Refs,
} from "./diagContract.ts";
import type { DiagnosisCheck } from "./ports.ts";

/** 한 번 호출에 담는 사람 수(저장 구간은 그대로 10명). 10명 호출은 180초를 넘을 수 있어 5명으로 시작하고 CDX 시험에서 확정한다 */
export const DIAG_CALL_SIZE = 5;
/** 실행 전체에서 동시에 진행하는 진단 호출 수 */
export const DIAG_CONCURRENCY = 3;
/** 진단 호출 한 번이 답할 때까지 기다리는 시간(채팅의 AGENT_TIMEOUT_MS와 따로 둔다) */
export const DIAG_TIMEOUT_MS = 180_000;
/** 호출이 깨지거나 응답 모양이 틀린 경우(하드 실패) 같은 요청을 다시 보내는 한도 */
export const MAX_HARD_ATTEMPTS = 3;
/** 문장 점검에 걸린 사람만 다시 쓰게 하는 횟수 */
export const MAX_SOFT_ROUNDS = 2;
/** 한 호출 단위의 총 호출 한도(하드 3 + 소프트 2 가운데 먼저 닿는 쪽) */
export const MAX_UNIT_CALLS = 5;
/** 429류 응답에서 기다렸다 같은 호출을 다시 보내는 간격(시도 횟수에 넣지 않고 3번까지만) */
export const THROTTLE_WAITS_MS: readonly number[] = [10_000, 20_000, 40_000];
/** 상태 조회가 연달아 이만큼 실패하면 그 호출을 접는다(chatAgent.ts와 같은 값) */
export const MAX_STATUS_FAILURES = 5;

export type DiagnosisFailureKind = "unavailable" | "timeout" | "agent-failed" | "throttled" | "unparseable" | "invalid" | "aborted";
/** 연결·에이전트 쪽 문제라 시간이 지나거나 고치면 이어갈 수 있는 실패. 나머지(답 내용 문제)는 같은 요청을 다시 보낸 뒤에도 못 고치면 조각 실패다 */
const INFRASTRUCTURE: ReadonlySet<DiagnosisFailureKind> = new Set(["unavailable", "timeout", "agent-failed", "throttled"]);

export class DiagnosisError extends Error {
  readonly kind: DiagnosisFailureKind;
  constructor(kind: DiagnosisFailureKind, message: string) {
    super(message);
    this.name = "DiagnosisError";
    this.kind = kind;
  }
}

/**
 * 호출 한도를 다 썼다. 마지막 실패가 연결·에이전트 쪽이면 retryable(러너가 Run을 일시 중단하고 이어하기를 열어 둔다, 코드 APP_DIAGNOSIS_UNAVAILABLE),
 * 답 내용 쪽이면 조각 실패(DIAG_CHUNK_FAILED)다. 어느 쪽이든 진단을 비워 통과시키지 않는다.
 */
export class DiagnosisExhaustedError extends Error {
  readonly kind: DiagnosisFailureKind;
  readonly attempts: number;
  readonly retryable: boolean;
  readonly code: "APP_DIAGNOSIS_UNAVAILABLE" | "DIAG_CHUNK_FAILED";
  constructor(kind: DiagnosisFailureKind, attempts: number, detail: string) {
    super(detail);
    this.name = "DiagnosisExhaustedError";
    this.kind = kind;
    this.attempts = attempts;
    this.retryable = INFRASTRUCTURE.has(kind);
    this.code = this.retryable ? "APP_DIAGNOSIS_UNAVAILABLE" : "DIAG_CHUNK_FAILED";
  }
}

const brief = (error: unknown, n = 200): string => (error instanceof Error ? error.message : String(error)).slice(0, n);
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const NOT_AVAILABLE = /\b(404|403|401)\b|not.?found|forbidden|unauthori[sz]ed|does not exist|no such|invalid.*agent|agent.*invalid/i;
const THROTTLED = /\b429\b|too many requests|throttl|rate.?limit/i;
const aborted = (): DiagnosisError => new DiagnosisError("aborted", "처리가 멈춰 진단 요청을 접었습니다.");

// ───────────── 에이전트 호출(J53) ─────────────

export interface AgentCallerOptions {
  transport: AgentTransport;
  /** 진단 전용으로 바꾼 에이전트의 스키마 이름(라이브 변경 항목) */
  agentId: string;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** 글(요청 JSON 한 줄)을 보내고 Completed가 될 때까지 기다려 답 글을 돌려준다 */
export type AgentCaller = (prompt: string, signal?: AbortSignal) => Promise<string>;

export function createAgentCaller(options: AgentCallerOptions): AgentCaller {
  const { transport, agentId } = options;
  const pollMs = options.pollMs ?? AGENT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? DIAG_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  return async (prompt, signal) => {
    if (signal?.aborted) throw new DiagnosisError("aborted", "처리가 멈춰 에이전트를 부르지 않았습니다.");
    const started = now();
    let conversationId = "";
    try {
      conversationId = (await transport.start({ agentId, prompt })).conversationId;
    } catch (error) {
      const message = brief(error, 400);
      if (THROTTLED.test(message)) throw new DiagnosisError("throttled", `에이전트 호출이 몰려 거절됐습니다: ${brief(error)}`);
      throw new DiagnosisError("unavailable", `에이전트를 시작하지 못했습니다: ${brief(error)}`);
    }
    if (!conversationId) throw new DiagnosisError("unavailable", "에이전트 대화 번호를 받지 못했습니다.");
    let failures = 0;
    let seenStatus = false;
    for (;;) {
      await sleep(pollMs);
      if (signal?.aborted) throw new DiagnosisError("aborted", "처리가 멈춰 에이전트 답을 기다리지 않습니다.");
      let state: AgentStatus | undefined;
      try {
        state = await transport.status(conversationId);
        failures = 0;
        seenStatus = true;
      } catch (error) {
        const message = brief(error, 400);
        if (!seenStatus && NOT_AVAILABLE.test(message)) throw new DiagnosisError("unavailable", `에이전트를 부르지 못했습니다: ${brief(error)}`);
        if (THROTTLED.test(message)) throw new DiagnosisError("throttled", `에이전트 상태 조회가 몰려 거절됐습니다: ${brief(error)}`);
        if (++failures >= MAX_STATUS_FAILURES) throw new DiagnosisError("agent-failed", `에이전트 상태 확인 실패: ${brief(error)}`);
      }
      const status = String(state?.status ?? "").toLowerCase();
      if (/fail|error|cancel/.test(status)) throw new DiagnosisError("agent-failed", `에이전트 실패: ${state?.status}`);
      if (status === "completed") {
        const text = String(state?.result ?? "").trim();
        if (!text) throw new DiagnosisError("unparseable", "에이전트 답이 비어 있습니다.");
        return text;
      }
      const waited = now() - started;
      if (waited >= timeoutMs) throw new DiagnosisError("timeout", `에이전트가 ${Math.round(timeoutMs / 1000)}초 안에 답하지 않았습니다.`);
    }
  };
}

// ───────────── 동시 호출 수(실행 전체) ─────────────

export interface ThrottleInfo { waitMs: number; limit: number }

export interface DiagnosisGate {
  /**
   * 호출 하나를 동시 호출 한도 안에서 실행한다. 429류(DiagnosisError throttled)면 자리를 놓고 10→20→40초 기다렸다 같은 호출을 다시 보낸다
   * (시도 횟수에 넣지 않고 3번까지만, 그때마다 동시 호출 한도를 절반으로 줄이며 그 실행 동안 되돌리지 않는다). 3번 넘게 거절되면 그 오류를 그대로 던진다.
   */
  run<T>(work: () => Promise<T>, signal?: AbortSignal, onThrottle?: (info: ThrottleInfo) => void): Promise<T>;
  limit(): number;
}

export interface DiagnosisGateOptions {
  limit?: number;
  waitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

export function createDiagnosisGate(options: DiagnosisGateOptions = {}): DiagnosisGate {
  let limit = Math.max(1, options.limit ?? DIAG_CONCURRENCY);
  const waits = options.waitsMs ?? THROTTLE_WAITS_MS;
  const sleep = options.sleep ?? defaultSleep;
  let active = 0;
  interface Waiter { grant: () => void }
  const queue: Waiter[] = [];
  const drain = () => {
    while (queue.length > 0 && active < limit) {
      const waiter = queue.shift() as Waiter;
      active += 1;
      waiter.grant();
    }
  };
  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(aborted());
    if (active < limit && queue.length === 0) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const at = queue.indexOf(waiter);
        if (at >= 0) queue.splice(at, 1);
        reject(aborted());
      };
      const waiter: Waiter = { grant: () => { signal?.removeEventListener("abort", onAbort); resolve(); } };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
    });
  };
  const release = () => {
    active -= 1;
    drain();
  };
  return {
    limit: () => limit,
    async run(work, signal, onThrottle) {
      for (let attempt = 0; ; attempt += 1) {
        await acquire(signal);
        const seen = limit;
        try {
          return await work();
        } catch (error) {
          if (!(error instanceof DiagnosisError && error.kind === "throttled") || attempt >= waits.length) throw error;
          // 같은 한도에서 시작한 호출들이 한꺼번에 거절돼도 한 번만 줄인다
          if (limit === seen) limit = Math.max(1, Math.floor(limit / 2));
        } finally {
          release();
        }
        const waitMs = waits[attempt];
        onThrottle?.({ waitMs, limit });
        await sleep(waitMs);
        if (signal?.aborted) throw aborted();
      }
    },
  };
}

// ───────────── 구간 하나의 진단 얻기 ─────────────

export interface DiagnosisContext {
  chunkNo: number;
  /** 구간 사람 키 전체(저장 순서) */
  employeeIds: readonly string[];
  /** 요청·조립에 쓰는 정규화 값(원본 재변환 없이 이어받을 수 없다: 저장 people 파일에는 해설·정답·스킬 정의가 없다) */
  source: DiagSource;
  /** 일부 사람의 문장 점검(구조 검사 아님). 걸린 사람과 사유만 돌려준다 */
  textFlags: (diagnostics: Obj[]) => FlaggedPerson[];
  /** 구간 전체의 구조 검사 + 문장 점검. 구조 오류는 에이전트 탓이 아니라 앱 버그이므로 다시 부르지 않는다 */
  check: (diagnostics: Obj[]) => DiagnosisCheck;
}

export interface ObtainOptions {
  caller: AgentCaller;
  /** 실행 전체가 함께 쓰는 동시 호출 문. 없으면 이 구간만의 문을 만든다 */
  gate?: DiagnosisGate;
  callSize?: number;
  signal?: AbortSignal;
  /** 호출 사이 소식(진행 표시·로그용) */
  onEvent?: (event: DiagnosisEvent) => void;
}

export type DiagnosisEvent =
  | { type: "call"; unit: number; attempt: number; people: number; retry: boolean }
  | { type: "retry"; unit: number; kind: DiagnosisFailureKind; attempt: number; detail: string }
  | { type: "reask"; unit: number; round: number; employeeIds: string[] }
  | { type: "throttled"; unit: number; waitMs: number; limit: number };

export interface ObtainedDiagnostics {
  /** 입력 순서대로 사람마다 한 건(저장 diag 모양) */
  diagnostics: Obj[];
  /** 문장 점검이 끝내 통과하지 못해 검수 대상으로 둘 사람 */
  stillFlagged: string[];
  /** 에이전트를 부른 횟수(429 대기 뒤 다시 보낸 것은 세지 않는다) */
  calls: number;
}

interface UnitResult { diagnostics: Obj[]; flagged: FlaggedPerson[]; calls: number }

function failureOf(error: unknown): { kind: DiagnosisFailureKind; detail: string } {
  if (error instanceof DiagnosisError) return { kind: error.kind, detail: error.message };
  if (error instanceof ContractError) return { kind: error.code === "RESPONSE_NOT_JSON" ? "unparseable" : "invalid", detail: error.message };
  throw error;
}

const mergeById = (current: readonly Obj[], part: readonly Obj[]): Obj[] => {
  const byId = new Map(part.map(item => [item.employeeId as string, item]));
  return current.map(item => byId.get(item.employeeId as string) ?? item);
};

/** 호출 단위(최대 DIAG_CALL_SIZE명): 같은 요청 다시 보내기(하드 ≤3) + 걸린 사람만 다시 쓰기(소프트 ≤2), 총 ≤5번 */
async function diagnoseUnit(
  context: DiagnosisContext, options: ObtainOptions, gate: DiagnosisGate, unit: number, unitIds: readonly string[], signal: AbortSignal,
): Promise<UnitResult> {
  const { source, chunkNo } = context;
  const refs: Refs = defaultRefs(unitIds);
  const emit = options.onEvent ?? (() => undefined);
  let current: Obj[] | null = null;
  let flagged: FlaggedPerson[] = [];
  let calls = 0;
  let hard = 0;
  let soft = 0;
  while (calls < MAX_UNIT_CALLS) {
    if (signal.aborted) throw aborted();
    calls += 1;
    const built = current === null
      ? buildRequest(source, unitIds, chunkNo, calls, refs)
      : (buildRetryRequest(source, refs, current, flagged, chunkNo, calls) as NonNullable<ReturnType<typeof buildRetryRequest>>);
    emit({ type: "call", unit, attempt: calls, people: built.refs.size, retry: current !== null });
    try {
      const text = await gate.run(() => options.caller(toText(built.request), signal), signal, info => emit({ type: "throttled", unit, ...info }));
      const part = assemble(built.refs, parseResponse(text), source);
      current = current === null ? part : mergeById(current, part);
      flagged = context.textFlags(current);
      // 검수에서 사람이 볼 코드만 남았으면 다시 쓰게 하지 않는다(retryProblems가 그 코드를 뺀다)
      const retrying = retryProblems(refs, flagged);
      if (retrying.length === 0 || soft >= MAX_SOFT_ROUNDS) break;
      soft += 1;
      emit({ type: "reask", unit, round: soft, employeeIds: [...new Set(retrying.map(problem => refs.get(problem.ref) as string))] });
    } catch (error) {
      const failure = failureOf(error);
      if (failure.kind === "aborted") throw error;
      hard += 1;
      emit({ type: "retry", unit, kind: failure.kind, attempt: calls, detail: failure.detail });
      // 에이전트를 아예 못 부르는 설정 문제(404 등)는 다시 보내도 소용없다
      if (failure.kind === "unavailable" || hard >= MAX_HARD_ATTEMPTS) {
        // 문장 점검 때문에 다시 쓰게 하던 중이면 이미 받은 진단은 버리지 않는다. 걸린 사람은 그대로 검수 대상으로 남는다
        if (current !== null) break;
        throw new DiagnosisExhaustedError(failure.kind, calls, `진단 요청 ${calls}번이 모두 실패했습니다(${failure.kind}): ${failure.detail}`);
      }
    }
  }
  return { diagnostics: current as Obj[], flagged, calls };
}

/** 구간의 진단을 얻는다. 사람 목록을 DIAG_CALL_SIZE명씩 나눠 동시에(실행 전체 한도 안에서) 부르고 입력 순서대로 합친다 */
export async function obtainDiagnostics(context: DiagnosisContext, options: ObtainOptions): Promise<ObtainedDiagnostics> {
  const size = Math.max(1, options.callSize ?? DIAG_CALL_SIZE);
  const gate = options.gate ?? createDiagnosisGate();
  const units: string[][] = [];
  for (let start = 0; start < context.employeeIds.length; start += size) units.push(context.employeeIds.slice(start, start + size));
  const controller = new AbortController();
  const forward = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", forward, { once: true });
  try {
    const results = await Promise.all(units.map((ids, offset) =>
      diagnoseUnit(context, options, gate, offset + 1, ids, controller.signal).catch(error => {
        // 한 단위가 끝내 실패하면 나머지 호출은 더 보내지 않는다
        controller.abort();
        throw error;
      })));
    const diagnostics = results.flatMap(result => result.diagnostics);
    const calls = results.reduce((sum, result) => sum + result.calls, 0);
    const check = context.check(diagnostics);
    if (!check.ok) throw new DiagnosisExhaustedError("invalid", calls, `앱이 조립한 진단이 구조 검사를 통과하지 못했습니다(${check.code}): ${check.detail}`);
    return { diagnostics, stillFlagged: check.flagged.map(item => item.employeeId), calls };
  } finally {
    options.signal?.removeEventListener("abort", forward);
  }
}
