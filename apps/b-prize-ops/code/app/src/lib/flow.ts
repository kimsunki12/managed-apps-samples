import type { AllocRow, EventType, LogEntry, PrizeEvent, Status, Tag } from "../types";
import { getToday, missingFor } from "./rules";
import { correctionBlocks } from "./correction";

export type LaneKind = "my" | "ai" | "done";

export interface Lane {
  key: string;
  kind: LaneKind;
  owner: string;
  desc: string;
  statuses: Status[];
}

export const LANES: Lane[] = [
  { key: "정보 입력", kind: "my", owner: "검토 필요", desc: "필수 정보 입력 후 승인", statuses: ["메일수신", "정보입력대기"] },
  { key: "배분 계산", kind: "ai", owner: "AI 처리", desc: "극장별 배분 수량 산출", statuses: ["배분중"] },
  { key: "배분 검수", kind: "my", owner: "검토 필요", desc: "배분 수량 확인·수정 후 승인", statuses: ["배분안검수"] },
  { key: "COS 등록", kind: "ai", owner: "AI 처리", desc: "COS 자동 등록", statuses: ["COS등록대기", "COS등록중"] },
  { key: "가이드 검수", kind: "my", owner: "검토 필요", desc: "업무가이드 확인 후 현장 전송", statuses: ["업무가이드생성중", "업무가이드검수"] },
  { key: "완료", kind: "done", owner: "최근 7일", desc: "현장 공지 완료 · 해당 없음 종료", statuses: ["완료", "해당없음"] },
];

export const ISSUE: Status[] = ["오류", "보류"];

// 사람이 처리해야 하는 상태 (업무가이드생성중은 가이드 레인에 있지만 AI 처리)
export const MY_STATUSES: Status[] = ["정보입력대기", "배분안검수", "업무가이드검수"];
export const AI_STATUSES: Status[] = ["메일수신", "배분중", "COS등록대기", "COS등록중", "업무가이드생성중"];

export const STEPS = ["메일 수신", "정보 입력", "배분 계산", "배분 검수", "COS 등록", "가이드 검수", "완료"];

const STEP_OF: Record<Status, number> = {
  메일수신: 0, 정보입력대기: 1, 배분중: 2, 배분안검수: 3, COS등록대기: 4, COS등록중: 4,
  업무가이드생성중: 5, 업무가이드검수: 5, 완료: 7, 오류: -1, 보류: -1, 해당없음: 7,
};

export const stepIndex = (s: Status) => STEP_OF[s];

export const STATUS_LABEL: Record<Status, Tag> = {
  메일수신: { tone: "t-ai", text: "메일 분석 중", spin: true },
  정보입력대기: { tone: "t-red", text: "● 정보 입력 대기" },
  배분중: { tone: "t-ai", text: "배분 계산 중", spin: true },
  배분안검수: { tone: "t-red", text: "● 배분 검수 대기" },
  COS등록대기: { tone: "t-ai", text: "COS 등록 대기", spin: true },
  COS등록중: { tone: "t-ai", text: "COS 등록 중", spin: true },
  업무가이드생성중: { tone: "t-ai", text: "업무가이드 생성 중", spin: true },
  업무가이드검수: { tone: "t-red", text: "● 업무가이드 검수 대기" },
  완료: { tone: "t-ok", text: "✓ 완료" },
  오류: { tone: "t-amb", text: "⚠ 오류" },
  보류: { tone: "t-gray", text: "보류" },
  해당없음: { tone: "t-gray", text: "해당 없음" },
};

export function cardTag(e: PrizeEvent): Tag {
  if (e.note) return e.note;
  switch (e.status) {
    case "메일수신": return { tone: "t-ai", text: "메일 분석 중", spin: true };
    case "정보입력대기": {
      const n = missingFor(e, "alloc").length;
      if (n) return { tone: "t-red", text: `${n}개 입력` };
      if (e.missing?.includes("경품이미지") && !e.imageUrl) return { tone: "t-red", text: "이미지 없음" };
      return { tone: "t-red", text: "확인 후 승인" };
    }
    case "배분중": return { tone: "t-ai", text: "계산 중", spin: true };
    case "배분안검수": return { tone: "t-red", text: "배분 검수" };
    case "COS등록대기": return { tone: "t-ai", text: "등록 대기", spin: true };
    case "COS등록중": return { tone: "t-ai", text: "등록 중", spin: true };
    case "업무가이드생성중": return { tone: "t-ai", text: "가이드 생성 중", spin: true };
    case "업무가이드검수": return { tone: "t-red", text: "가이드 확인" };
    case "완료": return { tone: "t-ok", text: "현장 공지 완료" };
    case "오류": return { tone: "t-amb", text: "⚠ 다시 시도 필요" };
    case "보류": return { tone: "t-gray", text: "보류" };
    case "해당없음": return { tone: "t-gray", text: "해당 없음 종료" };
  }
}

