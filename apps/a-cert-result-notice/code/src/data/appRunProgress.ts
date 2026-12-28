// 앱이 직접 처리하는 회차의 진행 화면이 쓰는 계산(순수 함수). 화면(ProcessingStatus·AppRunPanel)은 이 결과를 그리기만 한다.
// 입력은 (1) 서버에서 읽은 Run·Batch·처리 이력(5초마다 새로 읽음)과 (2) 이 탭에서 도는 처리의 진행 상황(AppRunView, 실시간)이다.
// 서버 기록만으로도 다른 탭·다시 연 탭에서 구간 진행과 이어하기 여부를 알 수 있게 하고, 이 탭의 실시간 값은 더 빠른 갱신으로만 쓴다.
import { explainFailure } from "../domain/failureReason.ts";
import type { AppRunView } from "../pipeline/appRunner.ts";
import type { LockState } from "../engine/run/types.ts";

/** 앱이 처리를 시작할 때 Run에 남기는 표식 로그의 코드. 옛 흐름이 처리한 Run과 구분하는 유일한 기준이다(runner.ts APP_PROCESSING_MARKER와 같은 값 — 시험이 확인한다) */
export const APP_PROCESSING_LOG = "APP_PROCESSING_STARTED";
const CHUNK_SAVED_LOG = "APP_CHUNK_SAVED";
const PLAN_LOG = "DETERMINISTIC_PROCESSING_COMPLETED";
/** 처리가 스스로 멈춘 뒤 Warning으로 남기는 코드. 실패가 아니라서 안내표(failureReason.ts)에는 두지 않고 이 화면이 문구를 가진다 */
export const PAUSE_CODES = ["APP_CONNECTION_LOST", "APP_DIAGNOSIS_UNAVAILABLE"] as const;

export interface LogLike { time?: string; action: string; detail: string }
export interface RunLike { runId: string; status: string }
export interface BatchLike { pendingRunId?: string; activeRunId?: string }

export interface ChunkProgress {
  total: number;
  done: number;
  /** 끝난 구간 번호를 처리 이력에서 읽어 개수와 맞게 알 때만 채운다. 모르면 null — 그때는 개수만으로 막대를 그린다 */
  finished: number[] | null;
}

export type AppRunTone = "warn" | "error" | "success" | "neutral";

export interface AppRunNotice {
  tone: AppRunTone;
  title: string;
  reason: string;
  todo: string;
  code?: string;
  /** 서버 오류 원문(짧게 줄인 것). 접어 두고 보인다 */
  detail?: string;
  /** 이 탭의 끝난 결과라서 「확인」으로 치울 수 있다 */
  dismissible: boolean;
}

/** here: 이 탭이 처리 중 · queued: 이 탭에서 동시 처리 차례를 기다림(서버에는 아직 아무것도 없음) · paused: 스스로 멈춤 · elsewhere: 서버에는 진행 중인데 이 탭은 처리하지 않음(다른 탭이 하거나 탭이 닫혀 멈춤) · ended: 끝났거나 결과를 알리는 중 */
export type AppRunState = "here" | "queued" | "paused" | "elsewhere" | "other-live" | "ended";

/** appRunner.findResumable의 결과 중 화면이 쓰는 것. lock이 other-live면 다른 탭이 지금 처리 중이다 */
export interface ResumeProbe { runId: string; lock: LockState; publishPending: boolean }

