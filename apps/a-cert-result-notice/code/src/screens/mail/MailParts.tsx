// ④ 메일 발송 화면 조각: 모드 띠 · 「이 메일은 이렇게 나갑니다」 카드 · 4단계 표시 · 점검 목록 · 받는 사람 표. 그리기만 한다
import type { ReactNode } from "react";
import type { CheckItem, CheckState } from "../../domain/operationsStatus";
import type { NoticeChoice } from "../../components/NoticeListPanel";
import { senderSourceText, type Cell, type FixTarget, type ModeBand, type PersonFilter, type PersonView, type StepState, fixTarget } from "./mailView";

const STATE_BADGE: Record<CheckState, { text: string; tone: string }> = {
  ok: { text: "통과", tone: "ok" }, todo: { text: "할 일", tone: "warn" }, unknown: { text: "모름", tone: "none" },
};

function Badge({ tone, children, title }: { tone: string; children: ReactNode; title?: string }) {
  return <span className={`ops-badge ${tone}`} title={title}>{children}</span>;
}

export function ModeBandView({ band }: { band: ModeBand }) {
  return <div className={`mail-modebar ${band.tone}`} role="note" aria-label={band.tone === "test" ? "시험 모드" : band.tone === "prod" ? "운영 모드" : "모드 확인 안 됨"}>
    <span className="mail-modebar-icon" aria-hidden="true">{band.tone === "test" ? "🧪" : band.tone === "prod" ? "⚠" : "⏳"}</span>
    <div><b>{band.title}</b><span>{band.detail}</span></div>
  </div>;
}

export interface SummaryInput {
  choice: NoticeChoice | null;
  people: number;
  addressText: string;
  addressBad: boolean;
  checkCounts: { ok: number; err: number; pending: number; loaded: boolean };
  subject: string;
  testMode: boolean;
  testMailboxes: readonly string[];
  scheduleFallback: string | null;
  noticeStatus: string | null;
  onAdmin: () => void;
}

const empty = (v: string) => v.startsWith("(비어 있음");

/** 맨 위 카드: 보내는 주소 · 받는 사람 · 제목 · 방식 · 승인자 · 검증 요약 받는 주소 */
export function SendSummaryCard(p: SummaryInput) {
  const r = p.choice?.recipients;
  const ready = r && !("error" in r) ? r : null;
  const loadingText = r === null || r === undefined ? "읽는 중…" : "읽지 못했습니다";
  const mode = p.choice?.mode === "immediate" ? "바로 발송 · 승인하면 곧바로 시작"
    : p.choice?.mode === "scheduled" ? `예약 발송 · ${p.choice.kstLocal ? `${p.choice.kstLocal.replace("T", " ")} (한국 시간)` : "시각을 아직 넣지 않음"}`
    : p.scheduleFallback ? `${p.scheduleFallback} (목록에 적힌 값 · 2단계에서 다시 고릅니다)` : "아직 고르지 않음 (2단계에서 고릅니다)";
  const c = p.checkCounts;
  return <section className="panel-card mail-sendsum" aria-label="이 메일은 이렇게 나갑니다">
    <div className="mail-sendsum-head"><h2>이 메일은 이렇게 나갑니다</h2>
      <button type="button" className="btn-secondary" onClick={p.onAdmin}>보내는 주소 · 승인자 바꾸기 (관리)</button></div>
    <dl>
      <dt>보내는 주소</dt>
      <dd>{ready ? <><b className={empty(ready.sender) ? "mail-bad" : undefined}>{ready.senderMailbox || ready.sender}</b> <Badge tone={ready.senderSource === "default" ? "none" : "ok"}>{senderSourceText(ready.senderSource)}</Badge></> : loadingText}</dd>
      <dt>받는 사람</dt>
      <dd><b>{p.choice?.targets ?? p.people}명</b>{p.choice?.scopeName ? ` · ${p.choice.scopeName}` : ""}
        {p.testMode && <> · <span className="mail-test">실제로는 시험 사서함 {p.testMailboxes.length}곳으로 갑니다</span></>}
        <div className={p.addressBad ? "mail-bad" : "mail-muted"}>주소 미리 점검: {p.addressText}</div>
        <div className="mail-muted">주소 확인 결과(검증): {c.loaded ? `OK ${c.ok} · 문제 ${c.err} · 확인 전 ${c.pending}` : "확인 전 (목록을 쓰고 검증을 요청하면 채워집니다)"}</div></dd>
      <dt>제목</dt>
      <dd>{p.subject}</dd>
      <dt>보내는 방식</dt>
      <dd>{mode}</dd>
      <dt>승인자</dt>
      <dd>{ready ? <b className={empty(ready.approver) ? "mail-bad" : undefined}>{ready.approver}</b> : loadingText} <span className="mail-muted">· 승인하기 전에는 아무에게도 나가지 않습니다</span></dd>
      <dt>검증 요약 받는 주소</dt>
      <dd>{ready ? ready.operator : loadingText} <span className="mail-muted">· 검증 요약 · 샘플 메일 · 발송 결과를 받습니다</span></dd>
      {p.noticeStatus && <><dt>지금 상태</dt><dd>{p.noticeStatus}</dd></>}
    </dl>
    {r && "error" in r && <p className="runtime-error" role="alert">메일 받는 사람 설정을 읽지 못했습니다: {r.error}</p>}
  </section>;
}

