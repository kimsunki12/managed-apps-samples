// 결과 대시보드 오른쪽 아래의 접었다 펴는 「AI 질문」 패널 (결정기록 J40 · J74). 예전 대시보드 패널(3197bd1^ components/DashboardChat.tsx)을 새 대시보드에 다시 붙였다
// 보내는 것은 buildChatFacts가 만든 집계 JSON과 질문뿐이다. 1인 1행(MemberRow) 원본, 이름, 이메일, 사번은 응답기에 넘어가지 않는다
// 집계 범위는 화면 요약 줄과 같다(같은 rows · 같은 연도 · 층위 · 기술분야 · 조직 필터). 대상이 5명 미만인 범위는 보내지 않는다
// 답은 responder가 만든다. 실제로는 Agent 바로 부르기(data/chatAgent.ts) → 못 부르면 SharePoint 큐(data/chatQueue.ts)이고 시험에서는 가짜 응답기를 넣는다
// 카드 그리드를 밀지 않게 화면 위에 떠 있는 패널로 둔다(새 대시보드 카드 순서 · 크기는 그대로)
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { answerBlocks, type AnswerSpan } from "../../domain/chatAnswerText.ts";
import type { MemberRow } from "../../domain/dashboard/contract.ts";
import { askChat, buildChatFacts, EXAMPLE_QUESTIONS, isSmallScope, SMALL_SCOPE_TEXT, type ChatAnswer, type ChatResponder, type ChatScope } from "../../domain/dashboardChat.ts";
import "./dashboardChat.css";

interface Message { id: number; question: string; answer?: ChatAnswer }

function Spans({ spans }: { spans: readonly AnswerSpan[] }) {
  return <>{spans.map((span, i) => (span.bold ? <strong key={i}>{span.text}</strong> : <Fragment key={i}>{span.text}</Fragment>))}</>;
}

/** 답 글의 굵게 · 목록 · 줄바꿈만 그린다. 글자는 모두 텍스트 노드로 들어간다(HTML로 넣지 않는다). 그 밖의 기호는 answerBlocks가 지운다 */
export function AnswerText({ text }: { text: string }) {
  return (
    <>
      {answerBlocks(text).map((block, i) => (block.kind === "list"
        ? <ul key={i}>{block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}</ul>
        : <p key={i}>{block.lines.map((line, j) => <Fragment key={j}>{j > 0 && <br />}<Spans spans={line} /></Fragment>)}</p>))}
    </>
  );
}

export interface DashboardChatProps {
  /** 화면 요약 줄이 세는 행(DashboardShell rows) */
  rows: readonly MemberRow[];
  scope: ChatScope;
  responder: ChatResponder;
  /** 펼침 상태는 셸이 갖는다(필터를 바꿔 대화가 새로 시작돼도 패널은 열린 채로 둔다) */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DashboardChat({ rows, scope, responder, open, onOpenChange }: DashboardChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [waited, setWaited] = useState(0);
  const nextId = useRef(1);
  const alive = useRef(true);
  const facts = useMemo(() => buildChatFacts(rows, scope), [rows, scope]);
  const small = isSmallScope(facts);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (pendingId === null) return;
    const started = Date.now();
    setWaited(0);
    const timer = setInterval(() => setWaited(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [pendingId]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [messages, pendingId]);

  const ask = async (text: string) => {
    const question = text.trim();
    if (!question || pendingId !== null) return;
    const id = nextId.current++;
    setDraft("");
    setMessages((list) => [...list, { id, question }]);
    setPendingId(id);
    const answer = await askChat(responder, question, facts);
    if (!alive.current) return;
    setMessages((list) => list.map((m) => (m.id === id ? { ...m, answer } : m)));
    setPendingId(null);
  };

  if (!open) {
    return <button type="button" className="rdc-tab" onClick={() => onOpenChange(true)} aria-expanded={false} aria-controls="rdc-panel"><span aria-hidden="true">💬</span> AI 질문</button>;
  }
  const busy = pendingId !== null || small;
  return (
    <aside className="rdc" id="rdc-panel" aria-label="AI 질문">
      <header className="rdc-head">
        <b>AI 질문</b>
        <span className="rdc-badge">{responder.label}</span>
        <button type="button" onClick={() => onOpenChange(false)} aria-label="AI 질문 패널 접기">접기</button>
      </header>
      <p className="rdc-note">화면 집계만 근거입니다. 이름 · 이메일 · 개인 점수는 보내지 않으며 {facts.minCell}명 미만 칸은 합쳐서 보냅니다. 답의 숫자는 화면과 대조해 주세요.</p>
      <p className="rdc-scope">근거 범위: {facts.source}</p>
      {small && <p className="rdc-note rdc-small" role="status">{SMALL_SCOPE_TEXT}</p>}
      <div className="rdc-examples" role="group" aria-label="예시 질문">
        {EXAMPLE_QUESTIONS.map((q) => <button key={q} type="button" disabled={busy} onClick={() => void ask(q)}>{q}</button>)}
      </div>
      <div className="rdc-list" ref={listRef} aria-live="polite">
        {messages.length === 0 && <p className="rdc-empty">예시 질문을 누르거나 직접 물어보세요.</p>}
        {messages.map((m) => (
          <div key={m.id} className="rdc-turn">
            <p className="rdc-q">{m.question}</p>
            {m.answer ? (
              <div className={`rdc-a rdc-${m.answer.kind}`}>
                <AnswerText text={m.answer.text} />
                {m.answer.warnings.map((w) => <p key={w} role="alert" className="rdc-warn">{w}</p>)}
              </div>
            ) : (
              <p className="rdc-a rdc-pending">답변 생성 중… {waited}초</p>
            )}
          </div>
        ))}
      </div>
      <form className="rdc-form" onSubmit={(e) => { e.preventDefault(); void ask(draft); }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="집계에 대해 질문하세요" maxLength={200} aria-label="질문" disabled={busy} />
        <button type="submit" disabled={busy || !draft.trim()}>보내기</button>
      </form>
    </aside>
  );
}
