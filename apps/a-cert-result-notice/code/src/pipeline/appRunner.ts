// 이 탭에서 도는 앱 처리(runner.startPipeline / resumePipeline)를 한곳에서 붙들어 둔다: 화면이 진행 상황을 구독하고, 취소 · 이어하기 버튼이 같은 곳을 부르고,
// 처리 중인 동안 탭 닫기 경고를 켤 수 있게 한다. 같은 회차를 이 탭에서 두 번 시작하지 못하게 하는 것도 여기서 한다(다른 탭과의 겹침은 RunLedger 잠금이 막는다).
// 계산 조각(변환 · 채점 · 산출물)이 아직 연결되지 않았으면 build()가 null을 돌려주고 시작하지 못한다 — 화면은 그 사유를 보인다.
// 동시에 도는 분야 수는 concurrency.ts의 상한을 따른다. 넘치는 분야는 이 탭 메모리에서만 기다린다(서버에 Run · 잠금을 만들지 않는다).
// 탭이 닫히면 대기열은 사라지고 서버에는 아무것도 남지 않는다 — 「진행 중」 행이 남아 다른 사람을 막는 일이 없다.
import { resumePipeline, startPipeline, type PipelineDeps, type PipelineEvent, type PipelineOutcome, type PipelineStage, type StartRequest } from "./runner.ts";
import { isLockError, type ComputeProgress, type LedgerPort, type ResumableRun } from "./ports.ts";
import { createConcurrencyLimit, type ConcurrencyLimit } from "./concurrency.ts";
import type { ThrottleSignal } from "../domain/throttleSignal.ts";

export type AppRunPhase = "queued" | "starting" | "running" | "done";

export const QUEUED_MESSAGE = "대기 중: 앞 분야가 끝나면 자동으로 시작합니다.";

/** AI 진단 호출 요약(진행 화면의 보조 줄). waitMs는 AI가 바빠 잠시 기다리는 중일 때만 있다 */
export interface AppDiagnosisView { calls: number; retries: number; reasks: number; waitMs: number | null }

export interface AppRunView {
  batchKey: string;
  runId?: string;
  phase: AppRunPhase;
  /** 대기 순서(1부터). phase가 queued일 때만 있다 */
  position?: number;
  resumed: boolean;
  stage?: PipelineStage;
  message: string;
  chunk?: { done: number; total: number };
  /** 변환·채점 단계의 세부 진행(convert 단계 동안만 있다. 조각이 알려 줄 때만 done·total이 있다) */
  compute?: ComputeProgress;
  diagnosis?: AppDiagnosisView;
  outcome?: PipelineOutcome;
  /** 끝난 뒤 「이어서 처리」를 보일지: 연결 끊김 · AI 응답 없음으로 멈췄을 때만 true. 탭을 다시 연 경우는 findResumable로 안다 */
  resumable?: boolean;
}

export type StartAck =
  | { kind: "started"; runId: string }
  /** 동시 처리 상한에 걸려 이 탭에서 기다린다. 앞 분야가 끝나면 저절로 시작한다(그 결과는 views로 본다) */
  | { kind: "queued"; position: number }
  | { kind: "ended"; outcome: PipelineOutcome };

export type BaseDeps = Omit<PipelineDeps, "signal" | "onEvent">;

type RunFn = (base: BaseDeps, signal: AbortSignal, onEvent: (event: PipelineEvent) => void) => Promise<PipelineOutcome>;
/** Run을 잡기 직전에 할 일(예: 회차 행 만들기). waited는 대기열에서 기다렸다 시작하는지. 실패하면 시작하지 않는다 */
export type Prepare = (waited: boolean) => Promise<void>;
interface Waiting { batchKey: string; resumed: boolean; base: BaseDeps; run: RunFn; prepare?: Prepare }

export interface StartOptions {
  /** 실제로 시작할 때(대기했다면 차례가 왔을 때) Run을 잡기 전에 부른다. 대기 중에는 부르지 않으므로 서버에 아무것도 쓰지 않는다 */
  prepare?: Prepare;
}

