import type { ReactNode } from "react";
import { ChevronRight, ChevronsUp, ChevronUp, Equal, Sparkles, MoreHorizontal, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";
import { personOf, divOf, DIV_TOKEN, type Status, type Priority, type ReportStatus } from "@/lib/mock";
import { useApp } from "@/lib/store";

/* ---------- 상태 로젠지 ---------- */
const ST: Record<string, { bg: string; fg: string; dot: string }> = {
  대기: { bg: "bg-st-todo-bg", fg: "text-st-todo-fg", dot: "bg-st-todo-dot" },
  진행: { bg: "bg-st-doing-bg", fg: "text-st-doing-fg", dot: "bg-st-doing-dot" },
  완료: { bg: "bg-st-done-bg", fg: "text-st-done-fg", dot: "bg-st-done-dot" },
  지연: { bg: "bg-st-late-bg", fg: "text-st-late-fg", dot: "bg-st-late-dot" },
  주의: { bg: "bg-st-warn-bg", fg: "text-st-warn-fg", dot: "bg-st-warn-dot" },
  // 주간 보고 상태
  정상: { bg: "bg-st-done-bg", fg: "text-st-done-fg", dot: "bg-st-done-dot" },
  위험: { bg: "bg-st-late-bg", fg: "text-st-late-fg", dot: "bg-st-late-dot" },
  미제출: { bg: "bg-st-todo-bg", fg: "text-st-todo-fg", dot: "bg-st-todo-dot" },
};
export const statusDot = (s: Status | ReportStatus | "주의") => ST[s]?.dot ?? "bg-st-todo-dot";

export function StatusLozenge({ status, className }: { status: Status | ReportStatus | "주의"; className?: string }) {
  const s = ST[status] ?? ST["대기"];
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-tag px-1.5 text-caption font-semibold", s.bg, s.fg, className)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} />
      {status}
    </span>
  );
}

/* ---------- 사람 ---------- */
const AV = ["bg-chart-a", "bg-chart-b", "bg-chart-c", "bg-chart-d", "bg-chart-e", "bg-org-1", "bg-org-2", "bg-org-3"];
export function PersonAvatar({ name, size = 22, className }: { name: string; size?: number; className?: string }) {
  const idx = [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % AV.length;
  return (
    <span
      title={name}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white", AV[idx], className)}
    >
      {name.slice(-2, -1) || name[0]}
    </span>
  );
}
export function Person({ name, sub = false, size = 22 }: { name: string; sub?: boolean; size?: number }) {
  const p = personOf(name);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <PersonAvatar name={name} size={size} />
      <span className="min-w-0 truncate text-fg">
        {name}
        {sub && p && <span className="ml-1 text-fg-muted">· {p.team}</span>}
      </span>
    </span>
  );
}

/* ---------- 우선순위 ---------- */
export function PriorityIcon({ p, label = false }: { p: Priority; label?: boolean }) {
  const Icon = p === "상" ? ChevronsUp : p === "중" ? ChevronUp : Equal;
  const color = p === "상" ? "text-st-late-dot" : p === "중" ? "text-st-warn-dot" : "text-fg-faint";
  return (
    <span className="inline-flex items-center gap-1 text-fg-subtle" title={`우선순위 ${p}`}>
      <Icon className={cn("size-4", color)} strokeWidth={2.25} />
      {label && <span>{p}</span>}
    </span>
  );
}

/* ---------- 조직 ---------- */
export function OrgDot({ team, showDiv = false }: { team: string; showDiv?: boolean }) {
  const d = divOf(team);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-subtle">
      <span className={cn("size-2 rounded-[2px]", `bg-${DIV_TOKEN[d]}`)} />
      {showDiv ? d : team}
    </span>
  );
}
// Tailwind safelist (동적 클래스): bg-org-1 bg-org-2 bg-org-3 text-org-1 text-org-2 text-org-3

/* ---------- 이슈 키 ---------- */
export function IssueKey({ k, className }: { k: string; className?: string }) {
  const open = useApp((s) => s.openAction);
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); open(k); }}
      className={cn("tabular whitespace-nowrap font-medium text-fg-muted hover:text-brand hover:underline", className)}
    >
      {k}
    </button>
  );
}

