import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowDown, ArrowUp, Calendar, CalendarClock, CheckCircle2, Clock, FileText, Lock,
  MapPin, Pencil, RotateCcw, Send, Sparkles, Users, Video,
} from "lucide-react";
import { AiBadge, IssueKey, PageHeader, Person, PersonAvatar, StatusLozenge, Tag } from "@/components/kit";
import { isOverdue, mmdd, type ReportStatus } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { AvatarStack, Btn, IconBtn, SectionTitle } from "./ui";
import { dowOf } from "./state";

/* =====================================================================
   다음 회의 (회의 전) — 샘플 데이터
   ===================================================================== */
export const NEXT_ID = "M-1215";
export const NEXT_MEETING = {
  id: NEXT_ID,
  title: "주간 경영회의",
  date: "2026-12-15",
  start: "09:00",
  limit: 60,
  host: "대표이사",
  attendees: ["대표이사", "경영지원본부장", "사업본부장", "기술본부장", "박서준", "최민호", "정유나", "강도윤", "윤서연", "오태민"],
};

interface AgendaItem {
  id: string;
  title: string;
  team: string;
  source: string;
  status: ReportStatus;
  linked?: string;
  minutes: number;
  included: boolean;
  ai: string;
}

const SEED: AgendaItem[] = [
  { id: "G1", title: "가격 정책 확정 지연 · 외주 계약 재검토 결론", team: "영업2팀", source: "영업2팀 주간 보고", status: "주의", linked: "ACT-112", minutes: 15, included: true, ai: "안건 요청 · 외주 계약 재검토(지연)가 가격 정책을 막고 있음" },
  { id: "G2", title: "보안 점검 · 협력사 계정 범위 결정", team: "인프라팀", source: "인프라팀 주간 보고", status: "위험", linked: "ACT-140", minutes: 15, included: true, ai: "안건 요청 · 12-15 마감 당일, 취약 계정 정리 지연" },
  { id: "G3", title: "4분기 비용 절감 방안 보고", team: "재무팀", source: "재무팀 주간 보고", status: "주의", linked: "ACT-110", minutes: 10, included: true, ai: "안건 요청 · 지난 회의 전 보고 예정이던 항목" },
  { id: "G4", title: "A사 제안 제출 결과와 후속 일정", team: "사업본부", source: "사업본부 취합본", status: "정상", linked: "ACT-120", minutes: 10, included: true, ai: "AI 추천 · 12-11 제출 마감 결과 확인" },
  { id: "G5", title: "연말 프로모션 결과 공유", team: "마케팅팀", source: "마케팅팀 주간 보고", status: "정상", linked: "ACT-130", minutes: 5, included: true, ai: "AI 추천 · 지난 회의에서 '다음 회의 때 보자'고 한 항목" },
  { id: "G6", title: "면접관 일정 확보 요청", team: "인사팀", source: "인사팀 주간 보고", status: "정상", minutes: 5, included: false, ai: "AI 추천 · 정상 진행 중, 보고서 공유로 대체 가능" },
];
const REVIEW_MIN = 5;

type Phase = "draft" | "confirmed" | "sent";
interface PreState {
  items: AgendaItem[];
  phase: Phase;
  sentAt: string | null;
  toggle: (id: string) => void;
  move: (id: string, dir: -1 | 1) => void;
  setMinutes: (id: string, m: number) => void;
  confirm: () => void;
  reopen: () => void;
  send: () => void;
  reset: () => void;
}
export const usePreMeeting = create<PreState>((set, get) => ({
  items: SEED.map((x) => ({ ...x })),
  phase: "draft",
  sentAt: null,
  toggle: (id) => set({ items: get().items.map((x) => (x.id === id ? { ...x, included: !x.included } : x)) }),
  move: (id, dir) => {
    const list = [...get().items];
    const i = list.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set({ items: list });
  },
  setMinutes: (id, m) => set({ items: get().items.map((x) => (x.id === id ? { ...x, minutes: m } : x)) }),
  confirm: () => set({ phase: "confirmed" }),
  reopen: () => set({ phase: "draft", sentAt: null }),
  send: () => set({ phase: "sent", sentAt: "12-12(금) 17:40" }),
  reset: () => set({ items: SEED.map((x) => ({ ...x })), phase: "draft", sentAt: null }),
}));

