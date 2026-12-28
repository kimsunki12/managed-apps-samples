import type { ReactElement } from "react";
import { LayoutDashboard, FileText, Users, ListChecks, BookOpen, type LucideIcon } from "lucide-react";
import { DashboardPage } from "@/pages/dashboard";
import { ReportsPage } from "@/pages/reports";
import { MeetingsPage } from "@/pages/meetings";
import { ActionsPage } from "@/pages/actions";
import { DocsPage } from "@/pages/docs";

export interface AppRoute {
  path: string;
  element: ReactElement;
  label?: string;
  icon?: LucideIcon;
  badge?: string;
}

export const routes: AppRoute[] = [
  { path: "/", element: <DashboardPage />, label: "대시보드", icon: LayoutDashboard },
  { path: "/reports", element: <ReportsPage />, label: "주간 보고", icon: FileText },
  { path: "/meetings", element: <MeetingsPage />, label: "회의", icon: Users, badge: "5" },
  { path: "/actions", element: <ActionsPage />, label: "Action 원장", icon: ListChecks },
  { path: "/docs", element: <DocsPage />, label: "문서", icon: BookOpen },
];
