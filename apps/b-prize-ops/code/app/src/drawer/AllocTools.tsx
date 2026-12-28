// 배분 탭 도구: 엑셀로 반영 · SCREENX 콘텐츠 · 고정 두고 다시 계산 · 상영/특별관 확인 (Alloc.tsx 에서 씀)
import { useEffect, useMemo, useState } from "react";
import type { AllocRow, PrizeEvent, Theater } from "../types";
import type { Grid } from "../lib/upload/normalize";
import { getRules, rule } from "../lib/rules";
import { splitKeys } from "../data/fields";
import {
  FIXED_MODE, formatSet, matchMovie, movieKey, normFormat, parseAllocQ, simulate,
  type Choices, type FixedQtyRow, type HallRow, type PlanRow, type RuleMap, type SalesRow, type SimExtra,
} from "../lib/allocate";
import { loadQFiles, locksOf, pickQFiles, rebalanceOpt, replaceAi, simEventOf } from "../lib/qcard";
import { rebalance, type RebalanceOpt } from "../lib/rebalance";
import { loadHalls, loadQty } from "../data/master";
import { XL_HEAD, XL_ORIGIN, XL_TSV, aiLeft, allocMode, fixedOutside, gridFromText, parseAllocGrid, readAllocFile, squash, type XlPick } from "../lib/excelAlloc";
import { IMC_SX_MOCK } from "../data/imcSxMock";

const n = (v: number) => v.toLocaleString();
const msg = (x: unknown) => (x as Error)?.message ?? String(x);
export const ruleMapNow = (): RuleMap => Object.fromEntries(getRules().map((r) => [r.key, r.value]));
export const eligibleOp = (t: Theater) => splitKeys(rule("ELIGIBLE_EVENT_OP")).includes(t.op);
type SiteRef = { name: string; code?: string };
// 기준정보 제목은 "오리 SCREENX" 처럼 포맷이 붙어 있음 → 이름으로 맞출 때 뺌
const bareSite = (s: unknown) => squash(String(s ?? "").replace(/\s*(ULTRA\s*4DX|4DX|IMAX|SCREENX|SX)\s*$/i, ""));

// ---------- 배분 입력 (실적·운영계획 파일, IMC 표) ----------
export interface SxSeat { code: string; name: string; seats: number }
export interface ImcExtra { fixed: FixedQtyRow[] | null; halls: HallRow[] | null; sxSeats?: SxSeat[] | null; err?: string }

/** IMC 고정 수량 표(IMCFixedQty)·특별관 보유(TheaterFormats) → simulate extra.fixed·halls + SCREENX 좌석수. 목업은 SCREENX 표만 */
export async function loadImcExtra(live: boolean): Promise<ImcExtra> {
  if (!live) return {
    fixed: IMC_SX_MOCK.map((x) => ({ code: x.code, name: x.name, format: "SCREENX", qty: x.qty, active: true })),
    halls: null,
    sxSeats: IMC_SX_MOCK.map((x) => ({ code: x.code, name: x.name, seats: x.seats })),
  };
  const [q, h] = await Promise.all([
    loadQty().then((l) => ({ l, err: "" }), (x) => ({ l: [], err: `IMC 표를 읽지 못함 · ${msg(x)}` })),
    loadHalls().catch(() => []),
  ]);
  return {
    fixed: q.l.length ? q.l.map((x) => ({ code: x.code, name: x.title, format: x.format, qty: x.qty, active: x.active })) : null,
    halls: h.length ? h.map((x) => ({ code: x.code, name: x.title, format: x.format, active: x.active })) : null,
    sxSeats: h.filter((x) => x.active && normFormat(x.format) === "SCREENX" && (x.seats ?? 0) > 0).map((x) => ({ code: x.code, name: x.title ?? "", seats: x.seats ?? 0 })),
    ...(q.err ? { err: q.err } : {}),
  };
}

export interface SimFiles { sales: SalesRow[]; plan: PlanRow[] | null; choices?: Partial<Choices>; warnings: string[] }
const picked = new Map<string, Promise<{ sales: string; plan: string; warnings: string[] }>>();

