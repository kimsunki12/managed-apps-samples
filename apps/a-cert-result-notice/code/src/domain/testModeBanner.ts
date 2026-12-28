// 테스트 모드 배너 문구(검토 D S6). 테스트 모드는 「관리」 탭 메일 수신자 설정의 testMode(없으면 빌드 상수 NOTICE_TEST_MODE)로 정하고, 실행 중 값은 domain/noticeMode.ts.
// 켜져 있으면 화면 맨 위에 늘 보인다(components/TestModeBanner.tsx). 설정을 읽지 못했으면 모드를 짐작하지 않고 쓰기 · 발송 · 권한 부여를 막는다고 알린다
import { MODE_READ_ERROR, type NoticeModeState } from "./noticeMode.ts";

export const TEST_MODE_BANNER_TEXT = "테스트 모드: 메일이 시험 주소로만 갑니다";
export const TEST_MODE_LOADING_TEXT = "테스트 모드 여부를 확인하는 중입니다";

/** 배너에 보일 문구. 테스트 모드가 꺼져 있으면(운영) null이라 배너를 그리지 않는다 */
export const testModeBannerText = (testMode: boolean): string | null => (testMode ? TEST_MODE_BANNER_TEXT : null);

/** 실행 중 상태로 보일 문구와 종류. 운영(ready · false)이면 null */
export function noticeModeBanner(state: NoticeModeState): { text: string; kind: "test" | "error" | "loading" } | null {
  if (state.kind === "loading") return { text: TEST_MODE_LOADING_TEXT, kind: "loading" };
  if (state.kind === "error") return { text: MODE_READ_ERROR, kind: "error" };
  const text = testModeBannerText(state.testMode);
  return text ? { text, kind: "test" } : null;
}
