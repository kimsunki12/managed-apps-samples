// 특별관 보유 · IMC 고정 수량 탭: 현재 목록 보기·고치기, 엑셀 전체 교체 업로드, 특별관 초안 (화면 설계안 5.1·5.3, 기준정보 설계안 9~10장)
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Theater } from "../types";
import {
  hallJobs, latestDailyCsv, latestPlanCsv, loadHalls, loadQty, loadTheaterRefs, loadUploads, logListEdit, qtyJobs, recordListUpload, runJobs, saveAliases,
  type AliasAdd, type JobFail, type RowJob, type SiteFix, type TheaterRef, type UploadRec,
} from "../data/master";
import { masterConfig, type MasterConfig } from "../lib/upload/config";
import { check, checkResult, FormatError, type Check } from "../lib/upload/checks";
import { readGrid, sha16 } from "../lib/upload/xlsx";
import { colLetter, siteMatcher, stripTokens, type Grid } from "../lib/upload/normalize";
import {
  diffHalls, diffQty, FORMAT_SPECS, formatChecks, HALL_CHOICES, inFormats, isImcBlocks, parseFormats, parseImcBlocks, parseQty, QTY_CHOICES, QTY_SPECS, qtyChecks,
  type ColSpec, type Diff, type HallItem, type QtyItem, type QtyShape,
} from "../lib/upload/formats";
import { hallDraft, HALL_FORMATS, type HallDraft } from "../lib/upload/sales";
import { Pick } from "../ui/Pick";
import { Bar, CheckList, copyText, fixProblem, fmtN, refsFromApp, SiteFixTable } from "./MasterParts";

export type ListKind = "특별관보유" | "IMC고정수량";
type NumKey = "screens" | "seats" | "qty";
type Row = { id?: number; code: string; format: string; active: boolean; note?: string; title?: string; screens?: number | null; seats?: number | null; qty?: number };
type FileItem = { line: number; site: string; format: string; note: string; screens?: number | null; seats?: number | null; qty?: number };
interface Parsed { headRow: number; head: string[]; idx: Record<string, number>; shape?: QtyShape; wideCols?: number[]; items: FileItem[]; errors: Check[]; scope?: string[] }
interface ParseOpt { idx?: Record<string, number>; shape?: QtyShape; wideCols?: number[] }
interface Ctx { planShowing: Set<string> | null; held: Set<string> }

/** IMC팀 블록 표를 한 목록용으로 읽음. scope = 파일에 나온 포맷 (그 포맷 행만 비교) */
function imcAs(rows: Grid, which: "halls" | "qty"): Parsed {
  const p = parseImcBlocks(rows, 2);
  return {
    headRow: p.headRow, head: p.head, idx: p.blocks[0] ? { site: p.blocks[0].siteCol } : {},
    items: which === "halls" ? p.halls : p.qty, errors: [...p.errors, ...p.warns], scope: p.blocks.map((b) => b.format!),
  };
}

interface Adapter {
  title: string; pfx: string; desc: string; choices: string[]; specs: ColSpec[];
  nums: { key: NumKey; label: string; required?: boolean }[];
  load: () => Promise<Row[]>;
  diff: (file: Row[], cur: Row[]) => Diff<Row>;
  jobs: (d: Diff<Row>, nameOf: (code: string) => string, uploadId?: number) => RowJob[];
  parse: (rows: Grid, o: ParseOpt) => Parsed;
  checks: (items: FileItem[], codeOf: (n: string) => string, refs: TheaterRef[], ctx: Ctx) => Check[];
  toRow: (it: FileItem, code: string) => Row;
}

const ADAPTERS: Record<ListKind, Adapter> = {
  특별관보유: {
    title: "특별관 보유", pfx: "F",
    desc: "극장마다 가진 특별관 포맷 (IMC 배분 후보). 엑셀을 올리면 목록 전체를 바꾸고, 파일에 없는 행은 지우지 않고 끕니다.",
    choices: HALL_CHOICES, specs: FORMAT_SPECS,
    nums: [{ key: "screens", label: "관 수" }, { key: "seats", label: "좌석 수" }],
    load: loadHalls,
    diff: (f, c) => diffHalls(f as HallItem[], c as HallItem[]),
    jobs: (d, n) => hallJobs(d as Diff<HallItem>, n),
    parse: (rows, o) => (!o.idx && isImcBlocks(rows) ? imcAs(rows, "halls") : parseFormats(rows, o.idx)),
    checks: (items, codeOf, refs, ctx) => formatChecks(items.map((x) => ({ ...x, screens: x.screens ?? null, seats: x.seats ?? null })), codeOf, refs, ctx.planShowing),
    toRow: (it, code) => ({ code, format: it.format, screens: it.screens ?? null, seats: it.seats ?? null, note: it.note, active: true }),
  },
  IMC고정수량: {
    title: "IMC 고정 수량", pfx: "Q",
    desc: "극장 × 포맷마다 매주 고정으로 주는 경품 수량. 포맷 '전체'는 그 극장 전체에 한 번 적용. 엑셀을 올리면 목록 전체를 바꾸고, 파일에 없는 행은 끕니다.",
    choices: QTY_CHOICES, specs: QTY_SPECS,
    nums: [{ key: "qty", label: "고정 수량", required: true }],
    load: loadQty,
    diff: (f, c) => diffQty(f as QtyItem[], c as QtyItem[]),
    jobs: (d, n, id) => qtyJobs(d as Diff<QtyItem>, n, id),
    parse: (rows, o) => (!o.idx && !o.shape && !o.wideCols && isImcBlocks(rows) ? imcAs(rows, "qty") : parseQty(rows, o)),
    checks: (items, codeOf, refs, ctx) => qtyChecks(items.map((x) => ({ ...x, qty: x.qty ?? 0 })), codeOf, refs, ctx.held),
    toRow: (it, code) => ({ code, format: it.format, qty: it.qty ?? 0, note: it.note, active: true }),
  },
};

