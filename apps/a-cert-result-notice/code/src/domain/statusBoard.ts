// ② 처리 현황판: 회차 하나의 분야마다 한 줄(지금 상태 · 진행 단계 · 다음 할 일)을 정한다. 화면(StatusScreen)은 이 값을 그리기만 한다.
//   - 실제로 읽은 값(회차 Status · 실행 Status · 응시자 검수 상태 · 실패 기록)만 쓴다. 읽지 못한 분야는 「읽는 중」 · 「읽지 못함」으로 두고 추측하지 않는다.
//   - 메일 발송 결과는 이 화면이 읽지 않는다(「메일 발송」 탭이 따로 읽는다). 그래서 검수가 끝난 분야는 「메일 발송」으로 이어 주기만 한다.
import type { BatchRound, CandidateRecord } from "../data/store";
import type { Run, Snapshot } from "../data/sharepoint";
import { batchStatusLabel, chunkRetryNotice, processingProgress } from "../data/processingProgress.ts";
import { explainFailure, type FailureExplanation } from "./failureReason.ts";
import type { StoredFile } from "./failureCause.ts";
import { reviewBlockOf } from "./roundGroups.ts";
import { explainReadFailure } from "./readFailure.ts";
import { ROUND_CONFIRM_TODO, isRoundConfirmed, tallyOf, tallyText, type ReviewTally } from "./reviewTally.ts";
import type { FieldSummary } from "../data/roundSummary";

/** 줄의 진행 단계. 메일은 「메일 발송」 탭에서 보내고 결과도 거기서 본다 */
export const BOARD_STEPS = ["올림", "처리", "검수", "메일"] as const;

/** confirm: 남은 검수는 없지만 회차 확정(「검수 완료 처리」) 전. reviewed: 회차 확정됨. counting: 처리는 끝났고 검수 숫자를 세는 중 */
export type BoardState = "loading" | "unreadable" | "empty" | "busy" | "stuck" | "failed" | "cancelled" | "counting" | "review" | "confirm" | "reviewed" | "other";
export type BoardTone = "neutral" | "brand" | "info" | "success" | "warning" | "danger";
/** review 검수 탭으로 · mail 메일 발송 탭으로 · upload 자료 올리기 탭으로 · progress 아래 진행 자세히로 · refresh 다시 읽기 */
export type BoardActionKind = "review" | "mail" | "upload" | "progress" | "refresh";
export interface BoardAction { kind: BoardActionKind; label: string; primary: boolean }

export interface BoardRow {
  key: string;
  label: string;
  /** 읽은 사람 수. 아직 못 읽었으면 null */
  people: number | null;
  state: BoardState;
  /** 배지 글자 (예: 「검수 대기 4명」) */
  badge: string;
  tone: BoardTone;
  /** 배지 아래 한 줄 설명 */
  detail: string;
  /** 읽지 못한 오류의 짧은 기술 정보(예: 「HTTP 404 · diagnostics.json」). 본문이 아니라 접힌 「자세히」에만 보인다 */
  technical?: string;
  /** 지금 단계(BOARD_STEPS 순번). 앞 단계는 끝난 것으로 그린다 */
  step: number;
  /** 지금 단계에서 멈췄다(실패 · 취소 · 읽지 못함) */
  blocked: boolean;
  /** 모든 단계를 지났다 */
  done: boolean;
  /** 처리 실패 이유(쉬운 말). 실패가 아니면 null */
  failure: FailureExplanation | null;
  /** 처리 실패한 실행이 저장한 원본 파일(원인 파일 「열기」 주소용). 실패가 아니면 없음 */
  stored?: readonly StoredFile[];
  /** 검수 남은 사람 */
  reviewLeft: number;
  action: BoardAction | null;
  /** 지금 아래쪽 「진행 자세히」가 보여 주는 분야 */
  active: boolean;
}

export interface BoardMember { key: string; label: string; status: string }
type BoardSnapshot = Pick<Snapshot, "batch" | "run" | "candidates" | "logs" | "diagnosticVersions">;

const isAutoPassed = (c: CandidateRecord, versions?: Readonly<Record<string, string>>) => !!versions?.[c.id]?.startsWith("auto-");
/** 저장된 값으로 센 검수 숫자. 자동 통과 판단은 검수 화면(statusOf)과 같다: 진단 버전이 auto-로 시작하면 자동 통과, 아니면 검수완료 · 검수대상 */
export const snapTally = (snap: Pick<BoardSnapshot, "candidates" | "diagnosticVersions">): ReviewTally =>
  tallyOf(snap.candidates.map(c => isAutoPassed(c, snap.diagnosticVersions) ? "자동통과" : c.aiStatus === "검수완료" ? "검수완료" : "검수대상"));
/** 검수 남은 사람: 자동 통과가 아니고 아직 검수 완료로 저장되지 않은 사람 */
export const reviewLeftOf = (snap: Pick<BoardSnapshot, "candidates" | "diagnosticVersions">): number => snapTally(snap).left;

const PENDING = new Set(["Uploaded", "Queued", "Running", "CancelRequested"]);

