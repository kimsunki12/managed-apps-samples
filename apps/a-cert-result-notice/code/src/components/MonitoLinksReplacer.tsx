// J110 「정오답 링크 파일 바꾸기」: 이미 처리한 회차의 사람별 Monito 링크를 새 링크 파일(invitation_links 등) 값으로 바꾼다.
// 파일 여러 개(오프라인 · 온라인 등)를 한 번에 골라 회차별로 대조한 뒤, 바뀌는 사람이 있는 회차만 저장한다. 점수 · 검수 · AI 문장은 그대로다
import { useState } from "react";
import { readXlsxRows } from "../data/xlsxHeaders";
import { errorMessage, saveMonitoLinks } from "../data/sharepoint";
import { planLinkReplace, readLinkRows, type LinkFileRead, type LinkTarget } from "../domain/monitoLinkReplace";

type Picked = LinkFileRead & { sha256: string };
async function sha256(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}
const SHOW = 20;

export function MonitoLinksReplacer({ year, round, targets, disabled, onSaved }: { year: number; round: number; targets: LinkTarget[]; disabled?: boolean; onSaved: () => void }) {
  const [files, setFiles] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  const [error, setError] = useState("");
  const plan = files.length ? planLinkReplace(files, year, round, targets) : null;
  const ready = plan ? plan.batches.filter((b) => !b.blocked && b.runId && b.changed.length) : [];

  async function pick(list: FileList | null) {
    setDone([]); setError("");
    if (!list?.length) { setFiles([]); return; }
    const read = await Promise.all([...list].map(async (f): Promise<Picked> => {
      const buffer = await f.arrayBuffer();
      const hash = await sha256(buffer);
      try { return { ...readLinkRows(f.name, readXlsxRows(new Uint8Array(buffer)).rows), sha256: hash }; }
      catch (e) { return { name: f.name, rows: [], problems: [], error: errorMessage(e), sha256: hash }; }
    }));
    setFiles(read);
  }

  async function save() {
    if (!plan) return;
    setBusy(true); setError(""); setDone([]);
    const lines: string[] = [];
    try {
      for (const b of ready) {
        const sources = files.filter((f) => b.files.includes(f.name)).map((f) => ({ name: f.name, sha256: f.sha256 }));
        const saved = await saveMonitoLinks(b.key, b.runId!, b.links, sources, b.changed.length);
        lines.push(`${b.label}: ${saved.changed}명 바꿈 (저장된 링크 ${saved.total}명)`);
        setDone([...lines]);
      }
      setFiles([]);
      onSaved();
    } catch (e) {
      setError(`${lines.length ? `${lines.length}개 회차는 저장했고, 다음 회차에서 멈췄습니다: ` : ""}${errorMessage(e)}`);
      onSaved();
    } finally { setBusy(false); }
  }

  return <div className="monito-links">
    <p className="mail-muted">Monito 링크 파일(…_invitation_links.xlsx 또는 …_result_links.xlsx)을 골라 이미 처리한 회차의 사람별 「정오답 확인」 링크를 바꿉니다.
      점수 · 검수 상태 · 검수에서 고친 내용 · AI 진단 문장은 바뀌지 않습니다. 오프라인 · 온라인 파일을 함께 고르면 파일 이름으로 회차를 나눠 넣습니다.
      여러 번 바꿔도 앞의 교체는 남고, 이번 파일에 없는 사람은 지금 링크를 그대로 둡니다. 검수 대기 회차에서도 쓸 수 있습니다.</p>
    <input type="file" accept=".xlsx" multiple disabled={disabled || busy} aria-label="정오답 링크 파일 고르기" onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
    {plan && <div className="monito-links-plan" role="status">
      {plan.fileErrors.map((f) => <p key={f.file} className="runtime-error">✕ {f.file}: {f.error}</p>)}
      {plan.unrouted.map((f) => <p key={f.file} className="runtime-error">✕ {f.file}: {f.reason}. 이 파일은 쓰지 않습니다.</p>)}
      {plan.rowProblems.length > 0 && <details><summary>읽지 않은 행 {plan.rowProblems.length}개</summary><ul>{plan.rowProblems.map((p, i) => <li key={i}>{p}</li>)}</ul></details>}
      {plan.batches.map((b) => <div key={b.key} className="monito-links-batch">
        <b>{b.label}</b> <span className="mail-muted">({b.files.join(", ")})</span>
        {b.blocked ? <p className="runtime-error">{b.blocked}</p> : <p>
          바뀜 <b>{b.changed.length}명</b> · 이미 같음 {b.same}명 · 파일에 없음(지금 링크 유지) {b.missing.length}명
          {b.conflicts.length > 0 && <> · <span className="runtime-error">중복(파일끼리 링크가 다름, 바꾸지 않음) {b.conflicts.length}명</span></>}
          {b.extra.length > 0 && <> · 이 회차 응시자가 아님 {b.extra.length}명</>}</p>}
        {b.changed.length > 0 && <details><summary>바뀌는 사람 보기</summary><ul>
          {b.changed.slice(0, SHOW).map((c) => <li key={c.id}>{c.name} ({c.email}): {c.from || "(링크 없음)"} → {c.to}</li>)}
          {b.changed.length > SHOW && <li>… 외 {b.changed.length - SHOW}명</li>}</ul></details>}
        {b.conflicts.length > 0 && <details><summary>중복 보기</summary><ul>
          {b.conflicts.map((c) => <li key={c.email}>{c.email}: {c.urls.map((u) => `${u.url} (${u.file})`).join(" / ")}</li>)}</ul></details>}
        {b.missing.length > 0 && <details><summary>파일에 없는 사람 보기</summary><ul>
          {b.missing.slice(0, SHOW).map((p) => <li key={p.id}>{p.name} ({p.email})</li>)}
          {b.missing.length > SHOW && <li>… 외 {b.missing.length - SHOW}명</li>}</ul></details>}
        {b.extra.length > 0 && <details><summary>응시자가 아닌 이메일 보기</summary><ul>{b.extra.slice(0, SHOW).map((e) => <li key={e}>{e}</li>)}
          {b.extra.length > SHOW && <li>… 외 {b.extra.length - SHOW}개</li>}</ul></details>}
      </div>)}
      <button className="btn-primary" disabled={disabled || busy || !ready.length} onClick={() => void save()}>
        {busy ? "저장 중…" : ready.length ? `${ready.length}개 회차 링크 바꾸기 (${ready.reduce((n, b) => n + b.changed.length, 0)}명)` : "바꿀 링크가 없습니다"}</button>
    </div>}
    {done.length > 0 && <div role="status"><p>✔ 저장했습니다.</p><ul>{done.map((d) => <li key={d}>{d}</li>)}</ul>
      <p>이어서 할 일: 결과지 PDF를 다시 만들고(링크가 PDF 원본 지문에 들어 있어 예전 PDF는 「PDF 없음」으로 보입니다), 발송 목록을 이미 썼다면 다시 쓰세요.</p></div>}
    {error && <p className="runtime-error" role="alert">{error}</p>}
  </div>;
}
