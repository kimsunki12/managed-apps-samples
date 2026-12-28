// 관리 화면의 해설지 링크 표 (차수·기술분야별). SharePoint [HR] Explanation Links 목록에 바로 저장한다
// 근거: 02_질문목록 C8 (2026-10-27 고객 담당자: 기준정보 관리 화면에서 차수·기술분야별로 관리)
// 입력 상태 규칙 (Codex 리뷰 ddca3fa P2 2건)
//   - 회차가 바뀌면 입력을 비우고 그 회차를 새로 읽는다. 읽기 전·읽기 실패 때는 저장하지 못한다
//   - 한 행을 저장한 뒤에는 목록을 다시 읽되, 그 행의 값·ETag와 입력만 바꾼다. 다른 행은 처음 읽은 ETag를 둔다
//     (다른 행의 외부 변경을 충돌로 잡기 위해, Codex 재리뷰 d692939 ①)
//   - 회차를 열 때마다 세대 번호를 올리고, 이전 세대의 늦은 응답은 버린다 (같은 회차로 돌아와도, d692939 ②)
// 「폴더의 해설지로 링크 만들기」: 그 해의 해설지 폴더(연도 · 차수 폴더) PDF · Word마다 조직 내 보기 공유 링크를 만들어 비어 있는 차수 · 기술분야에 넣는다 (결정기록 C7)
import { useEffect, useRef, useState } from "react";
import type { BatchRound } from "../data/store";
import { EXPLANATION_TITLE, isExplanationListMissing, type ExplanationLink } from "../data/explanationLinkStore";
import { FLOW_USES_PERSONAL_BODY, loadExplanationFolderChoices, loadExplanationLinks, putExplanationFileLink, putExplanationLink, syncExplanationYear } from "../data/noticeLists";
import type { FolderChoices, YearSyncResult } from "../data/explanationFolderSync";
import { chosenFileOf, type SyncChange } from "../domain/explanationFolder";
import { normalizeExplanationUrl, roundKeyOf } from "../domain/explanationLinks";
import { ExplanationLinksImport } from "./ExplanationLinksImport";

type Links = Map<string, ExplanationLink>;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const CHANGE_TEXT: Record<SyncChange, string> = {
  created: "새로 넣음 (조직 내 보기 링크)", updated: "공유 링크로 바꿈", relinked: "파일 주소를 공유 링크로 바꿈",
  unchanged: "이미 같음", kept: "이미 링크가 있어 그대로 둠", failed: "넣지 못함 (아래 이유)",
};
/** 서버 상대 경로 → 화면에 보일 폴더 (CONTOSO/해설지/2026) */
const shortFolder = (folder: string) => { const i = folder.indexOf("/해설지"); return i < 0 ? folder : `CONTOSO${folder.slice(i)}`; };
const FOLDER_BUSY = "\u0000folder";