const DAY = 86400000;
const toDate = (s: string) => new Date(s + "T00:00:00");
export const daysFromToday = (s: string) => Math.round((toDate(s).getTime() - toDate(getToday()).getTime()) / DAY);

export function dday(e: PrizeEvent): { text: string; hot: boolean } | null {
  if (e.status === "완료" || e.status === "해당없음" || ISSUE.includes(e.status)) return null;
  const d = daysFromToday(e.start);
  const mine = MY_STATUSES.includes(e.status);
  if (d <= 0 && daysFromToday(e.end) >= 0) return { text: "진행중", hot: mine };
  if (d > 0) return { text: `D-${d}`, hot: mine && d <= 14 };
  return null;
}

export const fmtPeriod = (e: PrizeEvent) => `${e.start.slice(5).replace("-", ".")} – ${e.end.slice(5).replace("-", ".")}`;
export const fmtQty = (e: PrizeEvent) => (e.qty == null ? "상영 전 지점" : `${e.qty.toLocaleString()}개`);
export const shortType = (e: PrizeEvent) => (e.type === "전사대상" ? "전사" : e.type === "단독개봉" ? "단독" : "얼터");

export interface Action {
  label: string;
  next: Status;
}

/** 배분 검수에서 합계(sum, 제외 행 뺀 확정 수량)가 메일 수량과 다르면 승인·COS 등록 막음 (검토 6번) */
export const sumBlocks = (e: PrizeEvent, sum?: number | null) =>
  sum != null && e.status === "배분안검수" && e.type !== "얼터" && !!e.qty && sum !== e.qty;

// 승인 버튼: 현재 상태에서 다음 상태로. sum = 지금 배분표 합계 (배분 검수 화면에서 넘김)
export function primaryAction(e: PrizeEvent, sum?: number | null): Action | null {
  if (correctionBlocks(e)) return null;
  if (sumBlocks(e, sum)) return null;
  switch (e.status) {
    case "정보입력대기":
      return e.type === "얼터"
        ? { label: "승인하고 COS 등록 →", next: "COS등록대기" }
        : { label: "승인하고 배분 시작 →", next: "배분중" };
    case "배분안검수": return { label: "배분 승인하고 COS 등록 →", next: "COS등록대기" };
    case "업무가이드검수": return { label: "승인하고 현장 공지 →", next: "완료" };
    case "오류": return { label: "다시 시도", next: "배분중" };
    case "보류": return { label: "보류 해제", next: "정보입력대기" };
    default: return null;
  }
}

// ---------- 승인 전 검사 (배분 로직 검토 6·12·13번) ----------
// block = 승인 막음, confirm = 한 번 더 눌러야 진행
export interface Gate { block: string[]; confirm: string[] }

export interface GateCtx {
  type?: EventType;
  // 배분 합계(제외 행 뺀 확정 수량)와 메일 수량
  sum?: number | null;
  qty?: number | null;
  start?: string;
  end?: string;
  // 대상 영화 개봉일
  releases?: string[];
  range?: { over: string[]; under: string[] };
  today?: string;
}

