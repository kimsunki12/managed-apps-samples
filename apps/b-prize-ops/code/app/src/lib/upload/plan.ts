// 차주 스크린 운영계획 변환 (가로 영화 묶음 → 극장 × 영화 1행). 규칙은 fabrikam_master\parse_preview.py parse_plan 과 같음.
import { check, FIX_FILE, FormatError, type Check } from "./checks";
import { cmpCp, fmtG, type CsvVal } from "./csv";
import { baseTitle, blank, closeMatches, colLetter, isSummary, num, text, titleKey, type Grid, type SiteMatcher, type SiteRef } from "./normalize";

export const PLAN_FIXED = ["사이트", "상태", "확정합계"];
export const BLOCK_WIDTH = 6;
export const BLOCK_LABELS = ["본사", "AI", "사이트", "확정"];
export const PLAN_HEAD = [
  "PlanDate", "YearWeek", "Site", "SiteCode", "SiteStatus", "MovieRaw", "Movie", "Version", "Format",
  "Rating", "HqYN", "SiteYN", "HqValue", "AiValue", "SiteValue", "FinalValue", "Showing",
];

export type MovieStep = 1 | 2 | 3 | 4;
export const STEP_LABEL: Record<MovieStep, string> = { 1: "상품명 그대로", 2: "영화명 그대로", 3: "버전 표시 떼고 일치", 4: "실적 없음(신작 후보)" };

export interface PlanBlock {
  col: number;
  name: string;
  rating: string;
  fmt: string;
  version: string;
  fmtDetail: string;
  hqN: number | null;
  siteN: number | null;
  step: MovieStep;
  salesMovie: string | null;
  base: string;
  near: string[];
}
export interface PlanCell { hqYN: string; siteYN: string; hq: number | null; ai: number | null; site: number | null; final: number; finalBad: boolean }
export interface PlanTheater { row: number; name: string; status: string; total: number | null; sub: Record<string, number>; cells: PlanCell[]; confirmed: boolean }
export interface PlanParsed {
  blocks: PlanBlock[];
  formats: { col: number; name: string; n: number | null }[];
  theaters: PlanTheater[];
  skipped: { row: number; why: string }[];
  formatChecks: Check[];
  nRows: number;
  nCols: number;
}

const at = (r: unknown[] | undefined, c: number) => (r && c < r.length ? r[c] : null);

