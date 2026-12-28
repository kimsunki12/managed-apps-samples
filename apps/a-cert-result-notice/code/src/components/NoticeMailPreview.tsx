// 결과 안내 메일 미리보기. 본문은 PA 흐름(HRResultNotice)이 보낼 HTML을 같은 치환으로 만든다
// 본문은 sandbox iframe 안에 그려 앱 화면과 스타일·스크립트를 섞지 않는다
import { useEffect, useState, type ReactNode } from "react";
import type { ReportModel } from "../domain/reportModel";
import type { BatchRound } from "../data/store";
import { NOTICE_LABELS, escapeHtml, explanationValue, linkValueOrEmpty, noticeBodyHtml, noticeSubject, noticeValues, renderNoticeMail } from "../domain/noticeMail";
import { personalBodyHtml } from "../domain/noticeBody";
import { roundKeyOf } from "../domain/explanationLinks";
import { CURRENT_HREFS, FLOW_USES_PERSONAL_BODY, loadExplanationLinks, loadPdfUrls } from "../data/noticeLists";
import { isExplanationListMissing } from "../data/explanationLinkStore";
import "./noticeMail.css";

const FRAME_CSS = "<style>body{font-family:'Malgun Gothic',sans-serif;font-size:14px;line-height:1.6;color:#1d2433;margin:16px}th,td{text-align:left;font-size:13px}</style>";

/** 읽는 중 undefined, 못 읽으면 null, 없으면 "" */
type Loaded = string | null | undefined;
const loadedText = (v: Loaded, missing: string) => (v === undefined ? "읽는 중" : v === null ? "목록을 읽지 못함" : v || missing);

export function NoticeMailPreview({ m, employeeId, email, monitoUrl, batch, onOpenReport, extra }: {
  m: ReportModel; employeeId: string; email: string; monitoUrl: string; batch: BatchRound; onOpenReport: () => void; extra?: ReactNode;
}) {
  const values = noticeValues(m);
  // 이 대상자의 차수·기술분야 해설지 링크 (관리 화면에서 넣은 것)
  const [link, setLink] = useState<Loaded>(undefined);
  // 링크 목록 자체가 SharePoint에 없는 경우(못 읽은 것과 구분해 알린다)
  const [linkListMissing, setLinkListMissing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLink(undefined); setLinkListMissing(false);
    loadExplanationLinks(roundKeyOf(batch)).then((links) => { if (!cancelled) setLink(links.get(m.stdField)?.url ?? ""); })
      .catch((e) => { if (!cancelled) { setLink(null); setLinkListMissing(isExplanationListMissing(e)); } });
    return () => { cancelled = true; };
  }, [batch.year, batch.round, m.stdField]);
  // 이 대상자의 결과지 PDF (검수 화면에서 저장한 것, 결과지/<연도-차수>/<분야>/<사람>/… · 예전 결과지/<이메일>/…)
  const [pdfUrl, setPdfUrl] = useState<Loaded>(undefined);
  useEffect(() => {
    let cancelled = false;
    setPdfUrl(undefined);
    loadPdfUrls(batch).then((urls) => { if (!cancelled) setPdfUrl(urls.get(employeeId) ?? ""); })
      .catch(() => { if (!cancelled) setPdfUrl(null); });
    return () => { cancelled = true; };
  }, [batch.id, batch.activeRunId, employeeId]);
  // 대상자별 본문(To-be)은 흐름 R1 뒤에 나간다. 그 전에 나가는 공통 본문과 바꿔 볼 수 있게 한다
  const [afterFlow, setAfterFlow] = useState(true);
  const rowLinks = { ResultPdfUrl: linkValueOrEmpty(pdfUrl ?? ""), MonitoUrl: linkValueOrEmpty(monitoUrl), ExplanationUrl: link ? explanationValue(link) : "" };
  const personal = FLOW_USES_PERSONAL_BODY || afterFlow;
  const html = personal ? personalBodyHtml(m, rowLinks) : renderNoticeMail(noticeBodyHtml(m.year, CURRENT_HREFS), escapeHtml(m.name), NOTICE_LABELS, values);
  return (
    <div className="nm-wrap">
      <article className="nm-mail" aria-label="결과 안내 메일 미리보기">
        <header className="nm-head">
          <h2>{noticeSubject(m.year, batch.round, personal).replace("{{Name}}", m.name)}</h2>
          <dl>
            <dt>보내는 사서함</dt><dd>「관리」 탭에서 정한 발신 메일함 (정하지 않았으면 앱 기본값)</dd>
            <dt>받는 사람</dt><dd>{m.name} &lt;{email}&gt;</dd>
            <dt>결과 보고서</dt><dd><button type="button" className="nm-attach" onClick={onOpenReport}>📄 결과지 화면 열기</button></dd>
          </dl>
          {!FLOW_USES_PERSONAL_BODY && (
            <div className="nm-mode" role="group" aria-label="본문 보기">
              <button type="button" aria-pressed={afterFlow} onClick={() => setAfterFlow(true)}>대상자별 본문 (메일 흐름 갱신 후)</button>
              <button type="button" aria-pressed={!afterFlow} onClick={() => setAfterFlow(false)}>지금 발송되는 본문</button>
            </div>
          )}
        </header>
        <iframe className="nm-body" title="메일 본문" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={FRAME_CSS + html} />
      </article>
      <aside className="nm-side">
        {extra}
        <details className="nm-tech">
          <summary>메일 흐름(Power Automate) 입력값 · 결과지 주소 (기술 내용, 펼쳐 보기)</summary>
          <h3>메일 흐름(Power Automate) 입력값</h3>
          <p>발송은 메일 흐름(Power Automate)이 맡습니다. 아래 값이 두 목록에 들어가면 흐름이 위 본문을 만듭니다.</p>
          <table>
            <thead><tr><th></th><th>결과안내 목록<small>Label / Format</small></th><th>대상자 목록<small>Value</small></th></tr></thead>
            <tbody>
              {NOTICE_LABELS.map((l, i) => (
                <tr key={l.label}><th>{i + 1}</th><td>{l.label}{l.format && <code>{l.format}</code>}</td><td>{values[i]}</td></tr>
              ))}
            </tbody>
          </table>
          <ul>
            <li>제목·본문(BodyHtml)은 발표 1건에 1행. 본문에 <code>{"{{Name}}"}</code>·<code>{"{{ResultTable}}"}</code>가 들어 있다</li>
            <li>대상자별 본문(To-be 이미지 기준)은 대상자 행 <code>PersonalBodyHtml</code>에, 버튼 링크는 <code>ResultPdfUrl</code>·<code>MonitoUrl</code>·<code>ExplanationUrl</code>에도 쓴다.
              {FLOW_USES_PERSONAL_BODY ? " 흐름이 이 본문을 보낸다" : " 흐름이 이 본문을 보내기 전이라 지금 메일은 공통 본문이고 해설지 버튼만 공통 임시 링크다"}</li>
            <li>결과지 PDF: {loadedText(pdfUrl, "아직 저장하지 않음 (결과지 화면에서 PDF 저장)")}</li>
            <li>정오답(Monito): {monitoUrl ? (linkValueOrEmpty(monitoUrl) ? monitoUrl : `받지 않는 주소 (${monitoUrl})`) : "원본에 링크 없음"}</li>
            <li>해설지({m.stdField}): {linkListMissing ? "해설지 링크 목록이 SharePoint에 없음 (관리 화면에서 안내)" : loadedText(link, "관리 화면에서 아직 넣지 않음")}</li>
          </ul>
        </details>
      </aside>
    </div>
  );
}
