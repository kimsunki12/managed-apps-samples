// ─────────────────────────────────────────────────────────────────────────────
// ISSUE 탭 — 고객사에서 올라온 기술 이슈를 한자리에서 본다
//
//  「장애」가 아니라 「이슈」로 부른다. 서비스가 멈춘 것만 있는 게 아니라
//  문의·DCR·기각까지 섞여 있기 때문이다.
//
//  목록은 한 줄씩 얇게, 자세한 것은 오른쪽 창에. VOC 탭과 같은 짜임이다.
//  카드로 늘어놓으면 한 건이 길어질 때 나머지가 안 읽힌다.
//
//  네 가지를 볼 수 있게 짰다.
//    지금 살아 있는 이슈가 몇 건인가        윗줄 숫자
//    어느 고객이 무엇 때문에 막혀 있나       목록
//    제품별로 어디서 자주 터지나            오른쪽 Area 1 · Area 2
//    Sev 높은 것 · 오래 끄는 것             무리 나누기 + 「마지막 연락」
// ─────────────────────────────────────────────────────────────────────────────
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { ErrorState, Kpi, ConfidentialNotice } from "@/components/stuiq/shared";
import {
  loadIncidents,
  isLive,
  isStale,
  actionLabel,
  caseActionLabel,
  isRejected,
  sortIncidents,
  countBy,
  countCompanies,
  INC_AREA1,
  type Incident,
  type IncCase,
  type IncSev,
  type IncState,
  type IncKind,
  type IncidentDoc,
} from "@/lib/incidents";

// ── 거르개 ──────────────────────────────────────────────────────────────────
const FILTERS = [
  "미해결",
  "긴급",
  "마지막 연락 2주+",
  "여러 고객사",
  ...INC_AREA1,
  "전체",
  "종결",
] as const;
type Filter = (typeof FILTERS)[number];

function applyFilter(rows: Incident[], f: Filter): Incident[] {
  if ((INC_AREA1 as readonly string[]).includes(f)) return rows.filter((r) => r.area1 === f);
  switch (f) {
    case "전체":
      return rows;
    case "종결":
      return rows.filter((r) => !isLive(r));
    case "여러 고객사":
      return rows.filter((r) => r.companies.length > 1);
    case "긴급":
      return rows.filter((r) => isLive(r) && r.sev === "높음");
    case "마지막 연락 2주+":
      return rows.filter(isStale);
    default:
      return rows.filter(isLive);
  }
}

/** 심각도로 나눈 네 무리. 섞어 두면 무엇부터 볼지 알 수 없다. */
const SECTIONS: { title: string; dot: string; match: (r: Incident) => boolean }[] = [
  { title: "긴급", dot: "bg-red-400", match: (r) => isLive(r) && r.sev === "높음" },
  { title: "주의", dot: "bg-amber-400", match: (r) => isLive(r) && r.sev === "중간" },
  { title: "낮음", dot: "bg-emerald-400", match: (r) => isLive(r) && r.sev === "낮음" },
  { title: "종결", dot: "bg-muted-foreground/40", match: (r) => !isLive(r) },
];

// ── 작은 부품 ───────────────────────────────────────────────────────────────
const SEV_DOT: Record<IncSev, string> = {
  높음: "bg-red-400",
  중간: "bg-amber-400",
  낮음: "bg-emerald-400",
};

function StateTag({ state, kind }: { state: IncState; kind: IncKind }) {
  if (state === "열림")
    return (
      <Badge variant="outline" className="border-red-400/40 bg-red-400/10 font-normal text-red-300">
        진행 중
      </Badge>
    );
  if (state === "부분")
    return (
      <Badge
        variant="outline"
        className="border-amber-400/40 bg-amber-400/10 font-normal text-amber-300"
      >
        일부 해결
      </Badge>
    );
  if (isRejected(kind))
    return (
      <Badge variant="outline" className="font-normal text-muted-foreground">
        {kind}
      </Badge>
    );
  return (
    <Badge
      variant="outline"
      className="border-emerald-400/40 bg-emerald-400/10 font-normal text-emerald-300"
    >
      {kind || "종결"}
    </Badge>
  );
}

const md = (s: string) => s.slice(5).replace("-", "/").replace(/^0/, "");

