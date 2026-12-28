// 「관리」 탭에서 정하는 메일 주소 3가지 (재배포 없이 바꾼다)
//   operatorRecipient: 담당자 알림 메일(검증 요약 · 샘플 테스트 · 승인 거부 · 발송 결과)을 받는 주소 1개 → 결과안내 TestRecipient (테스트 모드를 끈 운영에서만). 비어 있으면 PRODUCTION_TEST_RECIPIENT
//   approver: 발송 승인 요청(Approvals 「[발송 승인]」)을 받는 주소. 여러 명이면 세미콜론 → 결과안내 ApproverEmails. 비어 있으면 APPROVER
//     두 칸 모두 기본값까지 비어 있으면 결과안내 쓰기가 멈춘다(noticeGuards.resolveNoticeAddresses). 개발용 사서함으로 대신 보내지 않는다
//   senderMailbox: 메일을 보내는 공유 메일함 1개 → 결과안내 SenderMailbox. 비어 있으면(예전 파일에 칸이 없어도) environment.ts의 SENDER_MAILBOX
//     흐름(FL-M02 · FL-M03)은 결과안내 행의 SenderMailbox로 보낸다. 이미 쓴 행은 바뀌지 않고, 승인 스냅샷에 들어 있어 승인 뒤 바뀌면 발송이 막힌다
//   testMailboxes: 테스트 모드에서 대상자 수신 주소 대신 쓰는 테스트 사서함 목록(세미콜론). 첫 번째는 TestRecipient도 겸한다. 비어 있으면 environment.ts의 TEST_MAILBOXES
//     대상자 행 RecipientEmail · 결과안내 TestRecipient가 바뀌므로 다시 쓰면 검증 · 승인부터 다시 한다. 승인요청 · 예약됨 · 발송중이면 앱이 쓰지 않는다
//   pdfTestGrantee: 테스트 모드이거나 가명(예약 도메인) 응시자의 결과지 폴더 읽기 권한을 대신 받는 계정 1개. 비어 있으면 environment.ts의 PDF_TEST_GRANTEE
//     다음 결과지 저장부터 쓰인다. 이미 준 폴더 권한은 그대로 남는다
//   testMode: 테스트 모드(true) · 운영(false). 없거나 null이면 앱 기본값(environment.ts NOTICE_TEST_MODE). 판단 · 실행 중 값은 domain/noticeMode.ts
//     켜면 대상자 수신 주소가 테스트 사서함으로, 결과지 권한이 시험 열람 계정으로 간다. 승인 대기 · 예약 · 발송 중인 안내 건이 있으면 바꾸지 않는다
// 저장 위치는 CONTOSO 문서 라이브러리의 _settings 폴더. 저장할 때마다 새 버전 파일(notice-recipients-vN.json)을 만들고 지우거나 덮지 않는다 (규칙 _rules와 같은 방식).
// 저장한 적이 없으면 environment.ts의 PRODUCTION_TEST_RECIPIENT · APPROVER · SENDER_MAILBOX · TEST_MAILBOXES · PDF_TEST_GRANTEE를 쓴다. 읽기 · 쓰기는 data/sharepoint.ts, 여기는 판단만 한다
import { isAddress, isAddressList } from "./noticeGuards.ts";
import { BUSY_NOTICE_STATES } from "./noticePlan.ts";
import { isReservedEmailDomain } from "../data/pdfSharing.ts";

export interface NoticeRecipients {
  operatorRecipient: string;
  approver: string;
  /** 발신 메일함. 비어 있거나 없으면 앱 기본값(SENDER_MAILBOX) */
  senderMailbox?: string;
  /** 테스트 사서함 목록(세미콜론). 비어 있거나 없으면 앱 기본값(TEST_MAILBOXES) */
  testMailboxes?: string;
  /** 결과지 시험 열람 계정. 비어 있거나 없으면 앱 기본값(PDF_TEST_GRANTEE) */
  pdfTestGrantee?: string;
  /** 테스트 모드. 없거나 null이면 앱 기본값(NOTICE_TEST_MODE) */
  testMode?: boolean | null;
}
export interface NoticeRecipientsRecord extends NoticeRecipients {
  senderMailbox: string;
  testMailboxes: string;
  pdfTestGrantee: string;
  testMode: boolean | null;
  version: number;
  savedBy: string;
  savedAt: string;
  note: string;
}
/** 목록 쓰기 때 실제로 쓰는 값. source가 default면 environment.ts 값이다.
 *  senderMailbox는 실제로 쓸 주소(빈 칸이면 기본값으로 채운 값)이고, senderSource가 default면 environment.ts의 SENDER_MAILBOX다 */
