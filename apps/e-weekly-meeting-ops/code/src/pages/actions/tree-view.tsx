import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Action } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { IssueKey, Person, PriorityIcon, StatusLozenge } from "@/components/kit";
import { DueLabel, LinkCount } from "./shared";

const GRID = "minmax(320px,1fr) 200px 76px 128px 96px";

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2.5" title={`${pct}%`}>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-sunken">
        <div className="h-full rounded-full bg-st-done-dot transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
      <span className="tabular whitespace-nowrap text-caption text-fg-muted">
        <span className="font-semibold text-fg-subtle">{done}/{total}</span> 완료
      </span>
    </div>
  );
}

function Cells({ a }: { a: Action }) {
  return (
    <>
      <div className="px-2"><StatusLozenge status={a.status} /></div>
      <div className="min-w-0 px-2"><Person name={a.owner} size={20} /></div>
      <div className="px-2"><DueLabel a={a} compact /></div>
    </>
  );
}

export function TreeView({ rows, all }: { rows: Action[]; all: Action[] }) {
  const openAction = useApp((s) => s.openAction);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const tree = useMemo(() => {
    const visible = new Set(rows.map((a) => a.key));
    const topKeys = new Set(all.filter((a) => !a.parent).map((a) => a.key));
    return all
      .filter((a) => topKeys.has(a.key))
      .map((p) => {
        const kids = all.filter((c) => c.parent === p.key).sort((x, y) => x.key.localeCompare(y.key));
        const shownKids = kids.filter((c) => visible.has(c.key));
        return { p, kids, shownKids, selfMatch: visible.has(p.key) };
      })
      .filter((n) => n.selfMatch || n.shownKids.length > 0);
  }, [rows, all]);

  const expandable = tree.filter((n) => n.shownKids.length > 0).map((n) => n.p.key);
  const allCollapsed = expandable.length > 0 && expandable.every((k) => collapsed.has(k));
  const childTotal = tree.reduce((s, n) => s + n.shownKids.length, 0);

  const toggle = (k: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <div className="flex h-10 items-center justify-between gap-2 border-b border-line bg-sunken px-3">
        <span className="text-caption text-fg-muted">
          상위 <span className="tabular font-semibold text-fg-subtle">{tree.length}</span>
          <span className="mx-1.5 text-fg-faint">·</span>
          하위 <span className="tabular font-semibold text-fg-subtle">{childTotal}</span>
        </span>
        <button type="button" disabled={expandable.length === 0}
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(expandable))}
          className="inline-flex h-7 items-center gap-1.5 rounded-ctl px-2 text-caption font-medium text-fg-subtle hover:bg-hover hover:text-fg disabled:opacity-50">
          {allCollapsed ? <ChevronsUpDown className="size-4" /> : <ChevronsDownUp className="size-4" />}
          {allCollapsed ? "모두 펼치기" : "모두 접기"}
        </button>
      </div>

      <div className="overflow-x-auto">
        <div className="min-w-[860px] text-body">
          <div className="grid h-9 items-center border-b border-line text-caption font-medium text-fg-muted" style={{ gridTemplateColumns: GRID }}>
            <div className="pl-11 pr-2">제목</div>
            <div className="px-2">하위 진행률</div>
            <div className="px-2">상태</div>
            <div className="px-2">담당</div>
            <div className="px-2">기한</div>
          </div>

          {tree.map(({ p, kids, shownKids, selfMatch }) => {
            const open = !collapsed.has(p.key);
            const done = kids.filter((c) => c.status === "완료").length;
            return (
              <div key={p.key} className="border-b border-hairline last:border-b-0">
                <div role="row" onClick={() => openAction(p.key)}
                  className="grid h-row cursor-pointer items-center hover:bg-hover" style={{ gridTemplateColumns: GRID }}>
                  <div className="flex min-w-0 items-center gap-2 pl-3 pr-2">
                    {shownKids.length > 0 ? (
                      <button type="button" aria-label={open ? "접기" : "펼치기"} aria-expanded={open}
                        onClick={(e) => { e.stopPropagation(); toggle(p.key); }}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-tag text-fg-muted hover:bg-hover hover:text-fg">
                        <ChevronDown className={cn("size-4 transition-transform duration-150", !open && "-rotate-90")} />
                      </button>
                    ) : <span className="size-6 shrink-0" />}
                    <PriorityIcon p={p.priority} />
                    <IssueKey k={p.key} />
                    <span className={cn("truncate fw-head", selfMatch ? "text-fg" : "text-fg-muted")}>{p.title}</span>
                    {kids.length > 0 && (
                      <span className="tabular shrink-0 rounded-tag bg-sunken px-1.5 text-caption font-medium text-fg-muted">{kids.length}</span>
                    )}
                    <LinkCount k={p.key} />
                  </div>
                  <div className="px-2">
                    {kids.length > 0 ? <Progress done={done} total={kids.length} /> : <span className="text-caption text-fg-faint">하위 없음</span>}
                  </div>
                  <Cells a={p} />
                </div>

                <AnimatePresence initial={false}>
                  {open && shownKids.length > 0 && (
                    <motion.div
                      key="kids"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                      className="relative overflow-hidden"
                    >
                      <span aria-hidden className="pointer-events-none absolute bottom-[calc(var(--row-h)/2)] left-6 top-0 border-l border-hairline" />
                      {shownKids.map((c) => (
                        <div key={c.key} role="row" onClick={() => openAction(c.key)}
                          className="grid h-row cursor-pointer items-center hover:bg-hover" style={{ gridTemplateColumns: GRID }}>
                          <div className="relative flex min-w-0 items-center gap-2 pl-14 pr-2">
                            <span aria-hidden className="pointer-events-none absolute left-6 top-1/2 w-5 border-t border-hairline" />
                            <PriorityIcon p={c.priority} />
                            <IssueKey k={c.key} />
                            <span className={cn("truncate", c.status === "완료" ? "text-fg-muted" : "text-fg")}>{c.title}</span>
                            <LinkCount k={c.key} />
                          </div>
                          <div className="px-2" />
                          <Cells a={c} />
                        </div>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