export interface AppRunModel {
  /** 앱이 처리하는(했던) 회차다 — 이 탭이 돌리거나 Run에 표식 로그가 있다. 참이면 옛 흐름용 취소·안내 대신 이 모델을 쓴다 */
  appProcessed: boolean;
  /** 진행 패널을 그린다(앱 처리이거나 이 탭에 끝난 결과가 남아 있다) */
  visible: boolean;
  state: AppRunState;
  runningHere: boolean;
  /** 이 탭에서 차례를 기다린다 — 「대기에서 빼기」로 서버 기록 없이 뺄 수 있다 */
  canUnqueue: boolean;
  /** 이 탭이 지금 하는 일(예: "진단·저장 3/8") */
  activity: string | null;
  chunk: ChunkProgress | null;
  canResume: boolean;
  /** 서버에 이어갈 수 있는 앱 처리가 남아 있는지 findResumable로 물어볼 가치가 있다(이 탭이 처리 중이 아니고 끝나지도 않았다) */
  probeResumable: boolean;
  /** 다른 탭이 지금 이 회차를 처리 중이다(lock이 other-live) — 이어서 처리는 숨긴다 */
  otherLive: boolean;
  /** 이 탭 AI 진단 호출 요약(처리 중이고 호출이 시작됐을 때만) */
  diagnosisText: string | null;
  /** 이어서 처리를 누를 수 없는 사유(엔진 미연결). canResume이 참이어도 이 값이 있으면 누를 수 없다 */
  resumeBlockedReason: string | null;
  canCancel: boolean;
  /** 취소할 Run ID(canCancel일 때만) */
  cancelRunId: string | null;
  notice: AppRunNotice | null;
  /** 탭을 닫으면 처리가 멈춘다는 안내(이 탭이 처리 중일 때만) */
  closeHint: string | null;
}

export interface AppRunInput {
  batchKey: string;
  run: RunLike | null;
  batch: BatchLike | null;
  logs: readonly LogLike[];
  /** 이 탭에서 도는(또는 막 끝난) 처리. appRunner.viewOf(batchKey) */
  view: AppRunView | undefined;
  /** 앱 안 처리 엔진이 연결돼 있다(appRunner.available) */
  available: boolean;
  unavailableReason?: string;
  /** 서버 조회가 실패해 snapshot이 낡았을 수 있다 */
  readError?: boolean;
  /** appRunner.findResumable(batchKey)의 결과(없거나 아직 안 물었으면 null/undefined). 이 Run의 것일 때만 쓴다 */
  probe?: ResumeProbe | null;
}

const codeOf = (log: LogLike): string => log.action.split(" · ")[1] ?? "";
const severityOf = (log: LogLike): string => log.action.split(" · ")[0] ?? "";

export function isAppProcessed(logs: readonly LogLike[]): boolean {
  return logs.some(log => severityOf(log) === "Info" && codeOf(log) === APP_PROCESSING_LOG);
}

/** 가장 최근 처리 이력. 시각이 같으면 배열 앞쪽을 최근으로 본다(loadSnapshot이 최근 것부터 돌려준다) */
export function latestLog(logs: readonly LogLike[]): LogLike | undefined {
  let best: LogLike | undefined;
  let bestTime = Number.NEGATIVE_INFINITY;
  for (const log of logs) {
    const parsed = Date.parse(log.time ?? "");
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (!best || time > bestTime) { best = log; bestTime = time; }
  }
  return best;
}

/** 가장 최근 이력이 「처리가 스스로 멈춤」이면 그 이력. 그 뒤에 다른 이력이 쌓였으면(이어서 처리 중) null */
export function pausedBy(logs: readonly LogLike[]): LogLike | null {
  const latest = latestLog(logs);
  if (!latest || severityOf(latest) !== "Warning") return null;
  return (PAUSE_CODES as readonly string[]).includes(codeOf(latest)) ? latest : null;
}

/**
 * 구간 진행. 서버 처리 이력(계획 로그의 구간 수, 구간 저장 로그의 번호)에서 읽고, 이 탭의 실시간 값이 있으면 그것으로 보탠다.
 * 구간은 번호 순서와 상관없이 끝나므로 「앞에서 N개」로 그리지 않고, 끝난 번호를 알 때만 구간별로 그린다.
 */
export function chunkProgress(logs: readonly LogLike[], live?: { done: number; total: number }, useLogs = true): ChunkProgress | null {
  const finished = new Set<number>();
  let total = 0;
  if (useLogs) {
    for (const log of logs) {
      const code = codeOf(log);
      if (code === CHUNK_SAVED_LOG) {
        const match = /구간\s*(\d+)\s*\/\s*(\d+)/.exec(log.detail);
        if (match) { finished.add(Number(match[1])); total = Math.max(total, Number(match[2])); }
      } else if (code === PLAN_LOG) {
        const match = /구간\s*(\d+)\s*개/.exec(log.detail);
        if (match) total = Math.max(total, Number(match[1]));
      }
    }
  }
  if (live && live.total > 0) total = live.total;
  if (total <= 0) return null;
  const known = [...finished].filter(no => no >= 1 && no <= total).sort((a, b) => a - b);
  const done = live ? Math.min(total, Math.max(live.done, known.length)) : known.length;
  return { total, done, finished: known.length === done ? known : null };
}

