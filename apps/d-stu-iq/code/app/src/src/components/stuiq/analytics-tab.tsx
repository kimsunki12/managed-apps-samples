/*
 * VOC 탭 — 기간을 골라 제품별 요구를 뽑고, 본사 목록에 올린다.
 *
 * 화면은 셋으로 나뉜다.
 *   ① 뽑기      기간과 회사를 고르고 돌린다
 *   ② 대시보드  무엇이 몇 건 뽑혔나 — 제품별 · 회사별 · 올림 여부
 *   ③ 목록      한 줄에 한 건. 누르면 옆에서 세부 창이 열린다
 *
 * 사람이 하는 일은 셋이다.
 *   ① 문장 다듬기        기계가 뽑은 세 칸을 세부 창에서 고친다
 *   ② Priority · Eng Status 고르기   조직 사정과 본사 진행 상태라 기계가 모른다
 *   ③ 올리기 누르기      번역은 그때 자동으로 된다
 *
 * 화면은 끝까지 한국어다. 영어로 바뀌는 것은 목록에 넣는 순간뿐이다.
 *
 * 대시보드는 **이번에 뽑은 것만** 센다. Escalation List 에 이미 쌓인 것은
 * 읽지 않는다 — 그건 본사 대시보드가 따로 보여 준다.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  BuildingIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  SendIcon,
  SparklesIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfidentialNotice } from "@/components/stuiq/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { DatePicker } from "@/components/date-picker";
import { MultiPicker } from "@/components/multi-picker";
import { PageSection } from "@/components/page-section";
import { cn } from "@/lib/utils";
import { loadCompanyIndex, type CompanyIndexRow } from "@/lib/wiki";
import { runAnalytics, MAX_COMPANIES, type RunProgress } from "@/lib/analytics";
import {
  AREA1,
  AREA2_KNOWN,
  ENG_STATUS,
  ESC_URL,
  PRIORITY,
  areaOf,
  customerField,
  fitsArea,
  postEscalation,
  type Area1,
  type EngStatus,
  type EscItem,
  type Priority,
} from "@/lib/escalation";
import { t } from "@/lib/demo";

/** 오늘부터 며칠 전. 기본은 한 달. */
function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function today(): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 자주 쓰는 기간. 한 달이 기본이다 — 위키의 Current Status 도 한 달 기준이다. */
const RANGES = [
  { label: t("1주", "1w"), days: 7 },
  { label: t("2주", "2w"), days: 14 },
  { label: t("1개월", "1mo"), days: 30 },
  { label: t("3개월", "3mo"), days: 90 },
] as const;

/**
 * S500 — Strategic 500. 본사가 전략 고객으로 지정한 계정이다.
 *
 * 사전(`abs_account_meta.py`)에는 S500 이라는 칸이 따로 없고 **세그먼트 하나로
 * 가려진다.** 한국 몫은 대형 그룹 다섯 곳(GroupA~GroupE)이고 계열사까지
 * 합쳐 282곳이다 (2026-10-06 사전 4,094행 전수 확인).
 *
 * ⚠ **색인의 세그먼트 값은 표기가 한결같지 않다.** 실측하면 이렇다.
 *
 *     Strategic - Commercial   34곳   사전에서 온 것
 *     Strategic Commercial     20곳   사전에 없는 회사 — 하이픈이 빠져 있다
 *
 * 사전에 없는 이름(「GroupA주식회사」 같은 한글 표기)은 agent 가 적은
 * 것이라 하이픈이 빠진다. 글자 그대로 견주면 스무 곳이 통째로 빠지므로
 * **영숫자만 남겨 견준다.**
 */
const S500_SEGMENT = "strategiccommercial";

