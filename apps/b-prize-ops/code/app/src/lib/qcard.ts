// 배분 질문 카드 (검수 화면). 판정·계산은 allocate.ts findQuestions, 여기는 화면용 문구·파일 읽기·배분안 행 교체
import type { AllocRow, PrizeEvent, Theater } from "../types";
import { FIXED_MODE, Q_KEYS, parseAllocQ, parseCsv, pickWeekFile, type AllocQ, type LockRow, type PlanRow, type QFind, type QKey, type RuleMap, type SalesRow, type SimEvent, type SimOutcome, type SimSite } from "./allocate";
import { rebalance, type RebalanceOpt } from "./rebalance";
import { parseCsvObjects } from "./upload/csv";
import { ymd } from "./upload/normalize";
import { SITE_URL, isSalesSummary, listSalesFiles, loadSpFile, type SalesFileInfo } from "../data/sp";
import sampleCsv from "../data/sales_sample.csv?raw";

export const Q_LABEL: Record<QKey, string> = {
  Q_FEW_SALES: "실적 있는 극장이 모자랄 때",
  Q_NEW_RANK: "신작 극장 순서 기준",
};

export const Q_HINT: Record<QKey, Record<string, string>> = {
  Q_FEW_SALES: { 운영계획으로: "다음 주 운영계획 비율로 상영 극장을 골라요", 실적대로: "실적 있는 상영 극장만 써요" },
  Q_NEW_RANK: { 좌석x비율: "좌석 수와 상영 비율을 함께 봐요", 비율: "상영 비율만 봐요" },
};

export function qTitle(k: QKey, base?: SimOutcome | null) {
  if (k === "Q_FEW_SALES") return base?.ok ? `다음 주 상영 극장 중 실적 있는 곳이 ${base.salesShowing}곳뿐이에요 (필요 ${base.nSales}곳)` : "실적 있는 상영 극장이 모자라요";
  return "신작이라 다음 주 운영계획으로 극장을 골랐어요. 순서 기준을 고를까요?";
}

export const Q_EXPLAIN: Record<QKey, string> = {
  Q_FEW_SALES: "경품은 다음 주 상영 극장에만 보내요. 그중 지난주 실적이 있는 곳만으로는 필요한 극장 수를 다 채우지 못해요.",
  Q_NEW_RANK: "지난주 실적이 없어서 다음 주 상영 계획을 보고 극장 순서를 정했어요.",
};

const isQKey = (k: string): k is QKey => (Q_KEYS as readonly string[]).includes(k);

/** 카드로 물어볼 항목 중 아직 답하지 않은 것 */
export const pendingKeys = (aq: AllocQ | null): QKey[] => (aq ? Q_KEYS.filter((k) => aq.ask.includes(k) && aq.answered[k] == null) : []);
export const autoKeys = (aq: AllocQ | null): QKey[] => (aq ? aq.auto.filter(isQKey).filter((k, i, a) => a.indexOf(k) === i) : []);
/** 현황판 배지: 배분안 검수 단계에서 확인할 질문 수 */
export const pendingCount = (e: PrizeEvent) => (e.status === "배분안검수" ? pendingKeys(parseAllocQ(e.allocQuestions)).length : 0);