/* ---------- 시간 계산 ---------- */
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const fmt = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;

function useSchedule() {
  const items = usePreMeeting((s) => s.items);
  const chosen = items.filter((x) => x.included);
  let t = toMin(NEXT_MEETING.start);
  const rows = chosen.map((x) => { const from = t; t += x.minutes; return { ...x, from: fmt(from), to: fmt(t) }; });
  const review = { from: fmt(t), to: fmt(t + REVIEW_MIN) };
  const total = chosen.reduce((s, x) => s + x.minutes, 0) + REVIEW_MIN;
  return { rows, review, total, end: fmt(toMin(NEXT_MEETING.start) + total) };
}

/* =====================================================================
   진행 단계
   ===================================================================== */
function Steps({ phase }: { phase: Phase }) {
  const steps = [
    { label: "안건 후보 수집", sub: "금 보고 마감 후 AI 취합" },
    { label: "본부장 확정", sub: "순서·시간 조정" },
    { label: "초대장 생성", sub: "확정 안건 자동 반영" },
    { label: "Outlook 반영", sub: "참석자에게 업데이트" },
  ];
  const doneN = phase === "draft" ? 1 : phase === "confirmed" ? 3 : 4;
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {steps.map((s, i) => {
        const done = i < doneN;
        const cur = i === doneN;
        return (
          <li
            key={s.label}
            className={cn(
              "flex items-center gap-2.5 rounded-card border px-3 py-2.5",
              done ? "border-st-done-dot/30 bg-st-done-bg/50" : cur ? "border-brand bg-selected" : "border-line bg-surface",
            )}
          >
            <span
              className={cn(
                "tabular inline-flex size-6 shrink-0 items-center justify-center rounded-full text-caption font-semibold",
                done ? "bg-st-done-dot text-white" : cur ? "bg-brand text-brand-fg" : "bg-sunken text-fg-muted",
              )}
            >
              {done ? <CheckCircle2 className="size-4" /> : i + 1}
            </span>
            <span className="min-w-0">
              <span className={cn("block truncate text-body font-semibold", done || cur ? "text-fg" : "text-fg-muted")}>{s.label}</span>
              <span className="block truncate text-caption text-fg-muted">{s.sub}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* =====================================================================
   왼쪽: 안건 후보 → 본부장 확정
   ===================================================================== */
function AgendaEditor() {
  const navigate = useNavigate();
  const { items, phase, toggle, move, setMinutes, confirm, reopen } = usePreMeeting(useShallow((s) => s));
  const { total } = useSchedule();
  const locked = phase !== "draft";
  const nIn = items.filter((x) => x.included).length;
  const over = total > NEXT_MEETING.limit;

  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <header className="flex flex-wrap items-start justify-between gap-3 px-card pt-card">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-title fw-head text-fg">사전 안건 후보</h2>
            <AiBadge label={`AI 추천 ${items.length}건`} />
          </div>
          <p className="mt-1 text-caption text-fg-muted">
            팀 주간 보고에서 안건으로 요청된 항목입니다. 본부장이 포함 여부·순서·시간을 정하고 확정하면 초대장이 만들어집니다.
          </p>
        </div>
      </header>

      <ul className="mt-3 border-t border-hairline">
        {items.map((x, i) => (
          <li
            key={x.id}
            className={cn(
              "flex gap-3 border-b border-hairline px-card py-3 last:border-b-0",
              !x.included && "bg-sunken/50",
            )}
          >
            <label className={cn("mt-0.5 flex shrink-0 items-start", locked ? "cursor-not-allowed" : "cursor-pointer")}>
              <input
                type="checkbox"
                checked={x.included}
                disabled={locked}
                onChange={() => toggle(x.id)}
                aria-label={`${x.title} 안건 포함`}
                className="size-4 accent-[var(--color-brand)]"
              />
            </label>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn("text-body font-semibold", x.included ? "text-fg" : "text-fg-muted line-through decoration-fg-faint")}>
                  {x.title}
                </span>
                {x.linked && <IssueKey k={x.linked} className="text-caption" />}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-muted">
                <button
                  type="button"
                  onClick={() => navigate("/reports")}
                  className="inline-flex items-center gap-1 hover:text-brand hover:underline"
                >
                  <FileText className="size-4 text-fg-faint" />{x.source}
                </button>
                <StatusLozenge status={x.status} />
                <span className="inline-flex items-center gap-1 text-ai-fg">
                  <Sparkles className="size-3" />{x.ai}
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-start gap-1">
              <select
                value={x.minutes}
                disabled={locked || !x.included}
                onChange={(e) => setMinutes(x.id, Number(e.target.value))}
                aria-label="배정 시간"
                className="tabular h-7 rounded-ctl border border-line bg-surface px-1.5 text-caption text-fg disabled:opacity-50"
              >
                {[5, 10, 15, 20, 30].map((m) => <option key={m} value={m}>{m}분</option>)}
              </select>
              <IconBtn label="위로" disabled={locked || i === 0} onClick={() => move(x.id, -1)} className="disabled:opacity-30">
                <ArrowUp className="size-4" />
              </IconBtn>
              <IconBtn label="아래로" disabled={locked || i === items.length - 1} onClick={() => move(x.id, 1)} className="disabled:opacity-30">
                <ArrowDown className="size-4" />
              </IconBtn>
            </div>
          </li>
        ))}
      </ul>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-sunken/60 px-card py-3">
        <div className="flex flex-wrap items-center gap-3 text-caption text-fg-muted">
          <span className="tabular text-body font-semibold text-fg">포함 {nIn}건</span>
          <span className={cn("tabular inline-flex items-center gap-1", over ? "font-semibold text-st-late-fg" : "")}>
            <Clock className="size-4" />
            총 {total}분 / {NEXT_MEETING.limit}분
            {over && <><AlertTriangle className="size-4" /> 시간 초과</>}
          </span>
          <span>Action 점검 {REVIEW_MIN}분 자동 포함</span>
        </div>
        {phase === "draft" ? (
          <Btn
            variant="primary"
            size="md"
            disabled={nIn === 0}
            onClick={() => { confirm(); toast.success("사전 안건 확정", { description: `${nIn}건으로 Outlook 초대장 초안이 만들어졌습니다.` }); }}
          >
            <Lock className="size-4" />안건 확정 · 초대장 생성
          </Btn>
        ) : (
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-st-done-fg">
              <CheckCircle2 className="size-4" />본부장 확정 완료
            </span>
            <Btn variant="outline" onClick={reopen}><Pencil className="size-4" />다시 수정</Btn>
          </span>
        )}
      </footer>
    </section>
  );
}

function OverdueActions() {
  const actions = useApp((s) => s.actions);
  const list = actions.filter(isOverdue);
  return (
    <section>
      <SectionTitle
        title="기한 지난 Action"
        count={list.length}
        hint="Action 원장에서 자동으로 가져와 초대장 마지막 안건(Action 점검)에 붙습니다."
      />
      <ul className="overflow-hidden rounded-card border border-line bg-surface">
        {list.map((a) => (
          <li key={a.key} className="grid h-row grid-cols-[72px_minmax(0,1fr)_120px_56px_56px] items-center gap-3 border-b border-hairline px-3 last:border-b-0">
            <IssueKey k={a.key} className="text-left" />
            <span className="truncate text-body text-fg">{a.title}</span>
            <Person name={a.owner} size={20} />
            <span className="tabular text-body text-st-late-fg">{mmdd(a.due)}</span>
            <span className="flex justify-end"><StatusLozenge status={a.status} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* =====================================================================
   오른쪽: Outlook 초대장 미리보기
   ===================================================================== */
const OUTLOOK = "#0F6CBD";

function InviteField({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-hairline px-4 py-2.5 text-body">
      <span className="mt-0.5 inline-flex w-16 shrink-0 items-center gap-1.5 text-caption font-medium text-fg-muted">{icon}{label}</span>
      <div className="min-w-0 flex-1 text-fg">{children}</div>
    </div>
  );
}

function InvitePreview() {
  const navigate = useNavigate();
  const { phase, sentAt, send, reset } = usePreMeeting();
  const actions = useApp((s) => s.actions);
  const overdue = actions.filter(isOverdue);
  const { rows, review, end } = useSchedule();
  const m = NEXT_MEETING;
  const draft = phase === "draft";

  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      {/* Outlook 상단 바 */}
      <div className="flex items-center gap-2 px-4 py-2.5 text-white" style={{ background: OUTLOOK }}>
        <CalendarClock className="size-4" />
        <span className="text-body font-semibold">Outlook · 모임 초대장</span>
        <span className="ml-auto rounded-tag bg-white/20 px-1.5 py-0.5 text-caption font-semibold">
          {draft ? "미리보기" : phase === "confirmed" ? "반영 대기" : "반영 완료"}
        </span>
      </div>

      {draft && (
        <div className="flex items-center gap-2 border-b border-st-warn-dot/30 bg-st-warn-bg px-4 py-2 text-caption font-medium text-st-warn-fg">
          <Lock className="size-4" />본부장 확정 전 초안 · 왼쪽에서 바꾸면 여기에 바로 반영됩니다
        </div>
      )}
      <div className={cn("relative transition-opacity", draft && "opacity-60")}>
        <InviteField icon={<FileText className="size-4" />} label="제목">
          <span className="font-semibold">[12월 3주차] {m.title} · 사전 안건 {rows.length}건</span>
        </InviteField>
        <InviteField icon={<Users className="size-4" />} label="참석자">
          <span className="flex flex-wrap gap-1">
            {m.attendees.map((n) => (
              <span key={n} className="inline-flex h-6 items-center gap-1 rounded-full bg-sunken pl-0.5 pr-2 text-caption text-fg">
                <PersonAvatar name={n} size={20} />{n}
              </span>
            ))}
          </span>
        </InviteField>
        <InviteField icon={<Calendar className="size-4" />} label="일시">
          <span className="tabular">{m.date} ({dowOf(m.date)}) {m.start} – {end}</span>
        </InviteField>
        <InviteField icon={<MapPin className="size-4" />} label="위치">
          <span className="inline-flex items-center gap-1.5"><Video className="size-4" style={{ color: "#5B5FC7" }} />Microsoft Teams 모임</span>
        </InviteField>

        {/* 본문 */}
        <div className="px-4 py-4 text-body text-fg">
          <p>안녕하세요. 12월 3주차 주간 경영회의 사전 안건을 공유드립니다.</p>
          <p className="mt-1 text-fg-subtle">안건별 원본 보고를 미리 확인하고 참석 부탁드립니다.</p>

          <table className="mt-3 w-full border-collapse text-caption">
            <thead>
              <tr className="bg-sunken text-left text-fg-muted">
                <th className="w-[84px] border border-hairline px-2 py-1.5 font-semibold">시간</th>
                <th className="border border-hairline px-2 py-1.5 font-semibold">안건</th>
                <th className="w-[76px] border border-hairline px-2 py-1.5 font-semibold">요청</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className="align-top">
                  <td className="tabular border border-hairline px-2 py-1.5 text-fg-subtle">{r.from}–{r.to}</td>
                  <td className="border border-hairline px-2 py-1.5">
                    <span className="font-semibold text-fg">{i + 1}. {r.title}</span>
                    <button type="button" onClick={() => navigate("/reports")} className="mt-0.5 block text-left hover:underline" style={{ color: OUTLOOK }}>
                      원본: {r.source}{r.linked ? ` · ${r.linked}` : ""}
                    </button>
                  </td>
                  <td className="border border-hairline px-2 py-1.5 text-fg-subtle">{r.team}</td>
                </tr>
              ))}
              <tr className="align-top">
                <td className="tabular border border-hairline px-2 py-1.5 text-fg-subtle">{review.from}–{review.to}</td>
                <td className="border border-hairline px-2 py-1.5">
                  <span className="font-semibold text-fg">{rows.length + 1}. 기한 지난 Action 점검 ({overdue.length}건)</span>
                  <span className="mt-0.5 block text-fg-subtle">
                    {overdue.map((a) => `${a.key} ${a.title} (${a.owner}, ${mmdd(a.due)})`).join(" · ")}
                  </span>
                </td>
                <td className="border border-hairline px-2 py-1.5 text-fg-subtle">Action 원장</td>
              </tr>
            </tbody>
          </table>

          <p className="mt-3 text-caption text-fg-muted">
            참고: <button type="button" onClick={() => navigate("/reports")} className="hover:underline" style={{ color: OUTLOOK }}>12월 2주차 본부 취합본</button>
            {" · "}이 안건은 주간회의 실행관리 앱에서 본부장 확정 후 자동 작성되었습니다.
          </p>
        </div>
      </div>

      {/* 하단 액션 */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-sunken/60 px-4 py-3">
        {phase === "sent" ? (
          <>
            <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-st-done-fg">
              <CheckCircle2 className="size-4" />{sentAt} 반영 · 참석자 {m.attendees.length}명에게 업데이트 알림
            </span>
            <Btn variant="ghost" onClick={reset}><RotateCcw className="size-4" />데모 초기화</Btn>
          </>
        ) : (
          <>
            <span className="text-caption text-fg-muted">
              {draft ? "본부장 확정 후 반영할 수 있습니다." : "기존 정기 모임(화 09:00) 초대장 본문을 업데이트합니다."}
            </span>
            <Btn
              variant="primary"
              size="md"
              disabled={draft}
              onClick={() => {
                send();
                toast.success("Outlook 초대장에 반영됨", { description: `참석자 ${m.attendees.length}명에게 모임 업데이트가 발송됩니다. (데모: 실제 발송 없음)` });
              }}
            >
              <Send className="size-4" />Outlook 초대장에 반영
            </Btn>
          </>
        )}
      </footer>
    </section>
  );
}

/* =====================================================================
   회의 전 상세
   ===================================================================== */
export function PreMeetingDetail() {
  const phase = usePreMeeting((s) => s.phase);
  const m = NEXT_MEETING;
  const chip =
    phase === "draft" ? <Tag className="gap-1.5 bg-st-warn-bg text-st-warn-fg"><span className="size-1.5 rounded-full bg-st-warn-dot" />본부장 확정 대기</Tag>
    : phase === "confirmed" ? <Tag className="gap-1.5 bg-st-doing-bg text-st-doing-fg"><span className="size-1.5 rounded-full bg-st-doing-dot" />초대장 반영 대기</Tag>
    : <Tag className="gap-1.5 bg-st-done-bg text-st-done-fg"><span className="size-1.5 rounded-full bg-st-done-dot" />초대장 반영 완료</Tag>;

  return (
    <article className="mx-auto w-full max-w-[1240px] min-w-0">
      <PageHeader crumbs={["회의", m.title, mmdd(m.date)]} title={`${mmdd(m.date)} ${m.title}`}>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-b border-hairline pb-5 text-body text-fg-subtle">
          {chip}
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="size-4 text-fg-muted" />
            <span className="tabular">{m.date} ({dowOf(m.date)}) · {m.start} 예정 · 정기 모임</span>
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="text-fg-muted">주관</span>
            <Person name={m.host} size={20} />
          </span>
          <span className="inline-flex items-center gap-2">
            <AvatarStack names={m.attendees} />
            <span className="tabular text-fg-muted">참석 {m.attendees.length}명</span>
          </span>
        </div>
      </PageHeader>

      <div className="flex flex-col gap-6">
        <Steps phase={phase} />
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_480px]">
          <div className="flex min-w-0 flex-col gap-6">
            <AgendaEditor />
            <OverdueActions />
          </div>
          <div className="xl:sticky xl:top-[72px]">
            <InvitePreview />
          </div>
        </div>
      </div>
    </article>
  );
}
