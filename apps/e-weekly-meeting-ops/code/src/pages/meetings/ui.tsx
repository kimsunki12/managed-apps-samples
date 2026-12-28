import type { ButtonHTMLAttributes, ReactNode } from "react";
import { PersonAvatar } from "@/components/kit";
import { cn } from "@/lib/utils";

/* ---------- 버튼 ---------- */
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "outline" | "ghost" | "link";
  size?: "sm" | "md";
};
export function Btn({ variant = "outline", size = "sm", className, type = "button", ...props }: BtnProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl font-semibold transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-45",
        size === "sm" ? "h-7 px-2.5 text-caption" : "h-ctl px-3 text-body",
        variant === "primary" && "bg-brand text-brand-fg hover:bg-brand-hover",
        variant === "outline" && "border border-line bg-surface text-fg hover:bg-hover",
        variant === "ghost" && "text-fg-subtle hover:bg-hover hover:text-fg",
        variant === "link" && "h-auto px-0 font-medium text-brand hover:underline",
        className,
      )}
      {...props}
    />
  );
}

export function IconBtn({ label, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-ctl text-fg-muted transition-colors hover:bg-hover hover:text-fg",
        "focus-visible:outline-2 focus-visible:outline-brand",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/* ---------- 섹션 제목 (Confluence 본문 h2 느낌) ---------- */
export function SectionTitle({ title, count, hint, right, icon }: {
  title: ReactNode; count?: number; hint?: ReactNode; right?: ReactNode; icon?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-title fw-head text-fg">
          {icon && <span className="inline-flex text-fg-muted">{icon}</span>}
          {title}
          {count != null && <span className="tabular text-body font-medium text-fg-faint">{count}</span>}
        </h2>
        {hint && <p className="mt-0.5 text-caption text-fg-muted">{hint}</p>}
      </div>
      {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
    </div>
  );
}

/* ---------- 참석자 아바타 스택 ---------- */
export function AvatarStack({ names, max = 5, size = 24 }: { names: string[]; max?: number; size?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="inline-flex items-center" title={names.join(", ")}>
      {shown.map((n, i) => (
        <PersonAvatar key={n} name={n} size={size} className={cn("ring-2 ring-surface", i > 0 && "-ml-1.5")} />
      ))}
      {rest > 0 && (
        <span
          style={{ width: size, height: size }}
          className="tabular -ml-1.5 inline-flex items-center justify-center rounded-full bg-sunken text-[11px] font-semibold text-fg-muted ring-2 ring-surface"
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
