// ─────────────────────────────────────────────────────────────────────────────
// MSX 탭 — 회사를 고르고, 사람이 거래를 골라, 코멘트를 반영한다
//
//  ★ 기계가 거래를 추측하지 않는다.
//     자료를 딜에 자동으로 붙이던 방식은 정확도를 한 번도 재지 못한 채 폐기했다.
//     대신 사람이 고른 것을 기록으로 남긴다 — 그것이 쌓이면 정답지가 된다.
//
//  초안은 그 회사 문서의 Current Status 에서 만든다. 없는 말을 지어내지 않는다.
// ─────────────────────────────────────────────────────────────────────────────
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  SendIcon,
  RotateCcwIcon,
  ExternalLinkIcon,
  AlertTriangleIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ErrorState, usePaged, Pager, ConfidentialNotice } from "@/components/stuiq/shared";
import { loadDeals, type Deal } from "@/lib/stuiq";
import {
  loadCompanyIndex,
  loadCompanyDoc,
  type CompanyIndexRow,
  type CompanyDoc,
} from "@/lib/wiki";
import { buildCommentAsMe, postComment, readOpp, CONNECT_URL } from "@/lib/msx";
import { msxUrl } from "@/lib/stuiq-format";
import { t, isDemoMode } from "@/lib/demo";

const PAGE = 12;

/** 거래를 회사에 잇는 열쇠.
 *  wiki 는 child_account 단위, MSX 거래는 accountid 단위다.
 *  둘을 잇는 것은 tpid 뿐인데 계열사가 공유하므로 **그룹 단위로만** 좁혀진다.
 *  그래서 좁혀 준 뒤 고르는 일은 사람이 한다. */
function dealsOfGroup(deals: Deal[], tpid: string): Deal[] {
  if (!tpid) return [];
  return deals.filter((d) => String(d.tpid ?? "") === String(tpid));
}

/** Current Status 를 코멘트 초안으로 옮긴다. 제품별 현황 + 다음 + 위험. */
function draftFrom(doc: CompanyDoc | undefined): string {
  if (!doc) return "";
  const s = doc.status;
  const strip = (t: string) => t.replace(/\[\^\d+\]/g, "").replace(/\s+/g, " ").trim();
  const lines: string[] = [];
  for (const p of s.products) {
    const body = strip(p.text);
    if (body) lines.push(`${p.label}: ${body}`);
  }
  if (s.next) lines.push(t(`다음: ${strip(s.next)}`, `Next: ${strip(s.next)}`));
  if (s.risk) lines.push(t(`위험: ${strip(s.risk)}`, `Risk: ${strip(s.risk)}`));
  return lines.join("\n");
}

