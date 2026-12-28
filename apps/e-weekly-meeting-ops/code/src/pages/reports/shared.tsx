import type { ButtonHTMLAttributes, ReactNode } from "react";
import clsx from "clsx";
import { Flag } from "lucide-react";
import { IssueKey } from "@/components/kit";

/* 이 페이지용 버튼 — 토큰만 사용. shadcn cn()은 text-크기 토큰과 text-색 토큰을 같은 그룹으로 병합하므로 clsx 사용 */
type BtnVariant = "primary" | "secondary" | "ghost" | "link";
export function Btn({
  variant = "secondary", size = "md", icon, className, children, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md" | "icon"; icon?: ReactNode }) {
  const link = variant === "link";
  return (
    <button
      type="button"
      {...rest}
      className={clsx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:pointer-events-none disabled:opacity-50",
        !link && size === "md" && "h-ctl px-3 text-body",
        !link && size === "sm" && "h-7 px-2 text-caption",
        !link && size === "icon" && "size-ctl text-body",
        link && (size === "sm" ? "text-caption" : "text-body"),
        variant === "primary" && "bg-brand font-semibold text-brand-fg hover:bg-brand-hover",
        variant === "secondary" && "border border-line bg-surface text-fg hover:bg-hover",
        variant === "ghost" && "text-fg-subtle hover:bg-hover hover:text-fg",
        link && "text-brand hover:underline",
        className,
      )}
    >
      {icon}
      {children}
    </button>
  );
}

export function AgendaChip({ label = "회의 안건", className }: { label?: string; className?: string }) {
  return (
    <span className={clsx("inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-tag bg-st-warn-bg px-1.5 text-caption font-semibold text-st-warn-fg", className)}>
      <Flag className="size-3" strokeWidth={2.25} />
      {label}
    </span>
  );
}

/** ACT-키는 IssueKey로, "주간회의 안건 추천"은 강조 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(ACT-\d+|주간회의 안건 추천)/g);
  return (
    <>
      {parts.map((p, i) =>
        /^ACT-\d+$/.test(p) ? <IssueKey key={i} k={p} className="text-brand" />
          : p === "주간회의 안건 추천" ? <span key={i} className="font-semibold text-st-warn-fg">{p}</span>
          : <span key={i}>{p}</span>,
      )}
    </>
  );
}
