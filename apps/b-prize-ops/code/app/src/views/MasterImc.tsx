// IMC팀 특별관 포스터 수량 표 (IMAX·4DX·SX 블록이 옆으로 나란히) 한 번 올리기 → 특별관 보유 + IMC 고정 수량 함께 교체
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  hallJobs, loadHalls, loadQty, logListEdit, qtyJobs, recordListUpload, runJobs, saveAliases,
  type AliasAdd, type JobFail, type RowJob, type SiteFix, type TheaterRef,
} from "../data/master";
import type { MasterConfig } from "../lib/upload/config";
import { check, checkResult, FormatError, type Check } from "../lib/upload/checks";
import { readGrid, sha16 } from "../lib/upload/xlsx";
import { colLetter, siteMatcher, stripTokens, type Grid } from "../lib/upload/normalize";
import {
  diffHalls, diffQty, formatChecks, inFormats, parseImcBlocks, qtyChecks,
  type Diff, type HallItem, type QtyItem,
} from "../lib/upload/formats";
import { Bar, CheckList, fixProblem, fmtN, SiteFixTable } from "./MasterParts";

export const IMC_DESC = "IMC팀 '특별관 포스터_극장별 수량' 표. IMAX·4DX·SX 블록(번호·극장명·좌석수·포스터 수)을 한 번에 읽어 특별관 보유와 IMC 고정 수량을 함께 바꿉니다. 합계 줄은 건너뜁니다.";

interface ImcSave { recorded: boolean; recId?: number; aliasFails: string[]; done: number; total: number; fails: JobFail[]; err: string }
type Tab = "blocks" | "halls" | "qty" | "sites" | "checks";
const keyOf = (r: { code: string; format: string }) => `${r.code}|${r.format}`;

