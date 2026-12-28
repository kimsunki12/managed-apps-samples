import { useMemo, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { STATUSES, type Action, type Status } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { IssueKey, OrgDot, Person, PriorityIcon, StatusLozenge, statusDot } from "@/components/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { DueLabel, GROUP_ORDER, LinkCount, PRIORITY_RANK, ParentHint, meetingLabel } from "./shared";

const STATUS_RANK: Record<Status, number> = { 지연: 0, 진행: 1, 대기: 2, 완료: 3 };
const GRID = "36px 84px minmax(260px,1fr) 76px 120px 104px 64px 92px 112px 64px";

const col = createColumnHelper<Action>();
const columns = [
  col.display({ id: "select", header: "", enableSorting: false }),
  col.accessor("key", { header: "키", sortingFn: (a, b) => Number(a.original.key.slice(4)) - Number(b.original.key.slice(4)) }),
  col.accessor("title", { header: "제목" }),
  col.accessor("status", { header: "상태", sortingFn: (a, b) => STATUS_RANK[a.original.status] - STATUS_RANK[b.original.status] }),
  col.accessor("owner", { header: "담당" }),
  col.accessor("team", { header: "조직" }),
  col.accessor((a) => PRIORITY_RANK[a.priority], { id: "priority", header: "우선", sortDescFirst: true }),
  col.accessor("due", { header: "기한" }),
  col.accessor("by", { header: "지시자" }),
  col.accessor("meeting", { header: "회의" }),
];

export function TableView({ rows: data }: { rows: Action[] }) {
  const openAction = useApp((s) => s.openAction);
  const setStatus = useApp((s) => s.setStatus);
  const [sorting, setSorting] = useState<SortingState>([{ id: "due", desc: false }]);
  const [collapsed, setCollapsed] = useState<Set<Status>>(() => new Set<Status>(["완료"]));
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (r) => r.key,
  });

  const sortedRows = table.getRowModel().rows;
  const groups = useMemo(
    () => GROUP_ORDER.map((s) => ({ status: s, rows: sortedRows.filter((r) => r.original.status === s) })).filter((g) => g.rows.length > 0),
    [sortedRows],
  );

  const visibleKeys = data.map((a) => a.key);
  const selCount = visibleKeys.filter((k) => selected.has(k)).length;
  const allState: boolean | "indeterminate" = selCount === 0 ? false : selCount === visibleKeys.length ? true : "indeterminate";

  const toggleGroup = (s: Status) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });
  const toggleRow = (k: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const bulkStatus = (s: Status) => {
    const keys = visibleKeys.filter((k) => selected.has(k));
    keys.forEach((k) => setStatus(k, s));
    toast.success(`${keys.length}건 → ${s}`, { description: "선택한 Action의 상태를 변경했습니다." });
    setSelected(new Set());
  };

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      {selCount > 0 && (
        <div className="flex h-10 items-center gap-2 border-b border-line bg-selected px-3 text-body">
          <span className="font-semibold text-selected-fg"><span className="tabular">{selCount}</span>건 선택됨</span>
          <span className="mx-1 h-4 w-px bg-line" />
          <span className="text-fg-muted">상태 변경</span>
          {STATUSES.map((s) => (
            <button key={s} type="button" onClick={() => bulkStatus(s)}
              className="inline-flex h-7 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2 text-caption font-medium text-fg hover:bg-hover">
              <span className={cn("size-2 rounded-full", statusDot(s))} />
              {s}
            </button>
          ))}
          <button type="button" onClick={() => setSelected(new Set())}
            className="ml-auto inline-flex h-7 items-center gap-1 rounded-ctl px-2 text-caption font-medium text-fg-muted hover:bg-hover hover:text-fg">
            <X className="size-4" /> 선택 해제
          </button>
        </div>
      )}
      <div className="overflow-x-auto">
        <div role="table" className="-mb-px min-w-[1050px] text-body">
          {/* 열 머리 */}
          <div role="row" className="grid h-9 items-center border-b border-line bg-surface text-caption font-medium text-fg-muted" style={{ gridTemplateColumns: GRID }}>
            {table.getHeaderGroups()[0].headers.map((h) => {
              if (h.column.id === "select") {
                return (
                  <div key={h.id} role="columnheader" className="flex justify-center">
                    <Checkbox
                      aria-label="전체 선택"
                      checked={allState}
                      onCheckedChange={(v) => setSelected(v === true ? new Set(visibleKeys) : new Set())}
                    />
                  </div>
                );
              }
              const dir = h.column.getIsSorted();
              return (
                <div key={h.id} role="columnheader" className="min-w-0 px-2">
                  <button type="button" onClick={h.column.getToggleSortingHandler()}
                    className={cn("group -mx-1 inline-flex h-6 items-center gap-1 rounded-tag px-1 hover:bg-hover hover:text-fg", dir && "text-fg")}>
                    {flexRender(h.column.columnDef.header, h.getContext())}
                    {dir === "asc" ? <ArrowUp className="size-4 text-brand" />
                      : dir === "desc" ? <ArrowDown className="size-4 text-brand" />
                      : <ChevronsUpDown className="size-4 text-fg-faint opacity-0 group-hover:opacity-100" />}
                  </button>
                </div>
              );
            })}
          </div>

          {groups.map((g) => {
            const isCollapsed = collapsed.has(g.status);
            return (
              <div key={g.status} role="rowgroup">
                <button type="button" onClick={() => toggleGroup(g.status)} aria-expanded={!isCollapsed}
                  className="flex h-9 w-full items-center gap-2 border-b border-hairline bg-sunken px-3 text-left hover:bg-hover">
                  <ChevronDown className={cn("size-4 text-fg-muted transition-transform", isCollapsed && "-rotate-90")} />
                  <span className={cn("size-2 rounded-full", statusDot(g.status))} />
                  <span className="text-strong fw-head text-fg">{g.status}</span>
                  <span className="tabular text-body text-fg-muted">{g.rows.length}</span>
                </button>
                {!isCollapsed && g.rows.map((r) => {
                  const a = r.original;
                  const sel = selected.has(a.key);
                  return (
                    <div key={a.key} role="row" onClick={() => openAction(a.key)}
                      className={cn("group grid h-row cursor-pointer items-center border-b border-hairline",
                        sel ? "bg-selected" : "hover:bg-hover")}
                      style={{ gridTemplateColumns: GRID }}>
                      <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                        <Checkbox aria-label={`${a.key} 선택`} checked={sel} onCheckedChange={() => toggleRow(a.key)}
                          className={cn("transition-opacity", !sel && selCount === 0 && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} />
                      </div>
                      <div className="px-2"><IssueKey k={a.key} /></div>
                      <div className="flex min-w-0 items-center gap-2 px-2">
                        <span className={cn("truncate font-medium", a.status === "완료" ? "text-fg-muted" : "text-fg")}>{a.title}</span>
                        {a.parent && <ParentHint parent={a.parent} />}
                        <LinkCount k={a.key} />
                      </div>
                      <div className="px-2"><StatusLozenge status={a.status} /></div>
                      <div className="min-w-0 px-2"><Person name={a.owner} size={20} /></div>
                      <div className="min-w-0 truncate px-2"><OrgDot team={a.team} /></div>
                      <div className="px-2"><PriorityIcon p={a.priority} /></div>
                      <div className="px-2"><DueLabel a={a} /></div>
                      <div className="truncate px-2 text-fg-subtle">{a.by}</div>
                      <div className="tabular px-2 text-fg-faint">{meetingLabel(a.meeting)}</div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
