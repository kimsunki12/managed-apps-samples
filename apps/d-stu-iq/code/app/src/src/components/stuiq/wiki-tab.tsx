// ─────────────────────────────────────────────────────────────────────────────
// WIKI 탭 — 회사 문서를 나무위키처럼 읽는 화면
//
//  왼쪽  계열사를 그룹으로 묶은 목록. 옆 숫자는 Account Activities 건수.
//  오른쪽 문서 한 장. 구역 넷을 접었다 펼친다.
//
//  ⚠ 회사를 가리키는 것은 언제나 child_account 다.
//     tpid 와 parent_account 는 계열사끼리 같아 식별자가 될 수 없다.
// ─────────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import {
  SearchIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileTextIcon,
  BuildingIcon,
  HashIcon,
  CommandIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { ErrorState, ConfidentialNotice } from "@/components/stuiq/shared";
import {
  loadCompanyIndex,
  loadCompanyDoc,
  groupCompanies,
  type CompanyIndexRow,
  type CompanyDoc,
  type ActivityItem,
  type FootnoteItem,
} from "@/lib/wiki";
import { SITE, PROJECT_PATH } from "@/lib/stuiq";
import { setAskContext } from "@/lib/ask";
import { t, isDemoMode } from "@/lib/demo";

/**
 * Current Status 의 "기준" 줄.
 * 2026-09-13 부터 데모도 한국어라 원문을 그대로 쓴다.
 */
function translateAsOf(asOf: string): string {
  return asOf;
}

// ── 작은 조각들 ─────────────────────────────────────────────────────────────

/**
 * 각주 참조 `[3]`.
 *
 * 마우스를 올리면 그 자리에서 내용을 보여 주고, 누르면 각주 목록으로 간다.
 * 읽다가 근거를 확인하려고 문서 끝까지 스크롤하는 일을 없애기 위한 것이다.
 */
function FootnoteRef({
  n,
  text,
  onJump,
}: {
  n: string;
  text?: string;
  onJump: (n: string) => void;
}) {
  const chip = (
    <button
      type="button"
      onClick={() => onJump(n)}
      className="mx-0.5 inline-flex h-[1.15em] min-w-[1.15em] items-center justify-center rounded
                 bg-primary/15 px-1 align-super font-mono text-[0.7em] leading-none
                 text-primary transition-colors hover:bg-primary/30"
    >
      {n}
    </button>
  );

  // 각주를 못 찾았으면 미리보기 없이 이동만 (근거가 없는데 있는 척하지 않는다)
  if (!text) return chip;

  return (
    <HoverCard openDelay={280} closeDelay={120}>
      <HoverCardTrigger asChild>{chip}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-80 p-3 text-sm leading-relaxed"
      >
        <p className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary">
          {t(`각주 ${n}`, `Footnote ${n}`)}
        </p>
        <p className="text-muted-foreground break-words">{text}</p>
      </HoverCardContent>
    </HoverCard>
  );
}

/** `**굵게**` · `` `코드` `` · `[^3]` 만 처리하는 아주 좁은 렌더러.
 *  마크다운 전체를 지원하지 않는다 — 문서 형식이 정해져 있어 이만큼이면 된다. */