/** 배분 때 쓴 실적·운영계획. 배분 기록(AllocQuestions)에 파일이 없으면 시작일 주차 파일을 고름 (pickQFiles) */
export async function qFilesFor(e: PrizeEvent, live: boolean): Promise<SimFiles> {
  const aq = parseAllocQ(e.allocQuestions);
  let sales = aq?.sales ?? "";
  let plan = aq?.plan ?? "";
  const warnings: string[] = [];
  if (live && !sales.trim()) {
    let p = picked.get(e.start);
    if (!p) {
      p = pickQFiles(e.start);
      picked.set(e.start, p);
      p.catch(() => picked.delete(e.start));
    }
    const f = await p;
    sales = f.sales;
    plan = f.plan;
    warnings.push(...f.warnings);
  }
  const f = await loadQFiles(sales, plan, live);
  return { ...f, choices: aq?.choices, warnings };
}

// ---------- 상영·특별관 확인 (검토 10번, 경고만) ----------
export interface SiteChecks {
  // true 상영 · false 미상영 · null 모름 (운영계획 없음)
  showing: (t: SiteRef) => boolean | null;
  // true 보유 · false 없음 · null 확인 안 함 (특별관 건 아님, 보유 목록 없음)
  hall: (t: SiteRef) => boolean | null;
  fmt: string | null;
  plan: PlanRow[] | null;
}

