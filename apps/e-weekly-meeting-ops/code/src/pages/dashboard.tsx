import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowRight, BellRing, CalendarClock, CalendarPlus, Check, ChevronDown, CircleCheck, Download,
  ListChecks, MessageSquareText, TriangleAlert, type LucideIcon,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  IssueKey, KpiCard, OrgDot, PageHeader, Panel, Person, PersonAvatar, PriorityIcon, StatusBattery, StatusLozenge, statusDot,
} from "@/components/kit";
import { DIVISIONS, DIV_TOKEN, TODAY, WEEKLY_TREND, mmdd } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  BATTERY_ORDER, countBy, dueLabel, dueThisWeek, isLate, ownerLoad, pct, prevCompletionRate, recentFeed, relTime, teamLoad,
  type FeedKind,
} from "./dashboard/derive";
import { TrendLegend, WeeklyTrendChart } from "./dashboard/trend-chart";

const PERIODS = ["이번 주", "지난 주", "최근 4주", "이번 달"] as const;
type Period = (typeof PERIODS)[number];

const ctlBtn =
  "inline-flex h-ctl items-center gap-1.5 rounded-ctl border border-line bg-surface px-3 text-body font-medium text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand";

const linkBtn =
  "inline-flex h-7 items-center gap-1 rounded-ctl px-2 text-caption font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg";

/* ---------------------------------------------------------------- */