function RichText({
  text,
  onRef,
  footnotes,
}: {
  text: string;
  onRef?: (n: string) => void;
  footnotes?: Map<string, string>;
}) {
  const parts = useMemo(() => {
    const out: { t: "text" | "b" | "code" | "ref"; v: string }[] = [];
    const re = /(\*\*.+?\*\*|`[^`]+`|\[\^\d+\])/g;
    let last = 0;
    for (const m of text.matchAll(re)) {
      const i = m.index ?? 0;
      if (i > last) out.push({ t: "text", v: text.slice(last, i) });
      const s = m[0];
      if (s.startsWith("**")) out.push({ t: "b", v: s.slice(2, -2) });
      else if (s.startsWith("`")) out.push({ t: "code", v: s.slice(1, -1) });
      else out.push({ t: "ref", v: s.slice(2, -1) });
      last = i + s.length;
    }
    if (last < text.length) out.push({ t: "text", v: text.slice(last) });
    return out;
  }, [text]);

  return (
    <>
      {parts.map((p, i) => {
        if (p.t === "b") return <b key={i}>{p.v}</b>;
        if (p.t === "code")
          return (
            <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
              {p.v}
            </code>
          );
        if (p.t === "ref")
          return (
            <FootnoteRef
              key={i}
              n={p.v}
              text={footnotes?.get(p.v)}
              onJump={(n) => onRef?.(n)}
            />
          );
        return <span key={i}>{p.v}</span>;
      })}
    </>
  );
}

