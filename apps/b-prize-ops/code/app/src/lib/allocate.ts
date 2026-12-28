// fabrikam-allocation 스킬 allocate.py 와 같은 로직 (앱 [다시 배분]·질문 카드·규칙 화면 미리보기). 정책 값은 모두 rules 에서 읽는다.
// 두 엔진 결과 비교: scripts/engine-compare (같은 입력이면 같은 극장·수량·경고)
import type { Theater } from "../types";
import { addDays, diffDays, isoWeek, weekRange } from "./upload/normalize";

export type SalesRow = Record<string, string>;
// 운영계획 정리 CSV 한 행 (PLAN_HEAD 17열, Seats 열이 붙을 수 있음)
export type PlanRow = Record<string, string>;
export type RuleMap = Record<string, string | undefined>;

// ---------- 질문 카드 (결정 4~6) ----------
// 어느 선택지로 배분안을 만들지는 부서 규칙 값이 정한다. 아래는 선택지 이름(어휘)일 뿐 정책 기본값이 아니다.
export const Q_KEYS = ["Q_FEW_SALES", "Q_NEW_RANK"] as const;
export type QKey = (typeof Q_KEYS)[number];
export type Choices = Record<QKey, string>;
export const Q_OPTIONS: Record<QKey, readonly [string, string]> = {
  Q_FEW_SALES: ["운영계획으로", "실적대로"],
  Q_NEW_RANK: ["좌석x비율", "비율"],
};
// 애매할 때 물어볼 항목 (쉼표 구분). '없음' = 묻지 않고 규칙 값대로
export const Q_ASK_KEY = "Q_ASK";
export const Q_ASK_NONE = "없음";
// 없앤 질문 (경품은 상영 극장에만 가므로 '다음 주 미상영 극장도 실적대로' 선택지는 없음). 예전 Q_ASK 값에 남아 있어도 무시
const RETIRED_Q = new Set(["Q_PLAN_FILTER"]);

// ALLOC_MODE 값. 규칙 행이 없으면 규칙계산
export const CALC_MODE = "규칙계산";
export const FIXED_MODE = "고정수량";

export interface SimEvent {
  movie: string;
  type: string;
  qty: number;
  // IMC 특별관 포맷 (Events.SpecialFormat). 운영계획에서 같은 포맷 행을 먼저 씀
  format?: string;
  // 배분일 'YYYY-MM-DD'. 실적 마지막 날이 배분일 전날(D-1)보다 오래되면 경고
  today?: string;
}

// 기준정보 > IMC 고정 수량 (IMCFixedQty) 한 행
export interface FixedQtyRow { code: string; name?: string; format: string; qty: number; active?: boolean }
// 기준정보 > 특별관 보유 (TheaterFormats) 한 행
export interface HallRow { code: string; name?: string; format: string; active?: boolean }
// [다시 배분] 때 그대로 둘 행 (사전 합의·직접 추가·IMC 고정). 엔진은 이 극장을 빼고 '메일 수량 − 고정 합계'만 계산
export interface LockRow { code?: string; name: string; qty: number; origin?: string }
export interface SimExtra {
  // 없으면(null) 고정 수량 방식은 멈추고, 규칙 계산 방식은 특별관 보유 판단에 halls 만 씀
  fixed?: FixedQtyRow[] | null;
  halls?: HallRow[] | null;
  locks?: LockRow[];
  // 영화 별칭 (약칭·원제 등). 실적·운영계획 제목 맞출 때 같이 봄
  movieAliases?: string[];
}

const SALES_FIELDS: Record<string, string> = { 발매수량: "Tickets", 객석률: "Occupancy", 좌석수: "Seats" };
const metric = (label: string) => SALES_FIELDS[label.trim()] ?? label.trim();
const num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0);
// 스킬과 같은 순서로 더함 (부동소수 합 일치)
const sum = (v: number[]) => {
  let a = 0;
  for (const x of v) a += x;
  return a;
};
const more = (names: string[]) => `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` 외 ${names.length - 5}곳` : ""}`;

