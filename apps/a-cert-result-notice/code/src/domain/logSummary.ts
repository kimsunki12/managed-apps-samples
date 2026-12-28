import type { AgentLog } from "../data/store.ts";
import { processingLogLabel } from "../data/processingProgress.ts";
import { parseCauses, stripInternalLogText, type FailureCause } from "./failureCause.ts";

export interface LogSummaryLine { key: string; text: string; time: string }
export interface LogSummary { lines: LogSummaryLine[]; problems: AgentLog[]; total: number }
/** 경고 · 오류 한 건을 요약에 보이는 모양. text는 내부 줄을 뺀 글, causes는 변환 실패(CONVERSION_FAILED)일 때만 (J92) */
export interface ProblemView { text: string; causes: FailureCause[] | null }

export const PROBLEM_TEXT_EMPTY = "요약할 내용이 없습니다. 원본 기록은 아래 「자세히 보기」에서 볼 수 있습니다.";

function parse(action: string) {
  const [severity = "", code = ""] = action.split(" · ");
  return { severity, code };
}

/** 서버 기록(ValidationLogs)을 쉬운 한국어 요약으로 묶는다. Warning/Error는 묶지 않고 그대로 남긴다. */
export function summarizeLogs(logs: readonly AgentLog[]): LogSummary {
  const problems: AgentLog[] = [];
  const groups = new Map<string, { code: string; count: number; time: string }>();
  for (const log of logs) {
    const { severity, code } = parse(log.action);
    if (severity !== "Info") { problems.push(log); continue; }
    const key = `${log.agent}|${code}`;
    const g = groups.get(key) ?? { code, count: 0, time: "" };
    g.count += 1;
    if (log.time > g.time) g.time = log.time;
    groups.set(key, g);
  }
  const lines: LogSummaryLine[] = [];
  const done = new Set<string>();
  for (const [key, g] of groups) {
    if (done.has(key)) continue;
    if (g.code === "REVIEWED_PDF_SAVED" || g.code === "REVIEWED_PDF_SHARED") {
      const stageKey = key.slice(0, key.indexOf("|"));
      const saved = groups.get(`${stageKey}|REVIEWED_PDF_SAVED`);
      const shared = groups.get(`${stageKey}|REVIEWED_PDF_SHARED`);
      done.add(`${stageKey}|REVIEWED_PDF_SAVED`); done.add(`${stageKey}|REVIEWED_PDF_SHARED`);
      const time = [saved?.time ?? "", shared?.time ?? ""].sort().pop() ?? "";
      const text = saved && shared && saved.count === shared.count ? `결과지 PDF ${saved.count}건 저장 · 공유 완료`
        : [saved ? `결과지 PDF ${saved.count}건 저장` : "", shared ? `결과지 PDF ${shared.count}건 공유 권한 부여` : ""].filter(Boolean).join(" · ");
      lines.push({ key: `${stageKey}|PDF`, text, time });
      continue;
    }
    const label = processingLogLabel(`Info · ${g.code}`);
    const known = label !== `Info · ${g.code}`;
    const base = known ? label : "처리 기록";
    lines.push({ key, text: g.count > 1 || !known ? `${base} ${g.count}건` : base, time: g.time });
  }
  return { lines, problems, total: logs.length };
}

/** 요약의 경고 · 오류 한 건: 변환기 내부 줄([가정] · [안내] · [요약] · [원인])을 빼고, 변환 실패면 원인 파일을 읽는다. 원본은 「자세히 보기」가 그대로 보인다 */
export function problemView(log: Pick<AgentLog, "action" | "detail">): ProblemView {
  const { severity, code } = parse(log.action);
  const text = stripInternalLogText(log.detail).trim();
  return { text: text || PROBLEM_TEXT_EMPTY, causes: severity === "Error" && code === "CONVERSION_FAILED" ? parseCauses([log.detail]) : null };
}