export function parsePlan(rows: Grid, include: string[] = ["03"]): PlanParsed {
  if (rows.length < 4 || text(at(rows[0], 0)) !== "사이트")
    throw new FormatError("P-F01", "A1 칸이 '사이트'가 아닙니다. 운영계획 양식이 바뀌었는지 확인하세요.");
  const [h0, h1, h2] = rows;
  const width = h0.length;
  const fc: Check[] = [];
  const headBad = PLAN_FIXED.map((lab, i) => (text(at(h0, i)) !== lab ? `${colLetter(i)}1 '${text(at(h0, i))}' (예상 '${lab}')` : "")).filter(Boolean);
  if (headBad.length) fc.push(check("P-F02", "warn", "고정 머리글 이름이 예상과 다릅니다", headBad));
  const starts: number[] = [];
  for (let c = 3; c < width; c++) if (!blank(at(h0, c)) && text(at(h0, c)) !== "소계") starts.push(c);
  if (!starts.length) throw new FormatError("P-F03", "영화 열 묶음을 찾지 못했습니다. 운영계획 양식이 바뀌었는지 확인하세요.");
  const formats: PlanParsed["formats"] = [];
  for (let c = 3; c < starts[0]; c++) {
    const m = /^(.+?)\((\d+)\)$/.exec(text(at(h1, c)));
    formats.push({ col: c, name: m ? m[1] : text(at(h1, c)), n: m ? Number(m[2]) : null });
  }
  const widths = starts.map((a, i) => (i + 1 < starts.length ? starts[i + 1] : width) - a);
  const badW = starts.filter((_, i) => widths[i] !== BLOCK_WIDTH).map((c, i) => `${colLetter(c)}(${widths[i]}칸)`);
  if (badW.length) fc.push(check("P-F04", "error", `영화 묶음 폭이 ${BLOCK_WIDTH}칸이 아닌 곳이 있습니다`, badW, FIX_FILE));

  const blocks: PlanBlock[] = [];
  const badLab: string[] = [];
  for (const c of starts) {
    const lab = Array.from({ length: BLOCK_WIDTH }, (_, k) => (c + k < h2.length ? text(h2[c + k]) : ""));
    if (!(lab[0].startsWith("본사") && lab[1].startsWith("사이트") && lab.slice(2).join("|") === BLOCK_LABELS.join("|")))
      badLab.push(`${colLetter(c)}3 '${text(at(h0, c))}': ${lab.join(", ")}`);
    const gf = [...text(at(h1, c)).split("|").map((x) => x.trim()), "", ""];
    const nHq = lab[0].replace(/\D/g, "");
    const nSite = lab[1].replace(/\D/g, "");
    const name = text(at(h0, c));
    const paren = [...name.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]).join(" ");
    const version = paren.includes("더빙") ? "더빙" : paren.includes("자막") ? "자막" : "";
    const fmtDetail = gf[1] === "4DX" && paren.toUpperCase().includes("ULTRA") ? "ULTRA 4DX" : gf[1];
    blocks.push({
      col: c, name, rating: gf[0], fmt: gf[1], version, fmtDetail,
      hqN: nHq ? Number(nHq) : null, siteN: nSite ? Number(nSite) : null,
      step: 4, salesMovie: null, base: baseTitle(name), near: [],
    });
  }
  if (badLab.length) fc.push(check("P-F05", "error", "영화 묶음 3줄 머리글(본사Y/N, 사이트Y/N, 본사, AI, 사이트, 확정)이 예상과 다릅니다", badLab, FIX_FILE));
  const fmtBad = formats
    .filter((f) => f.n != null && f.n !== blocks.filter((b) => b.fmt === f.name).length)
    .map((f) => `${f.name}: 머리글 ${f.n} / 실제 묶음 ${blocks.filter((b) => b.fmt === f.name).length}`);
  if (fmtBad.length) fc.push(check("P-F06", "warn", "소계 머리글의 영화 수와 실제 영화 묶음 수가 다릅니다", fmtBad));

  const theaters: PlanTheater[] = [];
  const skipped: PlanParsed["skipped"] = [];
  rows.slice(3).forEach((r0, k) => {
    const i = k + 4;
    const r = r0 ?? [];
    const name = at(r, 0);
    if (blank(name)) { skipped.push({ row: i, why: "사이트명 빈 칸" }); return; }
    if (isSummary(name)) { skipped.push({ row: i, why: text(name) }); return; }
    const st0 = at(r, 1);
    const status = typeof st0 === "number" ? String(Math.trunc(st0)).padStart(2, "0") : text(st0);
    const sub: Record<string, number> = {};
    for (const f of formats) sub[f.name] = num(at(r, f.col)) || 0;
    const cells = blocks.map((b) => {
      const c = b.col;
      const fRaw = at(r, c + 5);
      return {
        hqYN: text(at(r, c)).toUpperCase(), siteYN: text(at(r, c + 1)).toUpperCase(),
        hq: num(at(r, c + 2)), ai: num(at(r, c + 3)), site: num(at(r, c + 4)),
        final: num(fRaw) || 0, finalBad: !blank(fRaw) && num(fRaw) == null,
      };
    });
    theaters.push({ row: i, name: text(name), status, total: num(at(r, 2)), sub, cells, confirmed: include.includes(status) });
  });
  return { blocks, formats, theaters, skipped, formatChecks: fc, nRows: rows.length, nCols: width };
}

// ---------- 영화 이름을 실적과 맞추기 ----------
export interface MovieIndex {
  prodToMovie: Map<string, string>;
  movies: Set<string>;
  keyToMovies: Map<string, string[]>;
  mtix: Map<string, number>;
  source: string;
}

export function buildMovieIndex(recs: Iterable<{ product: string; movie: string; tickets: number }>, source = ""): MovieIndex {
  const pm = new Map<string, Set<string>>();
  const mtix = new Map<string, number>();
  for (const r of recs) {
    if (r.product) {
      let s = pm.get(r.product);
      if (!s) pm.set(r.product, (s = new Set()));
      s.add(r.movie);
    }
    mtix.set(r.movie, (mtix.get(r.movie) ?? 0) + (r.tickets || 0));
  }
  const prodToMovie = new Map([...pm].map(([p, ms]) => [p, [...ms].sort(cmpCp)[0]] as [string, string]));
  const movies = [...mtix.keys()].sort(cmpCp);
  const keyToMovies = new Map<string, string[]>();
  for (const mv of movies) {
    const k = titleKey(mv);
    const l = keyToMovies.get(k);
    if (l) l.push(mv); else keyToMovies.set(k, [mv]);
  }
  return { prodToMovie, movies: new Set(movies), keyToMovies, mtix, source };
}

