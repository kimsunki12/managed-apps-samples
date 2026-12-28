import { NavLink, Outlet, useLocation } from "react-router-dom";
import { motion } from "motion/react";
import { Bell, ChevronsUpDown, HelpCircle, Plus, Search, Settings, Star } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { routes } from "@/routes";
import { useApp, type Theme } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PersonAvatar, SampleDataPill } from "@/components/kit";
import { ActionDetailSheet } from "@/components/action-detail";

function ToneSwitch() {
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const items: { v: Theme; label: string; sub: string }[] = [
    { v: "pro", label: "A", sub: "Jira·Linear" },
    { v: "soft", label: "B", sub: "Notion" },
  ];
  return (
    <div className="flex items-center gap-2">
      <span className="text-caption font-medium text-fg-muted">디자인 톤</span>
      <div className="inline-flex h-8 items-center rounded-ctl border border-line bg-sunken p-0.5">
        {items.map((it) => (
          <button
            key={it.v}
            type="button"
            onClick={() => setTheme(it.v)}
            className={cn(
              "inline-flex h-full items-center gap-1.5 rounded-[calc(var(--r-ctl)-2px)] px-2.5 text-caption font-semibold transition-colors",
              theme === it.v ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg",
            )}
          >
            <span className={cn("inline-flex size-4 items-center justify-center rounded-[3px] text-[10px]",
              theme === it.v ? "bg-brand text-brand-fg" : "bg-hover text-fg-muted")}>{it.label}</span>
            {it.sub}
          </button>
        ))}
      </div>
    </div>
  );
}

function Sidebar() {
  const nav = routes.filter((r) => r.label);
  const openAction = useApp((s) => s.openAction);
  return (
    <aside className="sticky top-0 flex h-screen w-nav shrink-0 flex-col border-r border-line bg-nav text-nav-fg">
      <button type="button" className="mx-2 mt-2 flex h-11 items-center gap-2.5 rounded-ctl px-2 text-left hover:bg-hover">
        <span className="inline-flex size-7 items-center justify-center rounded-ctl bg-brand text-caption font-bold text-brand-fg">주</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-strong fw-head text-fg">주간회의 실행관리</span>
          <span className="block truncate text-caption text-fg-muted">샘플 그룹 · 경영회의</span>
        </span>
        <ChevronsUpDown className="size-3.5 text-fg-faint" />
      </button>

      <div className="mx-3 mt-2 flex h-8 items-center gap-2 rounded-ctl border border-line bg-surface px-2 text-caption text-fg-faint">
        <Search className="size-3.5" /> 검색
        <span className="ml-auto rounded-[3px] border border-line px-1 text-[10px]">Ctrl K</span>
      </div>

      <nav className="mt-3 flex flex-col gap-0.5 px-2">
        {nav.map((r) => {
          const Icon = r.icon!;
          return (
            <NavLink
              key={r.path}
              to={r.path}
              end={r.path === "/"}
              className={({ isActive }) =>
                cn(
                  "group flex h-8 items-center gap-2.5 rounded-ctl px-2 text-body font-medium transition-colors",
                  isActive ? "bg-nav-active text-nav-active-fg" : "text-nav-fg hover:bg-hover",
                )
              }
            >
              <Icon className="size-4 shrink-0" strokeWidth={1.9} />
              <span className="flex-1 truncate">{r.label}</span>
              {r.badge && <span className="tabular rounded-tag bg-st-late-bg px-1.5 text-[11px] font-semibold text-st-late-fg">{r.badge}</span>}
            </NavLink>
          );
        })}
      </nav>

      <div className="mt-5 px-4 text-[11px] font-semibold uppercase tracking-wider text-fg-faint">즐겨찾기</div>
      <div className="mt-1 flex flex-col gap-0.5 px-2">
        {[
          ["ACT-120", "신규 고객사 제안서 제출"],
          ["ACT-110", "4분기 비용 절감 방안 보고"],
          ["ACT-140", "사내 시스템 보안 점검"],
        ].map(([k, t]) => (
          <button key={k} type="button" onClick={() => openAction(k)}
            className="flex h-8 items-center gap-2.5 rounded-ctl px-2 text-left text-body text-nav-fg hover:bg-hover">
            <Star className="size-3.5 shrink-0 text-fg-faint" />
            <span className="truncate">{t}</span>
          </button>
        ))}
      </div>

      <div className="mt-auto flex flex-col gap-0.5 border-t border-line p-2">
        <span className="flex h-8 items-center gap-2.5 rounded-ctl px-2 text-body text-fg-muted"><Settings className="size-4" /> 설정</span>
        <span className="flex h-8 items-center gap-2.5 rounded-ctl px-2 text-body text-fg-muted"><HelpCircle className="size-4" /> 도움말</span>
      </div>
    </aside>
  );
}

function Topbar() {
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface/95 px-page backdrop-blur">
      <SampleDataPill />
      <div className="ml-auto flex items-center gap-3">
        <ToneSwitch />
        <span className="h-5 w-px bg-line" />
        <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-ctl bg-brand px-3 text-body font-semibold text-brand-fg hover:bg-brand-hover">
          <Plus className="size-4" /> 만들기
        </button>
        <button type="button" aria-label="알림" className="relative inline-flex size-8 items-center justify-center rounded-ctl text-fg-muted hover:bg-hover">
          <Bell className="size-4" />
          <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-st-late-dot" />
        </button>
        <PersonAvatar name="김주관" size={28} />
      </div>
    </header>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  return (
    <div className="flex min-h-screen bg-app text-fg">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="flex flex-1 flex-col">
          <motion.div
            key={pathname}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14, ease: "easeOut" }}
            className="flex-1 px-page py-6"
          >
            <Outlet />
          </motion.div>
        </main>
      </div>
      <ActionDetailSheet />
      <Toaster />
    </div>
  );
}

export default AppShell;