// ---------- Reason 숫자 형식 (스킬 allocate.py site_reason 과 같음) ----------
const commas = (s: string) => s.replace(/^(-?\d+)/, (i) => i.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
/** 정수, 천 단위 쉼표 (3,634) */
const fmtNum = (x: unknown) => commas(String(Math.floor(num(x) + 0.5)));
/** 소수 첫째 자리 (25.8, 1,234.5) */
const fmtDec1 = (x: unknown) => commas((Math.floor(num(x) * 10 + 0.5) / 10).toFixed(1));
/** 퍼센트 숫자. 소수 첫째 자리, .0 은 뺌 (18, 9.8) */
const fmtPct = (x: unknown) => fmtDec1(x).replace(/\.0$/, "");
/** 실적 Occupancy 단위. 앱 sales_summary 는 %(9.8), 예전 CSV 는 비율(0.098) → 파일 최댓값이 1 이하면 100배 */
const occupancyScale = (sales: SalesRow[]) => {
  let top = 0;
  for (const s of sales) top = Math.max(top, num(s.Occupancy));
  return top > 0 && top <= 1 ? 100 : 1;
};
/** EventSites.Reason 에 쓰는 최종 문구. PlanShare 는 이미 % 값(극장별 FinalValue 합 = 100) */
function siteReason(s: SimSite, mode: SimResult["mode"], occScale: number) {
  const m = s.metrics;
  let tail = "";
  if (mode === "운영계획") tail = `다음 주 상영 비율 ${fmtPct(m.PlanShare)}% / 점수 ${fmtDec1(m.Score)}`;
  else if (mode === "실적") {
    const bits: string[] = [];
    if ("Tickets" in m) bits.push(`발매 ${fmtNum(m.Tickets)}`);
    if ("Occupancy" in m) bits.push(`객석률 ${fmtPct(num(m.Occupancy) * occScale)}%`);
    tail = bits.join(" / ");
  }
  return [s.reason.join(" · "), tail].filter(Boolean).join(" · ");
}

export interface SimSite {
  code: string;
  name: string;
  team: string;
  // 실적 지표 + PlanShare(다음 주 편성 비율 %) + Score(운영계획 방식 점수, 실적 방식은 0). 고정 수량 방식은 Fixed(표 수량)·PlanShare
  metrics: Record<string, number>;
  minQty: number;
  maxQty: number | null;
  rank: number;
  qty: number;
  reason: string[];
  /** 고른 극장의 최종 Reason 문구 (reason + 수치). EventSites.Reason 에 그대로 씀 */
  why?: string;
  teamPick: boolean;
}

export interface SimResult {
  ok: true;
  totalTheaters: number;
  eligible: number;
  withSales: number;
  salesFound: boolean;
  pool: SimSite[];
  nRaw: number;
  n: number;
  sites: SimSite[];
  total: number;
  warnings: string[];
  rankKeys: string[];
  // 수량 배분 비례 기준 metrics 키 (운영계획 방식이면 Score, 고정 수량이면 Fixed)
  weightKey: string;
  // 실적 = 실적 순위로 고름, 운영계획 = 다음 주 운영계획(신작 방식)으로 고름, 고정수량 = IMC 고정 수량 표 그대로
  mode: "실적" | "운영계획" | "고정수량";
  // 이 결과를 만들 때 쓴 선택 (규칙 값 + override)
  choices: Choices;
  // 운영계획에 이 영화가 있는지. 규칙 계산 방식은 없으면(파일 없음 포함) 배분을 멈추고 극장 0곳
  planFound: boolean;
  // 운영계획에서 이 영화를 다음 주 상영하는 후보 극장 수
  planSites: number;
  // 다음 주 상영하면서 지난주 실적도 있는 극장 수, 실적 방식에 필요한 극장 수 (실적이 모자란지 판단)
  salesShowing: number;
  nSales: number;
  // 고정 행(locks) 수량 합, 이번에 나눈 수량(메일 수량 − locked), 나누지 못한 수량
  locked: number;
  target: number;
  unallocated: number;
}
export type SimOutcome = SimResult | { ok: false; error: string };

export interface QOption {
  value: string;
  result: SimOutcome;
  // 지금 배분안 대비 들어오는/빠지는 극장 이름
  added: string[];
  removed: string[];
}
export interface QItem {
  key: QKey;
  current: string;
  options: QOption[];
}
export interface QFind {
  base: SimOutcome;
  // 규칙 Q_ASK 에 있어 카드로 물어볼 항목
  ask: QItem[];
  // 선택에 따라 결과가 달라지지만 묻지 않고 규칙 값대로 처리한 항목
  auto: QItem[];
}

// Events.AllocQuestions 에 저장하는 값 (스킬 run_allocation.py 가 같은 모양으로 씀)
export interface AllocQ {
  v: 1;
  // 배분에 쓴 실적·운영계획 파일 (SharePoint webUrl 또는 사이트 기준 경로). 운영계획이 없으면 ""
  sales: string;
  plan: string;
  // 지금 배분안을 만든 선택
  choices: Choices;
  ask: QKey[];
  auto: QKey[];
  // 실무자가 카드에서 고른 값
  answered: Partial<Record<QKey, string>>;
}

function need(rules: RuleMap, key: string) {
  const v = rules[key];
  if (v == null || String(v).trim() === "") throw new Error(`규칙 '${key}' 값이 비어 있습니다`);
  return String(v);
}
const opt = (rules: RuleMap, key: string) => String(rules[key] ?? "").trim();
const list = (rules: RuleMap, key: string, strip = true) =>
  need(rules, key).split(",").map((p) => (strip ? p.trim() : p)).filter((p) => (strip ? p : p.length));

const theaterMin = (t: Theater, field: string) => {
  const v = ({ MinQty: t.min, MaxQuantity: t.max, MinQtyExclusive: t.minEx, MaxQtyExclusive: t.maxEx } as Record<string, number | null>)[field];
  return v ?? null;
};

// ---------- 포맷·제목·수량 도우미 (스킬과 같은 규칙) ----------
/** 'SX' → 'SCREENX', 대소문자·공백 무시 */
export function normFormat(s: unknown) {
  const v = String(s ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  return v === "SX" ? "SCREENX" : v;
}
/** 이벤트 포맷으로 볼 포맷 묶음. FORMAT_GROUPS=합침 이면 4DX·ULTRA 4DX 를 같이 봄 */
export function formatSet(format: string | undefined, rules: RuleMap): Set<string> {
  const f = normFormat(format);
  if (!f) return new Set();
  const out = new Set([f]);
  if (opt(rules, "FORMAT_GROUPS") === "합침" && (f === "4DX" || f === "ULTRA 4DX")) {
    out.add("4DX");
    out.add("ULTRA 4DX");
  }
  return out;
}

/** 제목 비교 키: 전각·대소문자·띄어쓰기·부제 구분자(:-·) 무시 */
export function movieKey(s: unknown): string {
  const t = String(s ?? "").normalize("NFKC").toLowerCase();
  return t.replace(/[^0-9a-z가-힣]/g, "") || t.trim();
}

export interface MovieMatch { key: string | null; name: string; warning?: string }
/** 파일 안 영화 제목 중 이벤트 영화 찾기: 같은 키 → 없으면 한쪽이 다른 쪽을 품는 제목이 하나일 때만 (경고) */
export function matchMovie(names: Iterable<unknown>, wanted: string[], label: string): MovieMatch {
  const keys = [...new Set(wanted.map(movieKey).filter(Boolean))];
  const byKey = new Map<string, string>();
  for (const n of [...new Set([...names].map((x) => String(x ?? "")))].sort()) {
    const k = movieKey(n);
    if (k && !byKey.has(k)) byKey.set(k, n);
  }
  for (const k of keys) if (byKey.has(k)) return { key: k, name: byKey.get(k)! };
  const cands = [...byKey.keys()].filter((k) => keys.some((w) => Math.min(k.length, w.length) >= 2 && (k.includes(w) || w.includes(k)))).sort();
  const shown = wanted[0] ?? "";
  if (cands.length === 1) {
    const name = byKey.get(cands[0])!;
    return { key: cands[0], name, warning: `제목 '${shown}' → ${label} '${name}'로 맞춤 (확인)` };
  }
  if (cands.length > 1) {
    const names = cands.slice(0, 3).map((k) => byKey.get(k)!).join(", ");
    return { key: null, name: "", warning: `${label}에 '${shown}'와 비슷한 제목 ${cands.length}개 (${names}${cands.length > 3 ? " 등" : ""}) → 못 맞춤 (영화명 확인)` };
  }
  return { key: null, name: "" };
}

/** 정수 수량을 비율대로 total 에 맞춤 (최대 나머지 방식, 합계 정확히 total). 나머지 같으면 큰 수량·앞 행 먼저 */
export function scaleToTotal(weights: number[], total: number): number[] {
  const n = weights.length;
  if (!n) return [];
  const t = Math.max(0, Math.trunc(total));
  let w = weights.map((x) => Math.max(0, Math.trunc(num(x))));
  let s = sum(w);
  if (!s) {
    w = w.map(() => 1);
    s = n;
  }
  const out = w.map((x) => Math.floor((x * t) / s));
  const rem = w.map((x, i) => x * t - out[i] * s);
  let left = t - sum(out);
  for (const i of w.map((_, i) => i).sort((a, b) => rem[b] - rem[a] || w[b] - w[a] || a - b)) {
    if (left <= 0) break;
    out[i]++;
    left--;
  }
  return out;
}

// 'YYYY-MM-DD' (있는 날짜만), 아니면 ""
const dateOf = (v: unknown) => {
  const s = String(v ?? "").trim().slice(0, 10).replace(/[./]/g, "-");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s ? s : "";
};
/** 실적 파일 마지막 날이 배분일 전날(D-1)보다 오래됐으면 경고 문구 */
export function staleSalesWarning(sales: SalesRow[], today?: string): string {
  const d = dateOf(today);
  if (!d) return "";
  let end = "";
  for (const s of sales) {
    const e = dateOf(s.PeriodEnd);
    if (e > end) end = e;
  }
  if (!end) return "";
  const d1 = addDays(d, -1);
  return end < d1 ? `실적 마지막 날 ${end} · 배분일 전날 ${d1}보다 ${diffDays(end, d1)}일 오래됨 (COS D-1 기준)` : "";
}

// ---------- 이벤트 주차로 파일 고르기 (스킬 scripts/pick_files.py 와 같음) ----------
export interface WeekFile { name: string; yearWeek?: string; modified?: string }
export interface WeekPick<T> { file: T | null; week: string; warning?: string }
const ymd8 = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
/** 파일 적용 주차. YearWeek 칸, 없으면 이름의 마지막 날짜 (운영계획은 기준일 다음 주) */
function fileWeek(f: WeekFile, kind: "운영계획" | "실적") {
  const yw = String(f.yearWeek ?? "").trim();
  if (/^\d{4}-W\d{2}$/.test(yw)) return yw;
  const all = String(f.name ?? "").match(/\d{8}/g);
  if (!all) return "";
  const d = ymd8(all[all.length - 1]);
  if (!dateOf(d)) return "";
  return isoWeek(kind === "운영계획" ? addDays(d, 7) : d);
}
/** 실적 파일 마지막 날. 이름 sales_summary_시작_끝.csv (같은 이름이 있으면 _2, _3 …), 없으면 YearWeek 의 일요일 */
function salesEnd(f: WeekFile) {
  const m = /(\d{8})_(\d{8})(?:_\d+)?\D*$/.exec(String(f.name ?? ""));
  if (m && dateOf(ymd8(m[2]))) return ymd8(m[2]);
  const w = fileWeek(f, "실적");
  return w ? weekRange(w)?.[1] ?? "" : "";
}
/** 시험용 실적 파일 (ticketsales_sample.csv 등). 앱에서 올린 실적이 하나도 없을 때만 씀 */
const isSample = (f: WeekFile) => /sample|test|샘플|테스트/i.test(`${f.name ?? ""} ${f.yearWeek ?? ""}`);
/**
 * 운영계획: 이벤트 시작일이 든 주차 파일 (같은 주 여러 개면 최근 수정). 없으면 그 전 주차 중 가장 최근 (경고)
 * 실적: 시작일 전날까지 끝나는 파일 중 마지막 날이 가장 늦은 것. 없으면 마지막 날이 가장 늦은 것 (경고).
 *       sample·test 파일은 빼고, 기간을 아는 파일이 없을 때만 최근 파일을 쓰고 그 파일 이름을 경고에 남김
 */
export function pickWeekFile<T extends WeekFile>(files: T[], kind: "운영계획" | "실적", start: string): WeekPick<T> {
  const byMod = (a: T, b: T) => desc(String(a.modified ?? ""), String(b.modified ?? ""));
  const want = isoWeek(start);
  if (kind === "운영계획") {
    const ws = files.map((f) => ({ f, w: fileWeek(f, kind) })).filter((x) => x.w);
    const same = ws.filter((x) => x.w === want).sort((a, b) => byMod(a.f, b.f));
    if (same.length) return { file: same[0].f, week: want };
    const before = ws.filter((x) => x.w < want).sort((a, b) => desc(a.w, b.w) || byMod(a.f, b.f));
    if (before.length) return { file: before[0].f, week: before[0].w, warning: `시작 주차 ${want} 운영계획 없음 → ${before[0].w} 운영계획 사용 (확인)` };
    return { file: null, week: "", warning: `시작 주차 ${want} 운영계획 없음` };
  }
  const d1 = addDays(start, -1);
  const real = files.filter((f) => !isSample(f));
  const es = real.map((f) => ({ f, e: salesEnd(f) })).filter((x) => x.e).sort((a, b) => desc(a.e, b.e) || byMod(a.f, b.f));
  const ok = es.filter((x) => x.e <= d1);
  if (ok.length) return { file: ok[0].f, week: isoWeek(ok[0].e) };
  if (es.length) return { file: es[0].f, week: isoWeek(es[0].e), warning: `시작일 전날 ${d1}까지 끝나는 실적 파일 없음 → ${es[0].e}까지 실적 사용 (확인)` };
  const rest = [...(real.length ? real : files)].sort(byMod);
  return rest.length
    ? { file: rest[0], week: "", warning: `앱에서 올린 실적이 없어 ${rest[0].name}으로 계산 · 기준정보에서 실적을 올려 주세요` }
    : { file: null, week: "", warning: "실적 파일 없음" };
}

export function readChoices(rules: RuleMap, override?: Partial<Choices>): Choices {
  const out = {} as Choices;
  for (const k of Q_KEYS) {
    const v = String(override?.[k] ?? need(rules, k)).trim();
    if (!Q_OPTIONS[k].includes(v)) throw new Error(`규칙 '${k}' 값 '${v}' 를 알 수 없습니다 (${Q_OPTIONS[k].join("/")})`);
    out[k] = v;
  }
  return out;
}

export function askKeys(rules: RuleMap): QKey[] {
  const v = need(rules, Q_ASK_KEY).trim();
  if (v === Q_ASK_NONE) return [];
  const keys = v.split(",").map((p) => p.trim()).filter((k) => k && !RETIRED_Q.has(k));
  for (const k of keys) if (!(Q_KEYS as readonly string[]).includes(k)) throw new Error(`규칙 '${Q_ASK_KEY}' 의 '${k}' 를 알 수 없습니다 (${Q_KEYS.join(",")} 또는 ${Q_ASK_NONE})`);
  return keys as QKey[];
}

const siteKey = (r: SimOutcome) => (r.ok ? r.sites.map((s) => s.code).sort().join(",") : `ERR:${r.error}`);

/** 질문 판정: 항목마다 다른 선택지로 다시 계산해 고른 극장이 달라지면 질문 대상. allocate.py find_questions 와 같음 */
export function findQuestions(ev: SimEvent, theaters: Theater[], sales: SalesRow[], rules: RuleMap, plan?: PlanRow[] | null, override?: Partial<Choices>, extra?: SimExtra): QFind {
  const base = simulate(ev, theaters, sales, rules, plan, override, extra);
  if (!base.ok) return { base, ask: [], auto: [] };
  let asking: Set<QKey>;
  try {
    asking = new Set(askKeys(rules));
  } catch (e) {
    return { base: { ok: false, error: (e as Error).message }, ask: [], auto: [] };
  }
  const names = (r: SimOutcome) => new Map(r.ok ? r.sites.map((s) => [s.code, s.name] as const) : []);
  const baseNames = names(base);
  const ask: QItem[] = [];
  const auto: QItem[] = [];
  for (const k of Q_KEYS) {
    const cur = base.choices[k];
    const options: QOption[] = Q_OPTIONS[k].map((value) => {
      const result = value === cur ? base : simulate(ev, theaters, sales, rules, plan, { ...base.choices, [k]: value }, extra);
      const n = names(result);
      return {
        value, result,
        added: [...n].filter(([c]) => !baseNames.has(c)).map(([, nm]) => nm),
        removed: [...baseNames].filter(([c]) => !n.has(c)).map(([, nm]) => nm),
      };
    });
    if (!options.some((o) => siteKey(o.result) !== siteKey(base))) continue;
    (asking.has(k) ? ask : auto).push({ key: k, current: cur, options });
  }
  return { base, ask, auto };
}

export function parseAllocQ(s: string | null | undefined): AllocQ | null {
  if (!s?.trim()) return null;
  try {
    const o = JSON.parse(s) as Partial<AllocQ>;
    if (o?.v !== 1 || !o.choices) return null;
    return { v: 1, sales: o.sales ?? "", plan: o.plan ?? "", choices: o.choices, ask: o.ask ?? [], auto: o.auto ?? [], answered: o.answered ?? {} };
  } catch {
    return null;
  }
}
// 키 순서 고정 (스킬 json.dumps(separators=(",",":"), ensure_ascii=False) 와 같은 문자열)
export const encodeAllocQ = (q: AllocQ) =>
  JSON.stringify({ v: 1, sales: q.sales, plan: q.plan, choices: Object.fromEntries(Q_KEYS.map((k) => [k, q.choices[k]])), ask: q.ask, auto: q.auto, answered: q.answered });

/**
 * 배분안 계산. extra.locks 가 있으면 그 극장은 빼고 '메일 수량 − 고정 합계'만 나눔 ([다시 배분]).
 * ALLOC_MODE=고정수량 이고 포맷이 있으면 IMC 고정 수량 표(extra.fixed) 그대로 (합계가 다르면 표 비율로 맞춤).
 */
export function simulate(ev: SimEvent, theaters: Theater[], sales: SalesRow[], rules: RuleMap, plan?: PlanRow[] | null, override?: Partial<Choices>, extra: SimExtra = {}): SimOutcome {
  try {
    const warnings: string[] = [];
    const choices = readChoices(rules, override);
    const strip = list(rules, "SITE_NAME_STRIP", false);
    const norm = (s: unknown) => strip.reduce((a, tok) => a.split(tok).join(""), String(s ?? "")).trim();
    const allocMode = opt(rules, "ALLOC_MODE") || CALC_MODE;
    if (allocMode !== CALC_MODE && allocMode !== FIXED_MODE) throw new Error(`ALLOC_MODE 값 '${allocMode}' 를 알 수 없습니다 (${CALC_MODE}/${FIXED_MODE})`);
    const fmt = String(ev.format ?? "").trim();
    const fset = formatSet(fmt, rules);
    const wanted = [ev.movie, ...(extra.movieAliases ?? [])];
    const qty = Math.trunc(num(ev.qty));

    // 고정 행: 그 극장은 후보에서 빼고 나머지 수량만 계산
    const locks = extra.locks ?? [];
    const lockSum = sum(locks.map((l) => Math.trunc(num(l.qty))));
    const lockKeys = new Set<string>();
    for (const l of locks) {
      const c = String(l.code ?? "").trim();
      if (c) lockKeys.add(`c:${c}`);
      const nm = norm(l.name);
      if (nm) lockKeys.add(`n:${nm}`);
    }
    const isLocked = (code: string, name: string) => (!!code && lockKeys.has(`c:${code}`)) || (!!norm(name) && lockKeys.has(`n:${norm(name)}`));
    const target = qty - lockSum;
    if (locks.length) {
      warnings.push(`고정 행 ${locks.length}곳 ${lockSum}개는 그대로 두고 나머지 ${target}개만 계산`);
      if (target <= 0) warnings.push(`고정 행 합계가 메일 수량 ${qty}개 이상 → 더 배분할 수량 없음`);
    }

    // 운영계획: 이 영화 행. 상영 = Showing Y 의 FinalValue (사이트 미확정은 PLAN_STATUS_INCLUDE 에 01 이 있을 때만 HqValue)
    const pm: MovieMatch = plan ? matchMovie(plan.map((r) => r.Movie), wanted, "운영계획") : { key: null, name: "" };
    const movieRows = pm.key && plan ? plan.filter((r) => movieKey(r.Movie) === pm.key) : [];
    const planFound = movieRows.length > 0;
    const inclUnconf = opt(rules, "PLAN_STATUS_INCLUDE").split(",").map((p) => p.trim()).includes("01");
    const shareOf = (rows: PlanRow[]) => {
      const byCode = new Map<string, number>();
      const byName = new Map<string, number>();
      const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
      const unconf: [string, string][] = [];
      for (const r of rows) {
        const st = String(r.Showing ?? "").trim();
        const v = st === "Y" ? num(r.FinalValue) : st === "미확정" && inclUnconf ? num(r.HqValue) : 0;
        const code = String(r.SiteCode ?? "").trim();
        if (code) add(byCode, code, v);
        if (r.Site) add(byName, norm(r.Site), v);
        if (st === "미확정" && !inclUnconf) unconf.push([code, String(r.Site ?? "")]);
      }
      const share = (code: string, name: string) => byCode.get(code) ?? byName.get(norm(name)) ?? 0;
      const out = new Set(unconf.filter(([c, nm]) => !(share(c, nm) > 0)).map(([c, nm]) => (c ? `c:${c}` : `n:${norm(nm)}`)));
      return { share, unconfirmed: out.size };
    };
    const eligibleOps = new Set(opt(rules, "ELIGIBLE_EVENT_OP").split(",").map((p) => p.trim()).filter(Boolean));
    const occScale = occupancyScale(sales);

    const done = (o: Pick<SimResult, "pool" | "sites" | "eligible" | "withSales" | "salesFound" | "nRaw" | "n" | "rankKeys" | "weightKey" | "mode" | "planSites" | "salesShowing" | "nSales">): SimResult => {
      const total = sum(o.sites.map((s) => s.qty));
      for (const s of o.sites) s.why = siteReason(s, o.mode, occScale);
      return { ok: true, totalTheaters: theaters.length, ...o, total, warnings, choices, planFound, locked: lockSum, target, unallocated: Math.max(target, 0) - total };
    };

    // ---------- 고정 수량 (IMC): 표의 극장·수량 그대로 ----------
    if (allocMode === FIXED_MODE) {
      const stop = (msg: string) => {
        if (msg) warnings.push(msg);
        return done({ pool: [], sites: [], eligible: 0, withSales: 0, salesFound: false, nRaw: 0, n: 0, rankKeys: ["Fixed"], weightKey: "Fixed", mode: "고정수량", planSites: 0, salesShowing: 0, nSales: 0 });
      };
      if (!fset.size) return stop("고정 수량 방식인데 특별관 포맷이 없음 → 배분 멈춤 (포맷을 정해 주세요)");
      if (!extra.fixed) return stop("IMC 고정 수량 표 없음 → 배분 멈춤 (기준정보 > IMC 고정 수량을 올려 주세요)");
      const tByCode = new Map(theaters.map((t) => [t.code, t] as const));
      const tByName = new Map(theaters.map((t) => [norm(t.name), t] as const));
      type FRow = { code: string; name: string; t: Theater | undefined; qty: number; order: number };
      const rows: FRow[] = [];
      const at = new Map<string, FRow>();
      for (const r of extra.fixed) {
        if (r.active === false || !fset.has(normFormat(r.format))) continue;
        const q = Math.trunc(num(r.qty));
        if (!(q > 0)) continue;
        const code = String(r.code ?? "").trim();
        const name = String(r.name ?? "").trim();
        const t = (code ? tByCode.get(code) : undefined) ?? (name ? tByName.get(norm(name)) : undefined);
        const c = t ? t.code : code;
        const nm = t ? t.name : name;
        if (isLocked(c, nm) || isLocked(code, name)) continue;
        const key = c ? `c:${c}` : `n:${norm(nm)}`;
        const cur = at.get(key);
        if (cur) cur.qty += q;
        else {
          const row = { code: c, name: nm, t, qty: q, order: rows.length };
          at.set(key, row);
          rows.push(row);
        }
      }
      if (!rows.length) return stop(`IMC 고정 수량 표에 '${fmt}' 극장 없음 → 배분 멈춤`);
      if (target <= 0) return stop("");
      rows.sort((a, b) => b.qty - a.qty || a.order - b.order);
      const tableSum = sum(rows.map((r) => r.qty));
      const qs = scaleToTotal(rows.map((r) => r.qty), target);
      if (tableSum !== target) warnings.push(`${locks.length ? "배분할" : "메일"} 수량 ${target} ≠ 표 합계 ${tableSum} → 표 비율로 맞춤`);

      if (pm.warning) warnings.push(pm.warning);
      let fRows = movieRows.filter((r) => fset.has(normFormat(r.Format)));
      if (!plan) warnings.push("다음 주 운영계획 파일 없음 → 상영 여부 확인 못 함 (표 극장 모두 지급)");
      else if (!planFound) warnings.push(`운영계획에 '${ev.movie}' 없음 → 상영 여부 확인 못 함 (표 극장 모두 지급)`);
      else if (!fRows.length) {
        warnings.push(`운영계획에 '${fmt}' 포맷 행이 없어 전체 포맷으로 상영 여부 확인`);
        fRows = movieRows;
      }
      const sh = shareOf(fRows);

      const sites: SimSite[] = [];
      const off: string[] = [];
      const unknown: string[] = [];
      const offOp: string[] = [];
      let zero = 0;
      rows.forEach((r, i) => {
        const q = qs[i];
        if (!(q > 0)) {
          zero++;
          return;
        }
        const share = sh.share(r.code, r.name);
        if (planFound && !(share > 0)) off.push(r.name);
        if (!r.t) unknown.push(r.name);
        else if (eligibleOps.size && !eligibleOps.has(r.t.op.trim())) offOp.push(`${r.name}(${r.t.op.trim() || "빈 값"})`);
        sites.push({
          code: r.code, name: r.name, team: r.t ? r.t.team.trim() : "", metrics: { Fixed: r.qty, PlanShare: share },
          minQty: 0, maxQty: null, rank: sites.length + 1, qty: q,
          reason: [q === r.qty ? `IMC 고정 수량 (표 ${fmtNum(r.qty)}개)` : `IMC 고정 수량 (표 ${fmtNum(r.qty)} → ${fmtNum(q)})`], teamPick: false,
        });
      });
      if (zero) warnings.push(`표 비율로 줄여 0개가 된 극장 ${zero}곳 제외`);
      if (off.length) warnings.push(`이번 주 미상영 극장 ${off.length}곳 포함: ${more(off)}`);
      if (unknown.length) warnings.push(`극장 기준정보에 없는 표 극장 ${unknown.length}곳 (이름 확인): ${more(unknown)}`);
      // IMC 표 극장은 경품운영 값과 관계없이 표 수량대로 지급 (경고만)
      if (offOp.length) warnings.push(`경품운영 대상이 아닌 표 극장 ${offOp.length}곳도 표 수량 그대로 지급: ${more(offOp)}`);
      if (extra.halls) {
        const inTable = new Set(rows.flatMap((r) => [r.code ? `c:${r.code}` : "", `n:${norm(r.name)}`]));
        const miss: string[] = [];
        const seen = new Set<string>();
        for (const h of extra.halls) {
          if (h.active === false || !fset.has(normFormat(h.format))) continue;
          const code = String(h.code ?? "").trim();
          const t = (code ? tByCode.get(code) : undefined) ?? (h.name ? tByName.get(norm(h.name)) : undefined);
          const c = t ? t.code : code;
          const nm = t ? t.name : String(h.name ?? "").trim();
          const key = c ? `c:${c}` : `n:${norm(nm)}`;
          if (seen.has(key) || inTable.has(key) || inTable.has(`n:${norm(nm)}`) || isLocked(c, nm)) continue;
          seen.add(key);
          miss.push(nm || c);
        }
        if (miss.length) {
          warnings.push(`특별관 보유인데 표에 없는 극장 ${miss.length}곳 제외: ${more(miss)}`);
          if (opt(rules, "FIXED_QTY_MISSING") === "최소수량") warnings.push("FIXED_QTY_MISSING '최소수량'은 아직 지원 안 함 → 제외로 처리");
        }
      }
      return done({
        pool: sites, sites, eligible: rows.length, withSales: 0, salesFound: false, nRaw: sites.length, n: sites.length,
        rankKeys: ["Fixed"], weightKey: "Fixed", mode: "고정수량", planSites: sites.filter((s) => s.metrics.PlanShare > 0).length, salesShowing: 0, nSales: 0,
      });
    }

    // ---------- 규칙 계산 ----------
    const requireSales = need(rules, "REQUIRE_SALES").toUpperCase().startsWith("Y");
    const [minField, maxField] = list(rules, `QTY_FIELDS_${ev.type}`);
    const ruleMin = Math.trunc(num(need(rules, `MIN_QTY_${ev.type}`)));
    const minPolicy = need(rules, "MIN_QTY_POLICY");
    const rankKeys = [metric(need(rules, "RANK_PRIMARY")), metric(need(rules, "RANK_TIEBREAK"))];
    const salesWeight = metric(need(rules, "WEIGHT_BASIS"));
    list(rules, "ELIGIBLE_EVENT_OP");

    const byName = new Map<string, SalesRow>();
    const byCode = new Map<string, SalesRow>();
    // 실적 요약은 극장마다 포맷별 행(FormatGroup)이 있다 → '전체' 행, 없으면 처음 행
    const hasFG = sales.some((s) => "FormatGroup" in s);
    const isAll = (s: SalesRow) => String(s.FormatGroup ?? "").trim() === "전체";
    const put = (m: Map<string, SalesRow>, k: string, s: SalesRow) => {
      const cur = m.get(k);
      if (!hasFG || !cur || (isAll(s) && !isAll(cur))) m.set(k, s);
    };
    const sm = matchMovie(sales.map((s) => s.Movie), wanted, "실적");
    if (sm.warning) warnings.push(sm.warning);
    for (const s of sales) {
      if (!sm.key || movieKey(s.Movie) !== sm.key) continue;
      if (s.SiteCode) put(byCode, String(s.SiteCode), s);
      if (s.Site) put(byName, norm(s.Site), s);
    }
    const salesFound = byName.size + byCode.size > 0;
    if (!salesFound) warnings.push(`'${ev.movie}' 전주 실적 없음`);
    const stale = staleSalesWarning(sales, ev.today);
    if (stale) warnings.push(stale);
    const salesOf = (t: Theater) => byCode.get(t.code) ?? byName.get(norm(t.name));

    // 운영계획: 극장별 이 영화의 다음 주 편성 비율(%) 합. 포맷이 정해진 건은 그 포맷 행만
    if (pm.warning) warnings.push(pm.warning);
    let pRows = movieRows;
    if (fset.size && planFound) {
      const f = pRows.filter((r) => fset.has(normFormat(r.Format)));
      if (f.length) pRows = f;
      else warnings.push(`운영계획에 '${fmt}' 포맷 행이 없어 전체 포맷으로 계산`);
    }
    const sh = shareOf(pRows);
    if (sh.unconfirmed) warnings.push(`사이트 미확정 극장 ${sh.unconfirmed}곳은 상영으로 안 봄`);
    const planShare = (t: Theater) => sh.share(t.code, t.name);

    // 특별관 경품은 그 포맷 보유 극장에만 (보유 목록 없으면 IMC 고정 수량 표의 극장)
    let hall: Set<string> | null = null;
    if (fset.size) {
      const src: HallRow[] | null = extra.halls ?? (extra.fixed ? extra.fixed.filter((r) => num(r.qty) > 0) : null);
      if (!src) warnings.push(`특별관 보유 극장 목록 없음 → '${fmt}' 보유 여부를 못 가림 (전체 극장에서 계산)`);
      else {
        hall = new Set();
        for (const h of src) {
          if (h.active === false || !fset.has(normFormat(h.format))) continue;
          const c = String(h.code ?? "").trim();
          if (c) hall.add(`c:${c}`);
          const nm = norm(h.name ?? "");
          if (nm) hall.add(`n:${nm}`);
        }
        if (!hall.size) warnings.push(`특별관 보유 극장 목록에 '${fmt}' 없음 → 배분 멈춤`);
      }
    }
    const inHall = (t: Theater) => !hall || hall.has(`c:${t.code}`) || hall.has(`n:${norm(t.name)}`);

    const mk = (t: Theater, s: SalesRow | undefined): SimSite => {
      const tMin = theaterMin(t, minField);
      let mn: number;
      if (minPolicy === "극장우선") mn = tMin ?? ruleMin;
      else if (minPolicy === "규칙우선") mn = ruleMin;
      else if (minPolicy === "큰값") mn = Math.max(tMin ?? 0, ruleMin);
      else throw new Error(`MIN_QTY_POLICY 값 '${minPolicy}' 를 알 수 없습니다 (큰값/극장우선/규칙우선)`);
      const metrics: Record<string, number> = {};
      for (const k of new Set([...rankKeys, salesWeight])) metrics[k] = num(s?.[k]);
      metrics.PlanShare = planShare(t);
      metrics.Score = 0;
      return { code: t.code, name: t.name, team: t.team.trim(), metrics, minQty: mn, maxQty: theaterMin(t, maxField), rank: 0, qty: 0, reason: [], teamPick: false };
    };

    const eligible = theaters.filter((t) => eligibleOps.has(t.op.trim()) && inHall(t) && !isLocked(t.code, t.name));
    let withSales = 0;
    let planSites = 0;
    let salesShowing = 0;
    const salesAll: SimSite[] = [];
    for (const t of eligible) {
      const s = salesOf(t);
      const showing = planShare(t) > 0;
      if (s) withSales++;
      if (showing) planSites++;
      if (s && showing) salesShowing++;
      if (!s && requireSales) continue;
      salesAll.push(mk(t, s));
    }
    const byRank = (a: SimSite, b: SimSite) => rankKeys.reduce((d, k) => d || b.metrics[k] - a.metrics[k], 0);
    salesAll.sort(byRank);
    // 경품은 다음 주 이 영화를 상영하는 극장에만 보냄
    const salesPool = salesAll.filter((p) => p.metrics.PlanShare > 0);

    const nRaw = target > 0 ? Math.sqrt(target) / num(need(rules, "SITE_COUNT_DIVISOR")) : 0;
    const unitMinOf = (p: SimSite[]) => (p.length ? Math.min(...p.map((x) => x.minQty)) : 0);
    // 실적 후보 기준 필요 사이트 수 (최소수량 축소까지, 후보 수 제한 전)
    const nSales = (() => {
      const u = unitMinOf(salesPool);
      const n0 = Math.floor(nRaw);
      return target > 0 && u && n0 * u > target ? Math.floor(target / u) : n0;
    })();

    // 방식: 다음 주 상영 극장 중 실적 있는 곳이 없거나(신작) 모자라면 운영계획 방식
    const mode: SimResult["mode"] =
      planFound && (!salesShowing || (salesShowing < nSales && choices.Q_FEW_SALES === "운영계획으로")) ? "운영계획" : "실적";

    let pool: SimSite[];
    let weightKey = salesWeight;
    if (!planFound) {
      // 상영 극장을 모르면 어디에도 보낼 수 없음
      warnings.push(plan == null ? "다음 주 운영계획 파일 없음 → 배분 멈춤 (운영계획을 올려 주세요)" : `운영계획에 '${ev.movie}' 없음 → 배분 멈춤 (영화명 확인)`);
      pool = [];
    } else if (mode === "실적") {
      pool = salesPool;
      const out = salesAll.filter((p) => !(p.metrics.PlanShare > 0));
      if (out.length) warnings.push(`다음 주 미상영 극장 ${out.length}곳 제외: ${more(out.map((p) => p.name))}`);
    } else {
      // 신작: 다음 주 운영계획의 좌석수 × 확정 비율 (유사작 실적은 쓰지 않음)
      warnings.push(`신작 방식: 다음 주 운영계획으로 극장 선정 (${choices.Q_NEW_RANK})`);
      const bySeat = choices.Q_NEW_RANK === "좌석x비율";
      // 극장 좌석수가 비면 운영계획 파일의 Seats 열
      const seatByCode = new Map<string, number>();
      const seatByName = new Map<string, number>();
      if (bySeat) {
        for (const r of plan ?? []) {
          const v = num(r.Seats);
          if (!(v > 0)) continue;
          const code = String(r.SiteCode ?? "").trim();
          if (code && !seatByCode.has(code)) seatByCode.set(code, v);
          if (r.Site && !seatByName.has(norm(r.Site))) seatByName.set(norm(r.Site), v);
        }
      }
      let noSeat = 0;
      pool = [];
      for (const t of eligible) {
        const share = planShare(t);
        if (!(share > 0)) continue;
        const p = mk(t, salesOf(t));
        if (bySeat) {
          const seats = t.seats != null && t.seats > 0 ? t.seats : seatByCode.get(t.code) ?? seatByName.get(norm(t.name)) ?? 0;
          if (!seats) noSeat++;
          p.metrics.Score = (seats * share) / 100;
        } else p.metrics.Score = share;
        pool.push(p);
      }
      if (noSeat) warnings.push(`좌석수 없는 극장 ${noSeat}곳은 점수 0으로 계산`);
      pool.sort((a, b) => b.metrics.Score - a.metrics.Score || byRank(a, b));
      weightKey = "Score";
    }
    pool.forEach((p, i) => (p.rank = i + 1));

    // 사이트 선정
    let n = Math.floor(nRaw);
    const unitMin = unitMinOf(pool);
    if (target > 0 && unitMin && n * unitMin > target) {
      n = Math.floor(target / unitMin);
      warnings.push(`최소수량을 채우려고 사이트 수를 ${n}곳으로 줄임`);
    }
    if (pool.length < n) {
      warnings.push(`후보 ${pool.length}곳 < 필요 ${n}곳`);
      n = pool.length;
    }
    let chosen: SimSite[] = [];
    const by = mode === "실적" ? "전체" : "운영계획";
    for (const part of list(rules, "SALES_TEAM_PRIORITY")) {
      if (chosen.length >= n) break;
      const [team, cnt] = part.split(":").map((x) => x.trim());
      const picks = pool.filter((p) => p.team === team && !chosen.includes(p)).slice(0, Math.min(Math.trunc(num(cnt)), n - chosen.length));
      for (const p of picks) { p.reason.push(`${team} 우선 (${by} ${p.rank}위)`); p.teamPick = true; }
      chosen.push(...picks);
    }
    for (const p of pool) {
      if (chosen.length >= n) break;
      if (!chosen.includes(p)) { p.reason.push(`${mode} ${p.rank}위`); chosen.push(p); }
    }
    chosen.sort((a, b) => a.rank - b.rank);
    // 최소수량 합이 나눌 수량보다 크면 아래 순위부터 뺌 (메일 수량을 넘겨 배분하지 않음)
    let dropped = 0;
    while (chosen.length && sum(chosen.map((s) => s.minQty)) > target) {
      chosen.pop();
      dropped++;
    }
    if (dropped) warnings.push(`최소수량 합계가 총수량보다 많아 하위 ${dropped}곳 제외`);

    // 수량 배분
    if (!chosen.length) {
      if (target > 0) warnings.push("선정된 극장 없음 → 배분 불가");
    } else {
      const unit = Math.trunc(num(need(rules, "ALLOC_UNIT"))) || 1;
      const remPolicy = need(rules, "REMAINDER_POLICY");
      if (remPolicy !== "1위가산" && remPolicy !== "미배분") throw new Error(`REMAINDER_POLICY 값 '${remPolicy}' 를 알 수 없습니다 (1위가산/미배분)`);
      const cap = (s: SimSite) => s.maxQty || Infinity;
      chosen.forEach((s) => (s.qty = s.minQty));
      let remaining = target - sum(chosen.map((s) => s.qty));
      while (remaining >= unit) {
        const open = chosen.filter((s) => s.qty + unit <= cap(s));
        if (!open.length) break;
        let w = open.map((s) => s.metrics[weightKey]);
        if (!w.some(Boolean)) w = open.map(() => 1);
        const tw = sum(w);
        const units = Math.floor(remaining / unit);
        let progressed = 0;
        open.forEach((s, i) => {
          const share = Math.min(Math.floor((units * w[i]) / tw) * unit, cap(s) - s.qty);
          s.qty += share;
          progressed += share;
        });
        remaining -= progressed;
        if (!progressed) {
          for (const s of [...open].sort((a, b) => a.rank - b.rank)) {
            if (remaining < unit) break;
            s.qty += unit;
            remaining -= unit;
          }
        }
      }
      if (remaining && remPolicy === "1위가산") {
        // 순위 높은 극장부터 최대수량 안에서 더함
        const got: string[] = [];
        let added = 0;
        for (const s of chosen) {
          if (!remaining) break;
          const add = Math.min(remaining, cap(s) - s.qty);
          if (!(add > 0)) continue;
          s.qty += add;
          remaining -= add;
          added += add;
          got.push(s.name);
        }
        if (added) warnings.push(`남은 ${added}개를 ${got.join(", ")}에 더함`);
        if (remaining) warnings.push(`남은 ${remaining}개 미배분 (최대수량)`);
      } else if (remaining) warnings.push(`남은 ${remaining}개 미배분`);
    }
    return done({
      pool, sites: chosen, eligible: eligible.length, withSales, salesFound, nRaw, n, rankKeys, weightKey, mode, planSites, salesShowing, nSales,
    });
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** RFC 4180 CSV (따옴표 안 쉼표·줄바꿈, "" 이스케이프) → 머리글 기준 객체 배열 */
export function parseCsv(text: string): SalesRow[] {
  const s = text.replace(/^\uFEFF+/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const lines = rows.filter((r) => r.some((c) => c.trim()));
  if (!lines.length) return [];
  const head = lines[0].map((h) => h.trim());
  return lines.slice(1).map((c) => Object.fromEntries(head.map((h, i) => [h, (c[i] ?? "").trim()])));
}
