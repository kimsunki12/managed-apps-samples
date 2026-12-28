import type { FailureExplanation } from "../domain/failureReason";
import type { StoredFile } from "../domain/failureCause";
import { FailureCauses } from "./FailureCauses";

export function FailureReason({ failure, stored }: { failure: FailureExplanation; stored?: readonly StoredFile[] }) {
  return <div className="failure-reason" role="alert">
    <strong className="failure-reason-title">{failure.title}</strong>
    <p>{failure.reason}</p>
    {failure.batch && <p className="failure-reason-batch">선택한 회차 <b>{failure.batch.selected}</b> · 파일 안 회차 <b>{failure.batch.found}</b></p>}
    {failure.causes && <FailureCauses causes={failure.causes} stored={stored} rawHint="아래 「요청 ID · 서버 기록 · 오류 상세」" />}
    <p className="failure-reason-todo"><b>지금 할 일</b> {failure.todo}</p>
    <p className="failure-reason-code">오류 코드: {failure.code ?? "확인되지 않음"}{failure.known ? "" : " (앱에 사유가 정리되지 않은 코드)"} · 서버 원문은 아래 「요청 ID · 서버 기록 · 오류 상세」에서 볼 수 있습니다.</p>
  </div>;
}
