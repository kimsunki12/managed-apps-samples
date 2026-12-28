// 처리 실패의 원인 파일 칸 (결정기록 J92). 원인 종류(파일 하나 · 파일 간) · 원인 파일과 SharePoint 「열기」 · 고칠 곳을 보인다.
// 변환기가 [원인] 줄을 남기지 않았으면 「원인 파일을 특정하지 못했습니다」를 그대로 적고, 원본 기록이 있는 곳을 알려 준다
import { SITE_URL } from "../data/environment";
import { NO_CAUSE_FILE, causeViews, originOf, type FailureCause, type StoredFile } from "../domain/failureCause";
import { ExternalLink } from "./ExternalLink";

type Props = {
  causes: readonly FailureCause[];
  /** 그 실행이 저장한 원본(Run.manifest). 원인 파일 이름을 여기서 찾아 「열기」 주소를 만든다 */
  stored?: readonly StoredFile[];
  /** 변환기 원본 기록을 볼 수 있는 곳 (예: 「기술 정보 → 처리 기록 → 자세히 보기」) */
  rawHint: string;
  origin?: string;
};

export function FailureCauses({ causes, stored = [], rawHint, origin = originOf(SITE_URL) }: Props) {
  if (!causes.length) {
    return <div className="failure-causes"><p className="failure-cause-none"><b>원인 파일</b> {NO_CAUSE_FILE}. 변환기 원본 기록은 {rawHint}에서 볼 수 있습니다.</p></div>;
  }
  const views = causeViews(causes, stored, origin);
  return <div className="failure-causes">
    {views.map(view => <section key={view.key} className={`failure-cause failure-cause-${view.kind}`} aria-label={`${view.track ? `${view.track} ` : ""}원인: ${view.kindLabel}`}>
      <div className="failure-cause-head"><span className="failure-cause-kind">{view.kindLabel}</span>{view.track && <span className="failure-cause-track">{view.track}</span>}</div>
      <p className="failure-cause-note">{view.kindNote}</p>
      {view.files.length
        ? <ul className="failure-cause-files">{view.files.map((file, index) => <li key={index}>
            <span className="failure-cause-role">{file.role}</span>
            {file.name ? <b className="failure-cause-name">{file.name}</b> : <span className="failure-cause-absent">올린 파일 중에 없음</span>}
            {file.url
              ? <ExternalLink href={file.url} align="left" className="open-link">열기</ExternalLink>
              : file.name ? <span className="failure-cause-nolink">저장된 원본 목록에 없어 열기 링크 없음</span> : null}
          </li>)}</ul>
        : <p className="failure-cause-none">{NO_CAUSE_FILE}. 변환기 원본 기록은 {rawHint}에서 볼 수 있습니다.</p>}
      <p className="failure-cause-fix"><b>고칠 곳</b> {view.fix}</p>
    </section>)}
  </div>;
}