export function ImcUpload({ refs, cfg, stripRule, live, onClose, onSaved }: {
  refs: TheaterRef[]; cfg: MasterConfig; stripRule?: string; live: boolean; onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const [phase, setPhase] = useState<"pick" | "reading" | "preview">("pick");
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; hash: string; sheet: string; rows: Grid } | null>(null);
  const [err, setErr] = useState("");
  const [fixes, setFixes] = useState<Record<string, SiteFix>>({});
  const [cur, setCur] = useState<{ halls: HallItem[]; qty: QtyItem[]; note: string }>({ halls: [], qty: [], note: live ? "지금 목록 읽는 중…" : "데모 모드: 지금 목록이 없어 모두 '추가'로 보입니다" });
  const [tab, setTab] = useState<Tab>("blocks");
  const [save, setSave] = useState<ImcSave | null>(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState("");

  const loadCur = useCallback(async () => {
    try {
      const [halls, qty] = await Promise.all([loadHalls(), loadQty()]);
      setCur({ halls, qty, note: `지금 특별관 보유 ${halls.filter((h) => h.active).length}행 · 고정 수량 ${qty.filter((q) => q.active).length}행과 비교` });
    } catch (e) {
      setCur({ halls: [], qty: [], note: `지금 목록을 읽지 못했습니다 (${(e as Error).message}). 저장하면 중복 행이 생길 수 있어 막습니다` });
    }
  }, []);
  useEffect(() => {
    if (live) void loadCur();
  }, [live, loadCur]);
  const curFailed = live && cur.note.startsWith("지금 목록을 읽지 못했습니다");

  const pick = async (f: File) => {
    setErr(""); setFile(null); setFixes({}); setSave(null); setDone(""); setTab("blocks");
    setPhase("reading");
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const hash = await sha16(bytes);
      const s = readGrid(bytes, f.name);
      setFile({ name: f.name, bytes, hash, sheet: s.sheet, rows: s.rows });
      setPhase("preview");
    } catch (e) {
      setErr(e instanceof FormatError ? `${e.code}: ${e.message}` : `파일을 읽지 못했습니다: ${(e as Error).message}`);
      setPhase("pick");
    }
  };

  const parsed = useMemo(() => (file ? parseImcBlocks(file.rows) : null), [file]);
  const formats = useMemo(() => (parsed?.blocks ?? []).map((b) => b.format!), [parsed]);
  const match = useMemo(() => siteMatcher(refs, stripTokens(stripRule)), [refs, stripRule]);
  const refById = useMemo(() => new Map(refs.map((r) => [r.id, r])), [refs]);
  const refByCode = useMemo(() => new Map(refs.map((r) => [r.code, r])), [refs]);
  const nameOf = useCallback((c: string) => refByCode.get(c)?.name ?? c, [refByCode]);
  const names = useMemo(() => [...new Set((parsed?.halls ?? []).map((i) => i.site))], [parsed]);
  const unmatched = useMemo(() => names.filter((n) => !match(n).how), [names, match]);
  const autoFixed = useMemo(() => names.filter((n) => { const h = match(n).how; return h && h !== "원문 일치"; }), [names, match]);
  const codeOf = useCallback((n: string) => {
    const m = match(n);
    if (m.site) return m.site.code;
    const f = fixes[n];
    return f?.how === "link" ? refById.get(f.id)?.code ?? "" : "";
  }, [match, fixes, refById]);
  const unresolved = unmatched.filter((n) => !fixes[n] || fixProblem(n, fixes[n], refs));

  const keptHalls = useMemo(() => (parsed?.halls ?? []).filter((i) => codeOf(i.site)), [parsed, codeOf]);
  const keptQty = useMemo(() => (parsed?.qty ?? []).filter((i) => codeOf(i.site)), [parsed, codeOf]);
  // IMC 표에는 관 수·비고가 없으므로 지금 값을 그대로 둠
  const hallRows = useMemo<HallItem[]>(() => {
    const now = new Map(cur.halls.map((h) => [keyOf(h), h]));
    return keptHalls.map((i) => {
      const code = codeOf(i.site), ex = now.get(`${code}|${i.format}`);
      return { code, format: i.format, screens: ex?.screens ?? null, seats: i.seats, note: ex?.note ?? "", active: true };
    });
  }, [keptHalls, codeOf, cur.halls]);
  const qtyRows = useMemo<QtyItem[]>(() => {
    const now = new Map(cur.qty.map((q) => [keyOf(q), q]));
    return keptQty.map((i) => {
      const code = codeOf(i.site);
      return { code, format: i.format, qty: i.qty, note: now.get(`${code}|${i.format}`)?.note ?? "", active: true };
    });
  }, [keptQty, codeOf, cur.qty]);
  const hallDiff = useMemo(() => diffHalls(hallRows, inFormats(cur.halls, formats)), [hallRows, cur.halls, formats]);
  const qtyDiff = useMemo(() => diffQty(qtyRows, inFormats(cur.qty, formats)), [qtyRows, cur.qty, formats]);
  const count = <T,>(d: Diff<T>) => d.add.length + d.change.length + d.off.length;
  const changes = count(hallDiff) + count(qtyDiff);

  const checks = useMemo<Check[]>(() => {
    if (!parsed) return [];
    const out = [...parsed.errors, ...parsed.warns];
    if (unmatched.length) out.push(check("I-C01", "confirm", "앱 극장 목록과 안 맞는 이름 ('극장 이름' 탭에서 처리)", unmatched));
    const held = new Set(keptHalls.map((h) => `${codeOf(h.site)}|${h.format}`));
    return [...out, ...formatChecks(keptHalls, codeOf, refs, null), ...qtyChecks(keptQty, codeOf, refs, held)];
  }, [parsed, unmatched, keptHalls, keptQty, codeOf, refs]);
  const errors = checks.filter((c) => c.level === "error");
  const warns = checks.filter((c) => c.level === "warn");
  const skipN = unmatched.filter((n) => fixes[n]?.how === "skip").length;

  const blockers = [
    !live && "데모 모드라 저장할 수 없습니다 (미리보기만)",
    curFailed && "지금 목록을 읽지 못해 저장할 수 없습니다",
    errors.length > 0 && `오류 ${errors.length}건: 원본 파일을 고쳐 다시 올려 주세요`,
    unresolved.length > 0 && `극장 이름 ${unresolved.length}곳 처리 필요`,
    parsed && !errors.length && !changes && "바뀌는 행이 없습니다",
  ].filter(Boolean) as string[];

  const doSave = async () => {
    if (!file || !parsed) return;
    setRunning(true);
    let st: ImcSave = save ?? { recorded: false, aliasFails: [], done: 0, total: 0, fails: [], err: "" };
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
        const action = (n: string) => (fixes[n]?.how === "skip" ? "빼기" : fixes[n]?.how === "link" && fixes[n].remember ? "연결+별칭" : "연결");
        const columnMap = JSON.stringify({
          kind: "IMC표", sheet: file.sheet, headerRow: parsed.headRow + 1,
          blocks: parsed.blocks.map((b) => ({ format: b.format, site: colLetter(b.siteCol), seats: b.seatCol >= 0 ? colLetter(b.seatCol) : "", qty: colLetter(b.qtyCol) })),
        });
        const blockStats = Object.fromEntries(parsed.blocks.map((b) => [b.format, { sites: b.rows, seats: b.seats, qty: b.qty, totalQty: b.total?.qty ?? null }]));
        const confirms = [{ code: "I-C01", items: unmatched.map((n) => ({ name: n, action: action(n), siteCode: codeOf(n) })) }];
        const status = warns.length ? "경고포함반영" : "반영";
        const summary = <T,>(d: Diff<T>) => `추가 ${d.add.length}, 변경 ${d.change.length}, 끔 ${d.off.length}, 같음 ${d.same.length}`;
        await recordListUpload("특별관보유", {
          sourceName: file.name, hash: file.hash, bytes: cfg.keepOriginal ? file.bytes : undefined, library: cfg.library,
          rows: hallRows.length, warns: warns.length, columnMap,
          checkResult: checkResult(checks, { fileRows: parsed.halls.length, savedRows: hallRows.length, add: hallDiff.add.length, change: hallDiff.change.length, off: hallDiff.off.length, same: hallDiff.same.length, blocks: blockStats }, confirms),
          status, detail: `IMC 표로 특별관 보유 교체 (${file.name}, ${formats.join("·")}만): ${summary(hallDiff)}, 뺀 극장 ${skipN}곳`,
        });
        const rec = await recordListUpload("IMC고정수량", {
          sourceName: file.name, hash: file.hash, library: cfg.library,
          rows: qtyRows.length, warns: warns.length, columnMap,
          checkResult: checkResult(checks, { fileRows: parsed.qty.length, savedRows: qtyRows.length, add: qtyDiff.add.length, change: qtyDiff.change.length, off: qtyDiff.off.length, same: qtyDiff.same.length, blocks: blockStats }, confirms),
          status, detail: `IMC 표로 고정 수량 교체 (${file.name}, ${formats.join("·")}만): ${summary(qtyDiff)}, 별칭 ${aliases.length}개`,
        });
        st = { ...st, recorded: true, recId: rec.id, err: "" };
        setSave(st);
        st = { ...st, aliasFails: aliases.length ? await saveAliases(aliases) : [] };
        const jobs: RowJob[] = [...hallJobs(hallDiff, nameOf), ...qtyJobs(qtyDiff, nameOf, rec.id)];
        const base = st;
        const fails = await runJobs(jobs, (d, t) => setSave({ ...base, done: d, total: t }));
        st = { ...st, fails, done: jobs.length - fails.length, total: jobs.length };
      } else {
        const retry = st.fails.map((f) => f.job);
        const base = st;
        const fails = await runJobs(retry, (d) => setSave({ ...base, done: base.total - retry.length + d }));
        st = { ...st, fails, done: st.total - fails.length, err: "" };
        await logListEdit("IMC고정수량", `${file.name} IMC 표 업로드의 실패 행 다시 저장: ${retry.length - fails.length}/${retry.length}건 성공`);
      }
    } catch (e) {
      st = { ...st, err: (e as Error).message };
    }
    setSave(st);
    setRunning(false);
    if (st.recorded && !st.fails.length && !st.err) {
      setDone(`저장했습니다. 특별관 보유 ${count(hallDiff)}건 · 고정 수량 ${count(qtyDiff)}건${st.aliasFails.length ? ` (별칭 저장 실패: ${st.aliasFails.join(", ")})` : ""}`);
      await loadCur();
      await onSaved();
    }
  };

  const hallText = (r?: HallItem) => (r ? [`좌석 ${fmtN(r.seats)}`, r.screens != null ? `관 ${r.screens}` : "", r.active ? "" : "꺼짐"].filter(Boolean).join(", ") : "—");
  const qtyText = (r?: QtyItem) => (r ? [`포스터 ${fmtN(r.qty)}`, r.active ? "" : "꺼짐"].filter(Boolean).join(", ") : "—");
  const diffTable = <T extends HallItem | QtyItem>(d: Diff<T>, desc: (r?: T) => string) => {
    const rows = [
      ...d.add.map((r) => ({ tag: "추가", cls: "add", r, before: undefined as T | undefined })),
      ...d.change.map((c) => ({ tag: c.before.active ? "변경" : "다시 켬", cls: "", r: c.after, before: c.before })),
      ...d.off.map((r) => ({ tag: "끔", cls: "rm", r, before: r })),
    ];
    if (!rows.length) return <p className="desc">바뀌는 행이 없습니다 (같음 {fmtN(d.same.length)}행).</p>;
    return (
      <>
        <p className="desc">같음 {fmtN(d.same.length)}행. {d.off.length > 0 && `파일에 없는 기존 ${formats.join("·")} 행 ${d.off.length}건은 지우지 않고 '꺼짐'으로 바꿉니다. `}다른 포맷(ULTRA 4DX·기타·전체) 행은 건드리지 않습니다.</p>
        <div className="pv-tbl" style={{ flex: "none", maxHeight: 420 }}>
          <table>
            <thead><tr><th>구분</th><th>극장</th><th>포맷</th><th>지금</th><th>파일</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={`${c.tag}-${keyOf(c.r)}`} className={c.cls}>
                  <td>{c.tag}</td><td className="nm">{nameOf(c.r.code)}</td><td>{c.r.format}</td>
                  <td className="mute">{desc(c.before)}</td><td>{c.tag === "끔" ? "—" : desc(c.r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  return (
    <div className="box">
      <h4>IMC 표 올리기 (특별관 보유 + 고정 수량) {file && <span className="tag t-gray">{file.name}</span>}
        <a className="lnk" style={{ marginLeft: "auto" }} onClick={onClose}>닫기</a>
      </h4>
      <p className="desc">{IMC_DESC} 'SX'는 SCREENX 로 봅니다. 파일에 있는 포맷(예: IMAX·4DX·SCREENX)만 교체하고, 그 포맷에서 파일에 없는 기존 행은 끕니다.</p>
      {phase === "pick" && (
        <>
          <label className="mu-drop">
            <input type="file" accept=".xlsx,.xls" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
            엑셀(.xlsx)을 고르세요 · 예: (IMC팀) 특별관 포스터_극장별 수량.xlsx
            <div className="desc" style={{ marginTop: 6 }}>저장 전에는 아무것도 바뀌지 않습니다.</div>
          </label>
          {err && <div className="mu-msg err">{err}</div>}
        </>
      )}
      {phase === "reading" && <div className="mu-msg amb">파일을 읽는 중…</div>}
      {phase === "preview" && file && parsed && (
        <>
          <div className="mu-opts">
            <span>{file.sheet} · 머리글 {parsed.headRow + 1}줄 · 블록 {parsed.blocks.map((b) => `${b.format} ${colLetter(b.left)}~${colLetter(b.qtyCol)}열`).join(", ") || "없음"}</span>
          </div>
          <div className="mu-sum">
            <div><span>극장 × 포맷</span><b>{fmtN(parsed.halls.length)}</b> · 극장 {fmtN(names.length)}곳</div>
            <div><span>특별관 보유</span>추가 <b>{fmtN(hallDiff.add.length)}</b> · 변경 {fmtN(hallDiff.change.length)} · 끔 {fmtN(hallDiff.off.length)}</div>
            <div><span>고정 수량</span>추가 <b>{fmtN(qtyDiff.add.length)}</b> · 변경 {fmtN(qtyDiff.change.length)} · 끔 {fmtN(qtyDiff.off.length)}</div>
            <div><span>극장 이름</span>{unmatched.length ? `안 맞음 ${unmatched.length}곳` : "모두 맞음"}{autoFixed.length ? ` · 자동 연결 ${autoFixed.length}곳` : ""}</div>
            <div style={{ gridColumn: "span 2" }}><span>비교 기준</span>{cur.note}</div>
          </div>
          <div className="seg2" style={{ marginTop: 0, marginBottom: 12 }}>
            <a className={tab === "blocks" ? "on" : ""} onClick={() => setTab("blocks")}>블록 합계</a>
            <a className={tab === "halls" ? "on" : ""} onClick={() => setTab("halls")}>특별관 보유 {count(hallDiff)}</a>
            <a className={tab === "qty" ? "on" : ""} onClick={() => setTab("qty")}>고정 수량 {count(qtyDiff)}</a>
            <a className={tab === "sites" ? "on" : ""} onClick={() => setTab("sites")}>극장 이름{unmatched.length ? ` ${unmatched.length}` : ""}</a>
            <a className={tab === "checks" ? "on" : ""} onClick={() => setTab("checks")}>검사 {checks.length}</a>
          </div>
          {tab === "blocks" && (
            <div className="pv-tbl" style={{ flex: "none" }}>
              <table>
                <thead><tr><th>포맷</th><th>제목</th><th className="r">극장</th><th className="r">좌석 합</th><th className="r">포스터 합</th><th className="r">합계 줄</th><th>비교</th></tr></thead>
                <tbody>
                  {parsed.blocks.map((b) => {
                    const same = b.total?.qty == null ? null : b.total.qty === b.qty;
                    return (
                      <tr key={b.format}>
                        <td><b>{b.format}</b></td><td className="mute">{b.title}</td>
                        <td className="r">{fmtN(b.rows)}</td><td className="r">{fmtN(b.seats)}</td><td className="r"><b>{fmtN(b.qty)}</b></td>
                        <td className="r">{b.total ? `${fmtN(b.total.qty)} (${b.total.line}줄)` : "없음"}</td>
                        <td>{same == null ? <span className="tag t-gray">합계 줄 없음</span> : same ? <span className="tag t-ok">같음</span> : <span className="tag t-red">다름</span>}</td>
                      </tr>
                    );
                  })}
                  {!parsed.blocks.length && <tr><td colSpan={7} className="empty">읽은 블록이 없습니다. '검사' 탭을 보세요</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {tab === "halls" && diffTable(hallDiff, hallText)}
          {tab === "qty" && diffTable(qtyDiff, qtyText)}
          {tab === "sites" && (
            <fieldset disabled={!!save} style={{ border: 0, padding: 0, margin: 0 }}>
              {autoFixed.length > 0 && (
                <p className="desc">자동 연결: {autoFixed.map((n) => `${n} → ${match(n).site?.name} (${match(n).how})`).join(", ")}</p>
              )}
              <p className="desc">IMC 표 업로드에서는 새 극장을 만들지 않습니다. 새 극장은 운영계획·실적 업로드나 '극장 기준정보' 탭에서 추가하세요.</p>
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
    </div>
  );
}
