// 「모든 분야 PDF 일괄 생성」(J108): 같은 연·차수 묶음의 분야를 차례로(동시가 아니라 하나씩) 분야별 일괄 생성으로 돌리고,
// 끝나면 한 번만 알릴 결과(분야별 완료 · 실패 · 건너뜀)를 만든다. 분야 하나의 처리는 runBulkPdf 그대로다.
import { bulkPdfCounts, planBulkPdf, type BulkPdfCandidate, type BulkPdfEnd, type BulkPdfPerson, type BulkPdfState } from "./bulkPdf.ts";

const PENDING_RUN = ["Uploaded", "Queued", "Running", "CancelRequested"];

/** 분야 하나를 계획할 때 필요한 값. 화면의 분야 회차 스냅숏에서 꺼낸다 */
export interface BulkAllFieldInput {
  key: string;
  label: string;
  /** 스냅숏을 읽었는지. 못 읽었으면 readError에 이유 */
  loaded: boolean;
  readError?: string | null;
  activeRunId: string | null;
  run: { runId: string; status: string } | null;
  candidates: readonly BulkPdfCandidate[];
  /** 저장 안 한 수정이 있는 사람(id → 수정) */
  drafts: Readonly<Record<string, unknown>>;
}

export type BulkAllPlanItem =
  | { kind: "run"; key: string; label: string; runId: string; targets: BulkPdfPerson[]; skipped: number }
  | { kind: "skip"; key: string; label: string; reason: string };

/** 분야별 「전체 PDF 일괄 생성」 버튼이 그 분야에서 눌리는지와 같은 규칙(useAppModel의 canReview 중 분야마다 다른 부분). 눌리지 않으면 쉬운 이유 */
export function fieldPdfBlock(field: Pick<BulkAllFieldInput, "loaded" | "readError" | "activeRunId" | "run">): string | null {
  if (!field.loaded) return field.readError ? "결과를 읽지 못했습니다" : "결과를 아직 읽는 중입니다";
  if (field.readError) return "결과를 읽지 못했습니다";
  if (!field.activeRunId) return "처리 결과가 없습니다";
  if (field.run && PENDING_RUN.includes(field.run.status)) return "처리 중입니다";
  const reviewable = field.run?.runId === field.activeRunId
    ? ["AwaitingReview", "Completed"].includes(field.run?.status ?? "")
    : ["Failed", "Cancelled"].includes(field.run?.status ?? "");
  return reviewable ? null : "검수할 수 있는 상태가 아닙니다";
}

/** 분야 순서대로 계획한다. 버튼이 눌리지 않는 분야나 만들 사람이 없는 분야는 이유와 함께 건너뛴다 */
export function planBulkPdfAll(fields: readonly BulkAllFieldInput[]): BulkAllPlanItem[] {
  return fields.map(field => {
    const block = fieldPdfBlock(field);
    if (block || !field.activeRunId) return { kind: "skip", key: field.key, label: field.label, reason: block ?? "처리 결과가 없습니다" };
    const { targets, skipped } = planBulkPdf(field.candidates, field.drafts);
    if (!targets.length) {
      return { kind: "skip", key: field.key, label: field.label, reason: skipped ? `검수완료 인원이 없습니다(검수 대상 ${skipped}명)` : "PDF를 만들 사람이 없습니다" };
    }
    return { kind: "run", key: field.key, label: field.label, runId: field.activeRunId, targets, skipped };
  });
}

export type BulkFieldOutcome = "done" | "partial" | "stopped" | "skipped" | "not-started";
export interface BulkFieldResult {
  key: string;
  label: string;
  outcome: BulkFieldOutcome;
  /** 건너뜀 · 멈춤 이유 */
  reason?: string;
  /** 「N명 중 a명 저장 · …」 */
  counts?: string;
  failed: number;
  /** 실패한 사람 「이름 · 이유」 */
  failures?: string[];
  /** 검수 대상이라 건너뛴 사람 수 */
  skippedPeople: number;
}

