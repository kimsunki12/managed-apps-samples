import type { PrizeEvent, Status } from "../types";
import { FIELD_BY_KEY, labelOf } from "../data/fields";
import { deptOf, isoWeek, makeEventKey } from "./deptKey";

// Events.CorrectionNote = 메일 접수 스킬이 쓰는 JSON 배열. field 없는 항목은 확인 질문(ask)
export type CorrState = "대기" | "반영" | "무시" | "확인";
export type CorrAct = "반영" | "무시" | "확인";

export interface CorrectionItem {
  field?: string;
  before?: string;
  after?: string;
  ask?: string;
  mailId?: string;
  receivedAt?: string;
  subject?: string;
  status: CorrState;
  at?: string;
}

export interface CorrectionGroup {
  key: string;
  mailId?: string;
  subject?: string;
  receivedAt?: string;
  items: { i: number; item: CorrectionItem }[];
}

type CorrEvent = Pick<PrizeEvent, "correction" | "correctionPending">;

const STATES: CorrState[] = ["대기", "반영", "무시", "확인"];
const str = (v: unknown) => (v == null || v === "" ? undefined : String(v));

function rawItems(raw?: string): Record<string, unknown>[] {
  const s = (raw ?? "").trim();
  if (!s) return [];
  try {
    const v: unknown = JSON.parse(s);
    if (v && typeof v === "object") return ([] as unknown[]).concat(v).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  } catch { /* JSON 이 아닌 메모는 확인 질문 1건으로 */ }
  return [{ ask: s, status: "대기" }];
}

export function parseCorrections(raw?: string): CorrectionItem[] {
  return rawItems(raw).map((x) => ({
    field: str(x.field),
    before: x.field == null ? undefined : String(x.before ?? ""),
    after: str(x.after),
    ask: str(x.ask),
    mailId: str(x.mailId),
    receivedAt: str(x.receivedAt),
    subject: str(x.subject),
    status: STATES.includes(x.status as CorrState) ? (x.status as CorrState) : "대기",
    at: str(x.at),
  }));
}

// 항목이 있으면 항목 상태가 기준. 칼럼 값만 '예'이고 내용이 없으면 그것도 대기
export function hasPendingCorrection(e: CorrEvent): boolean {
  const items = parseCorrections(e.correction);
  return items.length ? items.some((x) => x.status === "대기") : !!e.correctionPending;
}

// 정정 확인 전 승인 불가 (보류 해제는 막지 않음)
const BLOCK: Status[] = ["정보입력대기", "배분안검수", "업무가이드검수", "오류"];
export const correctionBlocks = (e: CorrEvent & Pick<PrizeEvent, "status">) => BLOCK.includes(e.status) && hasPendingCorrection(e);

export function pendingGroups(e: CorrEvent): CorrectionGroup[] {
  const items = parseCorrections(e.correction);
  const out: CorrectionGroup[] = [];
  items.forEach((item, i) => {
    if (item.status !== "대기") return;
    const key = item.mailId ?? item.subject ?? "-";
    let g = out.find((x) => x.key === key);
    if (!g) out.push((g = { key, mailId: item.mailId, subject: item.subject, receivedAt: item.receivedAt, items: [] }));
    g.items.push({ i, item });
  });
  if (!items.length && e.correctionPending) out.push({ key: "-", items: [] });
  return out;
}

// CorrectionNote 칼럼이 없을 때 스킬이 MissingFields 에 남기는 줄: "확인필요: 정정 Quantity 1000 → 1500 (메일#48)"
// 칼럼이 있으면 CorrectionPending 이 true/false 로 오므로 그때는 보지 않음
export const fallbackLines = (e: Pick<PrizeEvent, "missing" | "correction" | "correctionPending">) =>
  e.correction === undefined && e.correctionPending === undefined ? (e.missing ?? []).filter((m) => /^확인필요:\s*정정\s/.test(m)) : [];

export const canApply = (field?: string) => !!field && !!FIELD_BY_KEY[field];

const value = (field: string, v = "") => (field === "Quantity" ? v.replace(/[^\d]/g, "") : field.endsWith("Date") ? v.slice(0, 10) : v);

export const itemText = (x: CorrectionItem) =>
  x.field ? `${labelOf(x.field)} ${x.before || "(빈 값)"} → ${x.after ?? "(빈 값)"}` : x.ask ?? "정정 메일 확인";

export interface CorrResult {
  correction: string;
  correctionPending: boolean;
  fields: Record<string, string>;
  // 화면 입력칸에 바로 넣을 값
  applied: Record<string, string>;
  eventKey?: string;
  yearWeek?: string;
  detail: string;
  more: string;
}

// 고른 항목을 반영·무시·확인으로 표시. 반영이면 값도 바꿈 (영화·시작일·경품이 바뀌면 이벤트 키도)
export function resolveCorrection(e: PrizeEvent, idx: number[], act: CorrAct, now = new Date().toISOString()): CorrResult {
  const raws = rawItems(e.correction);
  const items = parseCorrections(e.correction);
  const applied: Record<string, string> = {};
  const done: CorrectionItem[] = [];
  for (const i of idx) {
    const it = items[i];
    if (!it || it.status !== "대기") continue;
    // 앱 입력칸에 없는 컬럼(유형·특별관 등)은 확인으로만 남기고 값은 직접 수정
    const st: CorrState = act === "반영" && !canApply(it.field) ? "확인" : act;
    raws[i] = { ...raws[i], status: st, at: now };
    done.push(it);
    if (st === "반영" && it.field) applied[it.field] = value(it.field, it.after);
  }
  // 칼럼이 '예'인데 항목이 없던 경우: 확인 1건으로 남김
  if (!items.length) raws.push({ ask: "정정 메일 확인", status: "확인", at: now });
  const fields = { ...e.fields, ...applied };
  const keyMoved = ["MovieTitle", "StartDate", "PrizeName"].some((k) => k in applied);
  const start = applied.StartDate ?? e.start;
  const key = makeEventKey(deptOf(e), applied.MovieTitle ?? e.title, start, applied.PrizeName ?? e.prize);
  const correction = JSON.stringify(raws);
  return {
    correction,
    correctionPending: parseCorrections(correction).some((x) => x.status === "대기"),
    fields,
    applied,
    eventKey: keyMoved && key !== e.eventKey ? key : undefined,
    yearWeek: "StartDate" in applied ? isoWeek(start) : undefined,
    detail: `정정 ${act}`,
    more: done.map((x) => `${itemText(x)}${x.mailId ? ` (메일#${x.mailId})` : ""}`).join(", "),
  };
}
