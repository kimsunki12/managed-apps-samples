// 명단 팝업 (ⓐ 소유). TO-BE 캡처(Ⅲ-1 7번): 「해당 인원 · 2026년」 · 범위 · 등급별 인원 요약 · 검색 · n명 표시 · CSV 저장 · 최종점수 순.
import { useEffect, useMemo, useRef, useState } from "react";
import { matchRoster, sortRoster } from "../../domain/dashboard/aggregate.ts";
import { GRADES_DESC, resultBasisLabel, type MemberRow } from "../../domain/dashboard/contract.ts";
import { rowsCsv } from "../../domain/dashboard/csv.ts";
import { formatScore, NO_VALUE_TEXT } from "../../domain/scoreDisplay.ts";
import { saveCsv } from "./download.ts";
import { GradeBadge, TargetBadge } from "./ui.tsx";

export interface RosterModalProps {
  year: number;
  scope: string;
  title: string;
  rows: readonly MemberRow[];
  onClose: () => void;
}

const rankText = (r: MemberRow) => (r.isLeader ? "리더" : r.rankTier);
/** 인사 기술분야가 비어 응시 분야로 센 응시자 */
const ASSUMED_TEXT = "인사 기술분야가 비어 응시 분야로 셈";
const assumedText = (r: MemberRow) => (r.fieldAssumed ? ASSUMED_TEXT : "");
const Star = () => <sup className="dsh-assumed">*</sup>;

export function RosterModal({ year, scope, title, rows, onClose }: RosterModalProps) {
  const [query, setQuery] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  const sorted = useMemo(() => sortRoster(rows), [rows]);
  const shown = useMemo(() => sorted.filter((r) => matchRoster(r, query)), [sorted, query]);
  const attended = rows.filter((r) => r.status === "응시").length;
  const notTaken = rows.length - attended;
  const gradeCount = (g: string) => rows.filter((r) => r.grade === g).length;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = () => saveCsv(`명단_${year}_${scope}_${title}`, rowsCsv(shown));

  return (
    <div className="dsh-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dsh-modal" role="dialog" aria-modal="true" aria-label={`해당 인원 ${scope} ${title}`}>
        <div className="dsh-modal-bar" />
        <button ref={closeRef} type="button" className="dsh-modal-close" onClick={onClose} aria-label="닫기">×</button>
        <div className="dsh-modal-eyebrow">해당 인원 · {year}년</div>
        <h2 className="dsh-modal-title">{scope} · {title}</h2>
        <div className="dsh-modal-sum">
          <b>{rows.length.toLocaleString()}명</b><span> · 응시 {attended.toLocaleString()}명 · </span>
          {GRADES_DESC.map((g) => <GradeBadge key={g} grade={g} count={gradeCount(g)} />)}
          {notTaken > 0 && <GradeBadge grade="미응시" count={notTaken} />}
        </div>
        <div className="dsh-modal-tools">
          <input className="dsh-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="이름 · 사번 · 팀 · 기술분야 검색" aria-label="명단 검색" />
          <span className="dsh-muted">{shown.length.toLocaleString()}명 표시</span>
          <button type="button" className="dsh-btn" onClick={save}>CSV 저장</button>
        </div>
        <div className="dsh-modal-table">
          <table className="dsh-table">
            <thead><tr><th>이름</th><th>사번</th><th>담당</th><th>팀</th><th>기술분야</th><th>직급</th><th>응시</th><th className="num">최종점수</th><th className="num">최종등급</th><th>최종 결정 기준</th><th className="num">직급 Target</th><th className="num">가점</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key}>
                  <td><b>{r.name}</b></td>
                  <td className="dsh-muted">{r.empNo || "–"}</td>
                  <td>{r.division}</td>
                  <td>{r.team}</td>
                  <td title={assumedText(r) || r.stdField}>{r.noticeField}{r.noticeAssumed ? <Star /> : null}{r.stdField && r.noticeField !== r.stdField ? <span className="dsh-muted"> · {r.stdField}</span> : null}</td>
                  <td>{rankText(r)}</td>
                  <td>{r.status}</td>
                  <td className="num">{r.resultScore === null ? NO_VALUE_TEXT : formatScore(r.resultScore)}</td>
                  <td className="num">{r.resultGrade ? <GradeBadge grade={r.resultGrade} /> : <span className="dsh-muted">–</span>}</td>
                  <td className="dsh-muted">{r.resultBasis ? resultBasisLabel(r.resultBasis, year) : "–"}</td>
                  <td className="num"><TargetBadge met={r.targetMet} /></td>
                  <td className="num">{r.bonus > 0 ? `+${r.bonus}` : "–"}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={12} className="dsh-empty">해당 인원이 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="dsh-modal-foot">개인 명단은 인재육성팀 조회용입니다. 보고서에는 인원 수만 씁니다.{rows.some((r) => r.fieldAssumed) ? ` * 붙은 기술분야는 ${ASSUMED_TEXT}.` : ""}</p>
      </div>
    </div>
  );
}
