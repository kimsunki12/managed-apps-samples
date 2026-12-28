import { HashRouter, Route, Routes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { ErrorBoundary } from "@/components/error-boundary";
import { ConfirmDialogProvider } from "@/components/confirm-dialog";
import { queryClient } from "@/lib/query-client";
import { AppShell } from "@/components/app-shell";
import { NotFoundPage } from "@/pages/not-found";
import { routes } from "@/routes";

// HashRouter: the Managed Runtime mount path is not guaranteed, and hash routing
// works under any prefix (also for deep links / reloads).

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <MotionConfig reducedMotion="user">
          <ConfirmDialogProvider>
            <HashRouter>
              <Routes>
                <Route path="/" element={<AppShell />}>
                  {routes.map((r) =>
                    r.path === "/" ? (
                      <Route key={r.path} index element={r.element} />
                    ) : (
                      <Route key={r.path} path={r.path} element={r.element} />
                    ),
                  )}
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </HashRouter>
          </ConfirmDialogProvider>
        </MotionConfig>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
