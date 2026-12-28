// 해설지 링크 목록(분야 · 세트/차수 · PDF 파일명 · 개별 공유 URL)을 붙여 넣거나 Excel로 올려 한 번에 등록한다 (결정기록 J71)
// 순서: 읽기 → 미리 보기(차수 · 분야 · 결과, 거부한 줄과 이유) → 「저장」. 저장을 누르기 전에는 SharePoint에 아무것도 쓰지 않는다
//   - 연도는 지금 고른 회차의 연도, 차수는 목록의 세트/차수(Set01 = 1차수). 한 번에 그 연도의 여러 차수를 넣는다
//   - 목록에 없는 분야의 링크는 그대로 둔다. 거부한 줄은 저장하지 않는다
//   - 읽기를 새로 시작하거나 회차(연도)가 바뀌면 세대 번호를 올려 이전 읽기 · 저장의 늦은 응답을 버린다
import { useEffect, useRef, useState } from "react";
import { EXPLANATION_TITLE, isExplanationListMissing } from "../data/explanationLinkStore";
import type { ImportResult, LinksByRound } from "../data/explanationLinkImport";
import { importExplanationLinks, loadExplanationLinksForRounds } from "../data/noticeLists";
import { readXlsxSheets } from "../data/xlsxRows";
import { parseExplanationList, planExplanationImport, rowsOfPastedText, type ImportRow, type ListLink, type ListSheet, type ParsedLinkList } from "../domain/explanationLinkList";

const CHANGE_TEXT = { created: "새로 넣음", updated: "바꿈", unchanged: "이미 같음" } as const;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const HEADER_MISSING = "머리글 행(분야 · 세트/차수 · PDF 파일명 · 개별 공유 URL)을 찾지 못했습니다. 표의 머리글 행까지 함께 복사하거나, 머리글 행이 있는 Excel 파일을 올려 주세요.";

interface Preview { source: string; parsed: ParsedLinkList; rows: ImportRow[] | null; current: LinksByRound | null; loadError: string }

const roundKeysOf = (parsed: ParsedLinkList) => [...new Set(parsed.links.map((l) => l.roundKey))];
const loadErrorText = (e: unknown) => (isExplanationListMissing(e)
  ? `「${EXPLANATION_TITLE}」 목록이 SharePoint에 없어 저장할 수 없습니다. 목록을 먼저 만들어 주세요.`
  : `지금 등록된 링크를 읽지 못해 저장할 수 없습니다: ${messageOf(e)}`);

