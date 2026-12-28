import { useMemo, useState, type ReactNode } from "react";
import type { AllocRow, EventType, PrizeEvent, Status, Theater } from "../types";
import { ALLOC_DRAFT, SIM_ROWS, THEATER_BY_NAME, mockMovies } from "../data/mock";
import { rule } from "../lib/rules";
import { rebalance, type RebalanceOpt } from "../lib/rebalance";
import { splitKeys } from "../data/fields";
import { parseAllocQ } from "../lib/allocate";
import { isAiRow, locksOf, pendingKeys, rebalanceOpt } from "../lib/qcard";
import { deptOf } from "../lib/deptKey";
import { approvalGate, rangeIssues, type Gate } from "../lib/flow";
import { loadEventDetail } from "../data/sp";
import { replaceRows, type XlPick } from "../lib/excelAlloc";
import { ExcelImport, SiteFlags, SxPanel, eligibleOp, redrawKeep, ruleMapNow, useSiteChecks, type SiteChecks } from "./AllocTools";
import "./alloc-agreed.css";
import "./qcard.css";

// 목업: 같은 AI안을 이벤트 수량에 맞춰 비율 조정
export function draftFor(e: PrizeEvent): AllocRow[] {
  const base = ALLOC_DRAFT.reduce((a, r) => a + (r.ai ?? 0), 0);
  const k = (e.qty ?? base) / 1500;
  const scale = (v: number) => Math.max(100, Math.round((v * k) / 10) * 10);
  const floor = (name: string) => {
    const t = THEATER_BY_NAME[name];
    return (e.type === "단독개봉" ? t?.minEx : t?.min) ?? 100;
  };
  const rows = ALLOC_DRAFT.map((r) => {
    const v = Math.max(floor(r.name), scale(r.qty));
    return { ...r, ai: v, qty: v };
  });
  const gap = (e.qty ?? base) - rows.reduce((a, r) => a + r.qty, 0);
  if (rows.length && gap) rows[0] = { ...rows[0], ai: (rows[0].ai ?? 0) + gap, qty: rows[0].qty + gap };
  return rows;
}

export const REFS: Record<number, { name: string; why: string; options: string[] } | null> = {
  1: { name: "부산행", why: "군체 전주 예매실적 없음(10/15 개봉) → 유사작 · 동일 감독 연상호 · 2016", options: ["부산행 · 동일 감독", "반도 · 동일 감독", "염력 · 동일 감독", "콘크리트 유토피아 · 장르"] },
  10: null,
};

const n = (v: number) => v.toLocaleString();
const isEditable = (e: PrizeEvent) => e.status === "배분안검수";
const isComputed = (e: PrizeEvent) => !["정보입력대기", "배분중", "오류", "보류"].includes(e.status);

function RefBanner({ e }: { e: PrizeEvent }) {
  const ref = e.id in REFS ? REFS[e.id] : undefined;
  const [picked, setPicked] = useState<string | null>(null);
  if (ref === null) {
    return (
      <div className="ref" style={{ borderColor: "rgba(251,191,36,.35)" }}>
        <div style={{ flex: 1 }}><div className="k" style={{ color: "#fcd34d" }}>배분 기준 실적</div>
          <div className="v">{picked ?? "유사작 없음"} <small>{picked ? "직접 지정" : `${e.title} 전주 실적 없음 · 시리즈/감독/출연진/장르 일치 영화 없음 → 참조 영화 직접 지정`}</small></div></div>
        <select value={picked ?? ""} onChange={(x) => setPicked(x.target.value || null)}>
          <option value="">참조 영화 선택</option><option>헤어질 결심</option><option>클로젯</option><option>서울의 봄</option>
        </select>
      </div>
    );
  }
  if (!ref) {
    return (
      <div className="ref"><div style={{ flex: 1 }}><div className="k">배분 기준 실적</div>
        <div className="v">{e.title} <small>전주(W39) 예매실적 기준</small></div></div></div>
    );
  }
  return (
    <div className="ref">
      <div style={{ flex: 1 }}><div className="k">배분 기준 실적</div>
        <div className="v">{picked ? picked.split(" · ")[0] : ref.name} <small>{picked ? `직접 지정 · 기존: ${ref.name}` : ref.why}</small></div></div>
      <select onChange={(x) => setPicked(x.target.value === ref.options[0] ? null : x.target.value)}>
        {ref.options.map((o) => <option key={o}>{o}</option>)}
      </select>
      {picked && <button className="btn s">이 영화로 다시 계산</button>}
    </div>
  );
}

