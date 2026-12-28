import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { CopyIcon, CheckIcon, SparklesIcon, ExternalLinkIcon } from "lucide-react";
import { PageSection } from "@/components/page-section";
import { MultiPicker } from "@/components/multi-picker";
import { useDeals } from "@/components/stuiq/shared";
import {
  loadCompanyIndex,
  loadCompanyDoc,
  type CompanyIndexRow,
  type ActivityItem,
} from "@/lib/wiki";
import {
  batchDocs,
  consolidate,
  extractBatch,
  normalizeSource,
  type SourceDoc,
} from "@/lib/voc-extract";
import { buildPrefillUrl, openBlankForm, markFormLoggedIn } from "@/lib/voc-form";
import {
  Q_LABEL,
  toFormText,
  validateVoc,
  type VocIssue,
  type VocRecord,
} from "@/lib/voc-schema";
import { t, isDemoMode } from "@/lib/demo";

interface Extracted {
  rec: VocRecord;
  issues: VocIssue[];
}

// 라우팅(voc / voc+uat / voc+escalation)은 계산은 하되 아직 화면에 내지 않는다.
// UAT · Escalation 승격 흐름이 정해진 뒤에 노출한다.

/**
 * 자료 범위. **전체가 기본**이다 — 그 고객사의 자료를 모두 보고 종합해야
 * "이 고객이 결국 무슨 말을 하는가"가 나온다. 5건·10건은 급할 때 쓰는 맛보기다.
 *
 * 묶음(batch)은 프롬프트 길이 제약 때문에 나누는 것일 뿐, 결과를 나누지 않는다.
 * 마지막 종합 단계가 모든 묶음의 발언을 한자리에 놓고 하나로 만든다.
 */
const SCOPES = [
  { key: "0", label: t("전체 자료", "All material"), n: 0 },
  { key: "10", label: t("최근 10건만", "Last 10 only"), n: 10 },
  { key: "5", label: t("최근 5건만 (빠른 확인)", "Last 5 only (quick check)"), n: 5 },
] as const;

/** 몇 건으로 종합할지. 담당자는 폼을 한 번 내므로 1건이 기본이다. */
const MERGES = [
  { key: "1", label: t("1건으로 종합", "Merge into 1"), n: 1 },
  { key: "3", label: t("주제별 최대 3건", "Up to 3 by topic"), n: 3 },
  { key: "0", label: t("종합 안 함 (발언별)", "No merge (per quote)"), n: 0 },
] as const;