/** 다음 주 운영계획과 특별관 보유 목록(없으면 IMC 표)으로 극장 확인. on = 배분 검수 화면일 때만 읽음 */
export function useSiteChecks(e: PrizeEvent, live: boolean, on: boolean): SiteChecks {
  const fmt = normFormat(e.format) || null;
  const [plan, setPlan] = useState<PlanRow[] | null>(null);
  const [imc, setImc] = useState<ImcExtra | null>(null);

  useEffect(() => {
    setPlan(null);
    if (!on) return;
    let alive = true;
    qFilesFor(e, live).then((f) => { if (alive) setPlan(f.plan); }, () => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, live, e.id, e.start, e.allocQuestions]);

  useEffect(() => {
    setImc(null);
    if (!on || !fmt) return;
    let alive = true;
    loadImcExtra(live).then((x) => { if (alive) setImc(x); }, () => undefined);
    return () => { alive = false; };
  }, [on, live, fmt]);

  const movie = e.fields.MovieTitle || e.title;
  const share = useMemo(() => {
    if (!plan) return null;
    // 배분 엔진(simulate)과 같은 영화명·포맷·극장명 맞춤
    const rm = ruleMapNow();
    const strip = String(rm.SITE_NAME_STRIP ?? "").split(",").filter((p) => p.length);
    const norm = (s: unknown) => strip.reduce((a, tok) => a.split(tok).join(""), String(s ?? "")).trim();
    const pm = matchMovie(plan.map((r) => r.Movie), [movie], "운영계획");
    if (!pm.key) return null;
    let rows = plan.filter((r) => movieKey(r.Movie) === pm.key);
    const fset = formatSet(fmt ?? "", rm);
    const same = fset.size ? rows.filter((r) => fset.has(normFormat(r.Format))) : [];
    if (same.length) rows = same;
    const incl = String(rm.PLAN_STATUS_INCLUDE ?? "").split(",").map((p) => p.trim()).includes("01");
    const byCode = new Map<string, number>();
    const byName = new Map<string, number>();
    for (const r of rows) {
      const st = String(r.Showing ?? "").trim();
      const v = st === "Y" ? Number(r.FinalValue) || 0 : st === "미확정" && incl ? Number(r.HqValue) || 0 : 0;
      const code = String(r.SiteCode ?? "").trim();
      if (code) byCode.set(code, (byCode.get(code) ?? 0) + v);
      if (r.Site) byName.set(norm(r.Site), (byName.get(norm(r.Site)) ?? 0) + v);
    }
    return (t: SiteRef) => ((t.code ? byCode.get(t.code) : undefined) ?? byName.get(norm(t.name)) ?? 0) > 0;
  }, [plan, movie, fmt]);

  const halls = useMemo(() => {
    if (!imc || !fmt) return null;
    const rm = ruleMapNow();
    // 보유 목록이 없으면 IMC 표(수량 > 0) 극장을 보유로 봄 (엔진 특별관 필터와 같음)
    const src: (HallRow | FixedQtyRow)[] = imc.halls ?? imc.fixed?.filter((r) => Number(r.qty) > 0) ?? [];
    const of = (fs: Set<string>) => {
      const ok = src.filter((h) => h.active !== false && fs.has(normFormat(h.format)));
      return ok.length ? { codes: new Set(ok.map((h) => String(h.code ?? "").trim()).filter(Boolean)), names: new Set(ok.map((h) => bareSite(h.name)).filter(Boolean)) } : null;
    };
    const main = of(formatSet(fmt, rm));
    if (!main) return null;
    // IMC 건은 'SCREENX 콘텐츠'(IMC 표 SCREENX 극장)로도 배분 → SCREENX 보유 극장도 특별관 있음으로 봄
    const sx = e.dept === "IMC" && fmt !== "SCREENX" ? of(formatSet("SCREENX", rm)) : null;
    const sets = sx ? [main, sx] : [main];
    return (t: SiteRef) => sets.some((h) => (!!t.code && h.codes.has(t.code)) || h.names.has(bareSite(t.name)));
  }, [imc, fmt, e.dept]);

  return {
    showing: (t) => (share ? share(t) : null),
    hall: (t) => (halls ? halls(t) : null),
    fmt: fmt && e.dept === "IMC" && fmt !== "SCREENX" ? `${fmt}·SCREENX` : fmt,
    plan,
  };
}

export function SiteFlags({ t, ck }: { t: SiteRef; ck: SiteChecks }) {
  const s = ck.showing(t);
  const h = ck.hall(t);
  return (
    <>
      {s === false && <> <span className="tag t-amb" title="다음 주 운영계획에 이 영화 상영 없음">미상영</span></>}
      {h === false && <> <span className="tag t-amb" title={`${ck.fmt} 보유 극장 목록에 없음`}>특별관 없음</span></>}
    </>
  );
}

// ---------- 엑셀로 반영 (추가1 + 사전 합의 통합: 엑셀 입력은 여기 한 곳) ----------
interface XlProps {
  e: PrizeEvent;
  theaters: Theater[];
  rows: AllocRow[];
  excluded: Set<number>;
  ck: SiteChecks;
  bounds: (r: AllocRow) => { lo: number; hi: number | null };
  onReplace: (picks: XlPick[]) => void;
  onFix: (picks: XlPick[]) => void;
  onClose: () => void;
}

export function ExcelImport({ e, theaters, rows, excluded, ck, bounds, onReplace, onFix, onClose }: XlProps) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<{ grid: Grid; name: string; sheet: string } | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const rowAt = new Map(rows.map((r, i) => [r.name, i]));
  const grid = file?.grid ?? (text.trim() ? gridFromText(text) : null);
  const parsed = grid ? parseAllocGrid(grid, theaters, { inRows: (t) => rowAt.has(t.name), eligible: eligibleOp }) : null;
  const target = e.qty ?? 0;
  const picks = parsed?.picks ?? [];
  const mode = parsed && !parsed.errors.length ? allocMode(parsed.sum, target) : null;
  const out = fixedOutside(rows, excluded, picks);
  const rest = target - (parsed?.sum ?? 0) - out.qty;
  const left = aiLeft(rows, excluded, picks);
  const names = new Set(picks.map((p) => p.t.name));
  const drop = rows.filter((r, i) => !excluded.has(i) && !names.has(r.name)).length;
  const fixOver = mode === "fix" && rest < 0;

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    setErr("");
    try {
      const r = await readAllocFile(f);
      setFile({ ...r, name: f.name });
      setText("");
    } catch (x) {
      setFile(null);
      setErr(`파일을 읽지 못함 · ${(x as Error)?.message ?? x}`);
    }
  };
  const copyHead = async () => {
    try {
      await navigator.clipboard.writeText(XL_HEAD.join("\t"));
      setCopied(true);
    } catch {
      setErr("복사 안 됨 · 극장명, 수량, 메모 머리글을 직접 입력");
    }
  };
  const how = (p: XlPick) => {
    const i = rowAt.get(p.t.name);
    if (i == null) return "새로 추가";
    return rows[i].origin === XL_ORIGIN ? "수량 바꿈" : excluded.has(i) ? "복원 후 고정" : "고정으로 바꿈";
  };
  const range = (p: XlPick) => {
    const b = bounds({ name: p.t.name, ai: null, qty: p.qty, reason: "" });
    return b.hi && p.qty > b.hi ? `최대 ${n(b.hi)} 초과` : b.lo > 0 && p.qty < b.lo ? `최소 ${n(b.lo)} 미만` : "";
  };

  let banner: { tone: string; text: string } | null = null;
  if (parsed?.errors.length) banner = { tone: "bad", text: `오류 ${parsed.errors.length}줄 · 고친 뒤 다시 올려 주세요` };
  else if (mode === "empty") banner = { tone: "bad", text: "반영할 줄 없음" };
  else if (mode === "over") banner = { tone: "bad", text: `엑셀 합계 ${n(parsed!.sum)} > 메일 수량 ${n(target)} · ${n(parsed!.sum - target)}장 많아 반영 불가` };
  else if (mode === "replace") banner = { tone: "ok", text: `엑셀 합계 ${n(parsed!.sum)}${target ? " = 메일 수량" : " · 메일 수량 없음"} · 배분표 전체 교체${drop ? ` (엑셀에 없는 ${drop}곳 제외)` : ""}` };
  else if (mode === "fix" && fixOver) banner = { tone: "bad", text: `엑셀 ${n(parsed!.sum)} + 다른 고정 ${n(out.qty)} > 메일 수량 ${n(target)} · 반영 불가` };
  else if (mode === "fix") banner = { tone: "ok", text: `엑셀 합계 ${n(parsed!.sum)} < 메일 수량 ${n(target)} · 엑셀 극장 고정, 남은 ${n(rest)}장 자동 배분${out.n ? ` (다른 고정 ${out.n}곳 ${n(out.qty)}장 유지)` : ""}` };
  const warns = [...(parsed?.warns ?? []), ...(mode === "fix" && !fixOver && rest > 0 && !left ? [`남은 ${n(rest)}장 나눌 AI안 극장 없음 · 반영 후 합계 부족`] : [])];
  const can = !!parsed && !parsed.errors.length && (mode === "replace" || (mode === "fix" && !fixOver));
  const apply = () => {
    if (mode === "replace") onReplace(picks);
    else onFix(picks);
    onClose();
  };

  return (
    <div className="agr-paste">
      <div className="agr-head">
        <span className="ttl">엑셀로 반영 <small>극장명 · 수량 두 칸 (메모 선택) · 사전 합의 수량도 이 양식으로</small></span>
        <span style={{ flex: 1 }} />
        <a className="btn s xl-btn" href={`${import.meta.env.BASE_URL}alloc_template.xlsx`} download="배분표_양식.xlsx">양식 받기</a>
        <button className="btn s" onClick={copyHead}>{copied ? "복사됨" : "양식 복사"}</button>
        <label className="btn s p xl-btn">파일 선택<input type="file" accept=".xlsx,.xls,.csv" hidden onChange={(x) => { const f = x.target.files?.[0]; x.target.value = ""; void pickFile(f); }} /></label>
      </div>
      <p className="agr-desc">합계 = 메일 수량이면 배분표 전체 교체 · 적으면 엑셀 극장 고정 후 나머지 자동 배분 · 많으면 반영 불가. [저장]을 눌러야 반영됩니다.</p>
      {file ? (
        <div className="xl-src">
          <span>파일 <b>{file.name}</b> · {file.sheet}</span>
          <button className="xb" onClick={() => setFile(null)}>지우기</button>
        </div>
      ) : (
        <div className="fl">
          <label>또는 엑셀에서 복사해 붙여넣기 <span>첫 줄 머리글</span></label>
          <textarea rows={5} value={text} placeholder={XL_TSV} onChange={(x) => setText(x.target.value)} />
        </div>
      )}
      {err && <ul className="agr-warn xl-err"><li>{err}</li></ul>}
      {banner && <div className={`xl-mode ${banner.tone}`}>{banner.text}</div>}
      {parsed && parsed.errors.length > 0 && <ul className="agr-warn xl-err">{parsed.errors.map((w, k) => <li key={k}>{w}</li>)}</ul>}
      {warns.length > 0 && <ul className="agr-warn">{warns.map((w, k) => <li key={k}>{w}</li>)}</ul>}
      {picks.length > 0 && (
        <table className="agr-tbl">
          <thead><tr><th>줄</th><th>극장</th><th>영업팀</th><th>수량</th><th>메모</th><th>반영 방법</th></tr></thead>
          <tbody>
            {picks.map((p) => {
              const bad = range(p);
              return (
                <tr key={p.t.name}>
                  <td style={{ color: "var(--mute)" }}>{p.line}</td>
                  <td><b>{p.t.name}</b><SiteFlags t={p.t} ck={ck} />{bad && <> <span className="tag t-amb">{bad}</span></>}</td>
                  <td>{p.t.team || "—"}</td><td><b>{n(p.qty)}</b></td>
                  <td>{p.memo || <span style={{ color: "var(--mute)" }}>엑셀 반영</span>}</td>
                  <td><span className={`tag ${how(p) === "새로 추가" ? "t-gray" : "t-agr"}`}>{how(p)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="agr-act">
        <span className="agr-note">{parsed ? `극장 ${picks.length}곳 · 합계 ${n(parsed.sum)}` : "파일을 고르거나 붙여넣으면 미리보기"}</span>
        <button className="btn s" onClick={onClose}>취소</button>
        <button className="btn s p" disabled={!can} onClick={apply}>{mode === "fix" ? "고정하고 나머지 배분" : "배분표 교체"}</button>
      </div>
    </div>
  );
}

// ---------- SCREENX 콘텐츠 (추가2) ----------
// 배부 극장 = IMC 고정 수량 표의 SCREENX 행. 비율 = 특별관 보유(TheaterFormats) SCREENX 좌석수 × 가중치(규칙 SX_WEIGHTS, 없는 극장 1배).
// 계산은 엔진 고정 수량 방식(simulate FIXED_MODE → scaleToTotal 최대 나머지)에 표 수량 대신 '좌석 × 가중치'를 넣어 씀
const SX = "SCREENX";
export const SX_WEIGHTS_KEY = "SX_WEIGHTS";
export const SX_WEIGHTS_DEFAULT = "용산아이파크몰:2.5, 영등포:1.5, 왕십리:1.5, 홍대:1.5";
// scaleToTotal 은 정수 비율만 받음 → 좌석 × 가중치 × 100
const SX_SCALE = 100;
export const sxRows = (fixed: FixedQtyRow[] | null | undefined) =>
  (fixed ?? []).filter((r) => r.active !== false && normFormat(r.format) === SX && Number(r.qty) > 0);

export interface SxWeight { key: string; label: string; w: number }
/** "용산아이파크몰:2.5, 영등포 1.5" → 극장명(앞부분 일치)·배수. 읽지 못한 항목은 bad */
export function parseSxWeights(v: string) {
  const list: SxWeight[] = [];
  const bad: string[] = [];
  for (const part of v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(.+?)[\s:=]+(\d+(?:\.\d+)?)\s*배?$/);
    if (m && Number(m[2]) > 0 && bareSite(m[1])) list.push({ key: bareSite(m[1]), label: m[1].trim(), w: Number(m[2]) });
    else bad.push(part);
  }
  return { list, bad };
}
export const sxWeightText = (list: SxWeight[]) => list.map((x) => `${x.label} ${x.w}배`).join(", ");

interface SxBaseRow { code: string; name: string; seats: number; w: number }
/** 표 극장마다 SCREENX 좌석수·가중치. 좌석 없는 극장(noSeats)·표에 없는 가중치 극장(unused)도 돌려줌 */
function sxBase(imc: ImcExtra, weights: string) {
  const { list, bad } = parseSxWeights(weights);
  const seatBy = new Map<string, number>();
  for (const s of imc.sxSeats ?? []) {
    if (s.code) seatBy.set(`c:${s.code}`, s.seats);
    seatBy.set(`n:${bareSite(s.name)}`, s.seats);
  }
  const used = new Set<SxWeight>();
  const noSeats: string[] = [];
  const rows: SxBaseRow[] = sxRows(imc.fixed).map((r) => {
    const code = String(r.code ?? "").trim();
    const nm = bareSite(r.name);
    const seats = (code ? seatBy.get(`c:${code}`) : undefined) ?? seatBy.get(`n:${nm}`) ?? 0;
    const hit = list.find((x) => x.key === code || x.key === nm) ?? list.filter((x) => nm.startsWith(x.key)).sort((a, b) => b.key.length - a.key.length)[0];
    if (hit) used.add(hit);
    if (!(seats > 0)) noSeats.push(r.name || code);
    return { code, name: r.name || code, seats, w: hit?.w ?? 1 };
  });
  return { rows, list, bad, unused: list.filter((x) => !used.has(x)).map((x) => x.label), noSeats };
}

/** 좌석 × 가중치 비율로 qty 배분. 사전 합의·직접 추가·고정 행(locks)은 그대로 두고 남은 수량만 나눔 */
export function sxSimulate(e: PrizeEvent, qty: number, theaters: Theater[], imc: ImcExtra, rows: AllocRow[], excluded: Set<number>, plan: PlanRow[] | null) {
  const rm: RuleMap = { ...ruleMapNow(), ALLOC_MODE: FIXED_MODE };
  const locks = locksOf(rows, excluded);
  const base = sxBase(imc, rm[SX_WEIGHTS_KEY] ?? SX_WEIGHTS_DEFAULT);
  const fixed: FixedQtyRow[] = base.rows.map((b) => ({ code: b.code, name: b.name, format: SX, qty: Math.round(b.seats * b.w * SX_SCALE), active: true }));
  const res = base.noSeats.length ? null : simulate({ ...simEventOf(e), qty, format: SX }, theaters, [], rm, plan, undefined, { fixed, halls: imc.halls, locks });
  if (res?.ok) {
    const by = new Map<string, SxBaseRow>();
    for (const b of base.rows) {
      if (b.code) by.set(`c:${b.code}`, b);
      by.set(`n:${bareSite(b.name)}`, b);
    }
    for (const s of res.sites) {
      const b = by.get(`c:${s.code}`) ?? by.get(`n:${bareSite(s.name)}`);
      if (!b) continue;
      s.metrics = { PlanShare: s.metrics.PlanShare ?? 0, Seats: b.seats, Weight: b.w };
      s.reason = [`SCREENX 좌석 ${n(b.seats)}석 × ${b.w}배`];
      s.why = s.reason[0];
    }
  }
  return { res, base, locks, opt: rebalanceOpt(e.type, rm, theaters) };
}

interface SxProps {
  e: PrizeEvent;
  live: boolean;
  theaters: Theater[];
  rows: AllocRow[];
  excluded: Set<number>;
  ck: SiteChecks;
  onApply: (r: { rows: AllocRow[]; excluded: Set<number> }, note: string) => void;
  onClose: () => void;
}

export function SxPanel({ e, live, theaters, rows, excluded, ck, onApply, onClose }: SxProps) {
  const [imc, setImc] = useState<ImcExtra | null>(null);
  const [raw, setRaw] = useState(e.qty ? String(e.qty) : "");
  useEffect(() => {
    let alive = true;
    loadImcExtra(live).then((x) => { if (alive) setImc(x); }, (x) => { if (alive) setImc({ fixed: null, halls: null, err: msg(x) }); });
    return () => { alive = false; };
  }, [live]);

  const table = imc ? sxRows(imc.fixed) : null;
  const tableSum = table?.reduce((a, r) => a + Number(r.qty), 0) ?? 0;
  const qty = Number(raw.replace(/[^\d]/g, "")) || tableSum;
  const sim = imc && table?.length && qty > 0 ? sxSimulate(e, qty, theaters, imc, rows, excluded, ck.plan) : null;
  const res = sim?.res?.ok ? sim.res : null;
  const target = e.qty ?? 0;
  const noSeats = sim?.base.noSeats ?? [];
  const block = noSeats.length ? `SCREENX 좌석수가 없는 표 극장 ${noSeats.length}곳: ${noSeats.slice(0, 5).join(", ")}${noSeats.length > 5 ? " 외" : ""} · 기준정보 > 특별관 보유에 좌석수를 넣어 주세요`
    : sim?.res && !sim.res.ok ? sim.res.error : res && res.target <= 0 ? `고정 행 합계 ${n(res.locked)} ≥ 입력 수량` : res && !res.sites.length ? res.warnings.at(-1) ?? "배분할 극장 없음" : "";
  const warns = [
    ...(sim?.base.bad.length ? [`가중치 규칙에서 읽지 못한 값: ${sim.base.bad.join(", ")} (예: 용산아이파크몰:2.5)`] : []),
    ...(sim?.base.unused.length ? [`가중치 규칙의 극장이 SCREENX 표에 없음: ${sim.base.unused.join(", ")}`] : []),
    ...(res ? res.warnings.filter((w) => !w.startsWith("고정 행") && !w.includes("≠ 표 합계")).map((w) => w.replace("표 수량 그대로 지급", "좌석 × 가중치로 배분에 포함")) : []),
  ];
  const wList = parseSxWeights(ruleMapNow()[SX_WEIGHTS_KEY] ?? SX_WEIGHTS_DEFAULT).list;
  const apply = () => {
    if (!res || !sim) return;
    const r = replaceAi(rows, excluded, res.sites, theaters, qty, sim.opt);
    onApply(r, `SCREENX ${n(qty)}장 · ${res.sites.length}곳${res.locked ? ` · 고정 ${sim.locks.length}곳 ${n(res.locked)}장 유지` : ""}`);
    onClose();
  };

  return (
    <div className="agr-paste sx">
      <div className="agr-head">
        <span className="ttl">SCREENX 콘텐츠 <small>SCREENX 좌석수 × 가중치로 배분</small></span>
        <span style={{ flex: 1 }} />
        <span className="sx-q">총 수량 <input value={raw} inputMode="numeric" placeholder={tableSum ? n(tableSum) : "수량"} onChange={(x) => setRaw(x.target.value.replace(/[^\d,]/g, ""))} autoFocus /></span>
      </div>
      <p className="agr-desc">과거 실적 없이 극장별 SCREENX 좌석수에 가중치를 곱한 비율로 나눔 · 가중치 {wList.length ? sxWeightText(wList) : "없음"}, 나머지 1배 (규칙 설정에서 바꿈) · 대상 IMC 표 {table?.length ?? 0}곳</p>
      {imc?.err || (table && !table.length) ? (
        <div className="xl-mode bad">기준정보에 IMC 표를 먼저 올려 주세요{imc?.err ? ` · ${imc.err}` : " (SCREENX 행 없음)"}</div>
      ) : !table ? (
        <div className="agr-empty"><span className="spin" /> IMC 표 불러오는 중</div>
      ) : (
        <>
          <div className={`xl-mode ${block ? "bad" : "ok"}`}>
            {block || (res && `${n(qty)}장 → ${res.sites.length}곳${res.locked ? ` · 고정 ${sim!.locks.length}곳 ${n(res.locked)}장 유지, 남은 ${n(res.target)}장 배분` : ""} · 좌석 × 가중치 비율 · 지금 AI안 극장은 바뀜`)}
          </div>
          {target > 0 && qty !== target && <ul className="agr-warn"><li>메일 수량 {n(target)}과 다름 · 승인하려면 이벤트 정보의 수량도 {n(qty)}로 수정</li></ul>}
          {warns.length > 0 && <ul className="agr-warn">{warns.map((w, k) => <li key={k}>{w}</li>)}</ul>}
          {res && res.sites.length > 0 && (
            <table className="agr-tbl">
              <thead><tr><th>#</th><th>극장</th><th>좌석</th><th>가중치</th><th>배분</th></tr></thead>
              <tbody>
                {res.sites.map((s) => (
                  <tr key={s.code || s.name}>
                    <td style={{ color: "var(--mute)" }}>{s.rank}</td>
                    <td><b>{s.name}</b><SiteFlags t={s} ck={ck} /></td>
                    <td style={{ color: "var(--mute)" }}>{n(s.metrics.Seats ?? 0)}</td>
                    <td>{(s.metrics.Weight ?? 1) !== 1 ? <b>{s.metrics.Weight}배</b> : <span style={{ color: "var(--mute)" }}>1배</span>}</td>
                    <td><b>{n(s.qty)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <div className="agr-act">
        <span className="agr-note">{res ? `배분 합계 ${n(res.total + res.locked)}` : ""}</span>
        <button className="btn s" onClick={onClose}>취소</button>
        <button className="btn s p" disabled={!res?.sites.length || !!block} onClick={apply}>이 비율로 배분</button>
      </div>
    </div>
  );
}

// ---------- 고정 두고 다시 계산 (검토 5번) ----------
/**
 * 사전 합의·직접 추가·고정 수량 행(locksOf)은 그대로 두고 남은 수량만 배분 엔진(simulate extra.locks)으로 다시 계산.
 * 결과에는 고정 행이 없으므로 AI안 행만 교체(replaceAi). 계산이 안 되면 남은 수량을 지금 AI안 극장에 다시 나눔
 */
export async function redrawKeep(e: PrizeEvent, rows: AllocRow[], excluded: Set<number>, theaters: Theater[], live: boolean, opt: RebalanceOpt) {
  const target = e.qty ?? 0;
  const locks = locksOf(rows, excluded);
  const lockSum = locks.reduce((a, l) => a + l.qty, 0);
  const keep = `고정 ${locks.length}곳 ${n(lockSum)}장 유지`;
  const settle = (why: string, warns: string[] = []) => ({ rows: rebalance(rows, excluded, target, opt), excluded, note: `${keep} · ${why} → 남은 수량은 지금 AI안 극장에 다시 나눔`, warns });
  if (target - lockSum <= 0) return { rows, excluded, note: `${keep} · 메일 수량 이상이라 다시 나눌 수량 없음`, warns: [] as string[] };
  const rm = ruleMapNow();
  const fixedMode = String(rm.ALLOC_MODE ?? "").trim() === FIXED_MODE;
  let f: SimFiles;
  try {
    f = await qFilesFor(e, live);
  } catch (x) {
    // 고정 수량(IMC) 방식은 실적 없이 표로 계산하므로 운영계획 없이 진행
    if (!fixedMode) return settle(`실적 파일을 읽지 못함 (${msg(x)})`);
    f = { sales: [], plan: null, warnings: [`운영계획을 읽지 못함 (${msg(x)})`] };
  }
  const imc = normFormat(e.format) ? await loadImcExtra(live) : null;
  const extra: SimExtra = { ...(imc ? { fixed: imc.fixed, halls: imc.halls } : {}), locks };
  const res = simulate(simEventOf(e), theaters, f.sales, rm, f.plan, f.choices, extra);
  if (!res.ok) return settle(`다시 계산 실패 (${res.error})`, f.warnings);
  const warns = [...f.warnings, ...res.warnings.filter((w) => !w.startsWith("고정 행"))];
  if (!res.sites.length) return settle("다시 계산한 극장 없음", warns);
  const r = replaceAi(rows, excluded, res.sites, theaters, target, opt);
  return { ...r, note: `${keep} · 남은 ${n(res.target)}장 다시 계산 (${res.sites.length}곳)`, warns };
}
