// 기준정보 업로드: 운영계획·실적 카드, 업로드 이력·취소, 업로드 마법사 (기준정보 설계안 5~7장)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Theater } from "../types";
import { listSalesFiles, localDate, type SalesFileInfo } from "../data/sp";
import {
  cancelUpload, cardState, demoUploads, downloadUrl, freshState, loadHalls, loadMovieIndex, loadTheaterRefs, loadUploads, newerUpload, newSiteName,
  nextNewCodes, recordOutside, rememberSalesIndex, runUpload,
  type AliasAdd, type ExtraFile, type NewSite, type SaveState, type SiteFix, type TheaterRef, type UploadJob, type UploadRec,
} from "../data/master";
import { masterConfig, remindConfig, type MasterConfig } from "../lib/upload/config";
import { planNeed, planWeekLabel, salesFreshness, salesLagText } from "../lib/freshness";
import { ImcUpload } from "./MasterImc";
import { check, checkResult, FormatError, type Check } from "../lib/upload/checks";
import { toCsv } from "../lib/upload/csv";
import { readGrid, sha16, type Sheet } from "../lib/upload/xlsx";
import { colLetter, compact, dateInName, diffDays, formatGroup, isoWeek, nextWeekOf, siteMatcher, stripTokens, weekRange } from "../lib/upload/normalize";
import { buildMovieIndex, matchMovies, parsePlan, planChecks, planRows, planStats, PLAN_HEAD_SEATS, STEP_LABEL, type MovieIndex, type PlanParsed } from "../lib/upload/plan";
import {
  DAILY_HEAD, dailyRows, parseSales, SALES_COLS, salesChecks, salesColLetters, salesColumns, salesPeriod, salesStats, summarize, summaryRows, SUMMARY_HEAD,
  type SalesParsed,
} from "../lib/upload/sales";
import { CheckList, colIndex, fixProblem, fmtN, refsFromApp, RowsTable, SaveSteps, SiteFixTable } from "./MasterParts";

type Kind = "운영계획" | "실적";
const KINDS: Kind[] = ["운영계획", "실적"];
const KIND_DESC: Record<Kind, string> = {
  운영계획: "차주 스크린 운영계획 엑셀 → 극장 × 영화 확정 비율",
  실적: "영화별 종합실적 엑셀 → 극장 × 영화 관객수 합산 (배분 계산에 씀)",
};
const STATE_TAG: Record<string, string> = { 최신: "t-ok", 오래됨: "t-amb", 없음: "t-gray", "앱 밖 업로드": "t-red" };
const STATUS_TAG: Record<string, string> = { 반영: "t-ok", 경고포함반영: "t-amb", 취소: "t-gray" };
const pad = (x: number) => String(x).padStart(2, "0");
const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const utf8 = (s: string) => new TextEncoder().encode(s);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const parseJson = (s: string): Json => {
  try { return s ? JSON.parse(s) : null; } catch { return null; }
};