export interface AppRunnerDeps {
  /** 처리 구성요소. 계산 조각이 아직 없으면 null */
  build(): BaseDeps | null;
  unavailableReason?: string;
  ledger: Pick<LedgerPort, "cancel" | "findResumable">;
  /** 동시 처리 상한. 없으면 늘 MAX_FIELDS(줄지 않음) */
  limiter?: ConcurrencyLimit;
  /** AI 진단이 「바빠서 기다림」을 받으면 알린다(429 신호). 없으면 알리지 않는다 */
  throttle?: Pick<ThrottleSignal, "report">;
  /** 측정용 한 줄 기록(대기 · 시작 · 끝 · 상한 바뀜). 없으면 남기지 않는다 */
  log?: (line: string) => void;
  now?: () => number;
}

export class AppRunnerUnavailableError extends Error {
  constructor(reason: string) { super(reason); this.name = "AppRunnerUnavailableError"; }
}

export interface AppRunner {
  readonly available: boolean;
  readonly unavailableReason: string;
  /** 동시 처리 상한 안이면 곧 시작하고(started), 넘치면 이 탭에서 기다린다(queued). 「이어서 처리」(resume)도 같은 자리를 쓴다 */
  start(request: StartRequest, options?: StartOptions): Promise<StartAck>;
  resume(batchKey: string): Promise<StartAck>;
  /** 이 탭에서 기다리는 중이면 대기에서 뺀다(서버 호출 없음). 이 탭에서 돌고 있으면 멈추게 하고(처리가 Run을 취소로 기록한다), 아니면 RunLedger로 직접 취소한다 */
  cancel(batchKey: string, runId: string): Promise<void>;
  /** 대기 중인 분야를 시작하기 전에 뺀다. 서버에는 아무것도 쓰지 않는다. 대기 중이 아니었으면 false */
  unqueue(batchKey: string): boolean;
  /**
   * 탭을 다시 연 뒤 이어서 처리할 Run이 있는지(없으면 null). lock이 "other-live"면 다른 탭이 처리 중이라 이어하기를 보이지 않는다.
   * 읽기만 한다(잠금을 잡지 않는다). 시작 때만 불러도 되고, 회차 목록을 그릴 때 회차별로 불러도 된다.
   */
  findResumable(batchKey: string): Promise<ResumableRun | null>;
  views(): AppRunView[];
  viewOf(batchKey: string): AppRunView | undefined;
  /** 이 탭에서 처리가 돌고 있거나 기다리고 있다(탭 닫기 경고를 켜야 한다) */
  busy(): boolean;
  /** 끝난 결과를 화면에서 치운다 */
  dismiss(batchKey: string): void;
  subscribe(listener: () => void): () => void;
}

const STAGE_TEXT: Record<PipelineStage, string> = {
  claim: "처리 시작 준비", rules: "규칙 저장", convert: "원본 읽기 · 변환", plan: "채점 · 조각 계획",
  diagnose: "AI 진단 문장 작성", save: "결과 파일 저장", index: "색인 저장", verify: "저장본 확인", publish: "결과 공개",
};

export const stageText = (stage: PipelineStage): string => STAGE_TEXT[stage];

/** 변환·채점 진행 한 줄(예: 「채점 40/100」) */
export function computeText(progress: ComputeProgress): string {
  const name = progress.label ?? (progress.phase === "convert" ? "원본 변환" : "채점");
  return progress.total ? `${name} ${progress.done ?? 0}/${progress.total}` : name;
}

