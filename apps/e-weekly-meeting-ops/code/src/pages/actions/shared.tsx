import { CornerDownRight, Link2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { LINKS, daysLeft, divOf, isOverdue, mmdd, type Action, type Division, type Status } from "@/lib/mock";

/** 데모 로그인 사용자 — "내 Action만" 필터 기준 */
export const ME = "박서준";

export type ViewMode = "table" | "board" | "tree";

export interface Filters {
  q: string;
  owners: string[];
  div: Division | "all";
  status: Status | "all";
  mine: boolean;
  lateOnly: boolean;
}

export const EMPTY_FILTERS: Filters = { q: "", owners: [], div: "all", status: "all", mine: false, lateOnly: false };

export const hasActiveFilter = (f: Filters) =>
  f.q.trim() !== "" || f.owners.length > 0 || f.div !== "all" || f.status !== "all" || f.mine || f.lateOnly;

export function matches(a: Action, f: Filters) {
  const q = f.q.trim().toLowerCase();
  if (q && !a.title.toLowerCase().includes(q) && !a.key.toLowerCase().includes(q)) return false;
  if (f.owners.length > 0 && !f.owners.includes(a.owner)) return false;
  if (f.div !== "all" && divOf(a.team) !== f.div) return false;
  if (f.status !== "all" && a.status !== f.status) return false;
  if (f.mine && a.owner !== ME) return false;
  if (f.lateOnly && !(a.status === "지연" || isOverdue(a))) return false;
  return true;
}

/** 표 그룹 순서 */
export const GROUP_ORDER: Status[] = ["지연", "진행", "대기", "완료"];

export const PRIORITY_RANK = { 상: 3, 중: 2, 하: 1 } as const;

/** "M-1201" → "12-01" */
export const meetingLabel = (id: string) => `${id.slice(2, 4)}-${id.slice(4, 6)}`;

/** 기한 — 지연 D+n(빨강), 3일 이내 D-n(주의), 완료는 흐리게 */
export function DueLabel({ a, className, compact = false }: { a: Action; className?: string; compact?: boolean }) {
  const d = daysLeft(a.due);
  const late = isOverdue(a);
  const soon = !late && a.status !== "완료" && d <= 3;
  return (
    <span
      className={cn(
        "tabular inline-flex items-center gap-1 whitespace-nowrap",
        late ? "font-medium text-st-late-fg" : soon ? "font-medium text-st-warn-fg" : a.status === "완료" ? "text-fg-faint" : "text-fg-subtle",
        className,
      )}
    >
      {mmdd(a.due)}
      {late && <span className="text-caption">D+{-d}</span>}
      {soon && !compact && <span className="text-caption">{d === 0 ? "D-Day" : `D-${d}`}</span>}
    </span>
  );
}

export function ParentHint({ parent }: { parent: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-caption text-fg-faint" title={`상위 ${parent}`}>
      <CornerDownRight className="size-4" strokeWidth={1.75} />
      <span className="tabular">상위 {parent}</span>
    </span>
  );
}

export function LinkCount({ k, className }: { k: string; className?: string }) {
  const n = LINKS[k]?.length ?? 0;
  if (!n) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-0.5 text-caption text-fg-muted", className)} title={`연결된 Action ${n}건`}>
      <Link2 className="size-4" strokeWidth={1.75} />
      <span className="tabular">{n}</span>
    </span>
  );
}
