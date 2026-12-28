import { ORG, DIVISIONS, TODAY, daysLeft, isOverdue, mmdd, type Action, type Status } from "@/lib/mock";

/** 표시 순서 — 완료 → 진행 → 대기 → 지연 */
export const BATTERY_ORDER: Status[] = ["완료", "진행", "대기", "지연"];
export const WEEK_END = "2026-12-14";
/** 지난주 스냅샷 기준일 (12-01 회의 직전) */
const PREV_CUTOFF = "2026-12-01";

export const isLate = (a: Action) => a.status === "지연" || isOverdue(a);

export function countBy(list: Action[]) {
  const m: Record<Status, number> = { 대기: 0, 진행: 0, 완료: 0, 지연: 0 };
  list.forEach((a) => { m[a.status] += 1; });
  return m;
}

export const batteryParts = (list: Action[]) => {
  const c = countBy(list);
  return BATTERY_ORDER.map((status) => ({ status, n: c[status] }));
};

export const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

/** 지난주(12-01 이전) 시점의 완료율 — 생성일·완료일 기준 재구성 */
export function prevCompletionRate(list: Action[]) {
  const existed = list.filter((a) => a.created < PREV_CUTOFF);
  const done = existed.filter((a) => a.status === "완료" && a.updated < PREV_CUTOFF);
  return pct(done.length, existed.length);
}

export function teamLoad(list: Action[]) {
  return DIVISIONS.flatMap((d) => ORG[d]).map((team) => {
    const mine = list.filter((a) => a.team === team && a.status !== "완료");
    const late = mine.filter(isLate).length;
    return { team, open: mine.length, late, onTrack: mine.length - late };
  }).sort((a, b) => b.late - a.late || b.open - a.open);
}

export function ownerLoad(list: Action[]) {
  const owners = [...new Set(list.map((a) => a.owner))];
  return owners.map((owner) => {
    const mine = list.filter((a) => a.owner === owner);
    const open = mine.filter((a) => a.status !== "완료");
    return { owner, team: mine[0]?.team ?? "", open: open.length, late: open.filter(isLate).length, parts: batteryParts(mine) };
  }).filter((o) => o.open > 0).sort((a, b) => b.open - a.open || b.late - a.late);
}

/** 기한 경과 + 이번 주(~12-14) 마감, 미완료만 */
export function dueThisWeek(list: Action[]) {
  return list
    .filter((a) => a.status !== "완료" && a.due <= WEEK_END)
    .sort((a, b) => a.due.localeCompare(b.due) || a.key.localeCompare(b.key));
}

export function dueLabel(a: Action): { text: string; tone: "late" | "today" | "soon" | "normal" } {
  const d = daysLeft(a.due);
  if (a.status !== "완료" && d < 0) return { text: `D+${-d}`, tone: "late" };
  if (d === 0) return { text: "오늘", tone: "today" };
  return { text: `D-${d}`, tone: d <= 2 ? "soon" : "normal" };
}

export type FeedKind = "done" | "late" | "created" | "progress";
export interface FeedItem { id: string; kind: FeedKind; at: string; who: string; key: string; title: string; text: string }

/** 원장 데이터에서 최근 활동 피드를 재구성 */
export function recentFeed(list: Action[], limit = 6): FeedItem[] {
  const items: FeedItem[] = [];
  list.forEach((a) => {
    if (a.status === "완료") {
      // 오늘(데모 중) 완료 처리된 건은 회의 직후 시각으로 표기
      const time = a.updated === TODAY ? "12:05" : "17:30";
      items.push({ id: `${a.key}-done`, kind: "done", at: `${mmdd(a.updated)} ${time}`, who: a.owner, key: a.key, title: a.title, text: "상태를 완료로 변경" });
    } else if (isLate(a)) {
      items.push({ id: `${a.key}-late`, kind: "late", at: "12-06 09:00", who: "Power Automate", key: a.key, title: a.title, text: `기한 경과, 지시자(${a.by})에게 알림` });
    } else if (a.status === "진행" && a.updated >= "2026-12-05") {
      items.push({ id: `${a.key}-prog`, kind: "progress", at: `${mmdd(a.updated)} 14:20`, who: a.owner, key: a.key, title: a.title, text: "진행 상황 공유" });
    }
    if (a.created === TODAY) {
      items.push({ id: `${a.key}-new`, kind: "created", at: `${mmdd(a.created)} 11:40`, who: a.by, key: a.key, title: a.title, text: "회의에서 확정, 원장 등록" });
    }
  });
  return items.sort((x, y) => y.at.localeCompare(x.at) || y.key.localeCompare(x.key)).slice(0, limit);
}

export const relTime = (at: string) => {
  const [md, hm] = at.split(" ");
  const d = daysLeft(`2026-${md}`);
  if (d === 0) return `오늘 ${hm}`;
  if (d === -1) return `어제 ${hm}`;
  return `${md.replace("-", ".")} ${hm}`;
};