function HeaderActions() {
  const [period, setPeriod] = useState<Period>("이번 주");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={ctlBtn}>
            <CalendarClock className="size-4 text-fg-muted" strokeWidth={1.9} />
            {period}
            <ChevronDown className="size-4 text-fg-muted" strokeWidth={1.9} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40 rounded-ctl border-line shadow-overlay">
          {PERIODS.map((p) => (
            <DropdownMenuItem
              key={p}
              className="text-body"
              onSelect={() => {
                setPeriod(p);
                if (p !== "이번 주") toast("기간 필터 적용", { description: "샘플 데이터는 12월 2주차 기준으로 고정되어 있습니다." });
              }}
            >
              <span className="flex-1">{p}</span>
              {p === period && <Check className="size-4 text-brand" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        className={ctlBtn}
        onClick={() => toast.success("대시보드를 내보냈습니다", { description: "주간회의_대시보드_12월2주차.pdf · 샘플 동작" })}
      >
        <Download className="size-4 text-fg-muted" strokeWidth={1.9} />
        내보내기
      </button>
    </>
  );
}

/* ---------------------------------------------------------------- */

function StatusDistribution({ counts, total }: { counts: ReturnType<typeof countBy>; total: number }) {
  const parts = BATTERY_ORDER.map((status) => ({ status, n: counts[status] }));
  return (
    <Panel
      title="상태 분포"
      subtitle={`전체 ${total}건 · 하위 Action 포함`}
      actions={<Link to="/actions" className={linkBtn}>원장에서 보기 <ArrowRight className="size-3.5" /></Link>}
    >
      <StatusBattery parts={parts} height={10} />
      <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        {parts.map((p) => (
          <div key={p.status} className="flex items-center gap-2 text-body">
            <span className={cn("size-2 rounded-full", statusDot(p.status))} />
            <span className="text-fg-subtle">{p.status}</span>
            <span className="tabular ml-auto font-semibold text-fg sm:ml-1">{p.n}</span>
            <span className="tabular text-caption text-fg-muted">{pct(p.n, total)}%</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------- */

function TeamLateBars({ rows }: { rows: ReturnType<typeof teamLoad> }) {
  const max = Math.max(1, ...rows.map((r) => r.open));
  const totalLate = rows.reduce((s, r) => s + r.late, 0);
  return (
    <Panel title="본부·팀별 지연" subtitle={`미완료 기준 · 지연 ${totalLate}건`} className="flex flex-col" bodyClassName="flex flex-1 flex-col">
      <div className="mb-2 flex items-center gap-3 text-caption text-fg-muted">
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-st-late-dot" />지연</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-chart-a opacity-60" />진행·대기</span>
        <span className="ml-auto">지연 / 미완료</span>
      </div>
      <ul className="flex flex-1 flex-col justify-between">
        {rows.map((r) => (
          <li key={r.team} className="group flex h-7 items-center gap-3">
            <span className="w-20 shrink-0 truncate text-body"><OrgDot team={r.team} /></span>
            <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-sunken">
              <div className="flex h-full" style={{ width: `${(r.open / max) * 100}%` }}>
                {r.late > 0 && <div className="h-full bg-st-late-dot" style={{ width: `${(r.late / r.open) * 100}%` }} />}
                {r.onTrack > 0 && <div className="h-full flex-1 bg-chart-a opacity-60 transition-opacity group-hover:opacity-90" />}
              </div>
            </div>
            <span className="tabular w-12 shrink-0 text-right text-caption">
              <span className={cn("font-semibold", r.late > 0 ? "text-st-late-fg" : "text-fg-faint")}>{r.late}</span>
              <span className="text-fg-faint"> / </span>
              <span className="text-fg-muted">{r.open}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-3 text-caption text-fg-muted">
        {DIVISIONS.map((dv) => (
          <span key={dv} className="inline-flex items-center gap-1.5">
            <span className={cn("size-2 rounded-[2px]", `bg-${DIV_TOKEN[dv]}`)} />{dv}
          </span>
        ))}
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------- */

const dueTone = {
  late: "text-st-late-fg font-semibold",
  today: "text-st-warn-fg font-semibold",
  soon: "text-fg font-medium",
  normal: "text-fg-muted",
} as const;

function DueTable({ rows }: { rows: ReturnType<typeof dueThisWeek> }) {
  const openAction = useApp((s) => s.openAction);
  const late = rows.filter((a) => a.due < TODAY).length;
  return (
    <Panel
      title="이번 주 마감·지연 Action"
      subtitle={`기한 경과 ${late}건 · 이번 주 마감 ${rows.length - late}건 (~12.14)`}
      actions={<Link to="/actions" className={linkBtn}>전체 보기 <ArrowRight className="size-3.5" /></Link>}
      bodyClassName="px-0 pb-2 pt-3"
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-body">
          <thead>
            <tr className="h-8 border-y border-line bg-sunken text-left text-caption font-semibold text-fg-muted">
              <th className="w-24 pl-card font-semibold">키</th>
              <th className="font-semibold">제목</th>
              <th className="w-28 font-semibold">담당</th>
              <th className="w-28 font-semibold">기한</th>
              <th className="w-20 pr-card font-semibold">상태</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const due = dueLabel(a);
              const overdue = due.tone === "late";
              return (
                <tr
                  key={a.key}
                  onClick={() => openAction(a.key)}
                  className="h-row cursor-pointer border-b border-hairline transition-colors last:border-b-0 hover:bg-hover"
                >
                  <td className="pl-card"><IssueKey k={a.key} /></td>
                  <td className="max-w-0 pr-3">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <PriorityIcon p={a.priority} />
                      <span className="truncate text-fg">{a.title}</span>
                    </div>
                  </td>
                  <td className="pr-2"><Person name={a.owner} size={20} /></td>
                  <td className="tabular whitespace-nowrap">
                    <span className={overdue ? "text-st-late-fg" : "text-fg-subtle"}>{mmdd(a.due).replace("-", ".")}</span>
                    <span className={cn("ml-1.5 text-caption", dueTone[due.tone])}>{due.text}</span>
                  </td>
                  <td className="pr-card"><StatusLozenge status={a.status} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------- */

function OwnerLoad({ rows }: { rows: ReturnType<typeof ownerLoad> }) {
  return (
    <Panel title="담당자별 진행 중" subtitle={`${rows.length}명 · 미완료 많은 순`} bodyClassName="px-0 pb-2 pt-3">
      <div className="flex h-8 items-center gap-3 border-y border-line bg-sunken px-card text-caption font-semibold text-fg-muted">
        <span className="flex-1">담당자</span>
        <span className="w-20">상태 구성</span>
        <span className="w-10 text-right">미완료</span>
      </div>
      <ul>
        {rows.map((o) => (
          <li key={o.owner} className="flex h-row items-center gap-3 border-b border-hairline px-card transition-colors last:border-b-0 hover:bg-hover">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <PersonAvatar name={o.owner} size={22} />
              <span className="shrink-0 text-body text-fg">{o.owner}</span>
              <span className="truncate text-caption text-fg-muted">{o.team}</span>
              {o.late > 0 && (
                <span className="tabular inline-flex h-5 shrink-0 items-center rounded-tag bg-st-late-bg px-1.5 text-caption font-semibold text-st-late-fg">
                  지연 {o.late}
                </span>
              )}
            </div>
            <StatusBattery parts={o.parts} height={6} className="w-20 shrink-0" />
            <span className="tabular w-10 shrink-0 text-right text-body font-semibold text-fg">{o.open}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ---------------------------------------------------------------- */

const FEED_ICON: Record<FeedKind, { icon: LucideIcon; cls: string }> = {
  done: { icon: CircleCheck, cls: "bg-st-done-bg text-st-done-fg" },
  late: { icon: BellRing, cls: "bg-st-late-bg text-st-late-fg" },
  created: { icon: CalendarPlus, cls: "bg-st-doing-bg text-st-doing-fg" },
  progress: { icon: MessageSquareText, cls: "bg-sunken text-fg-muted" },
};

function RecentActivity({ items }: { items: ReturnType<typeof recentFeed> }) {
  const openAction = useApp((s) => s.openAction);
  return (
    <Panel title="최근 활동" subtitle="원장 변경 · 자동 알림" bodyClassName="px-0 pb-2 pt-3">
      <ul className="grid border-t border-hairline lg:grid-cols-2">
        {items.map((it) => {
          const { icon: Icon, cls } = FEED_ICON[it.kind];
          return (
            <li
              key={it.id}
              onClick={() => openAction(it.key)}
              className="flex h-row cursor-pointer items-center gap-3 border-b border-hairline px-card transition-colors hover:bg-hover"
            >
              <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full", cls)}>
                <Icon className="size-3.5" strokeWidth={2} />
              </span>
              <span className="min-w-0 flex-1 truncate text-body text-fg-subtle">
                <span className="font-semibold text-fg">{it.who}</span>
                <span className="mx-1.5 text-fg-faint">·</span>
                <IssueKey k={it.key} className="mr-1.5" />
                <span className="text-fg">{it.title}</span>
                <span className="text-fg-muted"> — {it.text}</span>
              </span>
              <span className="tabular shrink-0 text-caption text-fg-faint">{relTime(it.at)}</span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/* ---------------------------------------------------------------- */

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}%p`;

export function DashboardPage() {
  const actions = useApp((s) => s.actions);

  const d = useMemo(() => {
    const counts = countBy(actions);
    const total = actions.length;
    const rate = pct(counts["완료"], total);
    const lateList = actions.filter(isLate);
    return {
      counts, total, rate,
      rateDelta: rate - prevCompletionRate(actions),
      lateCount: lateList.length,
      lateDirectors: new Set(lateList.map((a) => a.by)).size,
      newThisWeek: actions.filter((a) => a.created === TODAY).length,
      teams: teamLoad(actions),
      owners: ownerLoad(actions),
      due: dueThisWeek(actions),
      feed: recentFeed(actions, 6),
    };
  }, [actions]);

  const last = WEEKLY_TREND[WEEKLY_TREND.length - 1];
  const onTimeDelta = last.onTime - WEEKLY_TREND[WEEKLY_TREND.length - 2].onTime;
  const recent4 = WEEKLY_TREND.slice(-4);
  const onTimeAvg = Math.round(recent4.reduce((s, w) => s + w.onTime, 0) / recent4.length);

  return (
    <>
      <PageHeader
        crumbs={["주간회의 실행관리", "대시보드"]}
        title="대시보드"
        description="12월 2주차 기준 · 주간 경영회의 Action 실행 현황"
        actions={<HeaderActions />}
      />

      <div className="flex flex-col gap-sect">
        <div className="grid grid-cols-1 gap-sect sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="전체 Action" value={d.total} unit="건"
            icon={<ListChecks className="size-4" strokeWidth={1.9} />}
            delta={d.newThisWeek > 0 ? `+${d.newThisWeek}건` : undefined}
            foot={d.newThisWeek > 0 ? "이번 주 신규 등록" : "이번 주 신규 없음"}
          />
          <KpiCard
            label="완료율" value={d.rate} unit="%"
            icon={<CircleCheck className="size-4" strokeWidth={1.9} />}
            delta={signed(d.rateDelta)} deltaTone={d.rateDelta >= 0 ? "good" : "bad"}
            foot={`완료 ${d.counts["완료"]}건 · 지난주 대비`}
          />
          <KpiCard
            label="기한 준수율" value={last.onTime} unit="%"
            icon={<CalendarClock className="size-4" strokeWidth={1.9} />}
            delta={signed(onTimeDelta)} deltaTone={onTimeDelta >= 0 ? "good" : "bad"}
            foot={`최근 4주 평균 ${onTimeAvg}%`}
          />
          <KpiCard
            label="지연" value={d.lateCount} unit="건"
            icon={<TriangleAlert className="size-4" strokeWidth={1.9} />}
            delta={d.lateCount > 0 ? `지시자 ${d.lateDirectors}명` : undefined} deltaTone="bad"
            foot={d.lateCount > 0 ? "지시자 알림 발송됨" : "지연 없음"}
          />
        </div>

        <StatusDistribution counts={d.counts} total={d.total} />

        <div className="grid grid-cols-1 gap-sect xl:grid-cols-3">
          <Panel
            title="주간 생성 vs 완료"
            subtitle="최근 5주 · 막대 건수, 선 기한 준수율"
            actions={<TrendLegend />}
            className="min-w-0 xl:col-span-2"
          >
            <WeeklyTrendChart />
          </Panel>
          <TeamLateBars rows={d.teams} />
        </div>

        <div className="grid grid-cols-1 items-start gap-sect xl:grid-cols-3">
          <div className="min-w-0 xl:col-span-2"><DueTable rows={d.due} /></div>
          <OwnerLoad rows={d.owners} />
        </div>

        <RecentActivity items={d.feed} />
      </div>
    </>
  );
}
