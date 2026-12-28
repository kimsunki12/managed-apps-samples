// 기준정보 업로드 변환 결과를 parse_preview.py 결과와 비교 (개발용). 실행: npx tsx scripts/verify_master.ts [F 경로]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "../src/lib/allocate";
import { parseCsvGrid, parseCsvObjects, toCsv } from "../src/lib/upload/csv";
import { diffHalls, formatChecks, parseFormats, parseQty, qtyChecks } from "../src/lib/upload/formats";
import { isoWeek, nextWeekOf, siteMatcher, stripTokens, weekRange, type SiteRef } from "../src/lib/upload/normalize";
import { buildMovieIndex, matchMovies, parsePlan, planChecks, planRows, planStats, showingOf } from "../src/lib/upload/plan";
import { dailyRows, hallDraft, parseSales, salesChecks, salesPeriod, salesStats, summarize, summaryRows } from "../src/lib/upload/sales";
import { readGrid } from "../src/lib/upload/xlsx";

const F = process.argv[2] ?? "./files";
let fails = 0;
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
const eq = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(canon(got)) === JSON.stringify(canon(want));
  if (!ok) fails++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}: ${JSON.stringify(got)}${ok ? "" : `  (기대 ${JSON.stringify(want)})`}`);
};

const theaters: SiteRef[] = parseCsvObjects(readFileSync(join(F, "engine", "theaters.csv"), "utf8")).map((t) => ({ code: t.SiteCode, name: t.Name, op: t.EventOp }));
const rules = Object.fromEntries(parseCsvObjects(readFileSync(join(F, "engine", "rules.csv"), "utf8")).map((r) => [r.Title, r.RuleValue]));
const match = siteMatcher(theaters, stripTokens(rules.SITE_NAME_STRIP));
const codeOf = (n: string) => match(n).site?.code ?? "";
eq("앱 극장 수", theaters.length, 179);

// ---------- 운영계획 ----------
const planFile = join(F, "fabrikam_data", "스크린운영계획_본사_20261105.xlsx");
const ps = readGrid(readFileSync(planFile), planFile);
console.log(`\n[운영계획] 시트 '${ps.sheet}' ${ps.rows.length}행, 읽기 ${ps.ms.toFixed(0)}ms`);
const plan = parsePlan(ps.rows, ["03"]);
eq("행 x 열", [plan.nRows, plan.nCols], [184, 162]);
eq("소계 열", plan.formats.map((f) => `${f.name}(${f.n})`), ["일반(20)", "4DX(4)", "SCREENX(2)"]);
eq("건너뛴 행", plan.skipped, [{ row: 4, why: "합계" }]);
eq("형식 검사", plan.formatChecks.map((c) => c.code), []);

// ---------- 실적 ----------
const salesFile = join(F, "fabrikam_data", "영화별종합실적_20261105135106.xlsx");
const ss = readGrid(readFileSync(salesFile), salesFile);
console.log(`\n[실적] 시트 '${ss.sheet}' ${ss.rows.length}행, 읽기 ${ss.ms.toFixed(0)}ms`);
const t0 = performance.now();
const sales = parseSales(ss.rows);
console.log(`변환 ${(performance.now() - t0).toFixed(0)}ms`);
eq("전체 행", sales.nRows, 39837);
eq("데이터 행 / 합친 뒤", [sales.recs.length, sales.merged.length], [39835, 39834]);
eq("위 값 채움", sales.filled, { 사이트: 35248, 영화명: 39612, 영화종류: 39526, "영화명(상품)": 39441, 일자: 310 });
eq("숫자 빈 칸", sales.blankNum, { 객석률: 1, 기술서비스금액: 1, 공간서비스금액: 1, ATP: 1 });
eq("중복", sales.dups.map((d) => [d.key[0], d.key[1], d.key[4], d.rows]), [["2026-10-19", "Fabrikam 영등포타임스퀘어", "흐르는 여정(프리미어 무대인사)", [39836, 39837]]]);
eq("묶음 / 끊김 / 다종류", [sales.nRuns, sales.splitRuns, sales.multiKind], [4600, 0, 0]);
const st = salesStats(sales);
eq("기간", [st.from, st.to, st.days], ["2026-10-07", "2026-10-27", 21]);
eq("극장/영화/상품/종류", [st.sites, st.movies, st.products, Object.keys(st.kinds).length], [176, 223, 394, 14]);
eq("태그 행", st.tagRows, 1170);

// ---------- 영화 맞추기 ----------
const idx = buildMovieIndex(sales.merged.map((r) => ({ product: r.product, movie: r.movie, tickets: r.v["관객수"] })));
matchMovies(plan.blocks, idx);
const pst = planStats(plan);
eq("극장 / 상태", [pst.theaters, pst.byStatus], [180, { "03": 171, "01": 9 }]);
eq("영화 묶음 / 행", [pst.blocks, pst.rows], [26, 4680]);
eq("Showing", pst.showing, { Y: 2194, 미확정: 48, N: 2438 });
eq("영화 단계", pst.steps, { "1": 14, "3": 4, "4": 8 });
eq("기본 제목 / 연결", [pst.bases, pst.linked], [19, 18]);
eq("신작 묶음", plan.blocks.filter((b) => b.step === 4).map((b) => b.name), [
  "모자 쓴 고양이(더빙)", "모자 쓴 고양이(자막)", "명탐정 코난-30호 살인 사건(더빙)", "명탐정 코난-30호 살인 사건(자막)",
  "낮과 밤은 서로에게", "와일드 호스 나인", "잠들 수 없는 집", "극장판 체인소 맨-레제편(SCREENX 2D)",
].sort((a, b) => plan.blocks.findIndex((x) => x.name === a) - plan.blocks.findIndex((x) => x.name === b)));
const unconf = plan.theaters.filter((t) => !t.confirmed).map((t) => t.name);
console.log("  상태 01 극장:", unconf.join(", "));
const sum100 = plan.theaters.filter((t) => t.confirmed && Math.abs(t.cells.reduce((a, c) => a + c.final, 0) - 100) <= 0.15).length;
eq("확정 합 100", sum100, 171);

// ---------- 극장 이름 ----------
const pm = plan.theaters.map((t) => match(t.name));
eq("운영계획 극장 맞춤", `${pm.filter((m) => m.how).length}/${pm.length}`, "178/180");
eq("운영계획 원문 일치", pm.filter((m) => m.how === "원문 일치").length, 3);
eq("운영계획 안 맞음", plan.theaters.filter((t) => !match(t.name).how).map((t) => t.name), ["Fabrikam Salon나주리버파크", "Fabrikam Salon상무센트럴자이"]);
console.log("  비슷한 이름:", plan.theaters.filter((t) => !match(t.name).how).map((t) => `${t.name} → ${match(t.name).near.map((s) => s.name).join(", ")}`).join(" / "));
const salesSites = [...new Set(sales.merged.map((r) => r.site))];
const sm = salesSites.map((s) => match(s));
eq("실적 극장 맞춤", `${sm.filter((m) => m.how).length}/${sm.length}`, "175/176");
eq("실적 원문 일치", sm.filter((m) => m.how === "원문 일치").length, 3);
eq("실적 안 맞음", salesSites.filter((s) => !match(s).how), ["Fabrikam Salon상무센트럴자이"]);

// ---------- 정리 CSV 비교 ----------
const planOut = planRows(plan, codeOf, "2026-11-05", "");
const planWant = parseCsvGrid(readFileSync(join(F, "fabrikam_master", "parse_preview_screenplan.csv"), "utf8")).slice(1);
const cmpRows = (label: string, got: unknown[][], want: string[][], numeric: boolean) => {
  let bad = 0;
  const n = Math.max(got.length, want.length);
  for (let i = 0; i < n; i++) {
    const g = (got[i] ?? []).map((x) => (x == null ? "" : String(x)));
    const w = want[i] ?? [];
    const same = g.length === w.length && g.every((x, j) => x === w[j] || (numeric && x !== "" && w[j] !== "" && Number(x) === Number(w[j])));
    if (!same) {
      if (bad < 3) console.log(`   ${i + 2}줄 다름\n     앱  ${g.join(",")}\n     기준 ${w.join(",")}`);
      bad++;
    }
  }
  eq(`${label} 행 수`, got.length, want.length);
  eq(`${label} 다른 행`, bad, 0);
};
cmpRows("운영계획 CSV", planOut, planWant, false);
const seatBy = new Map(parseCsvObjects(readFileSync(join(F, "engine", "theaters.csv"), "utf8")).map((t) => [t.SiteCode, t.Seats ? Number(t.Seats) : null]));
const planSeats = planRows(plan, codeOf, "2026-11-05", "", (c) => seatBy.get(c) ?? null);
eq("운영계획 CSV + Seats 앞 17열 같음", planSeats.every((r, i) => r.length === 18 && r.slice(0, 17).every((v, j) => v === planOut[i][j])), true);
eq("Seats 있는 극장", new Set(planSeats.filter((r) => r[17] !== "").map((r) => r[3])).size, plan.theaters.filter((t) => seatBy.get(codeOf(t.name)) != null).length);
const per = salesPeriod(sales.dates, 7)!;
eq("7일 기간", per, { first: "2026-10-21", last: "2026-10-27", days: 7 });
const sumAll = summarize(sales.merged, per.first, per.last, true);
const sumWant = parseCsvGrid(readFileSync(join(F, "fabrikam_master", "parse_preview_sales_summary.csv"), "utf8")).slice(1);
cmpRows("실적 요약 CSV(포맷 행 포함)", summaryRows(sumAll, per.first, per.last, codeOf), sumWant, true);
const byG: Record<string, number> = {};
sumAll.forEach((r) => (byG[r.group] = (byG[r.group] ?? 0) + 1));
eq("요약 묶음별", byG, { 전체: 2235, 일반: 2117, "4DX": 106, SCREENX: 69, "ULTRA 4DX": 23, IMAX: 1 });
eq("요약 '전체'만 (앱 기본 저장)", summarize(sales.merged, per.first, per.last, false).length, 2235);
const daily = dailyRows(sales.merged, codeOf);
eq("일자별 행", daily.length, 39834);
const dailyCsv = toCsv(["a"], daily);
console.log(`  일자별 CSV 크기 ${(dailyCsv.length / 1e6).toFixed(2)}M 글자`);

// ---------- 앱 엔진 CSV 읽기 (버그 1) ----------
const planCsv = toCsv(
  ["PlanDate", "YearWeek", "Site", "SiteCode", "SiteStatus", "MovieRaw", "Movie", "Version", "Format", "Rating", "HqYN", "SiteYN", "HqValue", "AiValue", "SiteValue", "FinalValue", "Showing"],
  planOut,
);
const back = parseCsv(planCsv);
eq("parseCsv 운영계획 행", back.length, 4680);
eq("parseCsv 쉼표 영화명", back.filter((r) => r.MovieRaw === "수능, 출제의 비밀").length, 180);
eq("parseCsv 열 수 유지", back.every((r) => Object.keys(r).length === 17 && ["Y", "N", "미확정"].includes(r.Showing)), true);
eq("parseCsv 따옴표·줄바꿈", parseCsv('A,B\r\n"x, ""y""",2\n"a\nb",3\n'), [{ A: 'x, "y"', B: "2" }, { A: "a\nb", B: "3" }]);

// ---------- 검사 ----------
const pc = planChecks(plan, { match, theaters, tol: 0.15, yearWeek: nextWeekOf("2026-11-05"), hasIndex: true });
console.log("\n[운영계획 검사]");
pc.forEach((c) => console.log(`  ${c.code} ${c.level} ${c.count} ${c.msg} | ${c.examples.join(" / ")}`));
eq("P-W03", pc.find((c) => c.code === "P-W03")?.count, 2);
eq("P-W04", pc.find((c) => c.code === "P-W04")?.count, 9);
eq("P-W06", pc.find((c) => c.code === "P-W06")?.examples, ["경산(경품운영 X)"]);
eq("P-W01/W02/W05 없음", ["P-W01", "P-W02", "P-W05"].filter((k) => pc.some((c) => c.code === k)), []);
eq("P-W07 신작 편수", pc.find((c) => c.code === "P-W07")?.count, 6);
const sc = salesChecks(sales, { match, theaters, first: per.first, last: per.last, sumDays: 7, today: "2026-11-11", staleDays: 10 });
console.log("\n[실적 검사]");
sc.forEach((c) => console.log(`  ${c.code} ${c.level} ${c.count} ${c.msg} | ${c.examples.join(" / ")}`));
eq("S-W09", sc.find((c) => c.code === "S-W09")?.examples, ["판교"]);
eq("S-W02 칸 수", sc.find((c) => c.code === "S-W02")?.count, 4);
eq("S-W05", sc.find((c) => c.code === "S-W05")?.count, 1);
eq("S-W06 오래됨", !!sc.find((c) => c.code === "S-W06"), true);
eq("S-W04 처음 보는 종류 없음", !!sc.find((c) => c.code === "S-W04"), false);

// ---------- 특별관 초안 ----------
const planShow: { site: string; format: string }[] = [];
for (const t of plan.theaters) plan.blocks.forEach((b, i) => { if (showingOf(t, t.cells[i]) === "Y") planShow.push({ site: t.name, format: b.fmtDetail }); });
const hd = hallDraft(sales.merged.map((r) => ({ site: r.site, kind: r.kind, tickets: r.v["관객수"] })), planShow, codeOf);
const byF: Record<string, number> = {};
hd.forEach((h) => (byF[h.format] = (byF[h.format] ?? 0) + 1));
eq("특별관 초안 극장 / 쌍", [new Set(hd.map((h) => h.code)).size, hd.length], [60, 100]);
eq("특별관 초안 포맷별", byF, { IMAX: 26, "4DX": 38, "ULTRA 4DX": 9, SCREENX: 27 });
const src: Record<string, number> = {};
hd.forEach((h) => (src[h.source] = (src[h.source] ?? 0) + 1));
console.log("  출처:", JSON.stringify(src));

// ---------- 날짜 ----------
eq("적용 주차", [nextWeekOf("2026-11-05"), weekRange(nextWeekOf("2026-11-05"))], ["2026-W46", ["2026-11-09", "2026-11-15"]]);
eq("연말 주차", [nextWeekOf("2026-12-24"), nextWeekOf("2027-01-01")], ["2026-W53", "2027-W01"]);
eq("ISO 주차", [isoWeek("2026-01-01"), isoWeek("2027-01-01"), isoWeek("2025-12-29"), isoWeek("2027-01-04")], ["2026-W01", "2026-W53", "2026-W01", "2027-W01"]);
eq("주차 범위", [weekRange("2026-W01"), weekRange("2026-W53")], [["2025-12-29", "2026-01-04"], ["2026-12-28", "2027-01-03"]]);

// ---------- 특별관 보유·IMC 고정 수량 엑셀 ----------
const fg = parseFormats([["특별관 보유 목록"], [], ["극장명", "포맷", "관 수", "좌석 수"], ["Fabrikam 강변", "4DX, SCREENX", 1, 150], ["용산아이파크몰", "IMAX LASER", "1", "624"], ["Fabrikam 서면", "돌비", 1, 100], ["합계", "", 3, 874], [], ["메모", "무시"]]);
eq("특별관 엑셀 행", fg.items.map((x) => `${x.site}|${x.format}|${x.screens}|${x.seats}`), ["Fabrikam 강변|4DX|1|150", "Fabrikam 강변|SCREENX|1|150", "용산아이파크몰|IMAX|1|624"]);
eq("특별관 모르는 포맷", fg.errors.map((c) => c.code), ["F-E02"]);
const fc = formatChecks(fg.items, codeOf, theaters, new Set([`${codeOf("Fabrikam 강변")}|4DX`, `${codeOf("Fabrikam 강변")}|IMAX`]));
eq("특별관 검사", fc.map((c) => c.code), ["F-W01"]);
const hallItems = fg.items.map((x) => ({ code: codeOf(x.site), format: x.format, screens: x.screens, seats: x.seats, active: true }));
const dh = diffHalls(hallItems, [{ id: 1, code: codeOf("Fabrikam 강변"), format: "4DX", screens: 1, seats: 150, active: true }, { id: 2, code: codeOf("Fabrikam 강변"), format: "SCREENX", screens: 1, seats: 120, active: true }, { id: 3, code: "47", format: "4DX", screens: 1, seats: 100, active: true }]);
eq("특별관 비교 추가/변경/끔/같음", [dh.add.length, dh.change.length, dh.off.length, dh.same.length], [1, 1, 1, 1]);
const ql = parseQty([["극장명", "포맷", "고정 수량", "비고"], ["Fabrikam 강변", "4DX", 300, ""], ["Fabrikam 강변", "SCREENX", "0", "배분 안 함"], ["Fabrikam 서면", "", 50, ""], ["Fabrikam 용산아이파크몰", "IMAX", 1.5, ""]]);
eq("고정 수량 긴 모양", [ql.shape, ql.items.map((x) => `${x.site}|${x.format}|${x.qty}`), ql.errors.map((c) => c.code)], ["long", ["Fabrikam 강변|4DX|300", "Fabrikam 강변|SCREENX|0", "Fabrikam 서면|전체|50"], ["Q-E02"]]);
const qw = parseQty([["극장", "4DX", "SCREENX", "IMAX"], ["Fabrikam 강변", 300, "", null], ["Fabrikam 용산아이파크몰", "", 100, 500]]);
eq("고정 수량 넓은 모양", [qw.shape, qw.items.map((x) => `${x.site}|${x.format}|${x.qty}`)], ["wide", ["Fabrikam 강변|4DX|300", "Fabrikam 용산아이파크몰|SCREENX|100", "Fabrikam 용산아이파크몰|IMAX|500"]]);
const qc = qtyChecks(qw.items, codeOf, theaters, new Set([`${codeOf("Fabrikam 강변")}|4DX`, `${codeOf("Fabrikam 강변")}|SCREENX`]));
eq("고정 수량 검사", qc.map((c) => `${c.code}:${c.count}`), ["Q-W01:2", "Q-W03:1", "Q-W04:3"]);

console.log(fails ? `\n불일치 ${fails}건` : "\n모두 일치");
process.exit(fails ? 1 : 0);
