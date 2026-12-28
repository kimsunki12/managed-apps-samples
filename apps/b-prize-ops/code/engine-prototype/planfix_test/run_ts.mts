// 앱 엔진 (src/lib/allocate.ts) 으로 cases.json 실행 → ts_out.json
// 실행: cd <worktree> && npx tsx <이 파일>
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import type { PlanRow, SalesRow } from "../../fabrikam-prize-ops-cdx/src/lib/allocate.ts";
import type { Theater } from "../../fabrikam-prize-ops-cdx/src/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = process.env.ALLOC_TS ?? join(HERE, "..", "..", "fabrikam-prize-ops-cdx", "src", "lib", "allocate.ts");
const { encodeAllocQ, findQuestions, parseCsv } = (await import(pathToFileURL(ENGINE).href)) as typeof import("../../fabrikam-prize-ops-cdx/src/lib/allocate.ts");
const FILES = join(HERE, "..", "..");
const DATA: Record<string, Record<string, string>> = {
  sales: { main: join(FILES, "fabrikam_master", "parse_preview_sales_summary.csv"), nofg: join(HERE, "sales_nofg.csv") },
  plan: { main: join(FILES, "fabrikam_master", "parse_preview_screenplan.csv"), seats: join(HERE, "plan_seats.csv"), noclay: join(HERE, "plan_noclay.csv") },
  theaters: { main: join(FILES, "engine", "theaters.csv"), noseats: join(HERE, "theaters_noseats.csv") },
};
const read = (p: string) => parseCsv(readFileSync(p, "utf8"));
const n = (v: string) => (v.trim() === "" ? null : Number(v));
const toTheater = (t: SalesRow): Theater => ({
  name: t.Name, code: t.SiteCode, kind: t.Operation as Theater["kind"], team: t.SalesTeam, region: t.Region, capa: t.Capa, op: t.EventOp,
  seats: n(t.Seats), min: n(t.MinQty), max: n(t.MaxQty), minEx: n(t.MinQtyExclusive), maxEx: n(t.MaxQtyExclusive), note: t.Note,
});
const cache = new Map<string, unknown[]>();
function load(kind: string, key: string) {
  const k = `${kind}:${key}`;
  if (!cache.has(k)) {
    const rows = read(DATA[kind][key]);
    cache.set(k, kind === "theaters" ? rows.map(toTheater) : rows);
  }
  return cache.get(k)!;
}
const baseRules = Object.fromEntries(read(join(HERE, "rules_qcard.csv")).map((r) => [r.Title, r.RuleValue]));

interface Case {
  id: string; movie: string; type: string; qty: number; format: string | null; formatDict: boolean;
  plan: string; theaters: string; sales: string; rules: Record<string, string>; override: Record<string, string> | null;
  salesRef: string; planRef: string;
}
const cases = JSON.parse(readFileSync(join(HERE, "cases.json"), "utf8")) as Case[];
const out: unknown[] = [];
for (const c of cases) {
  const ev = { movie: c.movie, type: c.type, qty: c.qty, ...(c.format != null ? { format: c.format } : {}) };
  const plan = c.plan === "none" ? null : c.plan === "empty" ? [] : (load("plan", c.plan) as PlanRow[]);
  const rules = { ...baseRules, ...c.rules };
  const fq = findQuestions(ev, load("theaters", c.theaters) as Theater[], load("sales", c.sales) as SalesRow[], rules, plan, c.override ?? undefined);
  const r = fq.base;
  if (!r.ok) { out.push({ id: c.id, ok: false, error: r.error }); continue; }
  const ask = fq.ask.map((q) => q.key);
  const auto = fq.auto.map((q) => q.key);
  out.push({
    id: c.id, ok: true, mode: r.mode, planFound: r.planFound, planSites: r.planSites, withSales: r.withSales, poolSize: r.pool.length,
    codes: r.sites.map((s) => s.code), names: r.sites.map((s) => s.name), qtys: r.sites.map((s) => s.qty), reasons: r.sites.map((s) => s.reason.join("; ")),
    planShare: r.sites.map((s) => s.metrics.PlanShare), score: r.sites.map((s) => s.metrics.Score),
    salesShowing: (r as { salesShowing?: number }).salesShowing ?? null, total: r.total, warnings: r.warnings, choices: r.choices, ask, auto,
    qopts: Object.fromEntries([...fq.ask, ...fq.auto].map((q) => [q.key, q.options.map((o) => ({
      value: o.value, added: o.added, removed: o.removed, ok: o.result.ok,
      mode: o.result.ok ? o.result.mode : null, codes: o.result.ok ? o.result.sites.map((s) => s.code) : [], qtys: o.result.ok ? o.result.sites.map((s) => s.qty) : [],
    }))])),
    allocq: encodeAllocQ({ v: 1, sales: c.salesRef, plan: plan ? c.planRef : "", choices: r.choices, ask, auto, answered: {} }),
  });
}
writeFileSync(join(HERE, process.env.TS_OUT ?? "ts_out.json"), JSON.stringify(out, null, 1), "utf8");
console.log(out.length, "cases -> ts_out.json");
