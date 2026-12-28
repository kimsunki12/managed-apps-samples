// 영화별 종합실적 변환 (열별 병합 칸 채우기 → 일자별 정리 → N일 합산). 규칙은 fabrikam_master\parse_preview.py parse_sales 와 같음.
import { check, FormatError, type Check } from "./checks";
import { cmpCp, round2, type CsvVal } from "./csv";
import { addDays, blank, colLetter, diffDays, formatGroup, isSummary, num, productTag, text, toDate, type Cell, type Grid, type SiteMatcher, type SiteRef } from "./normalize";
import { salesLagText } from "../freshness";

export const SALES_COLS = ["일자", "사이트", "영화명", "영화종류", "영화명(상품)", "총좌석수", "관객수", "객석률", "상영금액", "기술서비스금액", "공간서비스금액", "총매출액", "ATP"];
export const KEY_COLS = SALES_COLS.slice(0, 5);
export const NUM_COLS = SALES_COLS.slice(5);
export const SUM_COLS = ["총좌석수", "관객수", "상영금액", "기술서비스금액", "공간서비스금액", "총매출액"];
/** 2026-10 실적에서 본 영화종류 14종. 여기에 없으면 S-W04 */
export const KNOWN_KINDS = [
  "2D", "IMAX LASER 2D", "4DX 2D", "SCREENX 2D", "DOLBY ATMOS 2D", "영화종류_스포츠중계(SX)", "IMAX 2D", "DOLBY ATMOS mix 2D",
  "얼터너티브", "ULTRA 4DX 2D", "SOUNDX 2D", "SCREENX DOLBY ATMOS mix 2D", "4DX SOUNDX 2D", "SCREENX DOLBY ATMOS 2D",
];
export const GROUP_ORDER: Record<string, number> = { 전체: 0, 일반: 1, IMAX: 2, "4DX": 3, "ULTRA 4DX": 4, SCREENX: 5 };
export const SUMMARY_HEAD = ["PeriodStart", "PeriodEnd", "Days", "Movie", "Site", "SiteCode", "FormatGroup", "Tickets", "Seats", "Occupancy", "Revenue"];
export const DAILY_HEAD = ["Date", "Site", "SiteCode", "Movie", "Kind", "Product", "Tag", "FormatGroup", "Seats", "Tickets", "Occupancy", "ScreenAmount", "TechAmount", "SpaceAmount", "Revenue", "ATP"];

export interface SalesRec {
  row: number;
  date: string;
  site: string;
  movie: string;
  kind: string;
  product: string;
  /** NUM_COLS 순서 값 */
  v: Record<string, number>;
}
export interface SalesParsed {
  recs: SalesRec[];
  merged: SalesRec[];
  dups: { key: string[]; rows: number[] }[];
  skipped: { row: number; why: string }[];
  filled: Record<string, number>;
  blankNum: Record<string, number>;
  badDate: number[];
  noAbove: string[];
  splitRuns: number;
  multiKind: number;
  nRuns: number;
  nRows: number;
  nCols: number;
  idx: Record<string, number>;
  dates: string[];
}

/** 머리글 1줄에서 13개 열 찾기. 못 찾은 열은 missing (열 연결 화면에서 고름) */
export function salesColumns(rows: Grid) {
  const head = (rows[0] ?? []).map(text);
  const idx: Record<string, number> = {};
  for (const c of SALES_COLS) {
    const i = head.indexOf(c);
    if (i >= 0) idx[c] = i;
  }
  return { head, idx, missing: SALES_COLS.filter((c) => !(c in idx)) };
}