// ── 목록 ────────────────────────────────────────────────────────────────────
function IssueTable({ rows, onPick }: { rows: Incident[]; onPick: (key: string) => void }) {
  const [folded, setFolded] = useState<Set<string>>(new Set());

  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[42%]">이슈</TableHead>
              <TableHead>고객사</TableHead>
              <TableHead className="w-[9rem]">제품</TableHead>
              <TableHead className="w-[6.5rem]">상태</TableHead>
              <TableHead className="w-[7rem] text-right">마지막 연락</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {SECTIONS.map((s) => {
              const list = rows.filter(s.match);
              if (list.length === 0) return null;
              const off = folded.has(s.title);
              return (
                <Fragment key={s.title}>
                  {/* 무리 머리. 누르면 접힌다. */}
                  <TableRow
                    className="cursor-pointer bg-muted/40 hover:bg-muted/60"
                    onClick={() =>
                      setFolded((prev) => {
                        const n = new Set(prev);
                        if (n.has(s.title)) n.delete(s.title);
                        else n.add(s.title);
                        return n;
                      })
                    }
                  >
                    <TableCell className="py-2" colSpan={5}>
                      <div className="flex items-center gap-2">
                        <ChevronDownIcon
                          className={cn(
                            "size-3.5 text-muted-foreground transition-transform",
                            off && "-rotate-90",
                          )}
                        />
                        <span className={cn("size-2 rounded-full", s.dot)} />
                        <span className="text-sm font-semibold">{s.title}</span>
                        <Badge variant="secondary" className="font-normal">
                          {list.length}건
                        </Badge>
                      </div>
                    </TableCell>
                  </TableRow>

                  {!off &&
                    list.map((r) => (
                      <TableRow key={r.key} className="cursor-pointer" onClick={() => onPick(r.key)}>
                        <TableCell className="py-2.5">
                          <div className="flex items-start gap-2">
                            <span
                              className={cn(
                                "mt-1.5 size-1.5 shrink-0 rounded-full",
                                isLive(r) ? SEV_DOT[r.sev] : "bg-muted-foreground/40",
                              )}
                            />
                            <span
                              className={cn(
                                "line-clamp-1 font-medium",
                                !isLive(r) && "text-muted-foreground",
                              )}
                            >
                              {r.title}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="py-2.5">
                          {r.companies.length > 1 ? (
                            <span className="text-sm">
                              <span className="font-medium">{r.companies[0]}</span>
                              <span className="text-muted-foreground">
                                {" "}
                                외 {r.companies.length - 1}곳
                              </span>
                            </span>
                          ) : (
                            <span className="text-sm">{r.companies[0]}</span>
                          )}
                        </TableCell>
                        <TableCell className="py-2.5">
                          <span className="line-clamp-1 text-sm text-muted-foreground">
                            {r.area2}
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5">
                          <StateTag state={r.state} kind={r.grouped ? r.cases[0].kind : r.kind} />
                        </TableCell>
                        <TableCell className="py-2.5 text-right">
                          {isLive(r) ? (
                            <span
                              className={cn(
                                "text-sm tabular-nums",
                                isStale(r) ? "font-semibold text-red-400" : "text-muted-foreground",
                              )}
                            >
                              {r.idle}일
                            </span>
                          ) : (
                            <span className="text-sm text-muted-foreground">{md(r.last)}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ── 오른쪽 창 ───────────────────────────────────────────────────────────────
function BodyRow({
  name,
  tone,
  children,
}: {
  name: string;
  tone?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3">
      <span
        className={cn("w-11 shrink-0 pt-px text-xs font-semibold", tone ?? "text-muted-foreground")}
      >
        {name}
      </span>
      <div className="flex-1 text-sm leading-relaxed">{children}</div>
    </div>
  );
}

/** 네 칸 — 증상 · 원인 · 경과 · 조치. */
function BodyGrid({ body, label }: { body: Incident["body"]; label: string }) {
  const past = (body.경과 ?? []).filter(Boolean);
  const done = label !== "다음";
  return (
    <div className="space-y-2.5">
      <BodyRow name="증상">
        <span className="text-muted-foreground">{body.증상}</span>
      </BodyRow>
      <BodyRow name="원인">
        <span className="text-muted-foreground">{body.원인}</span>
      </BodyRow>
      {past.length > 0 && (
        <BodyRow name="경과">
          <ul className="space-y-1 text-muted-foreground">
            {past.map((p, i) => (
              <li key={i} className="relative pl-3.5">
                <span className="absolute left-0 top-[0.6em] size-1 rounded-full bg-muted-foreground/50" />
                {p}
              </li>
            ))}
          </ul>
        </BodyRow>
      )}
      <BodyRow name={label} tone={done ? "text-emerald-400/90" : "text-amber-400/90"}>
        <span>{body.조치}</span>
      </BodyRow>
    </div>
  );
}

function CaseBlock({ c }: { c: IncCase }) {
  return (
    <div className="rounded-lg border bg-muted/30 px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-semibold">{c.co}</span>
        <Badge
          variant="outline"
          className="border-sky-400/40 bg-sky-400/10 font-normal text-sky-300"
        >
          {c.area2}
        </Badge>
        <StateTag state={c.state} kind={c.kind} />
        <Badge variant="outline" className="font-normal text-muted-foreground">
          {c.sev}
        </Badge>
      </div>
      <p className="mb-2.5 text-sm">{c.title}</p>
      <BodyGrid body={c.body} label={caseActionLabel(c)} />
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t pt-2.5 text-xs text-muted-foreground">
        <span className="font-mono">
          {c.id}
          {c.alias ? ` · ${c.alias}` : ""}
        </span>
        <span>
          접수 {md(c.opened)} · {c.age}일째
        </span>
        <span>
          마지막 {md(c.last)} · {c.idle}일 전
        </span>
        {c.impact && c.impact !== "—" && <span className="text-amber-400/90">{c.impact}</span>}
        <span>{c.src}</span>
      </div>
    </div>
  );
}

function IssueDetail({ row }: { row: Incident }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {!row.grouped && <StateTag state={row.state} kind={row.kind} />}
        <Badge variant="outline" className="font-normal text-muted-foreground">
          Sev {row.sev}
        </Badge>
        {row.grouped && (
          <Badge variant="outline" className="border-purple-400/30 font-normal text-purple-300/90">
            고객사 {row.companies.length}곳 · 케이스 {row.cases.length}건
          </Badge>
        )}
        {isStale(row) && (
          <Badge variant="outline" className="border-red-400/40 font-normal text-red-300">
            마지막 연락 {row.idle}일 전
          </Badge>
        )}
      </div>

      <BodyGrid body={row.body} label={actionLabel(row)} />

      <div className="rounded-lg border bg-muted/20 px-4 py-3">
        <p className="mb-1.5 text-xs font-semibold text-muted-foreground">고객사</p>
        <div className="flex flex-wrap gap-1.5">
          {row.companies.map((c) => (
            <Badge key={c} variant="outline" className="font-normal">
              {c}
            </Badge>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-2 text-xs font-semibold text-muted-foreground">
          케이스 {row.cases.length}건
        </p>
        <div className="space-y-2">
          {row.cases.map((c) => (
            <CaseBlock key={c.id} c={c} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ── 오른쪽 통계 ─────────────────────────────────────────────────────────────
function BarBox({ rows, red }: { rows: [string, number][]; red?: boolean }) {
  const max = Math.max(...rows.map((r) => r[1]), 1);
  return (
    <Card>
      <CardContent className="space-y-2.5 py-4">
        {rows.slice(0, 8).map(([k, v]) => (
          <div key={k} className="grid grid-cols-[6rem_1fr_2rem] items-center gap-2.5 text-sm">
            <span className="truncate text-muted-foreground" title={k}>
              {k}
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-muted">
              <span
                className={cn("block h-full rounded-full", red ? "bg-red-400" : "bg-sky-400")}
                style={{ width: `${(v / max) * 100}%` }}
              />
            </span>
            <span className="text-right text-xs tabular-nums text-muted-foreground">{v}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SideTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2.5 mt-5 text-xs font-semibold text-muted-foreground">{children}</h3>;
}

// ── 탭 ─────────────────────────────────────────────────────────────────────
export function IncidentsTab() {
  const [filter, setFilter] = useState<Filter>("미해결");
  const [openKey, setOpenKey] = useState<string | null>(null);

  const q = useQuery<IncidentDoc>({
    queryKey: ["incidents"],
    queryFn: loadIncidents,
    staleTime: 5 * 60_000,
  });

  const all = useMemo(() => sortIncidents(q.data?.incidents ?? []), [q.data]);
  const live = useMemo(() => all.filter(isLive), [all]);
  const shown = useMemo(() => applyFilter(all, filter), [all, filter]);
  const open = useMemo(() => all.find((r) => r.key === openKey), [all, openKey]);

  if (q.isLoading)
    return (
      <div className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (q.isError)
    return <ErrorState message={(q.error as Error)?.message} onRetry={() => q.refetch()} />;

  const liveCases = all.reduce((n, r) => n + r.cases.filter((c) => c.state !== "닫힘").length, 0);
  const companies = new Set(live.flatMap((r) => r.companies));

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-muted-foreground">
          회사 문서에서 케이스 번호가 붙은 활동을 읽어 정리한 것입니다. 원인이 같으면 고객사가
          달라도 한 건으로 묶습니다.
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          케이스 {q.data?.caseCount ?? 0}건 → 이슈 {all.length}건 · {q.data?.asOf} 기준
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Kpi label="미해결" value={String(live.length)} hint={`케이스 ${liveCases}건`} />
        <Kpi label="긴급" value={String(live.filter((r) => r.sev === "높음").length)} />
        <Kpi label="마지막 연락 2주+" value={String(all.filter(isStale).length)} />
        <Kpi label="종결" value={String(all.length - live.length)} tone="muted" />
        <Kpi label="관련 고객사" value={String(companies.size)} tone="muted" />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
        <div>
          <div className="mb-2 flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={cn(
                  "rounded-full border px-3.5 py-1.5 text-sm transition-colors",
                  filter === f
                    ? "border-sky-400 bg-sky-400/15 font-semibold text-sky-300"
                    : "text-muted-foreground hover:border-muted-foreground",
                )}
              >
                {f}
              </button>
            ))}
          </div>
          <p className="mb-3 text-xs text-muted-foreground">
            한 줄을 누르면 오른쪽에 자세한 내용이 열립니다.
          </p>

          {shown.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              해당하는 건이 없습니다.
            </p>
          ) : (
            <IssueTable rows={shown} onPick={setOpenKey} />
          )}
        </div>

        <aside>
          <SideTitle>Product Area 1</SideTitle>
          <BarBox rows={countBy(all, (r) => r.area1)} />
          <SideTitle>Product Area 2</SideTitle>
          <BarBox rows={countBy(all, (r) => r.area2)} />
          <SideTitle>고객사별 (미해결)</SideTitle>
          <BarBox rows={countCompanies(live)} red />
          <SideTitle>연락이 끊긴 지 오래된 건</SideTitle>
          <Card>
            <CardContent className="space-y-2.5 py-4">
              {all
                .filter(isStale)
                .slice(0, 7)
                .map((r) => (
                  <div
                    key={r.key}
                    className="grid grid-cols-[6rem_1fr_2.5rem] items-center gap-2.5 text-sm"
                  >
                    <span className="truncate text-muted-foreground" title={r.companies.join(", ")}>
                      {r.companies[0]}
                      {r.companies.length > 1 ? " 외" : ""}
                    </span>
                    <span className="h-2 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-red-400"
                        style={{ width: `${Math.min((r.idle / 45) * 100, 100)}%` }}
                      />
                    </span>
                    <span className="text-right text-xs tabular-nums text-muted-foreground">
                      {r.idle}일
                    </span>
                  </div>
                ))}
            </CardContent>
          </Card>
        </aside>
      </div>

      <ConfidentialNotice />

      {/* 세부 창. 목록에서 한 줄을 누르면 열린다. 목록은 읽기만 한다. */}
      <Sheet open={openKey !== null} onOpenChange={(o) => !o && setOpenKey(null)}>
        <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
          {open && (
            <>
              <SheetHeader>
                <SheetTitle className="text-base">
                  <span className="text-muted-foreground">{open.area1}</span>
                  <ChevronRightIcon className="mx-0.5 inline size-4 text-muted-foreground" />
                  {open.area2}
                </SheetTitle>
                <SheetDescription className="text-foreground">{open.title}</SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-8">
                <IssueDetail row={open} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
