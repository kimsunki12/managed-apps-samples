// 환경(테넌트)에 따라 달라지는 앱 설정을 모은 파일이다. Contoso가 인수할 때 바꿀 앱 쪽 값은 모두 여기에 있다
// 흐름(FL-M01~05) 쪽 사이트·목록·발송 사서함은 솔루션 환경 변수 4개로 넣는다. 바꾸는 순서와 전체 표는 docs/HANDOVER.md 4.2절
// 값만 둔다. 가져오기를 넣지 않아야 node 테스트(타입 제거 실행), tsc -b, vite 빌드가 이 파일을 그대로 함께 쓴다
// testMailboxes.ts·noticeLists.ts·sharepoint.ts·noticeMail.ts는 예전 이름을 이 파일에서 가져다 다시 내보낼 뿐이다

/** 앱이 읽고 쓰는 SharePoint 사이트. 회차·후보 목록, CONTOSO 문서 라이브러리, 결과안내·대상자 목록이 모두 여기에 있다 */
export const SITE_URL = "https://contoso.sharepoint.com/sites/Contoso_Contoso";
/** 결과지·원본을 저장하는 문서 라이브러리(CONTOSO_Files)의 목록 ID. 새 사이트에서 라이브러리를 만들면 ID가 달라진다 */
export const LIBRARY_ID = "<LIBRARY_ID>";
/** 공통(임시) 해설지 링크. 차수·기술분야별 링크가 없을 때 메일 본문 버튼이 가리킨다. 지금은 사이트 주소를 쓴다 */
export const COMMON_EXPLANATION_URL = SITE_URL;

/** 결과안내 목록 SenderMailbox 열: 메일을 보내는 사서함. 공유 사서함이면 흐름의 메일 연결 계정에 보내기 권한이 있어야 한다 */
export const SENDER_MAILBOX = "hr-notice@contoso.com";
/** 결과안내 목록 ApproverEmails 열: 발송 승인자. 여러 명이면 세미콜론으로 구분한다 */
export const APPROVER = "approver@contoso.com";

/** 테스트 모드. 켜면 대상자 수신 주소를 TEST_MAILBOXES로 바꿔 쓰고 결과지 폴더 권한을 PDF_TEST_GRANTEE에게만 준다.
 *  운영(Contoso)에서는 끈다. 끄면 PRODUCTION_TEST_RECIPIENT가 필요하다 */
export const NOTICE_TEST_MODE = true;
/** 테스트 모드의 수신 사서함. 대상자를 모두 쓰고, 사서함이 사람보다 적으면 돌아가며 같은 사서함을 준다. 첫 사서함은 TestRecipient도 겸한다 */
export const TEST_MAILBOXES: string[] = ["approver@contoso.com"];
/** 테스트 모드에서 결과지 폴더 읽기 권한을 줄 시험용 계정 */
export const PDF_TEST_GRANTEE = "approver@contoso.com";
/** 운영(테스트 모드 끔)에서 흐름이 담당자에게 보내는 알림 메일(검증 요약, 샘플 테스트, 승인 거부·시간 초과·실패, 발송 결과·장애)을 받을 담당자 본인 주소. 결과안내 TestRecipient 열에 쓴다.
 *  Contoso가 인수할 때 채운다. 비어 있으면 앱은 결과안내를 쓰지 않고 오류로 멈춘다 (개발용 사서함으로 대신 보내지 않는다) */
export const PRODUCTION_TEST_RECIPIENT = "";