export interface EffectiveRecipients extends NoticeRecipients {
  /** 실제로 쓸 담당자 알림 주소 · 승인자 (빈 칸이면 기본값으로 채운 값). 기본값도 비어 있으면 빈 글이고 결과안내 쓰기가 멈춘다 */
  operatorSource: "saved" | "default";
  approverSource: "saved" | "default";
  senderMailbox: string;
  /** 실제로 쓸 테스트 사서함(세미콜론으로 이은 글). 목록은 testMailboxList */
  testMailboxes: string;
  testMailboxList: string[];
  pdfTestGrantee: string;
  /** 실제로 쓸 모드. testModeSource가 default면 앱 기본값 */
  testMode: boolean;
  testModeSource: "saved" | "default";
  source: "saved" | "default";
  senderSource: "saved" | "default";
  testMailboxesSource: "saved" | "default";
  pdfTestGranteeSource: "saved" | "default";
  version: number | null;
}

/** CONTOSO 라이브러리 안의 폴더 이름. 이름이 _로 시작해 원천 폴더 읽기 · 회차 삭제 대상이 아니다 */
export const RECIPIENTS_FOLDER = "_settings";
export const recipientsFileName = (version: number) => `notice-recipients-v${version}.json`;
const FILE_NAME = /^notice-recipients-v([1-9]\d*)\.json$/;
/** 파일 이름의 버전. 이 모양이 아니면 null (폴더에 다른 파일이 있어도 무시한다) */
export function recipientsFileVersion(name: string): number | null {
  const m = FILE_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

export const OPERATOR_LABEL = "검증 요약 · 샘플 테스트 메일 받는 주소";
export const APPROVER_LABEL = "발송 승인 요청(Approvals) 받는 주소";
export const SENDER_LABEL = "발신 메일함(보내는 주소)";
export const TEST_MAILBOXES_LABEL = "테스트 모드 수신 주소(테스트 사서함)";
export const PDF_TEST_GRANTEE_LABEL = "결과지 시험 열람 계정";
export const TEST_MODE_LABEL = "테스트 모드";
export const testModeText = (testMode: boolean) => (testMode ? "켜짐(테스트 사서함 · 시험 열람 계정으로)" : "꺼짐(운영: 실제 응시자에게)");
/** 테스트 사서함은 안내 코드마다 사서함 1개 = 대상자 1명이다. 너무 많으면 실수일 가능성이 커 막는다 */
export const MAX_TEST_MAILBOXES = 50;
/** 발신 메일함을 바꿀 때 화면에 늘 보이는 안내 */
export const SENDER_PERMISSION_NOTE = "이 주소로 보내려면 흐름 연결 계정에 이 공유 메일함의 Send As(대신 보내기) 권한이 있어야 합니다.";

const senderOf = (value: NoticeRecipients) => (value.senderMailbox ?? "").trim();
const splitList = (value: string | undefined) => (value ?? "").split(";").map((part) => part.trim()).filter(Boolean);
const testMailboxesOf = (value: NoticeRecipients) => splitList(value.testMailboxes).join(";");
const granteeOf = (value: NoticeRecipients) => (value.pdfTestGrantee ?? "").trim();
const testModeOf = (value: NoticeRecipients) => (typeof value.testMode === "boolean" ? value.testMode : null);
/** 실제로 쓸 모드: 저장 값, 없으면 기본값. 기본값도 모르면 테스트 모드(안전한 쪽) */
export const resolveTestMode = (value: NoticeRecipients, defaultTestMode: boolean | null | undefined) => testModeOf(value) ?? (typeof defaultTestMode === "boolean" ? defaultTestMode : true);
/** 실제로 쓸 발신 주소: 적은 값, 비어 있으면 기본값 */
export const resolveSender = (value: NoticeRecipients, defaultSender: string) => senderOf(value) || defaultSender.trim();
/** 실제로 쓸 테스트 사서함 목록: 적은 값, 비어 있으면 기본값 */
export const resolveTestMailboxes = (value: NoticeRecipients, defaultMailboxes: string) => splitList(testMailboxesOf(value) || defaultMailboxes);
/** 실제로 쓸 결과지 시험 열람 계정: 적은 값, 비어 있으면 기본값 */
export const resolvePdfTestGrantee = (value: NoticeRecipients, defaultGrantee: string) => granteeOf(value) || defaultGrantee.trim();

/** 앞뒤 공백을 빼고, 승인자 · 테스트 사서함은 세미콜론 사이 공백과 빈 칸을 지운다. 발신 메일함 · 테스트 사서함 · 결과지 시험 열람 계정은 없으면 빈 칸(기본값) */
export function normalizeRecipients(value: NoticeRecipients): Required<NoticeRecipients> {
  return {
    operatorRecipient: value.operatorRecipient.trim(),
    approver: splitList(value.approver).join(";"),
    senderMailbox: senderOf(value),
    testMailboxes: testMailboxesOf(value),
    pdfTestGrantee: granteeOf(value),
    testMode: testModeOf(value),
  };
}

/** 저장 · 쓰기 전에 보는 문제. 비어 있으면 문제없음. 결과안내 쓰기의 검사(noticeGuards.resolveNoticeAddresses)와 같은 규칙이다 */
export function recipientProblems(value: NoticeRecipients): string[] {
  const v = normalizeRecipients(value);
  const problems: string[] = [];
  // 담당자 알림 주소 · 승인자도 비워 두면 앱 기본값이다. 기본값마저 비어 있어 쓸 주소가 없으면 결과안내 쓰기(resolveNoticeAddresses)가 멈춘다
  if (v.operatorRecipient && !isAddress(v.operatorRecipient)) problems.push(`${OPERATOR_LABEL}는 메일 주소 1개만 적습니다 (세미콜론 · 쉼표 · 공백 없이). 비워 두면 앱 기본값을 씁니다.`);
  if (v.approver && !isAddressList(v.approver)) problems.push(`${APPROVER_LABEL}가 메일 주소 형식이 아닙니다. 여러 명은 세미콜론(;)으로 구분합니다. 비워 두면 앱 기본값을 씁니다.`);
  if (v.senderMailbox && !isAddress(v.senderMailbox)) problems.push(`${SENDER_LABEL}은 메일 주소 1개만 적습니다 (세미콜론 · 쉼표 · 공백 없이). 비워 두면 앱 기본값을 씁니다.`);
  if (v.testMailboxes) {
    const list = v.testMailboxes.split(";");
    const seen = new Set(list.map((m) => m.toLowerCase()));
    if (!isAddressList(v.testMailboxes)) problems.push(`${TEST_MAILBOXES_LABEL}가 메일 주소 형식이 아닙니다. 여러 개는 세미콜론(;)으로 구분합니다. 비워 두면 앱 기본값을 씁니다.`);
    else if (seen.size !== list.length) problems.push(`${TEST_MAILBOXES_LABEL}에 같은 주소가 두 번 있습니다.`);
    else if (list.length > MAX_TEST_MAILBOXES) problems.push(`${TEST_MAILBOXES_LABEL}는 ${MAX_TEST_MAILBOXES}개까지 적습니다.`);
    else if (list.some(isReservedEmailDomain)) problems.push(`${TEST_MAILBOXES_LABEL}에 실제로 받을 수 없는 예약 도메인 주소(.invalid · .test · example.com 등)가 있습니다.`);
  }
  if (v.pdfTestGrantee) {
    if (!isAddress(v.pdfTestGrantee)) problems.push(`${PDF_TEST_GRANTEE_LABEL}은 메일 주소 1개만 적습니다 (세미콜론 · 쉼표 · 공백 없이). 비워 두면 앱 기본값을 씁니다.`);
    else if (isReservedEmailDomain(v.pdfTestGrantee)) problems.push(`${PDF_TEST_GRANTEE_LABEL}은 실제 계정이어야 합니다. 예약 도메인 주소(.invalid · .test · example.com 등)에는 권한을 줄 수 없습니다.`);
  }
  return problems;
}

/** 앱 기본값 중 칸을 비우면 쓰는 값 (describeRecipientChanges가 빈 칸과 기본값을 같은 것으로 본다) */
export interface RecipientDefaults { operator?: string; approver?: string; sender?: string; testMailboxes?: string; pdfTestGrantee?: string; testMode?: boolean }

/** 바뀐 칸 설명. 비어 있으면 바뀐 것이 없다. 발신 메일함 · 테스트 사서함 · 결과지 시험 열람 계정은 실제로 쓸 주소로 비교한다 (빈 칸과 기본값 주소는 같은 것)
 *  defaults가 글이면 예전처럼 발신 메일함 기본값이다 */
export function describeRecipientChanges(before: NoticeRecipients, after: NoticeRecipients, defaults: string | RecipientDefaults = ""): string[] {
  const d: RecipientDefaults = typeof defaults === "string" ? { sender: defaults } : defaults;
  const defaultSender = d.sender ?? "", defaultMailboxes = splitList(d.testMailboxes).join(";"), defaultGrantee = (d.pdfTestGrantee ?? "").trim();
  const defaultOperator = (d.operator ?? "").trim(), defaultApprover = splitList(d.approver).join(";");
  const a = normalizeRecipients(before), b = normalizeRecipients(after);
  const changes: string[] = [];
  const showSender = (s: string) => s || `${defaultSender.trim() || "(비어 있음)"} (앱 기본값)`;
  const showDefault = (s: string, fallback: string) => s || `${fallback || "(비어 있음)"} (앱 기본값)`;
  if ((a.operatorRecipient || defaultOperator) !== (b.operatorRecipient || defaultOperator))
    changes.push(`${OPERATOR_LABEL}: ${showDefault(a.operatorRecipient, defaultOperator)} → ${showDefault(b.operatorRecipient, defaultOperator)}`);
  if ((a.approver || defaultApprover) !== (b.approver || defaultApprover))
    changes.push(`${APPROVER_LABEL}: ${showDefault(a.approver, defaultApprover)} → ${showDefault(b.approver, defaultApprover)}`);
  if (resolveSender(a, defaultSender).toLowerCase() !== resolveSender(b, defaultSender).toLowerCase())
    changes.push(`${SENDER_LABEL}: ${showSender(a.senderMailbox)} → ${showSender(b.senderMailbox)}`);
  const listKey = (v: NoticeRecipients) => resolveTestMailboxes(v, defaultMailboxes).map((m) => m.toLowerCase()).join(";");
  if (listKey(a) !== listKey(b))
    changes.push(`${TEST_MAILBOXES_LABEL}: ${showDefault(a.testMailboxes, defaultMailboxes)} → ${showDefault(b.testMailboxes, defaultMailboxes)}`);
  if (resolvePdfTestGrantee(a, defaultGrantee).toLowerCase() !== resolvePdfTestGrantee(b, defaultGrantee).toLowerCase())
    changes.push(`${PDF_TEST_GRANTEE_LABEL}: ${showDefault(a.pdfTestGrantee, defaultGrantee)} → ${showDefault(b.pdfTestGrantee, defaultGrantee)}`);
  const modeA = resolveTestMode(a, d.testMode), modeB = resolveTestMode(b, d.testMode);
  if (modeA !== modeB) changes.push(`${TEST_MODE_LABEL}: ${testModeText(modeA)} → ${testModeText(modeB)}`);
  return changes;
}

const str = (value: unknown, label: string): string => {
  if (typeof value !== "string") throw new Error(`메일 받는 사람 설정 파일: ${label}이(가) 문자열이 아닙니다`);
  return value;
};

/** testMode 칸: 없거나 null이면 null(앱 기본값), true/false만 받는다. 다른 값이면 던진다 (깨진 값을 운영 · 테스트 어느 쪽으로도 바꿔 읽지 않는다) */
const modeField = (value: unknown): boolean | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") throw new Error("메일 받는 사람 설정 파일: testMode가 true/false가 아닙니다");
  return value;
};

