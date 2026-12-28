import { summaryLines } from "../domain/roundView";
import type { RoundGroup } from "../domain/roundGroups";
import type { BatchRound, CandidateRecord } from "../data/store";

interface SummarySnapshot { batch: BatchRound; run: { runId: string; status: string } | null; candidates: readonly CandidateRecord[] }

interface Props {
  group: RoundGroup;
  snaps: Readonly<Record<string, SummarySnapshot | undefined>>;
  /** 읽기가 실패한 분야(키 → 사유) */
  failures: Readonly<Record<string, string | undefined>>;
  activeKey: string;
  /** 줄을 누르면 그 분야로 넘어간다. 없으면 보기만 한다 */
  onSelect?: (batchKey: string) => void;
  disabled?: boolean;
}

/** 「2220년 1차」 묶음의 분야별 한 줄 요약. 분야가 하나뿐인 회차에는 그리지 않는다 */
export function GroupSummary({ group, snaps, failures, activeKey, onSelect, disabled }: Props) {
  if (group.members.length < 2) return null;
  const lines = summaryLines({ group, snaps, failures, activeKey });
  return <div className="group-summary" role="group" aria-label={`${group.label} 분야별 현황`}>
    {lines.map(line => <button type="button" key={line.key} className={`group-line ${line.tone}${line.active ? " on" : ""}`} aria-pressed={line.active}
      disabled={disabled || !onSelect} title={failures[line.key] ?? (line.active ? "지금 보고 있는 분야" : "누르면 이 분야를 봅니다")} onClick={() => onSelect?.(line.key)}>
      <span className="group-dot" aria-hidden="true" />{line.text}</button>)}
  </div>;
}