export function ExplanationLinksEditor({ batch, fields }: { batch: BatchRound; fields: string[] }) {
  const roundKey = roundKeyOf(batch);
  /** 회차를 열 때마다 올린다. 저장·다시 읽기 응답은 시작할 때의 세대와 같을 때만 반영한다 */
  const generation = useRef(0);
  /** null: 읽는 중이거나 읽지 못함 → 저장 불가 */
  const [links, setLinks] = useState<Links | null>(null);
  const [loadError, setLoadError] = useState("");
  /** 링크 목록 자체가 SharePoint에 없다(HTTP 404). 다른 읽기 오류(loadError)와 따로 안내한다 */
  const [listMissing, setListMissing] = useState(false);
  /** 「다시 확인」을 누를 때마다 올려 같은 회차를 다시 읽는다 */
  const [recheck, setRecheck] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  /** 「폴더의 해설지로 링크 만들기」 결과 (회차를 열 때마다 비운다) */
  const [sync, setSync] = useState<YearSyncResult | null>(null);
  /** 해설지 폴더에서 한 분야에 파일이 여럿이라 사람이 골라야 하는 분야 (읽기 실패는 선택 칸만 없는 것으로 둔다) */
  const [choices, setChoices] = useState<FolderChoices | null>(null);

  useEffect(() => {
    let cancelled = false;
    setChoices(null);
    loadExplanationFolderChoices(roundKey).then((c) => { if (!cancelled) setChoices(c); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [roundKey, recheck]);
  useEffect(() => {
    let cancelled = false;
    generation.current += 1;
    setLinks(null); setDrafts({}); setLoadError(""); setListMissing(false); setMessage(null); setBusy(""); setSync(null);
    loadExplanationLinks(roundKey)
      .then((m) => { if (!cancelled) { setLinks(m); setDrafts(Object.fromEntries([...m].map(([f, l]) => [f, l.url]))); } })
      .catch((e) => {
        if (cancelled) return;
        if (isExplanationListMissing(e)) setListMissing(true);
        else setLoadError(`해설지 링크를 읽지 못해 저장할 수 없습니다: ${messageOf(e)}`);
      });
    return () => { cancelled = true; };
  }, [roundKey, recheck]);

  const ambiguousOf = new Map((choices?.ambiguous ?? []).map((a) => [a.field, a.files] as const));
  const rows = [...new Set([...fields, ...(links ? [...links.keys()] : []), ...ambiguousOf.keys()])];
  const problemOf = (v: string) => { if (!v.trim()) return ""; try { normalizeExplanationUrl(v.trim()); return ""; } catch (e) { return messageOf(e); } };

  async function save(field: string) {
    if (!links) return;
    const g = generation.current;
    const live = () => generation.current === g;
    setBusy(field); setMessage(null);
    // 여러 개 중에서 고른 파일이면 그 파일의 조직 내 보기 공유 링크를 만들어(있으면 그 링크) 저장한다. 그 밖에는 입력한 주소 그대로
    const file = ambiguousOf.get(field)?.find((f) => f.url === (drafts[field] ?? "").trim());
    try {
      const r = file ? await putExplanationFileLink(roundKey, field, file, links.get(field)) : await putExplanationLink(roundKey, field, drafts[field] ?? "", links.get(field));
      if (live()) setMessage({ text: `${field}: ${{ created: "넣었습니다", updated: "고쳤습니다", deleted: "지웠습니다", unchanged: "바뀐 것이 없습니다" }[r]}${file ? ` (${file.name}의 조직 내 보기 링크)` : ""}`, error: false });
      if (file) loadExplanationFolderChoices(roundKey).then((c) => { if (live()) setChoices(c); }).catch(() => undefined);
    } catch (e) {
      if (live()) setMessage({ text: messageOf(e), error: true });
    }
    // 성공·실패 모두 다시 읽어 저장한 행의 값·ETag와 입력만 서버 값으로 바꾼다
    try {
      const fresh = await loadExplanationLinks(roundKey);
      if (!live()) return;
      setLinks((prev) => {
        if (!prev) return prev;
        const next = new Map(prev);
        const row = fresh.get(field);
        if (row) next.set(field, row); else next.delete(field);
        return next;
      });
      setDrafts((d) => ({ ...d, [field]: fresh.get(field)?.url ?? "" }));
    } catch (e) {
      if (live()) {
        setLinks(null);
        if (isExplanationListMissing(e)) setListMissing(true);
        else setLoadError(`해설지 링크를 다시 읽지 못해 저장을 막았습니다: ${messageOf(e)}`);
      }
    } finally {
      if (live()) setBusy("");
    }
  }

  /** 그 해의 해설지 폴더 PDF · Word로 차수마다 비어 있는 분야에 조직 내 보기 링크를 넣는다. 이미 있는 링크는 바꾸지 않는다. 입력 중인 칸은 그대로 둔다 */
  async function importFromFolder() {
    if (!links) return;
    const g = generation.current;
    const live = () => generation.current === g;
    const before = links;
    setBusy(FOLDER_BUSY); setMessage(null); setSync(null);
    try {
      const r = await syncExplanationYear(batch.year);
      if (!live()) return;
      setSync(r);
      loadExplanationFolderChoices(roundKey).then((c) => { if (live()) setChoices(c); }).catch(() => undefined);
      const fresh = await loadExplanationLinks(roundKey);
      if (!live()) return;
      setLinks(fresh);
      setDrafts((d) => {
        const next = { ...d };
        for (const f of new Set([...before.keys(), ...fresh.keys()])) {
          if ((d[f] ?? "") === (before.get(f)?.url ?? "")) next[f] = fresh.get(f)?.url ?? "";
        }
        return next;
      });
    } catch (e) {
      if (live()) setMessage({ text: `해설지 폴더에서 링크를 만들지 못했습니다: ${messageOf(e)}`, error: true });
    } finally {
      if (live()) setBusy("");
    }
  }

  return (
    <section className="processing-card">
      <h2>해설지 링크 ({batch.year}년 {batch.round}차)</h2>
      <p className="upload-help">기술분야별 문항 해설지 SharePoint 링크를 넣습니다. 「발송 목록에 쓰기」 때 그 기술분야 대상자의 메일 버튼 링크로 들어갑니다.
        {FLOW_USES_PERSONAL_BODY ? "" : " 지금은 흐름이 대상자별 링크를 바꿔 넣기 전이라 메일에는 공통 임시 링크가 나갑니다."}</p>
      <p className="upload-help">해설지 PDF(또는 Word)를 SharePoint <code>CONTOSO/해설지/{batch.year}/</code> 폴더에 <code>CONTOSO_&lt;코드&gt;_Set01….pdf</code> 이름 그대로 올리고 「폴더의 해설지로 링크 만들기」를 누르면,
        파일마다 <b>조직 내 보기 공유 링크</b>(사내 계정이면 열림, 익명 링크 아님)를 만들어 {batch.year}년 모든 차수의 비어 있는 기술분야에 넣습니다.
        차수는 파일명의 Set 번호로 정합니다(Set01 → 1차수, 「2차수」 표기도 됨). 차수별로 나눠 두려면 <code>CONTOSO/해설지/{roundKey}/</code>에 올려도 됩니다.
        이미 링크가 있는 기술분야는 바꾸지 않고, 「발송 목록에 쓰기」 때도 그 차수의 빈 칸을 같은 방식으로 채웁니다.
        이름 규칙에 맞지 않는 파일은 이유와 함께 보여 줄 뿐 추측해서 넣지 않고, 원천 · 결과지 폴더나 다른 라이브러리의 파일에는 링크를 만들지 않습니다.</p>
      <p className="upload-help">해설지가 이 폴더가 아니라 다른 라이브러리나 개인 OneDrive에 있고 파일별 공유 링크 표가 있으면, 아래 「해설지 링크 목록으로 한 번에 등록」으로 모든 차수 · 기술분야를 한 번에 넣습니다.</p>
      <ExplanationLinksImport year={batch.year} onSaved={() => setRecheck((n) => n + 1)} />
      {loadError && <p className="runtime-error" role="alert">{loadError}</p>}
      {listMissing && (
        <div className="runtime-error" role="alert" style={{ margin: "0 0 14px" }}>
          <p style={{ margin: "0 0 6px" }}><b>해설지 링크 목록이 SharePoint에 없습니다.</b> 「{EXPLANATION_TITLE}」 목록을 먼저 만들어야 링크를 저장할 수 있습니다.</p>
          <ul style={{ margin: "0 0 8px", paddingLeft: 20 }}>
            <li>목록이 없는 채로 「발송 목록에 쓰기」를 하면 아무것도 쓰지 않고 멈춥니다. 링크 없이 쓰면 모든 대상자 메일의 「해설지 보기」 칸이 회색 「링크 준비 중」 상자로 나가기 때문입니다.</li>
            <li>목록 만들기는 앱 관리자에게 요청하세요. 승인을 받은 뒤 관리자가 따로 만듭니다.</li>
            <li>목록이 이미 있는데도 이 안내가 나오면 앱 설정의 사이트 주소(SITE_URL)를 확인하세요.</li>
          </ul>
          <button type="button" className="btn-secondary" onClick={() => setRecheck((n) => n + 1)}>다시 확인</button>
        </div>
      )}
      {message && <p className={message.error ? "runtime-error" : "upload-help"} role="status">{message.text}</p>}
      {links && (
        <p style={{ margin: "0 0 10px" }}>
          <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => void importFromFolder()}>{busy === FOLDER_BUSY ? "링크 만드는 중…" : "폴더의 해설지로 링크 만들기"}</button>
        </p>
      )}
      {sync && <YearSyncReport roundKey={roundKey} sync={sync} />}
      {!links && !loadError && !listMissing ? <p>읽는 중…</p> : (
        <table className="data-table">
          <thead><tr><th>기술분야</th><th>해설지 링크 (https)</th><th></th></tr></thead>
          <tbody>
            {rows.map((f) => {
              const value = drafts[f] ?? "";
              const problem = problemOf(value);
              const changed = !!links && value.trim() !== (links.get(f)?.url ?? "");
              const files = ambiguousOf.get(f);
              const chosen = files ? chosenFileOf(files, value.trim()) : undefined;
              return (
                <tr key={f}>
                  <td>{f}</td>
                  <td>
                    {files && (
                      <p style={{ margin: "0 0 4px" }}>
                        <label>파일이 여러 개입니다. 하나를 고르세요{" "}
                          <select aria-label={`${f} 해설지 파일 고르기`} value={chosen?.url ?? ""} disabled={!links || !!busy}
                            onChange={(e) => { const x = files.find((y) => y.url === e.target.value); if (x) setDrafts((d) => ({ ...d, [f]: x.shareUrl ?? x.url })); }}>
                            <option value="" disabled>{value.trim() && !chosen ? "직접 넣은 다른 링크" : "파일을 고르세요"}</option>
                            {files.map((x) => <option key={x.url} value={x.url}>{x.name}</option>)}
                          </select>
                        </label>
                      </p>
                    )}
                    <input type="url" value={value} placeholder="https://…" aria-label={`${f} 해설지 링크`} style={{ width: "100%" }} disabled={!links}
                    onChange={(e) => setDrafts((d) => ({ ...d, [f]: e.target.value }))} />{problem && <small className="runtime-error">{problem}</small>}</td>
                  <td><button type="button" className="btn-secondary" disabled={!links || !!busy || !changed || !!problem} onClick={() => void save(f)}>{busy === f ? "저장 중…" : "저장"}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** 「폴더의 해설지로 링크 만들기」 결과: 차수 · 분야마다 넣은 것, 한 분야에 파일이 여럿인 경우, 읽지 못한 파일과 이유, 실패 */
function YearSyncReport({ roundKey, sync }: { roundKey: string; sync: YearSyncResult }) {
  const rows = sync.rounds.flatMap((r) => r.rows.map((row) => ({ roundKey: r.roundKey, ...row })));
  const ambiguous = sync.rounds.flatMap((r) => r.scan.ambiguous.filter((a) => r.unresolved.includes(a.field)).map((a) => ({ roundKey: r.roundKey, ...a })));
  const unmatched = sync.unmatched.map((u, i) => (
    <p key={`${u.folder}/${u.name}-${i}`} className="runtime-error" style={{ margin: "6px 0 0" }}>매칭 안 됨: {u.name} (<code>{shortFolder(u.folder)}/</code>) — {u.reason}</p>
  ));
  if (sync.folderMissing) return (
    <div className="upload-help" role="status" style={{ margin: "0 0 14px" }}>
      <p style={{ margin: 0 }}>해설지 폴더 <code>{shortFolder(sync.yearFolder)}/</code>(또는 <code>{shortFolder(sync.yearFolder)}-1/</code> 같은 차수 폴더)가 없습니다. 폴더를 만들고 해설지를 올리면 링크를 만들 수 있습니다.</p>
      {unmatched}
    </div>
  );
  const empty = !rows.length && !ambiguous.length && !sync.unmatched.length;
  return (
    <div className="upload-help" role="status" style={{ margin: "0 0 14px" }}>
      <p style={{ margin: "0 0 6px" }}>{sync.year}년 해설지 폴더(<code>{shortFolder(sync.yearFolder)}/</code>와 차수 폴더)에서 읽은 결과: 새로 넣음 {sync.created}건{sync.updated ? ` · 바꿈 ${sync.updated}건` : ""}{sync.failed.length ? ` · 실패 ${sync.failed.length}건` : ""}</p>
      {empty && <p style={{ margin: 0 }}>폴더에 해설지 PDF · Word가 없습니다.</p>}
      {!!rows.length && (
        <table className="data-table">
          <thead><tr><th>차수</th><th>기술분야</th><th>파일</th><th>결과</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={`${r.roundKey}|${r.field}`}><td>{r.roundKey}</td><td>{r.field}</td><td>{r.file}</td><td>{CHANGE_TEXT[r.change]}</td></tr>)}</tbody>
        </table>
      )}
      {ambiguous.map((a) => (
        <p key={`${a.roundKey}|${a.field}`} style={{ margin: "6px 0 0" }}>{a.roundKey} {a.field}: 파일이 {a.files.length}개({a.files.map((f) => f.name).join(", ")})라 자동으로 넣지 않았습니다.{" "}
          {a.roundKey === roundKey ? "아래 표에서 파일을 하나 고르고 「저장」을 누르세요." : `${a.roundKey} 차수를 열어 파일을 고르세요.`}</p>
      ))}
      {unmatched}
      {sync.failed.map((f) => <p key={`${f.roundKey}|${f.field}`} className="runtime-error" style={{ margin: "6px 0 0" }}>{f.roundKey} {f.field} ({f.file}): 링크를 넣지 못했습니다 — {f.error}</p>)}
      {rows.some((r) => r.change === "kept") && <p style={{ margin: "6px 0 0" }}>「그대로 둠」인 분야를 폴더 파일의 공유 링크로 바꾸려면 그 칸을 비우고 저장한 뒤 다시 누르세요.</p>}
    </div>
  );
}
