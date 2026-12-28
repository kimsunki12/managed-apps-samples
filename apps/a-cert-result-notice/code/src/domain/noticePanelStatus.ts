// 「발송 목록에 쓰기」 패널 맨 위의 한 줄 상태 (표시만). 쓸 수 있는지 · 한 번에 진행할 수 있는지는 패널이 이미 정한 값을 그대로 받고, 여기서 다시 판단하지 않는다.
// 막힘 이유의 글은 runStartBlockReason(noticeRun.ts) · describeSendChoice(sendMode.ts)의 문구를 그대로 쓴다.
import type { NoticeRowView } from "./sendMode";

export type PanelTone = "ok" | "warn" | "err" | "info";

export interface PanelStatus {
  tone: PanelTone;
  /** 맨 위에 크게 보이는 한 줄 */
  headline: string;
  /** 주 버튼 바로 옆에 보일 이유 (버튼이 막혔을 때만. 막히지 않았으면 null) */
  reason: string | null;
}

export interface PanelStatusInput {
  hasScope: boolean;
  targets: number;
  row: NoticeRowView;
  overlap: { kind: "idle" | "loading" | "ready" | "error"; reason?: string | null; message?: string };
  /** describeSendChoice가 낸 막힘 이유 */
  problems: readonly string[];
  /** 패널이 이미 정한 값 */
  canWrite: boolean;
  canRun: boolean;
  running: boolean;
  busy: boolean;
  /** runStartBlockReason의 결과 */
  runBlock: string | null;
  /** 검수 확정 게이트(noticeGate.ts)가 낸 이유. 막히지 않았으면 빈 값 */
  reviewGate?: string;
}

/** 실행 요청 · 결과안내 상태에 따른 막힘 머리글. 이유 글은 runStartBlockReason이 낸 것을 그대로 쓴다 */
function runBlockHeadline(row: Extract<NoticeRowView, { kind: "ready" }>): string {
  if (row.runRequest) return "실행 요청이 걸려 있어 지금은 진행할 수 없습니다";
  switch (row.status) {
    case "승인요청": return "이 회차는 승인 대기 중이라 지금은 발송할 수 없습니다";
    case "예약됨": return "이 회차는 예약이 걸려 있어 지금은 발송할 수 없습니다";
    case "발송중": return "이 회차는 발송 중이라 지금은 다시 진행할 수 없습니다";
    case "앱쓰기중": return "다른 곳에서 목록에 쓰는 중이라 지금은 진행할 수 없습니다";
    default: return `결과안내 상태가 「${row.status}」라 한 번에 진행할 수 없습니다`;
  }
}

export function panelStatus(i: PanelStatusInput): PanelStatus {
  if (!i.hasScope) return { tone: "warn", headline: "발송 범위(분야)를 먼저 고르세요", reason: "분야를 고르면 그 안내 건의 상태를 읽습니다" };
  if (i.row.kind === "loading") return { tone: "info", headline: "목록에서 현재 상태를 읽는 중입니다", reason: "읽는 동안은 쓸 수 없습니다" };
  if (i.row.kind === "error") return { tone: "err", headline: "목록을 읽지 못해 지금은 쓸 수 없습니다", reason: i.row.message };
  if (i.busy) return { tone: "info", headline: "진행 중입니다", reason: null };
  if (i.running) return { tone: "info", headline: "이 안내 건은 이 화면에서 진행 중입니다. 끝날 때까지 기다리세요", reason: null };
  if (i.reviewGate) return { tone: "warn", headline: "검수가 확정되지 않아 지금은 발송할 수 없습니다", reason: i.reviewGate };
  if (i.runBlock) return { tone: "warn", headline: runBlockHeadline(i.row), reason: i.runBlock };
  if (i.targets === 0) return { tone: "warn", headline: "이 범위에는 쓸 대상자가 없습니다", reason: "쓸 대상자가 없습니다" };
  if (i.overlap.kind === "loading") return { tone: "info", headline: "다른 안내 건과 겹치는지 읽는 중입니다", reason: "읽는 동안은 쓸 수 없습니다" };
  if (i.overlap.kind === "error") return { tone: "err", headline: "겹침을 확인하지 못해 지금은 쓸 수 없습니다", reason: i.overlap.message ?? null };
  if (i.overlap.kind === "ready" && i.overlap.reason) return { tone: "err", headline: "다른 안내 건과 대상자가 겹쳐 지금은 쓸 수 없습니다", reason: i.overlap.reason };
  if (!i.canWrite) return { tone: "warn", headline: "발송 방식을 정하면 진행할 수 있습니다", reason: i.problems[0] ?? "발송 방식을 고르세요" };
  if (i.canRun) return { tone: "ok", headline: "승인 요청까지 진행할 수 있습니다 (승인은 승인자가 합니다)", reason: null };
  return { tone: "warn", headline: "지금은 한 번에 진행할 수 없습니다", reason: null };
}
