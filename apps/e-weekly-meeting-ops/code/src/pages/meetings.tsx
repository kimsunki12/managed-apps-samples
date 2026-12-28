import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  Calendar, CalendarClock, CheckCircle2, Download, ExternalLink, FileText, Link2, ListChecks, MoreHorizontal, Search, Sparkles, Users, X,
} from "lucide-react";
import {
  AiBlock, EmptyState, IssueKey, PageHeader, Person, PriorityIcon, StatusBattery, StatusLozenge, Tag,
} from "@/components/kit";
import { MEETINGS, STATUSES, mmdd, type Meeting } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CandidateSection } from "./meetings/candidates";
import { AvatarStack, Btn, IconBtn, SectionTitle } from "./meetings/ui";
import { dowOf } from "./meetings/state";
import { NEXT_ID, NEXT_MEETING, PreMeetingDetail, usePreMeeting } from "./meetings/pre-meeting";

const CURRENT = "M-1208";
const minutesOf = (m: Meeting) => m.duration.split("·")[1]?.trim() ?? m.duration;

/* =====================================================================
   왼쪽 목록
   ===================================================================== */
function NextMeetingItem({ on, onSelect }: { on: boolean; onSelect: () => void }) {
  const phase = usePreMeeting((s) => s.phase);
  const m = NEXT_MEETING;
  return (
    <div className="mb-3">
      <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-fg-faint">다음 회의 · 회의 전</div>
      <button
        type="button"
        onClick={onSelect}
        aria-current={on ? "page" : undefined}
        className={cn(
          "w-full rounded-ctl px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand",
          on ? "bg-selected" : "hover:bg-hover",
        )}
      >
        <div className="flex items-center gap-2">
          <span className={cn("tabular text-caption font-semibold", on ? "text-selected-fg" : "text-fg-muted")}>
            {mmdd(m.date)} ({dowOf(m.date)})
          </span>
          <span className="ml-auto">
            {phase === "sent" ? (
              <Tag className="gap-1 bg-st-done-bg text-st-done-fg"><CheckCircle2 className="size-3" />초대장 반영</Tag>
            ) : (
              <Tag className="gap-1 bg-st-warn-bg text-st-warn-fg"><CalendarClock className="size-3" />안건 확정 전</Tag>
            )}
          </span>
        </div>
        <div className="mt-0.5 truncate text-body font-medium text-fg">{m.title}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-caption text-fg-muted">
          <Users className="size-4 text-fg-faint" />
          <span className="tabular">{m.attendees.length}명 · {m.start} 예정</span>
        </div>
      </button>
    </div>
  );
}