export function ExplanationLinksImport({ year, onSaved }: { year: number; onSaved: () => void }) {
  const generation = useRef(0);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "read" | "save">("");
  const [result, setResult] = useState<ImportResult | null>(null);
  useEffect(() => {
    generation.current += 1;
    setPreview(null); setError(""); setBusy(""); setResult(null);
  }, [year]);

  async function read(source: string, sheets: () => ListSheet[] | Promise<ListSheet[]>) {
    const g = ++generation.current;
    const live = () => generation.current === g;
    setPreview(null); setError(""); setResult(null); setBusy("read");
    try {
      const parsed = parseExplanationList(await sheets(), year);
      if (!live()) return;
      if (!parsed.headerFound) { setError(HEADER_MISSING); return; }
      let rows: ImportRow[] | null = null;
      let current: LinksByRound | null = null;
      let loadError = "";
      if (parsed.links.length) {
        try {
          current = await loadExplanationLinksForRounds(roundKeysOf(parsed));
          rows = planExplanationImport(parsed.links, current);
        } catch (e) { loadError = loadErrorText(e); }
      }
      if (live()) setPreview({ source, parsed, rows, current, loadError });
    } catch (e) {
      if (live()) setError(`목록을 읽지 못했습니다: ${messageOf(e)}`);
    } finally {
      if (live()) setBusy("");
    }
  }

  async function save() {
    if (!preview?.rows || !preview.current) return;
    const g = ++generation.current;
    const live = () => generation.current === g;
    const { rows, current, parsed } = preview;
    setBusy("save"); setError(""); setResult(null);
    try {
      const r = await importExplanationLinks(rows, current);
      if (!live()) return;
      setResult(r);
      onSaved();
      // 저장한 뒤 다시 읽어 미리 보기의 결과 칸을 지금 링크 기준으로 고친다 (다시 저장해도 같은 줄은 「이미 같음」)
      try {
        const fresh = await loadExplanationLinksForRounds(roundKeysOf(parsed));
        if (live()) setPreview((p) => p && { ...p, current: fresh, rows: planExplanationImport(p.parsed.links, fresh) });
      } catch (e) {
        if (live()) setPreview((p) => p && { ...p, current: null, rows: null, loadError: loadErrorText(e) });
      }
    } catch (e) {
      if (live()) setError(`저장하지 못했습니다: ${messageOf(e)}`);
    } finally {
      if (live()) setBusy("");
    }
  }

  const rows = preview?.rows ?? null;
  const count = (change: ImportRow["change"]) => rows?.filter((r) => r.change === change).length ?? 0;
  const toWrite = count("created") + count("updated");
  const perRound = preview ? [...preview.parsed.links.reduce((m, l) => m.set(l.round, (m.get(l.round) ?? 0) + 1), new Map<number, number>())] : [];
  const manySheets = !!preview && new Set([...preview.parsed.links.map((l) => l.sheet), ...preview.parsed.rejected.map((r) => r.sheet)]).size > 1;

  return (
    <details className="expl-import" style={{ margin: "0 0 14px" }}>
      <summary>해설지 링크 목록으로 한 번에 등록 (붙여 넣기 · Excel, {year}년 모든 차수)</summary>
      <p className="upload-help">Contoso 해설지 링크 표(분야 · 세트/차수 · PDF 파일명 · 개별 공유 URL)를 머리글 행부터 복사해 붙여 넣거나, 그 표가 있는 Excel 파일을 고르세요.
        세트 번호가 응시차수입니다(Set01 = {year}년 1차수). 분야는 앱의 표준 기술분야로 바꿔 넣고(예: SWE(WEB) → SW(WEB), BA → SW(BA), NW → N/W), 바꿀 수 없는 줄은 이유와 함께 보여 주고 넣지 않습니다.
        미리 보기를 확인한 뒤 「저장」을 눌러야 저장됩니다. 목록에 없는 기술분야의 링크는 그대로 둡니다.</p>
      <textarea rows={5} value={text} style={{ width: "100%" }} aria-label="해설지 링크 목록 붙여 넣기" placeholder={"번호\t분야\t세트/차수\tPDF 파일명\t개별 공유 URL\n1\tAA\tSet01\tCONTOSO_AA_Set01_V3.0.pdf\thttps://…"}
        disabled={!!busy} onChange={(e) => setText(e.target.value)} />
      <p style={{ margin: "6px 0 10px", display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn-secondary" disabled={!!busy || !text.trim()} onClick={() => void read("붙여 넣은 목록", () => [{ name: "붙여 넣은 목록", rows: rowsOfPastedText(text) }])}>
          {busy === "read" ? "읽는 중…" : "붙여 넣은 목록 읽기"}</button>
        <label className="btn-secondary" aria-disabled={!!busy}>Excel 파일(.xlsx)에서 읽기
          <input type="file" accept=".xlsx" hidden disabled={!!busy} onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void read(file.name, async () => readXlsxSheets(new Uint8Array(await file.arrayBuffer())));
          }} />
        </label>
      </p>
      {error && <p className="runtime-error" role="alert">{error}</p>}
      {preview && (
        <div role="status">
          <p style={{ margin: "0 0 6px" }}><b>{preview.source}</b>: 링크 {preview.parsed.links.length}건
            {perRound.length ? ` (${perRound.map(([round, n]) => `${round}차수 ${n}건`).join(" · ")})` : ""}
            {rows ? ` · 새로 넣음 ${count("created")} · 바꿈 ${count("updated")} · 이미 같음 ${count("unchanged")}` : ""}
            {preview.parsed.rejected.length ? ` · 넣지 않은 줄 ${preview.parsed.rejected.length}` : ""}
            {preview.parsed.repeated ? ` · 같은 줄이 또 나와 한 번만 쓴 줄 ${preview.parsed.repeated}` : ""}</p>
          {!!preview.parsed.skippedSheets.length && <p className="upload-help" style={{ margin: "0 0 6px" }}>링크를 하나도 읽지 못한 시트는 넘겼습니다: {preview.parsed.skippedSheets.join(", ")}</p>}
          {preview.loadError && <p className="runtime-error" role="alert">{preview.loadError}</p>}
          {!!preview.parsed.links.length && (
            <div style={{ maxHeight: 360, overflow: "auto", margin: "0 0 8px" }}>
              <table className="data-table">
                <thead><tr><th>차수</th><th>표준 기술분야</th><th>목록의 분야</th><th>세트/차수</th><th>파일명</th><th>결과</th><th>링크</th></tr></thead>
                <tbody>{(rows ?? preview.parsed.links as readonly (ListLink & { change?: ImportRow["change"] })[]).map((l) => (
                  <tr key={`${l.roundKey}|${l.field}`}>
                    <td>{year}년 {l.round}차수</td><td>{l.field}</td><td>{l.fieldText || "—"}</td><td>{l.setText || "—"}</td><td>{l.fileName || "—"}</td>
                    <td>{l.change ? CHANGE_TEXT[l.change] : "—"}</td>
                    <td><a href={l.url} target="_blank" rel="noreferrer">열기</a></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {!!preview.parsed.rejected.length && (
            <div className="runtime-error" style={{ margin: "0 0 8px" }}>
              <p style={{ margin: "0 0 4px" }}><b>넣지 않은 줄 {preview.parsed.rejected.length}개</b> (고친 뒤 다시 읽으면 넣습니다)</p>
              <ul style={{ margin: 0, paddingLeft: 20 }}>{preview.parsed.rejected.map((r) => (
                <li key={`${r.sheet}-${r.line}`}>{manySheets ? `${r.sheet} ` : ""}{r.line}행 {r.text} — {r.reason}</li>
              ))}</ul>
            </div>
          )}
          {rows && (
            <p style={{ margin: "0 0 6px" }}>
              <button type="button" className="btn-primary" disabled={!!busy || !toWrite} onClick={() => void save()}>
                {busy === "save" ? "저장 중…" : toWrite ? `저장 (새로 넣음 ${count("created")} · 바꿈 ${count("updated")})` : "저장할 것이 없습니다"}</button>
            </p>
          )}
        </div>
      )}
      {result && (
        <div className={result.failed.length ? "runtime-error" : "upload-help"} role="status">
          <p style={{ margin: 0 }}>저장했습니다: 새로 넣음 {result.created} · 바꿈 {result.updated} · 이미 같음 {result.unchanged}{result.failed.length ? ` · 저장하지 못함 ${result.failed.length}` : ""}</p>
          {result.failed.map((f) => <p key={`${f.roundKey}|${f.field}`} style={{ margin: "4px 0 0" }}>{f.roundKey} {f.field}: {f.reason}</p>)}
        </div>
      )}
    </details>
  );
}