// AllocQuestions 의 파일 경로: webUrl(http…), 서버 기준(/sites/…), 사이트 기준(/SalesData/…)
export function qFileUrl(path: string) {
  const p = path.trim();
  if (/^https?:\/\//i.test(p)) return p;
  if (/^\/(sites|teams)\//i.test(p)) return new URL(SITE_URL).origin + p;
  return `${SITE_URL}/${p.replace(/^\/+/, "")}`;
}

export interface QFiles { sales: SalesRow[]; plan: PlanRow[] | null }
const fileCache = new Map<string, Promise<QFiles>>();
let mockFiles: QFiles | null = null;

/** 배분 때 쓴 실적·운영계획 파일을 읽음 (같은 파일은 한 번만). 목업은 예시 실적, 운영계획 없음 */
export function loadQFiles(sales: string, plan: string, live: boolean): Promise<QFiles> {
  if (!live) return Promise.resolve((mockFiles ??= { sales: parseCsv(sampleCsv), plan: null }));
  if (!sales.trim()) return Promise.reject(new Error("배분에 쓴 실적 파일 기록이 없어요"));
  const key = `${sales}|${plan}`;
  let p = fileCache.get(key);
  if (!p) {
    const text = (path: string, what: string) =>
      loadSpFile(qFileUrl(path)).then((b) => new TextDecoder("utf-8").decode(b), (err) => { throw new Error(`${what} 파일을 읽지 못했어요 (${(err as Error)?.message ?? err})`); });
    p = Promise.all([text(sales, "실적").then(parseCsv), plan.trim() ? text(plan, "운영계획").then(parseCsvObjects) : Promise.resolve(null)])
      .then(([s, pl]) => ({ sales: s, plan: pl }));
    p.catch(() => fileCache.delete(key));
    fileCache.set(key, p);
  }
  return p;
}

/** 배분 기록(AllocQuestions)에 파일이 없을 때: 이벤트 시작일 주차로 실적·운영계획 파일 경로를 고름 (스킬 pick_files.py 와 같음) */
export async function pickQFiles(start: string): Promise<{ sales: string; plan: string; warnings: string[] }> {
  const { files } = await listSalesFiles();
  const csv = files.filter((f) => /\.csv$/i.test(f.name) && !/\/원본\//.test(f.path)).map((f) => ({ ...f, modified: f.modifiedIso }));
  const isPlan = (f: SalesFileInfo) => f.dataType === "상영스케줄" || (!f.dataType && /^screen_plan_/i.test(f.name));
  const s = pickWeekFile(csv.filter(isSalesSummary), "실적", start);
  const p = pickWeekFile(csv.filter(isPlan), "운영계획", start);
  return { sales: s.file?.path ?? "", plan: p.file?.path ?? "", warnings: [s.warning, p.warning].filter((w): w is string => !!w) };
}

export const simEventOf = (e: PrizeEvent): SimEvent => ({
  movie: e.fields.MovieTitle || e.title, type: e.type, qty: e.qty ?? (Number(e.fields.Quantity) || 0), format: e.format, today: ymd(new Date()),
});

/** 배분 화면(AllocPane)과 같은 수량 맞춤 옵션. 규칙은 건의 부서 규칙 */
export function rebalanceOpt(type: string, rm: RuleMap, theaters: Theater[]): RebalanceOpt {
  // 고정 수량(IMC 표) 건은 극장 최소·최대 없이 표 비율로만 맞춤
  if (String(rm.ALLOC_MODE ?? "").trim() === FIXED_MODE) return { unit: 1, firstGetsRest: true, bounds: () => ({ lo: 0, hi: null }) };
  const byName = new Map(theaters.map((t) => [t.name, t]));
  const rMin = Number(rm[`MIN_QTY_${type}`]) || 0;
  const pol = rm.MIN_QTY_POLICY;
  return {
    unit: Number(rm.ALLOC_UNIT) || 1,
    firstGetsRest: rm.REMAINDER_POLICY !== "미배분",
    bounds: (r) => {
      const m = byName.get(r.name);
      const [tMin, hi] = m ? (type === "단독개봉" ? [m.minEx, m.maxEx] : [m.min, m.max]) : [null, null];
      return { lo: pol === "극장우선" ? tMin ?? rMin : pol === "규칙우선" ? rMin : Math.max(tMin ?? 0, rMin), hi };
    },
  };
}

/** 배분 스킬이 만든 AI안 행 (사전 합의·고정 수량·직접 추가가 아님) */
export const isAiRow = (r: AllocRow) => !r.added && !r.locked && r.origin !== "사전합의" && (r.origin ?? "AI") === "AI";

/** [다시 배분] 때 그대로 둘 행 (사전 합의·직접 추가·고정 수량 등 AI안이 아닌 행, 뺀 행 제외) → simulate extra.locks */
export const locksOf = (rows: AllocRow[], excluded: Set<number>): LockRow[] =>
  rows.flatMap((r, i) => (excluded.has(i) || isAiRow(r) ? [] : [{ code: r.code, name: r.name, qty: r.qty, origin: r.origin }]));

/** AI안 행을 실무자가 고쳤는지: 뺐거나, 수량이 AI안과 다르고 사전 합의 등에 맞춘 자동 조정 값과도 다름 */
export function hasManualEdits(rows: AllocRow[], excluded: Set<number>, target: number, opt: RebalanceOpt) {
  const auto = rebalance(rows, excluded, target, opt);
  return rows.some((r, i) => isAiRow(r) && (excluded.has(i) || (r.ai != null && r.qty !== r.ai && r.qty !== auto[i].qty)));
}

/**
 * AI안 행만 새 결과 극장으로 바꾸고 사전 합의·고정 수량·직접 추가 행은 그대로 둠.
 * 같은 극장(코드 또는 이름)의 기존 AI안 행은 ID 를 이어 써서 수량만 바뀌게 하고, 남는 기존 행은 삭제됨.
 * 끝으로 메일 수량에 맞춰 다시 나누고, 나눈 값을 새 AI안 수량(DraftQty)으로 둠
 */
export function replaceAi(rows: AllocRow[], excluded: Set<number>, sites: SimSite[], theaters: Theater[], target: number, opt: RebalanceOpt) {
  const kept: AllocRow[] = [];
  const keptOff: boolean[] = [];
  const old: AllocRow[] = [];
  rows.forEach((r, i) => {
    if (isAiRow(r)) old.push(r);
    else { kept.push(r); keptOff.push(excluded.has(i)); }
  });
  const nameByCode = new Map(theaters.map((t) => [t.code, t.name]));
  const taken = (s: SimSite, name: string) => kept.some((r) => (s.code && r.code === s.code) || r.name === name);
  const used = new Set<number>();
  const reuse = (s: SimSite, name: string) => {
    const hit = old.find((r) => r.id != null && !used.has(r.id) && s.code && r.code === s.code) ?? old.find((r) => r.id != null && !used.has(r.id) && r.name === name);
    if (hit?.id != null) used.add(hit.id);
    return hit?.id;
  };
  const fresh: AllocRow[] = [...sites]
    .sort((a, b) => a.rank - b.rank)
    .flatMap((s) => {
      const name = nameByCode.get(s.code) ?? s.name;
      if (taken(s, name)) return [];
      return [{ id: reuse(s, name), name, code: s.code, team: s.team, ai: s.qty, qty: s.qty, rank: s.rank, reason: s.why ?? s.reason.join(" · "), origin: "AI", locked: false }];
    });
  const all = [...fresh, ...kept];
  const ex = new Set(keptOff.flatMap((off, j) => (off ? [fresh.length + j] : [])));
  const settled = rebalance(all, ex, target, opt).map((r, i) => (i < fresh.length ? { ...r, ai: r.qty } : r));
  return { rows: settled, excluded: ex };
}

/** 카드에서 고른 뒤의 AllocQuestions. 바꿨으면 다시 판정한 결과로 새로 생긴 질문을 더함 (이미 있던 질문은 지우지 않음) */
export function nextAq(aq: AllocQ, key: QKey, value: string, switched: boolean, qf?: QFind | null): AllocQ {
  const choices = switched ? { ...aq.choices, [key]: value } : aq.choices;
  const answered = { ...aq.answered, [key]: value };
  const ask = [...aq.ask];
  const ok = !!qf?.base.ok;
  if (ok) for (const it of qf!.ask) if (!ask.includes(it.key)) ask.push(it.key);
  const auto = (ok ? qf!.auto.map((it) => it.key) : aq.auto).filter((k) => !ask.includes(k));
  return { ...aq, choices, answered, ask, auto };
}

/** 극장 이름 최대 5곳, 넘으면 "외 N곳" */
export const fmtNames = (list: string[]) => (list.length > 5 ? `${list.slice(0, 5).join(", ")} 외 ${list.length - 5}곳` : list.join(", "));