/** 저장된 파일 하나를 읽는다. 모양이 틀리거나 파일 이름의 버전과 다르거나 주소가 형식에 맞지 않으면 던진다 (틀린 값을 조용히 쓰지 않는다)
 *  senderMailbox · testMailboxes · pdfTestGrantee 칸이 없는 예전 파일은 빈 칸(앱 기본값)으로 읽는다 */
export function parseRecipientsFile(value: unknown, version: number): NoticeRecipientsRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`메일 받는 사람 설정 v${version}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  if (row.version !== version) throw new Error(`메일 받는 사람 설정 v${version}: 파일 안의 버전 값이 이름과 다릅니다`);
  const record: NoticeRecipientsRecord = {
    version,
    operatorRecipient: str(row.operatorRecipient, "operatorRecipient"),
    approver: str(row.approver, "approver"),
    senderMailbox: row.senderMailbox === undefined ? "" : str(row.senderMailbox, "senderMailbox"),
    testMailboxes: row.testMailboxes === undefined ? "" : str(row.testMailboxes, "testMailboxes"),
    pdfTestGrantee: row.pdfTestGrantee === undefined ? "" : str(row.pdfTestGrantee, "pdfTestGrantee"),
    testMode: modeField(row.testMode),
    savedBy: str(row.savedBy, "savedBy"),
    savedAt: str(row.savedAt, "savedAt"),
    note: typeof row.note === "string" ? row.note : "",
  };
  const problems = recipientProblems(record);
  if (problems.length) throw new Error(`메일 받는 사람 설정 v${version}이(가) 유효하지 않습니다: ${problems[0]}`);
  return { ...record, ...normalizeRecipients(record) };
}

/** 파일에 쓰는 글. 읽어 되돌린 값과 비교할 때도 쓴다 */
export function recipientsFileText(record: NoticeRecipientsRecord): string {
  const { version, operatorRecipient, approver, senderMailbox, testMailboxes, pdfTestGrantee, testMode, savedBy, savedAt, note } = record;
  return JSON.stringify({ version, operatorRecipient, approver, senderMailbox, testMailboxes, pdfTestGrantee, testMode, savedBy, savedAt, note });
}

/** 저장된 최신 값이 있으면 그것을, 없으면 environment.ts 기본값을 쓴다. 테스트 모드는 저장 값이 없으면 defaults.testMode(없으면 켜짐). 발신 메일함 · 테스트 사서함 · 결과지 시험 열람 계정은 저장 값이 비어 있어도 기본값을 쓴다 */
export function effectiveRecipients(latest: NoticeRecipientsRecord | null, defaults: NoticeRecipients): EffectiveRecipients {
  const defaultSender = senderOf(defaults), defaultMailboxes = testMailboxesOf(defaults), defaultGrantee = granteeOf(defaults);
  const defaultOperator = defaults.operatorRecipient.trim(), defaultApprover = splitList(defaults.approver).join(";");
  const fill = (v: Required<NoticeRecipients>) => {
    const testMailboxList = resolveTestMailboxes(v, defaultMailboxes);
    return {
      operatorRecipient: v.operatorRecipient || defaultOperator, operatorSource: v.operatorRecipient ? "saved" as const : "default" as const,
      approver: v.approver || defaultApprover, approverSource: v.approver ? "saved" as const : "default" as const,
      senderMailbox: v.senderMailbox || defaultSender, senderSource: v.senderMailbox ? "saved" as const : "default" as const,
      testMailboxes: testMailboxList.join(";"), testMailboxList, testMailboxesSource: v.testMailboxes ? "saved" as const : "default" as const,
      pdfTestGrantee: v.pdfTestGrantee || defaultGrantee, pdfTestGranteeSource: v.pdfTestGrantee ? "saved" as const : "default" as const,
      testMode: resolveTestMode(v, defaults.testMode), testModeSource: v.testMode === null ? "default" as const : "saved" as const,
    };
  };
  if (latest) return { ...fill(normalizeRecipients(latest)), source: "saved", version: latest.version };
  return { ...fill(normalizeRecipients({ operatorRecipient: "", approver: "" })), source: "default", version: null };
}

/** 회차 삭제가 「테스트 발송」으로 볼 주소: 앱 기본값과 저장 이력의 모든 테스트 사서함. 설정을 바꾼 뒤에도 예전 테스트 사서함으로 나간 시험 발송을 실제 발송으로 잘못 보지 않게 한다 */
export function knownTestMailboxes(history: readonly NoticeRecipientsRecord[], defaults: NoticeRecipients): string[] {
  const all = [...splitList(defaults.testMailboxes), ...history.flatMap((r) => splitList(r.testMailboxes))];
  const seen = new Set<string>();
  return all.filter((m) => { const key = m.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** 저장을 막는 이유. 저장한 적이 있는데 바뀐 값이 없으면 막는다 (처음 저장은 기본값 그대로도 된다) */
export function recipientsSaveRefusal(hasHistory: boolean, changes: readonly string[], note: string, problems: readonly string[]): string | null {
  if (problems.length) return problems[0];
  if (!note.trim()) return "변경 사유를 입력하세요.";
  if (hasHistory && !changes.length) return "바뀐 값이 없습니다.";
  return null;
}

/** 메일 미리보기 「발송 목록에 쓰기」에 보이는 지금 적용될 주소. 테스트 모드면 담당자 알림은 테스트 사서함 첫 번째로 간다 (테스트 모드 동작은 그대로) */
export function appliedRecipientLines(effective: EffectiveRecipients, testMode: boolean): { operator: string; approver: string; sender: string; source: string } {
  const operator = testMode
    ? `${effective.testMailboxList[0] ?? "(비어 있음)"} (테스트 모드: 테스트 사서함${effective.testMailboxesSource === "default" ? ", 앱 기본값" : ""})`
    : effective.operatorRecipient ? `${effective.operatorRecipient}${effective.operatorSource === "default" ? " (앱 기본값)" : ""}` : "(비어 있음 · 쓰기가 멈춥니다)";
  const approver = effective.approver ? `${effective.approver.split(";").join(", ")}${effective.approverSource === "default" ? " (앱 기본값)" : ""}` : "(비어 있음 · 쓰기가 멈춥니다)";
  const sender = effective.senderMailbox
    ? `${effective.senderMailbox}${effective.senderSource === "default" ? " (앱 기본값)" : ""}`
    : "(비어 있음 · 쓰기가 멈춥니다)";
  const source = effective.source === "saved" ? `「관리」 탭에서 저장한 설정 v${effective.version}` : "앱 기본값 (「관리」 탭에서 저장한 적 없음)";
  return { operator, approver, sender, source };
}

/** 이 안내 건 결과안내 행에 이미 적힌 발신 메일함이 지금 설정과 다를 때 보이는 안내. 같거나 행이 없으면 null.
 *  행에 적힌 주소는 앱이 그 안내 건을 다시 쓸 때만 바뀐다. 승인요청 · 예약됨 · 발송중이면 앱이 쓰지 않으므로 그 발송은 행의 주소로 나간다 */
export function senderMismatchNote(row: { found: boolean; status: string; senderMailbox: string }, effectiveSender: string): string | null {
  const written = row.senderMailbox.trim();
  const next = effectiveSender.trim();
  if (!row.found || !written || written.toLowerCase() === next.toLowerCase()) return null;
  if (BUSY_NOTICE_STATES.includes(row.status))
    return `이 안내 건은 발신 메일함 ${written}로 「${row.status}」 상태입니다. 설정을 바꿔도 이 발송은 ${written}에서 나갑니다. 새 주소(${next || "비어 있음"})로 보내려면 발송이 끝나거나 취소된 뒤 목록을 다시 쓰고 검증 · 승인부터 다시 하세요.`;
  return `이 안내 건은 발신 메일함 ${written}로 쓰여 있습니다. 목록을 다시 쓰면 ${next || "(비어 있음)"}로 바뀌고 검증 · 승인부터 다시 합니다. 다시 쓰기 전에 하는 재발송은 ${written}에서 나갑니다.`;
}