export function VocTab() {
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [scope, setScope] = useState<string>("0");
  const [merge, setMerge] = useState<string>("1");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState("");
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [merged, setMerged] = useState<Extracted[] | null>(null);
  const [rows, setRows] = useState<Extracted[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  /** 고른 회사들의 Account Activities. 고를 때 한 번 읽어 둔다. */
  const [acts, setActs] = useState<Record<string, ActivityItem[]>>({});

  const deals = useDeals(accountIds.length > 0);

  /**
   * 회사 목록.
   *
   * 예전에는 `db/accounts.json` 을 썼는데 그 파일은 폐기됐다. 지금은
   * `wiki/companies/_index.json` 이 정본이다. 고르는 열쇠도 `accountid` 가 아니라
   * **`child_account`** 다 — 계열사를 가리키는 유일한 이름이기 때문이다.
   */
  const index = useQuery<CompanyIndexRow[]>({
    queryKey: ["wiki-index"],
    queryFn: loadCompanyIndex,
    staleTime: 5 * 60 * 1000,
  });

  const accounts = useMemo(
    () =>
      [...(index.data ?? [])].sort((a, b) =>
        (b.latest || b.updated || "").localeCompare(a.latest || a.updated || ""),
      ),
    [index.data]
  );

  const accountOptions = useMemo(
    () =>
      accounts.map((a) => ({
        value: a.child_account,
        label: a.child_account,
        hint: (a.latest || a.updated || "").slice(0, 10) || t("기록 없음", "No record"),
      })),
    [accounts]
  );

  /** 고른 회사들. 여러 곳을 함께 보면 계열사에 걸친 얘기가 한 건으로 합쳐진다. */
  const picked_accounts = useMemo(
    () => accounts.filter((a) => accountIds.includes(a.child_account)),
    [accounts, accountIds]
  );

  /**
   * 고른 회사들의 자료.
   *
   * 원문(`raw/`)은 처리 뒤 지워지므로 더 이상 읽을 수 없다. 대신 회사 문서의
   * **Account Activities** 한 덩어리를 자료 한 건으로 본다. 요약이지만 근거가
   * 달려 있고, 무엇보다 지워지지 않는다.
   */
  const allDocs = useMemo(() => {
    const out: SourceDoc[] = [];
    for (const name of accountIds) {
      for (const [i, a] of (acts[name] ?? []).entries()) {
        out.push({
          docid: `${name}#${i}`,
          name: `${a.date} · ${a.kind} · ${a.title}`,
          date: a.date,
          text: `${a.title}\n${a.body}`,
        });
      }
    }
    return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  }, [accountIds, acts]);

  const scopeN = SCOPES.find((s) => s.key === scope)?.n ?? 0;
  const mergeN = MERGES.find((m) => m.key === merge)?.n ?? 1;
  const picked = scopeN > 0 ? allDocs.slice(0, scopeN) : allDocs;

  /** 프롬프트에 넣을 이름. 여러 곳이면 이어 붙인다. */
  const accountLabel = picked_accounts.map((a) => a.child_account).join(" · ");

  /**
   * 이 회사들의 거래 — 어느 딜 이야기인지 같이 보여준다.
   *
   * 예전에는 `drafts.docs` 로 거꾸로 찾았는데 그 파일이 없어졌다.
   * 지금은 회사의 `tpid` 로 좁힌다. tpid 는 그룹 번호라 계열사 거래가 함께
   * 나오지만, 여기서는 "참고로 보여주는" 자리이므로 그 정도면 된다.
   */
  const relatedDeals = useMemo(() => {
    if (!picked_accounts.length) return [];
    const tps = new Set(picked_accounts.map((a) => String(a.tpid)));
    return (deals.data ?? []).filter((d) => tps.has(String(d.tpid ?? "")));
  }, [picked_accounts, deals.data]);

  /** 회사를 고르면 그 문서의 Account Activities 를 읽어 둔다. */
  async function pickAccounts(ids: string[]) {
    setAccountIds(ids);
    setRows(null);
    setMerged(null);
    setError(null);

    const need = ids.filter((n) => !acts[n]);
    if (!need.length) return;
    const got: Record<string, ActivityItem[]> = {};
    await Promise.all(
      need.map(async (n) => {
        const row = accounts.find((a) => a.child_account === n);
        if (!row) return;
        try {
          const doc = await loadCompanyDoc(row.file);
          got[n] = doc.activity;
        } catch {
          // 한 곳이 실패해도 나머지로 계속 간다.
          got[n] = [];
        }
      })
    );
    setActs((prev) => ({ ...prev, ...got }));
  }

  async function run() {
    if (!accountLabel || !picked.length) return;
    setBusy(true);
    setRows(null);
    setMerged(null);
    setError(null);
    setDone(0);
    const t0 = performance.now();

    try {
      // 1) 자료를 모은다. 이미 회사 문서에서 읽어 둔 Activity 를 그대로 쓴다.
      //    예전에는 raw/ 원문을 한 건씩 SharePoint 에서 읽었는데, 원문은 처리 뒤
      //    지워지므로 더 이상 그 길이 없다.
      setPhase(t("자료 정리 중", "Organizing material"));
      setTotal(picked.length);
      const loaded: SourceDoc[] = picked.map((d) => ({
        ...d,
        text: normalizeSource(d.text),
      }));
      setDone(picked.length);

      if (!loaded.length) throw new Error(t("정리할 자료가 없습니다.", "No material to organize."));

      // 2) 묶음으로 나눠 Work IQ 에 넘긴다.
      const batches = batchDocs(loaded);
      // 환각 검사는 묶음이 아니라 **읽어온 자료 전체**와 견준다.
      // 묶음 단위로 견주면, 모델이 자기 묶음 안의 자료를 인용했는데도 경계 때문에
      // 못 찾는 일이 생긴다(실측에서 오탐 발생).
      const corpus = loaded.map((d) => d.text).join("\n");
      setPhase(t("고객 발언 찾는 중", "Finding customer quotes"));
      setTotal(batches.length);
      setDone(0);

      // 묶음들을 동시에 부른다. 각 호출이 20초쯤 걸리는데 순차로 하면 자료 22건에
      // 8분이 넘는다. 세션을 따로 쓰므로 서로 간섭하지 않는다.
      // 한꺼번에 다 던지면 서비스가 조일 수 있어 4개씩 나눠 보낸다.
      const out: Extracted[] = [];
      const WAVE = 4;
      for (let i = 0; i < batches.length; i += WAVE) {
        const wave = batches.slice(i, i + WAVE);
        const got = await Promise.all(
          wave.map((docs) =>
            extractBatch({ account: accountLabel, docs }).catch(() => null)
          )
        );
        for (const g of got) {
          if (!g) continue;
          for (const rec of g.records) {
            out.push({ rec, issues: validateVoc(rec, corpus) });
          }
        }
        setDone(Math.min(i + WAVE, batches.length));
        setRows([...out]);
      }

      if (!out.length) {
        toast.info(t("VOC 로 볼 만한 고객 발언이 없습니다.", "No customer quotes worth turning into VOC."));
        return;
      }

      // 3) 폼은 한 번 내므로 한 건(또는 주제별 몇 건)으로 종합한다.
      if (mergeN > 0) {
        setPhase(t("종합하는 중", "Consolidating"));
        setTotal(1);
        setDone(0);
        const recs = await consolidate({
          account: accountLabel,
          records: out.map((r) => r.rec),
          limit: mergeN,
        });
        setMerged(recs.map((rec) => ({ rec, issues: validateVoc(rec, corpus) })));
        setDone(1);
        toast.success(t(`발언 ${out.length}건을 VOC ${recs.length}건으로 종합했습니다.`, `Consolidated ${out.length} quotes into ${recs.length} VOC item${recs.length === 1 ? "" : "s"}.`));
      } else {
        toast.success(t(`고객 발언 ${out.length}건을 뽑았습니다.`, `Extracted ${out.length} customer quote${out.length === 1 ? "" : "s"}.`));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setElapsed(Math.round(performance.now() - t0));
      setPhase("");
      setBusy(false);
    }
  }

  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <div className="space-y-4">
      <PageSection
        title={t("VOC 초안 만들기", "Draft a VOC")}
        description={t("고객사를 고르면 그 회사와 오간 자료를 모두 읽고, 고객이 결국 무엇을 말하고 있는지 하나의 VOC 로 종합합니다. 여러 곳을 함께 고르면 계열사에 걸친 얘기가 한 건으로 묶입니다. 제출은 담당자가 직접 합니다.", "Pick an account to read everything exchanged with it and consolidate what the customer is really saying into one VOC. Pick several to combine talk across affiliates into one item. You submit it yourself.")}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]">
          <div>
            <div className="mb-1 text-sm font-medium">{t("고객사", "Account")}</div>
            <MultiPicker
              options={accountOptions}
              value={accountIds}
              onChange={pickAccounts}
              placeholder={t("고객사를 고르세요", "Choose accounts")}
              searchPlaceholder={t("회사 이름으로 검색", "Search by company name")}
              emptyText={t("그런 이름의 고객사가 없습니다.", "No account by that name.")}
              unit={t("곳", "accounts")}
              data-testid="voc-account"
            />
          </div>

          <div>
            <div className="mb-1 text-sm font-medium">{t("볼 자료", "Material")}</div>
            <NativeSelect
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                setRows(null);
                setMerged(null);
              }}
              disabled={!accountIds.length}
              data-testid="voc-scope"
            >
              {SCOPES.map((s) => (
                <NativeSelectOption key={s.key} value={s.key}>
                  {s.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>

          <div>
            <div className="mb-1 text-sm font-medium">{t("묶기", "Merge")}</div>
            <NativeSelect
              value={merge}
              onChange={(e) => {
                setMerge(e.target.value);
                setRows(null);
                setMerged(null);
              }}
              disabled={!accountIds.length}
              data-testid="voc-merge"
            >
              {MERGES.map((m) => (
                <NativeSelectOption key={m.key} value={m.key}>
                  {m.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </div>

        {accountIds.length > 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t(`고객사 ${accountIds.length}곳 · 자료 ${picked.length}건`, `${accountIds.length} account${accountIds.length === 1 ? "" : "s"} · ${picked.length} item${picked.length === 1 ? "" : "s"}`)}
            {picked.length > 0 && picked[picked.length - 1].date
              ? ` · ${picked[picked.length - 1].date} ~ ${picked[0].date ?? ""}`
              : ""}
          </p>
        )}

        {relatedDeals.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{t("걸린 거래", "Related deals")}</span>
            {relatedDeals.slice(0, 6).map((d) => (
              <Badge key={d.oppid} variant="outline">
                {d.opportunity ?? d.oppid}
              </Badge>
            ))}
            {relatedDeals.length > 6 && (
              <span className="text-muted-foreground">{t(`외 ${relatedDeals.length - 6}건`, `+${relatedDeals.length - 6} more`)}</span>
            )}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button onClick={run} disabled={!picked.length || busy} data-testid="voc-run">
            {busy ? <Spinner className="size-4" /> : <SparklesIcon className="size-4" />}
            {busy ? t("뽑는 중…", "Extracting…") : t("VOC 뽑기", "Extract VOC")}
          </Button>
          {!busy && picked.length > 0 && (
            <span className="text-sm text-muted-foreground">
              {t("1분 30초 ~ 2분 걸립니다", "Takes 1.5–2 minutes")}
            </span>
          )}
          {elapsed !== null && !busy && (
            <span className="text-sm text-muted-foreground">
              {t(`· 지난번 ${(elapsed / 1000).toFixed(0)}초`, `· last time ${(elapsed / 1000).toFixed(0)}s`)}
            </span>
          )}
        </div>

        {busy && (
          <div className="mt-3 space-y-1.5">
            <Progress value={pct} />
            <p className="text-sm text-muted-foreground">
              {phase} · {done}/{total} · {t("전체 1분 30초 ~ 2분 걸립니다. 창을 닫지 마세요.", "About 1.5–2 minutes total. Don’t close this window.")}
            </p>
          </div>
        )}

        {error && (
          <pre className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap rounded-md border border-destructive p-3 text-sm text-destructive">
            {error}
          </pre>
        )}
      </PageSection>

      {rows && rows.length === 0 && !busy && (
        <p className="text-sm text-muted-foreground">
          {t("이 자료들에서는 VOC 로 볼 만한 고객 발언을 찾지 못했습니다. 딜 진행 통보나 일정 조율만 담긴 자료일 수 있습니다.", "No customer quotes worth turning into VOC were found here. The material may only contain deal-progress notes or scheduling.")}
        </p>
      )}

      {merged?.map((row, i) => (
        <VocCard
          key={`m${i}`}
          index={i + 1}
          row={row}
          title={merged.length > 1 ? t(`종합 VOC ${i + 1}`, `Consolidated VOC ${i + 1}`) : t("종합 VOC", "Consolidated VOC")}
          mergedCount={rows?.length ?? 0}
        />
      ))}

      {rows && rows.length > 0 && (
        <details className="rounded-md border p-3" open={!merged}>
          <summary className="cursor-pointer text-sm font-medium">
            {merged ? t(`근거가 된 고객 발언 ${rows.length}건`, `${rows.length} source quote${rows.length === 1 ? "" : "s"}`) : t(`고객 발언 ${rows.length}건`, `${rows.length} customer quote${rows.length === 1 ? "" : "s"}`)}
          </summary>
          <div className="mt-3 space-y-3">
            {rows.map((row, i) => (
              <VocCard key={i} index={i + 1} row={row} compact />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function VocCard({
  index,
  row,
  title,
  mergedCount,
  compact = false,
}: {
  index: number;
  row: Extracted;
  title?: string;
  mergedCount?: number;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const { rec, issues } = row;
  const prefill = buildPrefillUrl(rec);

  async function copy() {
    await navigator.clipboard.writeText(toFormText(rec));
    setCopied(true);
    toast.success(t("폼 내용을 복사했습니다.", "Copied the form contents."));
    window.setTimeout(() => setCopied(false), 2000);
  }

  /** 채워진 폼을 새 탭에 연다. 로그인이 돼 있으면 한 번에 열린다. */
  function openForm() {
    if (!window.open(prefill.url, "_blank", "noopener,noreferrer")) {
      toast.error(t("팝업이 막혀 폼을 열지 못했습니다. 주소창의 팝업 차단을 풀어주세요.", "A popup blocker stopped the form from opening. Allow popups in the address bar."));
      return;
    }
    if (prefill.truncated) {
      // 잘린 Q1 을 손으로 다시 찾게 두지 않는다. 폼에서 Ctrl+V 한 번이면 된다.
      void navigator.clipboard.writeText(rec.q1_text).then(
        () => toast.info(t("Q1 이 길어 앞부분만 채웠습니다. 원문을 복사해 뒀으니 붙여 넣으세요.", "Q1 was long, so only the start was filled. The full text is copied — paste it in.")),
        () => {},
      );
    }
  }

  /**
   * 로그인만 먼저 끝낸다.
   *
   * 로그인이 안 된 브라우저에서 긴 주소를 열면 Entra 가 거부한다(voc-form.ts 주석).
   * 짧은 빈 폼으로 로그인을 마쳐 두면 그 다음부터 Q1 이 잘리지 않는다.
   */
  function loginFirst() {
    if (!openBlankForm()) {
      toast.error(t("팝업이 막혀 폼을 열지 못했습니다. 주소창의 팝업 차단을 풀어주세요.", "A popup blocker stopped the form from opening. Allow popups in the address bar."));
      return;
    }
    // 로그인을 마쳤다고 기억해 둔다. 그 뒤로는 긴 주소를 그대로 쓴다.
    markFormLoggedIn();
    toast.info(t("새 탭에서 로그인을 마친 뒤 [폼 채워서 열기] 를 다시 누르세요.", "Finish signing in on the new tab, then click [Open filled form] again."));
  }

  const cells: Array<[string, string]> = [
    [Q_LABEL.q1, rec.q1_text],
    [Q_LABEL.q2, rec.q2_account ?? "—"],
    [Q_LABEL.q3, rec.q3_journey_stage ?? "—"],
    [Q_LABEL.q4, (rec.q4_improve_area ?? []).join(" · ") || "—"],
    [Q_LABEL.q5, rec.q5_nature ?? "—"],
    [Q_LABEL.q6, rec.q6_priority ?? "—"],
    [Q_LABEL.q7, rec.q7_deal_impact ?? "—"],
    [Q_LABEL.q8, t("이슈 카탈로그가 계산합니다", "Calculated by the issue catalog")],
    [Q_LABEL.q9, rec.q9_next_action ?? "—"],
  ];

  return (
    <Card className={title ? "border-primary" : undefined}>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">{title ?? t(`발언 ${index}`, `Quote ${index}`)}</CardTitle>
          {mergedCount ? (
            <Badge variant="outline">{t(`발언 ${mergedCount}건을 묶음`, `Merged from ${mergedCount} quote${mergedCount === 1 ? "" : "s"}`)}</Badge>
          ) : null}
          {rec.sources.length > 1 && !title && (
            <Badge variant="outline">{t(`자료 ${rec.sources.length}건에서 반복`, `Repeated across ${rec.sources.length} items`)}</Badge>
          )}
          {issues.length > 0 && (
            <Badge variant="outline" className="border-destructive text-destructive">
              {t(`확인 필요 ${issues.length}`, `${issues.length} to check`)}
            </Badge>
          )}
        </div>
        {rec.speaker && <CardDescription>{t(`발언자 · ${rec.speaker}`, `Speaker · ${rec.speaker}`)}</CardDescription>}
      </CardHeader>

      <CardContent className="space-y-3">
        {issues.length > 0 && (
          <ul className="rounded-md border border-destructive p-3 text-sm text-destructive">
            {issues.map((it, i) => (
              <li key={i}>
                {it.field} — {it.message}
              </li>
            ))}
          </ul>
        )}

        <dl className="grid gap-2 text-sm">
          {(compact ? cells.slice(0, 1) : cells).map(([k, v]) => (
            <div key={k} className="grid gap-0.5 sm:grid-cols-[13rem_1fr] sm:gap-3">
              <dt className="font-medium text-muted-foreground">{k}</dt>
              <dd className="whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
        </dl>

        {rec.sources.length > 0 && (
          <div className="flex flex-wrap items-start gap-1.5 text-sm">
            <span className="text-muted-foreground">{t("근거", "Sources")}</span>
            {rec.sources.map((s, i) => (
              <Badge key={i} variant="secondary" className="font-normal">
                {s}
              </Badge>
            ))}
          </div>
        )}

        {!compact && (rec.q1_verbatim || rec.q1_origin) && (
          <>
            <Separator />
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                {t("Q1 원문 — 폼에는 제출하지 않습니다", "Q1 verbatim — not submitted to the form")}
              </summary>
              {rec.q1_origin && (
                <p className="mt-2 text-muted-foreground">{t(`출처 · ${rec.q1_origin}`, `Source · ${rec.q1_origin}`)}</p>
              )}
              {rec.q1_verbatim && (
                <blockquote className="mt-2 border-l-2 pl-3 whitespace-pre-wrap">
                  {rec.q1_verbatim}
                </blockquote>
              )}
            </details>
          </>
        )}

        {!compact && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={openForm} data-testid="voc-open-form">
                <ExternalLinkIcon className="size-4" />{t("폼 채워서 열기", "Open filled form")}
              </Button>
              <Button size="sm" variant="outline" onClick={copy}>
                {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                {t("폼 내용 복사", "Copy form contents")}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              <>
                폼에서 로그인 오류가 나면{" "}
                <button
                  type="button"
                  onClick={loginFirst}
                  className="underline underline-offset-2 hover:text-foreground"
                  data-testid="voc-login-first"
                >
                  로그인 먼저 하기
                </button>
                를 누른 뒤 다시 시도하세요. 브라우저당 한 번만 하면 됩니다.
              </>
            </p>
          </div>
        )}

        {!compact && prefill.truncated && (
          <p className="text-sm text-muted-foreground">
            <>
              Q1 이 길어 앞부분만 채워집니다 — 로그인 전에는 주소를 길게 못 보냅니다.{" "}
              <b>[로그인 먼저]</b> 를 한 번 하면 그 뒤로는 전부 채워집니다.
              지금은 열 때 원문을 복사해 드리니 붙여 넣으세요.
            </>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
