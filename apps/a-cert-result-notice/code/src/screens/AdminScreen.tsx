// ⚙ 관리. 관리 기능 코드로 연 뒤 왼쪽 목록에서 설정 하나를 골라 본다: 처리(자동 처리 · 점수 규칙 · 판정 예외) · 메일(메일 주소) · 보조 도구 · 위험 작업(회차 삭제).
// 목록은 admin/adminSections.ts, 틀은 admin/AdminLayout.tsx. 각 설정 편집기의 동작 · 저장 방식은 그 컴포넌트 그대로다.
import { cloneElement, useState } from "react";
import { RulesEditor } from "../components/RulesPage";
import { AdminToolsSection } from "../components/AdminToolsSection";
import { AutoProcessSwitch } from "../components/AutoProcessSwitch";
import { NoticeRecipientsEditor } from "../components/NoticeRecipientsEditor";
import { JudgingExceptionsEditor } from "../components/JudgingExceptionsEditor";
import { DashboardExcludedEditor } from "../components/DashboardExcludedEditor";
import { DashboardThresholdsEditor } from "../components/DashboardThresholdsEditor";
import { DownloadAdminsEditor } from "../components/download/DownloadAdminsEditor";
import { batchKeyLabel } from "../domain/roundGroups";
import { RoundDeletePanel } from "../components/RoundDeletePanel";
import { deletedSummary } from "../domain/roundDelete";
import { deleteRoundLive, surveyRoundLive } from "../data/roundDeleteLive";
import { NO_ROUND } from "../domain/roundView";
import { AdminNav, AdminPane } from "./admin/AdminLayout";
import { FIRST_ADMIN_SECTION, type AdminSectionKey } from "./admin/adminSections";
import type { ScreenProps } from "./contract";


