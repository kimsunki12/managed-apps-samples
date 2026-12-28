// Fabrikam 11/17 회신 자료 확인 + seed JSON 만들기 (개발용). 실행: npx tsx scripts/verify_1117.ts [files 경로]
// - (IMC팀) 특별관 포스터_극장별 수량.xlsx → seed/imc_fixed.json, seed/theater_formats.json (블록 합계 확인)
// - 스크린운영계획(본사)_20261116.xlsx → 운영계획 파서로 읽고 영화·극장 수·검사 결과 출력
// - 담당자A_1117_본문.txt 명단 → seed/dept_members.json
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsvObjects } from "../src/lib/upload/csv";
import { parseImcBlocks } from "../src/lib/upload/formats";
import { nextWeekOf, siteMatcher, stripTokens, weekRange, type SiteRef } from "../src/lib/upload/normalize";
import { parsePlan, planChecks, planStats } from "../src/lib/upload/plan";
import { readGrid } from "../src/lib/upload/xlsx";
import { THEATERS } from "../src/data/theaters_mock";
import { planNeed, salesFreshness } from "../src/lib/freshness";
import { remindConfig } from "../src/lib/upload/config";

const F = process.argv[2] ?? "./files";
const D = join(F, "fabrikam_data", "20261117_현업회신");
const OUT = join(F, "fabrikam-prize-ops-wt", "seed");
let fails = 0;
const eq = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}: ${JSON.stringify(got)}${ok ? "" : `  (기대 ${JSON.stringify(want)})`}`);
};

const spTheaters: SiteRef[] = parseCsvObjects(readFileSync(join(F, "engine", "theaters.csv"), "utf8")).map((t) => ({ code: t.SiteCode, name: t.Name, op: t.EventOp }));
const rules = Object.fromEntries(parseCsvObjects(readFileSync(join(F, "engine", "rules.csv"), "utf8")).map((r) => [r.Title, r.RuleValue]));
const strip = stripTokens(rules.SITE_NAME_STRIP);
const match = siteMatcher(spTheaters, strip);
const mockMatch = siteMatcher(THEATERS.map((t) => ({ code: t.code, name: t.name, op: t.op })), strip);
const nameOf = new Map(spTheaters.map((t) => [t.code, t.name]));
const opOf = new Map(spTheaters.map((t) => [t.code, t.op]));

// ---------- IMC 표 ----------
const imcFile = join(D, "(IMC팀) 특별관 포스터_극장별 수량.xlsx");
const g = readGrid(readFileSync(imcFile), imcFile);
const imc = parseImcBlocks(g.rows, 2);
console.log(`\n[IMC 표] 시트 '${g.sheet}' ${g.rows.length}행 · 머리글 ${imc.headRow + 1}행`);
imc.errors.forEach((c) => console.log(`  ${c.code} ${c.level} ${c.msg} | ${c.examples.join(" / ")}`));
imc.warns.forEach((c) => console.log(`  ${c.code} ${c.level} ${c.msg} | ${c.examples.join(" / ")}`));
eq("오류", imc.errors.length, 0);
eq("블록", imc.blocks.map((b) => `${b.title}→${b.format}`), ["IMAX→IMAX", "4DX→4DX", "SX→SCREENX"]);
eq("블록별 극장 수", imc.blocks.map((b) => b.rows), [26, 37, 34]);
eq("블록별 포스터 합", imc.blocks.map((b) => b.qty), [9675, 7000, 7000]);
eq("합계 줄 포스터", imc.blocks.map((b) => b.total?.qty ?? null), [9675, 7000, 7000]);
eq("블록별 좌석 합", imc.blocks.map((b) => b.seats), imc.blocks.map((b) => b.total?.seats ?? null));

const how: Record<string, number> = {};
const unmatched: string[] = [], fixed: string[] = [], mockDiff: string[] = [];
const code = new Map<string, string>();
for (const n of [...new Set(imc.qty.map((q) => q.site))]) {
  const m = match(n);
  how[m.how || "안 맞음"] = (how[m.how || "안 맞음"] ?? 0) + 1;
  if (!m.site) { unmatched.push(`${n} (비슷한 이름: ${m.near.map((s) => s.name).join(", ") || "없음"})`); continue; }
  code.set(n, m.site.code);
  if (m.how !== "원문 일치") fixed.push(`${n} → ${m.site.name} (${m.how})`);
  if (mockMatch(n).site?.code !== m.site.code) mockDiff.push(`${n}: SP ${m.site.code} / 앱 목업 ${mockMatch(n).site?.code ?? "없음"}`);
}
console.log("  이름 맞춤:", JSON.stringify(how));
console.log("  자동 연결:", fixed.join(" / ") || "없음");
eq("연결 안 된 이름", unmatched, []);
eq("SP 목록과 앱 목업(theaters_mock) 연결 차이", mockDiff, []);
const notO = imc.qty.filter((q) => code.has(q.site) && opOf.get(code.get(q.site)!) !== "O").map((q) => `${q.format} ${nameOf.get(code.get(q.site)!)}(${opOf.get(code.get(q.site)!)})`);
console.log(`  경품운영 O 아닌 극장 ${notO.length}곳: ${notO.join(", ")}`);

const dupKey = new Set<string>();
const dups: string[] = [];
for (const q of imc.qty) {
  const k = `${code.get(q.site)}|${q.format}`;
  if (dupKey.has(k)) dups.push(`${q.format} ${q.site}`);
  dupKey.add(k);
}
eq("같은 극장·포맷 중복", dups, []);

const seats = new Map(imc.halls.map((h) => [`${h.site}|${h.format}`, h.seats]));
const formats = imc.qty.filter((q) => code.has(q.site)).map((q) => {
  const c = code.get(q.site)!;
  return { Title: `${nameOf.get(c)} ${q.format}`, SiteCode: c, Format: { Value: q.format }, ScreenCount: null, FormatSeats: seats.get(`${q.site}|${q.format}`) ?? null, IsActive: true, FormatNote: "" };
});
const fixedQty = imc.qty.filter((q) => code.has(q.site)).map((q) => {
  const c = code.get(q.site)!;
  return { Title: `${nameOf.get(c)} ${q.format}`, SiteCode: c, Format: { Value: q.format }, FixedQty: q.qty, IsActive: true, QtyNote: "" };
});
const sumBy = (xs: { Format: { Value: string }; FixedQty: number }[]) =>
  xs.reduce<Record<string, number>>((a, x) => ((a[x.Format.Value] = (a[x.Format.Value] ?? 0) + x.FixedQty), a), {});
eq("seed IMCFixedQty 행 / 포맷별 합", [fixedQty.length, sumBy(fixedQty)], [97, { IMAX: 9675, "4DX": 7000, SCREENX: 7000 }]);
eq("seed TheaterFormats 행 / 좌석 빈 칸", [formats.length, formats.filter((f) => f.FormatSeats == null).length], [97, 0]);

// ---------- 운영계획 11/16 ----------
const planFile = join(D, "스크린운영계획(본사)_20261116.xlsx");
const ps = readGrid(readFileSync(planFile), planFile);
console.log(`\n[운영계획 11/16] 시트 '${ps.sheet}' ${ps.rows.length}행 · 읽기 ${ps.ms.toFixed(0)}ms`);
const plan = parsePlan(ps.rows, ["03"]);
const st = planStats(plan);
const yw = nextWeekOf("2026-11-16");
console.log(`  행 x 열 ${plan.nRows} x ${plan.nCols} · 적용 주차 ${yw} (${weekRange(yw)?.join(" ~ ")})`);
console.log(`  소계 열: ${plan.formats.map((f) => `${f.name}(${f.n})`).join(", ")}`);
console.log(`  극장 ${st.theaters}곳 · 상태 ${JSON.stringify(st.byStatus)} · 영화 묶음 ${st.blocks}개 · 행 ${st.rows}`);
console.log(`  건너뛴 행: ${JSON.stringify(plan.skipped)}`);
const byFmt = plan.blocks.reduce<Record<string, number>>((a, b) => ((a[b.fmt || "일반"] = (a[b.fmt || "일반"] ?? 0) + 1), a), {});
const bases = new Set(plan.blocks.map((b) => b.name.replace(/\((더빙|자막|[^)]*(2D|3D|4DX|SCREENX|IMAX)[^)]*)\)$/i, "").trim()));
console.log(`  영화 묶음 포맷별: ${JSON.stringify(byFmt)} · 제목 기준 ${bases.size}편`);
console.log(`  4DX·SCREENX·IMAX 묶음: ${plan.blocks.filter((b) => /4DX|SCREENX|IMAX/i.test(`${b.fmt} ${b.fmtDetail} ${b.name}`)).map((b) => `${b.name}[${b.fmt}]`).join(", ") || "없음"}`);
eq("형식 검사(P-F)", plan.formatChecks.map((c) => c.code), []);
const pc = planChecks(plan, { match, theaters: spTheaters, tol: 0.15, yearWeek: yw, hasIndex: false });
pc.forEach((c) => console.log(`  ${c.code} ${c.level} ${c.count} ${c.msg} | ${c.examples.slice(0, 6).join(" / ")}`));
eq("오류 검사", pc.filter((c) => c.level === "error").map((c) => c.code), []);
const pm = plan.theaters.map((t) => match(t.name));
console.log(`  극장 이름 맞춤 ${pm.filter((m) => m.how).length}/${pm.length} · 안 맞음: ${plan.theaters.filter((t) => !match(t.name).how).map((t) => t.name).join(", ") || "없음"}`);

// ---------- 부서 명단 ----------
const bodyFile = readdirSync(D).find((f) => /본문\.txt$/.test(f))!;
const lines = readFileSync(join(D, bodyFile), "utf8").split(/\r?\n/).map((l) => l.trim());
const section = (title: RegExp, dept: string) => {
  const s = lines.findIndex((l) => title.test(l));
  const out: { name: string; email: string; dept: string }[] = [];
  for (let i = s + 1; i < lines.length && !/^■|^관련 문의/.test(lines[i]); i++) {
    if (/^[\w.+-]+@contoso\.net$/i.test(lines[i]) && /^[가-힣]{2,4}$/.test(lines[i - 1])) out.push({ name: lines[i - 1], email: lines[i].toLowerCase(), dept });
  }
  return out;
};
const people = [...section(/콘텐츠운영팀_부서별 사용자 명단/, "콘텐츠운영"), ...section(/IMC팀_부서별 사용자 명단/, "IMC")];
const members = people.map((p) => ({
  Title: p.name, MemberEmail: p.email, Departments: [{ Value: p.dept }], DefaultDepartment: { Value: p.dept }, FabrikamEmpId: "",
  MemberType: { Value: "구성원" }, IsActive: true, Source: { Value: "수동" },
  MemberNote: `Fabrikam 11/17 메일 명단 (${p.dept === "IMC" ? "IMC팀" : "콘텐츠운영팀"})${p.name === "담당자F" ? " · 운영계획 업로드 알림 담당" : ""} · 월드ID 미수령`,
}));
console.log(`\n[부서 명단]`);
eq("인원 (콘텐츠운영 / IMC)", [people.filter((p) => p.dept === "콘텐츠운영").length, people.filter((p) => p.dept === "IMC").length], [13, 3]);
eq("이메일 중복", people.length - new Set(people.map((p) => p.email)).size, 0);

// ---------- 실적 D-1 · 업로드 알림 ----------
console.log(`\n[실적 D-1 · 업로드 알림]`);
eq("D-1 최신 / 2일 늦음", [salesFreshness("2026-11-16", "2026-11-17"), salesFreshness("2026-11-14", "2026-11-17").lag], [{ stale: false, lag: 0, expected: "2026-11-16" }, 2]);
const rc = remindConfig({});
eq("알림 기본값", [rc.day, rc.time, rc.label, rc.fallback.length], [5, "15:00", "매주 금요일 15:00 · 담당자F", 3]);
eq("알림 규칙 읽기", (({ day, time }) => [day, time])(remindConfig({ UPLOAD_REMIND_DAY: "목요일", UPLOAD_REMIND_TIME: "오후 2시 30분" })), [4, "14:30"]);
const ups = [{ kind: "운영계획", status: "완료", yearWeek: "2026-W47" }];
const need = (u: typeof ups, d: string, t: string) => (({ week, overdue, has }) => [week, overdue, has])(planNeed(u, d, t, 5, "15:00"));
eq("화 10:00 · W47 있음 → 다음 11/20 W48 대상", need(ups, "2026-11-17", "10:00"), ["2026-W48", false, false]);
eq("금 14:59 → 아직 안 밀림", need(ups, "2026-11-20", "14:59"), ["2026-W48", false, false]);
eq("금 15:00 → W48 밀림", need(ups, "2026-11-20", "15:00"), ["2026-W48", true, false]);
eq("토 → W48 밀림", need(ups, "2026-11-21", "09:00"), ["2026-W48", true, false]);
eq("11/16 파일 올림(W48) → 다음 11/27 W49 대상", need([...ups, { kind: "운영계획", status: "완료", yearWeek: yw }], "2026-11-20", "16:00"), ["2026-W49", false, false]);
eq("11/19 목 · W48 만 있음 → 이미 올림 (11/19 실앱 확인)", need([{ kind: "운영계획", status: "완료", yearWeek: "2026-W48" }], "2026-11-19", "10:00"), ["2026-W48", false, true]);
eq("취소된 업로드는 없는 것으로", need([{ ...ups[0], status: "취소" }], "2026-11-17", "10:00"), ["2026-W47", true, false]);

mkdirSync(OUT, { recursive: true });
const write = (name: string, rows: unknown[]) => {
  writeFileSync(join(OUT, name), JSON.stringify(rows, null, 2) + "\n", "utf8");
  console.log(`  저장 ${join(OUT, name)} (${rows.length}행)`);
};
console.log("");
write("imc_fixed.json", fixedQty);
write("theater_formats.json", formats);
write("dept_members.json", members);
console.log(fails ? `\n${fails}개 다름` : "\n모두 일치");
process.exit(fails ? 1 : 0);
