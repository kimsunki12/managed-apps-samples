import type { ReactNode } from "react";
import { AlarmClock, Check, ChevronDown, Columns3, ListTree, Rows3, Search, UserRound, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { DIVISIONS, DIV_TOKEN, STATUSES, type Action, type Division, type Status } from "@/lib/mock";
import { PersonAvatar, statusDot } from "@/components/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ME, hasActiveFilter, EMPTY_FILTERS, type Filters, type ViewMode } from "./shared";

const chip = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-ctl border px-2.5 text-body font-medium transition-colors";
const chipOff = "border-line bg-surface text-fg-subtle hover:bg-hover hover:text-fg";
const chipOn = "border-transparent bg-selected text-selected-fg";

function ToggleChip({ on, onClick, icon, children }: { on: boolean; onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(chip, on ? chipOn : chipOff)}>
      {on ? <Check className="size-4" /> : icon}
      {children}
    </button>
  );
}

function SelectChip<T extends string>({ label, value, allLabel, options, onChange }: {
  label: string;
  value: T | "all";
  allLabel: string;
  options: { value: T; label: string; swatch?: string }[];
  onChange: (v: T | "all") => void;
}) {
  const active = value !== "all";
  const current = options.find((o) => o.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn(chip, active ? chipOn : chipOff)}>
          {active && current?.swatch && <span className={cn("size-2 rounded-full", current.swatch)} />}
          <span>{active ? `${label}: ${current?.label}` : label}</span>
          <ChevronDown className="size-4 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44 rounded-card border-line shadow-overlay">
        <DropdownMenuLabel className="text-caption font-medium text-fg-muted">{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T | "all")}>
          <DropdownMenuRadioItem value="all" className="text-body">{allLabel}</DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value} className="gap-2 text-body">
              {o.swatch && <span className={cn("size-2 rounded-full", o.swatch)} />}
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const GROUP_HINT: Record<ViewMode, { icon: ReactNode; text: string }> = {
  table: { icon: <Rows3 className="size-4" />, text: "그룹: 상태" },
  board: { icon: <Columns3 className="size-4" />, text: "열: 상태" },
  tree: { icon: <ListTree className="size-4" />, text: "그룹: 상위 Action" },
};

export function Toolbar({ actions, filters, setFilters, count, view }: {
  actions: Action[];
  filters: Filters;
  setFilters: (f: Filters) => void;
  count: number;
  view: ViewMode;
}) {
  const ownerCounts = new Map<string, number>();
  actions.forEach((a) => ownerCounts.set(a.owner, (ownerCounts.get(a.owner) ?? 0) + 1));
  const owners = [...ownerCounts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);

  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });
  const toggleOwner = (n: string) =>
    set({ owners: filters.owners.includes(n) ? filters.owners.filter((x) => x !== n) : [...filters.owners, n] });

  return (
    <div className="flex flex-wrap items-center gap-2 py-3">
      <label className="relative flex h-8 w-56 items-center">
        <Search className="pointer-events-none absolute left-2.5 size-4 text-fg-faint" />
        <input
          value={filters.q}
          onChange={(e) => set({ q: e.target.value })}
          placeholder="제목·키 검색"
          className="h-8 w-full rounded-ctl border border-line bg-surface pl-8 pr-7 text-body text-fg outline-none placeholder:text-fg-faint focus:border-brand focus:ring-2 focus:ring-brand/20"
        />
        {filters.q && (
          <button type="button" aria-label="검색어 지우기" onClick={() => set({ q: "" })}
            className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-tag text-fg-faint hover:bg-hover hover:text-fg">
            <X className="size-4" />
          </button>
        )}
      </label>

      <div className="flex items-center pl-1 pr-1" role="group" aria-label="담당자 필터">
        <div className="flex items-center -space-x-1.5">
          {owners.slice(0, 7).map((n) => {
            const on = filters.owners.includes(n);
            return (
              <button key={n} type="button" onClick={() => toggleOwner(n)} title={`${n} · ${ownerCounts.get(n)}건`} aria-pressed={on}
                className={cn("relative rounded-full ring-2 transition-transform hover:z-20 hover:-translate-y-0.5",
                  on ? "z-10 ring-brand" : "ring-surface")}>
                <PersonAvatar name={n} size={26} />
              </button>
            );
          })}
        </div>
        {owners.length > 7 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="relative -ml-1.5 inline-flex size-[26px] items-center justify-center rounded-full bg-sunken text-caption font-semibold text-fg-muted ring-2 ring-surface hover:bg-hover">
                <span className="tabular">+{owners.length - 7}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-40 rounded-card border-line shadow-overlay">
              {owners.slice(7).map((n) => (
                <button key={n} type="button" onClick={() => toggleOwner(n)}
                  className="flex w-full items-center gap-2 rounded-tag px-2 py-1.5 text-left text-body text-fg hover:bg-hover">
                  <PersonAvatar name={n} size={20} />
                  <span className="flex-1">{n}</span>
                  {filters.owners.includes(n) && <Check className="size-4 text-brand" />}
                </button>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <SelectChip<Division>
        label="본부"
        allLabel="전체 본부"
        value={filters.div}
        onChange={(v) => set({ div: v })}
        options={DIVISIONS.map((d) => ({ value: d, label: d, swatch: `bg-${DIV_TOKEN[d]}` }))}
      />
      <SelectChip<Status>
        label="상태"
        allLabel="전체 상태"
        value={filters.status}
        onChange={(v) => set({ status: v })}
        options={STATUSES.map((s) => ({ value: s, label: s, swatch: statusDot(s) }))}
      />
      <ToggleChip on={filters.mine} onClick={() => set({ mine: !filters.mine })} icon={<UserRound className="size-4" />}>
        <span title={`데모 사용자: ${ME}`}>내 Action만</span>
      </ToggleChip>
      <ToggleChip on={filters.lateOnly} onClick={() => set({ lateOnly: !filters.lateOnly })} icon={<AlarmClock className="size-4" />}>
        지연만
      </ToggleChip>
      {hasActiveFilter(filters) && (
        <button type="button" onClick={() => setFilters(EMPTY_FILTERS)}
          className="inline-flex h-8 items-center gap-1 rounded-ctl px-2 text-body font-medium text-fg-muted hover:bg-hover hover:text-fg">
          <X className="size-4" /> 초기화
        </button>
      )}

      <div className="ml-auto flex items-center gap-3 text-body text-fg-muted">
        <span className="inline-flex items-center gap-1.5">
          {GROUP_HINT[view].icon}
          {GROUP_HINT[view].text}
        </span>
        <span className="h-4 w-px bg-line" />
        <span><span className="tabular font-semibold text-fg">{count}</span>건</span>
      </div>
    </div>
  );
}