interface Text { title: string; reason: string; todo: string }

const PAUSE_TEXT: Record<string, Text> = {
  APP_CONNECTION_LOST: {
    title: "연결이 끊겨 처리를 잠시 멈췄습니다",
    reason: "네트워크나 SharePoint 연결이 끊겨 처리를 멈췄습니다. 이미 저장한 구간은 그대로 남아 있습니다.",
    todo: "연결이 돌아온 것을 확인하고 「이어서 처리」를 누르세요. 끝낸 구간은 다시 하지 않습니다.",
  },
  APP_DIAGNOSIS_UNAVAILABLE: {
    title: "AI 진단 응답을 받지 못해 처리를 잠시 멈췄습니다",
    reason: "진단 문장을 만드는 AI가 응답하지 않거나 연결이 불안정해 여러 번 다시 요청했지만 끝내지 못했습니다. 이미 저장한 구간은 그대로 남아 있습니다.",
    todo: "잠시 뒤 「이어서 처리」를 누르세요. 반복되면 오류 상세와 함께 앱 관리자에게 알려 주세요.",
  },
};
const PAUSE_DEFAULT: Text = {
  title: "처리를 잠시 멈췄습니다",
  reason: "처리가 스스로 멈췄습니다. 이미 저장한 구간은 그대로 남아 있습니다.",
  todo: "「이어서 처리」를 눌러 남은 구간부터 다시 시작하세요.",
};

export function pauseText(code: string): Text {
  return PAUSE_TEXT[code] ?? PAUSE_DEFAULT;
}

const ELSEWHERE: Text = {
  title: "이 화면에서는 처리하고 있지 않습니다",
  reason: "서버에는 처리가 진행 중으로 남아 있지만 이 화면이 돌리는 것은 아닙니다. 다른 화면에서 처리 중이거나, 처리하던 화면이 닫혀 멈춘 상태입니다.",
  todo: "진행 구간 수가 계속 늘면 다른 화면이 처리 중이니 기다리세요. 몇 분이 지나도 늘지 않으면 「이어서 처리」를 누르세요. 다른 화면이 처리 중이면 시작되지 않습니다.",
};

const OTHER_LIVE: Text = {
  title: "다른 화면이 이 회차를 처리하고 있습니다",
  reason: "다른 화면(또는 다른 사람의 탭)이 지금 이 회차를 처리하고 있어 이 화면에서는 이어서 처리할 수 없습니다.",
  todo: "그 화면이 끝날 때까지 기다리세요. 진행 구간 수가 계속 늘어납니다. 몇 분이 지나도 늘지 않으면 그 화면이 닫힌 것이므로 잠시 뒤 「이어서 처리」가 나타납니다.",
};

const PUBLISH_PENDING: Text = {
  title: "결과 공개만 남아 있습니다",
  reason: "구간 저장과 확인은 끝났지만 결과를 공개하는 마지막 단계가 끝나지 않았습니다.",
  todo: "「이어서 처리」를 누르면 새로 처리하지 않고 공개만 마무리합니다.",
};

/** 처리 중 AI 진단 호출 요약. 호출이 없으면 null, 정상이면 호출 횟수만, 재시도·재요청·대기가 있으면 덧붙인다 */
function diagnosisSummary(diagnosis: AppRunView["diagnosis"]): string | null {
  if (!diagnosis || (diagnosis.calls === 0 && diagnosis.retries === 0 && diagnosis.waitMs === null)) return null;
  const parts = [`AI 진단 호출 ${diagnosis.calls}회`];
  if (diagnosis.retries > 0) parts.push(`다시 시도 ${diagnosis.retries}회`);
  if (diagnosis.reasks > 0) parts.push(`다시 요청 ${diagnosis.reasks}회`);
  if (diagnosis.waitMs !== null) parts.push(`응답 대기 ${Math.max(1, Math.round(diagnosis.waitMs / 1000))}초`);
  return parts.join(" · ");
}

