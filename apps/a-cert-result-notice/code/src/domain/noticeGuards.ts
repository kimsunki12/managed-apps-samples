// 결과안내 목록에 쓰기 전에 걸러 내는 순수 검사
//  1) 환경 설정(environment.ts)과 「관리」 탭에서 저장한 메일 받는 사람 · 발신 메일함(domain/noticeRecipients.ts)으로 결과안내의 주소 열 값을 만든다. 모자라면 Error를 던져 쓰지 않는다
//  2) 메일 제목·본문에 치환되지 않은 자리({{…}})나 확정 전 문구가 남았는지 본다
// 개발용 사서함으로 조용히 대신 보내거나 확정되지 않은 문구를 응시자에게 내보내지 않기 위한 장치다

export interface NoticeAddressSettings {
  testMode: boolean;
  testMailboxes: readonly string[];
  productionTestRecipient: string;
  senderMailbox: string;
  approver: string;
}

/** 결과안내 목록의 주소 열 */
export interface NoticeAddresses {
  SenderMailbox: string;
  TestRecipient: string;
  ApproverEmails: string;
}

const SETTINGS_FILE = "src/data/environment.ts";
/** 「관리」 탭의 메일 주소 설정 이름 (화면 제목과 같다) */
export const ADMIN_MAIL_SECTION = "메일 받는 사람 · 발신 메일함";
/** 담당자 알림 받는 주소 · 승인자 · 발신 메일함 · 테스트 사서함은 「관리」 탭에서 바꿀 수 있다 (저장 값이 없으면 environment.ts 값) */
const ADMIN_OR_SETTINGS = `「관리」 탭의 「${ADMIN_MAIL_SECTION}」 또는 ${SETTINGS_FILE}`;
const ADDRESS = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/;

/** 메일 주소 1개 */
export const isAddress = (value: string) => ADDRESS.test(value);
/** 세미콜론으로 구분한 메일 주소 1개 이상 */
export const isAddressList = (value: string) => {
  const parts = value.split(";").map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => ADDRESS.test(part));
};

const settingError = (name: string, why: string, where = SETTINGS_FILE) => new Error(`설정 오류: ${name} ${why} ${where}에서 고쳐야 합니다. 결과안내는 쓰지 않았습니다`);

/** 테스트 모드가 켜져 있으면 테스트 사서함 첫 번째, 꺼져 있으면(운영) 운영 테스트 수신자를 TestRecipient로 쓴다.
 *  어느 쪽이든 비어 있거나 주소 형식이 아니면 던진다. 모드가 달라도 서로의 값으로 대신하지 않는다 */
export function resolveNoticeAddresses(settings: NoticeAddressSettings): NoticeAddresses {
  const testRecipient = ((settings.testMode ? settings.testMailboxes[0] : settings.productionTestRecipient) ?? "").trim();
  const senderMailbox = settings.senderMailbox.trim();
  const approver = settings.approver.trim();
  const recipientName = settings.testMode ? "TEST_MAILBOXES(테스트 수신자)" : "PRODUCTION_TEST_RECIPIENT(운영 테스트 수신자)";
  const recipientWhere = ADMIN_OR_SETTINGS;
  if (!testRecipient) {
    throw settingError(
      recipientName,
      settings.testMode
        ? "값이 비어 있습니다 (테스트 모드)."
        : "값이 비어 있습니다 (테스트 모드가 꺼져 있습니다). 운영에서는 검증 요약·샘플 테스트 메일을 받을 담당자 본인 주소가 있어야 합니다.",
      recipientWhere,
    );
  }
  if (!ADDRESS.test(testRecipient)) throw settingError(recipientName, "값이 메일 주소 형식이 아닙니다.", recipientWhere);
  if (!senderMailbox) throw settingError("SENDER_MAILBOX(발신 사서함)", "값이 비어 있습니다.", ADMIN_OR_SETTINGS);
  if (!ADDRESS.test(senderMailbox)) throw settingError("SENDER_MAILBOX(발신 사서함)", "값이 메일 주소 형식이 아닙니다.", ADMIN_OR_SETTINGS);
  if (!approver) throw settingError("APPROVER(승인자)", "값이 비어 있습니다.", ADMIN_OR_SETTINGS);
  if (!isAddressList(approver)) throw settingError("APPROVER(승인자)", "값이 메일 주소 형식이 아닙니다. 여러 명은 세미콜론으로 구분합니다.", ADMIN_OR_SETTINGS);
  return { SenderMailbox: senderMailbox, TestRecipient: testRecipient, ApproverEmails: approver };
}

/** 흐름(FL-M02·FL-M03의 본문_만들기)이 공통 BodyHtml에서 실제로 바꾸는 자리. 결과·정오답·해설지 링크 자리(ResultPdfUrl·MonitoUrl·ExplanationUrl)는
 *  흐름이 공통 본문에서는 바꾸지 않으므로 허용하지 않는다(PersonalBodyHtml은 흐름이 아무것도 바꾸지 않고 그대로 보낸다). 흐름이 바꿀 자리를 늘리면 여기도 늘린다 */
export const FLOW_BODY_PLACEHOLDERS: readonly string[] = ["Name", "ResultTable"];
/** 메일 제목(MailSubject)에서 흐름이 바꾸는 자리 */
export const FLOW_SUBJECT_PLACEHOLDERS: readonly string[] = ["Name"];
/** 아직 정해지지 않은 내용을 적어 두는 문구. 사람 이름에 들어갈 수 있는 짧은 말은 넣지 않는다 */
const UNDECIDED_PHRASES = ["확정 후 입력"];
const PLACEHOLDER = /\{\{[^{}]*\}\}/g;

/** 허용한 자리({{이름}}, 띄어쓰기 없이 그대로)를 뺀 뒤에도 남은 자리와 확정 전 문구 목록. 흐름의 replace는 글자가 정확히 같아야 바꾸므로
 *  {{ Name }}처럼 띄어 쓴 것은 남은 자리로 본다. 닫히지 않은 {{도 남은 것이다(FL-M01 본문_자리_확인이 같은 규칙으로 본다). 비어 있으면 문제없음 */
export function unresolvedPlaceholders(text: string, allowed: readonly string[]): string[] {
  let rest = text;
  for (const name of allowed) rest = rest.replaceAll(`{{${name}}}`, "");
  const left = new Set<string>(rest.match(PLACEHOLDER) ?? []);
  if (rest.replace(PLACEHOLDER, "").includes("{{")) left.add("{{");
  for (const phrase of UNDECIDED_PHRASES) if (text.includes(phrase)) left.add(phrase);
  return [...left];
}

/** 남은 자리나 확정 전 문구가 있으면 던진다. allowed는 이 칸에서 흐름이 채워 주는 자리 (없으면 빈 배열) */
export function assertNoUnresolvedPlaceholders(label: string, text: string, allowed: readonly string[]): void {
  const left = unresolvedPlaceholders(text, allowed);
  if (left.length) throw new Error(`${label}에 치환되지 않은 자리나 확정 전 문구가 남아 있습니다: ${left.join(", ")}. 결과안내는 쓰지 않았습니다`);
}
