import { problemView, summarizeLogs } from "../domain/logSummary";
import { processingLogLabel } from "../data/processingProgress";
import type { AgentLog } from "../data/store";
import type { StoredFile } from "../domain/failureCause";
import { FailureCauses } from "./FailureCauses";

export function LogSummaryView({ logs, stored }: { logs: readonly AgentLog[]; stored?: readonly StoredFile[] }) {
  const summary = summarizeLogs(logs);
  return (
    <div className="log-summary">
      <ul className="log-summary-lines">
        {summary.lines.map(line => <li key={line.key}>{line.text}{line.time ? <span className="agent-time"> · {line.time}</span> : null}</li>)}
      </ul>
      <h3 className="log-summary-sub">경고 · 오류</h3>
      {summary.problems.length
        ? <div className="agent-log-list">{summary.problems.map((l, index) => {
          const view = problemView(l);
          return <div className="agent-log-item" key={index}><div className="agent-log-top"><span className="agent-time">{l.time}</span></div><div className="agent-action">{processingLogLabel(l.action)}</div>
            <div className="agent-detail">{view.text}</div>
            {view.causes && <FailureCauses causes={view.causes} stored={stored} rawHint="아래 「자세히 보기」" />}</div>;
        })}</div>
        : <p>문제 기록 없음</p>}
      <details className="log-summary-raw">
        <summary>자세히 보기 (원본 기록 {summary.total}건)</summary>
        <div className="agent-log-list">{logs.map((l, index) => <details className="agent-log-item" key={index}><summary><div className="agent-log-top"><span className="agent-badge">{l.agent}</span><span className="agent-time">{l.time}</span></div><div className="agent-action">{processingLogLabel(l.action)}</div></summary><div className="agent-detail">{l.action}<br />{l.detail}</div></details>)}</div>
      </details>
    </div>
  );
}
