import { useMemo, useState } from "react";
import type { Dept, Mail, Person, PrizeEvent, Tag } from "../types";
import type { ManualInput } from "../data/sp";
import { getToday } from "../lib/rules";
import { localDate } from "../data/sp";
import {
  AI_STATUSES, ISSUE, LANES, MY_STATUSES, STATUS_LABEL, cardTag, daysFromToday, dday, fmtPeriod, fmtQty, shortType,
} from "../lib/flow";
import { IMC_FILTER_FORMATS, canHandle, deptOf, hasOwner, isOwner, isSpecial, norm, ownersOf, personName } from "../lib/deptKey";
import { TagView } from "../components/TagView";
import { pendingCount } from "../lib/qcard";
import { DeptBadge } from "../components/DeptGate";
import { NewEvent } from "./NewEvent";
import { CorrectionTag } from "../components/CorrectionBanner";

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
// 콘텐츠운영: 유형 필터, IMC: 포맷 필터 (설계안 3.1)
const FILTERS: Record<Dept, string[]> = {
  콘텐츠운영: ["전체", "2주 내 시작", "전사대상", "단독개봉", "얼터"],
  IMC: ["전체", ...IMC_FILTER_FORMATS, "2주 내 시작"],
};
type View = "mine" | "all" | "free";
const closed = (e: PrizeEvent) => e.status === "완료" || e.status === "해당없음";

function match(e: PrizeEvent, f: string) {
  if (f === "전체") return true;
  if (f === "2주 내 시작") {
    const d = daysFromToday(e.start);
    return d >= 0 && d <= 14;
  }
  if (IMC_FILTER_FORMATS.includes(f)) return (e.format ?? "").toUpperCase().includes(f);
  return e.type === f;
}

function Card({ e, dept, also, onOpen }: { e: PrizeEvent; dept: Dept; also?: PrizeEvent[]; onOpen: (id: number) => void }) {
  const ty = shortType(e);
  const dd = dday(e);
  const showBar = e.progress != null && AI_STATUSES.includes(e.status);
  const owners = ownersOf(e);
  const o = also?.[0];
  const qn = pendingCount(e);
  const zero = e.status === "배분안검수" && e.siteCount === 0;
  // 특별관 건은 두 부서에 모두 보여 담당 부서를 같이 표시. 다른 부서 건은 보기 전용
  const special = isSpecial(e);
  const ro = !canHandle(e, dept);
  const who = owners.length ? owners.map((p, i) => (i === 0 && e.assignee ? `${personName(p)}(주)` : personName(p))).join(", ") : "";
  return (
    <div className={`card ${e.status === "해당없음" ? "na" : ""}`} style={{ "--h": e.hue } as React.CSSProperties} onClick={() => onOpen(e.id)}>
      <div className="poster"><s>Fabrikam</s><span className={`tyb ${ty}`}>{ty}</span><b>{e.title}</b></div>
      <div className="ci">
        <div className="t">{e.title}</div>
        <div className="p">{e.format && <span className="dfmt">{e.format}</span>}{e.prize}</div>
        <div className="q">{fmtPeriod(e)}</div>
        <div className="q">{fmtQty(e)}</div>
        <div className={`q dq ${owners.length ? "" : "free"}`} title={owners.map((p) => p.email).join(", ")}>
          {special
            ? <><DeptBadge d={deptOf(e)} small />{who ? `담당자 ${who}` : "담당자 미지정"}</>
            : who ? `담당 ${who}` : "담당자 미지정"}
        </div>
        {o && <div className="dalso" title={also!.map((x) => `${x.title} · ${x.prize} · ${STATUS_LABEL[x.status].text}`).join("\n")}>{deptOf(o)}에도 있음 · {STATUS_LABEL[o.status].text}{also!.length > 1 ? ` 외 ${also!.length - 1}` : ""}</div>}
        {showBar && <div className="bar" style={{ "--w": `${e.progress}%` } as React.CSSProperties}><i /></div>}
        {(qn > 0 || zero) && !ro && (
          <div className="qn">
            {zero && <span className="tag t-red" title="배분안에 극장이 없어 COS 등록으로 넘길 수 없습니다">극장 0곳 · 확인 필요</span>}
            {qn > 0 && <span className="tag t-amb">확인할 질문 {qn}</span>}
          </div>
        )}
        <CorrectionTag e={e} />
        <div className="foot"><TagView tag={ro ? STATUS_LABEL[e.status] : cardTag(e)} />{ro && <span className="tag t-gray" title={`담당 부서 ${deptOf(e)}에서 처리`}>보기 전용</span>}{dd && <span className={`dday ${dd.hot ? "hot" : ""}`}>{dd.text}</span>}</div>
      </div>
    </div>
  );
}

