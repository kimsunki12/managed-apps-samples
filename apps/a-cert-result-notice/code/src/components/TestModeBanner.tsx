// 화면 맨 위의 테스트 모드 배너(검토 D S6). 실행 중 모드(「관리」 탭 설정, domain/noticeMode.ts)를 따른다. 저장하면 바로 바뀐다
import { useNoticeMode } from "../data/useNoticeMode";
import { noticeModeBanner } from "../domain/testModeBanner";
import "./testModeBanner.css";

export function TestModeBanner() {
  const banner = noticeModeBanner(useNoticeMode());
  if (!banner) return null;
  return <div className={`test-mode-banner no-print test-mode-banner--${banner.kind}`} role="alert">{banner.text}</div>;
}