/** 전체가 어떻게 끝났는지. done은 계획한 분야를 모두 돌았다는 뜻(분야 안의 실패는 분야 결과에 있다) */
export type BulkAllEnd = "done" | "stopped" | "failure-streak" | "round-changed" | "run-changed" | "locked" | "error";

export interface BulkAllState {
  running: boolean;
  end: BulkAllEnd | null;
  fields: BulkFieldResult[];
  /** 만들 분야 수와 지금 몇 번째인지(1부터, 시작 전 0) */
  runnable: number;
  position: number;
  current: string | null;
  peopleTotal: number;
  peopleDone: number;
  startedAt: number;
  endedAt: number | null;
}

/** runBulkPdf가 끝난 상태를 분야 결과 한 줄로 */
export function fieldResultOf(item: { key: string; label: string; skipped: number }, state: BulkPdfState): BulkFieldResult {
  const base = { key: item.key, label: item.label, counts: bulkPdfCounts(state), failed: state.failed.length, failures: state.failed.map(f => `${f.name} · ${f.reason}`), skippedPeople: item.skipped };
  if (state.end === "done") return { ...base, outcome: state.failed.length ? "partial" : "done" };
  return { ...base, outcome: "stopped", reason: FIELD_STOP_REASON[state.end ?? "error"] };
}

const FIELD_STOP_REASON: Record<BulkPdfEnd | "error", string> = {
  done: "",
  stopped: "중지했습니다",
  "failure-streak": "연속 실패로 멈췄습니다",
  locked: "다른 PDF 작업이 있어 시작하지 못했습니다",
  "round-changed": "회차가 바뀌어 멈췄습니다",
  "run-changed": "처리 결과가 새로 바뀌어 멈췄습니다",
  error: "예기치 않은 오류로 멈췄습니다",
};

// 분야 하나가 이렇게 끝나면 다음 분야로 넘어가지 않는다. 처리 결과가 바뀐 것(run-changed)은 그 분야만의 일이라 다음 분야는 계속한다
const HALTS_ALL: Partial<Record<BulkPdfEnd, BulkAllEnd>> = { stopped: "stopped", "failure-streak": "failure-streak", "round-changed": "round-changed", locked: "locked" };

export interface BulkAllDeps {
  /** 분야 하나를 runBulkPdf로 돌린다. onField는 그 분야의 진행 상태 */
  runField(item: Extract<BulkAllPlanItem, { kind: "run" }>, onField: (state: BulkPdfState) => void): Promise<BulkPdfState>;
  isStopRequested(): boolean;
  /** 지금 화면이 다른 회차로 바뀌었으면 true */
  roundChanged(): boolean;
  now(): number;
  onUpdate(state: BulkAllState): void;
}

/** 계획한 분야를 차례로 돈다. 동시에 두 분야를 돌리지 않는다(SharePoint 요청 제한). 중지 · 연속 실패 · 회차 변경이면 남은 분야는 시작하지 않는다 */
export async function runBulkPdfAll(plan: readonly BulkAllPlanItem[], deps: BulkAllDeps): Promise<BulkAllState> {
  const runnable = plan.filter((item): item is Extract<BulkAllPlanItem, { kind: "run" }> => item.kind === "run");
  const state: BulkAllState = {
    running: true, end: null, fields: [], runnable: runnable.length, position: 0, current: null,
    peopleTotal: runnable.reduce((sum, item) => sum + item.targets.length, 0), peopleDone: 0, startedAt: deps.now(), endedAt: null,
  };
  const emit = () => {
    try { deps.onUpdate({ ...state, fields: [...state.fields] }); }
    catch { /* 화면 갱신 오류로 멈추지 않는다 */ }
  };
  let halt: BulkAllEnd | null = null;
  emit();
  for (const item of plan) {
    if (item.kind === "skip") { state.fields.push({ key: item.key, label: item.label, outcome: "skipped", reason: item.reason, failed: 0, skippedPeople: 0 }); continue; }
    if (!halt && deps.roundChanged()) halt = "round-changed";
    if (!halt && deps.isStopRequested()) halt = "stopped";
    if (halt) { state.fields.push({ key: item.key, label: item.label, outcome: "not-started", reason: "앞에서 멈춰 시작하지 않았습니다", failed: 0, skippedPeople: item.skipped }); continue; }
    state.position += 1;
    state.current = item.label;
    emit();
    const before = state.peopleDone;
    try {
      const final = await deps.runField(item, field => { state.peopleDone = before + field.done; emit(); });
      state.peopleDone = before + final.done;
      state.fields.push(fieldResultOf(item, final));
      halt = (final.end && HALTS_ALL[final.end]) ?? null;
    } catch {
      state.fields.push({ key: item.key, label: item.label, outcome: "stopped", reason: FIELD_STOP_REASON.error, failed: 0, skippedPeople: item.skipped });
      halt = "error";
    }
  }
  state.running = false;
  state.current = null;
  state.end = halt ?? "done";
  state.endedAt = deps.now();
  emit();
  return { ...state, fields: [...state.fields] };
}