export function Board({ events, mails, dept, me, alerts, busy, onOpen, onAdd, onPull, onGoMaster, query = "" }: {
  events: PrizeEvent[];
  mails: Mail[];
  dept: Dept;
  me: Person;
  alerts: Tag[];
  busy: boolean;
  onOpen: (id: number) => void;
  onAdd: (x: ManualInput) => Promise<boolean>;
  onPull: (e: PrizeEvent) => Promise<boolean>;
  onGoMaster: () => void;
  query?: string;
}) {
  const TODAY = getToday();
  const todays = mails.filter((m) => !m.receivedAt || localDate(new Date(m.receivedAt)) === TODAY);
  const MAILS = todays.filter((m) => deptOf(m) === dept);
  const noneMails = todays.filter((m) => deptOf(m) === "미지정");
  const filters = FILTERS[dept];
  const [filter, setFilter] = useState("전체");
  const [view, setView] = useState<View>("mine");
  const [mailOpen, setMailOpen] = useState(false);
  const [noneOpen, setNoneOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pulling, setPulling] = useState<number | null>(null);
  const q = query.trim().toLowerCase();
  const hit = (e: PrizeEvent) => !q || [e.title, e.prize, e.distributor, e.format].some((s) => s?.toLowerCase().includes(q));

  // 우리 부서 건 + 다른 부서의 특별관 건(보기 전용, Fabrikam 회신 요청 15)
  const ours = useMemo(() => events.filter((e) => deptOf(e) === dept || (deptOf(e) !== "미지정" && isSpecial(e))), [events, dept]);
  const sharedN = ours.filter((e) => deptOf(e) !== dept).length;
  const mine = ours.filter((e) => deptOf(e) === dept && isOwner(e, me.email));
  const free = ours.filter((e) => deptOf(e) === dept && !hasOwner(e) && !closed(e));
  const unassigned = events.filter((e) => deptOf(e) === "미지정" && !closed(e));
  const scope = view === "mine" ? mine : view === "free" ? free : ours;
  const shown = scope.filter((e) => match(e, filter) && hit(e));

  // 같은 영화의 다른 부서 건 (상태만 보여 줌). 카드 건의 부서 기준
  const byTitle = useMemo(() => {
    const m = new Map<string, PrizeEvent[]>();
    for (const e of events) {
      if (deptOf(e) === "미지정") continue;
      const k = norm(e.title);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [events]);
  const card = (e: PrizeEvent) => {
    const also = byTitle.get(norm(e.title))?.filter((x) => deptOf(x) !== deptOf(e));
    return <Card key={e.id} e={e} dept={dept} also={also?.length ? also : undefined} onOpen={onOpen} />;
  };

  // 현황 숫자는 우리 부서가 처리할 건만 (다른 부서 특별관 건 제외)
  const stats = useMemo(() => {
    const work = scope.filter((e) => canHandle(e, dept));
    const my = work.filter((e) => MY_STATUSES.includes(e.status));
    const ai = work.filter((e) => AI_STATUSES.includes(e.status));
    const err = work.filter((e) => e.status === "오류").length;
    const hold = work.filter((e) => e.status === "보류").length;
    const done = work.filter((e) => e.status === "완료").length;
    const na = work.filter((e) => e.status === "해당없음").length;
    const running = (ss: PrizeEvent["status"][]) => ai.filter((e) => ss.includes(e.status)).length;
    const aiText = ai.length ? `배분 ${running(["배분중"])} · COS ${running(["COS등록대기", "COS등록중"])} · 가이드 ${running(["업무가이드생성중"])}${running(["메일수신"]) ? ` · 메일 ${running(["메일수신"])}` : ""}` : "진행 중인 작업 없음";
    const ended = work.filter((e) => e.status === "완료" && daysFromToday(e.end) < 0).length;
    const firstIssue = work.find((e) => e.status === "오류") ?? work.find((e) => e.status === "보류");
    const urgent = my
      .map((e) => ({ e, d: daysFromToday(e.start) }))
      .sort((a, b) => a.d - b.d)[0];
    return { mine: my.length, ai: ai.length, aiText, err, hold, done, na, ended, urgent, firstIssue };
  }, [scope, dept]);

  // 완료 메일 메모는 "이벤트 #14 생성(콘텐츠운영), #13 병합(IMC) · 부서: <이유>" (메일 접수 스킬). 이유 부분은 보지 않음
  // 메모에 생성·병합 문구가 없으면 이벤트 SourceMailIds 로 판단: 첫 번째 메일 = 이벤트를 만든 메일, 나머지 = 병합
  const outcome = (m: Mail) => {
    const head = m.status && m.status !== "완료" ? "" : m.result.text.split(/부서\s*:/)[0];
    let created = /생성|신규/.test(head);
    let merged = head.includes("병합");
    if (head && !created && !merged && m.id != null) {
      for (const e of events) {
        const i = e.mailIds?.indexOf(String(m.id)) ?? -1;
        if (i === 0 && e.intakeSource !== "수동등록") created = true;
        else if (i >= 0) merged = true;
      }
    }
    return { created, merged };
  };
  const outcomes = MAILS.map(outcome);
  const mailStats = {
    created: outcomes.filter((o) => o.created).length,
    merged: outcomes.filter((o) => o.merged).length,
    other: MAILS.filter((m) => m.result.tone === "t-gray").length,
    waiting: MAILS.filter((m) => m.result.text === "대기" || m.result.text === "분석 중").length,
  };
  const today = new Date(TODAY + "T00:00:00");
  const urgentText = stats.urgent
    ? `최단 기한 ${stats.urgent.d <= 0 ? "진행중" : `D-${stats.urgent.d}`} · ${stats.urgent.e.title}`
    : "검토할 이벤트 없음";
  const pull = async (e: PrizeEvent) => {
    setPulling(e.id);
    try { await onPull(e); } finally { setPulling(null); }
  };

  return (
    <main className="view on">
      <div className="hero"><div>
        <div className="eyebrow">{TODAY.replace(/-/g, ".")} ({WEEKDAY[today.getDay()]}) 기준 · {dept}</div>
        <h1>현장경품 진행 현황</h1>
        {view === "mine" && !mine.length
          ? <p>내 담당 건이 없습니다. <span className="lnk" onClick={() => setView("all")}>부서 전체 보기 →</span></p>
          : <p>검토 대기 <em>{stats.mine}</em>건 · 자동 처리 중 {stats.ai}건 · 오류·보류 {stats.err + stats.hold}건</p>}
      </div></div>

      <div className="dviews">
        <div className="seg2">
          <a className={view === "mine" ? "on" : ""} onClick={() => setView("mine")}>내 담당 건 {mine.length}</a>
          <a className={view === "all" ? "on" : ""} onClick={() => setView("all")} title={sharedN ? `다른 부서 특별관 건 ${sharedN}건 포함 (보기 전용)` : undefined}>부서 전체 {ours.length}{sharedN ? ` · 특별관 공유 ${sharedN}` : ""}</a>
          <a className={view === "free" ? "on" : ""} onClick={() => setView("free")}>담당자 미지정 {free.length}건</a>
        </div>
        <div className="sp" />
        <button type="button" className="btn s p" onClick={() => setAdding(true)}>+ 건 추가</button>
      </div>

      <div className="kpis">
        <div className="kpi" style={{ "--c": "#e71a0f" } as React.CSSProperties}><div className="l"><span className="pip" />검토 필요</div><div className="v">{stats.mine}<small>건</small></div><div className="d">{urgentText}</div></div>
        <div className="kpi" style={{ "--c": "#e5e5e5" } as React.CSSProperties}><div className="l"><span className="pip" />AI 처리 중</div><div className="v">{stats.ai}<small>건</small></div><div className="d">{stats.aiText}</div></div>
        <div className="kpi" style={{ "--c": "#f5b301" } as React.CSSProperties}><div className="l"><span className="pip" />오류 · 보류</div><div className="v">{stats.err + stats.hold}<small>건</small></div><div className="d">재시도 {stats.err} · 회신대기 {stats.hold}</div></div>
        <div className="kpi" style={{ "--c": "#46d369" } as React.CSSProperties}><div className="l"><span className="pip" />최근 완료</div><div className="v">{stats.done + stats.na}<small>건</small></div><div className="d">{stats.done + stats.na ? [stats.done ? `진행 중 ${stats.done - stats.ended} · 기간 종료 ${stats.ended}` : "", stats.na ? `해당 없음 ${stats.na}` : ""].filter(Boolean).join(" · ") : "완료된 이벤트 없음"}</div></div>
      </div>

      <div className="strip" style={stats.firstIssue ? undefined : { gridTemplateColumns: "1fr" }}>
        <div className={`intake ${mailOpen ? "ex" : ""}`}>
          <div className="row">
            <div><div style={{ fontSize: 11.5, color: "var(--sub)", fontWeight: 600 }}>오늘 수신 메일 · {dept}</div><div className="big">{MAILS.length}<small>통</small></div></div>
            <div className="flow">→<span className="seg">신규 이벤트 <b>{mailStats.created}</b></span><span className="seg">기존 이벤트 병합 <b>{mailStats.merged}</b></span><span className="seg">이벤트 무관 <b>{mailStats.other}</b></span>{mailStats.waiting > 0 && <span className="seg">처리 대기 <b>{mailStats.waiting}</b></span>}</div>
            <span className="lnk" onClick={() => setMailOpen(!mailOpen)}>수신 내역 {mailOpen ? "▴" : "▾"}</span>
          </div>
          <div className="mlist">
            {[...MAILS, ...noneMails].map((m) => (
              <div key={m.messageId ?? m.time + m.subject}><small>{m.time}</small><span>{deptOf(m) === "미지정" && <DeptBadge d="미지정" small />}{m.subject}</span><TagView tag={m.result} /></div>
            ))}
          </div>
        </div>
        {stats.firstIssue && (
          <div className="fresh"><div className="ic">!</div><div>
            <b>{stats.firstIssue.status === "오류" ? `처리 오류 ${stats.err}건` : `보류 ${stats.hold}건`} · {stats.firstIssue.title}</b>
            <p>{stats.firstIssue.lastError ?? stats.firstIssue.note?.text ?? (stats.firstIssue.status === "오류" ? "다시 시도하거나 정보를 수정하세요" : "보류 해제 후 이어서 진행")}</p>
            <span className="lnk" onClick={() => onOpen(stats.firstIssue!.id)}>열어서 확인 →</span>
          </div></div>
        )}
      </div>

      {unassigned.length > 0 && (
        <div className="dnote">
          <div className="dnrow">
            <DeptBadge d="미지정" />
            <b>부서 미지정 {unassigned.length}건</b>
            <span>메일 수신함으로 부서를 정하지 못한 건입니다. 우리 부서 건이면 가져오세요.</span>
            <div className="sp" />
            <span className="lnk" onClick={() => setNoneOpen(!noneOpen)}>{noneOpen ? "접기 ▴" : "우리 부서로 가져오기 ▾"}</span>
          </div>
          {noneOpen && (
            <div className="dnlist">
              {unassigned.map((e) => (
                <div key={e.id}>
                  <b>{e.title}</b><span>{e.prize}</span><small>{fmtPeriod(e)} · {fmtQty(e)}</small>
                  <button type="button" className="btn s" onClick={() => onOpen(e.id)}>열기</button>
                  <button type="button" className="btn s p" disabled={busy || pulling != null} onClick={() => pull(e)}>{pulling === e.id ? "가져오는 중…" : `${dept}(으)로 가져오기`}</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {alerts.length > 0 && (
        <div className="dnote amb">
          <div className="dnrow">
            <b>기준정보 알림</b>
            {alerts.map((a) => <TagView key={a.text} tag={a} />)}
            <div className="sp" />
            <span className="lnk" onClick={onGoMaster}>기준정보에서 확인 →</span>
          </div>
        </div>
      )}

      <div className="filters">
        {filters.map((f) => (
          <span key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
            {f} <b>{scope.filter((e) => match(e, f)).length}</b>
          </span>
        ))}
      </div>

      <div className="pipe">
        <div className="rail" />
        {LANES.map((l, n) => {
          const items = shown.filter((e) => l.statuses.includes(e.status));
          return (
            <div key={l.key} className={`lane ${l.kind}`}>
              <div className="lh">
                <div className="node">{l.kind === "done" ? "✓" : `0${n + 1}`}</div>
                <div><h3>{l.key}</h3><span className={`own ${l.kind}`}><i />{l.owner}</span><p>{l.desc}</p></div>
              </div>
              <div className="track">
                <span className="count">{String(items.length).padStart(2, "0")}</span>
                {items.length ? items.map(card) : <span className="empty">해당 없음</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="lane issue">
        <div className="lh"><div className="node">!</div><div>
          <h3>오류 · 보류</h3>
          <span className="own" style={{ background: "rgba(251,191,36,.12)", color: "#fcd34d" }}><i />확인 필요</span>
          <p>재처리 또는 보류 해제</p>
        </div></div>
        <div className="track">
          {shown.filter((e) => ISSUE.includes(e.status)).map(card)}
          {!shown.some((e) => ISSUE.includes(e.status)) && <span className="empty">해당 없음</span>}
        </div>
      </div>

      {adding && <NewEvent dept={dept} busy={busy} onSubmit={onAdd} onClose={() => setAdding(false)} />}
    </main>
  );
}