export function SimPane({ e }: { e: PrizeEvent }) {
  return (
    <div>
      <div className="ref" style={{ borderColor: "rgba(251,191,36,.35)", background: "linear-gradient(90deg,rgba(251,191,36,.12),rgba(251,191,36,.02))" }}>
        <div style={{ flex: 1 }}><div className="k" style={{ color: "#fcd34d" }}>얼터 이벤트 · 배분 없음</div><div className="v">상영하는 전 지점에서 진행 <small>아래 유사작 실적은 참고용</small></div></div>
        <button className="btn s">Excel 다운로드</button>
      </div>
      <div className="box">
        <h4>유사작 실적 <span className="tag t-ai">✦ {e.id === 3 ? "세븐틴 투어 FOLLOW · 동일 아티스트 · 2023" : "유사작 · 동일 아티스트"}</span></h4>
        <table className="sim">
          <thead><tr><th>#</th><th>극장</th><th>구분</th><th>영업팀</th><th>권역</th><th>발매수량</th><th>객석률</th></tr></thead>
          <tbody>
            {SIM_ROWS.map(([name, sold, rate], i) => {
              const m = THEATER_BY_NAME[name];
              return (
                <tr key={name}>
                  <td className="rank">{String(i + 1).padStart(2, "0")}</td><td><b>{name}</b></td>
                  <td><span className={`ty ${m.kind === "직영" ? "d" : "w"}`}>{m.kind}</span></td>
                  <td>{m.team}</td><td>{m.region}</td><td>{n(sold)}</td>
                  <td><span className="meter"><i style={{ width: `${rate}%` }} /></span>{rate}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p style={{ color: "var(--mute)", fontSize: 12, margin: "14px 0 0" }}>동일 감독/아티스트는 전 작품, 장르 기준은 최근 3편 실적 반환</p>
      </div>
    </div>
  );
}

interface AllocProps {
  e: PrizeEvent;
  live: boolean;
  loading: boolean;
  theaters: Theater[];
  rows: AllocRow[];
  excluded: Set<number>;
  setRows: (r: AllocRow[]) => void;
  setExcluded: (s: Set<number>) => void;
  onReset: () => void;
  // 배분안 위에 붙는 영역 (질문 카드)
  top?: ReactNode;
  busy?: boolean;
  // 극장 0곳일 때: 배분 다시 돌리기(상태 배분중), 기준정보 업로드 화면으로 가기
  onRetry?: () => void;
  onUpload?: () => void;
  // 대상 영화 개봉일 (개봉 전 시작 확인용, 대상영화 탭 movies 의 release)
  release?: string[];
  // 배분 스킬이 배분안을 만들 때 남긴 경고 (ActivityLog, flow.allocWarnings)
  warns?: string[];
}

// 배분 스킬 경고: 배분안을 열면 바로 보이게 (엑셀·SCREENX 반영 안내와 별개, AI안으로 되돌려도 남음)
function AllocWarns({ warns }: { warns: string[] }) {
  if (!warns.length) return null;
  return (
    <div className="box">
      <div className="agr-head"><span className="ttl">배분 계산 경고 <small>AI 배분안 만들 때 · {warns.length}건</small></span></div>
      <ul className="agr-warn" style={{ margin: 0 }}>{warns.map((w, k) => <li key={k}>{w}</li>)}</ul>
    </div>
  );
}

const fileName = (p: string) => {
  const s = p.split("?")[0].split("/").pop() || p;
  try { return decodeURIComponent(s); } catch { return s; }
};

// 배분안 검수인데 배분된 극장이 0곳: 왜 없는지와 다음에 할 일
function NoSites({ e, busy, onRetry, onUpload, onManual, imc, onTool }: { e: PrizeEvent; busy?: boolean; onRetry?: () => void; onUpload?: () => void; onManual: () => void; imc: boolean; onTool: (k: "xl" | "sx") => void }) {
  const aq = parseAllocQ(e.allocQuestions);
  const p = aq?.plan ? fileName(aq.plan) : "";
  const why = !aq
    ? "배분 결과에 극장이 하나도 없어요. 다음 주 운영계획 파일이 없었거나 운영계획에 이 영화가 없었을 수 있어요."
    : !p ? "다음 주 운영계획 파일이 없어서 배분을 멈췄어요. 경품은 이 영화를 다음 주 상영하는 극장에만 보내야 해서 운영계획이 꼭 필요해요."
    : `다음 주 운영계획(${p})에서 '${e.title}'을(를) 상영하는 극장을 찾지 못했어요. 영화명이 다르게 적혔거나 최신 운영계획이 아닐 수 있어요.`;
  const asks = pendingKeys(aq).length > 0;
  return (
    <div className="qc qc-none">
      <div className="qc-h"><span className="tag t-red">극장 0곳</span>배분할 극장을 찾지 못했어요</div>
      <div className="qc-sub">{why}{asks ? " 아래 질문에서 다른 방법을 고르면 극장이 생길 수 있어요." : ""} 이대로는 COS 등록으로 넘길 수 없어요.</div>
      <div className="qc-opts">
        <div className="qc-opt">
          <div className="nm">파일 올리고 다시 배분</div>
          <div className="hint">기준정보 &gt; 기준정보 업로드에서 최신 다음 주 운영계획 엑셀을 올린 뒤 [다시 배분]을 누르세요. 약 5분 걸려요.</div>
          <div className="qc-btns">
            {onUpload && <button className="btn s" onClick={onUpload}>파일 올리러 가기</button>}
            {onRetry && <button className="btn s p" disabled={busy} onClick={onRetry}>다시 배분</button>}
          </div>
        </div>
        <div className="qc-opt">
          <div className="nm">극장 직접 고르기</div>
          <div className="hint">극장을 하나씩 추가하거나 사전 합의 극장을 넣어 배분안을 만들어요. 다 넣고 [저장]을 누르세요.</div>
          <button className="btn s" onClick={onManual}>직접 고르기</button>
        </div>
        <div className="qc-opt">
          <div className="nm">{imc ? "엑셀 · SCREENX 표로 배분" : "엑셀로 배분"}</div>
          <div className="hint">극장명 · 수량 엑셀로 배분표를 채워요.{imc ? " SCREENX 콘텐츠는 SCREENX 좌석수 × 가중치로 나눠요." : ""}</div>
          <div className="qc-btns">
            <button className="btn s" onClick={() => onTool("xl")}>엑셀로 반영</button>
            {imc && <button className="btn s" onClick={() => onTool("sx")}>SCREENX 콘텐츠</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

export function allocSum(rows: AllocRow[], excluded: Set<number>) {
  return rows.reduce((a, r, i) => a + (excluded.has(i) ? 0 : r.qty), 0);
}

const CAPA_ORDER = ["XL", "L", "M", "S"];

// 사전 합의 = 배급사와 미리 정한 극장 수량. 먼저 고정하고 남은 수량만 규칙으로 배분
const AGREED = "사전합의";
const isAgreed = (r: AllocRow) => r.origin === AGREED;
const isLocked = (r: AllocRow) => isAgreed(r) || !!r.locked;

// 사전 합의를 풀고 AI안 행으로. 저장된 사전 합의 행은 Reason 이 메모로 바뀌어 있어 원래 사유 대신 순위만 표시
const toAi = (r: AllocRow): AllocRow => ({
  ...r, qty: r.ai ?? r.qty, off: false,
  ...(isAgreed(r) ? { origin: "AI", locked: false, reason: r.rank != null ? `AI안 ${r.rank}위` : "AI안" } : {}),
});

// AI안으로 되돌리기: 배분 스킬이 처음 낸 행(DraftQty)만 AI안 수량으로. 직접 추가·새 사전 합의 행은 빼고, 고정 수량 행은 그대로
export function aiProposal(base: AllocRow[]): AllocRow[] {
  return base.flatMap((r) => (r.locked && !isAgreed(r) ? [r] : !r.added && r.ai != null ? [toAi(r)] : []));
}

type Bounds = RebalanceOpt["bounds"];
// 최소·최대 수량 규칙을 벗어난 수량 (검토 12번, 경고만)
const outOf = (b: { lo: number; hi: number | null }, q: number) =>
  !(q > 0) ? "" : b.hi && q > b.hi ? `최대 ${n(b.hi)} 초과` : b.lo > 0 && q < b.lo ? `최소 ${n(b.lo)} 미만` : "";

interface AgreedPick { t: Theater; qty: number; memo: string }

interface AgreedProps {
  e: PrizeEvent;
  edit: boolean;
  theaters: Theater[];
  rows: AllocRow[];
  excluded: Set<number>;
  meta: (r: AllocRow) => Theater;
  ck: SiteChecks;
  bounds: Bounds;
  onApply: (list: AgreedPick[]) => void;
  onChange: (i: number, patch: Partial<AllocRow>) => void;
  onRemove: (i: number) => void;
}

// 극장 하나씩 수량 고정. 여러 극장은 아래 [엑셀로 반영] 한 곳에서 (사전 합의 통합)
function AgreedBox({ e, edit, theaters, rows, excluded, meta, ck, bounds, onApply, onChange, onRemove }: AgreedProps) {
  const [popOpen, setPopOpen] = useState(false);
  const [pq, setPq] = useState("");
  const list = rows.flatMap((r, i) => (isAgreed(r) ? [{ r, i }] : []));
  if (!edit && !list.length) return null;

  const agreedSum = list.reduce((a, { r, i }) => a + (excluded.has(i) ? 0 : r.qty), 0);
  const target = e.qty ?? 0;
  const rowAt = new Map(rows.map((r, i) => [r.name, i]));
  const minOf = (t: Theater) => (e.type === "단독개봉" ? t.minEx : t.min) ?? 0;
  const candidates = theaters.filter((m) => {
    const i = rowAt.get(m.name);
    return !(i != null && isAgreed(rows[i])) && (!pq || m.name.includes(pq));
  });
  const pick = (t: Theater) => {
    const i = rowAt.get(t.name);
    const qty = i != null && !excluded.has(i) && rows[i].qty ? rows[i].qty : minOf(t);
    onApply([{ t, qty, memo: "" }]);
    setPopOpen(false);
    setPq("");
  };

  return (
    <div className="box">
      <div className="agr-head">
        <span className="ttl">1) 사전 합의 수량 <small>먼저 고정</small></span>
        <span style={{ flex: 1 }} />
        {edit && (
          <span className="addw">
            <button className="btn s" onClick={() => setPopOpen(!popOpen)}>+ 극장 고정</button>
            <div className={`pop ${popOpen ? "on" : ""}`}>
              <input placeholder="극장명 검색" value={pq} onChange={(x) => setPq(x.target.value)} />
              <div>
                {candidates.map((m) => {
                  const inRows = rowAt.has(m.name);
                  const dis = !inRows && !eligibleOp(m);
                  return (
                    <div key={m.code || m.name} className={`it ${dis ? "dis" : ""}`} onClick={dis ? undefined : () => pick(m)}>
                      <span><b>{m.name}</b> {dis ? <span className="tag t-amb">{m.note || "경품운영 불가"}</span> : inRows && <span className="tag t-gray">배분안에 있음</span>}<SiteFlags t={m} ck={ck} /></span>
                      <span className={`ty ${m.kind === "직영" ? "d" : "w"}`}>{m.kind}</span>
                      <span>{m.team}</span><span>{m.region} · {m.capa}</span>
                      <span style={{ color: "var(--mute)" }}>최소 {minOf(m) || "—"}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </span>
        )}
      </div>
      <p className="agr-desc">배급사와 미리 정한 극장별 수량입니다. 이 수량을 먼저 고정하고, 남은 수량만 규칙으로 나눕니다. 여러 극장은 아래 [엑셀로 반영]으로 한 번에 넣습니다 (엑셀 합계가 메일 수량보다 적으면 엑셀 극장만 고정).</p>
      {list.length ? (
        <table className="agr-tbl">
          <thead><tr><th>극장</th><th>영업팀</th><th>AI안</th><th>합의 수량</th><th>메모</th><th /></tr></thead>
          <tbody>
            {list.map(({ r, i }) => {
              const off = excluded.has(i);
              const bad = off ? "" : outOf(bounds(r), r.qty);
              return (
                <tr key={`${r.name}-${i}`} className={off ? "off" : ""}>
                  <td><b>{r.name}</b>{off && <> <span className="tag t-gray">제외됨</span></>}{!off && <SiteFlags t={r} ck={ck} />}{bad && <> <span className="tag t-amb">{bad}</span></>}</td>
                  <td>{meta(r).team || "—"}</td>
                  <td style={{ color: "var(--mute)" }}>{r.ai ?? "—"}</td>
                  <td><input value={r.qty} disabled={!edit} inputMode="numeric" className={bad ? "bad" : undefined} title={bad || undefined} onChange={(x) => onChange(i, { qty: Number(x.target.value.replace(/[^\d]/g, "")) || 0 })} /></td>
                  <td className="agr-memo-c"><input className="agr-memo" value={r.reason} disabled={!edit} placeholder="메모 (예: 배급사 요청)" onChange={(x) => onChange(i, { reason: x.target.value })} /></td>
                  <td>{edit && <button className="xb" title={r.ai != null ? "사전 합의를 풀고 AI안 수량으로 되돌림" : "이 극장을 배분안에서 뺌"} onClick={() => onRemove(i)}>삭제</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div className="agr-empty">사전 합의한 극장이 없습니다 · 아래 [엑셀로 반영] 또는 [+ 극장 고정]으로 넣으세요</div>
      )}
      {target > 0 && (
        <div className="agr-rest">
          메일 수량 <b>{n(target)}</b> − 사전 합의 <b>{n(agreedSum)}</b> = 규칙으로 나눌 수량 <b>{n(Math.max(0, target - agreedSum))}</b>
          {agreedSum > target && <span className="tag t-red">사전 합의가 메일 수량보다 {n(agreedSum - target)} 많음</span>}
        </div>
      )}
    </div>
  );
}

type Snap = { row: AllocRow; off: boolean };
type Tool = { id: number; k: "xl" | "sx" };
type Note = { id: number; text: string; warns: string[] };

export function AllocPane({ e, live, loading, theaters, rows, excluded, setRows, setExcluded, onReset, top, busy, onRetry, onUpload, release, warns = [] }: AllocProps) {
  // 극장 0곳 안내에서 [직접 고르기]를 누르면 빈 배분안 편집 화면을 펼침
  const [manual, setManual] = useState(false);
  const [fT, setFT] = useState("");
  const [fC, setFC] = useState("");
  const [fD, setFD] = useState("");
  const [popOpen, setPopOpen] = useState(false);
  const [pq, setPq] = useState("");
  // 극장 추가 창에서 체크한 극장 (한 번에 여러 곳 추가)
  const [picked, setPicked] = useState<string[]>([]);
  // 이번 화면에서 사전 합의로 바꾼 행의 원래 모습 (삭제 시 그대로 되돌림)
  const [snaps, setSnaps] = useState<Record<string, Snap>>({});
  // 엑셀로 반영 · SCREENX 콘텐츠 창, 마지막 반영 결과 안내
  const [toolAt, setToolAt] = useState<Tool | null>(null);
  const [noteAt, setNoteAt] = useState<Note | null>(null);
  const [working, setWorking] = useState(false);
  const edit = isEditable(e);
  const ck = useSiteChecks(e, live, edit && isComputed(e));
  const byName = useMemo(() => Object.fromEntries(theaters.map((m) => [m.name, m])), [theaters]);
  const meta = (r: AllocRow): Theater => byName[r.name] ?? { name: r.name, code: r.code ?? "", kind: "위탁", team: r.team ?? "", region: "", capa: "", op: "", seats: null, min: null, max: null, minEx: null, maxEx: null, note: "기준정보 없음" };
  const teams = [...new Set(theaters.map((m) => m.team).filter(Boolean))];
  const capas = [...new Set(theaters.map((m) => m.capa).filter(Boolean))].sort((a, b) => CAPA_ORDER.indexOf(a) - CAPA_ORDER.indexOf(b));
  const priority = splitKeys(rule("SALES_TEAM_PRIORITY")).map((x) => x.split(":"));
  const target = e.qty ?? 0;
  const sum = allocSum(rows, excluded);
  const diff = sum - target;
  const hasAgreed = rows.some(isAgreed);
  const agreedSum = rows.reduce((a, r, i) => a + (isAgreed(r) && !excluded.has(i) ? r.qty : 0), 0);
  const snapKey = (name: string) => `${e.id}|${name}`;
  // IMC 고정 수량 건은 최소·최대 없이 단위 1 (rebalanceOpt)
  const opt = rebalanceOpt(e.type, ruleMapNow(), theaters);
  const imc = deptOf(e) === "IMC";
  const tool = toolAt?.id === e.id ? toolAt : null;
  const note = noteAt?.id === e.id ? noteAt : null;
  const locks = locksOf(rows, excluded);
  const aiCount = rows.filter((r, i) => !excluded.has(i) && isAiRow(r)).length;

  const teamCount: Record<string, number> = {};
  rows.forEach((r, i) => { if (!excluded.has(i)) { const t = meta(r).team || "기타"; teamCount[t] = (teamCount[t] ?? 0) + 1; } });

  if (!isComputed(e)) {
    return (
      <div>
        {!live && <RefBanner e={e} />}
        <div className="box" style={{ textAlign: "center", padding: "40px 20px", color: "var(--mute)" }}>
          {e.status === "배분중" ? <><span className="spin" /> 배분 계산 중 · 완료되면 검수 단계로 이동합니다</> : "정보 입력을 승인하면 최근 실적과 다음 주 운영계획 기준으로 극장 배분을 계산합니다 (약 10분)"}
        </div>
      </div>
    );
  }

  const update = (i: number, qty: number) => setRows(rows.map((r, j) => (j === i ? { ...r, qty } : r)));
  const toggle = (i: number) => {
    const s = new Set(excluded);
    if (s.has(i)) s.delete(i); else s.add(i);
    setExcluded(s);
  };
  const have = new Set(rows.map((r) => r.name));
  const candidates = theaters.filter((m) => !have.has(m.name) && (!pq || m.name.includes(pq)));
  const addTheaters = (names: string[]) => {
    const minKey = e.type === "단독개봉" ? "minEx" : "min";
    setRows([...rows, ...names.filter((name) => !have.has(name)).map((name) => ({ name, ai: null, qty: byName[name]?.[minKey] ?? 0, reason: "", added: true }))]);
    closePop();
  };
  const closePop = () => {
    setPopOpen(false);
    setPq("");
    setPicked([]);
  };
  const togglePick = (name: string) => setPicked((p) => (p.includes(name) ? p.filter((x) => x !== name) : [...p, name]));
  const patch = (i: number, p: Partial<AllocRow>) => {
    const next = rows.map((r, j) => (j === i ? { ...r, ...p } : r));
    if ("qty" in p) settle(next, excluded); else setRows(next);
  };
  // 사전 합의가 바뀌면 남은 수량(메일 수량 − 사전 합의·고정·직접 추가)을 AI안 극장에 규칙대로 다시 나눔
  const settle = (next: AllocRow[], ex: Set<number>) => setRows(rebalance(next, ex, target, opt));
  const say = (text: string, warns: string[] = []) => setNoteAt({ id: e.id, text, warns });
  const openTool = (k: Tool["k"]) => setToolAt(tool?.k === k ? null : { id: e.id, k });
  // AI안으로 되돌리기: 엑셀·SCREENX 반영 안내와 열린 창도 지움 (배분 스킬 경고는 그대로)
  const reset = () => {
    setToolAt(null);
    setNoteAt(null);
    setSnaps({});
    onReset();
  };
  // 사전 합의로 고정: 배분안에 있는 극장은 사전 합의로 바꾸고(제외였으면 복원), 없으면 새 행으로 추가
  const pin = (list: AgreedPick[], memo: string) => {
    const next = [...rows];
    const ex = new Set(excluded);
    const sn = { ...snaps };
    list.forEach(({ t, qty, memo: m }) => {
      const reason = m || memo;
      const i = next.findIndex((r) => r.name === t.name);
      if (i < 0) {
        next.push({ name: t.name, code: t.code, team: t.team, ai: null, qty, reason, origin: AGREED, locked: true });
        return;
      }
      const r = next[i];
      if (!isAgreed(r) && !sn[snapKey(r.name)]) sn[snapKey(r.name)] = { row: r, off: ex.has(i) };
      next[i] = { ...r, qty, reason, origin: AGREED, locked: true };
      ex.delete(i);
    });
    setSnaps(sn);
    return { next, ex };
  };
  const applyAgreed = (list: AgreedPick[]) => {
    const p = pin(list, "사전 합의");
    settle(p.next, p.ex);
    setExcluded(p.ex);
  };
  // 사전 합의 삭제: 이번에 바꾼 행은 원래대로, AI안이 있는 행은 AI안 수량으로, 나머지는 행 삭제
  const removeAgreed = (i: number) => {
    const r = rows[i];
    const key = snapKey(r.name);
    const s = snaps[key];
    if (s || r.ai != null) {
      const back: AllocRow = s ? s.row : toAi(r);
      const ex = new Set(excluded);
      if (s?.off) ex.add(i); else ex.delete(i);
      settle(rows.map((x, j) => (j === i ? back : x)), ex);
      setExcluded(ex);
      if (s) { const sn = { ...snaps }; delete sn[key]; setSnaps(sn); }
      return;
    }
    const ex = new Set([...excluded].filter((j) => j !== i).map((j) => (j > i ? j - 1 : j)));
    settle(rows.filter((_, j) => j !== i), ex);
    setExcluded(ex);
  };
  // 고정 행(사전 합의·엑셀·직접 추가·고정 수량)은 두고 남은 수량만 배분 엔진으로 다시 계산 (검토 5번)
  const redraw = async (r0: AllocRow[], ex0: Set<number>, head = "") => {
    setWorking(true);
    try {
      const r = await redrawKeep(e, r0, ex0, theaters, live, opt);
      setRows(r.rows);
      setExcluded(r.excluded);
      say(head + r.note, r.warns);
    } catch (x) {
      settle(r0, ex0);
      setExcluded(ex0);
      say(`${head}다시 계산 실패 · ${(x as Error)?.message ?? x} → 남은 수량은 지금 AI안 극장에 다시 나눔`);
    } finally {
      setWorking(false);
    }
  };
  // 엑셀 합계 = 메일 수량: 배분표 전체를 엑셀대로 (엑셀에 없는 극장은 제외, 복원 가능)
  const xlReplace = (picks: XlPick[]) => {
    const r = replaceRows(rows, excluded, picks);
    const sn = { ...snaps };
    r.changed.forEach((c) => { if (!sn[snapKey(c.row.name)]) sn[snapKey(c.row.name)] = c; });
    setSnaps(sn);
    setRows(r.rows);
    setExcluded(r.excluded);
    say(`엑셀 ${picks.length}곳 ${n(picks.reduce((a, p) => a + p.qty, 0))}장으로 배분표 교체${r.excluded.size ? ` · 엑셀에 없는 ${r.excluded.size}곳 제외 (복원 가능)` : ""}`);
  };
  // 엑셀 합계 < 메일 수량: 엑셀 극장을 고정(사전 합의)하고 나머지는 엔진으로 자동 배분
  const xlFix = (picks: XlPick[]) => {
    const p = pin(picks, "엑셀 반영");
    void redraw(p.next, p.ex, `엑셀 ${picks.length}곳 고정 · `);
  };

  if (loading) {
    return <div className="box" style={{ textAlign: "center", padding: "40px 20px", color: "var(--mute)" }}><span className="spin" /> 배분안 불러오는 중</div>;
  }
  if (!rows.length && !(edit && manual)) {
    if (edit) {
      return (
        <div>
          {!live && <RefBanner e={e} />}
          <AllocWarns warns={warns} />
          <NoSites e={e} busy={busy} onRetry={onRetry} onUpload={onUpload} onManual={() => setManual(true)} imc={imc}
            onTool={(k) => { setManual(true); setToolAt({ id: e.id, k }); }} />
          {top}
        </div>
      );
    }
    return <div className="box" style={{ textAlign: "center", padding: "40px 20px", color: "var(--mute)" }}>이 건은 배분한 극장이 없습니다</div>;
  }

  const panel = !edit || !tool ? null : tool.k === "xl" ? (
    <ExcelImport e={e} theaters={theaters} rows={rows} excluded={excluded} ck={ck} bounds={opt.bounds} onReplace={xlReplace} onFix={xlFix} onClose={() => setToolAt(null)} />
  ) : (
    <SxPanel e={e} live={live} theaters={theaters} rows={rows} excluded={excluded} ck={ck}
      onApply={(r, text) => { setRows(r.rows); setExcluded(r.excluded); say(text); }} onClose={() => setToolAt(null)} />
  );
  // 승인 전 검사를 배분 탭에도 표시 (합계 = 메일 수량은 승인 막음, 최소·최대·날짜는 확인)
  const gate = edit && e.type !== "얼터" ? approvalGate(e, "COS등록대기", { sum, qty: target, range: rangeIssues(rows, excluded, opt.bounds), releases: release }) : null;

  return (
    <div>
      {!live && <RefBanner e={e} />}
      {edit && <AllocWarns warns={warns} />}
      {top}
      <AgreedBox e={e} edit={edit} theaters={theaters} rows={rows} excluded={excluded} meta={meta} ck={ck} bounds={opt.bounds}
        onApply={applyAgreed} onChange={patch} onRemove={removeAgreed} />
      <div className="box">
        {(edit || hasAgreed) && <div className="agr-head"><span className="ttl">2) 극장별 배분 <small>사전 합의 + 남은 수량 규칙 배분</small></span></div>}
        <div className="tot">
          <b>{n(sum)}</b><span style={{ color: "var(--mute)" }}>/ 메일 수량 {n(target)}</span>
          <span className={`tag ${diff ? "t-amb" : "t-ok"}`}>{diff ? `${diff > 0 ? "+" : ""}${n(diff)} 차이` : "✓ 일치"}</span>
          <span style={{ flex: 1 }} />
          {edit && (
            <>
              <span className="addw">
                <button className="btn s" onClick={() => (popOpen ? closePop() : setPopOpen(true))}>+ 극장 추가</button>
                <div className={`pop multi ${popOpen ? "on" : ""}`}>
                  <input placeholder="극장명 검색" value={pq} onChange={(x) => setPq(x.target.value)} autoFocus />
                  <div className="lst">
                    {candidates.map((m) => {
                      const dis = !eligibleOp(m);
                      const on = picked.includes(m.name);
                      return (
                        <div key={m.code} className={`it ${dis ? "dis" : ""} ${on ? "on" : ""}`} onClick={dis ? undefined : () => togglePick(m.name)}>
                          <input type="checkbox" className="ck" checked={on} disabled={dis} readOnly tabIndex={-1} />
                          <span><b>{m.name}</b> {dis && <span className="tag t-amb">{m.note || "경품운영 불가"}</span>}<SiteFlags t={m} ck={ck} /></span>
                          <span className={`ty ${m.kind === "직영" ? "d" : "w"}`}>{m.kind}</span>
                          <span>{m.team}</span><span>{m.region} · {m.capa}</span>
                          <span style={{ color: "var(--mute)" }}>최소 {m.min ?? "—"}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="pf">
                    <span><b>{picked.length}</b>곳 선택</span>
                    {picked.length > 0 && <button className="btn s" onClick={() => setPicked([])}>선택 해제</button>}
                    <span style={{ flex: 1 }} />
                    <button className="btn s" onClick={closePop}>닫기</button>
                    <button className="btn s p" disabled={!picked.length} onClick={() => addTheaters(picked)}>{picked.length ? `${picked.length}곳 추가` : "추가"}</button>
                  </div>
                </div>
              </span>
              <button className="btn s" disabled={working} title="극장명 · 수량 엑셀로 배분표 반영 (합계 = 메일 수량이면 교체, 적으면 엑셀 극장 고정 후 나머지 자동)" onClick={() => openTool("xl")}>엑셀로 반영</button>
              {imc && <button className="btn s" disabled={working} title="IMC 표 SCREENX 극장에 좌석수 × 가중치로 배분" onClick={() => openTool("sx")}>SCREENX 콘텐츠</button>}
              {locks.length > 0 && <button className="btn s" disabled={working} title="사전 합의·직접 추가·고정 수량 행은 두고 남은 수량만 다시 계산 (저장해야 반영)" onClick={() => void redraw(rows, excluded)}>{working ? <><span className="spin" /> 계산 중</> : "고정 두고 다시 계산"}</button>}
              <button className="btn s" disabled={working} title="배분 스킬이 처음 낸 AI안으로 (사전 합의·직접 추가·제외도 풀림, 저장해야 반영)" onClick={reset}>AI안으로 되돌리기</button>
            </>
          )}
        </div>
        {panel}
        {note && (
          <>
            <div className="agr-split">{note.text}</div>
            {note.warns.length > 0 && <ul className="agr-warn" style={{ margin: "-4px 0 12px" }}>{note.warns.map((w, k) => <li key={k}>{w}</li>)}</ul>}
          </>
        )}
        {gate && (gate.block.length > 0 || gate.confirm.length > 0) && (
          <div className={`agate ${gate.block.length ? "bad" : "warn"}`}>
            <div>
              {gate.block.length > 0 && <div><b>승인 불가</b> · {gate.block.join(" · ")}</div>}
              {gate.confirm.length > 0 && <div><b>확인 필요</b> · {gate.confirm.join(" · ")} <span style={{ color: "var(--mute)" }}>(승인 때 한 번 더 확인)</span></div>}
            </div>
            {diff !== 0 && aiCount > 0 && <button className="btn s" title="AI안 극장 수량을 메일 수량에 맞춰 다시 나눔 (고정 행은 그대로)" onClick={() => settle(rows, excluded)}>차이 맞추기</button>}
          </div>
        )}
        {hasAgreed && <div className="agr-split">합계 <b>{n(sum)}</b> = 사전 합의 <b>{n(agreedSum)}</b> + 규칙 <b>{n(sum - agreedSum)}</b></div>}
        <div className="grp">
          영업팀별{" "}
          {priority.map(([t, cap]) => {
            const short = (teamCount[t] ?? 0) < Number(cap);
            return <span key={t} className={`gp ${short ? "no" : ""}`} title={`우선 선정 ${cap}개`}>{t} {teamCount[t] ?? 0}/{cap}{short ? " 부족" : ""}</span>;
          })}
          {Object.keys(teamCount).filter((t) => !priority.some(([p]) => p === t)).map((t) => <span key={t} className="gp">{t} {teamCount[t]}</span>)}
        </div>
        <div className="afil">
          <select value={fT} onChange={(x) => setFT(x.target.value)}><option value="">전체 영업팀</option>{teams.map((t) => <option key={t}>{t}</option>)}</select>
          <select value={fC} onChange={(x) => setFC(x.target.value)}><option value="">전체 규모</option>{capas.map((c) => <option key={c}>{c}</option>)}</select>
          <select value={fD} onChange={(x) => setFD(x.target.value)}><option value="">직영 + 위탁</option><option>직영</option><option>위탁</option></select>
          <span className="ex">{excluded.size ? `제외 ${excluded.size}개 극장` : ""}</span>
        </div>
        <table className="alloc">
          <thead><tr><th>#</th><th>극장</th><th>구분</th><th>영업팀</th><th>권역 · 규모</th><th>최소/최대</th><th>AI안</th><th>확정</th><th>선정 사유</th><th /></tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={10} style={{ textAlign: "center", padding: "24px 0", color: "var(--mute)" }}>아직 고른 극장이 없어요 · 위 [+ 극장 추가]·[엑셀로 반영]이나 사전 합의로 넣으세요</td></tr>}
            {rows.map((r, i) => {
              const m = meta(r);
              if ((fT && m.team !== fT) || (fC && m.capa !== fC) || (fD && m.kind !== fD)) return null;
              const off = excluded.has(i);
              const agreed = isAgreed(r);
              const lock = isLocked(r);
              const chg = !off && !lock && r.ai !== r.qty;
              const b = opt.bounds(r);
              const bad = off ? "" : outOf(b, r.qty);
              return (
                <tr key={`${r.name}-${i}`} className={off ? "off" : chg ? "chg" : agreed ? "agr" : ""}>
                  <td className="rank">{r.added || (agreed && r.ai == null) ? "—" : String(i + 1).padStart(2, "0")}</td>
                  <td>
                    <b>{r.name}</b>{r.added && <> <span className="tag t-gray">직접 추가</span></>}
                    {agreed ? <> <span className="tag t-agr">사전 합의</span></> : r.locked && <> <span className="tag t-gray">고정 수량</span></>}
                    {!off && <SiteFlags t={r} ck={ck} />}
                  </td>
                  <td><span className={`ty ${m.kind === "직영" ? "d" : "w"}`}>{m.kind}</span></td>
                  <td>{m.team}</td><td>{[m.region !== r.name ? m.region : "", m.capa].filter(Boolean).join(" · ") || "—"}</td>
                  <td style={{ color: "var(--mute)", fontSize: 11.5 }}>{b.lo || "—"}–{b.hi ?? "—"}</td>
                  <td style={{ color: "var(--mute)" }}>{r.ai ?? "—"}</td>
                  <td><input value={off ? 0 : r.qty} disabled={off || !edit || lock} inputMode="numeric" className={bad ? "bad" : undefined} title={bad || (agreed && edit ? "사전 합의 수량은 위 1)에서 고칩니다" : undefined)} onChange={(x) => update(i, Number(x.target.value.replace(/[^\d]/g, "")) || 0)} /></td>
                  <td className="why">{r.reason}</td>
                  <td>{edit && (!lock || off) && <button className="xb" title={off ? "복원" : "제외"} onClick={() => toggle(i)}>{off ? "복원" : "✕"}</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p style={{ color: "var(--mute)", fontSize: 12, margin: "14px 0 0" }}>
          {edit ? `노란색 행: AI안 대비 수정 · 회색 행: 제외(복원 가능) · 빨간 칸: 최소·최대 수량 벗어남 · 사전 합의 행: 수량은 위 1)에서만 수정 · 극장 추가 시 영업팀·권역·수량 기준은 기준정보에서 자동 입력 · ${live ? "저장 또는 승인 시 SharePoint에 반영 (AI안은 그대로 보존)" : "미리보기 · 저장 안 됨"}` : "승인된 배분안 · 수정 불가"}
        </p>
      </div>
    </div>
  );
}

// ---------- 승인 전 검사 (App.commit 에서 씀) ----------
export interface CheckInput {
  next: Status | null;
  fields?: Record<string, string>;
  type?: EventType;
  sites?: { edit: { rows: AllocRow[]; excluded: Set<number> } };
}

/**
 * 배분중·COS등록대기로 넘기기 전 검사: 날짜(검토 13번) · 배분 합계 = 메일 수량(6번, 막음) · 최소·최대(12번, 확인).
 * 배분표는 승인과 함께 저장하는 편집본(sites), 없으면 저장된 배분안을 읽음
 */
export async function approvalCheck(e: PrizeEvent, c: CheckInput, live: boolean, theaters: Theater[]): Promise<Gate> {
  const next = c.next;
  if (next !== "배분중" && next !== "COS등록대기") return { block: [], confirm: [] };
  const f = c.fields ?? e.fields;
  const type = c.type ?? e.type;
  const qty = Number(String(f.Quantity ?? "").replace(/[^\d]/g, "")) || e.qty;
  const needRows = next === "COS등록대기" && e.status !== "정보입력대기" && type !== "얼터";
  let rows = c.sites?.edit.rows ?? null;
  let excluded = c.sites?.edit.excluded ?? new Set<number>();
  let releases: string[] = [];
  const more: string[] = [];
  if (live) {
    try {
      const d = await loadEventDetail(e.id);
      releases = d.movies.filter((m) => m.on).map((m) => m.release);
      if (needRows && !rows) {
        rows = d.sites;
        excluded = new Set(d.sites.flatMap((r, i) => (r.off ? [i] : [])));
      }
    } catch (x) {
      if (needRows && !rows) more.push(`배분 합계 확인 못 함 (${(x as Error)?.message ?? x})`);
    }
  } else {
    releases = mockMovies(e.title, e.start).map((m) => m.release);
    if (needRows && !rows) rows = draftFor(e);
  }
  const bounds = rebalanceOpt(type, ruleMapNow(), theaters).bounds;
  const g = approvalGate(e, next, {
    type, qty, start: f.StartDate || e.start, end: f.EndDate || e.end, releases: releases.filter(Boolean),
    ...(needRows && rows ? { sum: allocSum(rows, excluded), range: rangeIssues(rows, excluded, bounds) } : {}),
  });
  g.confirm.push(...more);
  return g;
}