function MeetingList({ selected, onSelect }: { selected: string; onSelect: (id: string) => void }) {
  const candidates = useApp((s) => s.candidates);
  const actions = useApp((s) => s.actions);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");

  const pendingN = candidates.filter((c) => c.state === "pending").length;
  const acceptedN = candidates.filter((c) => c.state === "accepted").length;
  const list = MEETINGS.filter((m) => {
    if (!q.trim()) return true;
    const hay = [m.title, m.date, mmdd(m.date), ...m.summary, ...m.decisions].join(" ");
    return hay.includes(q.trim());
  });
  const groups: { label: string; items: Meeting[] }[] = [
    { label: "이번 주", items: list.filter((m) => m.id === CURRENT) },
    { label: "지난 회의", items: list.filter((m) => m.id !== CURRENT) },
  ];

  return (
    <aside className="flex min-w-0 flex-col lg:sticky lg:top-[72px] lg:max-h-[calc(100vh-96px)] lg:self-start">
      <div className="flex h-9 items-center gap-1">
        <h1 className="text-title fw-head text-fg">회의</h1>
        <span className="tabular ml-1 text-body text-fg-faint">{MEETINGS.length}</span>
        <div className="ml-auto flex items-center gap-1">
          <IconBtn label="회의 검색" onClick={() => { setSearching((v) => !v); setQ(""); }} className={cn(searching && "bg-hover text-fg")}>
            <Search className="size-4" />
          </IconBtn>
          <Btn
            variant="outline"
            onClick={() => toast("Teams 회의록 가져오기", { description: "샘플 데모에서는 자동 수집된 회의록만 표시됩니다." })}
          >
            <Download className="size-4" />회의록 가져오기
          </Btn>
        </div>
      </div>

      {searching && (
        <div className="mt-2 flex h-8 items-center gap-2 rounded-ctl border border-line bg-surface px-2 focus-within:border-brand">
          <Search className="size-4 text-fg-faint" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="제목·날짜·요약 검색"
            className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-faint"
          />
          {q && <IconBtn label="지우기" onClick={() => setQ("")} className="size-5"><X className="size-4" /></IconBtn>}
        </div>
      )}

      <div className="-mx-1 mt-3 flex-1 overflow-y-auto px-1">
        {!q.trim() && <NextMeetingItem on={selected === NEXT_ID} onSelect={() => onSelect(NEXT_ID)} />}
        {list.length === 0 && <EmptyState title="검색 결과 없음" desc="다른 키워드로 검색해 보세요." />}
        {groups.filter((g) => g.items.length > 0).map((g) => (
          <div key={g.label} className="mb-3">
            <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-fg-faint">{g.label}</div>
            <ul className="flex flex-col gap-0.5">
              {g.items.map((m) => {
                const on = m.id === selected;
                const actionN = actions.filter((a) => a.meeting === m.id).length;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(m.id)}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "w-full rounded-ctl px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brand",
                        on ? "bg-selected" : "hover:bg-hover",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className={cn("tabular text-caption font-semibold", on ? "text-selected-fg" : "text-fg-muted")}>
                          {mmdd(m.date)} ({dowOf(m.date)})
                        </span>
                        <span className="ml-auto">
                          {m.id === CURRENT && pendingN > 0 ? (
                            <span className="tabular inline-flex h-5 items-center gap-1 rounded-tag bg-ai-bg px-1.5 text-caption font-semibold text-ai-fg">
                              <Sparkles className="size-3" />후보 {pendingN}
                            </span>
                          ) : (
                            <Tag className="tabular">Action {m.id === CURRENT ? acceptedN : actionN}건</Tag>
                          )}
                        </span>
                      </div>
                      <div className={"mt-0.5 truncate text-body font-medium text-fg"}>{m.title}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-caption text-fg-muted">
                        <Users className="size-4 text-fg-faint" />
                        <span className="tabular">{m.attendees.length}명</span>
                        <span className="text-fg-faint">·</span>
                        <span className="tabular">{minutesOf(m)}</span>
                        <span className="text-fg-faint">·</span>
                        <span className="truncate">{m.host}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </aside>
  );
}

/* =====================================================================
   오른쪽 상세
   ===================================================================== */
function MeetingHeader({ m, statusTag }: { m: Meeting; statusTag: ReactNode }) {
  return (
    <PageHeader
      crumbs={["회의", m.title, mmdd(m.date)]}
      title={`${mmdd(m.date)} ${m.title}`}
      actions={
        <>
          <Btn variant="outline" onClick={() => toast("Teams 회의록 원문", { description: "데모에서는 원문 링크가 비활성화되어 있습니다." })}>
            <ExternalLink className="size-4" />회의록 원문
          </Btn>
          <IconBtn label="더보기"><MoreHorizontal className="size-4" /></IconBtn>
        </>
      }
    >
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-b border-hairline pb-5 text-body text-fg-subtle">
        {statusTag}
        <span className="inline-flex items-center gap-1.5">
          <Calendar className="size-4 text-fg-muted" />
          <span className="tabular">{m.date} ({dowOf(m.date)}) · {m.duration}</span>
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="text-fg-muted">주관</span>
          <Person name={m.host} size={20} />
        </span>
        <span className="inline-flex items-center gap-2">
          <AvatarStack names={m.attendees} />
          <span className="tabular text-fg-muted">참석 {m.attendees.length}명</span>
        </span>
        <button
          type="button"
          onClick={() => toast("Teams 회의록 · 자동 수집", { description: `${m.date} 회의 종료 후 Teams Copilot 회의록을 자동으로 가져왔습니다.` })}
          className="inline-flex h-6 items-center gap-1.5 rounded-tag border border-line bg-surface px-2 text-caption font-medium text-fg-subtle hover:bg-hover"
        >
          <Link2 className="size-4 text-fg-muted" />Teams 회의록 · 자동 수집
        </button>
      </div>
    </PageHeader>
  );
}

function StatusChip({ tone, children }: { tone: "warn" | "done"; children: ReactNode }) {
  return (
    <Tag className={cn("gap-1.5", tone === "warn" ? "bg-st-warn-bg text-st-warn-fg" : "bg-st-done-bg text-st-done-fg")}>
      <span className={cn("size-1.5 rounded-full", tone === "warn" ? "bg-st-warn-dot" : "bg-st-done-dot")} />
      {children}
    </Tag>
  );
}

function Agenda({ m }: { m: Meeting }) {
  if (m.agenda.length === 0) return null;
  return (
    <section>
      <SectionTitle title="사전 안건" count={m.agenda.length} hint="팀 주간 보고에서 안건으로 지정된 항목" />
      <ol className="overflow-hidden rounded-card border border-line bg-surface">
        {m.agenda.map((a, i) => (
          <li key={a.title} className="flex h-row items-center gap-3 border-b border-hairline px-3 last:border-b-0 hover:bg-hover/50">
            <span className="tabular inline-flex size-5 shrink-0 items-center justify-center rounded-tag bg-sunken text-caption font-semibold text-fg-muted">
              {i + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-body text-fg">{a.title}</span>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-caption text-fg-muted">
              <FileText className="size-4 text-fg-faint" />{a.source}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Summary({ m }: { m: Meeting }) {
  return (
    <AiBlock
      title="AI 회의 요약 (Teams Copilot 회의록 기반)"
      source={`회의록 ${m.date} 자동 생성 · 요약은 참고용이며 결정 사항은 주관자 확인 기준`}
    >
      <ul className="flex flex-col gap-1.5">
        {m.summary.map((s) => (
          <li key={s} className="flex gap-2">
            <span className="mt-[0.6em] size-1 shrink-0 rounded-full bg-ai-strong" />
            <span>{s}</span>
          </li>
        ))}
      </ul>
      {m.decisions.length > 0 && (
        <div className="mt-4 border-t border-ai-line pt-3">
          <div className="mb-2 text-caption font-semibold text-fg-muted">결정 사항</div>
          <ul className="flex flex-col gap-1.5">
            {m.decisions.map((d) => (
              <li key={d} className="flex items-center gap-2">
                <CheckCircle2 className="size-4 shrink-0 text-st-done-dot" />
                <span className="font-medium">{d}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </AiBlock>
  );
}

function ConfirmedActions({ m }: { m: Meeting }) {
  const actions = useApp((s) => s.actions);
  const openAction = useApp((s) => s.openAction);
  const list = actions.filter((a) => a.meeting === m.id);
  const parts = STATUSES.map((s) => ({ status: s, n: list.filter((a) => a.status === s).length }));
  const done = parts.find((p) => p.status === "완료")?.n ?? 0;

  return (
    <section>
      <SectionTitle
        icon={<ListChecks className="size-4" />}
        title={`확정된 Action ${list.length}건`}
        hint="이 회의에서 확정되어 Action 원장에 등록된 항목"
        right={
          list.length > 0 && (
            <div className="flex items-center gap-3">
              <StatusBattery parts={parts} className="w-32" height={6} />
              <span className="tabular whitespace-nowrap text-caption text-fg-muted">완료 {done} / {list.length}</span>
            </div>
          )
        }
      />
      {list.length === 0 ? (
        <div className="rounded-card border border-line bg-surface"><EmptyState title="등록된 Action 없음" /></div>
      ) : (
        <ul className="overflow-hidden rounded-card border border-line bg-surface">
          {list.map((a) => (
            <li key={a.key}>
              <button
                type="button"
                onClick={() => openAction(a.key)}
                className="grid h-row w-full grid-cols-[72px_minmax(0,1fr)_120px_52px_64px] items-center gap-3 border-b border-hairline px-3 text-left last:border-b-0 hover:bg-hover"
              >
                <IssueKey k={a.key} className="text-left" />
                <span className="flex min-w-0 items-center gap-2">
                  <PriorityIcon p={a.priority} />
                  <span className="truncate text-body text-fg">{a.title}</span>
                </span>
                <Person name={a.owner} size={20} />
                <span className="tabular text-body text-fg-subtle">{mmdd(a.due)}</span>
                <span className="flex justify-end"><StatusLozenge status={a.status} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MeetingDetail({ m }: { m: Meeting }) {
  const pendingN = useApp((s) => s.candidates.filter((c) => c.state === "pending").length);
  const isCurrent = m.id === CURRENT;
  const tag = isCurrent && pendingN > 0
    ? <StatusChip tone="warn">주관자 확정 대기</StatusChip>
    : <StatusChip tone="done">확정 완료</StatusChip>;

  return (
    <article className="mx-auto w-full max-w-[880px] min-w-0">
      <MeetingHeader m={m} statusTag={tag} />
      <div className="flex flex-col gap-8">
        <Agenda m={m} />
        <Summary m={m} />
        {isCurrent ? <CandidateSection /> : <ConfirmedActions m={m} />}
      </div>
    </article>
  );
}

/* =====================================================================
   페이지
   ===================================================================== */
export function MeetingsPage() {
  const [params, setParams] = useSearchParams();
  const id = params.get("m") ?? CURRENT;
  const isNext = id === NEXT_ID;
  const meeting = useMemo(() => MEETINGS.find((m) => m.id === id) ?? MEETINGS[0], [id]);

  const select = (next: string) => {
    const p = new URLSearchParams(params);
    if (next === CURRENT) p.delete("m"); else p.set("m", next);
    setParams(p, { replace: true });
  };

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-0">
      <div className="lg:border-r lg:border-hairline lg:pr-4">
        <MeetingList selected={isNext ? NEXT_ID : meeting.id} onSelect={select} />
      </div>
      <div className="min-w-0 lg:pl-10">
        {isNext ? <PreMeetingDetail /> : <MeetingDetail key={meeting.id} m={meeting} />}
      </div>
    </div>
  );
}