const keyOf = (r: { code: string; format: string }) => `${r.code}|${r.format}`;
const emptyDiff = (): Diff<Row> => ({ add: [], change: [], off: [], same: [] });

function numProblem(ad: Adapter, r: Row): string {
  for (const n of ad.nums) {
    const v = r[n.key];
    if (v == null) { if (n.required) return `${n.label}을(를) 넣어 주세요`; continue; }
    if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) return `${n.label}은(는) 0 이상 정수여야 합니다`;
  }
  return "";
}

function describe(ad: Adapter, r: Row | undefined) {
  if (!r) return "—";
  return [...ad.nums.map((n) => `${n.label} ${fmtN(r[n.key] ?? null)}`), r.note ? `비고 '${r.note}'` : "", r.active ? "" : "꺼짐"].filter(Boolean).join(", ");
}

function NumInputs({ ad, row, set }: { ad: Adapter; row: Row; set: (r: Row) => void }) {
  return (
    <>
      {ad.nums.map((n) => (
        <td key={n.key} className="r">
          <input className="rin" type="number" min={0} step={1} style={{ width: 72 }} value={row[n.key] ?? ""}
            onChange={(e) => set({ ...row, [n.key]: e.target.value === "" ? (n.required ? undefined : null) : Number(e.target.value) })} />
        </td>
      ))}
    </>
  );
}