const SHORT_DETAIL = 400;
const brief = (value: string): string => value.length > SHORT_DETAIL ? `${value.slice(0, SHORT_DETAIL)}…` : value;

/** 이 탭의 끝난 결과를 알리는 안내. 서버가 이미 같은 결과를 보여 주면(snapshot이 따라잡았으면) null — 처리 카드가 대신 말한다 */
function outcomeNotice(view: AppRunView, run: RunLike | null, batchKey: string): AppRunNotice | null {
  const outcome = view.outcome;
  if (!outcome) return null;
  const synced = (...statuses: string[]) => !!run && !!view.runId && run.runId === view.runId && statuses.includes(run.status);
  switch (outcome.status) {
    case "published":
      if (synced("AwaitingReview", "Completed")) return null;
      return { tone: "success", title: "처리를 마쳤습니다", reason: view.message, todo: "서버 상태를 확인하는 중입니다. 곧 성적표에서 검수할 수 있습니다.", dismissible: true };
    case "held":
    case "failed": {
      const { code, detail } = outcome.failure;
      const recorded = outcome.status === "held" || outcome.recorded;
      if (recorded && synced("Failed")) return null;
      const explained = explainFailure("Failed", { error: `[${code}] ${detail}` }, batchKey);
      const title = explained?.title ?? "처리가 중단됐습니다";
      const reason = explained?.reason ?? detail;
      const todo = explained?.todo ?? "앱 관리자에게 오류 상세를 전달해 원인을 확인하세요.";
      return recorded
        ? { tone: "error", title, reason, todo, code, detail: brief(detail), dismissible: true }
        : { tone: "error", title, code, detail: brief(detail), dismissible: true,
            reason: `${reason} 실패를 서버에 기록하지 못해 요청이 진행 중으로 남아 있을 수 있습니다.`,
            todo: `「이어서 처리」로 다시 시도할 수 있습니다. 같은 오류가 반복되면: ${todo}` };
    }
    case "paused": {
      const text = pauseText(outcome.failure.code);
      return { tone: "warn", ...text, code: outcome.failure.code, detail: brief(outcome.failure.detail), dismissible: true };
    }
    case "cancelled":
      if (synced("Cancelled")) return null;
      return { tone: "neutral", title: "처리를 취소했습니다", reason: "처리를 멈추고 이 요청을 취소로 기록했습니다. 원본과 기존 공개 결과는 그대로입니다.",
        todo: "다시 처리하려면 원본을 새로 올리세요. 취소한 요청은 이어갈 수 없습니다.", dismissible: true };
    case "lock-lost":
      return { tone: "warn", title: "다른 곳에서 이 처리를 이어받았거나 취소했습니다",
        reason: "이 화면이 가지고 있던 처리 권한이 없어져 이 화면은 저장을 멈췄습니다. 다른 화면이 계속 처리하고 있거나 취소됐을 수 있습니다.",
        todo: "잠시 뒤 갱신되는 처리 상태를 확인하세요. 진행 구간 수가 늘면 다른 화면이 처리 중이니 기다리고, 멈춰 있으면 「이어서 처리」를 누르세요.", dismissible: true };
    case "locked":
      return { tone: "warn", title: "같은 회차를 다른 곳이 처리하고 있습니다",
        reason: "이 회차는 다른 화면(또는 다른 사람의 탭)이 이미 처리하고 있어 이 화면에서는 시작하지 않았습니다.",
        todo: "그 처리가 끝날 때까지 기다린 뒤 결과를 확인하세요. 몇 분이 지나도 진행이 없으면 「이어서 처리」를 다시 눌러 보세요.", dismissible: true };
    case "nothing-to-resume":
      return { tone: "neutral", title: "이어서 처리할 요청이 없습니다",
        reason: "이 회차에는 이어갈 처리 요청이 없거나 이미 끝났습니다.",
        todo: "상태가 갱신되면 결과를 확인하고, 필요하면 원본을 새로 올려 처리하세요.", dismissible: true };
  }
}

