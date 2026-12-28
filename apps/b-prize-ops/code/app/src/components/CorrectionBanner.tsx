import type { Mail, PrizeEvent, Status } from "../types";
import type { Commit } from "../App";
import { AI_STATUSES } from "../lib/flow";
import { labelOf } from "../data/fields";
import {
  canApply, correctionBlocks, fallbackLines, hasPendingCorrection, pendingGroups, resolveCorrection,
  type CorrAct, type CorrectionGroup,
} from "../lib/correction";
import "./correction.css";

const AFTER_COS: Status[] = ["COS등록중", "업무가이드생성중", "업무가이드검수", "완료"];
const RECALC = ["Quantity", "StartDate", "EndDate"];
const when = (iso?: string) =>
  !iso ? "" : isNaN(Date.parse(iso)) ? iso : new Date(iso).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

// 처리 화면 상단: 정정 메일의 변경 전·후, [정정 반영] / [무시]. 값은 담당자가 고를 때만 바뀜
// ro = 다른 부서 건(특별관 공유) 보기 전용: 내용만 보이고 처리는 담당 부서(owner)에서
export function CorrectionBanner({ e, mails = [], busy, ro = false, owner, onCommit, onMail, onApplied }: {
  e: PrizeEvent;
  mails?: Mail[];
  busy: boolean;
  ro?: boolean;
  owner?: string;
  onCommit: (c: Commit) => Promise<boolean>;
  onMail?: () => void;
  // 반영한 값을 화면 입력칸에도 넣음 (저장 안 한 입력이 정정 값을 덮지 않게)
  onApplied?: (v: Record<string, string>) => void;
}) {
  const groups = pendingGroups(e);
  const fb = fallbackLines(e);
  if (!groups.length && !fb.length) return null;
  const running = AI_STATUSES.includes(e.status);
  const off = busy || running || ro;
  const roNote = ro ? `담당 부서${owner ? `(${owner})` : ""}에서 처리` : "";

  const commitIdx = async (idx: number[], a: CorrAct) => {
    if (ro) return;
    const r = resolveCorrection(e, idx, a);
    const ok = await onCommit({
      next: null, detail: r.detail, fields: r.fields,
      correction: { note: r.correction, pending: r.correctionPending, eventKey: r.eventKey, yearWeek: r.yearWeek, more: r.more },
    });
    if (ok && Object.keys(r.applied).length) onApplied?.(r.applied);
  };
  const act = (g: CorrectionGroup, a: CorrAct) => commitIdx(g.items.map((x) => x.i), a);

  return (
    <div className="corr">
      <div className="corr-h">
        <b>정정 메일 확인</b>
        {groups.length > 0 && <span className="tag t-red">{correctionBlocks(e) ? "확인 전 승인 불가" : "확인 필요"}</span>}
        {running && <small>AI 처리 중 · 끝난 뒤 처리</small>}
      </div>
      {groups.length > 0 && AFTER_COS.includes(e.status) && <small className="corr-warn">COS 등록 후 정정 · COS·업무가이드 직접 수정 필요</small>}
      {groups.map((g) => {
        const m = g.mailId ? mails.find((x) => String(x.id) === g.mailId || x.messageId === g.mailId) : undefined;
        const rows = g.items.filter((x) => x.item.field);
        const asks = g.items.filter((x) => !x.item.field);
        return (
          <div key={g.key} className="corr-g">
            <div className="corr-m">
              <span title={g.mailId ? `메일 #${g.mailId}` : undefined}>{m?.subject ?? g.subject ?? (g.mailId ? `메일 #${g.mailId}` : "정정 메일")}</span>
              <small>{when(m?.receivedAt ?? g.receivedAt)}</small>
              {onMail && g.mailId && <a className="lnk" onClick={onMail}>메일 보기</a>}
            </div>
            {rows.map(({ i, item }) => (
              <div key={i} className="corr-r">
                <span className="k">{labelOf(item.field!)}</span>
                <s>{item.before || "(빈 값)"}</s><span>→</span><b>{item.after || "(빈 값)"}</b>
                {!canApply(item.field) && <small>직접 수정</small>}
              </div>
            ))}
            {asks.map(({ i, item }) => (
              <div key={i} className="corr-q">
                {item.ask}
                {/* 변경 항목과 같은 메일에 묶인 확인 요청은 따로 [확인] (변경 항목은 아래 [무시]·[정정 반영]) */}
                {rows.length > 0 && <> <button type="button" className="btn s" disabled={off} title="이 확인 요청만 확인 처리 (값은 바뀌지 않음)" onClick={() => commitIdx([i], "확인")}>확인</button></>}
              </div>
            ))}
            {!g.items.length && <div className="corr-q">정정 메일 표시만 있음 · 내용 없음</div>}
            {e.status === "배분안검수" && rows.some((x) => RECALC.includes(x.item.field!)) && <small className="corr-warn">반영 후 배분 수량 다시 확인</small>}
            <div className="dbtns">
              {ro && <small style={{ alignSelf: "center" }}>{roNote}</small>}
              {rows.length ? (
                <>
                  <button type="button" className="btn s" disabled={off} onClick={() => act(g, "무시")}>무시</button>
                  <button type="button" className="btn s p" disabled={off} onClick={() => act(g, "반영")}>정정 반영</button>
                </>
              ) : <button type="button" className="btn s p" disabled={off} onClick={() => act(g, "확인")}>확인</button>}
            </div>
          </div>
        );
      })}
      {fb.length > 0 && (
        <div className="corr-g">
          <div className="corr-m"><span>정정 메모 (CorrectionNote 칼럼 없음)</span></div>
          {fb.map((l) => <div key={l} className="corr-q">{l.replace(/^확인필요:\s*/, "")}</div>)}
          <small className="corr-warn">승인 막지 않음 · 값은 직접 수정</small>
        </div>
      )}
    </div>
  );
}

// 현황판 카드: 정정 확인 대기 표시
export function CorrectionTag({ e }: { e: PrizeEvent }) {
  const n = hasPendingCorrection(e) ? Math.max(1, pendingGroups(e).length) : 0;
  const fb = n ? 0 : fallbackLines(e).length;
  if (!n && !fb) return null;
  return (
    <div className="qn">
      {n > 0 && <span className="tag t-red" title="정정 메일 확인 전 승인 불가">정정 확인{n > 1 ? ` ${n}` : ""}</span>}
      {fb > 0 && <span className="tag t-amb" title="CorrectionNote 칼럼 없음 · MissingFields 메모">정정 메모</span>}
    </div>
  );
}