const STEP_NAMES = ["점검", "범위 · 방식", "승인 요청", "결과"] as const;
const STEP_STATE_TEXT: Record<StepState, string> = { done: "끝남", now: "지금", todo: "다음" };

export function Stepper({ states, onGo }: { states: readonly StepState[]; onGo: (step: number) => void }) {
  return <ol className="mail-stepper" aria-label="메일 발송 단계">
    {STEP_NAMES.map((name, i) => <li key={name} className={`mail-step-chip ${states[i]}`} aria-current={states[i] === "now" ? "step" : undefined}>
      <button type="button" onClick={() => onGo(i + 1)}><span className="mail-step-no">{states[i] === "done" ? "✓" : i + 1}</span>{name}<small>{STEP_STATE_TEXT[states[i]]}</small></button>
    </li>)}
  </ol>;
}

/** 점검 항목 한 줄과 고치러 가기 단추 */
export type FixTo = FixTarget | "people";
export function CheckList({ items, onFix }: { items: readonly (Pick<CheckItem, "label" | "state" | "detail"> & { id: string; fix?: { to: FixTo; label: string } | null })[]; onFix: (to: FixTo) => void }) {
  return <ul className="mail-checks">{items.map((item) => <li key={item.id} className={item.state}>
    <Badge tone={STATE_BADGE[item.state].tone}>{STATE_BADGE[item.state].text}</Badge>
    <div><b>{item.label}</b><span className="mail-muted">{item.detail}</span></div>
    {item.state !== "ok" && item.fix && <button type="button" className="btn-secondary mail-fix" onClick={() => onFix(item.fix!.to)}>{item.fix.label} →</button>}
  </li>)}</ul>;
}

export const fixOf = (id: CheckItem["id"]) => fixTarget(id);

function CellView({ cell }: { cell: Cell }) {
  return <Badge tone={cell.tone} title={cell.title}>{cell.text}</Badge>;
}
const linkText = (v: boolean | null) => (v === null ? <span className="mail-muted">확인 불가</span> : v ? <span className="mail-yes">있음</span> : <span className="mail-bad">없음</span>);

export interface PersonRow { key: string; name: string; email: string; field: string; view: PersonView }

const MAX_ROWS = 300;

/** 받는 사람 표. 한 사람을 고르면 그 사람이 받을 메일이 아래에 보인다 */
export function RecipientTable({ rows, filter, setFilter, counts, chosen, onPick }: {
  rows: readonly PersonRow[]; filter: PersonFilter; setFilter: (f: PersonFilter) => void;
  counts: { all: number; problem: number; failed: number }; chosen: string; onPick: (key: string) => void;
}) {
  const shown = rows.slice(0, MAX_ROWS);
  return <div className="mail-people">
    <div className="mail-filter" role="group" aria-label="받는 사람 거르기">
      {([["all", `전체 ${counts.all}`], ["problem", `문제 있는 사람만 ${counts.problem}`], ["failed", `발송 뒤 실패 · 반송 ${counts.failed}`]] as const).map(([key, text]) =>
        <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{text}</button>)}
    </div>
    <div className="table-wrap mail-table-wrap"><table className="ops-table ops-left mail-table">
      <thead><tr><th>이름</th><th>받는 주소</th><th>주소 점검</th><th>주소 확인 결과</th><th>결과지 링크</th><th>해설지 링크</th><th>발송</th></tr></thead>
      <tbody>{shown.map((r) => <tr key={r.key} className={r.key === chosen ? "chosen" : undefined} onClick={() => onPick(r.key)}
        tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(r.key); } }} aria-selected={r.key === chosen}>
        <td><b>{r.name}</b><div className="mail-muted">{r.field}</div></td>
        <td className="mail-addr">{r.email || <span className="mail-bad">(비어 있음)</span>}</td>
        <td>{r.view.address ? <Badge tone="err">{r.view.address}</Badge> : <Badge tone="ok">정상</Badge>}</td>
        <td><CellView cell={r.view.check} /></td>
        <td>{linkText(r.view.pdf)}</td>
        <td>{linkText(r.view.explanation)}</td>
        <td><CellView cell={r.view.send} /></td>
      </tr>)}
      {!shown.length && <tr><td colSpan={7} className="mail-muted">{filter === "all" ? "받는 사람이 없습니다" : "해당하는 사람이 없습니다"}</td></tr>}</tbody>
    </table></div>
    {rows.length > MAX_ROWS && <p className="mail-muted">외 {rows.length - MAX_ROWS}명은 표에 나오지 않았습니다. 「문제 있는 사람만」으로 좁혀 보세요.</p>}
  </div>;
}