export function MasterUpload({ theaters, live, rules, notify, onReload, onUploads }: {
  theaters: Theater[]; live: boolean; rules: Record<string, string>; notify: (text: string, err?: boolean) => void; onReload: () => void;
  onUploads?: (u: UploadRec[]) => void;
}) {
  const cfg = useMemo(() => masterConfig(rules), [rules]);
  const remind = useMemo(() => remindConfig(rules), [rules]);
  const [uploads, setUploads] = useState<UploadRec[]>([]);
  const [files, setFiles] = useState<SalesFileInfo[]>([]);
  const [spRefs, setSpRefs] = useState<TheaterRef[] | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(live);
  const [wizard, setWizard] = useState<Kind | null>(null);
  const [imc, setImc] = useState(false);
  const [showHist, setShowHist] = useState(false);
  const [cancelling, setCancelling] = useState<UploadRec | null>(null);
  const [busy, setBusy] = useState("");
  const now = new Date();
  const today = localDate(now);
  const nowHHMM = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const refs = useMemo(() => spRefs ?? refsFromApp(theaters), [spRefs, theaters]);
  const reportRef = useRef(onUploads);
  reportRef.current = onUploads;

  const load = useCallback(async () => {
    setLoading(true);
    const errs: string[] = [];
    const [u, f, r] = await Promise.all([
      loadUploads().catch((e: Error) => { errs.push(`업로드 기록(MasterUploads): ${e.message}`); return [] as UploadRec[]; }),
      listSalesFiles().then((x) => x.files).catch((e: Error) => { errs.push(`SalesData 파일 목록: ${e.message}`); return [] as SalesFileInfo[]; }),
      loadTheaterRefs().catch((e: Error) => { errs.push(`극장 목록: ${e.message}`); return null; }),
    ]);
    setUploads(u);
    reportRef.current?.(u);
    setFiles(f);
    if (r?.length) setSpRefs(r);
    setLoadErr(errs.join(" / "));
    setLoading(false);
  }, []);
  useEffect(() => {
    if (live) void load();
    else setUploads(demoUploads(today));
  }, [live, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = async () => {
    await load();
    onReload();
  };

  const outside = async (kind: Kind, f: SalesFileInfo) => {
    setBusy(`out-${kind}`);
    try {
      await recordOutside(kind, f);
      notify(`${f.name} 에 업로드 기록을 만들었습니다`);
      await load();
    } catch (e) {
      notify(`기록을 만들지 못했습니다: ${(e as Error).message}`, true);
    }
    setBusy("");
  };

  const card = (kind: Kind) => {
    const cs = cardState(kind, uploads, files, today, cfg.staleDays);
    const u = cs.last;
    const st = parseJson(u?.checkResult ?? "")?.stats ?? {};
    const period = u ? (kind === "운영계획" ? `${u.yearWeek || "—"}${u.start ? ` (${u.start} ~ ${u.end})` : ""}` : u.start ? `${u.start} ~ ${u.end} (${diffDays(u.start, u.end) + 1}일 합산)` : "—") : "";
    const body = kind === "운영계획"
      ? st.theaters != null && `극장 ${fmtN(st.theaters)}곳 (후보 ${fmtN(st.confirmed)}) · 영화 ${fmtN(st.blocks)}개 · 신작 ${fmtN(st.fresh)}편`
      : st.sites != null && `극장 ${fmtN(st.sites)}곳 · 영화 ${fmtN(st.movies)}편 · 합산 ${fmtN(st.summaryRows)}행`;
    const fresh = kind === "실적" && u ? salesFreshness(u.end, today) : null;
    const need = kind === "운영계획" ? planNeed(uploads, today, nowHHMM, remind.day, remind.time) : null;
    return (
      <div key={kind} className="box mu-card" style={{ margin: 0 }}>
        <h4>{kind} <span className={`tag ${STATE_TAG[cs.state]}`}>{cs.state}</span>
          {fresh?.stale && cs.state === "최신" && <span className="tag t-amb">D-1 아님</span>}
          {need?.overdue && cs.state === "최신" && <span className="tag t-amb">업로드 필요</span>}
        </h4>
        <p className="desc">{KIND_DESC[kind]}</p>
        {u ? (
          <>
            <div className="row"><span>{kind === "운영계획" ? "적용 주차" : "기간"}</span><b>{period}</b></div>
            <div className="row"><span>파일</span><span>{u.file}</span></div>
            <div className="row"><span>올림</span><span>{u.at} · {u.who || "—"}{u.source !== "엑셀" ? ` · ${u.source}` : ""}</span></div>
            {body && <div className="row"><span>내용</span><span>{body}</span></div>}
            <div className="row"><span>경고</span><span>{fmtN(u.warns)}건</span></div>
          </>
        ) : <p className="desc" style={{ margin: 0 }}>{loading ? "불러오는 중…" : "아직 올린 파일이 없습니다"}</p>}
        {need && (
          <div className="row" title={`받는 사람: ${remind.to.map((r) => `${r.name} <${r.email}>`).join(", ")}${remind.fallback.length ? ` · 규칙 ${remind.fallback.join(", ")} 이 없어 기본값` : ""}`}>
            <span>업로드 알림</span>
            <span>{remind.label} <small className="mute">· {need.overdue
              ? `${md(need.due)} ${remind.time} 지남 → ${need.week} 계획 아직 없음`
              : `다음 ${md(need.due)} ${remind.time} → ${need.week} 계획${need.has ? " · 이미 올림" : ""}`}</small></span>
          </div>
        )}
        {need?.overdue && <div className="note">{planWeekLabel(need)} 운영계획이 아직 없습니다. 업로드 알림 시각 {md(need.due)} {remind.time} 이 지났습니다</div>}
        {kind === "운영계획" && cs.state === "오래됨" && u && !need?.overdue && <div className="note">적용 주차({u.end}까지)가 지났습니다. 새 운영계획을 올려 주세요</div>}
        {fresh?.stale && u && (
          <div className="note">
            {u.end
              ? `${salesLagText(u.end, today)}. 어제까지의 실적을 올려 주세요`
              : `${salesLagText(u.end, today)}. 실적을 다시 올려 주세요`}
          </div>
        )}
        {cs.outside && (
          <div className="note">
            앱을 거치지 않고 SalesData 에 올라온 파일이 있습니다: {cs.outside.name} ({cs.outside.modified}). 검사를 거치지 않았으니 엑셀을 앱으로 다시 올리거나 기록만 만들어 두세요.
          </div>
        )}
        <div className="mu-act">
          <button type="button" className="btn s p" onClick={() => { setCancelling(null); setImc(false); setWizard(kind); }} disabled={wizard === kind}>파일 올리기</button>
          {u?.stored && <a className="btn s" href={downloadUrl(u.stored)} target="_blank" rel="noreferrer">정리 파일 받기</a>}
          {cs.outside && live && <button type="button" className="btn s" disabled={!!busy} onClick={() => outside(kind, cs.outside!)}>{busy === `out-${kind}` ? "기록 중…" : "기록만 만들기"}</button>}
          {u && live && u.source !== "앱밖" && <button type="button" className="btn s" onClick={() => { setWizard(null); setImc(false); setCancelling(u); }}>이 업로드 취소</button>}
        </div>
      </div>
    );
  };

  const imcCard = () => {
    const last = (k: string) => uploads.find((x) => x.kind === k && x.status !== "취소") ?? null;
    const h = last("특별관보유"), q = last("IMC고정수량");
    return (
      <div key="imc" className="box mu-card" style={{ margin: 0 }}>
        <h4>IMC 표 <span className={`tag ${h || q ? "t-ok" : "t-gray"}`}>{h || q ? "반영" : "없음"}</span></h4>
        <p className="desc">IMC팀 '특별관 포스터_극장별 수량' 엑셀 (IMAX·4DX·SX 블록) → 특별관 보유 + IMC 고정 수량</p>
        {h || q ? (
          <>
            <div className="row"><span>특별관</span><span>{h ? `${h.at} · ${h.file} · ${fmtN(h.rows)}행` : "—"}</span></div>
            <div className="row"><span>고정 수량</span><span>{q ? `${q.at} · ${q.file} · ${fmtN(q.rows)}행` : "—"}</span></div>
            <div className="row"><span>올림</span><span>{(q ?? h)!.who || "—"}</span></div>
          </>
        ) : <p className="desc" style={{ margin: 0 }}>{loading ? "불러오는 중…" : "아직 올린 IMC 표가 없습니다"}</p>}
        <div className="mu-act">
          <button type="button" className="btn s p" onClick={() => { setCancelling(null); setWizard(null); setImc(true); }} disabled={imc}>파일 올리기</button>
          {h?.stored && <a className="btn s" href={downloadUrl(h.stored)} target="_blank" rel="noreferrer">원본 받기</a>}
        </div>
      </div>
    );
  };

  return (
    <div>
      {!live && <div className="mu-msg amb">데모 데이터 모드입니다. 파일을 읽고 미리보기·검사는 할 수 있지만 저장은 안 됩니다. 아래 카드의 업로드 기록은 경고 표시를 보여 주는 예시입니다.</div>}
      {loadErr && <div className="mu-msg err">일부 정보를 SharePoint 에서 읽지 못했습니다: {loadErr}. 기준정보 리스트(07 스크립트)가 아직 없으면 생길 수 있습니다.</div>}
      <div className="mu-cards">{KINDS.map(card)}{imcCard()}</div>
      {wizard && (
        <Wizard key={wizard} kind={wizard} cfg={cfg} refs={refs} uploads={uploads} stripRule={rules.SITE_NAME_STRIP} live={live} today={today}
          onClose={() => setWizard(null)} onSaved={saved} />
      )}
      {imc && <ImcUpload refs={refs} cfg={cfg} stripRule={rules.SITE_NAME_STRIP} live={live} onClose={() => setImc(false)} onSaved={saved} />}
      {cancelling && <CancelPanel u={cancelling} cfg={cfg} onClose={() => setCancelling(null)} onDone={async (w) => { setCancelling(null); notify(w.length ? `취소했습니다 (주의: ${w.join(", ")})` : "업로드를 취소했습니다", w.length > 0); await saved(); }} />}
      <div className="box">
        <h4>업로드 이력 <span className="tag t-gray">{uploads.length}건</span>
          <a className="lnk" style={{ marginLeft: "auto" }} onClick={() => setShowHist((v) => !v)}>{showHist ? "접기" : "펼치기"}</a>
        </h4>
        <p className="desc">운영계획·실적·특별관 보유·IMC 고정 수량 업로드 기록 (MasterUploads). 취소해도 파일은 지우지 않고 분류만 '기타'로 바꿉니다.</p>
        {showHist && (uploads.length ? (
          <div className="pv-tbl" style={{ flex: "none", maxHeight: 460 }}>
            <table>
              <thead><tr><th>올린 때</th><th>종류</th><th>파일</th><th>기간·주차</th><th className="r">행</th><th className="r">경고</th><th>상태</th><th>올린 사람</th><th /><th /></tr></thead>
              <tbody>
                {uploads.map((u) => (
                  <tr key={u.id} className={u.status === "취소" ? "rm" : ""}>
                    <td>{u.at}</td>
                    <td>{u.kind}</td>
                    <td className="nm" title={u.stored}>{u.file}</td>
                    <td>{u.yearWeek && u.kind === "운영계획" ? u.yearWeek : u.start ? `${u.start} ~ ${u.end}` : "—"}</td>
                    <td className="r">{fmtN(u.rows)}</td>
                    <td className="r">{fmtN(u.warns)}</td>
                    <td><span className={`tag ${STATUS_TAG[u.status] ?? "t-gray"}`}>{u.status || "—"}</span>{u.source !== "엑셀" && <small className="mute"> {u.source}</small>}</td>
                    <td>{u.who || "—"}</td>
                    <td>{u.stored && <a className="lnk" href={downloadUrl(u.stored)} target="_blank" rel="noreferrer">받기</a>}</td>
                    <td>{live && u.status !== "취소" && (u.kind === "운영계획" || u.kind === "실적") && u.source !== "앱밖" && (
                      <a className="lnk" onClick={() => { setWizard(null); setCancelling(u); }}>취소</a>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="desc" style={{ margin: 0 }}>{loading ? "불러오는 중…" : "아직 업로드 기록이 없습니다"}</p>)}
      </div>
    </div>
  );
}

// ---------- 취소 (6.6) ----------
function CancelPanel({ u, cfg, onClose, onDone }: { u: UploadRec; cfg: MasterConfig; onClose: () => void; onDone: (warn: string[]) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const kept: Json[] = (parseJson(u.checkResult)?.confirms ?? [])
    .flatMap((c: Json) => c?.items ?? [])
    .filter((x: Json) => x && typeof x === "object" && (x.action === "새 극장" || x.action === "연결+별칭"));
  const go = async () => {
    setBusy(true);
    setErr("");
    try {
      onDone(await cancelUpload(u, cfg.library, reason.trim()));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="box">
      <h4>업로드 취소 <span className="tag t-gray">{u.kind}</span></h4>
      <p className="desc">{u.file} · {u.at} · {u.who}</p>
      <div className="mu-msg amb">
        취소하면 이 업로드 기록이 '취소'가 되고, 정리 파일 분류가 '기타'로 바뀌어 배분 계산에서 읽지 않습니다. 그 전에 올린 파일이 다시 기준이 됩니다. 파일은 지우지 않습니다.
      </div>
      {kept.length > 0 && (
        <div className="mu-msg amb">
          이 업로드 때 추가한 극장·별칭은 되돌리지 않습니다. 필요하면 '극장 기준정보' 탭에서 직접 고쳐 주세요:{" "}
          {kept.map((x: Json) => `${x.name} (${x.action}${x.siteCode ? ` ${x.siteCode}` : ""})`).join(", ")}
        </div>
      )}
      <div className="mu-opts">
        <label>취소 사유 <input className="rin txt" style={{ width: 360 }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 잘못된 주차 파일" /></label>
      </div>
      {err && <div className="mu-msg err">취소하지 못했습니다: {err}</div>}
      <div className="mu-save">
        <button type="button" className="btn s" onClick={onClose} disabled={busy}>닫기</button>
        <button type="button" className="btn s p" onClick={go} disabled={busy}>{busy ? "취소 중…" : "업로드 취소"}</button>
      </div>
    </div>
  );
}

// ---------- 업로드 마법사 ----------
type Phase = "pick" | "reading" | "map" | "preview";
interface Loaded { name: string; bytes: Uint8Array; hash: string; sheet: Sheet; ms: number }
type Tab = "sum" | "rows" | "sites" | "movies" | "checks";

function lastDays(uploads: UploadRec[], cfg: MasterConfig) {
  const u = uploads.find((x) => x.kind === "실적" && x.status !== "취소");
  const d = parseJson(u?.checkResult ?? "")?.stats?.sumDays;
  return typeof d === "number" && cfg.dayOptions.includes(d) ? d : cfg.salesDays;
}

/** 지난번 실적 열 연결(ColumnMap) + 머리글 이름으로 찾은 열 */
function prefillCols(rows: Sheet["rows"], uploads: UploadRec[]) {
  const { idx, head } = salesColumns(rows);
  const u = uploads.find((x) => x.kind === "실적" && x.status !== "취소" && x.columnMap);
  const prev: Record<string, string> = parseJson(u?.columnMap ?? "")?.columns ?? {};
  const out: Record<string, number> = { ...idx };
  for (const c of SALES_COLS) {
    if (c in out || !prev[c]) continue;
    const i = colIndex(prev[c]);
    if (i >= 0 && i < head.length) out[c] = i;
  }
  return out;
}

function Wizard({ kind, cfg, refs, uploads, stripRule, live, today, onClose, onSaved }: {
  kind: Kind; cfg: MasterConfig; refs: TheaterRef[]; uploads: UploadRec[]; stripRule?: string; live: boolean; today: string;
  onClose: () => void; onSaved: () => Promise<void>;
}) {
  const isPlan = kind === "운영계획";
  const [startId] = useState(() => Math.max(0, ...uploads.map((u) => u.id)));
  const [phase, setPhase] = useState<Phase>("pick");
  const [file, setFile] = useState<Loaded | null>(null);
  const [fmtErr, setFmtErr] = useState<{ code: string; msg: string } | null>(null);
  const [plan, setPlan] = useState<PlanParsed | null>(null);
  const [sales, setSales] = useState<SalesParsed | null>(null);
  const [colMap, setColMap] = useState<Record<string, number>>({});
  const [planDate, setPlanDate] = useState(today);
  const [yearWeek, setYearWeek] = useState(nextWeekOf(today));
  const [weekOk, setWeekOk] = useState(false);
  const [days, setDays] = useState(() => lastDays(uploads, cfg));
  const [fixes, setFixes] = useState<Record<string, SiteFix>>({});
  const [tab, setTab] = useState<Tab>("sum");
  const [filter, setFilter] = useState("");
  const [daily, setDaily] = useState(false);
  const [movieIdx, setMovieIdx] = useState<MovieIndex | null>(null);
  const [held, setHeld] = useState<Set<string>>(() => new Set());
  const [job, setJob] = useState<UploadJob | null>(null);
  const [save, setSave] = useState<SaveState | null>(null);
  const [running, setRunning] = useState(false);
  const [newer, setNewer] = useState<UploadRec | null>(null);
  const [done, setDone] = useState("");

  useEffect(() => {
    if (!isPlan) return;
    let alive = true;
    loadMovieIndex(uploads).then((i) => { if (alive) setMovieIdx(i); }).catch(() => undefined);
    if (live) loadHalls().then((h) => { if (alive) setHeld(new Set(h.filter((x) => x.active).map((x) => `${x.code}|${x.format}`))); }).catch(() => undefined);
    return () => { alive = false; };
    // 마법사를 열 때 한 번만 읽음
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reset = () => {
    setFile(null); setPlan(null); setSales(null); setFmtErr(null); setFixes({}); setWeekOk(false);
    setJob(null); setSave(null); setNewer(null); setDone(""); setTab("sum"); setFilter("");
  };

  const parseSalesNow = (sheet: Sheet, idx: Record<string, number> | undefined, loaded: Omit<Loaded, "ms">, t0: number) => {
    const s = parseSales(sheet.rows, idx);
    setSales(s);
    setFile({ ...loaded, ms: performance.now() - t0 });
    setPhase("preview");
    if (!live) rememberSalesIndex(buildMovieIndex(s.merged.map((r) => ({ product: r.product, movie: r.movie, tickets: r.v["관객수"] })), loaded.name));
  };

  const fail = (e: unknown) => {
    setFmtErr(e instanceof FormatError ? { code: e.code, msg: e.message } : { code: "읽기", msg: `파일을 읽지 못했습니다: ${(e as Error).message}` });
    setPhase("pick");
  };

  const pick = async (f: File) => {
    reset();
    setPhase("reading");
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const hash = await sha16(bytes);
      // '읽는 중' 표시가 먼저 그려지도록 한 박자 쉬고 읽음 (메인 스레드)
      setTimeout(() => {
        try {
          const t0 = performance.now();
          const sheet = readGrid(bytes, f.name);
          const loaded = { name: f.name, bytes, hash, sheet };
          if (isPlan) {
            const p = parsePlan(sheet.rows, cfg.planStatusInclude);
            const d = dateInName(f.name) ?? today;
            setPlan(p);
            setPlanDate(d);
            setYearWeek(nextWeekOf(d));
            setFile({ ...loaded, ms: performance.now() - t0 });
            setPhase("preview");
          } else if (salesColumns(sheet.rows).missing.length) {
            setColMap(prefillCols(sheet.rows, uploads));
            setFile({ ...loaded, ms: performance.now() - t0 });
            setPhase("map");
          } else parseSalesNow(sheet, undefined, loaded, t0);
        } catch (e) {
          fail(e);
        }
      }, 30);
    } catch (e) {
      fail(e);
    }
  };

  const readMapped = () => {
    if (!file) return;
    setPhase("reading");
    setTimeout(() => {
      try {
        parseSalesNow(file.sheet, colMap, file, performance.now());
      } catch (e) {
        fail(e);
      }
    }, 30);
  };

  // ----- 극장 이름 -----
  const match = useMemo(() => siteMatcher(refs, stripTokens(stripRule)), [refs, stripRule]);
  const names = useMemo(() => (plan ? plan.theaters.map((t) => t.name) : sales ? [...new Set(sales.merged.map((r) => r.site))] : []), [plan, sales]);
  const unmatched = useMemo(() => names.filter((n) => !match(n).how), [names, match]);
  const howCount = useMemo(() => names.reduce<Record<string, number>>((a, n) => { const h = match(n).how ?? "안 맞음"; a[h] = (a[h] ?? 0) + 1; return a; }, {}), [names, match]);
  const newCodes = useMemo(() => {
    const fresh = unmatched.filter((n) => fixes[n]?.how === "new");
    const codes = nextNewCodes(refs, fresh.length, cfg.newSitePrefix);
    return Object.fromEntries(fresh.map((n, i) => [n, codes[i]]));
  }, [unmatched, fixes, refs, cfg.newSitePrefix]);
  const refById = useMemo(() => new Map(refs.map((r) => [r.id, r])), [refs]);
  const refByCode = useMemo(() => new Map(refs.map((r) => [r.code, r])), [refs]);
  const codeOf = useCallback((name: string) => {
    const m = match(name);
    if (m.site) return m.site.code;
    const f = fixes[name];
    if (f?.how === "new") return newCodes[name] ?? "";
    if (f?.how === "link") return refById.get(f.id)?.code ?? "";
    return "";
  }, [match, fixes, newCodes, refById]);
  const skip = useMemo(() => new Set(unmatched.filter((n) => fixes[n]?.how === "skip")), [unmatched, fixes]);
  const unresolved = unmatched.filter((n) => !fixes[n] || fixProblem(n, fixes[n], refs));
  const setFix = (n: string, f: SiteFix) => setFixes((x) => ({ ...x, [n]: f }));

  // ----- 운영계획 -----
  const movieSrc = useMemo(() => {
    if (plan) matchMovies(plan.blocks, movieIdx);
    return movieIdx?.source ?? "";
  }, [plan, movieIdx]);
  const wr = weekRange(yearWeek);
  const weekLabel = wr ? `${wr[0]} ~ ${wr[1]}` : "";
  const planStat = useMemo(() => (plan ? { ...planStats(plan), mv: movieSrc } : null), [plan, movieSrc]);
  const fresh = useMemo(() => (plan ? new Set(plan.blocks.filter((b) => b.step === 4).map((b) => b.base)).size : 0), [plan, movieSrc]); // eslint-disable-line react-hooks/exhaustive-deps
  const planOut = useMemo(
    () => (plan ? planRows({ ...plan, theaters: plan.theaters.filter((t) => !skip.has(t.name)) }, codeOf, planDate, yearWeek, (c) => refByCode.get(c)?.seats ?? null) : []),
    [plan, skip, codeOf, planDate, yearWeek, refByCode, movieSrc], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // ----- 실적 -----
  const period = useMemo(() => (sales ? salesPeriod(sales.dates, days) : null), [sales, days]);
  const salesStat = useMemo(() => (sales ? salesStats(sales) : null), [sales]);
  const kept = useMemo(() => (sales ? sales.merged.filter((r) => !skip.has(r.site)) : []), [sales, skip]);
  const salesOut = useMemo(
    () => (sales && period ? summaryRows(summarize(kept, period.first, period.last, cfg.summaryFormatRows), period.first, period.last, codeOf) : []),
    [sales, period, kept, cfg.summaryFormatRows, codeOf],
  );

  // ----- 검사 -----
  // 저장한 뒤 다시 읽은 기록에는 방금 저장한 업로드가 들어 있음. 그것(과 이 화면을 연 뒤 생긴 기록)은 빼고 검사해 자기 자신을 경고하지 않음
  const prior = useMemo(() => (save ? uploads.filter((u) => u.id <= startId && u.id !== save.recordId) : uploads), [uploads, save, startId]);
  const checks: Check[] = useMemo(() => {
    if (plan) {
      const weeks = prior.filter((u) => u.kind === "운영계획" && u.status !== "취소").map((u) => u.yearWeek);
      const out = planChecks(plan, { match, theaters: refs, tol: cfg.finalTol, yearWeek, weekLabel, uploadedWeeks: weeks, hasIndex: !!movieIdx, held });
      if (!wr) out.push(check("P-E09", "error", `적용 주차 '${yearWeek}' 형식이 틀렸습니다 (예: 2026-W46)`));
      return out;
    }
    if (sales) {
      if (!period) return [check("S-E02", "error", "날짜를 읽은 행이 없습니다", [], "원본 파일을 고쳐 다시 올려 주세요")];
      const periods = prior.filter((u) => u.kind === "실적" && u.status !== "취소").map((u) => `${u.start}~${u.end}`);
      return salesChecks(sales, { match, theaters: refs, first: period.first, last: period.last, sumDays: days || period.days, today, staleDays: cfg.staleDays, uploadedPeriods: periods });
    }
    return [];
  }, [plan, sales, match, refs, cfg, yearWeek, weekLabel, prior, movieIdx, held, wr, period, days, today, movieSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  const errors = checks.filter((c) => c.level === "error");
  const warns = checks.filter((c) => c.level === "warn");
  const outRows = isPlan ? planOut : salesOut;
  const same = file ? prior.find((u) => u.kind === kind && u.hash === file.hash && u.status !== "취소") : undefined;
  const locked = !!save;

  const blockers = [
    !live && "데모 모드라 저장할 수 없습니다 (미리보기만)",
    errors.length > 0 && `오류 ${errors.length}건: 원본 파일을 고쳐 다시 올려 주세요`,
    unresolved.length > 0 && `극장 이름 ${unresolved.length}곳 처리 필요`,
    isPlan && !weekOk && "적용 주차 확인 필요",
    !outRows.length && "저장할 행이 없습니다",
  ].filter(Boolean) as string[];

  // ----- 저장 -----
  const buildJob = (): UploadJob => {
    const now = new Date();
    const ts = `${compact(localDate(now))}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const extras: ExtraFile[] = [];
    const aliases: AliasAdd[] = [];
    const newSites: NewSite[] = [];
    const action = (n: string) => {
      const f = fixes[n];
      return f.how === "new" ? "새 극장" : f.how === "skip" ? "빼기" : f.remember ? "연결+별칭" : "연결";
    };
    for (const n of unmatched) {
      const f = fixes[n];
      if (f.how === "new") newSites.push({ name: newSiteName(n), code: newCodes[n], raw: n });
      if (f.how === "link" && f.remember) {
        const r = refById.get(f.id)!;
        aliases.push({ id: r.id, site: r.name, alias: n, prev: r.aliasText });
      }
    }
    const siteConfirm = { code: isPlan ? "P-C01" : "S-C01", items: unmatched.map((n) => ({ name: n, action: action(n), siteCode: codeOf(n) })) };
    const status = warns.length ? "경고포함반영" : "반영";
    const fixText = `새 극장 ${newSites.length}곳, 별칭 ${aliases.length}개, 뺀 극장 ${skip.size}곳`;
    if (isPlan && plan && planStat) {
      if (cfg.keepOriginal) extras.push({ name: `${ts}_${file!.name}`, folder: cfg.originalFolder, bytes: file!.bytes, dataType: "기타", label: "원본 엑셀" });
      const stats = { ...planStat, fresh, excluded: planStat.theaters - planStat.confirmed, include: cfg.planStatusInclude, planDate, savedRows: planOut.length };
      return {
        kind: "운영계획", sourceName: file!.name, hash: file!.hash, library: cfg.library,
        csvName: `screen_plan_${compact(planDate)}.csv`, csvText: toCsv(PLAN_HEAD_SEATS, planOut), dataType: "상영스케줄", yearWeek,
        rows: planOut.length, warns: warns.length, start: wr![0], end: wr![1],
        columnMap: JSON.stringify({ kind: "운영계획", sheet: 0, headerRows: 3, fixed: { 사이트: "A", 상태: "B", 확정합계: "C" }, blockStart: colLetter(plan.blocks[0]?.col ?? 6), blockWidth: 6, blocks: plan.blocks.length, planDate, yearWeek }),
        checkResult: checkResult(checks, stats, [siteConfirm, { code: "P-C02", value: yearWeek }]),
        status, aliases, newSites, extras,
        logDetail: `${yearWeek} (${weekLabel}) 운영계획: 극장 ${planStat.theaters}곳 × 영화 ${planStat.blocks}개 = ${planOut.length}행, 후보 ${planStat.confirmed}곳, 신작 ${fresh}편, 경고 ${warns.length}건, ${fixText}`,
      };
    }
    const p = period!;
    if (cfg.saveDaily) extras.push({ name: `sales_daily_${compact(salesStat!.from)}_${compact(salesStat!.to)}.csv`, folder: "", bytes: utf8(toCsv(DAILY_HEAD, dailyRows(kept, codeOf))), dataType: "기타", label: "일자별 실적" });
    if (cfg.keepOriginal) extras.push({ name: `${ts}_${file!.name}`, folder: cfg.originalFolder, bytes: file!.bytes, dataType: "기타", label: "원본 엑셀" });
    const { kinds, ...rest } = salesStat!;
    const stats = { ...rest, kinds, sumDays: days, first: p.first, last: p.last, summaryRows: salesOut.length, dailyRows: kept.length };
    return {
      kind: "실적", sourceName: file!.name, hash: file!.hash, library: cfg.library,
      csvName: `sales_summary_${compact(p.first)}_${compact(p.last)}.csv`, csvText: toCsv(SUMMARY_HEAD, salesOut), dataType: "예매실적", yearWeek: isoWeek(p.last),
      rows: salesOut.length, warns: warns.length, start: p.first, end: p.last,
      columnMap: JSON.stringify({ kind: "실적", sheet: 0, headerRows: 1, columns: salesColLetters(sales!.idx), days }),
      checkResult: checkResult(checks, stats, [siteConfirm]),
      status, aliases, newSites, extras,
      logDetail: `실적 ${p.first} ~ ${p.last} (${p.days}일 합산): 합산 ${salesOut.length}행, 일자별 ${kept.length}행, 극장 ${salesStat!.sites}곳, 경고 ${warns.length}건, ${fixText}`,
    };
  };

  const doSave = async (force = false) => {
    if (!save && !force) {
      const n = await newerUpload(kind, startId).catch(() => null);
      if (n) { setNewer(n); return; }
    }
    setNewer(null);
    const j = job ?? buildJob();
    setJob(j);
    setRunning(true);
    let st: SaveState;
    try {
      st = await runUpload(j, save ?? freshState(), setSave);
    } catch (e) {
      st = { ...(save ?? freshState()), failed: { step: "file", msg: (e as Error).message } };
    }
    setSave(st);
    setRunning(false);
    if (st.failed) return;
    if (!isPlan && sales) rememberSalesIndex(buildMovieIndex(kept.map((r) => ({ product: r.product, movie: r.movie, tickets: r.v["관객수"] })), j.csvName));
    setDone(isPlan ? `저장했습니다. ${yearWeek} 운영계획이 기준이 됩니다.` : "저장했습니다. 다음 배분 계산부터 이 실적을 씁니다.");
    await onSaved();
  };

  // ----- 화면 -----
  const filtered = (rows: typeof outRows, cols: number[]) => {
    const q = filter.trim();
    return q ? rows.filter((r) => cols.some((c) => String(r[c] ?? "").includes(q))) : rows;
  };

  const tabs: [Tab, string][] = [
    ["sum", "요약"],
    ["rows", "정리 결과"],
    ["sites", `극장 이름${unmatched.length ? ` ${unmatched.length}` : ""}`],
    ["movies", isPlan ? `영화 ${plan?.blocks.length ?? 0}` : `영화종류 ${salesStat ? Object.keys(salesStat.kinds).length : 0}`],
    ["checks", `검사 ${checks.filter((c) => c.code !== "P-C02").length}`],
  ];

  const summary = () => {
    if (isPlan && plan && planStat) {
      const s = planStat.showing;
      return (
        <div className="mu-sum">
          <div><span>극장</span><b>{fmtN(planStat.theaters)}곳</b> · 후보 {fmtN(planStat.confirmed)} (상태 {cfg.planStatusInclude.join(", ")})</div>
          <div><span>후보에서 뺀 극장</span><b>{fmtN(planStat.theaters - planStat.confirmed)}곳 제외</b> {Object.entries(planStat.byStatus).map(([k, v]) => `상태 ${k || "빈칸"} ${v}`).join(" · ")}</div>
          <div><span>영화 묶음</span><b>{fmtN(planStat.blocks)}개</b> {Object.entries(planStat.byFormat).map(([k, v]) => `${k} ${v}`).join(" · ")}</div>
          <div><span>정리 행 (극장 × 영화)</span><b>{fmtN(planOut.length)}행</b></div>
          <div><span>상영 표시</span>Y {fmtN(s.Y)} · 미확정 {fmtN(s["미확정"])} · N {fmtN(s.N)}</div>
          <div><span>대상 영화 제목</span><b>{fmtN(planStat.bases)}편</b> · 실적과 연결 {planStat.linked}/{planStat.blocks}</div>
          <div><span>신작 후보 (실적에 없음)</span><b>{fmtN(fresh)}편</b></div>
          <div><span>영화 맞추기 기준 실적</span>{movieSrc || "없음 (실적을 먼저 올리면 정확해집니다)"}</div>
        </div>
      );
    }
    if (sales && salesStat) {
      const groups = Object.entries(salesStat.kinds).reduce<Record<string, number>>((a, [k, v]) => { const g = formatGroup(k); a[g] = (a[g] ?? 0) + v; return a; }, {});
      return (
        <div className="mu-sum">
          <div><span>파일 기간</span><b>{salesStat.from} ~ {salesStat.to}</b> ({salesStat.days}일)</div>
          <div><span>합산 기간</span><b>{period ? `${period.first} ~ ${period.last}` : "—"}</b>{period && ` (${period.days}일)`}</div>
          <div><span>원본 행 → 합친 행</span><b>{fmtN(salesStat.rows)} → {fmtN(salesStat.merged)}</b></div>
          <div><span>극장 · 영화 · 상품</span>{fmtN(salesStat.sites)} · {fmtN(salesStat.movies)} · {fmtN(salesStat.products)}</div>
          <div><span>저장할 합산 행</span><b>{fmtN(salesOut.length)}행</b> {cfg.summaryFormatRows ? "(포맷별 행 포함)" : "(극장 × 영화 '전체')"}</div>
          <div><span>일자별 실적</span><b>{fmtN(kept.length)}행</b> {cfg.saveDaily ? "함께 저장" : "저장 안 함"}</div>
          <div style={{ gridColumn: "span 2" }}><span>포맷별 관객수</span>{Object.entries(groups).map(([k, v]) => `${k} ${fmtN(v)}`).join(" · ")}</div>
        </div>
      );
    }
    return null;
  };

  const rowsView = () => {
    if (isPlan) return <RowsTable head={PLAN_HEAD_SEATS} rows={filtered(planOut, [2, 6])} total={filtered(planOut, [2, 6]).length} />;
    if (daily) {
      const src = filter.trim() ? kept.filter((r) => r.site.includes(filter.trim()) || r.movie.includes(filter.trim())) : kept;
      return <RowsTable head={DAILY_HEAD} rows={dailyRows(src.slice(0, 30), codeOf)} total={src.length} />;
    }
    return <RowsTable head={SUMMARY_HEAD} rows={filtered(salesOut, [3, 4])} total={filtered(salesOut, [3, 4]).length} />;
  };

  const moviesView = () => {
    if (isPlan && plan) return (
      <div className="pv-tbl" style={{ flex: "none", maxHeight: 460 }}>
        <table>
          <thead><tr><th>열</th><th>운영계획 영화</th><th>포맷</th><th>버전</th><th>등급</th><th>실적 영화 (대상 영화)</th><th>맞춘 방법</th><th>비슷한 실적 제목</th></tr></thead>
          <tbody>
            {plan.blocks.map((b) => (
              <tr key={b.col} className={b.step === 4 ? "add" : ""}>
                <td>{colLetter(b.col)}</td><td className="nm">{b.name}</td><td>{b.fmtDetail}</td><td>{b.version || "—"}</td><td>{b.rating || "—"}</td>
                <td>{b.salesMovie ?? <span className="mute">— (신작 후보: {b.base})</span>}</td><td>{STEP_LABEL[b.step]}</td><td className="mute">{b.near.join(", ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    if (salesStat) return (
      <div className="pv-tbl" style={{ flex: "none", maxHeight: 460 }}>
        <table>
          <thead><tr><th>영화종류</th><th>포맷 묶음</th><th className="r">관객수</th></tr></thead>
          <tbody>
            {Object.entries(salesStat.kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
              <tr key={k}><td className="nm">{k}</td><td>{formatGroup(k)}</td><td className="r">{fmtN(v)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    return null;
  };

  return (
    <div className="box">
      <h4>{kind} 올리기 {file && <span className="tag t-gray">{file.name}</span>}
        <a className="lnk" style={{ marginLeft: "auto" }} onClick={onClose}>닫기</a>
      </h4>

      {phase === "pick" && (
        <>
          <label className="mu-drop">
            <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
            {isPlan ? "스크린운영계획 엑셀(.xlsx)을 고르세요" : "영화별종합실적 엑셀(.xlsx)을 고르세요"}
            <div className="desc" style={{ marginTop: 6 }}>파일은 이 화면에서 먼저 읽고 검사합니다. 저장을 누르기 전에는 아무것도 바뀌지 않습니다.</div>
          </label>
          {fmtErr && (
            <div className="mu-msg err">
              <b>양식이 예상과 다릅니다 ({fmtErr.code})</b><br />{fmtErr.msg}
              <div className="desc" style={{ marginTop: 4 }}>{isPlan ? "운영계획 양식: A1 '사이트', 머리글 3줄, 영화 묶음 6칸씩" : "실적 양식: 첫 줄 머리글 (일자, 사이트, 영화명, 영화종류, 영화명(상품) …)"}</div>
            </div>
          )}
        </>
      )}

      {phase === "reading" && <div className="mu-msg amb">파일을 읽는 중입니다… {isPlan ? "(1초 안쪽)" : "(실적은 몇 초 걸립니다)"}</div>}

      {phase === "map" && file && (
        <>
          <div className="mu-msg amb">머리글에서 못 찾은 열이 있습니다. 각 항목에 맞는 열을 골라 주세요. 지난번 연결이 있으면 미리 채웠습니다.</div>
          <div className="mu-map">
            {SALES_COLS.map((c) => {
              const head = salesColumns(file.sheet.rows).head;
              return (
                <label key={c} className={c in colMap ? "" : "miss"}>
                  <span>{c}</span>
                  <select value={colMap[c] ?? ""} onChange={(e) => setColMap((m) => { const n = { ...m }; if (e.target.value === "") delete n[c]; else n[c] = Number(e.target.value); return n; })}>
                    <option value="">— 고르기 —</option>
                    {head.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h || "(빈 머리글)"}</option>)}
                  </select>
                </label>
              );
            })}
          </div>
          <div className="mu-save">
            <button type="button" className="btn s" onClick={() => { reset(); setPhase("pick"); }}>다른 파일</button>
            <button type="button" className="btn s p" disabled={SALES_COLS.some((c) => !(c in colMap))} onClick={readMapped}>이 연결로 읽기</button>
          </div>
        </>
      )}

      {phase === "preview" && file && (
        <>
          {same && <div className="mu-msg amb">이미 올린 파일입니다 ({same.at}, {same.who}). 다시 저장하면 같은 내용이 한 번 더 기록됩니다.</div>}
          <div className="mu-opts">
            {isPlan ? (
              <>
                <label>기준일 <input className="rin" type="date" value={planDate} disabled={locked} onChange={(e) => { setPlanDate(e.target.value); if (e.target.value) setYearWeek(nextWeekOf(e.target.value)); setWeekOk(false); }} /></label>
                <label>적용 주차 <input className="rin" value={yearWeek} disabled={locked} onChange={(e) => { setYearWeek(e.target.value.trim()); setWeekOk(false); }} /></label>
                <span>{weekLabel || "형식: 2026-W46"}</span>
                <label><input type="checkbox" className="ck" checked={weekOk} disabled={locked || !wr} onChange={(e) => setWeekOk(e.target.checked)} />적용 주차가 맞습니다</label>
              </>
            ) : (
              <>
                <span>합산 일수</span>
                <div className="seg">
                  {cfg.dayOptions.map((d) => <button key={d} type="button" disabled={locked} className={days === d ? "on" : ""} onClick={() => setDays(d)}>{d ? `${d}일` : "파일 전체"}</button>)}
                </div>
                <span className="mute">기본 {cfg.salesDays}일 · 마지막 날부터 거꾸로</span>
              </>
            )}
            <span className="mute" style={{ marginLeft: "auto" }}>{file.sheet.sheet} · 읽는 데 {(file.ms / 1000).toFixed(1)}초</span>
          </div>

          <div className="seg2" style={{ marginTop: 0, marginBottom: 12 }}>
            {tabs.map(([k, l]) => <a key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</a>)}
          </div>

          {tab === "sum" && summary()}
          {tab === "rows" && (
            <>
              <div className="mu-opts">
                <label>찾기 <input className="rin txt" style={{ width: 220 }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="극장 또는 영화 이름" /></label>
                {!isPlan && (
                  <div className="seg">
                    <button type="button" className={!daily ? "on" : ""} onClick={() => setDaily(false)}>합산</button>
                    <button type="button" className={daily ? "on" : ""} onClick={() => setDaily(true)}>일자별</button>
                  </div>
                )}
              </div>
              {rowsView()}
            </>
          )}
          {tab === "sites" && (
            <>
              <div className="mu-opts">
                <span>{Object.entries(howCount).map(([k, v]) => `${k} ${v}`).join(" · ")}</span>
                {unmatched.length > 0 && !locked && (
                  <button type="button" className="btn s" onClick={() => setFixes((x) => ({ ...Object.fromEntries(unmatched.map((n) => [n, { how: "new" } as SiteFix])), ...x }))}>
                    남은 이름 모두 새 극장으로
                  </button>
                )}
              </div>
              <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }}>
                <SiteFixTable names={unmatched} match={match} theaters={refs} fixes={fixes} onChange={setFix} allowNew newCodes={newCodes} />
              </fieldset>
            </>
          )}
          {tab === "movies" && moviesView()}
          {tab === "checks" && <CheckList checks={checks} hide={["P-C02"]} />}

          {newer && (
            <div className="mu-msg amb">
              이 화면을 연 뒤에 {newer.who || "다른 사람"}이(가) {newer.at}에 {kind}를 올렸습니다 ({newer.file}). 그래도 저장하면 이 파일이 기준이 됩니다.
              <div className="mu-act">
                <button type="button" className="btn s p" onClick={() => void doSave(true)}>그래도 저장</button>
                <button type="button" className="btn s" onClick={() => setNewer(null)}>그만두기</button>
              </div>
            </div>
          )}

          {save && (
            <div style={{ marginTop: 12 }}>
              <SaveSteps state={save} running={running} skip={job && !job.extras.length ? ["extras"] : []} />
              {save.failed && (
                <div className="mu-msg err">
                  {save.failed.step === "file" ? "아무것도 저장하지 않았습니다. " : "앞 단계까지는 저장됐습니다. "}
                  다시 시도하면 실패한 단계부터 이어서 저장합니다.
                </div>
              )}
            </div>
          )}
          {done && <div className="mu-msg ok">{done}</div>}

          <div className="mu-save">
            {!save && <em>{blockers.join(" · ") || (warns.length ? `경고 ${warns.length}건은 저장해도 됩니다. '검사' 탭에서 확인하세요` : "검사 통과")}</em>}
            {!running && !done && <button type="button" className="btn s" onClick={() => { reset(); setPhase("pick"); }}>다른 파일</button>}
            {done ? (
              <button type="button" className="btn s p" onClick={onClose}>닫기</button>
            ) : save?.failed ? (
              <button type="button" className="btn s p" disabled={running} onClick={() => void doSave()}>다시 시도</button>
            ) : (
              <button type="button" className="btn s p" disabled={running || !!save || blockers.length > 0 || !!newer} onClick={() => void doSave()}>
                {running ? "저장 중…" : warns.length ? `경고 ${warns.length}건 포함 저장` : "저장"}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