export function matchMovies(blocks: PlanBlock[], idx: MovieIndex | null) {
  for (const b of blocks) {
    const n = b.name;
    b.near = [];
    if (idx?.prodToMovie.has(n)) { b.salesMovie = idx.prodToMovie.get(n)!; b.step = 1; }
    else if (idx?.movies.has(n)) { b.salesMovie = n; b.step = 2; }
    else if (idx?.keyToMovies.has(titleKey(n))) {
      let best = "", bt = -Infinity;
      for (const mv of idx.keyToMovies.get(titleKey(n))!) {
        const t = idx.mtix.get(mv) ?? 0;
        if (t > bt) { best = mv; bt = t; }
      }
      b.salesMovie = best; b.step = 3;
    } else {
      b.salesMovie = null; b.step = 4;
      if (idx) b.near = closeMatches(titleKey(n), [...idx.keyToMovies.keys()], 2, 0.6).map((k) => idx.keyToMovies.get(k)![0]);
    }
    b.base = b.salesMovie || baseTitle(n);
  }
}

// ---------- 정리 결과 ----------
export const showingOf = (t: PlanTheater, c: PlanCell) => (c.final > 0 ? "Y" : !t.confirmed && c.hqYN === "Y" ? "미확정" : "N");

/** 설계안 17열 뒤에 붙이는 극장 좌석수(Theaters.Seats). 신작 순위 '좌석수 × 확정%'(D3)를 어느 쪽으로 정해도 쓸 수 있게 남김 */
export const PLAN_HEAD_SEATS = [...PLAN_HEAD, "Seats"];

export function planRows(
  p: PlanParsed, codeOf: (name: string) => string, planDate: string, yearWeek: string, seatsOf?: (code: string) => number | null,
): CsvVal[][] {
  const out: CsvVal[][] = [];
  for (const t of p.theaters) {
    const code = codeOf(t.name);
    const seats = seatsOf ? [code ? seatsOf(code) ?? "" : ""] : [];
    p.blocks.forEach((b, i) => {
      const c = t.cells[i];
      out.push([
        planDate, yearWeek, t.name, code, t.status, b.name, b.base, b.version, b.fmtDetail, b.rating, c.hqYN, c.siteYN,
        ...[c.hq, c.ai, c.site].map((v) => (v == null ? "" : fmtG(v))), fmtG(c.final), showingOf(t, c), ...seats,
      ]);
    });
  }
  return out;
}

export function planStats(p: PlanParsed) {
  const count = <T,>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((a, x) => ((a[f(x)] = (a[f(x)] ?? 0) + 1), a), {});
  const showing: Record<string, number> = { Y: 0, 미확정: 0, N: 0 };
  for (const t of p.theaters) t.cells.forEach((c) => showing[showingOf(t, c)]++);
  return {
    theaters: p.theaters.length,
    byStatus: count(p.theaters, (t) => t.status),
    confirmed: p.theaters.filter((t) => t.confirmed).length,
    blocks: p.blocks.length,
    byFormat: count(p.blocks, (b) => b.fmt),
    rows: p.theaters.length * p.blocks.length,
    showing,
    steps: count(p.blocks, (b) => String(b.step)),
    bases: new Set(p.blocks.map((b) => b.base)).size,
    linked: p.blocks.filter((b) => b.step !== 4).length,
  };
}

export interface PlanCheckCtx {
  match: SiteMatcher;
  theaters: SiteRef[];
  tol: number;
  yearWeek: string;
  weekLabel?: string;
  uploadedWeeks?: string[];
  hasIndex: boolean;
  /** 특별관 보유 목록 'SiteCode|Format' (비어 있으면 비교 안 함) */
  held?: Set<string>;
}

