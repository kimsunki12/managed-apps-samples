// 전체 구성원 결과 다운로드 바 (v2 요청서 Ⅳ-1 버튼 요건 1~7번). 셸(DashboardShell)이 전사 요약 · 담당 대시보드 · 팀 대시보드 머리말 바로 아래에 놓는다(J89).
// 「관리」 탭 「결과 다운로드 관리자」 목록에 있는 계정에만 보인다 — 전사 · 담당 · 팀 모두 같은 관리자 조건(J89, Contoso 회신으로 확정). 이 조건은 아래 두 곳뿐이다:
// 그릴 때 `if (!state.access.isAdmin) return null;`, 누를 때 `if (!access.isAdmin)`. 내려받기 전에 이력(일시 · 계정)을 남기고, 남기지 못하면 내려주지 않는다.
// 파일 내용은 domain/download/allMembersExport.ts: 결과지와 같은 판정 · 1-2 점수(competencyScoreOf) · 점수 표시 함수, 내려받는 시점에 판정 예외를 다시 읽어 다시 판정한다
import { useEffect, useState } from "react";
import { loadDownloadAccess, recordDownload, type DownloadAccess } from "../../data/downloadAccessLive";
import { errorMessage } from "../../data/sharepoint";
import { refreshJudgingSettings } from "../../data/useJudgingSettings";
import { DOWNLOAD_ADMINS_SECTION, downloadLogEntry } from "../../domain/download/downloadAccess";
import { UNIT_KIND_LABEL, allMembersFileName, allMembersXlsx, unitName, unitScopeLabel, type DownloadUnit, type ExportMember } from "../../domain/download/allMembersExport";
import { currentJudgingSettings, judgingSettingsState } from "../../domain/judgingExceptions";
import type { MemberRow } from "../../domain/dashboard/contract";

export interface DownloadBarProps {
  year: number;
  /** 내려받는 단위: 전사 요약은 전사, 담당 · 팀 대시보드는 고른 담당 · 팀 */
  unit: DownloadUnit;
  /** 선택 연도 단위 전 구성원(기술분야 · 층위 필터 전, 응시자 · 미응시자 · 집계 제외자 모두) */
  allRows: readonly ExportMember[];
  /** 현재 범위(필터 적용) */
  scopedRows: readonly ExportMember[];
  /** 상단 필터가 단위보다 좁은지(allMembersExport.ts narrowsUnit) */
  filtered: boolean;
  scopeLabel: string;
  /** 직전 연도 전 구성원(필터 전). 자료가 없으면 null (17번 열은 인사기본사항의 직전 연도 점수) */
  prevYearRows: readonly MemberRow[] | null;
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
function saveBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: XLSX_MIME }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type AccessState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; access: DownloadAccess };

const UNIT_WHO: Readonly<Record<DownloadUnit["kind"], string>> = {
  company: "인사기본사항 전 구성원",
  division: "인사기본사항 「하위영역명」이 이 담당인 전 구성원",
  team: "인사기본사항 「부서」가 이 팀인 전 구성원",
};

export function DownloadBar({ year, unit, allRows, scopedRows, filtered, scopeLabel, prevYearRows }: DownloadBarProps) {
  const [state, setState] = useState<AccessState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    loadDownloadAccess()
      .then(access => { if (!cancelled) setState({ kind: "ready", access }); })
      .catch(e => { if (!cancelled) setState({ kind: "error", message: errorMessage(e) }); });
    return () => { cancelled = true; };
  }, []);
  // 다른 담당 · 팀으로 옮기면 이전 단위의 안내 · 오류를 지운다(권한은 다시 읽지 않는다)
  const unitKey = `${unit.kind}|${unitName(unit)}`;
  useEffect(() => { setNotice(""); setError(""); }, [unitKey]);

  const title = unit.kind === "company" ? "전체 구성원 결과 다운로드" : `${UNIT_KIND_LABEL[unit.kind]} 전 구성원 결과 다운로드`;
  if (state.kind === "loading") return null;
  if (state.kind === "error") return <p className="dsh-muted" role="status">결과 다운로드 권한을 확인하지 못해 다운로드 버튼을 숨겼습니다. ({state.message})</p>;
  if (!state.access.latest) return <p className="dsh-muted" role="status">{title}: 관리자 계정이 지정되지 않아 버튼을 숨겼습니다 (관리 › {DOWNLOAD_ADMINS_SECTION}).</p>;
  if (!state.access.isAdmin) return null;

  async function download(scoped: boolean) {
    setBusy(true); setNotice(""); setError("");
    try {
      // 누르는 순간의 권한 · 판정 예외를 다시 읽는다 (Ⅳ-1 6번 권한, 7번 다운로드 시점의 최신 판정)
      const access = await loadDownloadAccess();
      if (!access.isAdmin) { setState({ kind: "ready", access }); throw new Error("관리자 목록에서 빠진 계정이라 내려받지 않았습니다."); }
      await refreshJudgingSettings();
      const judging = judgingSettingsState();
      if (judging.kind !== "ready") throw new Error(`판정 예외(직무변경) 설정을 읽지 못해 내려받지 않았습니다. 다시 시도해 주세요.${judging.kind === "error" ? ` (${judging.message})` : ""}`);
      const rows = scoped ? scopedRows : allRows;
      const at = new Date();
      const fileName = allMembersFileName(at, scoped, unit);
      const bytes = allMembersXlsx({ year, members: rows, settings: currentJudgingSettings(), prevYearRows });
      await recordDownload(downloadLogEntry({ at, user: access.user, year, scoped, scopeLabel, unitLabel: unitScopeLabel(unit), rows: rows.length, fileName }));
      saveBytes(bytes, fileName);
      setNotice(`${fileName} · ${rows.length.toLocaleString()}명 · 다운로드 이력을 남겼습니다.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const who = unit.kind === "company" ? "전체" : unitName(unit);
  return (
    <section className="dsh-download" aria-label={title}>
      <div className="dsh-download-icon" aria-hidden="true">⤓</div>
      <div className="dsh-download-text">
        <b>{title}{unit.kind === "company" ? "" : ` · ${unitName(unit)}`}</b>
        <span>{UNIT_WHO[unit.kind]}(미응시자 · 역량평가 비대상자 · 대시보드 집계 제외자 포함, Case A ~ D1) 1인 1행 · 최종 점수 높은 순(점수 없는 사람은 뒤) · 33개 열: 개인정보(사번 · 이메일 · 이름 · 담당 · 팀 · 직급 · 기술분야) + 직전 연도 점수 · 등급 + 금년 점수 · 등급(본진단 · 바이브코딩 · 가점) + 최종 점수 · 등급 + Case · 역량평가 반영 + 직급 Target · {year}년 기준 · {who} {allRows.length.toLocaleString()}명 · 누를 때의 최신 판정</span>
        {notice && <span role="status">{notice}</span>}
        {error && <span role="alert" className="runtime-error">{error}</span>}
      </div>
      <div className="dsh-download-actions">
        <button type="button" className="dsh-btn primary" disabled={busy} onClick={() => void download(false)}>{busy ? "만드는 중…" : `${title} (Excel)`}</button>
        {filtered && <button type="button" className="dsh-btn" disabled={busy} title={scopeLabel} onClick={() => void download(true)}>현재 범위만 ({scopedRows.length.toLocaleString()}명)</button>}
      </div>
    </section>
  );
}
