// 결과 안내 발송 목록을 쓰기 전에 「검수가 끝났는가」를 한 곳에서 판단한다 (검토 B#1·#7).
// 조건: 대상 전원이 검수완료, 공개 실행(Run)이 확정(Completed), 회차(Batch)가 확정(Confirmed). 하나라도 아니면 쓰지 않는다.
// 화면(NoticeListPanel)은 갖고 있는 값으로 단추를 끄고 이유를 보이며, 쓰기 함수(writeNoticeLists)는 쓰기 직전 SharePoint에서 다시 읽은 값으로 한 번 더 본다.
// 이 파일은 import가 없어야 한다: 테스트가 .ts로 바로 읽는다.

export interface NoticeGateTarget {
  id: string; name: string; aiStatus: string;
  /** 바이브를 반영하지 않는 연도(2026)인데 바이브 가중 점수가 저장된 옛 처리 결과 (fromCandidate.ts staleVibeOf, 결정기록 J83). 없으면 아님 */
  staleVibe?: boolean;
}

export interface NoticeGateInput {
  /** 회차(Batch) 상태. 확정은 "Confirmed" */
  batchStatus: string;
  /** 회차의 공개 실행. 없으면 빈 값 */
  activeRunId: string;
  /** 화면이 보고 있던 공개 실행. 주면 서버 값과 같아야 한다 */
  expectedRunId?: string;
  /** 공개 실행(Run) 상태. 확정은 "Completed". 화면처럼 모르면 생략한다 (쓰기 직전 서버 확인은 반드시 준다) */
  runStatus?: string;
  /** 새 처리가 걸려 있어 공개 실행이 곧 바뀔 수 있는가 */
  pendingRun?: boolean;
  targets: readonly NoticeGateTarget[];
  /** 서버에서 다시 읽은 진단 행 중 확정(Confirmed)이 아닌 사람 */
  unconfirmedIds?: ReadonlySet<string>;
  /** 지금 검수 내용과 맞는 결과지 PDF가 있는 사람 (loadSavedPdfUrls). 주면 대상 전원이 있어야 한다. 화면처럼 모르면 생략한다 */
  pdfIds?: ReadonlySet<string>;
}

const BATCH_STATUS_LABEL: Record<string, string> = {
  Empty: "처리 전", Processing: "처리 중", Review: "검수 중", Confirmed: "검수 완료", Cancelled: "취소됨", Failed: "실패",
};
const RUN_STATUS_LABEL: Record<string, string> = {
  Uploaded: "올림", Queued: "대기", Running: "처리 중", CancelRequested: "취소 요청", AwaitingReview: "검수 중", Completed: "확정", Failed: "실패", Cancelled: "취소됨",
};
const label = (table: Record<string, string>, status: string) => table[status] ?? (status || "알 수 없음");

function names(people: readonly NoticeGateTarget[]): string {
  const shown = people.slice(0, 3).map((p) => p.name || p.id).join(", ");
  return people.length > 3 ? `${shown} 외 ${people.length - 3}명` : shown;
}

/** 바이브를 반영하지 않는 연도(2026)인데 바이브 가중 점수가 저장된 옛 처리 결과인 대상자가 있으면 그 이유. 없으면 빈 문자열 (J83).
 *  쓰기 함수는 어떤 요청도 보내기 전에 이것을 먼저 보고, 쓰기 직전(noticeGateReason)에 한 번 더 본다 */
export function staleVibeReason(targets: readonly NoticeGateTarget[]): string {
  const stale = targets.filter((t) => t.staleVibe === true);
  return stale.length
    ? `바이브코딩을 반영하지 않는 연도(2026)인데 바이브 가중 점수가 저장된 옛 처리 결과인 대상자 ${stale.length}명(${names(stale)})이 있어 발송할 수 없습니다. 회차를 지금 빌드로 다시 처리한 뒤 검수 · 결과지 PDF를 다시 하세요 (결정기록 J83).`
    : "";
}

/** 발송 목록을 쓰면 안 되는 첫 이유. 써도 되면 빈 문자열 */
export function noticeGateReason(input: NoticeGateInput): string {
  if (!input.activeRunId) return "공개된 처리 결과가 없어 발송 목록을 쓸 수 없습니다.";
  if (input.expectedRunId !== undefined && input.expectedRunId !== input.activeRunId)
    return "화면을 연 뒤 이 회차의 공개 결과가 바뀌었습니다. 새로 고친 뒤 다시 검수·확정하세요.";
  if (input.pendingRun) return "이 회차에 새 처리가 걸려 있어 발송 목록을 쓰지 않습니다. 처리가 끝난 뒤 다시 검수·확정하세요.";
  if (!input.targets.length) return "발송할 대상자가 없습니다.";
  // 검수를 다시 해도 풀리지 않으므로 검수 사유보다 먼저 알린다. 회차를 지금 빌드로 다시 처리해야 한다 (J83)
  const stale = staleVibeReason(input.targets);
  if (stale) return stale;
  const notReviewed = input.targets.filter((t) => t.aiStatus !== "검수완료" || input.unconfirmedIds?.has(t.id));
  if (notReviewed.length)
    return `검수완료가 아닌 대상자 ${notReviewed.length}명(${names(notReviewed)})이 있어 발송할 수 없습니다. 전원 검수를 확정한 뒤 다시 하세요.`;
  if (input.runStatus !== undefined && input.runStatus !== "Completed")
    return `처리 결과가 아직 확정되지 않았습니다(현재: ${label(RUN_STATUS_LABEL, input.runStatus)}). 「검수 확정」을 마친 뒤 다시 하세요.`;
  if (input.batchStatus !== "Confirmed")
    return `회차 검수가 아직 확정되지 않았습니다(현재: ${label(BATCH_STATUS_LABEL, input.batchStatus)}). 「검수 확정」을 마친 뒤 다시 하세요.`;
  const noPdf = input.pdfIds ? input.targets.filter((t) => !input.pdfIds!.has(t.id)) : [];
  if (noPdf.length)
    return `결과지 PDF가 없거나 검수를 다시 연 뒤 새로 저장하지 않은 대상자 ${noPdf.length}명(${names(noPdf)})이 있어 발송할 수 없습니다. 결과지 PDF를 저장한 뒤 다시 하세요.`;
  return "";
}
