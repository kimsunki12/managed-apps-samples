import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, ExternalLinkIcon, LockIcon, MailIcon, RefreshCwIcon, ShieldIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { fmtInt, docUrl, msxUrl, splitStory } from "@/lib/stuiq-format";
import { loadDeals, type Deal } from "@/lib/stuiq";
import { t } from "@/lib/demo";
import { cn } from "@/lib/utils";

// ── 페이지네이션 ────────────────────────────────────────────────────────────
export function usePaged<T>(rows: T[], pageSize: number) {
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const slice = rows.slice(safePage * pageSize, safePage * pageSize + pageSize);
  return { slice, page: safePage, pageCount, setPage, total: rows.length, reset: () => setPage(0) };
}

export function Pager({
  page,
  pageCount,
  total,
  onPage,
}: {
  page: number;
  pageCount: number;
  total: number;
  onPage: (p: number) => void;
}) {
  if (total === 0) return null;
  return (
    <div className="flex items-center justify-between gap-3 pt-3 text-sm text-muted-foreground">
      <span>{t(`총 ${fmtInt(total)}건`, `${fmtInt(total)} ${total === 1 ? "item" : "items"} total`)}</span>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={page <= 0} onClick={() => onPage(page - 1)}>
          {t("이전", "Previous")}
        </Button>
        <span className="tabular-nums">
          {page + 1} / {pageCount}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= pageCount - 1}
          onClick={() => onPage(page + 1)}
        >
          {t("다음", "Next")}
        </Button>
      </div>
    </div>
  );
}

// ── KPI 카드 ────────────────────────────────────────────────────────────────
export function Kpi({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "muted";
}) {
  return (
    <Card className={tone === "muted" ? "bg-muted/40" : undefined}>
      <CardContent className="py-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

// ── 되짚어 가는 링크 ────────────────────────────────────────────────────────
// 화면에서 본 것을 원문으로 확인할 수 있어야 한다.
// 이게 없으면 "진짜 그렇게 써 있었나" 를 확인할 방법이 없다.

/** raw/ 원문으로 가는 작은 링크. 경로가 없으면 아무것도 안 그린다. */
export function DocLink({ path, label }: { path?: string | null; label?: string }) {
  const href = docUrl(path);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {label ?? t("원문", "Source")}
      <ExternalLinkIcon className="size-3" />
    </a>
  );
}

/** MSX 거래 화면으로 가는 단추. */
export function MsxLink({
  oppid,
  size = "sm",
}: {
  oppid?: string | null;
  size?: "sm" | "default";
}) {
  const href = msxUrl(oppid);
  if (!href) return null;
  return (
    <Button asChild variant="outline" size={size}>
      <a href={href} target="_blank" rel="noopener noreferrer">
        {t("MSX 에서 열기", "Open in MSX")}
        <ExternalLinkIcon className="size-3.5" />
      </a>
    </Button>
  );
}

// ── 무슨 일이 있었나 ────────────────────────────────────────────────────────
/** 요약을 날짜별로 쪼개 보여준다. 날짜가 없으면 통글 그대로. */
export function Story({ summary }: { summary?: string | null }) {
  const { head, events } = splitStory(summary);
  if (!head && events.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("정리된 내용이 없습니다.", "No summary available.")}</p>;
  }
  return (
    <div className="space-y-2">
      {head && <p className="text-sm leading-relaxed break-words">{head}</p>}
      {events.map((e, i) => (
        <div key={i} className="flex gap-3 text-sm">
          <span className="shrink-0 tabular-nums text-muted-foreground">{e.date}</span>
          <span className="min-w-0 leading-relaxed break-words">{e.text}</span>
        </div>
      ))}
    </div>
  );
}

// ── Confidential 표시 ───────────────────────────────────────────────────────
// 자료가 보이는 곳마다 「팀 내부 전용」임을 알린다. 두 가지를 쓴다.
//   ConfidentialBadge   작은 알약. 제목 옆에 붙인다
//   ConfidentialNotice  한 줄 띠. 자료 덩어리 위에 얹는다

export function ConfidentialBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10",
        "px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-400",
        className,
      )}
      title={t(
        "Confidential — 팀 내부 전용입니다. 외부로 공유하지 마세요.",
        "Confidential — for internal team use only. Do not share externally.",
      )}
    >
      <ShieldIcon className="size-3" />
      Confidential
    </span>
  );
}

export function ConfidentialNotice({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border border-red-500/25 bg-red-500/[0.07]",
        "px-3 py-2 text-xs text-red-300/90",
        className,
      )}
    >
      <ShieldIcon className="size-3.5 shrink-0" />
      <span>
        <b className="font-semibold">Confidential</b>
        {" · "}
        {t(
          "팀 내부 전용입니다. 화면 캡처·외부 공유를 삼가 주세요.",
          "For internal team use only. Please avoid screenshots and external sharing.",
        )}
      </span>
    </div>
  );
}

