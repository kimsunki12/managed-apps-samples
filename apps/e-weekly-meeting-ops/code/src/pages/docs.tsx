import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  BookOpen, Check, CheckCircle2, ChevronRight, Clock, Eye, FilePlus2, FileText, Folder, FolderOpen, History,
  Info, LayoutTemplate, Link2, ListChecks, MoreHorizontal, NotebookPen, PencilLine, Plus, ScrollText, Search,
  Share2, Sparkles, Users,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AiBadge, EmptyState, IssueKey, OrgDot, Person, PersonAvatar, PriorityIcon, StatusLozenge } from "@/components/kit";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { DIVISIONS, DOC_PAGES, MEETINGS, ORG, PEOPLE, isOverdue, mmdd, type DocPage } from "@/lib/mock";

const FOLDERS: DocPage["folder"][] = ["운영", "양식", "회의록 보관"];

/* ---------- 로컬 프리미티브 ---------- */
function DocStatus({ status }: { status: DocPage["status"] }) {
  const tone =
    status === "확정" ? "bg-st-done-bg text-st-done-fg" : status === "검토 중" ? "bg-st-doing-bg text-st-doing-fg" : "bg-st-todo-bg text-st-todo-fg";
  const dot = status === "확정" ? "bg-st-done-dot" : status === "검토 중" ? "bg-st-doing-dot" : "bg-st-todo-dot";
  return (
    <span className={cn("inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-tag px-1.5 text-caption font-semibold", tone)}>
      <span className={cn("size-1.5 rounded-full", dot)} />
      {status}
    </span>
  );
}