const n = (v: number) => v.toLocaleString();
const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} 외 ${list.length - 3}곳` : list.join(", "));

export const sumGapText = (sum: number, qty: number) => `합계 ${n(sum)} / 메일 수량 ${n(qty)}, ${n(Math.abs(sum - qty))}장 차이`;

const isDay = (s?: string): s is string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
};

/** 이벤트 날짜 검사: 형식 오류·시작 > 종료는 막고, 기간 지남·개봉 전 시작은 한 번 더 확인 (검토 13번) */
export function dateCheck(start?: string, end?: string, releases: string[] = [], today = getToday()): Gate {
  const g: Gate = { block: [], confirm: [] };
  if (!start || !end) return g;
  if (!isDay(start) || !isDay(end)) { g.block.push(`날짜 형식 오류 (${start} ~ ${end})`); return g; }
  if (start > end) g.block.push(`시작일이 종료일보다 늦음 (${start} > ${end})`);
  else if (end < today) g.confirm.push(`기간 지남 (종료 ${end})`);
  const rel = releases.filter(isDay).sort()[0];
  if (rel && start < rel) g.confirm.push(`개봉일(${rel}) 전 시작 (${start})`);
  return g;
}

/** 최소·최대 수량을 벗어난 극장 (제외·0 행 빼고). 최대 0·없음 = 제한 없음 */
export function rangeIssues(rows: AllocRow[], excluded: Set<number>, bounds: (r: AllocRow) => { lo: number; hi: number | null }) {
  const over: string[] = [];
  const under: string[] = [];
  rows.forEach((r, i) => {
    if (excluded.has(i) || !(r.qty > 0)) return;
    const { lo, hi } = bounds(r);
    if (hi && r.qty > hi) over.push(r.name);
    else if (lo > 0 && r.qty < lo) under.push(r.name);
  });
  return { over, under };
}

const DATE_FROM: Status[] = ["정보입력대기", "배분안검수", "오류"];

/** 승인(상태 이동) 전 검사. 저장(next 없음)·가이드 승인·보류 해제는 검사 안 함 */
export function approvalGate(e: PrizeEvent, next: Status | null | undefined, ctx: GateCtx): Gate {
  const g: Gate = { block: [], confirm: [] };
  if (!next || next === e.status) return g;
  const type = ctx.type ?? e.type;
  if ((next === "배분중" || next === "COS등록대기") && DATE_FROM.includes(e.status)) {
    const d = dateCheck(ctx.start ?? e.start, ctx.end ?? e.end, ctx.releases, ctx.today);
    g.block.push(...d.block);
    g.confirm.push(...d.confirm);
  }
  if (next === "COS등록대기" && e.status !== "정보입력대기" && type !== "얼터") {
    if (ctx.sum != null && ctx.qty && ctx.sum !== ctx.qty) g.block.push(`${sumGapText(ctx.sum, ctx.qty)} · 합계를 메일 수량에 맞춰야 승인`);
    if (ctx.range?.over.length) g.confirm.push(`최대 수량 초과 ${ctx.range.over.length}곳 (${names(ctx.range.over)})`);
    if (ctx.range?.under.length) g.confirm.push(`최소 수량 미만 ${ctx.range.under.length}곳 (${names(ctx.range.under)})`);
  }
  return g;
}

/**
 * 배분 스킬 경고: 배분중 → 배분안검수 이력(ActivityLog Detail "사이트 N개 / … / 경고: A; B; C")의 경고 부분.
 * 가장 최근 배분 결과만 봄 (다시 배분하면 새 이력)
 */
export function allocWarnings(log: LogEntry[]): string[] {
  const l = [...log].reverse().find((x) => x.to === "배분안검수" && x.from !== "배분안검수");
  if (!l) return [];
  const move = ` · ${l.from ?? ""} → ${l.to ?? ""}`;
  const text = l.text.endsWith(move) ? l.text.slice(0, -move.length) : l.text;
  const at = text.search(/경고\s*[:：]/);
  if (at < 0) return [];
  return text.slice(at).replace(/^경고\s*[:：]\s*/, "")
    .split(/\s*;\s*|\n+/)
    .map((w) => w.trim())
    .filter((w) => w && !/^(없음|-|0개)$/.test(w));
}

// 목업용: AI 단계 자동 진행
export const AUTO_NEXT: Partial<Record<Status, { next: Status; ms: number }>> = {
  배분중: { next: "배분안검수", ms: 4000 },
  COS등록대기: { next: "COS등록중", ms: 2000 },
  COS등록중: { next: "업무가이드생성중", ms: 3000 },
  업무가이드생성중: { next: "업무가이드검수", ms: 3000 },
};