/* ---------- 페이지 헤더 ---------- */
export function PageHeader({ crumbs, title, description, actions, children }: {
  crumbs?: string[]; title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className="mb-sect">
      {crumbs && crumbs.length > 0 && (
        <nav className="mb-2 flex items-center gap-1 text-caption text-fg-muted">
          {crumbs.map((c, i) => (
            <span key={i} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3 text-fg-faint" />}
              <span>{c}</span>
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-page font-heading fw-head tracking-tight text-fg">{title}</h1>
          {description && <p className="mt-1 text-body text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/* ---------- 카드 ---------- */
export function Panel({ title, subtitle, actions, children, className, bodyClassName, menu = true }: {
  title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode;
  className?: string; bodyClassName?: string; menu?: boolean;
}) {
  return (
    <section className={cn("rounded-card border border-line bg-surface shadow-card", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 px-card pt-card">
          <div className="min-w-0">
            {title && <h2 className="text-title fw-head text-fg">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-caption text-fg-muted">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-1">
            {actions}
            {menu && (
              <button type="button" className="inline-flex size-7 items-center justify-center rounded-ctl text-fg-muted hover:bg-hover" aria-label="더보기">
                <MoreHorizontal className="size-4" />
              </button>
            )}
          </div>
        </header>
      )}
      <div className={cn("p-card", bodyClassName)}>{children}</div>
    </section>
  );
}

export function KpiCard({ label, value, unit, delta, deltaTone = "neutral", foot, icon }: {
  label: string; value: ReactNode; unit?: string; delta?: string;
  deltaTone?: "good" | "bad" | "neutral"; foot?: ReactNode; icon?: ReactNode;
}) {
  return (
    <section className="rounded-card border border-line bg-surface p-card shadow-card">
      <div className="flex items-center justify-between text-caption font-medium text-fg-muted">
        <span>{label}</span>
        {icon && <span className="text-fg-faint">{icon}</span>}
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span className="tabular text-metric fw-head tracking-tight text-fg">{value}</span>
        {unit && <span className="text-body text-fg-muted">{unit}</span>}
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-caption">
        {delta && (
          <span className={cn("tabular font-semibold",
            deltaTone === "good" ? "text-st-done-fg" : deltaTone === "bad" ? "text-st-late-fg" : "text-fg-muted")}>
            {delta}
          </span>
        )}
        {foot && <span className="text-fg-muted">{foot}</span>}
      </div>
    </section>
  );
}

/* ---------- AI ---------- */
export function AiBadge({ label = "AI 제안", className }: { label?: string; className?: string }) {
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-tag bg-ai-bg px-1.5 text-caption font-semibold text-ai-fg", className)}>
      <Sparkles className="size-3" /> {label}
    </span>
  );
}
export function AiBlock({ title = "AI 요약", source, children, actions, className }: {
  title?: string; source?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <div className={cn("rounded-card border border-ai-line bg-ai-bg/60 p-card", className)}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-strong font-semibold text-ai-strong">
          <Sparkles className="size-4" /> {title}
        </span>
        {actions}
      </div>
      <div className="text-body text-fg">{children}</div>
      {source && <div className="mt-3 text-caption text-fg-muted">{source}</div>}
    </div>
  );
}

/* ---------- 기타 ---------- */
export function EmptyState({ title, desc, icon }: { title: string; desc?: string; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      <span className="text-fg-faint">{icon ?? <Inbox className="size-8" strokeWidth={1.5} />}</span>
      <p className="text-strong font-semibold text-fg">{title}</p>
      {desc && <p className="max-w-sm text-body text-fg-muted">{desc}</p>}
    </div>
  );
}

export function SampleDataPill() {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-st-warn-dot/40 bg-st-warn-bg px-2.5 text-caption font-semibold text-st-warn-fg">
      <span className="size-1.5 rounded-full bg-st-warn-dot" /> 샘플 데이터 · 가상 그룹
    </span>
  );
}

export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex h-5 items-center rounded-tag bg-sunken px-1.5 text-caption font-medium text-fg-subtle", className)}>{children}</span>;
}

/** monday식 상태 배터리 바 */
export function StatusBattery({ parts, height = 8, className }: { parts: { status: Status | ReportStatus; n: number }[]; height?: number; className?: string }) {
  const total = parts.reduce((s, p) => s + p.n, 0) || 1;
  return (
    <div className={cn("flex w-full overflow-hidden rounded-full bg-sunken", className)} style={{ height }}>
      {parts.filter((p) => p.n > 0).map((p) => (
        <div key={p.status} className={statusDot(p.status)} style={{ width: `${(p.n / total) * 100}%` }} title={`${p.status} ${p.n}`} />
      ))}
    </div>
  );
}

export function SegTabs<T extends string>({ value, onChange, items }: {
  value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode; icon?: ReactNode; count?: number }[];
}) {
  return (
    <div className="flex items-center gap-1 border-b border-line">
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button key={it.value} type="button" onClick={() => onChange(it.value)}
            className={cn("relative -mb-px inline-flex h-9 items-center gap-1.5 border-b-2 px-2.5 text-body font-medium transition-colors",
              on ? "border-brand text-fg" : "border-transparent text-fg-muted hover:text-fg")}>
            {it.icon}
            {it.label}
            {it.count != null && <span className="tabular rounded-tag bg-sunken px-1.5 text-caption text-fg-muted">{it.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
