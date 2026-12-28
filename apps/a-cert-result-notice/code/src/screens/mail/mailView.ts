// ④ 메일 발송 화면에서만 쓰는 표시 계산 (그리기만. 쓰기 · 승인 · 발송 보호 판단은 NoticeListPanel · data/noticeLists가 그대로 한다)
import { isBounceRow, type CheckItem, type OpsRecipient } from "../../domain/operationsStatus.ts";
import type { AddressProblem } from "./addressCheck.ts";

export type Tone = "ok" | "warn" | "err" | "none";

export interface ModeBand {
  tone: "test" | "prod" | "unknown";
  title: string;
  detail: string;
}

/** 모드를 아직 모르거나(읽는 중) 읽지 못했을 때의 띠. 어느 쪽으로도 짐작하지 않는다 */
export function unknownModeBand(failed: string | null): ModeBand {
  return failed
    ? { tone: "unknown", title: failed, detail: "「관리」 탭 설정을 다시 읽을 때까지 목록 쓰기 · 승인 요청을 하지 않습니다." }
    : { tone: "unknown", title: "테스트 모드 여부를 확인하는 중입니다", detail: "확인되기 전에는 목록 쓰기 · 승인 요청을 하지 않습니다." };
}

/** 맨 위 띠. 시험 모드면 실제 응시자에게 가지 않는다는 것을, 운영 모드면 실제로 몇 명에게 가는지를 크게 보인다 */
export function modeBand(testMode: boolean, mailboxes: readonly string[], people: number): ModeBand {
  if (testMode) {
    const n = mailboxes.length;
    const where = n === 0 ? "시험 사서함(비어 있음)" : n === 1 ? mailboxes[0] : `${mailboxes[0]} 등 시험 사서함 ${n}곳`;
    return {
      tone: "test",
      title: `시험 모드 · 실제 응시자에게는 가지 않고 ${where} 주소로만 갑니다`,
      detail: `받는 주소를 시험 사서함 ${n}곳으로 바꿔 씁니다. 안내 건마다 ${n}명까지만 쓰고, 나머지는 목록에 쓰지 않습니다.`,
    };
  }
  return {
    tone: "prod",
    title: `운영 모드 · 실제 응시자 ${people}명에게 발송됩니다`,
    detail: "승인자가 승인하면 각 응시자의 실제 주소로 나갑니다. 아래 받는 사람 표의 주소를 꼭 확인하세요.",
  };
}

/** 사람마다 대상자 행 하나. 같은 사람이 여러 행이면 「제외」가 아닌 첫 행을 쓴다 (운영 현황 계산과 같은 기준) */
export function indexRows(rows: readonly OpsRecipient[] | null | undefined): Map<string, OpsRecipient> {
  const out = new Map<string, OpsRecipient>();
  for (const r of rows ?? []) {
    const had = out.get(r.key);
    if (!had || (had.status === "제외" && r.status !== "제외")) out.set(r.key, r);
  }
  return out;
}

export interface Cell { text: string; tone: Tone; title?: string }

/** 주소 확인 결과(CheckResult). 목록을 읽지 못했거나 행이 없거나 아직 비었으면 「확인 전」 */
export function checkCell(row: OpsRecipient | undefined, loaded: boolean): Cell {
  if (!loaded) return { text: "확인 전", tone: "none", title: "대상자 목록을 아직 읽지 못했습니다" };
  if (!row) return { text: "확인 전", tone: "none", title: "아직 발송 목록에 쓰지 않았습니다" };
  if (row.check === undefined) return { text: "확인 불가", tone: "none", title: "검증 결과 열을 읽지 못했습니다" };
  const v = row.check.trim();
  if (!v) return { text: "확인 전", tone: "none", title: "검증을 아직 요청하지 않았습니다" };
  if (v.toUpperCase() === "OK") return { text: "OK", tone: "ok" };
  return { text: v.length > 40 ? `${v.slice(0, 39)}…` : v, tone: "err", title: v };
}