/** 접히는 구역. 기본은 펼침. */
function Section({
  id,
  title,
  count,
  children,
  defaultOpen = true,
}: {
  id?: string;
  title: string;
  count?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div id={id} className="scroll-mt-4 border-b border-border last:border-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 py-4 text-left text-lg font-semibold"
      >
        <ChevronRightIcon
          className={`size-5 shrink-0 text-muted-foreground transition-transform duration-200 ${
            open ? "rotate-90" : ""
          }`}
        />
        <span>{title}</span>
        {count && <span className="text-sm font-normal text-muted-foreground">{count}</span>}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="pb-6 pl-7">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function InfoTable({ rows }: { rows: { k: string; v: string }[] }) {
  return (
    <table className="w-full text-[0.95rem]">
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-border/60 last:border-0">
            <th className="w-[38%] py-2 pr-3 text-left font-normal text-muted-foreground align-top">
              {r.k}
            </th>
            <td className="py-2 align-top break-words">
              {r.v ? <RichText text={r.v} /> : <span className="text-muted-foreground/60">—</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 타임라인 한 줄. 스크롤에 맞춰 한 번만 부드럽게 나타난다. */
function Event({
  a,
  i,
  onRef,
  footnotes,
}: {
  a: ActivityItem;
  i: number;
  onRef: (n: string) => void;
  footnotes: Map<string, string>;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, x: -8 }}
      whileInView={{ opacity: 1, x: 0 }}
      viewport={{ once: true, margin: "-40px" }}
      transition={{ delay: Math.min(i, 8) * 0.04, duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="relative pb-6 last:pb-0"
    >
      <span className="absolute -left-[22px] top-2 size-2.5 rounded-full bg-primary ring-2 ring-card" />
      <p className="text-xs tabular-nums text-muted-foreground">
        {a.date} · {a.kind}
      </p>
      {a.title && <p className="mt-0.5 text-base font-semibold break-words">{a.title}</p>}
      <p className="mt-1 text-[0.95rem] leading-relaxed text-muted-foreground break-words">
        <RichText text={a.body} onRef={onRef} footnotes={footnotes} />
      </p>
    </motion.div>
  );
}

// ── 본체 ────────────────────────────────────────────────────────────────────

export function WikiTab() {
  const [q, setQ] = useState("");
  const [cur, setCur] = useState<string | null>(null);
  const [hlFoot, setHlFoot] = useState<string | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);

  const idx = useQuery<CompanyIndexRow[]>({
    queryKey: ["wiki-index"],
    queryFn: loadCompanyIndex,
    staleTime: 5 * 60 * 1000,
  });

  const rows = idx.data ?? [];
  const file = cur ?? rows[0]?.file ?? null;

  const doc = useQuery<CompanyDoc>({
    queryKey: ["wiki-doc", file],
    queryFn: () => loadCompanyDoc(file as string),
    enabled: !!file,
    staleTime: 5 * 60 * 1000,
  });

  /** 번호 → 각주 내용. hover 미리보기에 쓴다. */
  const footMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of doc.data?.footnotes ?? ([] as FootnoteItem[])) m.set(f.n, f.text);
    return m;
  }, [doc.data]);

  const groups = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const filtered = kw
      ? rows.filter(
          (r) =>
            r.child_account.toLowerCase().includes(kw) ||
            (r.parent_account ?? "").toLowerCase().includes(kw),
        )
      : rows;
    return groupCompanies(filtered);
  }, [rows, q]);

  /** 지금 보고 있는 회사를 물어보기 패널에 알린다. */
  useEffect(() => {
    setAskContext(doc.data?.childAccount || null);
    return () => setAskContext(null);
  }, [doc.data]);

  // Cmd/Ctrl + K — 회사 찾기 · 구역 이동
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function open(f: string) {
    setCur(f);
    setHlFoot(null);
  }

  function jumpToSection(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function jumpToFootnote(n: string) {
    setHlFoot(n);
    // 구역이 접혀 있을 수 있어 살짝 늦춰 스크롤한다
    window.setTimeout(() => {
      document.getElementById(`fn-${n}`)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 60);
  }

  if (idx.isError)
    return (
      <ErrorState
        message={(idx.error as Error | undefined)?.message}
        onRetry={() => idx.refetch()}
        retrying={idx.isRefetching}
      />
    );

  const d = doc.data;
  const meta = rows.find((r) => r.file === file);
  const folderUrl = `${SITE}${PROJECT_PATH}/wiki/companies`;

  return (
    <div className="grid gap-4 lg:grid-cols-[268px_1fr] items-start">
      {/* ── Cmd+K 팔레트 ── */}
      <CommandDialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <CommandInput placeholder={t("회사 찾기 · 구역으로 이동", "Find a company · jump to a section")} />
        <CommandList>
          <CommandEmpty>{t("찾는 것이 없습니다.", "Nothing found.")}</CommandEmpty>
          <CommandGroup heading={t("회사", "Companies")}>
            {rows.map((r) => (
              <CommandItem
                key={r.file}
                value={`${r.child_account} ${r.parent_account}`}
                onSelect={() => {
                  open(r.file);
                  setCmdOpen(false);
                }}
              >
                <BuildingIcon className="size-4 text-muted-foreground" />
                <span>{r.child_account}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {r.parent_account} · {t(`${r.activity}건`, `${r.activity} items`)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={t("이 문서에서", "In this page")}>
            {[
              { id: "sec-info", label: t("기업 정보", "Company info") },
              { id: "sec-status", label: "Current Status" },
              { id: "sec-activity", label: "Account Activities" },
              { id: "sec-foot", label: "Footnotes" },
            ].map((s) => (
              <CommandItem
                key={s.id}
                onSelect={() => {
                  setCmdOpen(false);
                  window.setTimeout(() => jumpToSection(s.id), 80);
                }}
              >
                <HashIcon className="size-4 text-muted-foreground" />
                {s.label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>

      {/* ── 왼쪽: 회사 목록 ── */}
      <Card className="lg:sticky lg:top-4">
        <CardContent className="p-3">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("회사 찾기", "Find a company")}
              className="pl-8 pr-14"
            />
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              title={t("빠른 이동", "Quick jump")}
              className="absolute right-1.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-0.5
                         rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]
                         text-muted-foreground transition-colors hover:text-foreground"
            >
              <CommandIcon className="size-3" />K
            </button>
          </div>

          <div className="mt-3 max-h-[calc(100vh-230px)] space-y-3 overflow-y-auto overflow-x-hidden pr-1.5">
            {idx.isLoading &&
              Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-8" />)}

            {!idx.isLoading && groups.length === 0 && (
              <p className="px-1 py-6 text-center text-sm text-muted-foreground">
                {t("찾는 회사가 없습니다.", "No matching company.")}
              </p>
            )}

            {groups.map((g) => (
              <div key={g.group}>
                <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                  {g.group}
                </p>
                {g.items.map((r) => {
                  const on = r.file === file;
                  // 색인의 activity 는 낡을 수 있다(파일을 못 읽고 만든 적이 있음).
                  // 목록에는 "언제 갱신됐나"를 보여 준다 — 늘 맞고 더 쓸모 있다.
                  const day = (r.latest || r.updated || "").slice(0, 10);
                  const short = day ? day.slice(2).replace(/-/g, ".") : "—";
                  return (
                    <button
                      key={r.file}
                      type="button"
                      onClick={() => open(r.file)}
                      className={`relative flex w-full items-center justify-between gap-2 rounded-md
                                  px-2.5 py-1.5 text-left text-sm transition-colors duration-150 ${
                                    on
                                      ? "bg-primary/10 font-medium text-primary before:absolute before:left-0 before:top-1/2 before:h-4 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-primary"
                                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                  }`}
                      title={day ? t(`마지막 갱신 ${day}`, `Last updated ${day}`) : undefined}
                    >
                      <span className="min-w-0 truncate">{r.child_account}</span>
                      <span
                        className={`shrink-0 tabular-nums text-[11px] ${
                          on ? "text-primary" : "text-muted-foreground/70"
                        }`}
                      >
                        {short}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <Separator className="my-2" />
          <p className="px-1 text-[11px] text-muted-foreground">
            {t(`회사 ${rows.length}곳 · 자료가 도착하면 자동으로 늘어납니다.`, `${rows.length} accounts · this grows automatically as material arrives.`)}
          </p>
        </CardContent>
      </Card>

      {/* ── 오른쪽: 문서 ── */}
      <Card>
        {doc.isLoading && (
          <CardContent className="space-y-3 py-6">
            <Skeleton className="h-7 w-64" />
            <Skeleton className="h-4 w-96" />
            <Skeleton className="h-40" />
          </CardContent>
        )}

        {doc.isError && (
          <CardContent className="py-6">
            <ErrorState
              message={(doc.error as Error | undefined)?.message}
              onRetry={() => doc.refetch()}
              retrying={doc.isRefetching}
            />
          </CardContent>
        )}

        {d && (
          <CardContent className="py-0">
            <motion.div
              key={file}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            >
            {/* 머리 */}
            <div className="border-b border-border py-6">
              <ConfidentialNotice className="mb-4" />
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-3xl font-semibold tracking-tight">{d.childAccount}</h2>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                    {d.parentAccount && (
                      <span>
                        {t("상위 계정", "Parent account")} <b className="text-foreground">{d.parentAccount}</b>
                      </span>
                    )}
                    {meta?.atu && (
                      <span>
                        ATU <b className="text-foreground">{meta.atu}</b>
                      </span>
                    )}
                    {d.tpid && (
                      <span>
                        TPID <code className="font-mono">{d.tpid}</code>
                      </span>
                    )}
                    {d.updated && <span>{t("갱신", "Updated")} {d.updated.slice(0, 10)}</span>}
                  </div>
                </div>
                <Button asChild variant="outline" size="sm">
                  <a href={folderUrl} target="_blank" rel="noopener noreferrer">
                    <FileTextIcon className="size-3.5" />
                    SharePoint
                    <ExternalLinkIcon className="size-3" />
                  </a>
                </Button>
              </div>
            </div>

            {/* 기업 정보 */}
            <Section id="sec-info" title={t("기업 정보", "Company info")}>
              {d.info.length === 0 ? (
                <p className="text-[0.95rem] text-muted-foreground">{t("아직 채워지지 않았습니다.", "Nothing here yet.")}</p>
              ) : (
                <div className="grid gap-6 sm:grid-cols-2">
                  {d.info.map((g) => (
                    <div key={g.title}>
                      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {g.title}
                      </p>
                      <InfoTable rows={g.rows} />
                    </div>
                  ))}
                </div>
              )}
            </Section>

            {/* Current Status */}
            <Section id="sec-status" title="Current Status" count={t("최근 1개월", "last month")}>
              {d.status.asOf && (
                <p className="mb-3 text-sm italic text-muted-foreground">{translateAsOf(d.status.asOf)}</p>
              )}

              {d.status.products.length === 0 && !d.status.next && !d.status.risk && (
                <p className="text-[0.95rem] text-muted-foreground">{t("아직 수집된 자료가 없습니다.", "No material collected yet.")}</p>
              )}

              <div className="space-y-3.5">
                {d.status.products.map((p, i) => (
                  <div key={i} className="text-[0.95rem] leading-relaxed">
                    <b className="text-primary">{p.label}</b>
                    <span className="text-muted-foreground"> — </span>
                    <span className="whitespace-pre-line break-words">
                      <RichText text={p.text} onRef={jumpToFootnote} footnotes={footMap} />
                    </span>
                  </div>
                ))}
              </div>

              {d.status.next && (
                <div className="mt-4 rounded-md border-l-2 border-primary bg-primary/5 px-4 py-2.5 text-[0.95rem] leading-relaxed">
                  <b>{t("다음", "Next steps")}</b> —{" "}
                  <span className="break-words">
                    <RichText text={d.status.next} onRef={jumpToFootnote} footnotes={footMap} />
                  </span>
                </div>
              )}
              {d.status.risk && (
                <div className="mt-2 rounded-md border-l-2 border-amber-500 bg-amber-500/5 px-4 py-2.5 text-[0.95rem] leading-relaxed">
                  <b>{t("위험", "Risks")}</b> —{" "}
                  <span className="break-words">
                    <RichText text={d.status.risk} onRef={jumpToFootnote} footnotes={footMap} />
                  </span>
                </div>
              )}

              {d.status.context.length > 0 && (
                <div className="mt-4 rounded-md bg-muted/50 px-4 py-3">
                  <p className="text-sm font-semibold">{t("이어온 맥락", "Ongoing context")}</p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[0.95rem] leading-relaxed text-muted-foreground">
                    {d.status.context.map((c, i) => (
                      <li key={i} className="break-words">
                        <RichText text={c} onRef={jumpToFootnote} footnotes={footMap} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Section>

            {/* Account Activities */}
            <Section id="sec-activity" title="Account Activities" count={t(`${d.activity.length}건`, `${d.activity.length} items`)}>
              {d.activity.length === 0 ? (
                <p className="text-[0.95rem] text-muted-foreground">{t("아직 기록이 없습니다.", "No records yet.")}</p>
              ) : (
                <div className="ml-[10px] border-l border-border pl-6">
                  {d.activity.map((a, i) => (
                    <Event key={i} a={a} i={i} onRef={jumpToFootnote} footnotes={footMap} />
                  ))}
                </div>
              )}
            </Section>

            {/* Footnotes */}
            <Section id="sec-foot" title="Footnotes" count={t(`${d.footnotes.length}건`, `${d.footnotes.length} items`)} defaultOpen={false}>
              {d.footnotes.length === 0 ? (
                <p className="text-[0.95rem] text-muted-foreground">{t("근거가 아직 없습니다.", "No sources yet.")}</p>
              ) : (
                <ol className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                  {d.footnotes.map((f) => (
                    <li
                      key={f.n}
                      id={`fn-${f.n}`}
                      className={`rounded px-2 py-1 break-words ${
                        hlFoot === f.n ? "bg-primary/10 text-foreground" : ""
                      }`}
                    >
                      <span className="mr-1 font-mono text-xs text-primary">[{f.n}]</span>
                      {f.text}
                    </li>
                  ))}
                </ol>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                {t("원문은 처리 후 지워집니다. 이 목록이 자료를 다시 찾는 단서입니다.", "Source documents are removed after processing. This list is how the material can be found again.")}
              </p>
            </Section>
            </motion.div>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