/** 세그먼트 표기를 고른다. 하이픈 · 공백 · 대소문자를 지운다. */
function segKey(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * 제품별로 묶는다.
 *
 * 차례는 대분류 → 건수다. `Others` 는 목록에 없는 제품이 모이는 곳이라
 * 늘 맨 밑으로 보낸다 — 위쪽은 정본에 있는 제품이 차지해야 한다.
 *
 * 표와 내려받기가 **같은 차례**를 써야 한다. 화면에서 본 7번이 엑셀에서도
 * 7번이어야 사람이 둘을 나란히 놓고 볼 수 있다.
 */
function groupItems(items: EscItem[]): Array<[string, EscItem[]]> {
  const m = new Map<string, EscItem[]>();
  for (const it of items) {
    const k = `${it.area1} › ${it.area2}`;
    (m.get(k) ?? m.set(k, []).get(k)!).push(it);
  }
  const rank = (a: string) => {
    const i = (AREA1 as readonly string[]).indexOf(a);
    return a === "Others" || i < 0 ? 99 : i;
  };
  return [...m].sort((x, y) => {
    const ax = x[1][0].area1;
    const ay = y[1][0].area1;
    return rank(ax) - rank(ay) || y[1].length - x[1].length || x[0].localeCompare(y[0]);
  });
}

/**
 * 지금 고를 수 있는가.
 *
 * 이미 올렸거나 Feature Request 가 비었으면 못 고른다.
 * **길이는 더 이상 보지 않는다** — 2026-10-06 에 목록의 Feature Request 열이
 * 「여러 줄」로 바뀌어 255자 한도가 사라졌다(escalation.ts 의 주석 참고).
 * 그전에는 이 한 줄 때문에 164건 중 61건이 「전부 고르기」에서 빠졌다.
 */
function canPick(x: EscItem): boolean {
  return !x.postedId && Boolean(x.featureRequest.trim());
}

/**
 * 엑셀로 내려받기.
 *
 * ⚠ **BOM 을 반드시 앞에 붙인다.** 없으면 엑셀이 cp949 로 읽어 한글이 전부
 * 깨진다 — 받는 사람은 파일이 망가진 줄 안다.
 *
 * 줄바꿈이 든 칸(Issue · Why critical)이 있으므로 따옴표로 감싸고, 안의
 * 따옴표는 두 번 적어 빠져나간다(RFC 4180).
 */
function toCsv(rows: string[][]): string {
  const cell = (s: string) => `"${(s ?? "").replace(/"/g, '""')}"`;
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

function saveCsv(name: string, text: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8;" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // 바로 지우면 사파리에서 받다 만다. 한 박자 뒤에 거둔다.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stamp(): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export function AnalyticsTab() {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<RunProgress | null>(null);
  const [items, setItems] = useState<EscItem[] | null>(null);
  const [seen, setSeen] = useState<{ companies: string[]; activities: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  /** 볼 회사. 기간이 바뀌면 다시 제안하되, 사람이 손댄 뒤에는 그대로 둔다. */
  const [companies, setCompanies] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);

  /** 좁혀 뽑을 대분류. 비면 전부 본다. */
  const [areas, setAreas] = useState<string[]>([]);
  /** 좁혀 뽑을 제품. 비면 전부 본다. */
  const [products, setProducts] = useState<string[]>([]);

  /** 고를 수 있는 제품. 대분류를 좁히면 그 밑만 보인다. */
  const productOptions = useMemo(
    () =>
      AREA1.filter((a) => !areas.length || areas.includes(a)).flatMap((a) =>
        AREA2_KNOWN[a].map((p) => ({ value: p, label: p, hint: a })),
      ),
    [areas],
  );

  /** 표에 무엇을 보일지. 뽑은 뒤에 거르는 것이라 다시 안 돌려도 된다. */
  const [seeArea1, setSeeArea1] = useState<string>("");
  const [seeArea2, setSeeArea2] = useState<string>("");
  /** 고객사로 거르기. 비면 전부 본다. 한 건에 여러 곳이 걸리면 하나만 맞아도 보인다. */
  const [seeCompanies, setSeeCompanies] = useState<string[]>([]);
  /** S500 만 보기. 전략 고객 것부터 추리고 싶을 때 쓴다. */
  const [seeS500, setSeeS500] = useState(false);
  /**
   * 올리다 실패한 것만 보기.
   *
   * 백 몇 건 가운데 실패한 몇 건을 눈으로 찾는 것이 가장 고된 일이다.
   * 이것을 켜면 표가 그 몇 건만 남는다.
   */
  const [seeFailedOnly, setSeeFailedOnly] = useState(false);

  /** 세부 창에 띄운 건. null 이면 닫힌 것이다. */
  const [openId, setOpenId] = useState<string | null>(null);
  const open = items?.find((x) => x.id === openId) ?? null;

  /** 한꺼번에 올리려고 고른 것. */
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  /**
   * 올리다 실패한 것.
   *
   * `id` 를 함께 담는다 — 이름만 적어 두면 사람이 그 줄을 눈으로 찾아
   * 다시 체크해야 한다. 열 몇 건이면 그게 제일 고된 일이다.
   */
  const [failed, setFailed] = useState<{ id: string; name: string; why: string }[]>([]);

  const index = useQuery<CompanyIndexRow[]>({
    queryKey: ["wiki-index"],
    queryFn: loadCompanyIndex,
    staleTime: 5 * 60 * 1000,
  });

  const rows = useMemo(
    () =>
      [...(index.data ?? [])].sort((a, b) =>
        (b.latest || b.updated || "").localeCompare(a.latest || a.updated || ""),
      ),
    [index.data],
  );

  /**
   * S500 인 회사 이름들.
   *
   * 세그먼트는 회사 하나하나에 붙어 있으므로 계열사 단위로 정확히 갈린다.
   * `tpid` 로 가르면 안 된다 — 그룹 번호라 계열사가 전부 같다.
   */
  const s500 = useMemo(
    () =>
      new Set(
        rows.filter((r) => segKey(r.segment) === S500_SEGMENT).map((r) => r.child_account),
      ),
    [rows],
  );

  /**
   * 고를 수 있는 회사.
   *
   * S500 이면 꼬리말에 적는다. 꼬리말도 검색 대상이라 **「S500」이라고 쳐서
   * 추려 낸 다음 「보이는 N곳 고르기」** 를 누르면 전략 고객만 한 번에 골라진다.
   */
  const options = useMemo(
    () =>
      rows.map((r) => {
        const when = (r.latest || r.updated || "").slice(0, 10) || t("기록 없음", "No record");
        return {
          value: r.child_account,
          label: r.child_account,
          hint: s500.has(r.child_account) ? `S500 · ${when}` : when,
        };
      }),
    [rows, s500],
  );

  /**
   * 기간이 바뀌면 회사를 다시 제안한다.
   *
   * 사람이 한 번이라도 손댔으면 건드리지 않는다 — 애써 고른 것을 기간 하나
   * 바꿨다고 날려 버리면 곤란하다. 다시 제안받고 싶으면 단추를 누르면 된다.
   */
  useEffect(() => {
    if (touched || !rows.length) return;
    setCompanies(
      rows
        .filter((r) => (r.latest || r.updated || "").slice(0, 10) >= from)
        .slice(0, MAX_COMPANIES)
        .map((r) => r.child_account),
    );
  }, [rows, from, touched]);

  function suggestAgain() {
    setTouched(false);
    setCompanies(
      rows
        .filter((r) => (r.latest || r.updated || "").slice(0, 10) >= from)
        .slice(0, MAX_COMPANIES)
        .map((r) => r.child_account),
    );
  }

  /**
   * 자료가 한 줄이라도 있는 곳.
   *
   * 빈 문서까지 넣으면 읽을 것이 없는데도 묶음만 늘어 느려진다. 기간은 보지
   * 않는다 — 기간 거르기는 `runAnalytics` 가 문서를 읽으면서 다시 한다.
   */
  const withMaterial = useMemo(
    () => rows.filter((r) => (r.activity ?? 0) > 0).map((r) => r.child_account),
    [rows],
  );

  /** 그중 S500 만. 전략 고객부터 보고 싶을 때 한 번에 고른다. */
  const s500WithMaterial = useMemo(
    () => withMaterial.filter((c) => s500.has(c)),
    [withMaterial, s500],
  );

  const pct = step && step.total ? Math.round((step.done / step.total) * 100) : 0;
  const bad = from > to;

  async function run() {
    if (bad || !companies.length) return;
    setBusy(true);
    setItems(null);
    setSeen(null);
    setError(null);
    setOpenId(null); // 옛 결과의 세부 창이 남아 있으면 안 된다
    setChosen(new Set());
    setFailed([]);
    setSeeArea1("");
    setSeeArea2("");
    setSeeCompanies([]);
    setSeeS500(false);
    setSeeFailedOnly(false);
    try {
      const r = await runAnalytics({
        from,
        to,
        companies,
        areas,
        products,
        onStep: setStep,
      });
      setItems(r.items);
      setSeen({ companies: r.companies, activities: r.activities });
      if (!r.items.length) {
        toast.info(
          r.activities
            ? t("올릴 만한 요구를 찾지 못했습니다.", "No requests worth escalating were found.")
            : t("고른 회사에 이 기간 자료가 없습니다.", "No material for the selected companies in this range."),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setStep(null);
    }
  }

  /**
   * 이 건이 S500 에 걸리나. 한 건에 여러 회사가 묶이므로 **하나라도** 걸리면 참이다.
   */
  const isS500 = useMemo(
    () => (x: EscItem) => x.companies.some((c) => s500.has(c)),
    [s500],
  );

  /** 실패한 것의 id. 표·거르개 여러 곳에서 쓴다. */
  const failedIds = useMemo(() => new Set(failed.map((f) => f.id)), [failed]);

  /** 표에 실제로 보일 것. 거르기를 지나온 것들이다. */
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (x) =>
          (!seeArea1 || x.area1 === seeArea1) &&
          (!seeArea2 || x.area2 === seeArea2) &&
          (!seeCompanies.length ||
            x.companies.some((c) => seeCompanies.includes(c))) &&
          (!seeS500 || isS500(x)) &&
          (!seeFailedOnly || failedIds.has(x.id)),
      ),
    [items, seeArea1, seeArea2, seeCompanies, seeS500, isS500, seeFailedOnly, failedIds],
  );

  /** 결과에 실제로 나온 회사만 고르게 한다. 없는 이름을 늘어놓으면 찾기만 어렵다. */
  const companyOptions = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of items ?? [])
      for (const c of x.companies) n.set(c, (n.get(c) ?? 0) + 1);
    return [...n]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([c, k]) => ({
        value: c,
        label: c,
        hint: s500.has(c)
          ? t(`S500 · ${k}건`, `S500 · ${k}`)
          : t(`${k}건`, `${k}`),
      }));
  }, [items, s500]);

  /** 거르기가 하나라도 걸려 있나. 「지우기」를 보일지 정한다. */
  const filtered =
    Boolean(seeArea1) ||
    Boolean(seeArea2) ||
    seeCompanies.length > 0 ||
    seeS500 ||
    seeFailedOnly;

  /**
   * 표에서 몇 번째인가.
   *
   * 표·엑셀·실패 목록이 **같은 번호**를 써야 셋을 나란히 놓고 볼 수 있다.
   * 거르기가 걸리면 번호도 다시 매겨진다 — 화면에 7번이라 적혀 있는데
   * 엑셀에 없으면 사람이 헤맨다.
   */
  const numOf = useMemo(() => {
    const m = new Map<string, number>();
    let n = 0;
    for (const [, list] of groupItems(shown)) for (const it of list) m.set(it.id, ++n);
    return m;
  }, [shown]);

  function clearFilters() {
    setSeeArea1("");
    setSeeArea2("");
    setSeeCompanies([]);
    setSeeS500(false);
    setSeeFailedOnly(false);
  }

  /** 지금 화면에서 고를 수 있는 것. 「전부 고르기」가 몇 건인지 보여 주는 데 쓴다. */
  const pickable = useMemo(() => shown.filter(canPick), [shown]);
  const allOn = pickable.length > 0 && pickable.every((x) => chosen.has(x.id));

  /** 묶음을 한꺼번에 접거나 편다. 표가 길 때 쓴다. */
  const [foldAll, setFoldAll] = useState(0);

  function patch(id: string, change: Partial<EscItem>) {
    setItems((prev) =>
      prev ? prev.map((x) => (x.id === id ? { ...x, ...change } : x)) : prev,
    );
  }

  function toggle(id: string) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    // 걸러서 보이는 것만 다룬다. 안 보이는 것을 몰래 고르면 안 된다.
    setChosen((prev) =>
      pickable.every((x) => prev.has(x.id))
        ? new Set()
        : new Set(pickable.map((x) => x.id)),
    );
  }

  /**
   * 실패한 것만 다시 고른다.
   *
   * 스무 건 올려 세 건이 실패했을 때, 그 셋을 눈으로 찾아 다시 체크하는 것이
   * 제일 고된 일이다. 이미 올라간 것은 빼고 고른다 — 두 번 올리면 안 된다.
   *
   * 고르기만 하면 백 몇 건 사이에 묻히므로 **표도 그 몇 건만 남긴다.**
   */
  function pickFailed() {
    const again = failed
      .map((f) => (items ?? []).find((x) => x.id === f.id))
      .filter((x): x is EscItem => Boolean(x) && canPick(x!));
    if (!again.length) {
      toast.info(t("다시 올릴 수 있는 것이 없습니다.", "Nothing left to retry."));
      return;
    }
    setChosen(new Set(again.map((x) => x.id)));
    // 다른 거르개에 가려 안 보이면 골라 놓고도 못 찾는다. 실패만 보이게 맞춘다.
    setSeeArea1("");
    setSeeArea2("");
    setSeeCompanies([]);
    setSeeS500(false);
    setSeeFailedOnly(true);
    toast.success(
      t(`실패한 ${again.length}건만 남겼습니다.`, `Showing the ${again.length} failed item(s).`),
    );
  }

  /**
   * 보이는 것을 그대로 엑셀로 내려받는다.
   *
   * **거른 뒤의 것만** 담는다 — 화면에서 S500 만 보고 있다면 받은 파일도
   * S500 만이어야 한다. 번호도 표와 같다.
   *
   * **실패 까닭을 함께 적는다.** 받아 보는 사람이 가장 먼저 묻는 것이
   * "왜 이건 안 올라갔나"이기 때문이다. 「실패한 N건만」을 켜고 받으면
   * 그대로 보고가 된다.
   */
  function exportCsv() {
    if (!shown.length) return;
    const why = new Map(failed.map((f) => [f.id, f.why]));
    const head = [
      "#",
      "Product Area 1",
      "Product Area 2",
      "Feature Request",
      t("글자수", "Chars"),
      "Issue",
      "Why critical",
      "Impacted Customers",
      "S500",
      "Priority",
      "Latest Eng Status",
      t("상태", "Status"),
      t("실패 까닭", "Failure reason"),
      t("근거", "Evidence"),
    ];
    const body: string[][] = [];
    for (const [, list] of groupItems(shown)) {
      for (const it of list) {
        body.push([
          String(numOf.get(it.id) ?? ""),
          it.area1,
          it.area2,
          it.featureRequest,
          String(it.featureRequest.trim().length),
          it.issue,
          it.whyCritical,
          it.companies.join(", "),
          isS500(it) ? "S500" : "",
          it.priority ?? "",
          it.engStatus ?? "",
          it.postedId
            ? t("올림", "Posted")
            : failedIds.has(it.id)
              ? t("실패", "Failed")
              : t("안 올림", "Not posted"),
          why.get(it.id) ?? "",
          it.evidence.map((e) => `${e.company} · ${e.date} · ${e.title}`).join("\n"),
        ]);
      }
    }
    saveCsv(`STU_IQ_escalation_${stamp()}.csv`, toCsv([head, ...body]));
    toast.success(t(`${body.length}건을 받았습니다.`, `Exported ${body.length} item(s).`));
  }

  /**
   * 고른 것을 차례로 올린다.
   *
   * 한꺼번에 보내지 않고 하나씩 기다린다. 올릴 때마다 번역을 부르는데
   * 여럿을 동시에 던지면 막히고, 무엇이 실패했는지도 가려지지 않는다.
   *
   * 하나가 실패해도 멈추지 않는다 — 스무 건 중 하나 때문에 나머지를
   * 못 올리면 사람이 처음부터 다시 해야 한다. 실패한 것만 모아 뒤에 보인다.
   */
  async function sendChosen() {
    const list = (items ?? []).filter((x) => chosen.has(x.id) && !x.postedId);
    if (!list.length) return;

    setBulk({ done: 0, total: list.length });
    setFailed([]);
    const bad: { id: string; name: string; why: string }[] = [];

    for (const [i, it] of list.entries()) {
      setSendingId(it.id);
      try {
        const r = await postEscalation(it);
        if (r.ok) patch(it.id, { postedId: r.id ?? t("올림", "Posted") });
        else bad.push({ id: it.id, name: it.area2, why: r.detail });
      } catch (e) {
        bad.push({
          id: it.id,
          name: it.area2,
          why: e instanceof Error ? e.message : String(e),
        });
      }
      setBulk({ done: i + 1, total: list.length });
    }

    setSendingId(null);
    setBulk(null);
    setFailed(bad);
    setChosen(new Set());

    const ok = list.length - bad.length;
    if (!bad.length) toast.success(t(`${ok}건 올렸습니다.`, `Posted ${ok} item${ok === 1 ? "" : "s"}.`));
    else if (ok) toast.warning(t(`${ok}건 올리고 ${bad.length}건 실패했습니다.`, `Posted ${ok}, ${bad.length} failed.`));
    else toast.error(t("모두 올리지 못했습니다.", "Nothing could be posted."));
  }

  return (
    <div className="space-y-4">
      <ConfidentialNotice />
      <PageSection
        title={t("제품별 요구 모으기", "Group requests by product")}
        description={t("고른 회사들의 문서를 함께 보고, 여러 곳에서 나온 같은 요구를 Product Area 2(제품) 단위로 모아 Escalation List 에 올립니다.", "Read the selected companies’ pages together, group the same request from multiple accounts by Product Area 2 (product), and post to the Escalation List.")}
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <div className="mb-1 text-sm font-medium">{t("시작", "Start")}</div>
            <DatePicker
              value={from}
              max={to}
              onChange={setFrom}
              data-testid="an-from"
            />
          </div>
          <div>
            <div className="mb-1 text-sm font-medium">{t("끝", "End")}</div>
            <DatePicker
              value={to}
              min={from}
              max={today()}
              onChange={setTo}
              data-testid="an-to"
            />
          </div>
          <Button
            onClick={run}
            disabled={busy || bad || !companies.length}
            data-testid="an-run"
          >
            {busy ? <Spinner className="size-4" /> : <SparklesIcon className="size-4" />}
            {busy ? t("뽑는 중…", "Extracting…") : t("뽑기", "Extract")}
          </Button>
        </div>

        {/* 자주 쓰는 기간은 눌러서 바로 맞춘다. 손으로 고르는 것보다 빠르다. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm text-muted-foreground">{t("빠른 선택", "Quick pick")}</span>
          {RANGES.map((r) => {
            const on = from === daysAgo(r.days) && to === today();
            return (
              <Button
                key={r.label}
                size="sm"
                variant={on ? "secondary" : "ghost"}
                disabled={busy}
                onClick={() => {
                  setFrom(daysAgo(r.days));
                  setTo(today());
                }}
              >
                {r.label}
              </Button>
            );
          })}
        </div>

        {/*
          제품 좁히기. 비워 두면 전부 본다.
          「Copilot Studio 얘기만 모아 봐」처럼 파고들 때 쓴다.
          제품을 회사보다 위에 둔다 -- 무엇을 볼지부터 정하는 순서다.
        */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-baseline gap-2">
              <span className="text-sm font-medium">Product Area 1</span>
              <span className="text-xs text-muted-foreground">
                {areas.length ? t(`${areas.length}가지만`, `${areas.length} only`) : t("비우면 전부", "empty = all")}
              </span>
            </div>
            <MultiPicker
              options={AREA1.map((a) => ({
                value: a,
                label: a,
                hint: AREA2_KNOWN[a].length
                  ? t(`제품 ${AREA2_KNOWN[a].length}가지`, `${AREA2_KNOWN[a].length} products`)
                  : t("목록 없음", "No list"),
              }))}
              value={areas}
              onChange={(next) => {
                setAreas(next);
                // 대분류를 좁히면 그 밑이 아닌 제품은 떨어뜨린다.
                setProducts((prev) =>
                  next.length
                    ? prev.filter((p) => {
                        const home = areaOf(p);
                        return home !== null && next.includes(home);
                      })
                    : prev,
                );
              }}
              placeholder={t("전부 (대분류를 고르면 그 밑만 뽑습니다)", "All (pick a category to narrow to it)")}
              searchPlaceholder={t("대분류 이름으로 검색", "Search by category name")}
              emptyText={t("그런 대분류가 없습니다.", "No such category.")}
              unit={t("가지", "types")}
              disabled={busy}
              data-testid="an-areas"
            />
          </div>

          <div>
            <div className="mb-1 flex items-baseline gap-2">
              <span className="text-sm font-medium">Product Area 2</span>
              <span className="text-xs text-muted-foreground">
                {products.length ? t(`${products.length}가지만`, `${products.length} only`) : t("비우면 전부", "empty = all")}
              </span>
            </div>
            <MultiPicker
              options={productOptions}
              value={products}
              onChange={setProducts}
              placeholder={t("전부 (제품을 고르면 그것만 뽑습니다)", "All (pick products to limit to them)")}
              searchPlaceholder={t("제품 이름으로 검색", "Search by product name")}
              emptyText={t("그런 제품이 없습니다.", "No such product.")}
              unit={t("가지", "types")}
              disabled={busy}
              data-testid="an-products"
            />
          </div>
        </div>

        {/*
          회사 고르기. 기간에 맞춰 제안하되 사람이 마지막으로 정한다.
          기계가 고른 것을 그대로 밀면, 정작 봐야 할 곳이 자료 날짜 하나 때문에
          빠지는 일이 생긴다.
        */}
        <div>
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-medium">{t("볼 회사", "Companies to read")}</span>
              <span className="text-xs text-muted-foreground">
                {t(`${companies.length}곳`, `${companies.length} accounts`)}
                {touched ? t(" · 직접 고름", " · chosen by you") : t(" · 자동 제안", " · auto-suggested")}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {/*
                자주 쓰는 묶음을 한 번에 고른다. 목록 안의 「모두 고르기」로도
                되지만, 자료가 있는 곳만·S500 만은 눌러서 바로 되는 편이 낫다.
              */}
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={busy || !withMaterial.length}
                onClick={() => {
                  setCompanies(withMaterial);
                  setTouched(true);
                }}
                data-testid="an-pick-active"
              >
                {t(`자료 있는 곳 ${withMaterial.length}곳`, `${withMaterial.length} with material`)}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={busy || !s500WithMaterial.length}
                onClick={() => {
                  setCompanies(s500WithMaterial);
                  setTouched(true);
                }}
                data-testid="an-pick-s500"
              >
                {t(`S500 ${s500WithMaterial.length}곳`, `S500 (${s500WithMaterial.length})`)}
              </Button>
              {touched && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={busy}
                  onClick={suggestAgain}
                >
                  {t("다시 제안받기", "Suggest again")}
                </Button>
              )}
            </div>
          </div>
          <MultiPicker
            options={options}
            value={companies}
            onChange={(next) => {
              setCompanies(next);
              setTouched(true);
            }}
            placeholder={t("회사를 고르세요", "Choose companies")}
            searchPlaceholder={t("회사 이름으로 검색", "Search by company name")}
            emptyText={t("그런 이름의 회사가 없습니다.", "No company by that name.")}
            unit={t("곳", "accounts")}
            disabled={busy}
            data-testid="an-companies"
          />
        </div>

        <p className="text-sm text-muted-foreground">
          {bad ? (
            <span className="text-destructive">{t("시작이 끝보다 뒤입니다.", "Start is after end.")}</span>
          ) : !companies.length ? (
            <span className="text-destructive">{t("회사를 한 곳 이상 고르세요.", "Choose at least one company.")}</span>
          ) : (
            <>
              자료가 최근인 {MAX_COMPANIES}곳을 먼저 제안합니다. 더하거나 빼도 됩니다
              {companies.length > MAX_COMPANIES && (
                <span className="text-amber-500">
                  {" "}
                  · {companies.length}곳이면 오래 걸리고 모델이 앞쪽만 볼 수 있습니다
                </span>
              )}
              {" · "}2~4분 걸립니다
            </>
          )}
        </p>

        {busy && step && (
          <div className="space-y-1.5">
            <Progress value={pct} />
            <p className="text-sm text-muted-foreground">
              {step.phase} · {step.done}/{step.total} · {t("창을 닫지 마세요.", "Don’t close this window.")}
            </p>
          </div>
        )}

        {error && (
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md border border-destructive p-3 text-sm text-destructive">
            {error}
          </pre>
        )}

        {seen && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">
              <BuildingIcon className="mr-1 inline size-3.5" />
              {t(`자료가 있던 ${seen.companies.length}곳 · ${seen.activities}건`, `${seen.companies.length} accounts had material · ${seen.activities} items`)}
            </span>
            {seen.companies.slice(0, 8).map((c) => (
              <Badge key={c} variant="outline">
                {c}
              </Badge>
            ))}
            {seen.companies.length > 8 && (
              <span className="text-muted-foreground">
                {t(`외 ${seen.companies.length - 8}곳`, `+${seen.companies.length - 8} more`)}
              </span>
            )}
          </div>
        )}
      </PageSection>

      {items && items.length === 0 && !busy && (
        <p className="text-sm text-muted-foreground">
          {t("이 기간에서는 본사에 올릴 만한 요구를 찾지 못했습니다. 일정 조율이나 딜 진행 통보만 기록된 기간일 수 있습니다.", "No requests worth escalating in this range. It may be a period with only scheduling or deal-progress notes.")}
        </p>
      )}

      {items && items.length > 0 && (
        <>
          <Summary items={items} picked={seen?.companies.length ?? companies.length} />

          {/*
            표에 무엇을 보일지 거른다. 뽑은 뒤에 거르는 것이라 다시 안 돌려도 된다.
            뽑을 때 좁히는 「볼 제품」과 다르다 — 저건 모델에게 주는 말이고
            이건 이미 나온 것을 감추는 것이다.
          */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">{t("보기", "View")}</span>
            <NativeSelect
              value={seeArea1}
              className="w-44"
              onChange={(e) => {
                setSeeArea1(e.target.value);
                setSeeArea2("");
              }}
              data-testid="an-filter1"
            >
              <NativeSelectOption value="">{t("Product Area 1 전부", "All Product Area 1")}</NativeSelectOption>
              {[...new Set(items.map((x) => x.area1))]
                .sort((a, b) => (a === "Others" ? 1 : b === "Others" ? -1 : 0))
                .map((a) => (
                  <NativeSelectOption key={a} value={a}>
                    {a}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            <NativeSelect
              value={seeArea2}
              className="w-56"
              onChange={(e) => setSeeArea2(e.target.value)}
              data-testid="an-filter2"
            >
              <NativeSelectOption value="">{t("Product Area 2 전부", "All Product Area 2")}</NativeSelectOption>
              {[
                ...new Set(
                  items
                    .filter((x) => !seeArea1 || x.area1 === seeArea1)
                    .map((x) => x.area2),
                ),
              ]
                .sort()
                .map((p) => (
                  <NativeSelectOption key={p} value={p}>
                    {p}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            <div className="w-64">
              <MultiPicker
                options={companyOptions}
                value={seeCompanies}
                onChange={setSeeCompanies}
                placeholder={t("고객사 전부", "All customers")}
                searchPlaceholder={t("회사 이름으로 검색", "Search by company name")}
                emptyText={t("이번 결과에 그런 회사가 없습니다.", "No such company in this result.")}
                unit={t("곳", "accounts")}
                data-testid="an-filter-company"
              />
            </div>

            {/*
              S500 만 보기. 전략 고객 것부터 추려 보고 싶다는 요청에서 나왔다.
              세그먼트가 사전에 이미 있으므로 따로 받아 올 것이 없다.
            */}
            <label className="flex cursor-pointer items-center gap-1.5 text-sm">
              <Checkbox
                checked={seeS500}
                onCheckedChange={(v) => setSeeS500(v === true)}
                data-testid="an-filter-s500"
              />
              <span>{t("S500 만", "S500 only")}</span>
              <span className="text-xs text-muted-foreground">
                {t("전략 고객", "Strategic")}
              </span>
            </label>

            {/*
              실패한 것만 보기. 백 몇 건 사이에서 실패한 몇 건을 눈으로 찾는 일을
              없앤다. 실패가 있을 때만 내놓는다 — 평소에는 빈 거르개일 뿐이다.
            */}
            {failed.length > 0 && (
              <label className="flex cursor-pointer items-center gap-1.5 text-sm">
                <Checkbox
                  checked={seeFailedOnly}
                  onCheckedChange={(v) => setSeeFailedOnly(v === true)}
                  data-testid="an-filter-failed"
                />
                <span className="text-destructive">
                  {t(`실패한 ${failed.length}건만`, `Failed ${failed.length} only`)}
                </span>
              </label>
            )}

            <span className="text-sm text-muted-foreground">
              {t(`${shown.length}건`, `${shown.length} items`)}
              {shown.length !== items.length && t(` / 전부 ${items.length}건`, ` / ${items.length} total`)}
            </span>
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={clearFilters}
              >
                {t("거르기 지우기", "Clear filter")}
              </Button>
            )}
            <span className="flex-1" />
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setFoldAll((n) => n + 1)}
            >
              {t("모두 접기", "Collapse all")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setFoldAll((n) => n - 1)}
            >
              {t("모두 펴기", "Expand all")}
            </Button>
          </div>

          {/* 고른 것을 한꺼번에 올린다. 하나씩 눌러 올리는 것도 세부 창에 남아 있다. */}
          <div className="flex flex-wrap items-center gap-2">
            {/*
              전부 고르기.
              머리글 체크박스가 이미 같은 일을 하지만 **작아서 못 찾는다** —
              실제로 「전체 선택이 있으면 좋겠다」는 말을 들었다. 글자로 내놓고
              몇 건이 걸리는지도 같이 보인다.
            */}
            <Button
              variant="outline"
              onClick={toggleAll}
              disabled={!pickable.length || bulk !== null}
              data-testid="an-select-all"
            >
              <CheckIcon className="size-4" />
              {allOn
                ? t("고른 것 풀기", "Clear selection")
                : t(`보이는 ${pickable.length}건 전부 고르기`, `Select all ${pickable.length} shown`)}
            </Button>

            <Button
              onClick={sendChosen}
              disabled={!chosen.size || bulk !== null}
              data-testid="an-post-many"
            >
              {bulk ? <Spinner className="size-4" /> : <SendIcon className="size-4" />}
              {bulk
                ? t(`올리는 중… ${bulk.done}/${bulk.total}`, `Posting… ${bulk.done}/${bulk.total}`)
                : chosen.size
                  ? t(`고른 ${chosen.size}건 올리기`, `Post ${chosen.size} selected`)
                  : t("올릴 것을 고르세요", "Select items to post")}
            </Button>

            {/*
              엑셀로 받기. 올리기 전에 눈으로 훑어보려는 쓰임이다 —
              백 몇 건을 화면에서 다 읽기는 어렵다.
            */}
            <Button
              variant="outline"
              onClick={exportCsv}
              disabled={!shown.length || bulk !== null}
              data-testid="an-csv"
            >
              <DownloadIcon className="size-4" />
              {t(`엑셀로 받기 (${shown.length}건)`, `Export ${shown.length} to Excel`)}
            </Button>

            {chosen.size > 0 && bulk === null && (
              <span className="text-sm text-muted-foreground">
                {t("영어로 바꿔서 하나씩 올립니다 · 한 건에 몇 초 걸립니다", "Translated to English and posted one by one · a few seconds each")}
              </span>
            )}
            {bulk && (
              <span className="text-sm text-muted-foreground">
                {t("창을 닫지 마세요.", "Don’t close this window.")}
              </span>
            )}
          </div>

          {failed.length > 0 && (
            <div className="space-y-2 rounded-md border border-destructive p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-destructive">
                  {t(`${failed.length}건을 올리지 못했습니다`, `${failed.length} couldn’t be posted`)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={bulk !== null}
                  onClick={pickFailed}
                  data-testid="an-retry"
                >
                  {t(`실패한 ${failed.length}건만 보고 다시 고르기`, `Show & reselect the ${failed.length} failed`)}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t("엑셀로 받으면 까닭까지 들어갑니다", "Export to Excel includes the reasons")}
                </span>
              </div>

              {/*
                어느 건인지 바로 알아야 한다. 예전에는 제품 이름만 적었는데
                같은 제품이 둘이면 구분이 안 됐다. 번호와 Feature Request 앞머리를
                함께 적고, 누르면 그 건의 세부 창이 열린다.

                까닭은 첫 줄만 보이되 길면 펼 수 있게 둔다 — 전문을 늘 펴 두면
                상자가 길어져 정작 몇 건인지가 안 보인다.
              */}
              <ul className="space-y-1.5">
                {failed.map((f) => {
                  const it = (items ?? []).find((x) => x.id === f.id);
                  const lines = f.why.split("\n").filter((s) => s.trim());
                  const head = lines[0] ?? f.why;
                  const rest = lines.slice(1).join("\n");
                  return (
                    <li key={f.id} className="border-t pt-1.5 first:border-t-0 first:pt-0">
                      <button
                        type="button"
                        onClick={() => setOpenId(f.id)}
                        className="text-left font-medium hover:underline"
                      >
                        <span className="text-muted-foreground">
                          {numOf.get(f.id) ?? "–"}.
                        </span>{" "}
                        {f.name}
                        {it && (
                          <span className="ml-1 font-normal text-muted-foreground">
                            — {it.featureRequest.slice(0, 40)}
                            {it.featureRequest.length > 40 ? "…" : ""}
                          </span>
                        )}
                      </button>
                      <div className="text-muted-foreground">{head}</div>
                      {rest && (
                        <details className="text-muted-foreground">
                          <summary className="cursor-pointer text-xs">
                            {t("자세히", "Details")}
                          </summary>
                          <pre className="mt-1 whitespace-pre-wrap text-xs">{rest}</pre>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("거른 조건에 맞는 것이 없습니다.", "Nothing matches the filter.")}
            </p>
          ) : (
            <EscTable
              items={shown}
              numOf={numOf}
              onPick={(id) => setOpenId(id)}
              chosen={chosen}
              onToggle={toggle}
              onToggleAll={toggleAll}
              sending={sendingId}
              failed={failedIds}
              fold={foldAll}
            />
          )}
        </>
      )}

      {/*
        세부 창. 목록에서 한 줄을 누르면 열린다.
        고치기와 올리기가 전부 여기 있다 — 목록은 읽기만 한다.
      */}
      <Sheet
        open={openId !== null}
        onOpenChange={(o) => !o && setOpenId(null)}
      >
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto sm:max-w-2xl"
        >
          {open && (
            <>
              <SheetHeader>
                <SheetTitle className="text-base">
                  <span className="text-muted-foreground">{open.area1}</span>
                  <ChevronRightIcon className="mx-0.5 inline size-4 text-muted-foreground" />
                  {open.area2}
                </SheetTitle>
                <SheetDescription className="line-clamp-2">
                  {open.featureRequest}
                </SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6">
                <EscDetail
                  item={open}
                  onChange={(c) => patch(open.id, c)}
                />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

// ── 대시보드 ────────────────────────────────────────────────────────────

/**
 * 무엇이 몇 건 뽑혔나.
 *
 * 이번에 뽑은 것만 센다. 셈이 아니라 **어디를 먼저 볼지 고르는 데** 쓰는
 * 화면이라, 많이 나온 순으로 줄 세워 앞의 것만 보여 준다.
 */
function Summary({ items, picked }: { items: EscItem[]; picked: number }) {
  const posted = items.filter((x) => x.postedId).length;
  const ready = items.filter(canPick).length;

  /**
   * 제품별. area1 이 같아도 area2 가 다르면 다른 줄이다.
   * `Others` 는 표와 마찬가지로 맨 밑으로 보낸다.
   */
  const byProduct = useMemo(() => {
    const m = new Map<string, { n: number; area1: string }>();
    for (const it of items) {
      const k = `${it.area1} › ${it.area2}`;
      const cur = m.get(k);
      if (cur) cur.n += 1;
      else m.set(k, { n: 1, area1: it.area1 });
    }
    return [...m]
      .sort((x, y) => {
        const rank = (a: string) => (a === "Others" ? 99 : 0);
        return rank(x[1].area1) - rank(y[1].area1) || y[1].n - x[1].n;
      })
      .map(([k, v]) => [k, v.n] as [string, number]);
  }, [items]);

  /** 회사별. 한 건이 여러 회사에 걸리므로 합이 총건수를 넘는다. */
  const byCompany = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) {
      for (const c of it.companies) m.set(c, (m.get(c) ?? 0) + 1);
    }
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [items]);

  return (
    <div className="space-y-3" data-testid="an-summary">
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label={t("뽑힌 요구", "Requests")} value={items.length} hint={t("제품 단위로 모은 것", "Grouped by product")} />
        <Stat
          label={t("제품", "Products")}
          value={byProduct.length}
          hint={t("Product Area 2 종류", "Product Area 2 types")}
        />
        {/*
          고른 회사가 아니라 **요구가 나온** 회사다. 고른 10곳 중 8곳에서만
          나올 수 있다. 그 차이를 안 적으면 숫자가 왜 다른지 헤맨다.
        */}
        <Stat
          label={t("요구가 나온 곳", "Accounts with requests")}
          value={byCompany.length}
          hint={
            picked > byCompany.length
              ? t(`고른 ${picked}곳 중 · ${picked - byCompany.length}곳은 없음`, `of ${picked} selected · ${picked - byCompany.length} had none`)
              : t(`고른 ${picked}곳 전부`, `all ${picked} selected`)
          }
        />
        <Stat
          label={t("올림", "Posted")}
          value={posted}
          hint={
            posted === items.length
              ? t("다 올렸습니다", "All posted")
              : t(`아직 ${items.length - posted}건 · 올릴 수 있는 것 ${ready}건`, `${items.length - posted} left · ${ready} ready to post`)
          }
          tone={posted === items.length ? "good" : undefined}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Breakdown
          title={t("제품별", "By product")}
          rows={byProduct}
          note={t("한 건이 한 제품에 붙습니다", "Each item maps to one product")}
        />
        <Breakdown
          title={t("고객사별", "By account")}
          rows={byCompany}
          note={t("한 건이 여러 곳에 걸려 합이 총건수를 넘습니다", "One item can span accounts, so the sum exceeds the total")}
        />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number;
  hint: string;
  tone?: "good";
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-sm text-muted-foreground">{label}</div>
        <div
          className={cn(
            "text-3xl font-semibold tabular-nums",
            tone === "good" && "text-emerald-500",
          )}
        >
          {value}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>
      </CardContent>
    </Card>
  );
}

/**
 * 막대 하나에 한 줄. 여섯 줄까지만 보이고 나머지는 접는다 —
 * 회사가 스무 곳 넘어가면 화면이 목록보다 길어진다.
 */
function Breakdown({
  title,
  rows,
  note,
}: {
  title: string;
  rows: [string, number][];
  note: string;
}) {
  const [all, setAll] = useState(false);
  const top = rows[0]?.[1] ?? 1;
  const shown = all ? rows : rows.slice(0, 6);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">
          {title}{" "}
          <span className="font-normal text-muted-foreground">
            {t(`${rows.length}가지`, `${rows.length} types`)}
          </span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">{note}</p>
      </CardHeader>
      <CardContent className="space-y-1.5 pb-4">
        {shown.map(([name, n]) => (
          <div key={name} className="flex items-center gap-2 text-sm">
            <div className="w-40 shrink-0 truncate" title={name}>
              {name}
            </div>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${Math.max(6, (n / top) * 100)}%` }}
              />
            </div>
            <div className="w-8 shrink-0 text-right tabular-nums text-muted-foreground">
              {n}
            </div>
          </div>
        ))}
        {rows.length > 6 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setAll(!all)}
          >
            {all ? t("접기", "Collapse") : t(`나머지 ${rows.length - 6}가지 더 보기`, `Show ${rows.length - 6} more`)}
          </Button>
        )}
        {rows.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("없습니다.", "None.")}</p>
        )}
      </CardContent>
    </Card>
  );
}

// ── 목록 ────────────────────────────────────────────────────────────────

/**
 * 제품별로 묶은 표. 묶음마다 접을 수 있다.
 *
 * 열여섯 건이 한 줄씩 늘어서면 같은 제품 이야기가 흩어져 보인다.
 * Escalation List 도 제품 단위로 읽으므로 화면도 그렇게 맞춘다.
 */
function EscTable({
  items,
  numOf,
  onPick,
  chosen,
  onToggle,
  onToggleAll,
  sending,
  failed,
  fold,
}: {
  items: EscItem[];
  /** 몇 번째인지. 밖에서 받아 쓴다 — 엑셀·실패 목록과 번호가 같아야 한다. */
  numOf: Map<string, number>;
  onPick: (id: string) => void;
  chosen: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  /** 지금 올리는 중인 건. 그 줄에만 빙글이를 보인다. */
  sending: string | null;
  /** 올리다 실패한 것. 그 줄의 상태 칸에 「실패」라고 적는다. */
  failed: Set<string>;
  /** 밖에서 「모두 접기·펴기」를 누른 횟수. 늘면 접고 줄면 편다. */
  fold: number;
}) {
  /** 접힌 묶음. 기본은 다 펴 둔다. */
  const [shut, setShut] = useState<Set<string>>(new Set());

  /** 제품별로 묶는다. 차례는 내려받기와 같아야 하므로 같은 함수를 쓴다. */
  const groups = useMemo(() => groupItems(items), [items]);

  // 밖에서 누른 「모두 접기·펴기」를 따른다. 첫 그림에는 아무것도 안 한다.
  const [seen, setSeen] = useState(fold);
  useEffect(() => {
    if (fold === seen) return;
    setShut(fold > seen ? new Set(groups.map(([k]) => k)) : new Set());
    setSeen(fold);
  }, [fold, seen, groups]);

  const pickable = items.filter(canPick);
  const allOn = pickable.length > 0 && pickable.every((x) => chosen.has(x.id));

  return (
    <Card>
      <CardContent className="p-0">
        {/*
          table-fixed 로 둔다. 자동 너비면 Feature Request 한 줄이 길 때
          칸이 늘어나 오른쪽으로 잘려 나간다. 너비를 고정해야 두 줄로 접힌다.
        */}
        <Table className="table-fixed" data-testid="an-table">
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">
                <Checkbox
                  checked={allOn}
                  disabled={!pickable.length || sending !== null}
                  onCheckedChange={onToggleAll}
                  aria-label={t("전부 고르기", "Select all")}
                  data-testid="an-all"
                />
              </TableHead>
              <TableHead className="w-12">#</TableHead>
              <TableHead>Feature Request</TableHead>
              <TableHead className="w-52">Impacted Customers</TableHead>
              <TableHead className="w-24">Priority</TableHead>
              <TableHead className="w-24">{t("상태", "Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map(([name, list], gi) => {
              const off = shut.has(name);
              const mine = list.filter(canPick);
              const on = mine.length > 0 && mine.every((x) => chosen.has(x.id));
              const up = list.filter((x) => x.postedId).length;

              return (
                <Fragment key={name}>
                  {/*
                    묶음 머리. 눌러서 접는다.
                    자료 줄과 확실히 갈라 보이게 배경·굵은 선·큰 글씨를 준다 --
                    옅게 두면 그냥 한 줄로 보여 접을 수 있는지 모른다.
                  */}
                  <TableRow
                    className={cn(
                      "cursor-pointer border-b-0 bg-accent/60 hover:bg-accent",
                      gi > 0 && "border-t-2 border-t-border",
                    )}
                    onClick={() =>
                      setShut((prev) => {
                        const next = new Set(prev);
                        if (next.has(name)) next.delete(name);
                        else next.add(name);
                        return next;
                      })
                    }
                    data-testid="an-group"
                  >
                    <TableCell
                      className="py-2.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        checked={on}
                        disabled={!mine.length || sending !== null}
                        onCheckedChange={() => mine.forEach((x) => onToggle(x.id))}
                        aria-label={t(`${name} 전부 고르기`, `Select all ${name}`)}
                      />
                    </TableCell>
                    <TableCell className="py-2.5" colSpan={5}>
                      <div className="flex items-center gap-2">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded border bg-background">
                          <ChevronDownIcon
                            className={cn(
                              "size-3.5 transition-transform",
                              off && "-rotate-90",
                            )}
                          />
                        </span>
                        <span className="text-[15px] font-semibold">{name}</span>
                        <Badge variant="secondary" className="font-normal">
                          {t(`${list.length}건`, `${list.length} items`)}
                        </Badge>
                        {up > 0 && (
                          <Badge className="gap-1 font-normal">
                            <CheckIcon className="size-3" /> {t(`${up}건 올림`, `${up} posted`)}
                          </Badge>
                        )}
                        {off && (
                          <span className="text-xs text-muted-foreground">
                            {t("접힘 · 누르면 펴집니다", "Collapsed · click to expand")}
                          </span>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>

                  {!off &&
                    list.map((it) => (
                      <TableRow
                        key={it.id}
                        className="cursor-pointer"
                        onClick={() => onPick(it.id)}
                        data-testid="an-row"
                      >
                        {/* 체크 칸을 누를 때는 세부 창이 열리면 안 된다. */}
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={chosen.has(it.id)}
                            disabled={!canPick(it) || sending !== null}
                            onCheckedChange={() => onToggle(it.id)}
                            aria-label={t(`${it.area2} 고르기`, `Select ${it.area2}`)}
                            data-testid="an-check"
                          />
                        </TableCell>
                        <TableCell className="text-muted-foreground tabular-nums">
                          {numOf.get(it.id)}
                        </TableCell>
                        <TableCell>
                          <div className="line-clamp-2 whitespace-normal">
                            {it.featureRequest}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {it.companies.slice(0, 2).map((c) => (
                              <Badge
                                key={c}
                                variant="outline"
                                className="font-normal"
                              >
                                {c}
                              </Badge>
                            ))}
                            {it.companies.length > 2 && (
                              <span className="text-xs text-muted-foreground">
                                {t(`외 ${it.companies.length - 2}`, `+${it.companies.length - 2}`)}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {it.priority ? (
                            <Badge variant="secondary">{it.priority}</Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t("안 고름", "Not set")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {sending === it.id ? (
                            <span className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Spinner className="size-3" /> {t("올리는 중", "Posting")}
                            </span>
                          ) : it.postedId ? (
                            <Badge className="gap-1">
                              <CheckIcon className="size-3" /> {t("올림", "Posted")}
                            </Badge>
                          ) : failed.has(it.id) ? (
                            <Badge variant="outline" className="border-destructive text-destructive">
                              {t("실패", "Failed")}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t("안 올림", "Not posted")}
                            </span>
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

// ── 한 건 ───────────────────────────────────────────────────────────────

function EscDetail({
  item,
  onChange,
}: {
  item: EscItem;
  onChange: (c: Partial<EscItem>) => void;
}) {
  const [sending, setSending] = useState(false);
  const [why, setWhy] = useState<string | null>(null);

  const ready = Boolean(item.featureRequest.trim());
  const posted = Boolean(item.postedId);

  /** 목록에 실제로 들어갈 고객사 표기. 네 곳 이상이면 Multiple 이다. */
  const asPosted = useMemo(() => customerField(item.companies), [item.companies]);

  async function send() {
    setSending(true);
    setWhy(null);
    try {
      const r = await postEscalation(item);
      if (!r.ok) {
        setWhy(r.detail);
        toast.error(t("올리지 못했습니다.", "Couldn’t post."));
        return;
      }
      onChange({ postedId: r.id ?? t("올림", "Posted") });
      toast.success(r.detail);
    } catch (e) {
      setWhy(e instanceof Error ? e.message : String(e));
      toast.error(t("올리지 못했습니다.", "Couldn’t post."));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      {/*
        목록의 열 이름을 그대로 쓴다. Area 1 이 대분류, Area 2 가 중분류다.
        기계가 고른 것이므로 사람이 바꿀 수 있어야 한다 -- 제품을 잘못
        짚으면 본사에서 엉뚱한 팀에 간다.
      */}
      <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label name="Product Area 1" hint={t("대분류", "Category")} />
            <NativeSelect
              value={item.area1}
              disabled={posted}
              onChange={(e) => onChange({ area1: e.target.value as Area1 })}
              data-testid="an-area1"
            >
              {AREA1.map((a) => (
                <NativeSelectOption key={a} value={a}>
                  {a}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div>
            <Label name="Product Area 2" hint={t("중분류 · 제품", "Subcategory · product")} />
            <Input
              value={item.area2}
              disabled={posted}
              list={`area2-${item.id}`}
              onChange={(e) => onChange({ area2: e.target.value })}
              data-testid="an-area2"
            />
            {/* 정본 목록을 후보로 준다. 목록에 없는 것도 적을 수 있다. */}
            <datalist id={`area2-${item.id}`}>
              {AREA2_KNOWN[item.area1].map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            {/*
              제품이 다른 대분류 밑에 있으면 알려 준다. 막지는 않는다 —
              목록이 글 칸이라 새 제품을 적을 수 있어야 한다.
            */}
            {item.area2.trim() !== "" &&
              !fitsArea(item.area1, item.area2) &&
              (() => {
                const home = areaOf(item.area2);
                return (
                  <p className="mt-1 text-xs text-amber-500">
                    {home
                      ? t(`${item.area2} 는 ${home} 밑입니다.`, `${item.area2} belongs under ${home}.`)
                      : t("정본 목록에 없는 제품입니다.", "Not in the canonical product list.")}
                  </p>
                );
              })()}
          </div>
        </div>

        <Separator />

        {/*
          글자 수 세기를 뗐다. 2026-10-06 에 목록의 이 열이 「여러 줄」로 바뀌어
          255자 한도가 없어졌기 때문이다. 세어 보여 주면 없는 한도를 지키려고
          사람이 공연히 글을 깎는다.
        */}
        <Field
          name="Feature Request"
          hint={t("무엇을 해 달라", "What’s being asked for")}
          value={item.featureRequest}
          rows={3}
          disabled={posted}
          onChange={(v) => onChange({ featureRequest: v })}
        />
        <Field
          name="Issue"
          hint={t("지금 무엇이 막혔나", "What’s blocked now")}
          value={item.issue}
          rows={2}
          disabled={posted}
          onChange={(v) => onChange({ issue: v })}
        />
        <Field
          name="Why critical"
          hint={t("왜 시급한가", "Why it’s urgent")}
          value={item.whyCritical}
          rows={4}
          disabled={posted}
          onChange={(v) => onChange({ whyCritical: v })}
        />

        <Separator />

        {/* 근거 -- 어느 회사 어느 날짜에서 나왔는지 반드시 보여 준다. */}
        <div className="space-y-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">Impacted Customers</span>
            <span className="text-xs text-muted-foreground">{t("고객사", "Accounts")}</span>
            {item.companies.map((c) => (
              <Badge key={c} variant="outline">
                {c}
              </Badge>
            ))}
            {item.companies.length >= 4 && (
              <span className="text-muted-foreground">{t(`→ 올릴 때는 ${asPosted}`, `→ posted as ${asPosted}`)}</span>
            )}
          </div>

          {item.evidence.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted-foreground">
                {t(`근거 ${item.evidence.length}건`, `${item.evidence.length} sources`)}
              </summary>
              <ul className="mt-1.5 space-y-0.5 text-muted-foreground">
                {item.evidence.map((e, k) => (
                  <li key={k}>
                    {e.company} · {e.date} · {e.title}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        <Separator />

        <div className="grid gap-3 sm:grid-cols-[160px_200px_1fr] sm:items-end">
          <div>
            <Label name="Priority" hint={t("우선순위 · 안 골라도 됩니다", "Priority · optional")} />
            <NativeSelect
              value={item.priority ?? ""}
              disabled={posted}
              onChange={(e) =>
                onChange({ priority: (e.target.value || null) as Priority | null })
              }
              data-testid="an-priority"
            >
              <NativeSelectOption value="">{t("고르세요", "Choose")}</NativeSelectOption>
              {PRIORITY.map((p) => (
                <NativeSelectOption key={p} value={p}>
                  {p}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>

          <div>
            <Label name="Latest Eng Status" hint={t("본사 진행 · 안 골라도 됩니다", "Eng progress · optional")} />
            <NativeSelect
              value={item.engStatus ?? ""}
              disabled={posted}
              onChange={(e) =>
                onChange({ engStatus: (e.target.value || null) as EngStatus | null })
              }
              data-testid="an-status"
            >
              <NativeSelectOption value="">{t("고르세요", "Choose")}</NativeSelectOption>
              {ENG_STATUS.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {s}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {posted ? (
              <Button variant="outline" asChild>
                <a href={ESC_URL} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon className="size-4" /> {t("목록에서 보기", "View in list")}
                </a>
              </Button>
            ) : (
              <Button onClick={send} disabled={!ready || sending} data-testid="an-post">
                {sending ? <Spinner className="size-4" /> : <SendIcon className="size-4" />}
                {sending ? t("올리는 중…", "Posting…") : t("목록에 올리기", "Post to list")}
              </Button>
            )}
            {!posted && !ready && (
              <span className="text-sm text-muted-foreground">
                {t("Feature Request 를 적으세요", "Write a Feature Request")}
              </span>
            )}
            {!posted && ready && !sending && (
              <span className="text-sm text-muted-foreground">
                {t("영어로 바꿔서 올립니다", "Posted in English")}
                {(!item.priority || !item.engStatus) && t(" · 안 고른 칸은 비워 둡니다", " · unset fields stay empty")}
              </span>
            )}
          </div>
        </div>

        {why && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-destructive p-3 text-sm text-destructive">
            {why}
          </pre>
        )}
    </div>
  );
}

/**
 * 칸 이름표.
 *
 * **목록의 열 이름을 그대로 앞에 둔다.** 사람이 올리고 나서 목록을 열어
 * 볼 때 같은 이름이 보여야 어디가 어디인지 안다. 한국어 설명은 옆에 작게
 * 붙인다 — 뜻을 몰라 헤매는 일도 막아야 하기 때문이다.
 */
function Label({ name, hint }: { name: string; hint: string }) {
  return (
    <div className="mb-1 flex items-baseline gap-2">
      <span className="text-sm font-medium">{name}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  );
}

function Field({
  name,
  hint,
  value,
  rows,
  disabled,
  onChange,
  limit,
}: {
  name: string;
  hint: string;
  value: string;
  rows: number;
  disabled?: boolean;
  onChange: (v: string) => void;
  /** 있으면 글자 수를 세어 보여 준다. 한 줄짜리 칸에만 준다. */
  limit?: number;
}) {
  const n = value.trim().length;
  // 영어로 옮기면 대개 길어진다. 한도에 붙어 있으면 올릴 때 터질 수 있으므로
  // 8할부터 미리 알린다.
  const over = limit !== undefined && n > limit;
  const near = limit !== undefined && !over && n > limit * 0.8;

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-medium">{name}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </div>
        {limit !== undefined && (
          <span
            className={cn(
              "text-xs tabular-nums",
              over
                ? "text-destructive"
                : near
                  ? "text-amber-500"
                  : "text-muted-foreground",
            )}
          >
            {n}/{limit}
            {over && t(" · 줄여 주세요", " · trim it")}
            {near && t(" · 영어로 바꾸면 늘어납니다", " · translating to English makes it longer")}
          </span>
        )}
      </div>
      <Textarea
        value={value}
        rows={rows}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={cn("resize-y", over && "border-destructive")}
      />
    </div>
  );
}
