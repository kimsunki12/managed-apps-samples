import { useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowRight, Ban, Bell, CalendarDays, Check, ChevronDown, ChevronRight, CornerDownRight, ExternalLink,
  Link2, ListChecks, ListPlus, MessageSquare, MoreHorizontal, Paperclip, Plus, Star, Users, X, Zap,
} from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  AiBadge, EmptyState, IssueKey, OrgDot, Person, PersonAvatar, PriorityIcon, SegTabs, StatusLozenge, statusDot,
} from "@/components/kit";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  LINKS, MEETINGS, STATUSES, activityOf, daysLeft, divOf, isOverdue, mmdd,
  type Action, type Activity, type LinkType, type Status,
} from "@/lib/mock";

const ME = "김주관";

/* ---------- 로컬 프리미티브 ---------- */
function IconBtn({ label, onClick, children, active = false }: { label: string; onClick?: () => void; children: ReactNode; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-ctl text-fg-muted transition-colors hover:bg-hover hover:text-fg",
        active && "text-fg",
      )}
    >
      {children}
    </button>
  );
}

function SmallBtn({ icon, children, onClick, className }: { icon?: ReactNode; children: ReactNode; onClick?: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2.5 text-body font-medium text-fg-subtle transition-colors hover:bg-hover hover:text-fg",
        className,
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function Section({ title, count, actions, children }: { title: ReactNode; count?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-8">
      <header className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-strong fw-head text-fg">
          {title}
          {count != null && <span className="tabular rounded-tag bg-sunken px-1.5 text-caption font-medium text-fg-muted">{count}</span>}
        </h3>
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

function DueChip({ action }: { action: Action }) {
  if (action.status === "완료") {
    return <span className="inline-flex h-5 items-center rounded-tag bg-st-done-bg px-1.5 text-caption font-semibold text-st-done-fg">완료</span>;
  }
  const n = daysLeft(action.due);
  const label = n === 0 ? "D-Day" : n > 0 ? `D-${n}` : `D+${-n}`;
  const tone = n < 0 ? "bg-st-late-bg text-st-late-fg" : n <= 2 ? "bg-st-warn-bg text-st-warn-fg" : "bg-st-todo-bg text-st-todo-fg";
  return <span className={cn("tabular inline-flex h-5 items-center rounded-tag px-1.5 text-caption font-semibold", tone)}>{label}</span>;
}

const LINK_GROUPS: { type: LinkType; label: string; icon: ReactNode }[] = [
  { type: "막힘", label: "이 Action을 막는 이슈", icon: <Ban className="size-4 text-st-late-dot" /> },
  { type: "선행", label: "이 Action이 선행하는 이슈", icon: <CornerDownRight className="size-4 text-st-doing-dot" /> },
  { type: "관련", label: "관련 이슈", icon: <Link2 className="size-4 text-fg-muted" /> },
];

type ActTab = "all" | "comment" | "history";

const ST_BTN: Record<Status, string> = {
  대기: "bg-st-todo-bg text-st-todo-fg",
  진행: "bg-st-doing-bg text-st-doing-fg",
  완료: "bg-st-done-bg text-st-done-fg",
  지연: "bg-st-late-bg text-st-late-fg",
};

/* ---------- 시트 ---------- */
export function ActionDetailSheet() {
  const key = useApp((s) => s.openKey);
  const close = useApp((s) => s.openAction);
  // 닫히는 애니메이션 동안 마지막 내용을 유지
  const last = useRef<string | null>(key);
  if (key) last.current = key;
  const shown = key ?? last.current;

  return (
    <Sheet open={!!key} onOpenChange={(o) => !o && close(null)}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(1080px,94vw)] gap-0 border-line bg-surface p-0 shadow-overlay sm:max-w-none"
      >
        {shown ? <ActionDetailBody key={shown} actionKey={shown} /> : <SheetTitle className="sr-only">Action</SheetTitle>}
      </SheetContent>
    </Sheet>
  );
}

function ActionDetailBody({ actionKey }: { actionKey: string }) {
  const navigate = useNavigate();
  const actions = useApp((s) => s.actions);
  const setStatus = useApp((s) => s.setStatus);
  const openAction = useApp((s) => s.openAction);

  const action = actions.find((a) => a.key === actionKey);
  const [starred, setStarred] = useState(false);
  const [tab, setTab] = useState<ActTab>("all");
  const [draft, setDraft] = useState("");
  const [extra, setExtra] = useState<Activity[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(true);

  const children = useMemo(() => actions.filter((a) => a.parent === actionKey), [actions, actionKey]);
  const links = LINKS[actionKey] ?? [];
  const activity = useMemo(() => (action ? [...extra, ...activityOf(action)] : []), [action, extra]);

  const copyLink = () => {
    const url = `${window.location.origin}${window.location.pathname}#/actions?key=${actionKey}`;
    navigator.clipboard?.writeText(url).catch(() => undefined);
    toast.success("링크를 복사했습니다", { description: url });
  };

  const topBar = (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
      <nav className="flex min-w-0 flex-1 items-center gap-1 text-body text-fg-muted" aria-label="경로">
        <button
          type="button"
          onClick={() => { openAction(null); navigate("/actions"); }}
          className="inline-flex h-7 items-center gap-1.5 rounded-ctl px-1.5 hover:bg-hover hover:text-fg"
        >
          <ListChecks className="size-4" />
          Action 원장
        </button>
        {action?.parent && (
          <>
            <ChevronRight className="size-4 shrink-0 text-fg-faint" />
            <button
              type="button"
              onClick={() => openAction(action.parent)}
              className="tabular inline-flex h-7 items-center gap-1.5 rounded-ctl px-1.5 hover:bg-hover hover:text-fg"
            >
              <span className="inline-flex size-4 items-center justify-center rounded-[3px] bg-st-doing-dot text-brand-fg">
                <ListChecks className="size-3" />
              </span>
              {action.parent}
            </button>
          </>
        )}
        <ChevronRight className="size-4 shrink-0 text-fg-faint" />
        <span className="tabular inline-flex h-7 items-center gap-1.5 px-1.5 font-medium text-fg">
          <span className="inline-flex size-4 items-center justify-center rounded-[3px] bg-st-done-dot text-brand-fg">
            <Check className="size-3" strokeWidth={3} />
          </span>
          {actionKey}
        </span>
      </nav>
      <div className="flex items-center gap-0.5">
        <IconBtn label="링크 복사" onClick={copyLink}><Link2 className="size-4" /></IconBtn>
        <IconBtn
          label={starred ? "즐겨찾기 해제" : "즐겨찾기"}
          active={starred}
          onClick={() => { setStarred((v) => !v); toast(starred ? "즐겨찾기에서 제거했습니다" : "즐겨찾기에 추가했습니다"); }}
        >
          <Star className={cn("size-4", starred && "fill-current text-st-warn-dot")} />
        </IconBtn>
        <IconBtn label="더보기"><MoreHorizontal className="size-4" /></IconBtn>
        <span className="mx-1 h-5 w-px bg-line" />
        <IconBtn label="닫기" onClick={() => openAction(null)}><X className="size-4" /></IconBtn>
      </div>
    </div>
  );

  if (!action) {
    return (
      <div className="flex h-full flex-col">
        <SheetTitle className="sr-only">{actionKey}</SheetTitle>
        <SheetDescription className="sr-only">Action을 찾을 수 없습니다</SheetDescription>
        {topBar}
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="Action을 찾을 수 없습니다" desc={`${actionKey}은(는) 삭제되었거나 접근 권한이 없습니다.`} />
        </div>
      </div>
    );
  }

  const meeting = MEETINGS.find((m) => m.id === action.meeting);
  const parent = action.parent ? actions.find((a) => a.key === action.parent) : undefined;
  const doneKids = children.filter((c) => c.status === "완료").length;

  const changeStatus = (s: Status) => {
    if (s === action.status) return;
    const from = action.status;
    setStatus(action.key, s);
    setExtra((x) => [{ who: ME, at: "12-08 방금", kind: "status", text: "상태 변경", from, to: s }, ...x]);
    toast.success(`${action.key} 상태 변경`, { description: `${from} → ${s}` });
  };

  const addComment = () => {
    const text = draft.trim();
    if (!text) return;
    setExtra((x) => [{ who: ME, at: "12-08 방금", kind: "comment", text }, ...x]);
    setDraft("");
    toast.success("댓글을 저장했습니다");
  };

  const filtered = activity.filter((a) =>
    tab === "all" ? true : tab === "comment" ? a.kind === "comment" : a.kind !== "comment",
  );
  const nComments = activity.filter((a) => a.kind === "comment").length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SheetTitle className="sr-only">{`${action.key} ${action.title}`}</SheetTitle>
      <SheetDescription className="sr-only">{`${action.owner} 담당 · 기한 ${action.due} · 상태 ${action.status}`}</SheetDescription>
      {topBar}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        {/* ---------- 본문 ---------- */}
        <div className="min-w-0 flex-1 p-6 md:overflow-y-auto">
          <h2
            title="클릭하여 편집"
            className="-mx-2 cursor-text rounded-ctl px-2 py-1 text-page fw-head tracking-tight text-fg transition-colors hover:bg-hover"
          >
            {action.title}
          </h2>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <SmallBtn icon={<Paperclip className="size-4" />} onClick={() => toast("파일 첨부는 데모에서 지원하지 않습니다")}>첨부</SmallBtn>
            <SmallBtn icon={<Link2 className="size-4" />} onClick={() => toast("이슈 연결 대화상자 (데모)")}>이슈 연결</SmallBtn>
            <SmallBtn icon={<ListPlus className="size-4" />} onClick={() => toast("하위 작업 추가 (데모)")}>하위 작업 추가</SmallBtn>
          </div>

          <Section title="설명">
            <div className="-mx-2 cursor-text rounded-ctl px-2 py-1.5 text-body leading-relaxed text-fg transition-colors hover:bg-hover">
              {action.desc}
            </div>
          </Section>

          <Section title="원본 회의록">
            <div className="rounded-card border border-line bg-surface">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline px-4 py-2.5">
                <span className="inline-flex size-7 items-center justify-center rounded-ctl bg-sunken text-fg-muted">
                  <Users className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body font-semibold text-fg">{meeting?.title ?? "회의"}</div>
                  <div className="tabular flex items-center gap-1.5 text-caption text-fg-muted">
                    <CalendarDays className="size-3.5" />
                    {meeting?.date ?? "-"}
                    {meeting && <span>· {meeting.duration}</span>}
                    <span>· {action.meeting}</span>
                  </div>
                </div>
                <AiBadge label="AI 추출 · 주관자 확정" />
              </div>
              <div className="px-4 py-3">
                <blockquote className="rounded-r-ctl border-l-2 border-ai-line bg-ai-bg/40 px-3 py-2 text-body leading-relaxed text-fg">
                  “{action.quote}”
                </blockquote>
                <div className="mt-2.5 flex items-center justify-between gap-2 text-caption text-fg-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <PersonAvatar name={action.by} size={18} />
                    {action.by} 발언
                  </span>
                  <button
                    type="button"
                    onClick={() => { openAction(null); navigate("/meetings"); }}
                    className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                  >
                    회의록 열기 <ExternalLink className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </Section>

          <Section
            title="하위 작업"
            count={children.length || undefined}
            actions={<IconBtn label="하위 작업 추가" onClick={() => toast("하위 작업 추가 (데모)")}><Plus className="size-4" /></IconBtn>}
          >
            {children.length === 0 ? (
              <div className="rounded-card border border-dashed border-line px-4 py-3 text-body text-fg-faint">
                하위 작업이 없습니다.
              </div>
            ) : (
              <>
                <div className="mb-2 flex items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
                    <div className="h-full rounded-full bg-st-done-dot transition-all" style={{ width: `${(doneKids / children.length) * 100}%` }} />
                  </div>
                  <span className="tabular text-caption font-medium text-fg-muted">{doneKids}/{children.length} 완료</span>
                </div>
                <ul className="overflow-hidden rounded-card border border-line">
                  {children.map((c) => (
                    <li key={c.key} className="border-b border-hairline last:border-b-0">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => openAction(c.key)}
                        onKeyDown={(e) => e.key === "Enter" && openAction(c.key)}
                        className="flex h-row cursor-pointer items-center gap-3 px-3 text-body hover:bg-hover"
                      >
                        <PriorityIcon p={c.priority} />
                        <IssueKey k={c.key} className="w-[60px] text-left" />
                        <span className={cn("min-w-0 flex-1 truncate text-fg", c.status === "완료" && "text-fg-muted line-through")}>{c.title}</span>
                        <span className="hidden w-[90px] sm:inline-flex"><Person name={c.owner} size={20} /></span>
                        <span className={cn("tabular w-10 text-right text-caption", isOverdue(c) ? "font-semibold text-st-late-fg" : "text-fg-muted")}>{mmdd(c.due)}</span>
                        <span className="flex w-12 justify-end"><StatusLozenge status={c.status} /></span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>

          <Section
            title="연결된 이슈"
            count={links.length || undefined}
            actions={<IconBtn label="이슈 연결" onClick={() => toast("이슈 연결 대화상자 (데모)")}><Plus className="size-4" /></IconBtn>}
          >
            {links.length === 0 ? (
              <div className="rounded-card border border-dashed border-line px-4 py-3 text-body text-fg-faint">연결된 이슈가 없습니다.</div>
            ) : (
              <div className="flex flex-col gap-3">
                {LINK_GROUPS.map((g) => {
                  const items = links.filter((l) => l.type === g.type);
                  if (!items.length) return null;
                  return (
                    <div key={g.type}>
                      <div className="mb-1.5 text-caption font-semibold text-fg-muted">{g.label}</div>
                      <ul className="overflow-hidden rounded-card border border-line">
                        {items.map((l) => {
                          const t = actions.find((a) => a.key === l.target);
                          return (
                            <li key={l.target} className="border-b border-hairline last:border-b-0">
                              <div
                                role="button"
                                tabIndex={0}
                                onClick={() => openAction(l.target)}
                                onKeyDown={(e) => e.key === "Enter" && openAction(l.target)}
                                className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-hover"
                              >
                                <span className="mt-0.5">{g.icon}</span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 text-body">
                                    <IssueKey k={l.target} />
                                    <span className="min-w-0 flex-1 truncate text-fg">{t?.title ?? l.target}</span>
                                  </div>
                                  <div className="mt-0.5 truncate text-caption text-fg-muted">{l.note}</div>
                                </div>
                                {t && <span className="hidden sm:inline-flex"><Person name={t.owner} size={20} /></span>}
                                {t && <StatusLozenge status={t.status} className="mt-0.5" />}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>

          <Section title="활동">
            <SegTabs<ActTab>
              value={tab}
              onChange={setTab}
              items={[
                { value: "all", label: "전체", count: activity.length },
                { value: "comment", label: "댓글", icon: <MessageSquare className="size-4" />, count: nComments },
                { value: "history", label: "변경 이력", count: activity.length - nComments },
              ]}
            />

            {tab !== "history" && (
              <div className="mt-4 flex items-start gap-3">
                <PersonAvatar name={ME} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) addComment(); }}
                      placeholder="댓글 추가…"
                      className="h-ctl min-w-0 flex-1 rounded-ctl border border-line bg-surface px-3 text-body text-fg outline-none transition-shadow placeholder:text-fg-faint focus:border-brand focus:ring-2 focus:ring-brand/20"
                    />
                    <button
                      type="button"
                      onClick={addComment}
                      disabled={!draft.trim()}
                      className="inline-flex h-ctl items-center rounded-ctl bg-brand px-3 text-body font-semibold text-brand-fg transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      저장
                    </button>
                  </div>
                  <p className="mt-1.5 text-caption text-fg-faint">Enter로 저장 · @이름으로 멘션</p>
                </div>
              </div>
            )}

            <ol className="mt-5 flex flex-col">
              {filtered.map((it, i) => (
                <ActivityItem key={`${it.at}-${i}`} it={it} last={i === filtered.length - 1} />
              ))}
              {filtered.length === 0 && <li className="py-6 text-center text-body text-fg-faint">표시할 활동이 없습니다.</li>}
            </ol>
          </Section>
        </div>

        {/* ---------- 오른쪽 세부 정보 ---------- */}
        <aside className="shrink-0 border-t border-line bg-sunken/40 md:w-[320px] md:overflow-y-auto md:border-t-0 md:border-l">
          <div className="flex flex-col gap-4 p-4">
            <div className="flex items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`상태: ${action.status} — 변경`}
                    className={cn(
                      "inline-flex h-8 items-center gap-2 rounded-ctl pr-2 pl-2.5 text-body font-semibold outline-none transition-[filter] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-brand/40",
                      ST_BTN[action.status],
                    )}
                  >
                    <span className={cn("size-2 rounded-full", statusDot(action.status))} />
                    {action.status}
                    <ChevronDown className="size-4 opacity-70" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-52 rounded-card border-line p-1 shadow-overlay">
                  <DropdownMenuLabel className="text-caption font-semibold text-fg-muted">상태 전환</DropdownMenuLabel>
                  <DropdownMenuSeparator className="bg-hairline" />
                  {STATUSES.map((s) => (
                    <DropdownMenuItem key={s} onSelect={() => changeStatus(s)} className="flex items-center justify-between rounded-ctl text-body">
                      <StatusLozenge status={s} />
                      {s === action.status && <Check className="size-4 text-brand" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <DueChip action={action} />
              <span className="ml-auto inline-flex items-center gap-1 text-caption text-fg-muted">
                <Zap className="size-4 text-fg-faint" /> 자동화 2
              </span>
            </div>

            <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen} className="rounded-card border border-line bg-surface">
              <CollapsibleTrigger asChild>
                <button type="button" className="flex h-10 w-full items-center justify-between rounded-card px-3 text-left hover:bg-hover">
                  <span className="text-strong fw-head text-fg">세부 정보</span>
                  <ChevronDown className={cn("size-4 text-fg-muted transition-transform", !detailsOpen && "-rotate-90")} />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <dl className="border-t border-hairline px-3 py-2 text-body">
                  <Field label="담당자"><Person name={action.owner} sub /></Field>
                  <Field label="지시자"><Person name={action.by} /></Field>
                  <Field label="조직">
                    <span className="inline-flex min-w-0 flex-col">
                      <OrgDot team={action.team} />
                      <span className="pl-3.5 text-caption text-fg-muted">{divOf(action.team)}</span>
                    </span>
                  </Field>
                  <Field label="기한">
                    <span className="inline-flex items-center gap-2">
                      <span className={cn("tabular", isOverdue(action) ? "font-semibold text-st-late-fg" : "text-fg")}>{action.due}</span>
                      <DueChip action={action} />
                    </span>
                  </Field>
                  <Field label="우선순위"><PriorityIcon p={action.priority} label /></Field>
                  <Field label="상위 Action">
                    {parent ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <IssueKey k={parent.key} />
                        <span className="truncate text-fg-subtle">{parent.title}</span>
                      </span>
                    ) : (
                      <span className="text-fg-faint">없음</span>
                    )}
                  </Field>
                  <Field label="회의">
                    <span className="tabular inline-flex items-center gap-1.5 text-fg">
                      {action.meeting}
                      <span className="text-fg-muted">· {meeting ? mmdd(meeting.date) : "-"}</span>
                    </span>
                  </Field>
                  <Field label="생성일"><span className="tabular text-fg">{action.created}</span></Field>
                  <Field label="수정일"><span className="tabular text-fg">{action.updated}</span></Field>
                </dl>
              </CollapsibleContent>
            </Collapsible>

            <div className="rounded-card border border-line bg-surface p-3">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-6 items-center justify-center rounded-ctl bg-sunken text-fg-muted">
                  <Zap className="size-4" />
                </span>
                <span className="text-body font-semibold text-fg">자동화</span>
                <span className="ml-auto text-caption text-fg-faint">Power Automate</span>
              </div>
              <p className="mt-2 text-body text-fg-subtle">기한 D-1 리마인드 · 지연 시 지시자 알림</p>
              <p className="tabular mt-1 text-caption text-fg-muted">최근 실행 12-04 09:00 · Teams</p>
            </div>

            <p className="tabular px-1 text-caption text-fg-faint">생성 {action.created} · 수정 {action.updated}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-9 grid-cols-[96px_minmax(0,1fr)] items-center gap-2 py-1">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function ActivityItem({ it, last }: { it: Activity; last: boolean }) {
  const isBot = it.kind === "reminder";
  return (
    <li className="relative flex gap-3 pb-5">
      {!last && <span className="absolute top-8 bottom-0 left-[13px] w-px bg-hairline" aria-hidden />}
      {isBot ? (
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-sunken text-fg-muted">
          <Bell className="size-4" />
        </span>
      ) : (
        <PersonAvatar name={it.who} size={28} />
      )}
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2 text-body">
          <span className="font-semibold text-fg">{it.who}</span>
          {it.kind === "status" && <span className="text-fg-muted">상태 변경</span>}
          {it.kind === "system" && <span className="text-fg-muted">Action 생성</span>}
          {it.kind === "reminder" && <span className="text-fg-muted">자동 알림</span>}
          {it.kind === "comment" && <span className="text-fg-muted">댓글</span>}
          <span className="tabular text-caption text-fg-faint">{it.at}</span>
        </div>
        {it.kind === "status" && it.from && it.to ? (
          <div className="mt-1.5 flex items-center gap-2">
            <StatusLozenge status={it.from} />
            <ArrowRight className="size-4 text-fg-faint" />
            <StatusLozenge status={it.to} />
          </div>
        ) : it.kind === "comment" ? (
          <div className="mt-1.5 rounded-card border border-line bg-surface px-3 py-2 text-body leading-relaxed text-fg">{it.text}</div>
        ) : (
          <div className={cn("mt-1 text-body", isBot ? "text-fg-muted" : "text-fg-subtle")}>{it.text}</div>
        )}
      </div>
    </li>
  );
}
