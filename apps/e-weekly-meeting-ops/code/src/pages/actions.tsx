import { useMemo, useState } from "react";
import { Columns3, Download, ListTree, Plus, SearchX, Table2 } from "lucide-react";
import { toast } from "sonner";
import { useApp } from "@/lib/store";
import { EmptyState, PageHeader, SegTabs } from "@/components/kit";
import { Toolbar } from "./actions/toolbar";
import { TableView } from "./actions/table-view";
import { BoardView } from "./actions/board-view";
import { TreeView } from "./actions/tree-view";
import { EMPTY_FILTERS, matches, type Filters, type ViewMode } from "./actions/shared";

export function ActionsPage() {
  const actions = useApp((s) => s.actions);
  const [view, setView] = useState<ViewMode>("table");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);

  const rows = useMemo(() => actions.filter((a) => matches(a, filters)), [actions, filters]);

  return (
    <div className="flex flex-col">
      <PageHeader
        crumbs={["주간회의 실행관리", "Action 원장"]}
        title="Action 원장"
        description={<>회의에서 확정된 지시 사항 · 총 <span className="tabular">{actions.length}</span>건</>}
        actions={
          <>
            <button type="button" onClick={() => toast("데모: CSV로 내보내기", { description: `현재 보기 ${rows.length}건` })}
              className="inline-flex h-ctl items-center gap-1.5 rounded-ctl border border-line bg-surface px-3 text-body font-medium text-fg hover:bg-hover">
              <Download className="size-4" /> 내보내기
            </button>
            <button type="button" onClick={() => toast("데모: 새 Action 양식")}
              className="inline-flex h-ctl items-center gap-1.5 rounded-ctl bg-brand px-3 text-body font-semibold text-brand-fg hover:bg-brand-hover">
              <Plus className="size-4" /> Action 만들기
            </button>
          </>
        }
      />

      <SegTabs<ViewMode>
        value={view}
        onChange={setView}
        items={[
          { value: "table", label: "표", icon: <Table2 className="size-4" /> },
          { value: "board", label: "보드", icon: <Columns3 className="size-4" /> },
          { value: "tree", label: "트리", icon: <ListTree className="size-4" /> },
        ]}
      />

      <Toolbar actions={actions} filters={filters} setFilters={setFilters} count={rows.length} view={view} />

      {rows.length === 0 ? (
        <div className="rounded-card border border-line bg-surface shadow-card">
          <EmptyState
            icon={<SearchX className="size-8" strokeWidth={1.5} />}
            title="조건에 맞는 Action이 없습니다"
            desc="검색어나 필터를 조정해 보세요."
          />
          <div className="-mt-4 flex justify-center pb-8">
            <button type="button" onClick={() => setFilters(EMPTY_FILTERS)}
              className="inline-flex h-ctl items-center rounded-ctl border border-line bg-surface px-3 text-body font-medium text-fg hover:bg-hover">
              필터 초기화
            </button>
          </div>
        </div>
      ) : view === "table" ? (
        <TableView rows={rows} />
      ) : view === "board" ? (
        <BoardView rows={rows} />
      ) : (
        <TreeView rows={rows} all={actions} />
      )}
    </div>
  );
}