/** 줄 하나를 정하는 데 쓰는 값. 전체 조회(Snapshot)에서도, 처리 현황의 가벼운 읽기(roundSummary)에서도 만든다.
 *  tally가 null이면 검수 숫자를 아직 세는 중이다(결과 파일의 검수 사유를 읽기 전) */
export interface BoardView { batch: BatchRound; run: Run | null; logs: Snapshot["logs"]; people: number; tally: ReviewTally | null }
const viewOfSnap = (snap: BoardSnapshot): BoardView => ({ batch: snap.batch, run: snap.run, logs: snap.logs, people: snap.candidates.length, tally: snapTally(snap) });

/** 이 분야 줄이 검수 숫자를 쓰는 상태인가(아래 boardView의 판단 순서와 같다). 아니면 숫자 없이 회차 · 실행 행만으로 줄이 정해진다 */
export function needsTally(view: Pick<BoardView, "batch" | "run">): boolean {
  const { batch, run } = view;
  if ((run && PENDING.has(run.status)) || reviewBlockOf(view) === "RUN_PENDING" || batch.status === "Processing") return false;
  if (run?.status === "Failed" || run?.status === "Cancelled") return false;
  return !!batch.activeRunId && reviewBlockOf(view) === null;
}

/** 분야 한 줄. snap이 없으면 회차 목록의 Status와 읽기 실패 사유로만 판단한다 */
export function boardRow(member: BoardMember, snap: BoardSnapshot | undefined, readFailure: string | undefined, activeKey: string): BoardRow {
  return boardView(member, snap ? viewOfSnap(snap) : undefined, readFailure, activeKey);
}

/** 분야 한 줄(BoardView로). 값이 없으면 회차 목록의 Status와 읽기 실패 사유로만 판단한다 */
export function boardView(member: BoardMember, view: BoardView | undefined, readFailure: string | undefined, activeKey: string): BoardRow {
  const base = { key: member.key, label: member.label, active: member.key === activeKey, failure: null, reviewLeft: 0, done: false, blocked: false };
  if (!view) {
    if (readFailure) {
      const why = explainReadFailure(readFailure);
      // 결과 파일이 없으면 다시 읽어도 같다. 자료를 다시 올려 처리하는 것이 할 일이다
      const action: BoardAction = why.kind === "notFound" ? { kind: "upload", label: "자료 다시 올리기", primary: true } : { kind: "refresh", label: "다시 읽기", primary: false };
      return { ...base, people: null, state: "unreadable", badge: "읽지 못함", tone: "danger", detail: why.text, technical: why.technical, step: 1, blocked: true, action };
    }
    return { ...base, people: null, state: member.status === "Processing" ? "busy" : "loading", badge: member.status === "Processing" ? "처리 중" : "읽는 중", tone: member.status === "Processing" ? "info" : "neutral", detail: `${batchStatusLabel(member.status)} · 자세한 상태를 읽고 있습니다.`, step: member.status === "Processing" ? 1 : 0, action: null };
  }
  const run: Run | null = view.run;
  const people = view.people;
  const kept = view.batch.activeRunId && people ? ` 이전 결과 ${people}명은 그대로 남아 있습니다.` : "";
  if ((run && PENDING.has(run.status)) || reviewBlockOf(view) === "RUN_PENDING" || view.batch.status === "Processing") {
    const stuck = chunkRetryNotice(run);
    const progress = processingProgress(run, view.logs);
    if (stuck !== null) return { ...base, people, state: "stuck", badge: "멈춤 · 조치 필요", tone: "warning", detail: `일부 구간을 끝내지 못해 멈춰 있습니다.${kept}`, step: 1, blocked: true, action: { kind: "progress", label: "멈춘 곳 보기", primary: true } };
    return { ...base, people, state: "busy", badge: run?.status === "CancelRequested" ? "취소하는 중" : "처리 중", tone: "info", detail: `${progress.title}.${kept}`, step: 1, action: { kind: "progress", label: "진행 자세히", primary: false } };
  }
  if (run?.status === "Failed") {
    const failure = explainFailure(run.status, { error: run.error, logs: view.logs }, view.batch.id);
    return { ...base, people, state: "failed", badge: "처리 실패", tone: "danger", detail: `${failure?.reason ?? "처리가 중단됐습니다."}${kept}`, failure, stored: run.manifest ?? [], step: 1, blocked: true, action: { kind: "upload", label: "자료 다시 올리기", primary: true } };
  }
  if (run?.status === "Cancelled") {
    return { ...base, people, state: "cancelled", badge: "처리 취소됨", tone: "neutral", detail: `요청을 취소했습니다. 다시 처리하려면 「자료 올리기」에서 시작하세요.${kept}`, step: 1, blocked: true, action: { kind: "upload", label: "다시 처리하기", primary: false } };
  }
  if (!view.batch.activeRunId) {
    return { ...base, people, state: "empty", badge: "자료 올리기 전", tone: "neutral", detail: "아직 처리한 결과가 없습니다.", step: 0, action: { kind: "upload", label: "자료 올리러 가기", primary: false } };
  }
  if (reviewBlockOf(view) !== null) {
    return { ...base, people, state: "other", badge: batchStatusLabel(view.batch.status), tone: "neutral", detail: "처리 결과를 검수할 수 있는 상태가 아닙니다. 진행 자세히에서 확인하세요.", step: 1, action: { kind: "progress", label: "진행 자세히", primary: false } };
  }
  const tally = view.tally;
  // 검수 숫자를 아직 세는 중: 틀린 숫자(예: 남은 검수 0명)를 먼저 보이지 않는다. 세고 나면 아래 줄로 바뀐다
  if (tally === null) {
    return { ...base, people, state: "counting", badge: "검수 숫자 세는 중", tone: "neutral", detail: "처리가 끝났습니다. 자동 통과 · 검수 확정 · 남은 검수 숫자를 세고 있습니다.", step: 2, action: null };
  }
  const reviewLeft = tally.left;
  if (reviewLeft > 0) {
    return { ...base, people, reviewLeft, state: "review", badge: `검수 대기 ${reviewLeft}명`, tone: "warning", detail: tallyText(tally), step: 2, action: { kind: "review", label: "검수하러 가기 →", primary: true } };
  }
  // 발송은 회차가 확정(Confirmed)이어야 한다(noticeGate). 모두 자동 통과여도 「검수 완료 처리」 전에는 메일로 보내지 않는다
  if (!isRoundConfirmed(view.batch.status)) {
    return { ...base, people, state: "confirm", badge: "회차 확정 전", tone: "warning", detail: `${tallyText(tally)} · ${ROUND_CONFIRM_TODO}`, step: 2, action: { kind: "review", label: "검수 완료 처리하러 가기 →", primary: true } };
  }
  return { ...base, people, state: "reviewed", badge: "회차 확정됨", tone: "success", detail: `${tallyText(tally)} · 메일 발송 결과는 「메일 발송」에서 봅니다.`, step: 3, action: { kind: "mail", label: "메일 발송으로 →", primary: true } };
}