function SmallBtn({ icon, children, onClick, primary = false }: { icon?: ReactNode; children: ReactNode; onClick?: () => void; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-ctl px-2.5 text-body font-medium transition-colors",
        primary
          ? "bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
          : "border border-line bg-surface text-fg-subtle hover:bg-hover hover:text-fg",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function IconBtn({ label, onClick, children }: { label: string; onClick?: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex size-7 items-center justify-center rounded-ctl text-fg-muted transition-colors hover:bg-hover hover:text-fg"
    >
      {children}
    </button>
  );
}

function H2({ children }: { children: ReactNode }) {
  return <h2 className="mt-10 mb-3 text-[calc(var(--fs-title)*1.25)] fw-head tracking-tight text-fg">{children}</h2>;
}
function P({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("my-3 text-body leading-7 text-fg", className)}>{children}</p>;
}
function Callout({ icon, children, tone = "neutral" }: { icon?: ReactNode; children: ReactNode; tone?: "neutral" | "ai" }) {
  return (
    <div
      className={cn(
        "my-5 flex gap-3 rounded-card px-4 py-3 text-body leading-relaxed",
        tone === "ai" ? "border border-ai-line bg-ai-bg/60 text-fg" : "bg-sunken text-fg",
      )}
    >
      <span className={cn("mt-0.5 shrink-0", tone === "ai" ? "text-ai-strong" : "text-fg-muted")}>{icon ?? <Info className="size-4" />}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
function DocTable({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="my-4 overflow-x-auto rounded-card border border-line">
      <table className="w-full border-collapse text-body">
        <thead>
          <tr className="bg-sunken">
            {head.map((h, i) => (
              <th key={i} className="h-9 border-b border-line px-3 text-left text-caption font-semibold whitespace-nowrap text-fg-muted">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-b [&_td]:border-hairline [&_td]:px-3 [&_td]:py-2.5 [&_tr:last-child_td]:border-b-0">{children}</tbody>
      </table>
    </div>
  );
}

/* ---------- 페이지 본문 ---------- */
function RulePage() {
  const rules: { title: string; desc: string; tag: string }[] = [
    { title: "보고 마감 금 17:00", desc: "팀 주간 보고는 매주 금요일 17:00까지 제출합니다. 마감 경과 시 보고 담당에게 리마인드가 발송됩니다.", tag: "주간 보고" },
    { title: "경영회의 월 09:00", desc: "주간 경영회의는 매주 월요일 09:00에 열립니다. 안건은 본부 취합본과 '주의·위험' 보고에서 자동 추천됩니다.", tag: "회의" },
    { title: "지시 사항은 주관자 확정 후 원장 등록", desc: "회의록에서 AI가 추출한 지시 후보는 회의 주관자가 확정해야 Action 원장에 등록됩니다.", tag: "Action" },
    { title: "기한 D-1 리마인드", desc: "기한 하루 전 09:00에 담당자에게 Teams 리마인드가 발송됩니다.", tag: "자동화" },
    { title: "지연 시 지시자 알림", desc: "기한이 지나도 완료되지 않으면 상태가 '지연'으로 바뀌고 지시자에게 알림이 발송됩니다.", tag: "자동화" },
    { title: "완료는 담당자가 증빙과 함께 변경", desc: "완료 처리는 담당자만 가능하며, 결과물 링크 또는 첨부를 증빙으로 남겨야 합니다.", tag: "Action" },
  ];
  const rhythm = [
    { day: "금", time: "17:00", label: "팀 주간 보고 마감" },
    { day: "토", time: "08:00", label: "AI 본부 취합 · 안건 추천" },
    { day: "월", time: "09:00", label: "주간 경영회의" },
    { day: "월", time: "회의 후", label: "지시 사항 확정 · 원장 등록" },
  ];
  return (
    <>
      <Callout>
        <span className="font-semibold">이 페이지의 규칙은 Agent 동작 기준으로 사용됩니다.</span>{" "}
        <span className="text-fg-muted">규칙을 수정하면 다음 주기부터 리마인드·알림·안건 추천에 반영됩니다.</span>
      </Callout>
      <P>
        주간 경영회의에서 나온 지시 사항이 누락 없이 실행되도록 보고 → 회의 → Action → 점검의 흐름을 한 곳에서 관리합니다.
        아래 규칙은 모든 본부·팀에 동일하게 적용됩니다.
      </P>

      <H2>주간 리듬</H2>
      <div className="my-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {rhythm.map((r, i) => (
          <div key={i} className="rounded-card border border-line bg-surface p-3">
            <div className="flex items-center gap-1.5 text-caption text-fg-muted">
              <span className="inline-flex size-5 items-center justify-center rounded-tag bg-sunken font-semibold text-fg-subtle">{r.day}</span>
              <span className="tabular">{r.time}</span>
            </div>
            <div className="mt-2 text-body font-medium text-fg">{r.label}</div>
          </div>
        ))}
      </div>

      <H2>실행관리 규칙</H2>
      <ol className="my-4 flex flex-col">
        {rules.map((r, i) => (
          <li key={i} className="flex gap-3 border-b border-hairline py-3 last:border-b-0">
            <span className="tabular inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-sunken text-caption font-semibold text-fg-subtle">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-semibold text-fg">{r.title}</span>
                <span className="inline-flex h-5 items-center rounded-tag border border-line px-1.5 text-caption text-fg-muted">{r.tag}</span>
              </div>
              <p className="mt-1 text-body leading-relaxed text-fg-subtle">{r.desc}</p>
            </div>
          </li>
        ))}
      </ol>

      <H2>예외 처리</H2>
      <P>
        기한 조정이 필요한 경우 담당자가 사유를 댓글로 남기고 지시자 승인 후 기한을 변경합니다. 승인 이력은 Action의 변경 이력에 자동으로 기록됩니다.
      </P>
    </>
  );
}

function OrgPage() {
  const rows = DIVISIONS.flatMap((d) =>
    ORG[d].map((team, i) => {
      const lead = PEOPLE.find((p) => p.team === team && p.title === "팀장");
      const reporter = PEOPLE.find((p) => p.team === team && p.title !== "팀장") ?? lead;
      return { d, team, lead, reporter, first: i === 0, span: ORG[d].length };
    }),
  );
  return (
    <>
      <P>
        주간 보고 취합과 Action 담당자 지정에 사용하는 조직 기준입니다. Agent는 이 표를 기준으로 본부별 취합본을 만들고, 미제출 시 보고 담당에게 리마인드를 보냅니다.
      </P>
      <div className="my-4 flex flex-wrap gap-2 text-caption text-fg-muted">
        <span className="tabular rounded-tag bg-sunken px-2 py-1">본부 {DIVISIONS.length}</span>
        <span className="tabular rounded-tag bg-sunken px-2 py-1">팀 {rows.length}</span>
        <span className="tabular rounded-tag bg-sunken px-2 py-1">구성원 {PEOPLE.length}</span>
      </div>
      <DocTable head={["본부", "팀", "팀장", "보고 담당"]}>
        {rows.map((r) => (
          <tr key={r.team} className="hover:bg-hover">
            {r.first && (
              <td rowSpan={r.span} className="align-top font-medium text-fg">
                <OrgDot team={r.team} showDiv />
              </td>
            )}
            <td className="text-fg">{r.team}</td>
            <td>{r.lead ? <Person name={r.lead.name} size={20} /> : <span className="text-fg-faint">미지정</span>}</td>
            <td>
              {r.reporter ? (
                <span className="inline-flex items-center gap-2">
                  <Person name={r.reporter.name} size={20} />
                  <span className="text-caption text-fg-muted">{r.reporter.title}</span>
                </span>
              ) : (
                <span className="text-fg-faint">미지정</span>
              )}
            </td>
          </tr>
        ))}
      </DocTable>
      <Callout>
        조직 개편이 있으면 이 페이지를 먼저 수정한 뒤 <span className="font-semibold">검토 중 → 확정</span>으로 상태를 바꿔 주세요. 확정 전까지 Agent는 이전 매핑을 사용합니다.
      </Callout>
    </>
  );
}

function FormPage() {
  const navigate = useNavigate();
  const blocks: { label: string; required: boolean; placeholder: string; kind?: "status" }[] = [
    { label: "상태", required: true, placeholder: "", kind: "status" },
    { label: "이번 주 실적", required: true, placeholder: "완료한 Action과 주요 성과를 3줄 이내로 작성하세요. 예) 직무별 채용 인원 산정 완료 (ACT-102)" },
    { label: "이슈·리스크", required: true, placeholder: "일정·예산·의존 관계에 영향을 주는 이슈를 적어 주세요. 없으면 '없음'." },
    { label: "다음 주 계획", required: true, placeholder: "다음 주에 완료할 항목과 기한을 적어 주세요." },
    { label: "회의 안건 요청", required: false, placeholder: "경영회의에서 논의가 필요한 사항이 있으면 요청 사유와 함께 적어 주세요." },
  ];
  return (
    <>
      <P>각 팀은 매주 금요일 17:00까지 아래 양식으로 주간 보고를 제출합니다. Agent는 '상태'와 '이슈·리스크'를 기준으로 안건을 추천합니다.</P>
      <div className="my-6 overflow-hidden rounded-card border border-line">
        <div className="flex items-center gap-2 border-b border-line bg-sunken px-4 py-2.5">
          <LayoutTemplate className="size-4 text-fg-muted" />
          <span className="text-body font-semibold text-fg">템플릿 미리보기 · 팀 주간 보고</span>
          <span className="ml-auto text-caption text-fg-muted">5개 필드</span>
        </div>
        <div className="flex flex-col gap-3 p-4">
          {blocks.map((b) => (
            <div key={b.label} className="rounded-ctl border border-dashed border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="text-body font-semibold text-fg">{b.label}</span>
                {b.required ? (
                  <span className="text-caption font-medium text-st-late-fg">필수</span>
                ) : (
                  <span className="text-caption text-fg-faint">선택</span>
                )}
              </div>
              {b.kind === "status" ? (
                <div className="mt-2 flex items-center gap-2">
                  <StatusLozenge status="정상" />
                  <StatusLozenge status="주의" />
                  <StatusLozenge status="위험" />
                  <span className="text-caption text-fg-faint">중 하나 선택</span>
                </div>
              ) : (
                <p className="mt-1.5 text-body text-fg-faint italic">{b.placeholder}</p>
              )}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line bg-sunken/50 px-4 py-3">
          <span className="text-caption text-fg-muted">제출 후 본부 취합본에 자동 반영됩니다.</span>
          <SmallBtn primary icon={<PencilLine className="size-4" />} onClick={() => navigate("/reports")}>이 양식으로 보고 작성</SmallBtn>
        </div>
      </div>
      <H2>작성 가이드</H2>
      <ul className="my-3 list-disc space-y-1.5 pl-5 text-body leading-7 text-fg marker:text-fg-faint">
        <li>Action과 관련된 내용은 ACT 번호를 함께 적으면 원장과 자동으로 연결됩니다.</li>
        <li>'주의'·'위험'은 이슈·리스크 항목을 반드시 채워야 합니다.</li>
        <li>회의 안건 요청은 본부장 검토 후 안건으로 확정됩니다.</li>
      </ul>
    </>
  );
}

function ActFormPage() {
  const fields: { name: string; required: boolean; desc: string }[] = [
    { name: "제목", required: true, desc: "동사로 끝나는 결과 중심 문장. 예) 견적·가격 정책 검토" },
    { name: "담당자", required: true, desc: "실행 책임자 1명. 조직 매핑의 구성원 중에서 선택" },
    { name: "기한", required: true, desc: "YYYY-MM-DD. D-1 리마인드와 지연 판정 기준" },
    { name: "우선순위", required: true, desc: "상 · 중 · 하. 기본값 '중'" },
    { name: "상위 Action", required: false, desc: "큰 지시의 하위 작업일 때 상위 ACT 번호 지정" },
    { name: "연결 이슈", required: false, desc: "막힘 · 선행 · 관련 관계와 메모" },
    { name: "원본 회의록", required: true, desc: "회의 ID와 지시 발언 인용. AI 추출 시 자동 입력" },
  ];
  return (
    <>
      <P>회의에서 확정된 지시 사항을 Action 원장에 등록할 때 사용하는 필드 정의입니다. AI 추출 결과도 이 기준으로 검증됩니다.</P>
      <DocTable head={["필드", "필수", "설명"]}>
        {fields.map((f) => (
          <tr key={f.name} className="hover:bg-hover">
            <td className="font-medium whitespace-nowrap text-fg">{f.name}</td>
            <td>
              {f.required ? (
                <span className="inline-flex items-center gap-1 text-st-done-fg"><Check className="size-4" /> 필수</span>
              ) : (
                <span className="text-fg-faint">선택</span>
              )}
            </td>
            <td className="text-fg-subtle">{f.desc}</td>
          </tr>
        ))}
      </DocTable>
      <H2>입력 예시</H2>
      <div className="my-4 rounded-card border border-line bg-surface p-card">
        <div className="flex flex-wrap items-center gap-2 text-body">
          <PriorityIcon p="상" />
          <IssueKey k="ACT-122" />
          <span className="font-medium text-fg">견적·가격 정책 검토</span>
          <span className="ml-auto"><StatusLozenge status="진행" /></span>
        </div>
        <dl className="mt-3 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-body">
          <dt className="text-fg-muted">담당자</dt><dd><Person name="윤서연" size={20} sub /></dd>
          <dt className="text-fg-muted">기한</dt><dd className="tabular text-fg">2026-12-09</dd>
          <dt className="text-fg-muted">상위 Action</dt><dd><IssueKey k="ACT-120" /></dd>
          <dt className="text-fg-muted">원본 회의록</dt>
          <dd className="text-fg-subtle">M-1201 · “견적·가격 정책 검토 건은 12-09까지 진행 상황 공유 바랍니다.”</dd>
        </dl>
      </div>
    </>
  );
}

function MinutesPage({ meetingId, draft }: { meetingId: string; draft: boolean }) {
  const actions = useApp((s) => s.actions);
  const openAction = useApp((s) => s.openAction);
  const m = MEETINGS.find((x) => x.id === meetingId);
  if (!m) return <EmptyState title="회의 정보를 찾을 수 없습니다" />;
  const derived = actions.filter((a) => a.meeting === m.id);
  return (
    <>
      {draft && (
        <Callout tone="ai" icon={<Sparkles className="size-4" />}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ai-strong">AI가 작성한 회의록 초안입니다.</span>
            <AiBadge label="AI 초안" />
          </div>
          <p className="mt-1 text-fg-subtle">주관자 검토 후 확정하면 지시 후보가 Action 원장에 등록됩니다.</p>
        </Callout>
      )}
      <div className="my-5 overflow-hidden rounded-card border border-line">
        <dl className="grid grid-cols-[96px_minmax(0,1fr)] text-body [&>dd]:border-b [&>dd]:border-hairline [&>dd]:px-3 [&>dd]:py-2.5 [&>dt]:border-b [&>dt]:border-hairline [&>dt]:bg-sunken [&>dt]:px-3 [&>dt]:py-2.5">
          <dt className="text-fg-muted">일시</dt>
          <dd className="tabular text-fg">{m.date} · {m.duration}</dd>
          <dt className="text-fg-muted">주관</dt>
          <dd><Person name={m.host} size={20} /></dd>
          <dt className="border-b-0! text-fg-muted">참석자</dt>
          <dd className="border-b-0!">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {m.attendees.map((a) => <Person key={a} name={a} size={20} />)}
            </div>
          </dd>
        </dl>
      </div>

      {m.agenda.length > 0 && (
        <>
          <H2>안건</H2>
          <ol className="my-3 list-decimal space-y-1.5 pl-5 text-body leading-7 text-fg marker:text-fg-muted">
            {m.agenda.map((a) => (
              <li key={a.title}>
                {a.title} <span className="text-caption text-fg-muted">— {a.source}</span>
              </li>
            ))}
          </ol>
        </>
      )}

      <H2>요약</H2>
      <ul className="my-3 list-disc space-y-1.5 pl-5 text-body leading-7 text-fg marker:text-fg-faint">
        {m.summary.map((s) => <li key={s}>{s}</li>)}
      </ul>

      <H2>결정 사항</H2>
      {m.decisions.length ? (
        <ul className="my-3 flex flex-col gap-2">
          {m.decisions.map((d) => (
            <li key={d} className="flex items-start gap-2 text-body text-fg">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-st-done-dot" />
              {d}
            </li>
          ))}
        </ul>
      ) : (
        <P className="text-fg-faint">기록된 결정 사항이 없습니다.</P>
      )}

      <H2>도출된 Action</H2>
      {derived.length ? (
        <DocTable head={["키", "제목", "담당자", "기한", "상태"]}>
          {derived.map((a) => (
            <tr key={a.key} onClick={() => openAction(a.key)} className="cursor-pointer hover:bg-hover">
              <td><IssueKey k={a.key} /></td>
              <td className="text-fg">{a.title}</td>
              <td><Person name={a.owner} size={20} /></td>
              <td className={cn("tabular whitespace-nowrap", isOverdue(a) ? "font-semibold text-st-late-fg" : "text-fg-subtle")}>{mmdd(a.due)}</td>
              <td><StatusLozenge status={a.status} /></td>
            </tr>
          ))}
        </DocTable>
      ) : (
        <P className="text-fg-faint">아직 등록된 Action이 없습니다.</P>
      )}
    </>
  );
}

function PageBody({ page }: { page: DocPage }) {
  switch (page.id) {
    case "rule": return <RulePage />;
    case "org": return <OrgPage />;
    case "form": return <FormPage />;
    case "act": return <ActFormPage />;
    case "m1208": return <MinutesPage meetingId="M-1208" draft />;
    case "m1201": return <MinutesPage meetingId="M-1201" draft={false} />;
    default: return <EmptyState title="빈 페이지" desc="아직 내용이 없습니다." />;
  }
}

/* ---------- 템플릿 팝오버 ---------- */
const TEMPLATES: { name: string; desc: string; icon: ReactNode }[] = [
  { name: "주간 보고", desc: "상태 · 실적 · 이슈 · 계획", icon: <FileText className="size-4" /> },
  { name: "회의록", desc: "참석자 · 요약 · 결정 · Action", icon: <NotebookPen className="size-4" /> },
  { name: "Action 입력", desc: "필드 정의와 입력 예시", icon: <ListChecks className="size-4" /> },
  { name: "운영 규칙", desc: "리듬 · 규칙 · 예외 처리", icon: <ScrollText className="size-4" /> },
];

function TemplatePicker() {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2.5 text-body font-medium text-fg-subtle transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-hover"
        >
          <LayoutTemplate className="size-4" /> 템플릿
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 rounded-card border-line p-1.5 shadow-overlay">
        <div className="px-2 pt-1 pb-2 text-caption font-semibold text-fg-muted">템플릿으로 새 페이지</div>
        <ul className="flex flex-col">
          {TEMPLATES.map((t) => (
            <li key={t.name}>
              <button
                type="button"
                onClick={() => { setOpen(false); toast.success(`'${t.name}' 템플릿으로 새 페이지를 만들었습니다`); }}
                className="flex w-full items-center gap-3 rounded-ctl px-2 py-2 text-left hover:bg-hover"
              >
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-ctl border border-line bg-sunken text-fg-subtle">{t.icon}</span>
                <span className="min-w-0">
                  <span className="block text-body font-medium text-fg">{t.name}</span>
                  <span className="block truncate text-caption text-fg-muted">{t.desc}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/* ---------- 페이지 ---------- */
export function DocsPage() {
  const [selected, setSelected] = useState("rule");
  const [query, setQuery] = useState("");
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({ 운영: true, 양식: true, "회의록 보관": true });

  const page = DOC_PAGES.find((p) => p.id === selected) ?? DOC_PAGES[0];
  const q = query.trim();
  const visible = useMemo(() => DOC_PAGES.filter((p) => !q || p.title.includes(q)), [q]);

  const copyLink = () => {
    const url = `${window.location.origin}${window.location.pathname}#/docs?page=${page.id}`;
    navigator.clipboard?.writeText(url).catch(() => undefined);
    toast.success("페이지 링크를 복사했습니다", { description: url });
  };

  return (
    <div className="-mx-page -my-6 flex min-h-[calc(100vh-3rem)]">
      {/* ---------- 페이지 트리 ---------- */}
      <aside className="sticky top-12 hidden h-[calc(100vh-3rem)] w-[260px] shrink-0 flex-col overflow-y-auto border-r border-line bg-sunken/50 md:flex">
        <div className="flex items-center gap-2.5 px-3 pt-4 pb-3">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-ctl bg-brand text-brand-fg">
            <BookOpen className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-strong fw-head text-fg">실행관리 스페이스</div>
            <div className="truncate text-caption text-fg-muted">주간회의 실행관리 · {DOC_PAGES.length}페이지</div>
          </div>
          <IconBtn label="스페이스 설정"><MoreHorizontal className="size-4" /></IconBtn>
        </div>

        <div className="px-3">
          <label className="flex h-8 items-center gap-2 rounded-ctl border border-line bg-surface px-2 text-body focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
            <Search className="size-4 shrink-0 text-fg-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="페이지 검색"
              className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-faint"
            />
          </label>
        </div>

        <div className="mt-4 flex items-center justify-between px-4">
          <span className="text-caption font-semibold text-fg-faint">페이지</span>
          <IconBtn label="페이지 추가" onClick={() => toast("새 페이지 (데모)")}><Plus className="size-4" /></IconBtn>
        </div>

        <nav className="mt-1 flex flex-col gap-0.5 px-2 pb-3" aria-label="페이지 트리">
          {FOLDERS.map((f) => {
            const items = visible.filter((p) => p.folder === f);
            if (q && !items.length) return null;
            const isOpen = !!q || openFolders[f];
            return (
              <div key={f}>
                <button
                  type="button"
                  onClick={() => setOpenFolders((s) => ({ ...s, [f]: !s[f] }))}
                  aria-expanded={isOpen}
                  className="flex h-8 w-full items-center gap-1.5 rounded-ctl px-1.5 text-left text-body font-medium text-fg-subtle hover:bg-hover"
                >
                  <ChevronRight className={cn("size-4 shrink-0 text-fg-faint transition-transform", isOpen && "rotate-90")} />
                  {isOpen ? <FolderOpen className="size-4 shrink-0 text-fg-muted" /> : <Folder className="size-4 shrink-0 text-fg-muted" />}
                  <span className="flex-1 truncate">{f}</span>
                  <span className="tabular text-caption text-fg-faint">{items.length}</span>
                </button>
                {isOpen && (
                  <ul className="flex flex-col gap-0.5">
                    {items.map((p) => {
                      const on = p.id === selected;
                      return (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => setSelected(p.id)}
                            aria-current={on ? "page" : undefined}
                            className={cn(
                              "flex h-8 w-full items-center gap-2 rounded-ctl pr-2 pl-7 text-left text-body transition-colors",
                              on ? "bg-selected font-medium text-selected-fg" : "text-fg-subtle hover:bg-hover hover:text-fg",
                            )}
                          >
                            <FileText className={cn("size-4 shrink-0", on ? "text-selected-fg" : "text-fg-faint")} />
                            <span className="truncate">{p.title}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
          {q && visible.length === 0 && <p className="px-3 py-4 text-caption text-fg-faint">'{q}'에 해당하는 페이지가 없습니다.</p>}
        </nav>

        <div className="mt-auto border-t border-line p-2">
          <button
            type="button"
            onClick={() => toast("새 페이지 (데모)")}
            className="flex h-8 w-full items-center gap-2 rounded-ctl px-2 text-left text-body text-fg-muted hover:bg-hover hover:text-fg"
          >
            <FilePlus2 className="size-4" /> 페이지 추가
          </button>
        </div>
      </aside>

      {/* ---------- 캔버스 ---------- */}
      <div className="min-w-0 flex-1 bg-surface">
        <div className="sticky top-12 z-10 flex h-12 items-center gap-3 border-b border-hairline bg-surface/95 px-6 backdrop-blur">
          <nav className="flex min-w-0 flex-1 items-center gap-1 text-body text-fg-muted" aria-label="경로">
            <span className="inline-flex items-center gap-1.5 truncate"><BookOpen className="size-4 shrink-0" /> 실행관리 스페이스</span>
            <ChevronRight className="size-4 shrink-0 text-fg-faint" />
            <span className="truncate">{page.folder}</span>
            <ChevronRight className="size-4 shrink-0 text-fg-faint" />
            <span className="truncate font-medium text-fg">{page.title}</span>
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <TemplatePicker />
            <SmallBtn icon={<Share2 className="size-4" />} onClick={copyLink}>공유</SmallBtn>
            <SmallBtn icon={<PencilLine className="size-4" />} onClick={() => toast("편집 모드 (데모)", { description: "실제 서비스에서는 SharePoint 페이지 편집기로 연결됩니다." })}>편집</SmallBtn>
          </div>
        </div>

        <article key={page.id} className="mx-auto w-full max-w-[760px] px-6 pt-10 pb-24">
          <div className="mb-4 inline-flex size-12 items-center justify-center rounded-card border border-line bg-sunken text-fg-muted">
            {page.folder === "회의록 보관" ? <Users className="size-6" strokeWidth={1.6} /> : page.folder === "양식" ? <LayoutTemplate className="size-6" strokeWidth={1.6} /> : <ScrollText className="size-6" strokeWidth={1.6} />}
          </div>
          <h1 className="text-page fw-head tracking-tight text-fg">{page.title}</h1>

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline pb-4 text-caption text-fg-muted">
            <span className="inline-flex items-center gap-1.5">
              <PersonAvatar name={page.author} size={20} />
              <span className="font-medium text-fg-subtle">{page.author}</span>
            </span>
            <span className="inline-flex items-center gap-1"><Clock className="size-4 text-fg-faint" /> 최근 수정 <span className="tabular">{page.updated}</span></span>
            <DocStatus status={page.status} />
            <span className="ml-auto inline-flex items-center gap-0.5" aria-label="페이지 정보">
              <IconBtn label="페이지 기록" onClick={() => toast("페이지 기록 (데모)")}><History className="size-4" /></IconBtn>
              <IconBtn label="조회자" onClick={() => toast("조회 24회 · 이번 주 9명")}><Eye className="size-4" /></IconBtn>
              <IconBtn label="링크 복사" onClick={copyLink}><Link2 className="size-4" /></IconBtn>
              <IconBtn label="페이지 정보" onClick={() => toast(`${page.title}`, { description: `작성 ${page.author} · 최근 수정 ${page.updated} · ${page.status}` })}><Info className="size-4" /></IconBtn>
            </span>
          </div>

          <div className="mt-2">
            <PageBody page={page} />
          </div>

          <footer className="mt-12 flex flex-wrap items-center gap-2 border-t border-hairline pt-4 text-caption text-fg-faint">
            <span>마지막 수정 {page.author} · <span className="tabular">{page.updated}</span></span>
            <span className="ml-auto">실행관리 스페이스 · {page.folder}</span>
          </footer>
        </article>
      </div>
    </div>
  );
}
