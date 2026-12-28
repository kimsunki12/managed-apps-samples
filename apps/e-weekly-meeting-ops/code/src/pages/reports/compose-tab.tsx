import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { toast } from "sonner";
import { BookOpenText, CircleCheck, Clock3, FileClock, Send, Save } from "lucide-react";
import { AiBadge, IssueKey, OrgDot, PersonAvatar, StatusLozenge, Tag, statusDot } from "@/components/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { PAST_REPORTS, divOf, personOf, type ReportStatus, type TeamReport } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { Btn } from "./shared";
import { nowLabel } from "./utils";

type Editable = Exclude<ReportStatus, "미제출">;
const OPTIONS: { value: Editable; hint: string }[] = [
  { value: "정상", hint: "계획대로 진행 중이며 지원이 필요한 사항이 없습니다." },
  { value: "주의", hint: "일정·자원 이슈가 있으나 팀 내에서 대응 중입니다." },
  { value: "위험", hint: "목표 달성이 어려워 경영진의 의사결정이나 지원이 필요합니다." },
];

interface Props {
  report: TeamReport;
  weekShort: string;
  onSubmit: (patch: Partial<TeamReport>) => void;
}

export function ComposeTab({ report, weekShort, onSubmit }: Props) {
  const actions = useApp((s) => s.actions);
  const teamActions = actions.filter((a) => a.team === report.team && a.status !== "완료");
  const author = personOf(report.author);

  const [status, setStatus] = useState<Editable>(report.status === "미제출" ? "정상" : report.status);
  const [done, setDone] = useState(report.done);
  const [risk, setRisk] = useState(report.risk);
  const [next, setNext] = useState(report.next);
  const [agenda, setAgenda] = useState(report.toAgenda);
  const [agendaText, setAgendaText] = useState(
    report.toAgenda ? "외주 계약 재검토(ACT-112) 결론 시점 확정 요청 — 가격 정책 확정과 A사 견적 회신(12-11) 일정에 직결" : "",
  );
  const [savedAt, setSavedAt] = useState("12-05 16:52");
  const [submittedAt, setSubmittedAt] = useState<string | null>(report.submitted);
  const [dirty, setDirty] = useState(false);

  const edit = <T,>(setter: (v: T) => void) => (v: T) => { setter(v); setDirty(true); };

  const save = () => {
    setSavedAt(nowLabel());
    setDirty(false);
    toast("임시 저장됨", { description: "제출 전까지 팀원에게만 보입니다." });
  };
  const submit = () => {
    if (!done.trim()) { toast.error("이번 주 실적을 입력하세요"); return; }
    if (agenda && !agendaText.trim()) { toast.error("요청할 안건 내용을 입력하세요"); return; }
    const t = nowLabel();
    setSavedAt(t);
    setSubmittedAt(t);
    setDirty(false);
    onSubmit({ status, done: done.trim(), risk: risk.trim(), next: next.trim(), toAgenda: agenda, submitted: t });
    toast.success(`제출됨 — ${divOf(report.team)} 취합본에 반영`);
  };

  return (
    <div className="flex flex-col items-start justify-center gap-sect lg:flex-row">
      <article className="w-full max-w-[760px] min-w-0 rounded-card border border-line bg-surface shadow-card lg:flex-1">
        <div className="px-[calc(var(--pad-card)*1.75)] pt-[calc(var(--pad-card)*1.5)] pb-card">
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-muted">
            <OrgDot team={report.team} showDiv />
            <span className="text-fg-faint">/</span>
            <span>{report.team}</span>
            <span className="text-fg-faint">/</span>
            <span>주간 보고</span>
            <span className="ml-auto">
              {submittedAt ? (
                <span className="inline-flex h-5 items-center gap-1 rounded-tag bg-st-done-bg px-1.5 text-caption font-semibold text-st-done-fg">
                  <CircleCheck className="size-3" />제출됨
                </span>
              ) : (
                <Tag>초안</Tag>
              )}
            </span>
          </div>

          <h2 className="mt-3 text-page fw-head tracking-tight text-fg">{report.team} · {weekShort} 주간 보고</h2>

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-muted">
            <span className="inline-flex items-center gap-1.5">
              <PersonAvatar name={report.author} size={20} />
              <span className="font-medium text-fg-subtle">{report.author}</span>
              {author && <span>{author.title}</span>}
            </span>
            <span className="text-fg-faint">·</span>
            <span className="inline-flex items-center gap-1 tabular"><Clock3 className="size-3.5" />최근 저장 {savedAt}</span>
            {submittedAt && (
              <>
                <span className="text-fg-faint">·</span>
                <span className="tabular">제출 {submittedAt}</span>
              </>
            )}
            {dirty && <span className="font-medium text-st-warn-fg">저장되지 않은 변경 사항</span>}
          </div>
        </div>

        <div className="flex flex-col gap-6 border-t border-hairline px-[calc(var(--pad-card)*1.75)] py-[calc(var(--pad-card)*1.5)]">
          <Field label="상태" hint="본부 취합본의 상태는 소속 팀 중 가장 나쁜 상태로 집계됩니다.">
            <div role="radiogroup" aria-label="보고 상태" className="inline-flex rounded-ctl border border-line bg-sunken p-0.5">
              {OPTIONS.map((o) => {
                const on = o.value === status;
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => edit(setStatus)(o.value)}
                    className={clsx(
                      "inline-flex h-7 items-center gap-1.5 rounded-[calc(var(--r-ctl)-2px)] px-3.5 text-body font-medium transition-colors",
                      on ? "bg-surface text-fg shadow-raised" : "text-fg-muted hover:text-fg",
                    )}
                  >
                    <span className={clsx("size-2 rounded-full", statusDot(o.value))} />
                    {o.value}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-caption text-fg-muted">{OPTIONS.find((o) => o.value === status)?.hint}</p>
          </Field>

          <Field id="f-done" label="이번 주 실적" required count={done.length}>
            <TextArea id="f-done" value={done} onChange={edit(setDone)} placeholder="완료한 일과 성과를 적어 주세요. 예) 기존 고객 재계약 2건 완료" />
          </Field>
          <Field id="f-risk" label="이슈·리스크" count={risk.length}>
            <TextArea id="f-risk" value={risk} onChange={edit(setRisk)} placeholder="일정·비용·자원 측면의 이슈와 원인, 필요한 지원을 적어 주세요." />
          </Field>
          <Field id="f-next" label="다음 주 계획" count={next.length}>
            <TextArea id="f-next" value={next} onChange={edit(setNext)} placeholder="다음 주에 할 일과 목표 일정을 적어 주세요." />
          </Field>

          <div className={clsx(
            "rounded-card border p-card transition-colors",
            agenda ? "border-st-warn-dot/40 bg-st-warn-bg/40" : "border-line bg-sunken/50",
          )}>
            <label className="flex cursor-pointer items-start gap-2.5">
              <Checkbox className="mt-0.5 bg-surface" checked={agenda} onCheckedChange={(v) => edit(setAgenda)(v === true)} />
              <span className="min-w-0">
                <span className="block text-strong fw-head text-fg">경영회의 안건 요청</span>
                <span className="mt-0.5 block text-caption text-fg-muted">체크하면 {divOf(report.team)} 취합본과 12-08 주간 경영회의 안건 후보에 올라갑니다.</span>
              </span>
            </label>
            {agenda && (
              <div className="mt-3 pl-[26px]">
                <TextArea value={agendaText} onChange={edit(setAgendaText)} ariaLabel="요청 안건" placeholder="의사결정이 필요한 내용과 배경을 한두 문장으로 적어 주세요." rows={2} />
              </div>
            )}
          </div>
        </div>

        <footer className="flex flex-wrap items-center gap-3 border-t border-hairline bg-sunken/40 px-[calc(var(--pad-card)*1.75)] py-3">
          <span className="text-caption text-fg-muted">마감 금 17:00 · 제출 후에도 마감 전까지 수정할 수 있습니다.</span>
          <div className="ml-auto flex items-center gap-2">
            <Btn variant="secondary" icon={<Save className="size-4" />} onClick={save}>임시 저장</Btn>
            <Btn variant="primary" icon={<Send className="size-4" />} onClick={submit}>{submittedAt ? "다시 제출" : "제출"}</Btn>
          </div>
        </footer>
      </article>

      <aside className="flex w-full max-w-[760px] flex-col gap-sect lg:sticky lg:top-4 lg:w-[272px] lg:shrink-0">
        <SideCard title="지난 보고" icon={<FileClock className="size-4" />}>
          <ul className="-mx-card">
            <li className="flex items-center gap-2 bg-selected/50 px-card py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-fg">{weekShort}</span>
                <span className="block text-caption text-fg-muted">{submittedAt ? `제출 ${submittedAt}` : "작성 중"}</span>
              </span>
              <StatusLozenge status={status} />
            </li>
            {PAST_REPORTS.map((p) => (
              <li key={p.week}>
                <button
                  type="button"
                  onClick={() => toast(`${report.team} · ${p.week} 보고`, { description: `${p.status} · 제출 ${p.submitted}` })}
                  className="flex w-full items-center gap-2 border-t border-hairline px-card py-2 text-left hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-fg">{p.week}</span>
                    <span className="block tabular text-caption text-fg-muted">제출 {p.submitted}</span>
                  </span>
                  <StatusLozenge status={p.status} />
                </button>
              </li>
            ))}
          </ul>
        </SideCard>

        <SideCard title="진행 중인 팀 Action" icon={<AiBadge label="자동 연결" />}>
          {teamActions.length === 0 ? (
            <p className="text-body text-fg-muted">진행 중인 Action이 없습니다.</p>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {teamActions.map((a) => (
                <li key={a.key} className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-caption"><IssueKey k={a.key} /></span>
                    <StatusLozenge status={a.status} />
                    <span className="ml-auto tabular text-caption text-fg-muted">~{a.due.slice(5)}</span>
                  </div>
                  <p className="mt-0.5 truncate text-body text-fg">{a.title}</p>
                </li>
              ))}
            </ul>
          )}
        </SideCard>

        <SideCard title="작성 가이드" icon={<BookOpenText className="size-4" />}>
          <ul className="flex flex-col gap-1.5 text-caption leading-relaxed text-fg-muted">
            <li>숫자와 기한을 함께 적으면 AI 취합 요약의 정확도가 높아집니다.</li>
            <li>Action 키(예: ACT-122)를 쓰면 원장에 자동 연결됩니다.</li>
            <li>의사결정이 필요하면 상태를 ‘위험’으로 두고 안건을 요청하세요.</li>
          </ul>
        </SideCard>
      </aside>
    </div>
  );
}

function Field({ id, label, hint, required, count, children }: {
  id?: string; label: string; hint?: string; required?: boolean; count?: number; children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-strong fw-head text-fg">
          {label}
          {required && <span className="ml-0.5 text-st-late-fg">*</span>}
        </label>
        {count != null && <span className="tabular text-caption text-fg-faint">{count}자</span>}
      </div>
      {hint && <p className="-mt-1 mb-2 text-caption text-fg-muted">{hint}</p>}
      {children}
    </div>
  );
}

function TextArea({ id, value, onChange, placeholder, rows = 3, ariaLabel }: {
  id?: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; ariaLabel?: string;
}) {
  return (
    <textarea
      id={id}
      value={value}
      rows={rows}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="block min-h-20 w-full resize-y rounded-ctl border border-line bg-surface px-3 py-2 text-body leading-relaxed text-fg outline-none transition-[border-color,box-shadow] field-sizing-content placeholder:text-fg-faint hover:border-fg-faint focus:border-brand focus:ring-2 focus:ring-brand/20"
    />
  );
}

function SideCard({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface p-card shadow-card">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-strong fw-head text-fg">{title}</h3>
        {icon && <span className="text-fg-faint">{icon}</span>}
      </header>
      {children}
    </section>
  );
}