export interface BoardSummary {
  fields: number;
  /** 검수 단계 이상(검수 숫자 세는 중 · 검수 대기 · 회차 확정 전 · 회차 확정됨)에 온 분야 */
  processed: number;
  reviewLeft: number;
  /** 검수 숫자를 아직 세는 분야. 있으면 reviewLeft는 아직 다 센 값이 아니다 */
  counting: number;
  /** 실패 · 멈춤 · 읽지 못함 */
  problems: number;
  busy: number;
}
export function boardSummary(rows: readonly BoardRow[]): BoardSummary {
  return {
    fields: rows.length,
    processed: rows.filter(r => r.state === "counting" || r.state === "review" || r.state === "confirm" || r.state === "reviewed").length,
    reviewLeft: rows.reduce((sum, r) => sum + r.reviewLeft, 0),
    counting: rows.filter(r => r.state === "counting").length,
    problems: rows.filter(r => r.state === "failed" || r.state === "stuck" || r.state === "unreadable").length,
    busy: rows.filter(r => r.state === "busy").length,
  };
}

/** 회차의 분야 목록(묶음이 없으면 지금 회차 하나)으로 줄을 만든다. 문제 있는 줄을 위로 올리지 않고 분야 순서를 지킨다(매번 자리가 바뀌면 찾기 어렵다)
 *  summaries(처리 현황의 가벼운 읽기)가 있으면 지금 분야가 아닌 줄은 그 값을 쓴다. 지금 분야는 5초마다 전체를 읽는 snap을 먼저 쓴다.
 *  전체 조회가 읽은 검수 사유는 요약도 같이 쓰므로(roundSummary의 기억), 검수 화면에서 읽어 둔 분야는 바로 숫자가 나온다 */
export function boardRows(input: {
  members: readonly BoardMember[];
  snaps: Readonly<Record<string, BoardSnapshot | undefined>>;
  failures: Readonly<Record<string, string | undefined>>;
  activeKey: string;
  summaries?: Readonly<Record<string, FieldSummary | undefined>>;
  summaryFailures?: Readonly<Record<string, string | undefined>>;
}): BoardRow[] {
  return input.members.map(member => {
    const key = member.key;
    const snap = input.snaps[key];
    const summary = input.summaries?.[key];
    const summaryFailure = input.summaryFailures?.[key];
    if (key === input.activeKey && snap) return boardRow(member, snap, input.failures[key], input.activeKey);
    // 요약 읽기의 실패(결과 파일이 없음 등)는 값이 있어도 「읽지 못함」으로 보인다. 지금 상태를 모르는 채 오래된 값을 보이지 않는다
    if (summaryFailure) return boardView(member, undefined, summaryFailure, input.activeKey);
    if (summary) return boardView(member, summary, undefined, input.activeKey);
    return boardRow(member, snap, input.failures[key], input.activeKey);
  });
}

/** 묶음이 없을 때 지금 회차 하나를 줄로 만들기 위한 분야 정보 */
export const singleMember = (batch: Pick<BatchRound, "id" | "status"> | undefined, key: string, label: string): BoardMember =>
  ({ key, label, status: batch?.status ?? "" });