export function MsxTab() {
  const [child, setChild] = useState<string>("");
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [picked, setPicked] = useState<Deal | null>(null);
  const [text, setText] = useState("");
  const [posted, setPosted] = useState<Set<string>>(new Set());

  const idx = useQuery<CompanyIndexRow[]>({
    queryKey: ["wiki-index"],
    queryFn: loadCompanyIndex,
    staleTime: 5 * 60 * 1000,
  });

  const deals = useQuery<Deal[]>({
    queryKey: ["deals"],
    queryFn: loadDeals,
    enabled: !!child,
    staleTime: 10 * 60 * 1000,
  });

  const row = idx.data?.find((r) => r.child_account === child);

  const doc = useQuery<CompanyDoc>({
    queryKey: ["wiki-doc", row?.file],
    queryFn: () => loadCompanyDoc(row!.file),
    enabled: !!row,
    staleTime: 5 * 60 * 1000,
  });

  const rows = useMemo(() => {
    const all = dealsOfGroup(deals.data ?? [], row?.tpid ?? "");
    const f = onlyOpen ? all.filter((d) => d.state === "Open") : all;
    return [...f].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  }, [deals.data, row?.tpid, onlyOpen]);

  const paged = usePaged(rows, PAGE);

  const post = useMutation({
    mutationFn: async () => {
      if (!picked?.oppid) throw new Error(t("거래를 고르세요.", "Pick a deal."));
      // 지금 값을 먼저 읽는다 — 남이 적어 둔 코멘트를 덮어쓰지 않기 위해.
      const cur = await readOpp(picked.oppid);
      const built = await buildCommentAsMe(cur.comment, text);
      if (!built.ok) throw new Error(built.why);
      const r = await postComment(picked.oppid, built.text);
      if (!r.ok) throw new Error(r.detail);
      return r.detail;
    },
    onSuccess: (detail) => {
      if (picked?.oppid) setPosted((s) => new Set(s).add(picked.oppid as string));
      toast.success(t("MSX 에 반영했습니다", "Posted to MSX"), { description: detail });
    },
    onError: (e: unknown) =>
      toast.error(t("반영하지 못했습니다", "Couldn’t post"), {
        description: e instanceof Error ? e.message : String(e),
      }),
  });

  function choose(d: Deal) {
    setPicked(d);
    setText(draftFrom(doc.data));
  }

  if (idx.isError)
    return (
      <ErrorState
        message={(idx.error as Error | undefined)?.message}
        onRetry={() => idx.refetch()}
        retrying={idx.isRefetching}
      />
    );

  return (
    <div className="space-y-4">
      <ConfidentialNotice />

      {/* ── 고르기 ── */}
      <Card>
        <CardContent className="py-5">
          <h3 className="font-semibold">{t("MSX 코멘트 반영", "Post an MSX comment")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            <>
              회사를 고르면 그 그룹의 거래가 나옵니다. <b>어느 거래에 쓸지는 사람이 정합니다</b> —
              기계는 추측하지 않습니다.
            </>
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <NativeSelect
              value={child}
              onChange={(e) => {
                setChild(e.target.value);
                setPicked(null);
                setText("");
                paged.reset();
              }}
              className="w-64"
            >
              <NativeSelectOption value="">{t("회사를 고르세요", "Choose a company")}</NativeSelectOption>
              {(idx.data ?? []).map((r) => (
                <NativeSelectOption key={r.file} value={r.child_account}>
                  {r.child_account}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <Button
              variant={onlyOpen ? "default" : "outline"}
              size="sm"
              onClick={() => {
                setOnlyOpen((v) => !v);
                paged.reset();
              }}
            >
              {t("Open 만", "Open only")}
            </Button>
          </div>

          {row && (
            <p className="mt-2 text-xs text-muted-foreground">
              <>
                TPID <code className="font-mono">{row.tpid}</code> 는 <b>그룹 번호</b>입니다 —
                계열사 거래가 함께 나옵니다.
              </>
            </p>
          )}
        </CardContent>
      </Card>

      {/* ── 거래 목록 ── */}
      {child && (
        <Card>
          <CardContent className="py-5">
            {deals.isLoading && (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            )}

            {deals.isError && (
              <ErrorState
                message={(deals.error as Error | undefined)?.message}
                onRetry={() => deals.refetch()}
                retrying={deals.isRefetching}
              />
            )}

            {deals.data && rows.length === 0 && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t("해당하는 거래가 없습니다.", "No matching deals.")}
              </p>
            )}

            {deals.data && rows.length > 0 && (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="py-2 pr-3 font-medium">{t("상태", "Status")}</th>
                        <th className="py-2 pr-3 font-medium">{t("거래명", "Deal")}</th>
                        <th className="py-2 pr-3 font-medium">{t("단계", "Stage")}</th>
                        <th className="py-2 pr-3 text-right font-medium">$M</th>
                        <th className="py-2 pr-3 font-medium">{t("마감", "Close")}</th>
                        <th className="py-2 font-medium">{t("담당", "Owner")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.slice.map((d) => {
                        const on = picked?.oppid === d.oppid;
                        const done = d.oppid ? posted.has(d.oppid) : false;
                        return (
                          <tr
                            key={String(d.oppid)}
                            onClick={() => choose(d)}
                            className={`cursor-pointer border-b border-border/60 ${
                              on ? "bg-primary/10" : "hover:bg-muted/60"
                            }`}
                          >
                            <td className="py-2 pr-3">
                              <Badge variant={d.state === "Open" ? "default" : "secondary"}>
                                {String(d.state ?? "-")}
                              </Badge>
                            </td>
                            <td className="max-w-[26rem] py-2 pr-3">
                              <span className="line-clamp-1 break-all">
                                {String(d.opportunity ?? "-")}
                              </span>
                              {done && (
                                <span className="ml-1 text-xs text-primary">· {t("반영함", "posted")}</span>
                              )}
                            </td>
                            <td className="py-2 pr-3 text-muted-foreground">
                              {String((d as Record<string, unknown>).stage ?? "-")}
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {(d.value ?? 0).toFixed(1)}
                            </td>
                            <td className="py-2 pr-3 tabular-nums text-muted-foreground">
                              {d.close ?? "-"}
                            </td>
                            <td className="py-2 text-muted-foreground">
                              {String((d as Record<string, unknown>).msx_owner ?? d.owner ?? "-")}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Pager
                  page={paged.page}
                  pageCount={paged.pageCount}
                  total={paged.total}
                  onPage={paged.setPage}
                />
                <p className="pt-1 text-xs text-muted-foreground">
                  {t("줄을 누르면 그 회사 문서의 Current Status 로 초안을 만듭니다.", "Click a row to draft from that company page’s Current Status.")}
                </p>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 초안 ── */}
      {picked && (
        <Card>
          <CardContent className="py-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-semibold">{t("코멘트 초안", "Comment draft")}</h3>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  <b>{child}</b> · {String(picked.opportunity ?? "")}
                </p>
              </div>
              {msxUrl(picked.oppid) && (
                <Button asChild variant="outline" size="sm">
                  <a href={msxUrl(picked.oppid)!} target="_blank" rel="noopener noreferrer">
                    {t("MSX 에서 열기", "Open in MSX")}
                    <ExternalLinkIcon className="size-3" />
                  </a>
                </Button>
              )}
            </div>

            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              className="mt-3 font-normal"
              placeholder={t("Current Status 가 비어 있으면 초안도 비어 있습니다. 직접 적어 주세요.", "If Current Status is empty, the draft is empty too. Write it yourself.")}
            />

            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => post.mutate()} disabled={post.isPending || !text.trim()}>
                {post.isPending ? <Spinner className="size-4" /> : <SendIcon className="size-4" />}
                {t("MSX 에 반영", "Post to MSX")}
              </Button>
              <Button
                variant="outline"
                onClick={() => setText(draftFrom(doc.data))}
                disabled={post.isPending}
              >
                <RotateCcwIcon className="size-4" />
                {t("다시 만들기", "Rebuild")}
              </Button>
            </div>

            <div className="mt-3 flex gap-2 rounded-md border-l-2 border-amber-500 bg-amber-500/5 px-3 py-2 text-sm">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-500" />
              <div>
                <>
                  <b>보내기 전에 반드시 읽어 보세요.</b> 초안은 회사 문서의 Current Status 를 옮긴
                  것입니다. 고객에게 전달되는 문장입니다.
                  <p className="mt-1 text-xs text-muted-foreground">
                    기존 코멘트는 지우지 않고 맨 위에 덧붙입니다. 올린 뒤 되읽어 확인합니다.
                  </p>
                </>
              </div>
            </div>

            <p className="mt-2 text-xs text-muted-foreground">
              <>
                MSX 연결이 없으면{" "}
                <a
                  href={CONNECT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  여기서 한 번 만들어야
                </a>{" "}
                합니다.
              </>
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