export function planChecks(p: PlanParsed, ctx: PlanCheckCtx): Check[] {
  const out = [...p.formatChecks];
  const T = p.theaters;
  if (!T.length) out.push(check("P-E01", "error", "극장 행이 없습니다", [], FIX_FILE));
  const byName = new Map<string, number[]>();
  T.forEach((t) => byName.set(t.name, [...(byName.get(t.name) ?? []), t.row]));
  const dup = [...byName].filter(([, r]) => r.length > 1).map(([n, r]) => `${n} (${r.join(", ")}행)`);
  if (dup.length) out.push(check("P-E02", "error", "같은 극장 이름이 두 번 이상 나옵니다", dup, FIX_FILE));
  const bad: string[] = [];
  for (const t of T) t.cells.forEach((c, i) => { if (c.finalBad) bad.push(`${colLetter(p.blocks[i].col + 5)}${t.row} ${t.name} / ${p.blocks[i].name}`); });
  if (bad.length) out.push(check("P-E03", "error", "확정 칸에 숫자가 아닌 값이 있습니다", bad, FIX_FILE));

  const unmatched = T.filter((t) => !ctx.match(t.name).how).map((t) => t.name);
  if (unmatched.length) out.push(check("P-C01", "confirm", `앱 극장 목록과 안 맞는 이름 ${unmatched.length}곳`, unmatched));
  out.push({ ...check("P-C02", "confirm", `적용 주차 ${ctx.yearWeek}${ctx.weekLabel ? ` (${ctx.weekLabel})` : ""} 가 맞는지 확인`), count: 1 });

  const conf = T.filter((t) => t.confirmed);
  const w01 = conf.filter((t) => Math.abs(t.cells.reduce((a, c) => a + c.final, 0) - 100) > ctx.tol).map((t) => `${t.name} 합 ${fmtG(t.cells.reduce((a, c) => a + c.final, 0))}`);
  if (w01.length) out.push(check("P-W01", "warn", "확정 극장의 영화별 확정값 합이 100이 아닙니다", w01));
  const w02: string[] = [];
  for (const t of conf) for (const f of p.formats) {
    const s = p.blocks.reduce((a, b, i) => a + (b.fmt === f.name ? t.cells[i].final : 0), 0);
    if (Math.abs(s - (t.sub[f.name] ?? 0)) > ctx.tol) w02.push(`${t.name} ${f.name} 소계 ${fmtG(t.sub[f.name] ?? 0)} / 합 ${fmtG(s)}`);
  }
  if (w02.length) out.push(check("P-W02", "warn", "포맷 소계와 그 포맷 영화들의 확정값 합이 다릅니다", w02));
  const w03: string[] = [];
  for (const t of conf) t.cells.forEach((c, i) => { if (c.siteYN !== "Y" && c.final > 0) w03.push(`${t.name} / ${p.blocks[i].name}: 사이트 ${c.siteYN || "빈칸"}, 확정 ${fmtG(c.final)}`); });
  if (w03.length) out.push(check("P-W03", "warn", "사이트 N인데 확정값이 있는 칸 (확정값을 따름)", w03));
  const unconf = T.filter((t) => !t.confirmed);
  if (unconf.length) out.push(check("P-W04", "warn", `사이트 미확정 극장 ${unconf.length}곳은 후보에서 뺍니다`, unconf.map((t) => `${t.name} (상태 ${t.status || "빈칸"})`)));
  const w05: string[] = [];
  p.blocks.forEach((b, i) => {
    const hq = T.filter((t) => t.cells[i].hqYN === "Y").length, st = T.filter((t) => t.cells[i].siteYN === "Y").length;
    if (b.hqN != null && b.hqN !== hq) w05.push(`${b.name}: 본사${b.hqN} / 실제 Y ${hq}`);
    if (b.siteN != null && b.siteN !== st) w05.push(`${b.name}: 사이트${b.siteN} / 실제 Y ${st}`);
  });
  if (w05.length) out.push(check("P-W05", "warn", "머리글의 본사·사이트 숫자와 실제 Y 개수가 다릅니다", w05));
  const seen = new Set(T.map((t) => ctx.match(t.name).site?.code).filter(Boolean));
  const missing = ctx.theaters.filter((t) => !seen.has(t.code)).map((t) => `${t.name}(경품운영 ${t.op || "—"})`);
  if (missing.length) out.push(check("P-W06", "warn", `앱 극장 중 운영계획에 없는 극장 ${missing.length}곳`, missing));
  const fresh = [...new Set(p.blocks.filter((b) => b.step === 4).map((b) => b.base))];
  if (!ctx.hasIndex) out.push(check("P-W09", "warn", "올린 실적이 없어 영화 이름을 실적과 맞추지 못했습니다. 실적을 먼저 올리면 정확해집니다"));
  if (fresh.length) out.push(check("P-W07", "warn", `신작 ${fresh.length}편: 대상영화 연결 필요 (실적에 없는 제목)`, fresh));
  if (ctx.uploadedWeeks?.includes(ctx.yearWeek)) out.push(check("P-W08", "warn", `같은 적용 주차(${ctx.yearWeek}) 운영계획이 이미 있습니다. 저장하면 이 파일이 기준이 됩니다`));
  if (ctx.held?.size) {
    const w10: string[] = [];
    for (const t of conf) {
      const code = ctx.match(t.name).site?.code;
      if (!code) continue;
      const fmts = new Set(p.blocks.filter((b, i) => b.fmtDetail !== "일반" && t.cells[i].final > 0).map((b) => b.fmtDetail));
      for (const f of fmts) if (!ctx.held.has(`${code}|${f}`)) w10.push(`${t.name} ${f}`);
    }
    if (w10.length) out.push(check("P-W10", "warn", "운영계획에서 특별관 영화가 확정됐는데 특별관 보유 목록에 없는 극장", w10));
  }
  return out;
}