export function outcomeMessage(outcome: PipelineOutcome): string {
  switch (outcome.status) {
    case "published": return `처리를 마쳤습니다. 응시자 ${outcome.resultCount}명 · 결과 ${outcome.chunkCount}조각을 저장하고 확인했습니다.`;
    case "held": return outcome.failure.detail;
    case "paused": return "연결이 끊겼거나 AI 응답을 받지 못해 처리를 멈췄습니다. 끝낸 조각은 보존되어 「이어서 처리」로 이어갈 수 있습니다.";
    case "failed": return outcome.failure.detail;
    case "cancelled": return "처리를 취소했습니다. 원본 · 기존 공개 결과는 그대로입니다.";
    case "lock-lost": return "다른 곳에서 이 회차를 처리하거나 취소해 이 탭은 멈췄습니다.";
    case "locked": return "이 회차는 이미 다른 곳에서 처리 중입니다.";
    case "nothing-to-resume": return "이어서 처리할 요청이 없습니다.";
  }
}

export function createAppRunner(deps: AppRunnerDeps): AppRunner {
  const views = new Map<string, AppRunView>();
  const controllers = new Map<string, AbortController>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const update = (batchKey: string, patch: Partial<AppRunView>) => {
    const current = views.get(batchKey);
    if (!current) return;
    views.set(batchKey, { ...current, ...patch });
    notify();
  };
  const reason = deps.unavailableReason ?? "앱 안 처리 엔진이 아직 연결되지 않았습니다.";
  const limiter = deps.limiter ?? createConcurrencyLimit();
  const clock = deps.now ?? Date.now;
  // 대기열: 이 탭 메모리에만 있다. 시작 전에는 서버에 아무것도 쓰지 않는다
  const queue: Waiting[] = [];
  const counts = () => `limit=${limiter.limit()} running=${controllers.size} queued=${queue.length}`;
  const log = (line: string) => deps.log?.(`[동시처리] ${line} t=${new Date(clock()).toISOString()}`);

  const renumber = () => {
    let changed = false;
    queue.forEach((entry, index) => {
      const view = views.get(entry.batchKey);
      if (view && view.position !== index + 1) { views.set(entry.batchKey, { ...view, position: index + 1 }); changed = true; }
    });
    if (changed) notify();
  };
  const pump = () => {
    while (queue.length > 0 && controllers.size < limiter.limit()) void begin(queue.shift()!, true).catch(() => undefined);
    renumber();
  };
  limiter.subscribe(change => {
    log(`limit ${change.from}->${change.to} ${change.reason === "throttled" ? `429 ${change.source ?? ""}`.trim() : "429 없이 3분"} running=${controllers.size} queued=${queue.length}`);
    pump();
  });

  const begin = (entry: Waiting, waited: boolean): Promise<StartAck> => {
    const { batchKey } = entry;
    const controller = new AbortController();
    controllers.set(batchKey, controller);
    views.set(batchKey, { batchKey, phase: "starting", resumed: entry.resumed, message: "처리를 시작하는 중입니다." });
    notify();
    log(`start ${batchKey}${entry.resumed ? " (이어서)" : ""} ${counts()}`);

    return new Promise<StartAck>((resolve, reject) => {
      const onEvent = (event: PipelineEvent) => {
        switch (event.type) {
          case "started":
            update(batchKey, { runId: event.runId, phase: "running", resumed: event.resumed, message: "처리를 시작했습니다." });
            resolve({ kind: "started", runId: event.runId });
            break;
          case "stage": update(batchKey, { stage: event.stage, message: event.message, ...(event.stage === "convert" ? {} : { compute: undefined }) }); break;
          case "compute": update(batchKey, { compute: event.progress, message: computeText(event.progress) }); break;
          case "chunk": update(batchKey, { chunk: { done: event.done, total: event.total } }); break;
          case "heartbeat-problem": update(batchKey, { message: event.message }); break;
          case "diagnosis": {
            const now = views.get(batchKey)?.diagnosis ?? { calls: 0, retries: 0, reasks: 0, waitMs: null };
            const next = { ...now };
            if (event.event.type === "call") { next.calls += 1; next.waitMs = null; }
            else if (event.event.type === "retry") next.retries += 1;
            else if (event.event.type === "reask") next.reasks += 1;
            else {
              next.waitMs = event.event.waitMs;
              deps.throttle?.report("ai");
            }
            update(batchKey, { diagnosis: next });
            break;
          }
        }
      };
      const finish = (outcome: PipelineOutcome) => {
        controllers.delete(batchKey);
        update(batchKey, { phase: "done", outcome, message: outcomeMessage(outcome), resumable: outcome.status === "paused" });
        log(`end ${batchKey} status=${outcome.status} ${counts()}`);
        resolve({ kind: "ended", outcome });
        pump();
      };
      const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
      (entry.prepare ? entry.prepare(waited) : Promise.resolve()).then(
        () => entry.run(entry.base, controller.signal, onEvent).then(
          finish,
          error => finish({ status: "failed", runId: views.get(batchKey)?.runId ?? "", failure: { code: "APP_UNEXPECTED", detail: errorText(error) }, recorded: false }),
        ),
        error => {
          // 시작 준비(회차 만들기 등)가 실패했다. Run을 잡기 전이라 서버에 열린 처리는 없다(recorded: true — 「진행 중으로 남음」 안내를 띄우지 않는다)
          if (waited) { finish({ status: "failed", runId: "", failure: { code: "APP_START_FAILED", detail: `대기 뒤 처리를 시작하지 못했습니다. ${errorText(error)}` }, recorded: true }); return; }
          controllers.delete(batchKey);
          views.delete(batchKey);
          notify();
          log(`start-failed ${batchKey} ${counts()}`);
          reject(error);
          pump();
        },
      );
    });
  };

  const launch = (batchKey: string, resumed: boolean, run: RunFn, prepare?: Prepare): Promise<StartAck> => {
    const base = deps.build();
    if (!base) return Promise.reject(new AppRunnerUnavailableError(reason));
    if (controllers.has(batchKey) || queue.some(entry => entry.batchKey === batchKey)) return Promise.resolve({ kind: "ended", outcome: { status: "locked" } });
    const entry: Waiting = { batchKey, resumed, base, run, prepare };
    if (queue.length === 0 && controllers.size < limiter.limit()) return begin(entry, false);
    queue.push(entry);
    const position = queue.length;
    views.set(batchKey, { batchKey, phase: "queued", position, resumed, message: QUEUED_MESSAGE });
    notify();
    log(`queue ${batchKey}${resumed ? " (이어서)" : ""} position=${position} ${counts()}`);
    return Promise.resolve({ kind: "queued", position });
  };

  const unqueue = (batchKey: string): boolean => {
    const index = queue.findIndex(entry => entry.batchKey === batchKey);
    if (index < 0) return false;
    queue.splice(index, 1);
    views.delete(batchKey);
    log(`unqueue ${batchKey} ${counts()}`);
    notify();
    renumber();
    return true;
  };

  return {
    get available() { return deps.unavailableReason === undefined; },
    get unavailableReason() { return deps.unavailableReason === undefined ? "" : reason; },
    start: (request, options) => launch(request.batchKey, false, (base, signal, onEvent) => startPipeline(request, { ...base, signal, onEvent }), options?.prepare),
    resume: batchKey => launch(batchKey, true, (base, signal, onEvent) => resumePipeline(batchKey, { ...base, signal, onEvent })),
    unqueue,
    async cancel(batchKey, runId) {
      if (unqueue(batchKey)) return;
      const controller = controllers.get(batchKey);
      if (controller) { controller.abort(); return; }
      try { await deps.ledger.cancel(runId); }
      catch (error) { if (!isLockError(error)) throw error; }
    },
    findResumable: batchKey => deps.ledger.findResumable(batchKey),
    views: () => [...views.values()],
    viewOf: batchKey => views.get(batchKey),
    busy: () => controllers.size > 0 || queue.length > 0,
    dismiss(batchKey) { if (!controllers.has(batchKey) && !queue.some(entry => entry.batchKey === batchKey) && views.delete(batchKey)) notify(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