/** 발송 상태. 반송은 「오류」 중 사유가 「반송:」으로 시작하는 행 */
export function sendCell(row: OpsRecipient | undefined, loaded: boolean): Cell {
  if (!loaded) return { text: "—", tone: "none" };
  if (!row) return { text: "목록 쓰기 전", tone: "none" };
  if (isBounceRow(row)) return { text: "반송", tone: "err", title: row.errorMessage };
  switch (row.status) {
    case "발송완료": return { text: "발송완료", tone: "ok", title: row.sentAt };
    case "오류": return { text: "실패", tone: "err", title: row.errorMessage };
    case "확인필요": return { text: "확인필요", tone: "err", title: row.errorMessage };
    case "발송중": return { text: "발송중", tone: "warn" };
    case "대기": return { text: "대기", tone: "none" };
    case "제외": return { text: "제외", tone: "none" };
    default: return { text: row.status || "(비어 있음)", tone: "warn" };
  }
}

/** 링크 칸 있음 · 없음. 대상자 행의 값이 있으면 그것을, 없으면 저장된 PDF · 해설지 목록으로 본다. 둘 다 모르면 null(확인 불가) */
export function linkFlag(rowValue: boolean | undefined, fallback: boolean | null): boolean | null {
  return rowValue ?? fallback;
}

export type PersonFilter = "all" | "problem" | "failed";

export interface PersonView {
  address: AddressProblem | null;
  check: Cell;
  send: Cell;
  pdf: boolean | null;
  explanation: boolean | null;
}

/** 「문제 있는 사람만」: 주소 점검 문제 · 검증 오류 · 링크 없음 · 반송 · 실패 · 확인필요 */
export function isProblem(p: PersonView): boolean {
  return !!p.address || p.check.tone === "err" || p.pdf === false || p.explanation === false || p.send.tone === "err";
}

/** 「발송 뒤 실패 · 반송」 */
export const isFailed = (p: PersonView): boolean => p.send.tone === "err";

export function passes(filter: PersonFilter, p: PersonView): boolean {
  return filter === "all" || (filter === "problem" ? isProblem(p) : isFailed(p));
}

/** 1단계(점검)에서 보는 항목: 목록을 쓰기 전에 끝나 있어야 하는 것 */
export const PRE_IDS: readonly CheckItem["id"][] = ["run", "review", "hold", "pdf", "monito", "explanation"];
/** 3단계(승인 요청) 뒤에 보는 항목: 목록을 쓴 뒤에야 알 수 있는 것 */
export const AFTER_WRITE_IDS: readonly CheckItem["id"][] = ["recipients", "check", "mailLinks", "overlap", "notice"];

export type FixTarget = "status" | "review" | "upload" | "explanation" | "step3" | "step4";

/** 할 일이 남은 항목 옆 「고치러 가기」 단추가 가는 곳과 글 */
export function fixTarget(id: CheckItem["id"]): { to: FixTarget; label: string } {
  switch (id) {
    case "run": return { to: "status", label: "처리 현황 보기" };
    case "review": case "hold": case "pdf": return { to: "review", label: "검수 화면으로" };
    case "monito": return { to: "upload", label: "원본 자료 확인" };
    case "explanation": return { to: "explanation", label: "해설지 링크 넣기" };
    case "send": return { to: "step4", label: "발송 결과 보기" };
    default: return { to: "step3", label: "승인 요청 단계로" };
  }
}

export type StepState = "done" | "now" | "todo";

/** 흐름 4단계의 진행 표시 (표시만. 승인 요청 단추가 눌리는지는 패널의 기존 조건이 정한다) */
export function stepStates(input: { preOk: boolean; chosen: boolean; requested: boolean; sent: boolean }): [StepState, StepState, StepState, StepState] {
  const done = [input.preOk, input.chosen, input.requested, input.sent];
  const first = done.findIndex((d) => !d);
  return done.map((d, i) => (d ? "done" : i === first ? "now" : "todo")) as [StepState, StepState, StepState, StepState];
}

/** 결과안내 상태가 승인 요청 이후 단계인가 */
export const isRequested = (status: string | undefined): boolean => ["승인요청", "예약됨", "발송중", "발송종료"].includes(status ?? "");

/** 보내는 주소 출처 칩 */
export const senderSourceText = (source: "saved" | "default"): string => (source === "default" ? "앱 기본값" : "관리에서 바꿈");
