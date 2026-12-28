// 해설지 폴더에 한 분야의 PDF · Word가 여러 개일 때 사람이 그중 하나를 고르는 선택 칸
// 고른 파일의 조직 내 보기 공유 링크를 만들어(있으면 그 링크) 직접 넣은 링크와 똑같이 해설지 링크 목록에 저장한다 (putExplanationFileLink).
// 자동 채움은 이미 링크가 있는 분야를 덮어쓰지 않으므로 고른 값은 그대로 남는다
// 읽기: 폴더 파일 목록, 그 파일들의 기존 공유 링크, 해설지 링크 목록. 쓰기: 고를 때 그 파일의 공유 링크와 그 분야의 링크 한 행뿐
import { useEffect, useRef, useState } from "react";
import { isExplanationListMissing, type ExplanationLink } from "../data/explanationLinkStore";
import { loadExplanationFolderChoices, loadExplanationLinks, putExplanationFileLink } from "../data/noticeLists";
import type { FolderChoices } from "../data/explanationFolderSync";
import { chosenFileOf } from "../domain/explanationFolder";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** fields: 이 화면에서 쓸 대상자의 기술분야. 이 분야에 해당하는 선택만 보인다. refresh: 값이 바뀌면 다시 읽는다 (쓰기가 끝난 뒤 등) */
export function ExplanationFilePicker({ roundKey, fields, refresh }: { roundKey: string; fields: readonly string[]; refresh?: unknown }) {
  const [state, setState] = useState<{ choices: FolderChoices; links: Map<string, ExplanationLink> } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const seq = useRef(0);

  async function read() {
    const mine = ++seq.current;
    try {
      const [choices, links] = await Promise.all([loadExplanationFolderChoices(roundKey), loadExplanationLinks(roundKey)]);
      if (mine === seq.current) { setState({ choices, links }); setError(""); }
    } catch (e) {
      // 링크 목록이 없는 경우는 다른 화면에서 안내한다. 여기서는 선택 칸만 숨긴다
      if (mine === seq.current) { setState(null); setError(isExplanationListMissing(e) ? "" : `해설지 파일 선택을 불러오지 못했습니다: ${messageOf(e)}`); }
    }
  }
  useEffect(() => { setState(null); setMessage(""); void read(); }, [roundKey, refresh]);

  async function choose(field: string, url: string) {
    const file = state?.choices.ambiguous.find((a) => a.field === field)?.files.find((f) => f.url === url);
    if (!state || !file) return;
    setBusy(field); setMessage("");
    try {
      await putExplanationFileLink(roundKey, field, file, state.links.get(field));
      setMessage(`${field}: ${file.name}의 조직 내 보기 링크를 저장했습니다. 다음 「발송 목록에 쓰기」부터 메일에 들어갑니다`);
    } catch (e) {
      setMessage(messageOf(e));
    }
    await read();
    setBusy("");
  }

  const wanted = new Set(fields);
  const pending = state ? state.choices.ambiguous.filter((a) => wanted.has(a.field)) : [];
  if (!pending.length && !error && !message) return null;
  return (
    <div className="nm-picker" role="group" aria-label="해설지 파일 고르기">
      {error && <p className="nm-err">{error}</p>}
      {pending.some((a) => !state?.links.get(a.field)?.url) && <p className="nm-warn">해설지 폴더에 한 분야의 파일이 여러 개 있습니다. 메일에 넣을 파일을 분야마다 하나 고르세요. 고르지 않으면 그 분야 메일의 「해설지 보기」는 「링크 준비 중」으로 나갑니다.</p>}
      {pending.map((a) => {
        const current = state?.links.get(a.field)?.url ?? "";
        const chosen = chosenFileOf(a.files, current);
        return (
          <p key={a.field}>
            <label>
              {a.field}: 여러 개{" "}
              <select aria-label={`${a.field} 해설지 파일`} value={chosen?.url ?? ""} disabled={!!busy} onChange={(e) => void choose(a.field, e.target.value)}>
                <option value="" disabled>{current && !chosen ? "직접 넣은 다른 링크를 쓰는 중 (바꾸려면 파일 고르기)" : "파일을 고르세요"}</option>
                {a.files.map((f) => <option key={f.url} value={f.url}>{f.name}</option>)}
              </select>
            </label>
            {busy === a.field && " 저장 중…"}
          </p>
        );
      })}
      {message && <p className="nm-ok" role="status">{message}</p>}
    </div>
  );
}
