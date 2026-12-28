// 분야 결과를 읽지 못한 오류(SharePoint 원문)를 화면용 쉬운 말과 짧은 기술 정보로 나눈다.
//   - 본문에는 text만 쓴다. 원문은 길고(사이트 경로 · OData JSON) 실무자가 읽을 수 없다
//   - technical은 「HTTP 404 · diagnostics.json」 정도로 줄여 title · 접힌 「자세히」에만 둔다

export type ReadFailureKind = "notFound" | "denied" | "busy" | "other";
export interface ReadFailureText { kind: ReadFailureKind; text: string; technical: string }

const TEXT: Record<ReadFailureKind, string> = {
  notFound: "이 분야의 처리 결과 파일을 찾을 수 없습니다. 예전 실행이 끝까지 저장되지 않았을 수 있습니다. 자료를 다시 올려 처리하거나 관리자에게 알려 주세요.",
  denied: "이 분야 결과를 열 권한이 없습니다. 관리자에게 SharePoint 권한을 확인해 달라고 알려 주세요.",
  busy: "SharePoint가 잠시 바빠 이 분야를 읽지 못했습니다. 잠시 뒤 「다시 읽기」를 눌러 주세요.",
  other: "이 분야 결과를 읽지 못했습니다. 「다시 읽기」를 눌러 보고, 계속되면 관리자에게 알려 주세요.",
};

/** 오류 문자열에서 HTTP 상태 코드를 찾는다. 「SharePoint HTTP 404: …」와 커넥터 본문의 "status":404 · "statusCode":404 둘 다 본다 */
function statusOf(raw: string): number | null {
  const found = /\bHTTP (\d{3})\b/.exec(raw) ?? /\\?"status(?:Code)?\\?"\s*:\s*(\d{3})/.exec(raw);
  return found ? Number(found[1]) : null;
}
/** 경로 끝의 파일 이름 (예: …/02af2cfa-…/diagnostics.json → diagnostics.json) */
function fileOf(raw: string): string | null {
  return /[/\\]([^/\\"'\s]+\.(?:json|xlsx|docx|pdf|csv|zip|bin|txt))\b/i.exec(raw)?.[1] ?? null;
}

export function explainReadFailure(raw: string): ReadFailureText {
  const status = statusOf(raw);
  const missing = status === 404 || /does not exist|not found|찾을 수 없/i.test(raw);
  const kind: ReadFailureKind = missing ? "notFound"
    : status === 401 || status === 403 || /access denied|unauthorized|forbidden|권한/i.test(raw) ? "denied"
    : status === 429 || (status !== null && status >= 500) || /throttl|too many requests/i.test(raw) ? "busy"
    : "other";
  const file = fileOf(raw);
  const oneLine = raw.replace(/\s+/g, " ").trim();
  const technical = status !== null || file
    ? [status !== null ? `HTTP ${status}` : null, file].filter(Boolean).join(" · ")
    : oneLine.length > 100 ? `${oneLine.slice(0, 100)}…` : oneLine;
  return { kind, text: TEXT[kind], technical };
}