// ── 로딩 / 에러 ─────────────────────────────────────────────────────────────
export function LoadingState() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="mt-2 h-4 w-80" />
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-20" />
        ))}
      </div>
      <Skeleton className="mt-6 h-64" />
      <p className="mt-4 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" /> {t("SharePoint 에서 데이터를 읽는 중…", "Reading data from SharePoint…")}
      </p>
    </div>
  );
}

// 권한 없음(403 · UnauthorizedAccessException)인지 가린다.
// SharePoint 는 오류를 중첩 JSON 문자열로 돌려주므로 통째로 훑는다.
function isPermissionError(message?: string) {
  if (!message) return false;
  return (
    /"status"\s*:\s*40[13]/.test(message) ||
    /UnauthorizedAccessException/i.test(message) ||
    /unauthorized operation/i.test(message) ||
    /\baccess denied\b/i.test(message) ||
    /\bforbidden\b/i.test(message)
  );
}

const OWNER_NAME = "App Owner";
const OWNER_MAIL = "user@contoso.com";

export function ErrorState({
  message,
  onRetry,
  retrying,
}: {
  message?: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  if (isPermissionError(message)) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-5 px-6 text-center">
        <span className="flex size-14 items-center justify-center rounded-full bg-amber-500/10 text-amber-500">
          <LockIcon className="size-7" />
        </span>
        <div className="space-y-2">
          <p className="text-lg font-semibold">
            {t("SharePoint 접근 권한이 없습니다", "You don’t have SharePoint access")}
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t(
              "이 대시보드는 팀 SharePoint 의 자료를 읽습니다. 아래로 접근 권한을 요청해 주세요.",
              "This dashboard reads from the team SharePoint site. Please request access below.",
            )}
          </p>
        </div>
        <div className="w-full rounded-lg border bg-muted/40 px-4 py-3 text-left">
          <p className="text-xs text-muted-foreground">{t("담당자", "Owner")}</p>
          <p className="mt-0.5 font-medium">{OWNER_NAME}</p>
          <p className="text-sm text-muted-foreground">{OWNER_MAIL}</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
          <Button asChild>
            <a
              href={`mailto:${OWNER_MAIL}?subject=${encodeURIComponent(
                "[STU IQ] SharePoint 접근 권한 요청",
              )}&body=${encodeURIComponent(
                "안녕하세요,\n\nSTU IQ 대시보드에 접근하려 하는데 SharePoint 권한이 없다고 나옵니다.\n권한 부여 부탁드립니다.\n\n감사합니다.",
              )}`}
            >
              <MailIcon className="size-4" />
              {t("권한 요청 메일 보내기", "Request access by email")}
            </a>
          </Button>
          <Button variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? <Spinner className="size-4" /> : <RefreshCwIcon className="size-4" />}
            {t("다시 시도", "Try again")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "권한을 받으신 뒤에는 다시 시도를 눌러 주세요.",
            "Once access is granted, press Try again.",
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <AlertTriangleIcon className="size-6" />
      </span>
      <div>
        <p className="font-medium">{t("데이터를 불러오지 못했습니다", "Couldn’t load the data")}</p>
        <p className="mt-1 text-sm break-words text-muted-foreground">
          {t("SharePoint 접근에 문제가 있습니다. 잠시 후 다시 시도해 주세요.", "There was a problem reaching SharePoint. Please try again in a moment.")}
        </p>
        {message && (
          <details className="mt-3 text-left">
            <summary className="cursor-pointer text-xs text-muted-foreground select-none">
              {t("자세한 내용", "Details")}
            </summary>
            <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted/50 p-2 text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
              {message}
            </pre>
          </details>
        )}
      </div>
      <Button onClick={onRetry} disabled={retrying}>
        {retrying ? <Spinner className="size-4" /> : <RefreshCwIcon className="size-4" />}
        {t("다시 시도", "Try again")}
      </Button>
    </div>
  );
}

// ── deals 지연 로드 (거래 탭 · 확인 필요 후보 공용) ──────────────────────────
export function useDeals(enabled: boolean) {
  return useQuery<Deal[]>({
    queryKey: ["deals"],
    queryFn: () => loadDeals(),
    enabled,
    staleTime: 10 * 60 * 1000,
  });
}

export function DealsGate({ onLoad }: { onLoad: () => void }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
        <div>
          <p className="font-medium">{t("거래 데이터는 큽니다 (약 1.2MB · 1,255건)", "The deals dataset is large (about 1.2 MB · 1,255 records)")}</p>
          <p className="text-sm text-muted-foreground">{t("필요할 때만 SharePoint 에서 불러옵니다.", "Loaded from SharePoint only when needed.")}</p>
        </div>
        <Button onClick={onLoad}>{t("거래 데이터 불러오기", "Load deals data")}</Button>
      </CardContent>
    </Card>
  );
}