export function appRunModel(input: AppRunInput): AppRunModel {
  const { run, batch, logs, view } = input;
  const queuedHere = view?.phase === "queued";
  const runningHere = !!view && view.phase !== "done" && !queuedHere;
  const marker = !!run && isAppProcessed(logs);
  const appProcessed = runningHere || queuedHere || marker;
  const visible = appProcessed || !!view;

  // 서버가 보여 주는 Run이 이 탭이 도는 Run과 다르면(처리를 막 시작했거나 서버 조회가 한 박자 늦을 때) 그 Run의 서버 이력은 쓰지 않는다
  const starting = !!view && !view.runId && view.phase !== "done" && !queuedHere;
  const otherRun = !!view?.runId && view.runId !== run?.runId;
  const chunk = appProcessed ? chunkProgress(logs, view?.chunk, !!run && !starting && !otherRun) : null;

  const pending = !!run && !!batch && batch.pendingRunId === run.runId && batch.activeRunId !== run.runId;
  const open = !!run && (run.status === "Running" || run.status === "Uploaded");
  // 이 탭에서 끝난 처리인데 서버 조회가 아직 따라오지 못한 때 — 이어하기·취소 버튼을 잠깐이라도 보이지 않게 한다
  const endedHere = view?.phase === "done" && !!view.outcome && (
    view.outcome.status === "published" || view.outcome.status === "cancelled" || view.outcome.status === "held" ||
    (view.outcome.status === "failed" && view.outcome.recorded));
  const probeResumable = marker && pending && !runningHere && !queuedHere && !endedHere;
  // findResumable 결과는 지금 보이는 Run의 것일 때만 쓴다(회차·Run이 바뀐 뒤 늦게 온 답을 버린다)
  const probe = input.probe && run && input.probe.runId === run.runId ? input.probe : null;
  // 공개만 남은 Run(AwaitingReview인데 Batch 포인터 교체 전)은 snapshot만으로는 알 수 없고 findResumable이 알려 준다
  const resumableRun = probeResumable && (open || !!probe?.publishPending);
  const otherLive = resumableRun && probe?.lock === "other-live";
  const canResume = resumableRun && !otherLive;
  const cancelRunId = runningHere ? view?.runId ?? null : probeResumable && open ? run!.runId : null;
  const canCancel = cancelRunId !== null && (runningHere || !input.readError);

  let notice: AppRunNotice | null = null;
  if (view?.phase === "done") notice = outcomeNotice(view, run, input.batchKey);
  if (!notice && otherLive) {
    notice = { tone: "neutral", ...OTHER_LIVE, dismissible: false };
  }
  if (!notice && canResume) {
    const paused = pausedBy(logs);
    notice = paused
      ? { tone: "warn", ...pauseText(codeOf(paused)), code: codeOf(paused), detail: brief(paused.detail), dismissible: false }
      : probe?.publishPending
        ? { tone: "warn", ...PUBLISH_PENDING, dismissible: false }
        : { tone: "warn", ...ELSEWHERE, dismissible: false };
  }

  const state: AppRunState = runningHere ? "here"
    : queuedHere ? "queued"
    : otherLive ? "other-live"
      : canResume ? (pausedBy(logs) || view?.outcome?.status === "paused" ? "paused" : "elsewhere")
        : "ended";

  return {
    appProcessed, visible, state, runningHere, canUnqueue: queuedHere,
    activity: runningHere ? view?.message ?? null
      : queuedHere ? `대기 중${view?.position ? ` · ${view.position}번째` : ""} · 앞 분야가 끝나면 자동으로 시작합니다.` : null,
    chunk, canResume, probeResumable, otherLive,
    diagnosisText: runningHere ? diagnosisSummary(view?.diagnosis) : null,
    resumeBlockedReason: canResume && !input.available ? input.unavailableReason || "앱 안 처리 엔진이 연결돼 있지 않아 이어서 처리할 수 없습니다." : null,
    canCancel, cancelRunId: canCancel ? cancelRunId : null,
    notice,
    closeHint: runningHere ? "이 탭을 닫거나 새로고침하면 처리가 멈춥니다. 다시 열고 「이어서 처리」를 누르면 끝낸 구간부터 이어서 처리합니다."
      : queuedHere ? "이 탭을 닫거나 새로고침하면 대기 중인 분야는 시작되지 않습니다. 서버에는 아무것도 남지 않습니다." : null,
  };
}
