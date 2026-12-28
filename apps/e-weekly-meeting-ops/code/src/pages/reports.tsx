import { useState } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, History, Layers, PenLine, Table2 } from "lucide-react";
import { PageHeader, SegTabs } from "@/components/kit";
import { REPORTS, WEEK_LABEL, personOf, type Division, type TeamReport } from "@/lib/mock";
import { Btn } from "./reports/shared";
import { RollupTab } from "./reports/rollup-tab";
import { TeamsTab, type DivFilter } from "./reports/teams-tab";
import { ComposeTab } from "./reports/compose-tab";

type Tab = "rollup" | "teams" | "write";
const WEEKS = ["11월 4주차", "12월 1주차", "12월 2주차"];
const MY_TEAM = "영업2팀";

export function ReportsPage() {
  const [tab, setTab] = useState<Tab>("rollup");
  const [weekIdx, setWeekIdx] = useState(WEEKS.length - 1);
  const [reports, setReports] = useState<TeamReport[]>(() => REPORTS.map((r) => ({ ...r })));
  const [reminded, setReminded] = useState<Set<string>>(() => new Set());
  const [divFilter, setDivFilter] = useState<DivFilter>("전체");

  const week = WEEKS[weekIdx];
  const isCurrent = weekIdx === WEEKS.length - 1;
  const mine = reports.find((r) => r.team === MY_TEAM)!;

  const remind = (teams: string[]) => {
    if (teams.length === 0) return;
    setReminded((prev) => new Set([...prev, ...teams]));
    const who = teams.map((t) => `${t}(${reports.find((r) => r.team === t)?.author ?? personOf(t)?.name ?? ""})`).join(", ");
    toast.success(`리마인드 발송 — ${teams.length}개 팀`, { description: `${who} · Teams 메시지` });
  };
  const openSource = (d: Division) => { setDivFilter(d); setTab("teams"); };
  const submitMine = (patch: Partial<TeamReport>) =>
    setReports((prev) => prev.map((r) => (r.team === MY_TEAM ? { ...r, ...patch } : r)));

  return (
    <div>
      <PageHeader
        crumbs={["주간회의 실행관리", "주간 보고"]}
        title="주간 보고"
        description={`${WEEK_LABEL} · 마감 금 17:00`}
        actions={
          <>
            <div className="inline-flex h-ctl items-center rounded-ctl border border-line bg-surface">
              <button
                type="button"
                aria-label="이전 주"
                disabled={weekIdx === 0}
                onClick={() => setWeekIdx((i) => Math.max(0, i - 1))}
                className="inline-flex h-full w-8 items-center justify-center rounded-l-ctl text-fg-muted hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronLeft className="size-4" />
              </button>
              <span className="inline-flex h-full min-w-[92px] items-center justify-center border-x border-hairline px-2 tabular text-body font-medium text-fg">
                {week}
              </span>
              <button
                type="button"
                aria-label="다음 주"
                disabled={isCurrent}
                onClick={() => setWeekIdx((i) => Math.min(WEEKS.length - 1, i + 1))}
                className="inline-flex h-full w-8 items-center justify-center rounded-r-ctl text-fg-muted hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
            <Btn variant="primary" icon={<PenLine className="size-4" />} onClick={() => setTab("write")}>보고 작성</Btn>
          </>
        }
      />

      {!isCurrent && (
        <div className="mb-sect flex flex-wrap items-center gap-2 rounded-card border border-line bg-sunken px-card py-2.5 text-body text-fg-subtle">
          <History className="size-4 text-fg-muted" />
          <span>{week} 보고는 보관된 읽기 전용 주차입니다. 데모 데이터는 12월 2주차 기준으로 표시됩니다.</span>
          <Btn variant="link" className="ml-auto" onClick={() => setWeekIdx(WEEKS.length - 1)}>이번 주로 이동</Btn>
        </div>
      )}

      <SegTabs<Tab>
        value={tab}
        onChange={setTab}
        items={[
          { value: "rollup", label: "취합본", icon: <Layers className="size-4" /> },
          { value: "teams", label: "팀별 보고", icon: <Table2 className="size-4" />, count: reports.length },
          { value: "write", label: "작성", icon: <PenLine className="size-4" /> },
        ]}
      />

      <div className="mt-sect">
        {tab === "rollup" && (
          <RollupTab reports={reports} reminded={reminded} onRemind={remind} onOpenSource={openSource} />
        )}
        {tab === "teams" && (
          <TeamsTab reports={reports} filter={divFilter} onFilter={setDivFilter} reminded={reminded} onRemind={remind} />
        )}
        <div hidden={tab !== "write"}>
          <ComposeTab report={mine} weekShort="12월 2주차" onSubmit={submitMine} />
        </div>
      </div>
    </div>
  );
}