export function AdminScreen({ m }: ScreenProps) {
  const [section, setSection] = useState<AdminSectionKey>(FIRST_ADMIN_SECTION);
  const { batches, setBatches, readError, catalogError, setNotice, busy, setDeleting, loading, uploadProgress, setRefreshTick, drafts, fileInput, preview, activeBatch, pending, openBatch, handleUpload } = m;
  const manualUploadCard = <details className="panel-card manual-upload">
    <summary>변환된 원본 직접 올리기 (보조)</summary>
    <p className="upload-help">보통은 「자료 올리기」 탭에서 원본 파일을 끌어다 놓으면 됩니다. 이 기능은 이미 변환된 Word · Excel을 상단에서 고른 회차에 직접 올리는 보조 방법입니다.</p>
    <div className="header-actions"><input ref={fileInput} type="file" multiple accept=".docx,.xlsx" hidden onChange={e => void handleUpload(e)} />
      <button className="btn-primary" disabled={preview || busy || loading || !!catalogError || !!pending || !!readError || !activeBatch} onClick={() => fileInput.current?.click()}>{busy ? "저장 중…" : "Word / Excel 원본 업로드"}</button></div>
    <p className="upload-help">{preview ? "읽기 전용 샘플에서는 업로드할 수 없습니다. 상단에서 실제 회차를 선택하세요."
      : uploadProgress !== null ? "업로드 중입니다. 원본 저장이 끝날 때까지 이 창을 유지하세요."
        : pending ? "진행 중인 요청이 있어 새 업로드를 잠시 막았습니다. 「처리 현황」 탭에서 상태를 확인하세요."
          : readError || catalogError ? "서버 조회 오류를 해결한 뒤 업로드할 수 있습니다."
            : loading ? "최신 상태를 확인하는 동안 업로드 버튼이 잠시 비활성화됩니다."
              : "압축을 푼 Word·Excel 원본을 함께 선택하세요. ZIP 자체는 업로드하지 않습니다."}</p>
  </details>;
  const testHelp = (
    <details className="panel-card mock-source-help"><summary>테스트 파일 다운로드 · 사용 방법</summary>
      <p>실제 운영에서는 「자료 올리기」 탭에 Monito 결과 Excel(_results · _invitation_links(예전 _result_links) · _quiz_and_essay) · 문항 Word · 인사기본사항 · 문항별 핵심스킬 매핑 원본을 받은 그대로 올립니다. 아래 테스트 ZIP은 이미 변환된 데모 원본(DOCX 3개 + XLSX 8개)이라 「자료 올리기」가 아니라 이 「관리」 탭의 「변환된 원본 직접 올리기 (보조)」에서 씁니다. 2030년 1차 회차를 고르고 ZIP을 푼 뒤 11개 파일을 함께 선택하세요. ZIP/결과 CSV는 업로드 입력이 아닙니다.</p>
      <div className="header-actions">{[["normal", "정상"], ["changed", "점수 변경"], ["invalid", "이메일 매칭 오류"]] .map(([key, label]) =>
        <a key={key} className="btn-secondary" href={`${import.meta.env.BASE_URL}mock-inputs/contoso-2030-${key}.zip`} download>{label} 원본 ZIP</a>)}</div>
      <p>인사기본사항은 제목 줄이 위에 있어도 열 이름 줄을 찾아 읽고, 「4. 26년 신청여부」가 X인 사람은 미신청자로 뺍니다. 원본은 파일당 <b>10MB 미만</b>만 올릴 수 있습니다.</p>
      <p>점수 변경 ZIP은 점수를 다시 계산하는지 확인하기 위한 입력이며, 오류 ZIP의 이메일 불일치는 실패로 기록되고 기존 공개 결과는 유지되어야 합니다. UI는 결과 점수를 삽입하지 않습니다.</p>
    </details>
  );
  return (
    <main className="page-wrap rules-page admin-page no-print">
      <div className="page-header"><div><div className="eyebrow">운영 담당자 전용</div><h1>관리</h1>
        <p>운영 담당자용 설정입니다. 코드를 넣어 열면 왼쪽 목록에서 설정을 하나씩 골라 봅니다. 이 브라우저 탭을 닫으면 다시 잠깁니다.</p></div></div>
      <AdminToolsSection>
        <div className="admin-layout">
          <AdminNav current={section} onPick={setSection} />
          <div className="admin-panes">
            <AdminPane id="auto" current={section}><AutoProcessSwitch /></AdminPane>
            <AdminPane id="rules" current={section}><RulesEditor disabled={busy} /></AdminPane>
            <AdminPane id="judging" current={section}><JudgingExceptionsEditor disabled={busy} /></AdminPane>
            <AdminPane id="download-admins" current={section}><DownloadAdminsEditor disabled={busy} /></AdminPane>
            <AdminPane id="dashboard-excluded" current={section}><DashboardExcludedEditor disabled={busy} /></AdminPane>
            <AdminPane id="dashboard-thresholds" current={section}><DashboardThresholdsEditor disabled={busy} year={activeBatch?.year ?? new Date().getFullYear()} /></AdminPane>
            <AdminPane id="mail" current={section}><NoticeRecipientsEditor disabled={busy} /></AdminPane>
            <AdminPane id="manual-upload" current={section}>{cloneElement(manualUploadCard, { open: true })}</AdminPane>
            <AdminPane id="test-files" current={section}>{cloneElement(testHelp, { open: true })}</AdminPane>
            <AdminPane id="round-delete" current={section}>
              <p className="admin-danger-target">{preview ? "지금은 읽기 전용 샘플을 보고 있습니다. 아래 목록에서 지울 실제 회차를 고르세요(여러 회차 · 여러 차수를 함께 고를 수 있습니다)."
                : activeBatch ? <>지금 보고 있는 회차 <b>{batchKeyLabel(activeBatch.id)}</b>를 미리 체크해 두었습니다. 아래 목록에서 지울 회차를 고르세요(여러 회차 · 여러 차수를 함께 고를 수 있습니다).</>
                  : "아래 목록에서 지울 회차를 고르세요(여러 회차 · 여러 차수를 함께 고를 수 있습니다)."}</p>
              <RoundDeletePanel rounds={batches} batchKey={preview ? null : activeBatch?.id ?? null}
                blockedReason={busy ? "다른 작업이 진행 중입니다. 끝난 뒤 다시 하세요." : Object.keys(drafts).length ? `저장하지 않은 검수 편집 ${Object.keys(drafts).length}명이 있습니다. 저장하거나 버린 뒤 지우세요.` : catalogError || readError ? "서버 조회 오류를 해결한 뒤 삭제할 수 있습니다." : undefined}
                survey={surveyRoundLive} remove={deleteRoundLive} onWorking={setDeleting}
                onDeleted={(key, deleted) => {
                  setBatches(rows => rows.filter(b => b.id !== key));
                  openBatch(NO_ROUND); setRefreshTick(t => t + 1);
                  setNotice(`${batchKeyLabel(key)} 회차를 지웠습니다(${deletedSummary(deleted)}). 같은 회차 번호로 다시 만들 수 있습니다.`);
                }} />
            </AdminPane>
          </div>
        </div>
      </AdminToolsSection>
    </main>
  );
}