export function parseSales(rows: Grid, idxIn?: Record<string, number>): SalesParsed {
  const { head, idx: auto, missing } = salesColumns(rows);
  const idx = { ...auto, ...(idxIn ?? {}) };
  const miss = idxIn ? SALES_COLS.filter((c) => !(c in idx)) : missing;
  if (miss.length) throw new FormatError("S-F01", `머리글에 없는 열: ${miss.join(", ")}. 열 연결에서 직접 골라 주세요.`);
  if (rows.length < 2) throw new FormatError("S-F02", "데이터 행이 없습니다.");
  const cur: Cell[] = KEY_COLS.map(() => null);
  const hasCur = KEY_COLS.map(() => false);
  const recs: SalesRec[] = [];
  const skipped: SalesParsed["skipped"] = [];
  const filled: Record<string, number> = {};
  const blankNum: Record<string, number> = {};
  const badDate: number[] = [];
  const noAbove: string[] = [];
  let firstData = true;
  for (let k = 1; k < rows.length; k++) {
    const i = k + 1;
    const r = rows[k] ?? [];
    const cell = (c: string) => (idx[c] < r.length ? r[idx[c]] : null);
    const keys = KEY_COLS.map(cell);
    if (isSummary(keys[0]) || isSummary(keys[1])) { skipped.push({ row: i, why: text(keys[0]) || text(keys[1]) }); continue; }
    if (SALES_COLS.every((c) => blank(cell(c)))) { skipped.push({ row: i, why: "빈 행" }); continue; }
    KEY_COLS.forEach((c, j) => {
      if (blank(keys[j])) {
        if (!hasCur[j]) noAbove.push(`${i}줄 ${c}`);
        keys[j] = cur[j];
        filled[c] = (filled[c] ?? 0) + 1;
      } else {
        cur[j] = keys[j];
        hasCur[j] = true;
      }
    });
    const d = toDate(keys[0]);
    if (firstData && d == null && !noAbove.length)
      throw new FormatError("S-F03", `첫 데이터 행(${i}줄)의 일자 '${text(keys[0])}'를 날짜로 읽을 수 없습니다.`);
    firstData = false;
    if (d == null) { badDate.push(i); continue; }
    const v: Record<string, number> = {};
    for (const c of NUM_COLS) {
      const x = num(cell(c));
      if (x == null) blankNum[c] = (blankNum[c] ?? 0) + 1;
      v[c] = x ?? 0;
    }
    recs.push({ row: i, date: d, site: text(keys[1]), movie: text(keys[2]), kind: text(keys[3]), product: text(keys[4]), v });
  }
  const runs = new Map<string, number>();
  let prev = "";
  for (const r of recs) {
    const k = `${r.product}\u0000${r.site}`;
    if (k !== prev) runs.set(k, (runs.get(k) ?? 0) + 1);
    prev = k;
  }
  const pk = new Map<string, Set<string>>();
  for (const r of recs) {
    let s = pk.get(r.product);
    if (!s) pk.set(r.product, (s = new Set()));
    s.add(`${r.movie}\u0000${r.kind}`);
  }
  const groups = new Map<string, SalesRec[]>();
  for (const r of recs) {
    const k = [r.date, r.site, r.movie, r.kind, r.product].join("\u0000");
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  const dups: SalesParsed["dups"] = [];
  const merged: SalesRec[] = [];
  for (const [k, g] of groups) {
    if (g.length > 1) dups.push({ key: k.split("\u0000"), rows: g.map((x) => x.row) });
    const m: SalesRec = { ...g[0], v: { ...g[0].v } };
    for (const c of SUM_COLS) m.v[c] = g.reduce((a, x) => a + x.v[c], 0);
    merged.push(m);
  }
  return {
    recs, merged, dups, skipped, filled, blankNum, badDate, noAbove,
    splitRuns: [...runs.values()].filter((n) => n > 1).length,
    multiKind: [...pk.values()].filter((s) => s.size > 1).length,
    nRuns: runs.size, nRows: rows.length, nCols: head.length, idx,
    dates: [...new Set(merged.map((r) => r.date))].sort(),
  };
}

/** 합산 기간. days = 0 이면 파일 전체 */
export function salesPeriod(dates: string[], days: number): { first: string; last: string; days: number } | null {
  if (!dates.length) return null;
  const last = dates[dates.length - 1];
  const first = days > 0 ? addDays(last, -(days - 1)) : dates[0];
  return { first, last, days: diffDays(first, last) + 1 };
}

export interface SummaryRow { movie: string; site: string; group: string; tix: number; seats: number; rev: number }

export function summarize(merged: SalesRec[], first: string, last: string, formatRows: boolean): SummaryRow[] {
  const agg = new Map<string, SummaryRow>();
  for (const r of merged) {
    if (r.date < first || r.date > last) continue;
    const gs = formatRows ? ["전체", formatGroup(r.kind)] : ["전체"];
    for (const g of gs) {
      const k = `${r.movie}\u0000${r.site}\u0000${g}`;
      let x = agg.get(k);
      if (!x) agg.set(k, (x = { movie: r.movie, site: r.site, group: g, tix: 0, seats: 0, rev: 0 }));
      x.tix += r.v["관객수"];
      x.seats += r.v["총좌석수"];
      x.rev += r.v["총매출액"];
    }
  }
  return [...agg.values()].sort((a, b) => cmpCp(a.movie, b.movie) || cmpCp(a.site, b.site) || (GROUP_ORDER[a.group] ?? 9) - (GROUP_ORDER[b.group] ?? 9));
}

const occ = (tix: number, seats: number) => (seats ? round2((tix / seats) * 100) : 0);

export function summaryRows(rows: SummaryRow[], first: string, last: string, codeOf: (site: string) => string): CsvVal[][] {
  const days = diffDays(first, last) + 1;
  return rows.map((x) => [first, last, days, x.movie, x.site, codeOf(x.site), x.group, Math.trunc(x.tix), Math.trunc(x.seats), occ(x.tix, x.seats), Math.trunc(x.rev)]);
}

export function dailyRows(merged: SalesRec[], codeOf: (site: string) => string): CsvVal[][] {
  return merged.map((r) => [
    r.date, r.site, codeOf(r.site), r.movie, r.kind, r.product, productTag(r.product), formatGroup(r.kind),
    r.v["총좌석수"], r.v["관객수"], r.v["객석률"], r.v["상영금액"], r.v["기술서비스금액"], r.v["공간서비스금액"], r.v["총매출액"], r.v["ATP"],
  ]);
}

export function salesStats(p: SalesParsed) {
  const kinds: Record<string, number> = {};
  for (const r of p.merged) kinds[r.kind] = (kinds[r.kind] ?? 0) + r.v["관객수"];
  return {
    rows: p.recs.length,
    merged: p.merged.length,
    from: p.dates[0] ?? "",
    to: p.dates[p.dates.length - 1] ?? "",
    days: p.dates.length,
    sites: new Set(p.merged.map((r) => r.site)).size,
    movies: new Set(p.merged.map((r) => r.movie)).size,
    products: new Set(p.merged.map((r) => r.product)).size,
    kinds,
    tagRows: p.merged.filter((r) => productTag(r.product)).length,
  };
}

export interface SalesCheckCtx {
  match: SiteMatcher;
  theaters: SiteRef[];
  first: string;
  last: string;
  sumDays: number;
  today: string;
  staleDays: number;
  uploadedPeriods?: string[];
}

export function salesChecks(p: SalesParsed, ctx: SalesCheckCtx): Check[] {
  const out: Check[] = [];
  if (p.noAbove.length) out.push(check("S-E01", "error", "키 칸이 비었는데 위에서 이어받을 값이 없습니다", p.noAbove, "원본 파일을 고쳐 다시 올려 주세요"));
  const inPeriod = p.merged.filter((r) => r.date >= ctx.first && r.date <= ctx.last).length;
  if (!inPeriod) out.push(check("S-E02", "error", "합산 기간 안에 데이터가 없습니다"));
  const sites = [...new Set(p.merged.map((r) => r.site))];
  const unmatched = sites.filter((s) => !ctx.match(s).how);
  if (unmatched.length) out.push(check("S-C01", "confirm", `앱 극장 목록과 안 맞는 이름 ${unmatched.length}곳`, unmatched));
  if (p.badDate.length) out.push(check("S-W01", "warn", `날짜로 못 읽은 행 ${p.badDate.length}개는 빼고 저장합니다`, p.badDate.map((r) => `${r}줄`)));
  const bn = Object.entries(p.blankNum);
  if (bn.length) out.push({ ...check("S-W02", "warn", "숫자 빈 칸을 0으로 봤습니다", bn.map(([c, n]) => `${c} ${n}칸`)), count: bn.reduce((a, [, n]) => a + n, 0) });
  if (p.splitRuns || p.multiKind)
    out.push(check("S-W03", "warn", "병합 칸 해석이 의심스럽습니다", [`끊겨 나온 상품·극장 묶음 ${p.splitRuns}개`, `영화명·종류가 2개 이상인 상품 ${p.multiKind}개`]));
  const unknown = [...new Set(p.merged.map((r) => r.kind))].filter((k) => !KNOWN_KINDS.includes(k));
  if (unknown.length) out.push(check("S-W04", "warn", "처음 보는 영화종류", unknown.map((k) => `'${k}'는 ${formatGroup(k)}으로 묶었습니다`)));
  if (p.dups.length)
    out.push(check("S-W05", "warn", `키가 같은 행 ${p.dups.length}건을 합쳤습니다`, p.dups.map((d) => `${d.key[0]} / ${d.key[1]} / ${d.key[4]} (${d.rows.join(", ")}줄)`)));
  const last = p.dates[p.dates.length - 1];
  const lagText = last ? salesLagText(last, ctx.today) : "";
  if (lagText) out.push(check("S-W06", "warn", `오래된 실적: ${lagText}`));
  const have = new Set(p.dates);
  const gaps: string[] = [];
  for (let d = ctx.first; d <= ctx.last; d = addDays(d, 1)) if (!have.has(d)) gaps.push(d);
  if (gaps.length) out.push(check("S-W07", "warn", `기간 안에 빠진 날짜 ${gaps.length}일`, gaps));
  const dataDays = p.dates.filter((d) => d >= ctx.first && d <= ctx.last).length;
  if (dataDays && dataDays < ctx.sumDays) out.push(check("S-W08", "warn", `${dataDays}일치만 있어 ${dataDays}일 데이터로 합산합니다`));
  const seen = new Set(sites.map((s) => ctx.match(s).site?.code).filter(Boolean));
  const miss = ctx.theaters.filter((t) => t.op.trim() === "O" && !seen.has(t.code)).map((t) => t.name);
  if (miss.length) out.push(check("S-W09", "warn", `앱에는 있는데 실적에 없는 경품운영 O 극장 ${miss.length}곳`, miss));
  if (ctx.uploadedPeriods?.includes(`${ctx.first}~${ctx.last}`)) out.push(check("S-W10", "warn", "같은 기간 실적이 이미 있습니다. 저장하면 이 파일이 기준이 됩니다"));
  return out;
}

// ---------- 특별관 보유 초안 ----------
export const HALL_FORMATS = ["IMAX", "4DX", "ULTRA 4DX", "SCREENX"];
export interface HallDraft { code: string; format: string; source: "실적" | "운영계획" | "둘 다"; tickets: number }

/** 실적 FormatGroup 이 특별관이고 관객수 > 0 + 운영계획 그 포맷 Showing Y → 극장 × 포맷 */
export function hallDraft(
  merged: { site: string; kind: string; tickets: number }[] | null,
  plan: { site: string; format: string }[] | null,
  codeOf: (site: string) => string,
): HallDraft[] {
  const m = new Map<string, HallDraft>();
  for (const r of merged ?? []) {
    const g = formatGroup(r.kind);
    const code = codeOf(r.site);
    if (!HALL_FORMATS.includes(g) || !code || !(r.tickets > 0)) continue;
    const k = `${code}|${g}`;
    const x = m.get(k);
    if (x) x.tickets += r.tickets; else m.set(k, { code, format: g, source: "실적", tickets: r.tickets });
  }
  for (const r of plan ?? []) {
    const code = codeOf(r.site);
    if (!HALL_FORMATS.includes(r.format) || !code) continue;
    const k = `${code}|${r.format}`;
    const x = m.get(k);
    if (!x) m.set(k, { code, format: r.format, source: "운영계획", tickets: 0 });
    else if (x.source === "실적") x.source = "둘 다";
  }
  return [...m.values()].sort((a, b) => cmpCp(a.code, b.code) || HALL_FORMATS.indexOf(a.format) - HALL_FORMATS.indexOf(b.format));
}

export const salesColLetters = (idx: Record<string, number>) => Object.fromEntries(SALES_COLS.map((c) => [c, colLetter(idx[c])]));