export function MasterList({ kind, theaters, live, rules, notify }: {
  kind: ListKind; theaters: Theater[]; live: boolean; rules: Record<string, string>; notify: (text: string, err?: boolean) => void;
}) {
  const ad = ADAPTERS[kind];
  const cfg = useMemo(() => masterConfig(rules), [rules]);
  const [items, setItems] = useState<Row[]>([]);
  const [uploads, setUploads] = useState<UploadRec[]>([]);
  const [spRefs, setSpRefs] = useState<TheaterRef[] | null>(null);
  const [loading, setLoading] = useState(live);
  const [loadErr, setLoadErr] = useState("");
  const [showOff, setShowOff] = useState(false);
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Row | null>(null);
  const [adding, setAdding] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"" | "upload" | "draft">("");
  const refs = useMemo(() => spRefs ?? refsFromApp(theaters), [spRefs, theaters]);
  const refByCode = useMemo(() => new Map(refs.map((r) => [r.code, r])), [refs]);
  const nameOf = useCallback((c: string) => refByCode.get(c)?.name ?? c, [refByCode]);

  const load = useCallback(async () => {
    setLoading(true);
    const errs: string[] = [];
    const [it, up, rf] = await Promise.all([
      ad.load().catch((e: Error) => { errs.push(`${ad.title} 목록: ${e.message}`); return [] as Row[]; }),
      loadUploads().catch(() => [] as UploadRec[]),
      loadTheaterRefs().catch(() => null),
    ]);
    setItems(it);
    setUploads(up);
    if (rf?.length) setSpRefs(rf);
    setLoadErr(errs.join(" / "));
    setLoading(false);
  }, [ad]);
  useEffect(() => {
    if (live) void load();
  }, [live, load]);

  const last = uploads.find((u) => u.kind === kind && u.status !== "취소");
  const order = (f: string) => ad.choices.indexOf(f);
  const shown = items
    .filter((i) => showOff || i.active)
    .filter((i) => !q.trim() || nameOf(i.code).includes(q.trim()) || i.code.includes(q.trim()) || i.format.includes(q.trim()))
    .sort((a, b) => nameOf(a.code).localeCompare(nameOf(b.code), "ko") || order(a.format) - order(b.format));
  const activeN = items.filter((i) => i.active).length;
  const byFormat = items.filter((i) => i.active).reduce<Record<string, number>>((a, i) => ((a[i.format] = (a[i.format] ?? 0) + 1), a), {});

  const saveRows = async (d: Diff<Row>, detail: string) => {
    setBusy(true);
    const fails = await runJobs(ad.jobs(d, nameOf), () => undefined);
    if (fails.length) notify(`저장하지 못했습니다: ${fails[0].error}`, true);
    else {
      await logListEdit(kind, detail);
      notify("저장했습니다");
    }
    await load();
    setBusy(false);
    return !fails.length;
  };

  const saveEdit = async () => {
    if (!edit) return;
    const orig = items.find((i) => i.id === edit.id);
    if (!orig) return;
    const bad = numProblem(ad, edit);
    if (bad) return notify(bad, true);
    if (!edit.active && !orig.active) return notify("꺼진 행은 '사용'을 켜야 고칠 수 있습니다", true);
    const d = emptyDiff();
    const same = ad.nums.every((n) => (edit[n.key] ?? null) === (orig[n.key] ?? null)) && (edit.note ?? "") === (orig.note ?? "");
    if (!edit.active && same) d.off.push(orig);
    else d.change.push({ before: orig, after: { ...edit } });
    if (await saveRows(d, `${nameOf(orig.code)} ${orig.format}: ${describe(ad, orig)} → ${describe(ad, edit)}`)) setEdit(null);
  };

  const saveAdd = async () => {
    if (!adding) return;
    if (!adding.code || !adding.format) return notify("극장과 포맷을 골라 주세요", true);
    const bad = numProblem(ad, adding);
    if (bad) return notify(bad, true);
    const ex = items.find((i) => keyOf(i) === keyOf(adding));
    if (ex?.active) return notify(`${nameOf(ex.code)} ${ex.format} 은(는) 이미 있습니다. 표에서 고쳐 주세요`, true);
    const d = emptyDiff();
    if (ex) d.change.push({ before: ex, after: { ...adding, id: ex.id, active: true } });
    else d.add.push({ ...adding, active: true });
    if (await saveRows(d, `${nameOf(adding.code)} ${adding.format} ${ex ? "다시 켬" : "추가"}: ${describe(ad, adding)}`)) setAdding(null);
  };

  const copyList = async () => {
    const head = ["극장명", "포맷", ...ad.nums.map((n) => n.label), "비고"];
    const lines = items.filter((i) => i.active).map((i) => [nameOf(i.code), i.format, ...ad.nums.map((n) => i[n.key] ?? ""), i.note ?? ""].join("\t"));
    notify((await copyText([head.join("\t"), ...lines].join("\n"))) ? `${lines.length}행을 복사했습니다. 엑셀에 붙여 넣어 고친 뒤 다시 올리면 됩니다` : "복사하지 못했습니다 (브라우저가 막음)", false);
  };

  const theaterOpts = refs.map((t) => ({ value: t.code, label: t.name, meta: `${t.code}${t.op ? ` · 경품운영 ${t.op}` : ""}` }));
  const formatOpts = ad.choices.map((f) => ({ value: f, label: f }));
  const blankRow = (): Row => ({ code: "", format: "", active: true, note: "", ...(kind === "특별관보유" ? { screens: null, seats: null } : { qty: undefined }) });

  return (
    <div>
      {!live && <div className="mu-msg amb">데모 데이터 모드입니다. 엑셀을 읽어 미리보기·검사는 할 수 있지만 저장은 안 됩니다.</div>}
      {loadErr && <div className="mu-msg err">{loadErr}. {ad.title} 리스트({kind === "특별관보유" ? "TheaterFormats" : "IMCFixedQty"})가 아직 없으면 07 스크립트를 먼저 실행해 주세요.</div>}
      <div className="dcards">
        <div className="dc"><div className="l">사용 중</div><div className="v">{fmtN(activeN)}</div><div className="m">극장 {new Set(items.filter((i) => i.active).map((i) => i.code)).size}곳</div></div>
        <div className="dc"><div className="l">포맷별</div><div className="m" style={{ marginTop: 6 }}>{Object.entries(byFormat).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</div></div>
        <div className="dc"><div className="l">마지막 업로드</div><div className="m" style={{ marginTop: 6 }}>{last ? `${last.at} · ${last.who || "—"} · ${last.file}` : "없음"}</div></div>
      </div>

      {panel === "upload" && (
        <ListUpload key={kind} kind={kind} ad={ad} cfg={cfg} refs={refs} items={items} uploads={uploads} stripRule={rules.SITE_NAME_STRIP} live={live}
          nameOf={nameOf} onClose={() => setPanel("")} onSaved={load} />
      )}
      {panel === "draft" && kind === "특별관보유" && (
        <HallDraftPanel ad={ad} items={items} uploads={uploads} nameOf={nameOf} onClose={() => setPanel("")} onSaved={load} />
      )}

      <div className="box">
        <h4>{ad.title} <span className="tag t-gray">{fmtN(shown.length)}행</span></h4>
        <p className="desc">{ad.desc}</p>
        <div className="tbar">
          <input className="rin txt" style={{ width: 200 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="극장·코드·포맷 찾기" />
          <label className="mute"><input type="checkbox" className="ck" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />꺼진 행도 보기</label>
          <span style={{ marginLeft: "auto" }} />
          <button type="button" className="btn s" onClick={copyList} disabled={!items.length}>목록 복사</button>
          {kind === "특별관보유" && <button type="button" className="btn s" disabled={!live || panel === "draft"} onClick={() => setPanel("draft")}>초안 불러오기</button>}
          <button type="button" className="btn s" disabled={!live || !!adding} onClick={() => { setEdit(null); setAdding(blankRow()); }}>행 추가</button>
          <button type="button" className="btn s p" disabled={panel === "upload"} onClick={() => setPanel("upload")}>엑셀 올리기</button>
        </div>
        <div className="pv-tbl" style={{ flex: "none", maxHeight: 520 }}>
          <table>
            <thead><tr><th>극장</th><th>코드</th><th>포맷</th>{ad.nums.map((n) => <th key={n.key} className="r">{n.label}</th>)}<th>비고</th><th>상태</th><th /></tr></thead>
            <tbody>
              {adding && (
                <tr className="mu-ed add">
                  <td colSpan={2}><Pick value={adding.code} onChange={(v) => setAdding({ ...adding, code: v })} options={theaterOpts} placeholder="극장 선택" /></td>
                  <td><Pick value={adding.format} onChange={(v) => setAdding({ ...adding, format: v })} options={formatOpts} placeholder="포맷" /></td>
                  <NumInputs ad={ad} row={adding} set={setAdding} />
                  <td><input className="rin txt" value={adding.note ?? ""} onChange={(e) => setAdding({ ...adding, note: e.target.value })} /></td>
                  <td>새 행</td>
                  <td className="r-act">
                    <button type="button" className="btn s p" disabled={busy} onClick={saveAdd}>{busy ? "저장 중…" : "저장"}</button>
                    <button type="button" className="btn s" disabled={busy} onClick={() => setAdding(null)}>취소</button>
                  </td>
                </tr>
              )}
              {shown.map((i) => (edit && edit.id === i.id ? (
                <tr key={i.id ?? keyOf(i)} className="mu-ed">
                  <td className="nm">{nameOf(i.code)}</td><td>{i.code}</td><td>{i.format}</td>
                  <NumInputs ad={ad} row={edit} set={setEdit} />
                  <td><input className="rin txt" value={edit.note ?? ""} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></td>
                  <td><label><input type="checkbox" className="ck" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />사용</label></td>
                  <td className="r-act">
                    <button type="button" className="btn s p" disabled={busy} onClick={saveEdit}>{busy ? "저장 중…" : "저장"}</button>
                    <button type="button" className="btn s" disabled={busy} onClick={() => setEdit(null)}>취소</button>
                  </td>
                </tr>
              ) : (
                <tr key={i.id ?? keyOf(i)} className={i.active ? "" : "rm"}>
                  <td className="nm">{nameOf(i.code)}{!refByCode.has(i.code) && <small className="mute"> (극장 목록에 없음)</small>}</td>
                  <td>{i.code}</td><td>{i.format}</td>
                  {ad.nums.map((n) => <td key={n.key} className="r">{fmtN(i[n.key] ?? null)}</td>)}
                  <td className="mute">{i.note || ""}</td>
                  <td><span className={`tag ${i.active ? "t-ok" : "t-gray"}`}>{i.active ? "사용" : "꺼짐"}</span></td>
                  <td>{live && <a className="lnk" onClick={() => { setAdding(null); setEdit({ ...i }); }}>고치기</a>}</td>
                </tr>
              )))}
              {!shown.length && !adding && (
                <tr><td colSpan={6 + ad.nums.length} className="empty">{loading ? "불러오는 중…" : live ? "행이 없습니다. 엑셀을 올리거나 행을 추가하세요" : "데모 모드에는 목록이 없습니다"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------- 엑셀 전체 교체 업로드 ----------
interface ListSave { recorded: boolean; recId?: number; aliasFails: string[]; done: number; total: number; fails: JobFail[]; err: string }

function ListUpload({ kind, ad, cfg, refs, items, uploads, stripRule, live, nameOf, onClose, onSaved }: {
  kind: ListKind; ad: Adapter; cfg: MasterConfig; refs: TheaterRef[]; items: Row[]; uploads: UploadRec[]; stripRule?: string; live: boolean;
  nameOf: (code: string) => string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const isHall = kind === "특별관보유";
  const [phase, setPhase] = useState<"pick" | "reading" | "preview">("pick");
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; hash: string; sheet: string; rows: Grid } | null>(null);
  const [err, setErr] = useState("");
  const [opt, setOpt] = useState<ParseOpt>({});
  const [showMap, setShowMap] = useState(false);
  const [fixes, setFixes] = useState<Record<string, SiteFix>>({});
  const [ctx, setCtx] = useState<Ctx & { note: string }>({ planShowing: null, held: new Set(), note: "" });
  const [tab, setTab] = useState<"diff" | "sites" | "checks">("diff");
  const [save, setSave] = useState<ListSave | null>(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState("");

  useEffect(() => {
    if (!live) return;
    let alive = true;
    if (isHall) {
      latestPlanCsv(uploads)
        .then((p) => {
          if (!alive) return;
          const s = new Set((p?.rows ?? []).filter((r) => r.Showing === "Y" && HALL_FORMATS.includes(r.Format)).map((r) => `${r.SiteCode}|${r.Format}`));
          setCtx((c) => ({ ...c, planShowing: p ? s : null, note: p ? `운영계획 ${p.name} 기준` : "운영계획 정리 파일이 없어 '상영인데 보유 목록에 없음' 검사는 건너뜁니다" }));
        })
        .catch(() => alive && setCtx((c) => ({ ...c, note: "운영계획 정리 파일을 읽지 못해 '상영인데 보유 목록에 없음' 검사는 건너뜁니다" })));
    } else {
      loadHalls()
        .then((h) => alive && setCtx((c) => ({ ...c, held: new Set(h.filter((x) => x.active).map(keyOf)), note: `특별관 보유 ${h.filter((x) => x.active).length}행 기준` })))
        .catch(() => alive && setCtx((c) => ({ ...c, note: "특별관 보유 목록을 읽지 못해 보유 검사는 건너뜁니다" })));
    }
    return () => { alive = false; };
    // 패널을 열 때 한 번만 읽음
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = async (f: File) => {
    setErr(""); setFile(null); setOpt({}); setFixes({}); setSave(null); setDone(""); setShowMap(false); setTab("diff");
    setPhase("reading");
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const hash = await sha16(bytes);
      setTimeout(() => {
        try {
          const s = readGrid(bytes, f.name);
          setFile({ name: f.name, bytes, hash, sheet: s.sheet, rows: s.rows });
          setPhase("preview");
        } catch (e) {
          setErr(e instanceof FormatError ? `${e.code}: ${e.message}` : `파일을 읽지 못했습니다: ${(e as Error).message}`);
          setPhase("pick");
        }
      }, 30);
    } catch (e) {
      setErr(`파일을 읽지 못했습니다: ${(e as Error).message}`);
      setPhase("pick");
    }
  };

  const parsed = useMemo(() => (file ? ad.parse(file.rows, opt) : null), [file, opt, ad]);
  const needMap = !!parsed?.errors.some((c) => c.code.endsWith("-E01"));
  const match = useMemo(() => siteMatcher(refs, stripTokens(stripRule)), [refs, stripRule]);
  const refById = useMemo(() => new Map(refs.map((r) => [r.id, r])), [refs]);
  const names = useMemo(() => [...new Set((parsed?.items ?? []).map((i) => i.site))], [parsed]);
  const unmatched = useMemo(() => names.filter((n) => !match(n).how), [names, match]);
  const codeOf = useCallback((n: string) => {
    const m = match(n);
    if (m.site) return m.site.code;
    const f = fixes[n];
    return f?.how === "link" ? refById.get(f.id)?.code ?? "" : "";
  }, [match, fixes, refById]);
  const unresolved = unmatched.filter((n) => !fixes[n] || fixProblem(n, fixes[n], refs));
  const kept = useMemo(() => (parsed?.items ?? []).filter((i) => codeOf(i.site)), [parsed, codeOf]);
  const checks = useMemo(() => {
    if (!parsed) return [];
    const out = [...parsed.errors];
    if (unmatched.length) out.push(check(`${ad.pfx}-C01`, "confirm", "앱 극장 목록과 안 맞는 이름 ('극장 이름' 탭에서 처리)", unmatched));
    return [...out, ...ad.checks(kept, codeOf, refs, ctx)];
  }, [parsed, unmatched, kept, codeOf, refs, ctx, ad]);
  const errors = checks.filter((c) => c.level === "error");
  const warns = checks.filter((c) => c.level === "warn");
  const fileRows = useMemo(() => {
    // IMC 표에는 관 수·비고가 없으므로 지금 값을 그대로 둠
    const now = parsed?.scope ? new Map(items.map((r) => [keyOf(r), r])) : null;
    return kept.map((i) => {
      const r = ad.toRow(i, codeOf(i.site));
      const ex = now?.get(keyOf(r));
      return ex ? { ...r, note: ex.note ?? "", ...(isHall ? { screens: ex.screens ?? null } : {}) } : r;
    });
  }, [kept, codeOf, ad, parsed, items, isHall]);
  const diff = useMemo(() => ad.diff(fileRows, parsed?.scope ? inFormats(items, parsed.scope) : items), [fileRows, items, ad, parsed]);
  const changes = diff.add.length + diff.change.length + diff.off.length;
  const skipN = unmatched.filter((n) => fixes[n]?.how === "skip").length;

  const blockers = [
    !live && "데모 모드라 저장할 수 없습니다 (미리보기만)",
    errors.length > 0 && `오류 ${errors.length}건: 원본 파일을 고쳐 다시 올려 주세요`,
    unresolved.length > 0 && `극장 이름 ${unresolved.length}곳 처리 필요`,
    parsed && !errors.length && !changes && "바뀌는 행이 없습니다",
  ].filter(Boolean) as string[];

  const doSave = async () => {
    if (!file || !parsed) return;
    setRunning(true);
    let st: ListSave = save ?? { recorded: false, aliasFails: [], done: 0, total: 0, fails: [], err: "" };
    try {
      if (!st.recorded) {
        const aliases: AliasAdd[] = [];
        for (const n of unmatched) {
          const f = fixes[n];
          if (f?.how === "link" && f.remember) {
            const r = refById.get(f.id)!;
            aliases.push({ id: r.id, site: r.name, alias: n, prev: r.aliasText });
          }
        }
        const letters = Object.fromEntries(Object.entries(parsed.idx).filter(([, v]) => v >= 0).map(([k, v]) => [k, colLetter(v)]));
        const stats = { fileRows: parsed.items.length, savedRows: fileRows.length, sites: new Set(fileRows.map((r) => r.code)).size, add: diff.add.length, change: diff.change.length, off: diff.off.length, same: diff.same.length };
        const action = (n: string) => (fixes[n]?.how === "skip" ? "빼기" : fixes[n]?.how === "link" && fixes[n].remember ? "연결+별칭" : "연결");
        const rec = await recordListUpload(kind, {
          sourceName: file.name, hash: file.hash, bytes: cfg.keepOriginal ? file.bytes : undefined, library: cfg.library,
          rows: fileRows.length, warns: warns.length,
          columnMap: JSON.stringify({ kind, sheet: file.sheet, headerRow: parsed.headRow + 1, columns: letters, ...(parsed.shape ? { shape: parsed.shape, wideCols: (parsed.wideCols ?? []).map(colLetter) } : {}) }),
          checkResult: checkResult(checks, stats, [{ code: `${ad.pfx}-C01`, items: unmatched.map((n) => ({ name: n, action: action(n), siteCode: codeOf(n) })) }]),
          status: warns.length ? "경고포함반영" : "반영",
          detail: `${ad.title} 전체 교체 (${file.name}): 추가 ${diff.add.length}, 변경 ${diff.change.length}, 끔 ${diff.off.length}, 같음 ${diff.same.length}, 별칭 ${aliases.length}개, 뺀 극장 ${skipN}곳, 경고 ${warns.length}건`,
        });
        st = { ...st, recorded: true, recId: rec.id, err: "" };
        setSave(st);
        st = { ...st, aliasFails: aliases.length ? await saveAliases(aliases) : [] };
        const jobs = ad.jobs(diff, nameOf, rec.id);
        const base = st;
        const fails = await runJobs(jobs, (d, t) => setSave({ ...base, done: d, total: t }));
        st = { ...st, fails, done: jobs.length - fails.length, total: jobs.length };
      } else {
        const retry = st.fails.map((f) => f.job);
        const base = st;
        const fails = await runJobs(retry, (d) => setSave({ ...base, done: base.total - retry.length + d }));
        st = { ...st, fails, done: st.total - fails.length, err: "" };
        await logListEdit(kind, `${file.name} 업로드의 실패 행 다시 저장: ${retry.length - fails.length}/${retry.length}건 성공`);
      }
    } catch (e) {
      st = { ...st, err: (e as Error).message };
    }
    setSave(st);
    setRunning(false);
    if (st.recorded && !st.fails.length && !st.err) {
      setDone(`저장했습니다. 추가 ${diff.add.length}, 변경 ${diff.change.length}, 끔 ${diff.off.length}${st.aliasFails.length ? ` (별칭 저장 실패: ${st.aliasFails.join(", ")})` : ""}`);
      await onSaved();
    }
  };

  const setIdx = (k: string, v: string) => setOpt((o) => ({ ...o, idx: { ...(parsed?.idx ?? {}), ...(o.idx ?? {}), [k]: v === "" ? -1 : Number(v) } }));
  const changeRows: { tag: string; cls: string; r: Row; before?: Row }[] = [
    ...diff.add.map((r) => ({ tag: "추가", cls: "add", r })),
    ...diff.change.map((c) => ({ tag: c.before.active ? "변경" : "다시 켬", cls: "", r: c.after, before: c.before })),
    ...diff.off.map((r) => ({ tag: "끔", cls: "rm", r, before: r })),
  ];

  return (
    <div className="box">
      <h4>{ad.title} 엑셀 올리기 {file && <span className="tag t-gray">{file.name}</span>}
        <a className="lnk" style={{ marginLeft: "auto" }} onClick={onClose}>닫기</a>
      </h4>
      {phase === "pick" && (
        <>
          <label className="mu-drop">
            <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
            엑셀(.xlsx)을 고르세요 · 열: {ad.specs.map((s) => s.label).join(", ")}{isHall ? "" : " (또는 극장명 + 포맷별 열)"} · IMC팀 포맷 블록 표(IMAX·4DX·SX 나란히)도 읽음
            <div className="desc" style={{ marginTop: 6 }}>'목록 복사'로 지금 목록을 엑셀에 붙여 고친 뒤 올리면 편합니다. 저장 전에는 아무것도 바뀌지 않습니다.</div>
          </label>
          {err && <div className="mu-msg err">{err}</div>}
        </>
      )}
      {phase === "reading" && <div className="mu-msg amb">파일을 읽는 중입니다…</div>}
      {phase === "preview" && file && parsed && (
        <>
          {(needMap || showMap) ? (
            <>
              {needMap && <div className="mu-msg amb">머리글에서 꼭 필요한 열을 못 찾았습니다. 열을 직접 골라 주세요 (머리글 {parsed.headRow + 1}줄).</div>}
              {parsed.shape && (
                <div className="mu-opts">
                  <span>모양</span>
                  <div className="seg">
                    <button type="button" className={parsed.shape === "long" ? "on" : ""} onClick={() => setOpt((o) => ({ ...o, shape: "long" }))}>한 줄에 극장·포맷·수량</button>
                    <button type="button" className={parsed.shape === "wide" ? "on" : ""} onClick={() => setOpt((o) => ({ ...o, shape: "wide" }))}>포맷마다 열 하나</button>
                  </div>
                </div>
              )}
              <div className="mu-map">
                {ad.specs.filter((s) => parsed.shape !== "wide" || s.key === "site" || s.key === "note").map((s) => (
                  <label key={s.key} className={(parsed.idx[s.key] ?? -1) >= 0 ? "" : "miss"}>
                    <span>{s.label}</span>
                    <select value={(parsed.idx[s.key] ?? -1) >= 0 ? parsed.idx[s.key] : ""} onChange={(e) => setIdx(s.key, e.target.value)}>
                      <option value="">— 없음 —</option>
                      {parsed.head.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h || "(빈 머리글)"}</option>)}
                    </select>
                  </label>
                ))}
              </div>
              {parsed.shape === "wide" && (
                <div className="mu-opts">
                  <span>수량 열</span>
                  {parsed.head.map((h, i) => (i === parsed.idx.site ? null : (
                    <label key={i}>
                      <input type="checkbox" className="ck" checked={(parsed.wideCols ?? []).includes(i)}
                        onChange={(e) => setOpt((o) => ({ ...o, wideCols: e.target.checked ? [...(parsed.wideCols ?? []), i].sort((a, b) => a - b) : (parsed.wideCols ?? []).filter((c) => c !== i) }))} />
                      {colLetter(i)} {h}
                    </label>
                  )))}
                </div>
              )}
              {!needMap && <div className="mu-save"><button type="button" className="btn s" onClick={() => setShowMap(false)}>열 연결 닫기</button></div>}
            </>
          ) : (
            <>
              {parsed.scope && (
                <div className="mu-msg amb">
                  IMC 표 양식(포맷 블록이 옆으로 나란히)으로 읽었습니다. {parsed.scope.join("·")} 행만 바꾸고 다른 포맷 행은 그대로 둡니다.
                  특별관 보유와 고정 수량을 한 번에 바꾸려면 '기준정보 업로드' 탭의 'IMC 표' 카드에서 올리세요.
                </div>
              )}
              <div className="mu-opts">
                <span>{file.sheet} · 머리글 {parsed.headRow + 1}줄 · 열 {ad.specs.filter((s) => (parsed.idx[s.key] ?? -1) >= 0).map((s) => `${s.label} ${colLetter(parsed.idx[s.key])}`).join(", ")}{parsed.shape === "wide" ? ` · 포맷 열 ${(parsed.wideCols ?? []).map(colLetter).join(", ")}` : ""}</span>
                {!save && !parsed.scope && <a className="lnk" onClick={() => setShowMap(true)}>열 연결 고치기</a>}
              </div>
            </>
          )}

          {!needMap && (
            <>
              <div className="mu-sum">
                <div><span>파일 행</span><b>{fmtN(parsed.items.length)}</b> · 극장 {fmtN(names.length)}곳</div>
                <div><span>추가</span><b>{fmtN(diff.add.length)}</b></div>
                <div><span>변경 · 다시 켬</span><b>{fmtN(diff.change.length)}</b></div>
                <div><span>끔 (파일에 없음)</span><b>{fmtN(diff.off.length)}</b></div>
                <div><span>같음</span>{fmtN(diff.same.length)}</div>
                <div><span>극장 이름</span>{unmatched.length ? `안 맞음 ${unmatched.length}곳` : "모두 맞음"}</div>
                <div style={{ gridColumn: "span 2" }}><span>검사 기준</span>{live ? ctx.note || "읽는 중…" : "데모 모드 (검사 일부 건너뜀)"}</div>
              </div>
              <div className="seg2" style={{ marginTop: 0, marginBottom: 12 }}>
                <a className={tab === "diff" ? "on" : ""} onClick={() => setTab("diff")}>바뀌는 것 {changes}</a>
                <a className={tab === "sites" ? "on" : ""} onClick={() => setTab("sites")}>극장 이름{unmatched.length ? ` ${unmatched.length}` : ""}</a>
                <a className={tab === "checks" ? "on" : ""} onClick={() => setTab("checks")}>검사 {checks.length}</a>
              </div>
              {tab === "diff" && (changeRows.length ? (
                <>
                  {diff.off.length > 0 && <p className="desc">파일에 없는 기존 행 {diff.off.length}건은 지우지 않고 '꺼짐'으로 바꿉니다 (전체 교체).</p>}
                  <div className="pv-tbl" style={{ flex: "none", maxHeight: 420 }}>
                    <table>
                      <thead><tr><th>구분</th><th>극장</th><th>포맷</th><th>지금</th><th>파일</th></tr></thead>
                      <tbody>
                        {changeRows.map((c) => (
                          <tr key={`${c.tag}-${keyOf(c.r)}`} className={c.cls}>
                            <td>{c.tag}</td><td className="nm">{nameOf(c.r.code)}</td><td>{c.r.format}</td>
                            <td className="mute">{describe(ad, c.before)}</td><td>{c.tag === "끔" ? "—" : describe(ad, c.r)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : <p className="desc">바뀌는 행이 없습니다.</p>)}
              {tab === "sites" && (
                <fieldset disabled={!!save} style={{ border: 0, padding: 0, margin: 0 }}>
                  <p className="desc">특별관·고정 수량 업로드에서는 새 극장을 만들지 않습니다. 새 극장은 운영계획·실적 업로드나 '극장 기준정보' 탭에서 추가하세요.</p>
                  <SiteFixTable names={unmatched} match={match} theaters={refs} fixes={fixes} onChange={(n, f) => setFixes((x) => ({ ...x, [n]: f }))} allowNew={false} newCodes={{}} />
                </fieldset>
              )}
              {tab === "checks" && <CheckList checks={checks} />}

              {save && (
                <div style={{ marginTop: 12 }}>
                  <p className="desc" style={{ margin: "0 0 4px" }}>업로드 기록 {save.recorded ? "✓" : "…"} · 행 저장 {fmtN(save.done)} / {fmtN(save.total || changes)}건</p>
                  <Bar done={save.done} total={save.total || changes} />
                  {save.err && <div className="mu-msg err">{save.recorded ? "" : "아무 행도 바꾸지 않았습니다. "}저장하지 못했습니다: {save.err}</div>}
                  {save.fails.length > 0 && (
                    <div className="mu-msg err">
                      {save.fails.length}건을 저장하지 못했습니다. '다시 시도'는 실패한 행만 다시 저장합니다.
                      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>{save.fails.slice(0, 8).map((f) => <li key={f.label}>{f.label}: {f.error}</li>)}</ul>
                    </div>
                  )}
                </div>
              )}
              {done && <div className="mu-msg ok">{done}</div>}
              <div className="mu-save">
                {!save && <em>{blockers.join(" · ") || (warns.length ? `경고 ${warns.length}건은 저장해도 됩니다. '검사' 탭에서 확인하세요` : "검사 통과")}</em>}
                {!running && !done && <button type="button" className="btn s" onClick={() => { setFile(null); setSave(null); setPhase("pick"); }}>다른 파일</button>}
                {done ? (
                  <button type="button" className="btn s p" onClick={onClose}>닫기</button>
                ) : save && (save.fails.length || save.err) ? (
                  <button type="button" className="btn s p" disabled={running} onClick={doSave}>다시 시도</button>
                ) : (
                  <button type="button" className="btn s p" disabled={running || !!save || blockers.length > 0} onClick={doSave}>
                    {running ? "저장 중…" : `${warns.length ? `경고 ${warns.length}건 포함 ` : ""}저장 (${changes}건)`}
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---------- 특별관 초안 (기준정보 설계안 9.3) ----------
function HallDraftPanel({ ad, items, uploads, nameOf, onClose, onSaved }: {
  ad: Adapter; items: Row[]; uploads: UploadRec[]; nameOf: (code: string) => string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [st, setSt] = useState<{ loading: boolean; drafts: HallDraft[]; src: string }>({ loading: true, drafts: [], src: "" });
  const [on, setOn] = useState<Set<string>>(() => new Set());
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const [fails, setFails] = useState<JobFail[]>([]);
  const [done, setDone] = useState("");
  const cur = useMemo(() => new Map(items.map((i) => [keyOf(i), i])), [items]);

  useEffect(() => {
    let alive = true;
    Promise.all([latestDailyCsv(uploads).catch(() => null), latestPlanCsv(uploads).catch(() => null)]).then(([daily, plan]) => {
      if (!alive) return;
      const drafts = hallDraft(
        daily ? daily.rows.map((r) => ({ site: r.SiteCode ?? "", kind: r.Kind ?? "", tickets: Number(r.Tickets) || 0 })) : null,
        plan ? plan.rows.filter((r) => r.Showing === "Y").map((r) => ({ site: r.SiteCode ?? "", format: r.Format ?? "" })) : null,
        (s) => s,
      );
      setSt({ loading: false, drafts, src: `일자별 실적 ${daily?.name ?? "없음"} · 운영계획 ${plan?.name ?? "없음"}` });
      setOn(new Set(drafts.filter((d) => !cur.get(keyOf(d))?.active).map(keyOf)));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = async (retry?: JobFail[]) => {
    let jobs: RowJob[];
    let d = emptyDiff();
    if (retry) jobs = retry.map((f) => f.job);
    else {
      const rows: Row[] = st.drafts.filter((x) => on.has(keyOf(x))).map((x) => {
        const ex = cur.get(keyOf(x));
        return { id: ex?.id, code: x.code, format: x.format, screens: ex?.screens ?? null, seats: ex?.seats ?? null, note: ex?.note ?? "", active: true };
      });
      d = { ...ad.diff(rows, items), off: [] };
      jobs = ad.jobs(d, nameOf);
    }
    const f = await runJobs(jobs, (done, total) => setProg({ done, total }));
    setFails(f);
    await logListEdit("특별관보유", retry
      ? `초안 실패 행 다시 저장: ${jobs.length - f.length}/${jobs.length}건`
      : `초안에서 추가 ${d.add.length}, 다시 켬 ${d.change.length} (근거: ${st.src})${f.length ? `, 실패 ${f.length}` : ""}`);
    if (!f.length) {
      setDone(retry ? "실패했던 행을 저장했습니다" : `저장했습니다. 추가 ${d.add.length}, 다시 켬 ${d.change.length}`);
      await onSaved();
    }
  };

  const picked = st.drafts.filter((x) => on.has(keyOf(x)) && !cur.get(keyOf(x))?.active).length;
  return (
    <div className="box">
      <h4>특별관 초안 <span className="tag t-gray">{st.drafts.length}쌍</span>
        <a className="lnk" style={{ marginLeft: "auto" }} onClick={onClose}>닫기</a>
      </h4>
      <p className="desc">
        최근 일자별 실적에서 특별관 관객이 있었던 극장 × 포맷과, 최근 운영계획에서 상영(Y)인 극장 × 포맷을 모았습니다. 고른 행만 추가하거나 다시 켭니다.
        이미 있는 행은 바꾸지 않고, 초안에 없는 행도 끄지 않습니다. 관 수·좌석 수는 추가한 뒤 표에서 넣어 주세요.
      </p>
      <p className="desc">근거: {st.loading ? "읽는 중…" : st.src}</p>
      {!st.loading && !st.drafts.length && <div className="mu-msg amb">초안을 만들 자료가 없습니다. 실적·운영계획을 먼저 업로드해 주세요.</div>}
      {st.drafts.length > 0 && (
        <div className="pv-tbl" style={{ flex: "none", maxHeight: 420 }}>
          <table>
            <thead><tr><th><input type="checkbox" className="ck" checked={st.drafts.every((x) => on.has(keyOf(x)) || cur.get(keyOf(x))?.active)} onChange={(e) => setOn(new Set(e.target.checked ? st.drafts.map(keyOf) : []))} /></th><th>극장</th><th>코드</th><th>포맷</th><th>근거</th><th className="r">실적 관객수</th><th>지금</th></tr></thead>
            <tbody>
              {st.drafts.map((x) => {
                const ex = cur.get(keyOf(x));
                return (
                  <tr key={keyOf(x)} className={ex?.active ? "" : "add"}>
                    <td><input type="checkbox" className="ck" disabled={!!ex?.active || !!prog} checked={!!ex?.active || on.has(keyOf(x))}
                      onChange={(e) => setOn((s) => { const n = new Set(s); if (e.target.checked) n.add(keyOf(x)); else n.delete(keyOf(x)); return n; })} /></td>
                    <td className="nm">{nameOf(x.code)}</td><td>{x.code}</td><td>{x.format}</td><td>{x.source}</td><td className="r">{fmtN(x.tickets)}</td>
                    <td>{ex ? (ex.active ? <span className="tag t-ok">있음</span> : <span className="tag t-gray">꺼짐</span>) : <span className="tag t-amb">없음</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {prog && <div style={{ marginTop: 10 }}><Bar done={prog.done} total={prog.total} /><p className="desc">{fmtN(prog.total)}건 중 {fmtN(prog.done)}건</p></div>}
      {fails.length > 0 && <div className="mu-msg err">{fails.length}건을 저장하지 못했습니다: {fails.slice(0, 5).map((f) => `${f.label} (${f.error})`).join(", ")}</div>}
      {done && <div className="mu-msg ok">{done}</div>}
      <div className="mu-save">
        {done ? <button type="button" className="btn s p" onClick={onClose}>닫기</button>
          : fails.length ? <button type="button" className="btn s p" onClick={() => void go(fails)}>실패한 행 다시 저장</button>
            : <button type="button" className="btn s p" disabled={!picked || !!prog} onClick={() => void go()}>고른 {picked}건 추가</button>}
      </div>
    </div>
  );
}