export type BulkDoneTone = "ok" | "warn" | "error";

/** 완료 창 제목과 색. 분야 안의 실패 · 멈춤도 「끝났지만 확인 필요」로 구분한다 */
export function bulkDoneHeadline(end: BulkAllEnd, fields: readonly BulkFieldResult[], all: boolean): { title: string; tone: BulkDoneTone; text: string } {
  const name = all ? "모든 분야 PDF 일괄 생성" : "PDF 일괄 생성";
  const failed = fields.reduce((sum, field) => sum + field.failed, 0);
  const stoppedFields = fields.filter(field => field.outcome === "stopped").length;
  switch (end) {
    case "done":
      if (!failed && !stoppedFields) return { title: `${name} 완료`, tone: "ok", text: "모두 끝났습니다." };
      return {
        title: `${name} 끝남 · 확인 필요`, tone: "warn",
        text: [failed ? `${failed}명이 실패했습니다. ${all ? "다시 누르면 이미 만든 PDF는 그대로 두고 나머지만 만듭니다." : "「실패한 사람만 다시 시도」를 누르세요."}` : "", stoppedFields ? `${stoppedFields}개 분야가 중간에 멈췄습니다.` : ""].filter(Boolean).join(" "),
      };
    case "stopped": return { title: `${name} 중지됨`, tone: "warn", text: "중지했습니다. 다시 누르면 남은 사람부터 이어서 만듭니다." };
    case "failure-streak": return { title: `${name} 실패로 멈춤`, tone: "error", text: "연속으로 실패해 멈췄습니다. 권한 · 네트워크 같은 공통 원인일 수 있습니다. 확인한 뒤 다시 누르면 이어서 만듭니다." };
    case "round-changed": return { title: `${name} 멈춤`, tone: "warn", text: "회차가 바뀌어 멈췄습니다." };
    case "run-changed": return { title: `${name} 멈춤`, tone: "warn", text: "처리 결과가 새로 바뀌어 멈췄습니다. 화면을 확인한 뒤 다시 시작하세요." };
    case "locked": return { title: `${name} 시작 못 함`, tone: "warn", text: "다른 PDF 작업이 끝난 뒤 다시 누르세요." };
    default: return { title: `${name} 오류로 멈춤`, tone: "error", text: "예기치 않은 오류로 멈췄습니다. 다시 누르면 이어서 만듭니다." };
  }
}

/** 분야 결과 한 줄: 「SW(BA) · 완료 · 10명 중 8명 저장 · …」 */
export function bulkFieldLine(field: BulkFieldResult): string {
  const word: Record<BulkFieldOutcome, string> = { done: "완료", partial: "일부 실패", stopped: "멈춤", skipped: "건너뜀", "not-started": "시작 안 함" };
  const parts = [field.label, word[field.outcome]];
  if (field.counts) parts.push(field.counts);
  if (field.reason) parts.push(field.reason);
  if (field.skippedPeople && field.outcome !== "skipped") parts.push(`검수 대상 ${field.skippedPeople}명은 건너뜀`);
  return parts.join(" · ");
}
