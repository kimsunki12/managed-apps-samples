import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Dept, LogEntry, PrizeEvent, RuleRow, Theater } from "../types";
import { ALL_FIELDS, labelOf, splitKeys } from "../data/fields";
import { loadLatestSales, type SalesFile } from "../data/sp";
import { latestPlanCsv, loadUploads } from "../data/master";
import { Q_ASK_KEY, Q_ASK_NONE, Q_KEYS, Q_OPTIONS, movieKey, parseCsv, simulate, type PlanRow, type QKey, type SimOutcome, type SimResult } from "../lib/allocate";
import { askOf, askText } from "../lib/rules";
import { ymd } from "../lib/upload/normalize";
import { Q_HINT, Q_LABEL } from "../lib/qcard";
import { parseSxWeights, sxWeightText } from "../drawer/AllocTools";
import sampleCsv from "../data/sales_sample.csv?raw";
import "./rules-dept.css";
import "./rules-q.css";

// ── 규칙 메타 (화면 문구만. 정책 값은 모두 AllocationRules) ─────────────────────
const STEPS = [
  { title: "후보 극장 고르기", desc: "기준정보의 극장 중 배분 후보가 될 극장만 남깁니다", keys: ["CANDIDATE_SOURCE", "ELIGIBLE_EVENT_OP", "REQUIRE_SALES"] },
  { title: "몇 곳에 줄지", desc: "총수량으로 배분할 극장 수를 정합니다", keys: ["SITE_COUNT_DIVISOR"] },
  { title: "어느 극장에 줄지", desc: "후보를 실적 순으로 줄 세우고, 영업팀별 몫을 먼저 채운 뒤 남은 자리는 순위대로 채웁니다", keys: ["RANK_PRIMARY", "RANK_TIEBREAK", "SALES_TEAM_PRIORITY"] },
  { title: "몇 개씩 줄지", desc: "극장마다 최소 수량을 먼저 주고, 남은 수량을 실적 비율대로 나눕니다", keys: ["MIN_QTY_전사대상", "MIN_QTY_단독개봉", "MIN_QTY_POLICY", "WEIGHT_BASIS", "ALLOC_UNIT", "REMAINDER_POLICY"] },
  { title: "실적이 없는 영화", desc: "신작처럼 다음 주 상영 극장에 전주 실적이 없으면 다음 주 운영계획(좌석수 × 확정 비율)으로 극장을 고르고 나눕니다 · 비슷한 영화 실적은 쓰지 않습니다", keys: ["RANK_FALLBACK"] },
];
const ALLOC_GROUPS = new Set(["사이트선정", "수량배분", "유사영화", "고정수량"]);
// 배분 방식 칸에 두는 규칙 (두 방식 모두에 쓰임)
const MODE_KEYS = ["ALLOC_MODE", "PREAGREED_FIRST"];
const FIXED = "고정수량";
// 고정 수량 방식에서 쓰지 않는 규칙 묶음
const Q_GROUP = "질문 카드";
const FIXED_UNUSED = new Set(["사이트선정", "수량배분", "유사영화", Q_GROUP]);
const isQKey = (k: string): k is QKey => (Q_KEYS as readonly string[]).includes(k);
// 유사작 실적은 PoC 에서 쓰지 않음 (Fabrikam 회신). 리스트에 남아 있으면 흐리게
const RETIRED_RULES = new Set(["SIMILAR_ORDER", "SIMILAR_GENRE_TOPN"]);
const deptOf = (r: RuleRow): Dept => r.dept ?? "콘텐츠운영";
const BOX: Record<string, [string, string]> = {
  입력검증: ["승인 전 필수 입력", "여기 있는 항목이 비어 있으면 승인 버튼이 눌리지 않습니다"],
  COS기본값: ["COS 등록 기본값", "COS 판촉이벤트 등록 시 자동으로 넣는 값"],
};

const LABEL: Record<string, string> = {
  ELIGIBLE_EVENT_OP: "경품운영 값",
  REQUIRE_SALES: "실적 있는 극장만",
  SITE_NAME_STRIP: "극장명 맞출 때 지우는 글자",
  SITE_COUNT_DIVISOR: "극장 수 계산",
  SALES_TEAM_PRIORITY: "영업팀별 먼저 뽑을 수",
  RANK_PRIMARY: "순위 기준",
  RANK_TIEBREAK: "동점일 때",
  QTY_FIELDS_전사대상: "극장 최소/최대 수량 컬럼 · 전사대상",
  QTY_FIELDS_단독개봉: "극장 최소/최대 수량 컬럼 · 단독개봉",
  MIN_QTY_전사대상: "극장당 최소 · 전사대상",
  MIN_QTY_단독개봉: "극장당 최소 · 단독개봉",
  MIN_QTY_POLICY: "최소 수량 정하는 방식",
  WEIGHT_BASIS: "남은 수량 나누는 기준",
  ALLOC_UNIT: "배분 단위",
  REMAINDER_POLICY: "끝수 처리",
  SIMILAR_ORDER: "찾는 순서",
  SIMILAR_GENRE_TOPN: "장르로 찾을 때 볼 편수",
  DEFAULT_EVENT_TYPE: "이벤트 유형 초기값",
  ALLOC_MODE: "배분 방식",
  PREAGREED_FIRST: "사전 합의 수량 먼저",
  FIXED_QTY_MISMATCH: "고정 수량 합계가 경품 수량과 다를 때",
  FIXED_QTY_MISSING: "보유 극장인데 고정 수량이 없을 때",
  SX_WEIGHTS: "SCREENX 콘텐츠 가중치",
  CANDIDATE_SOURCE: "후보 극장 고르는 자료",
  PLAN_SITE_FLAG: "운영계획에서 볼 칸",
  RANK_FALLBACK: "실적 없는 신작의 순위 기준",
  SALES_FORMAT_SCOPE: "실적에서 쓸 포맷",
  SALES_EXCLUDE_TAGS: "실적에서 뺄 상품명 표시",
  FORMAT_GROUPS: "ULTRA 4DX 묶기",
  ...Q_LABEL,
  [Q_ASK_KEY]: "애매하면 묻기",
};
type HelpCtx = { v: string; sim?: SimResult };
const HELP: Record<string, (c: HelpCtx) => string> = {
  ELIGIBLE_EVENT_OP: ({ sim }) => `기준정보 '경품운영' 칸이 선택한 값인 극장만 후보${sim ? ` · 지금 ${sim.totalTheaters}곳 중 ${sim.eligible}곳` : ""}`,
  REQUIRE_SALES: ({ v, sim }) => (v.toUpperCase().startsWith("Y") ? "이 영화 전주 예매실적이 있는 극장만 후보" : "실적이 없어도 후보 (순위는 맨 뒤)") + (sim ? ` · 실적 있는 극장 ${sim.withSales}곳` : ""),
  RANK_PRIMARY: () => "후보 극장 순위를 매길 때 보는 전주 실적",
  RANK_TIEBREAK: () => "순위 기준 값이 같을 때 비교하는 값",
  MIN_QTY_전사대상: ({ v }) => `전사대상 이벤트에서 극장마다 최소 ${v}개는 줍니다`,
  MIN_QTY_단독개봉: ({ v }) => `단독개봉 이벤트에서 극장마다 최소 ${v}개는 줍니다`,
  MIN_QTY_POLICY: ({ v }) =>
    ({ 큰값: "기준정보의 극장별 최소수량과 위 값 중 큰 값", 극장우선: "기준정보에 극장별 최소수량이 있으면 그 값, 없으면 위 값", 규칙우선: "기준정보 값은 무시하고 항상 위 값" })[v] ?? "",
  WEIGHT_BASIS: ({ v }) => `최소 수량을 주고 남은 수량을 극장별 ${v} 비율대로 나눔`,
  ALLOC_UNIT: ({ v }) => (Number(v) > 0 ? `${v}개 단위로 나눔 · 예: 237개 → ${Math.floor(237 / Number(v)) * Number(v)}개` : ""),
  REMAINDER_POLICY: ({ v }) => (v === "1위가산" ? "단위로 나누고 남은 수량을 1위 극장에 더함" : v === "미배분" ? "단위로 나누고 남은 수량은 두고, 검수 때 알림" : ""),
  SIMILAR_ORDER: () => "쓰지 않음 · 유사작 실적은 PoC에서 제외 (신작은 운영계획 기준)",
  SIMILAR_GENRE_TOPN: () => "쓰지 않음 · 유사작 실적은 PoC에서 제외 (신작은 운영계획 기준)",
  SITE_NAME_STRIP: () => "예매실적 파일과 기준정보의 극장명 표기가 다를 때 지우고 비교 · 예: 'Fabrikam 강남' → '강남'",
  QTY_FIELDS_전사대상: () => "기준정보(Theaters)에서 극장별 최소/최대 수량을 읽을 컬럼",
  QTY_FIELDS_단독개봉: () => "기준정보(Theaters)에서 극장별 최소/최대 수량을 읽을 컬럼",
  DEFAULT_EVENT_TYPE: () => "메일에 이벤트 유형 단서가 없을 때 넣는 값",
  ALLOC_MODE: ({ v }) =>
    v === FIXED ? "극장별 고정 수량(기준정보 > IMC 고정 수량)을 그대로 씀 · 사이트 선정·수량 배분 단계는 건너뜀" : v === "규칙계산" ? "아래 1~5단계 규칙으로 극장과 수량을 계산" : "",
  PREAGREED_FIRST: ({ v }) => (v.toUpperCase().startsWith("Y") ? "건마다 넣은 사전 합의 극장·수량을 먼저 고정하고, 남은 수량만 배분" : "사전 합의 수량을 먼저 고정하지 않음"),
  FIXED_QTY_MISMATCH: ({ v }) =>
    v === "비례조정" ? "메일 수량이 표 합계와 다르면 표 비율대로 늘리거나 줄여 메일 수량에 정확히 맞춤 (경고 남김)"
    : v === "경고만" ? "지금 배분은 이 값과 관계없이 표 비율로 맞추고 경고를 남김 · 비례조정으로 바꿔 주세요" : "",
  FIXED_QTY_MISSING: ({ v }) => (v === "제외" ? "고정 수량이 없는 보유 극장은 배분에서 뺌 (경고 남김)" : v === "최소수량" ? "아직 지원 안 함 · 지금은 제외로 처리" : ""),
  SX_WEIGHTS: ({ v }) => {
    const { list, bad } = parseSxWeights(v);
    return `SCREENX 콘텐츠는 극장별 SCREENX 좌석수 × 이 배수 비율로 나눔 · 지금: ${list.length ? sxWeightText(list) : "없음"}, 나머지 1배${bad.length ? ` · 읽지 못한 값: ${bad.join(", ")} (예: 용산아이파크몰:2.5)` : ""}`;
  },
  CANDIDATE_SOURCE: ({ v }) =>
    ({ 실적: "전주 예매실적이 있는 극장에서 후보를 고름", 운영계획: "차주 스크린 운영계획에 잡힌 극장에서 후보를 고름", "운영계획+실적": "운영계획과 전주 실적을 함께 보고 후보를 고름" })[v] ?? "",
  PLAN_SITE_FLAG: ({ v }) => (v ? `운영계획 파일에서 '${v}' Y/N 칸을 봄` : ""),
  RANK_FALLBACK: ({ v }) => (v === "운영계획비중" ? "전주 실적이 없는 신작은 운영계획의 상영 비중으로 순위를 매김" : v === "없음" ? "실적 없는 신작에 따로 순위 기준을 두지 않음" : ""),
  SALES_FORMAT_SCOPE: ({ v }) => (v === "전체" ? "실적의 '전체' 행(모든 포맷 합계)을 씀" : v === "건포맷" ? "이벤트 포맷(IMAX, 4DX 등)과 같은 실적 행만 씀" : ""),
  SALES_EXCLUDE_TAGS: ({ v }) => (v.trim() ? `상품명 앞에 이 표시가 붙은 실적 행은 빼고 계산 · 지금: ${splitKeys(v).join(", ")}` : "비어 있음 · 실적 행을 모두 씀 (쉼표로 구분. 예: 시사회,대관,GV,무대인사)"),
  FORMAT_GROUPS: ({ v }) => (v === "합침" ? "ULTRA 4DX를 4DX와 같은 포맷으로 봄" : v === "따로" ? "ULTRA 4DX와 4DX를 다른 포맷으로 봄" : ""),
};

const OPTIONS: Record<string, string[]> = {
  REQUIRE_SALES: ["Y", "N"],
  RANK_PRIMARY: ["발매수량", "객석률", "좌석수"],
  RANK_TIEBREAK: ["발매수량", "객석률", "좌석수"],
  WEIGHT_BASIS: ["발매수량", "객석률", "좌석수"],
  MIN_QTY_POLICY: ["큰값", "극장우선", "규칙우선"],
  REMAINDER_POLICY: ["1위가산", "미배분"],
  DEFAULT_EVENT_TYPE: ["전사대상", "단독개봉"],
  COS_무료티켓여부: ["YES", "NO"],
  COS_공휴일구매인정: ["인정", "불인정"],
  ALLOC_MODE: ["규칙계산", FIXED],
  PREAGREED_FIRST: ["Y", "N"],
  FIXED_QTY_MISMATCH: ["경고만", "비례조정"],
  FIXED_QTY_MISSING: ["제외", "최소수량"],
  CANDIDATE_SOURCE: ["실적", "운영계획", "운영계획+실적"],
  PLAN_SITE_FLAG: ["본사", "사이트"],
  RANK_FALLBACK: ["운영계획비중", "없음"],
  SALES_FORMAT_SCOPE: ["전체", "건포맷"],
  FORMAT_GROUPS: ["따로", "합침"],
};
const MULTI: Record<string, string[]> = {
  ELIGIBLE_EVENT_OP: ["O", "△", "X"],
  COS_구매인정요일: ["일", "월", "화", "수", "목", "금", "토"],
};
const NUM = new Set(["SITE_COUNT_DIVISOR", "ALLOC_UNIT", "SIMILAR_GENRE_TOPN", "COS_동일회차지급제한", "COS_발권티켓수_최소", "COS_발권티켓수_최대"]);
const isNum = (k: string) => NUM.has(k) || (k.startsWith("MIN_QTY_") && k !== "MIN_QTY_POLICY");
const REQ_FIELDS = [...new Set(["MovieTitle", "EventType", ...ALL_FIELDS.filter((f) => !f.locked).map((f) => f.key)])];

// 설명 끝의 "(a/b/c)" 를 선택지로 사용 — 새 규칙도 코드 수정 없이 드롭다운 지원
const optionsOf = (r: RuleRow) => OPTIONS[r.key] ?? r.desc.match(/\(([^()]+\/[^()]+)\)\s*$/)?.[1].split("/").map((s) => s.trim());
const reqLabel = (key: string) => {
  const m = key.match(/^REQUIRED_(.+?)(?:_(.+))?$/);
  return m ? `${m[1] === "배분요청" ? "정보 입력 승인" : "배분안 승인 (COS 등록)"}${m[2] ? ` · ${m[2]}` : ""}` : key;
};
const labelFor = (r: RuleRow) =>
  LABEL[r.key] ??
  (r.key.startsWith("COS_") ? r.key.replace(/^COS_/, "").replace(/_/g, " ") : r.key.startsWith("REQUIRED_") ? reqLabel(r.key) : r.desc.replace(/\s*\([^()]*\)\s*$/, "") || r.key);

function validate(r: RuleRow, v: string): string | null {
  if (isNum(r.key)) {
    const n = Number(v);
    if (!v.trim() || !Number.isFinite(n) || n <= 0) return "0보다 큰 숫자를 입력하세요";
  }
  if (r.key === "SALES_TEAM_PRIORITY" && splitKeys(v).some((x) => !/^[^:]+:\d+$/.test(x))) return "팀 이름과 개수를 모두 입력하세요";
  if (r.key.startsWith("REQUIRED_") && !splitKeys(v).length) return "필수 항목을 하나 이상 선택하세요";
  if (r.key === "ALLOC_MODE" && !OPTIONS.ALLOC_MODE.includes(v)) return "규칙계산 또는 고정수량을 고르세요";
  if (isQKey(r.key) && !Q_OPTIONS[r.key].includes(v.trim())) return `${Q_OPTIONS[r.key].join(" 또는 ")} 중에서 고르세요`;
  if (r.key === Q_ASK_KEY && v.trim() !== Q_ASK_NONE && (!splitKeys(v).length || splitKeys(v).some((k) => !isQKey(k)))) return "물어볼 항목을 고르거나 '묻지 말고 규칙대로'를 켜세요";
  return null;
}
const normalize = (r: RuleRow, v: string) => (r.key === "SALES_TEAM_PRIORITY" ? splitKeys(v).join(",") : r.key === "SITE_NAME_STRIP" ? v : v.trim());

// ── 편집 상태 공유 (수정 중인 값을 미리보기에 바로 반영) ──────────────────────────
type Save = (r: RuleRow, value: string) => Promise<boolean>;
interface Ctx {
  save: Save; setDraft: (key: string, v: string | null) => void; sim?: SimResult;
  // ro: 읽기 전용(다른 부서 규칙 대신 보기) · offOf: 지금 배분 방식에서 안 쓰는 규칙이면 안내 문구 · pvOff: 미리보기 계산 안 함
  ro: boolean; offOf: (r: RuleRow) => string | null; pvOff: boolean;
}
const RuleCtx = createContext<Ctx>({ save: async () => false, setDraft: () => {}, ro: false, offOf: () => null, pvOff: false });

function useEdit(r: RuleRow) {
  const { save, setDraft: share, ro } = useContext(RuleCtx);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => share(r.key, draft), [draft, r.key, share]);
  useEffect(() => () => share(r.key, null), [r.key, share]);
  const err = draft == null ? null : validate(r, draft);
  const dirty = draft != null && normalize(r, draft) !== r.value;
  const commit = async () => {
    if (draft == null || err || !dirty) return setDraft(null);
    setBusy(true);
    const ok = await save(r, normalize(r, draft));
    setBusy(false);
    if (ok) setDraft(null);
  };
  return { draft, setDraft, busy, err, dirty, commit, start: () => { if (!ro) setDraft(r.value); }, cancel: () => setDraft(null) };
}
type Edit = ReturnType<typeof useEdit>;

function Actions({ e }: { e: Edit }) {
  const { pvOff } = useContext(RuleCtx);
  return (
    <div className="r-act">
      {e.err ? <em>{e.err}</em> : e.dirty && <em className="ok">{pvOff ? "고정 수량 방식이라 미리보기 계산 없음" : "오른쪽 미리보기에 반영됨"}</em>}
      <button type="button" className="btn s" onClick={e.cancel} disabled={e.busy}>취소</button>
      <button type="button" className="btn s p" onClick={e.commit} disabled={e.busy || !!e.err || !e.dirty}>{e.busy ? "저장 중…" : "저장"}</button>
    </div>
  );
}

// ── 값 편집기 ─────────────────────────────────────────────────────────────
function Chips({ all, value, onChange, label = (x) => x }: { all: string[]; value: string; onChange: (v: string) => void; label?: (k: string) => string }) {
  const sel = splitKeys(value);
  const toggle = (k: string) => {
    const next = sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k];
    onChange(all.filter((x) => next.includes(x)).concat(next.filter((x) => !all.includes(x))).join(","));
  };
  return (
    <div className="rc pick">
      {all.map((k) => <button type="button" key={k} className={sel.includes(k) ? "on" : ""} onClick={() => toggle(k)}>{label(k)}</button>)}
    </div>
  );
}

function TeamEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const rows = splitKeys(value).map((x) => x.split(":"));
  const set = (next: string[][]) => onChange(next.map(([t, c]) => `${t.trim()}:${c ?? ""}`).join(","));
  return (
    <div className="team-ed">
      {rows.map(([t, c], i) => (
        <div key={i}>
          <b>{i + 1}</b>
          <input value={t} placeholder="영업팀" onChange={(e) => set(rows.map((r, j) => (j === i ? [e.target.value.replace(/[,:]/g, ""), r[1]] : r)))} />
          <input className="n" type="number" min={0} value={c} onChange={(e) => set(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
          <span>곳</span>
          <button type="button" title="위로" disabled={!i} onClick={() => set(rows.map((r, j) => (j === i - 1 ? rows[i] : j === i ? rows[i - 1] : r)))}>↑</button>
          <button type="button" title="삭제" onClick={() => set(rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <button type="button" className="add" onClick={() => onChange(value ? `${value},새 팀:1` : "새 팀:1")}>+ 팀 추가</button>
    </div>
  );
}

const showTok = (t: string) => `'${t.replace(/ /g, "␣")}'`;

function Editor({ r, value, onChange }: { r: RuleRow; value: string; onChange: (v: string) => void }) {
  if (r.key.startsWith("REQUIRED_")) return <Chips all={REQ_FIELDS} value={value} onChange={onChange} label={labelOf} />;
  if (MULTI[r.key]) return <Chips all={MULTI[r.key]} value={value} onChange={onChange} />;
  if (r.key === "SALES_TEAM_PRIORITY") return <TeamEditor value={value} onChange={onChange} />;
  const opts = optionsOf(r);
  if (opts) {
    return (
      <div className="seg">
        {[...new Set([...opts, value].filter(Boolean))].map((o) => <button type="button" key={o} className={o === value ? "on" : ""} onClick={() => onChange(o)}>{o}</button>)}
      </div>
    );
  }
  return (
    <>
      <input className="rin" autoFocus type={isNum(r.key) ? "number" : "text"} step="any" value={value} onChange={(e) => onChange(e.target.value)} />
      {r.key === "SITE_NAME_STRIP" && <div className="rhint">쉼표로 구분 · 공백도 글자로 취급 · 지금: {value.split(",").filter(Boolean).map(showTok).join(" ")}</div>}
    </>
  );
}

function Show({ r }: { r: RuleRow }) {
  if (r.key.startsWith("REQUIRED_")) return <div className="rc">{splitKeys(r.value).map((k) => <span key={k}>{labelOf(k)}</span>)}</div>;
  if (r.key === "SITE_NAME_STRIP") return <div className="rc">{r.value.split(",").filter(Boolean).map((k, i) => <span key={i}>{showTok(k)}</span>)}</div>;
  if (MULTI[r.key] || r.key === "SIMILAR_ORDER" || r.key.startsWith("QTY_FIELDS_")) {
    return <div className="rc">{splitKeys(r.value).map((k, i) => <span key={k}>{r.key === "SIMILAR_ORDER" ? `${i + 1}. ` : ""}{k}</span>)}</div>;
  }
  return <b className="rv">{r.value || "—"}</b>;
}

const OffTag = ({ t }: { t?: string | null }) => (t ? <span className="rd-offtag">{t}</span> : null);

// 묶음 안 규칙이 모두 지금 방식에서 안 쓰이면 묶음째 흐리게, 일부만이면 그 줄만 흐리게
function useOff(rows: RuleRow[]) {
  const { offOf } = useContext(RuleCtx);
  const labels = rows.map(offOf);
  const all = rows.length > 0 && labels.every(Boolean) ? labels[0] : null;
  return { all, row: (i: number) => (all ? null : labels[i]) };
}

function Row({ r, off }: { r: RuleRow; off?: string | null }) {
  const e = useEdit(r);
  const { sim, ro } = useContext(RuleCtx);
  const editing = e.draft != null;
  const help = HELP[r.key]?.({ v: e.draft ?? r.value, sim }) ?? (LABEL[r.key] || r.key.startsWith("REQUIRED_") ? "" : r.desc);
  return (
    <div className={`rrow ${editing ? "editing" : ro ? "" : "can"}${off ? " rd-off" : ""}`} onClick={() => !editing && e.start()}>
      <div className="rl">
        <div className="rn">{labelFor(r)}<OffTag t={off} /></div>
        {help && <div className="rh">{help}</div>}
        <div className="rk">{r.key}</div>
      </div>
      <div className="rvv">
        {editing ? (
          <div onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => { if (ev.key === "Enter" && (ev.target as HTMLElement).tagName === "INPUT") e.commit(); if (ev.key === "Escape") { ev.stopPropagation(); e.cancel(); } }}>
            <Editor r={r} value={e.draft!} onChange={e.setDraft} />
            <Actions e={e} />
          </div>
        ) : (
          <div className="rshow"><Show r={r} />{!ro && <span className="pen">수정</span>}</div>
        )}
      </div>
    </div>
  );
}

function SiteCount({ r }: { r: RuleRow }) {
  const e = useEdit(r);
  const { sim, ro } = useContext(RuleCtx);
  const v = e.draft ?? r.value;
  const k = Number(v) > 0 ? Number(v) : NaN;
  return (
    <div className="special">
      <div className="formula">
        <span>극장 수 = √총수량 ÷</span>
        {e.draft != null ? (
          <input type="number" step="0.1" min={0.1} autoFocus value={e.draft} onChange={(ev) => e.setDraft(ev.target.value)}
            onKeyDown={(ev) => { if (ev.key === "Enter") e.commit(); if (ev.key === "Escape") { ev.stopPropagation(); e.cancel(); } }} />
        ) : (
          <button type="button" className={`fval${ro ? "" : " can"}`} onClick={e.start} disabled={ro}>{r.value}</button>
        )}
        <small>소수점 버림</small>
      </div>
      <div className="rh" style={{ margin: "8px 2px 0" }}>나눔값을 키우면 극장 수가 줄고(극장당 수량↑), 줄이면 극장 수가 늘어납니다 <span className="rk" style={{ display: "inline", marginLeft: 6 }}>{r.key}</span></div>
      {sim && <div className="rh" style={{ margin: "6px 2px 0" }}>미리보기 이벤트 기준: √총수량 ÷ {Number.isFinite(k) ? k : "?"} = {sim.nRaw.toFixed(2)} → <b>{sim.n}곳</b></div>}
      {e.draft != null && <Actions e={e} />}
      <div className="calc">
        {[1000, 1500, 2500, 3500, 5000].map((q) => (
          <div key={q}><small>총 {q.toLocaleString()}개</small><b>{Number.isNaN(k) ? "—" : Math.floor(Math.sqrt(q) / k)}</b><small>곳</small></div>
        ))}
      </div>
    </div>
  );
}

function TeamPriority({ r }: { r: RuleRow }) {
  const e = useEdit(r);
  const { sim, ro } = useContext(RuleCtx);
  const teams = splitKeys(r.value).map((x) => x.split(":"));
  const picked = (team: string) => sim?.sites.filter((s) => s.teamPick && s.team === team).map((s) => s.name) ?? [];
  return (
    <div className="special">
      <div className="sp-h">
        {labelFor(r)}<span className="rk">{r.key}</span>
        {e.draft == null && !ro && <button type="button" className="btn s" style={{ marginLeft: "auto" }} onClick={e.start}>수정</button>}
      </div>
      <div className="rh" style={{ marginBottom: 10 }}>각 팀에서 실적 상위 극장을 이 수만큼 먼저 뽑고, 남은 자리는 전체 순위대로 채웁니다</div>
      {e.draft != null ? (
        <>
          <TeamEditor value={e.draft} onChange={e.setDraft} />
          <Actions e={e} />
        </>
      ) : (
        <div className="prio">
          {teams.map(([team, cap], i) => (
            <div key={team}>
              <b>{i + 1}</b>{team}<span className="cap">{cap}곳</span>
              {sim && <em>{picked(team).join(", ") || "해당 극장 없음"}</em>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Step({ no, title, desc, rows }: { no: number; title: string; desc: string; rows: RuleRow[] }) {
  const off = useOff(rows);
  return (
    <section className={`rstep${off.all ? " rd-off" : ""}`}>
      <div className="rs-h"><i>{no}</i><div><h4>{title}<OffTag t={off.all} /></h4><p>{desc}</p></div></div>
      {rows.map((r, i) =>
        r.key === "SITE_COUNT_DIVISOR" ? <SiteCount key={r.key} r={r} /> : r.key === "SALES_TEAM_PRIORITY" ? <TeamPriority key={r.key} r={r} /> : <Row key={r.key} r={r} off={off.row(i)} />,
      )}
    </section>
  );
}

// ── 질문 카드 ─────────────────────────────────────────────────────────────
const NO_ASK: RuleRow = { key: Q_ASK_KEY, value: "", group: Q_GROUP, desc: "" };
const plainDesc = (r: RuleRow) => r.desc.replace(/\s*\([^()]*\/[^()]*\)\s*$/, "");

function QRow({ r, off, ask }: { r: RuleRow & { key: QKey }; off?: string | null; ask: { on: boolean; set: (on: boolean) => void } | null }) {
  const e = useEdit(r);
  const { ro } = useContext(RuleCtx);
  const v = e.draft ?? r.value;
  const pick = (o: string) => { if (!ro) e.setDraft(o === r.value ? null : o); };
  return (
    <div className={`rrow qrow${e.draft != null ? " editing" : ""}${off ? " rd-off" : ""}`}>
      <div className="rl">
        <div className="rn">{labelFor(r)}<OffTag t={off} /></div>
        {plainDesc(r) && <div className="rh">{plainDesc(r)}</div>}
        <div className="rk">{r.key}</div>
      </div>
      <div className="rvv">
        <div className="seg">
          {[...new Set([...Q_OPTIONS[r.key], r.value].filter(Boolean))].map((o) => (
            <button type="button" key={o} className={o === v ? "on" : ""} disabled={ro} onClick={() => pick(o)}>{o}</button>
          ))}
        </div>
        {Q_HINT[r.key][v] && <div className="rhint">{Q_HINT[r.key][v]}</div>}
        {ask && (
          <label className="q-chk">
            <input type="checkbox" checked={ask.on} disabled={ro} onChange={(x) => ask.set(x.target.checked)} /> 애매하면 묻기
          </label>
        )}
        {e.draft != null && <Actions e={e} />}
      </div>
    </div>
  );
}

// 항목마다 기본 선택 + 애매하면 배분안 검수 화면에서 카드로 물을지 (Q_ASK)
function QSection({ rows, askRow }: { rows: (RuleRow & { key: QKey })[]; askRow: RuleRow | null }) {
  const a = useEdit(askRow ?? NO_ASK);
  const { ro } = useContext(RuleCtx);
  const off = useOff(askRow ? [...rows, askRow] : rows);
  const askV = a.draft ?? askRow?.value ?? "";
  const keys = askOf(askV);
  const setAsk = (v: string) => { if (!ro && askRow) a.setDraft(v === askRow.value ? null : v); };
  const none = !keys.length;
  return (
    <section className={`box rules${off.all ? " rd-off" : ""}`}>
      <h4>질문 카드 <span className="tag t-gray">{rows.length}개</span><OffTag t={off.all} /></h4>
      <p className="desc">배분안은 늘 아래 값으로 먼저 만들어요. 영화에 따라 결과가 갈리는 항목은 배분안 검수 화면에서 카드로 물어보고, 고르면 미리 본 결과로 바꿔요.</p>
      {rows.map((r, i) => (
        <QRow key={r.key} r={r} off={off.row(i)}
          ask={askRow ? { on: keys.includes(r.key), set: (on) => setAsk(askText(on ? [...keys, r.key] : keys.filter((k) => k !== r.key))) } : null} />
      ))}
      {askRow && (
        <div className={`rrow qrow${a.draft != null ? " editing" : ""}${off.row(rows.length) ? " rd-off" : ""}`}>
          <div className="rl">
            <div className="rn">묻지 말고 규칙대로<OffTag t={off.row(rows.length)} /></div>
            <div className="rh">{none ? "카드 없이 위 값대로만 배분해요" : `애매하면 카드로 물어봐요 · ${keys.map((k) => Q_LABEL[k]).join(", ")}`}</div>
            <div className="rk">{askRow.key}</div>
          </div>
          <div className="rvv">
            <label className={`q-sw${none ? " on" : ""}`}>
              <input type="checkbox" checked={none} disabled={ro} onChange={(x) => setAsk(x.target.checked ? Q_ASK_NONE : askText(Q_KEYS))} />
              <i />{none ? "켜짐" : "꺼짐"}
            </label>
            {a.draft != null && <Actions e={a} />}
          </div>
        </div>
      )}
    </section>
  );
}

// ── 미리보기 ────────────────────────────────────────────────────────────
const fmt = (n: number) => n.toLocaleString();
const TY_SHORT: Record<string, string> = { 전사대상: "전사", 단독개봉: "단독", 얼터: "얼터" };

function EvPick({ events, evId, setEvId }: { events: PrizeEvent[]; evId: number | null; setEvId: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  const cur = events.find((e) => e.id === evId);
  const line = (e: PrizeEvent) => (
    <>
      <span className={`evty ${TY_SHORT[e.type]}`}>{TY_SHORT[e.type]}</span>
      <span className="evt"><b>{e.fields.MovieTitle || e.title}</b><small>{e.prize}</small></span>
    </>
  );
  return (
    <div className="evpick" ref={ref}>
      <button type="button" className={`evbtn ${open ? "on" : ""}`} onClick={() => setOpen(!open)} disabled={!events.length}>
        {cur ? line(cur) : <span className="evt"><small>배분 대상 이벤트 없음</small></span>}
        <i>▾</i>
      </button>
      {open && (
        <div className="evlist">
          {events.map((e) => (
            <div key={e.id} className={`evit ${e.id === evId ? "sel" : ""}`} onClick={() => { setEvId(e.id); setOpen(false); }}>
              {line(e)}
              <span className="evm">{e.start || "—"}<br />{e.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Drafts({ drafts }: { drafts: [string, string][] }) {
  if (!drafts.length) return null;
  return (
    <div className="pv-draft">
      <b>저장 전 값 반영 중</b>
      {drafts.map(([k, v]) => <span key={k}>{LABEL[k] ?? k} → {v || "(빈 값)"}</span>)}
    </div>
  );
}

// 차주 운영계획 (rows null = 파일 없음). 미리보기는 신작이면 이걸로 극장을 고름
type PlanInfo = { name: string; rows: PlanRow[] | null; err?: string };
const planText = (p: PlanInfo | null) =>
  !p ? " · 운영계획 불러오는 중…" : p.err ? <> · <span className="err">운영계획을 읽지 못함 · {p.err}</span></> : p.rows ? <> · 운영계획 <b>{p.name}</b></> : " · 운영계획 없음";

function Preview({ fixed, events, sales, salesErr, plan, base, draft, drafts, qty, setQty, evId, setEvId }: {
  fixed: boolean; events: PrizeEvent[]; sales: SalesFile | null; salesErr: string; plan: PlanInfo | null; base: SimOutcome | null; draft: SimOutcome | null;
  drafts: [string, string][]; qty: number; setQty: (n: number) => void; evId: number | null; setEvId: (id: number) => void;
}) {
  if (fixed) {
    return (
      <aside className="rprev">
        <div className="pv-h">
          <div>
            <h4>미리보기</h4>
            <p>배분 방식: 고정 수량</p>
          </div>
        </div>
        <Drafts drafts={drafts} />
        <div className="rd-pvnote">고정 수량 방식은 미리보기 계산이 없습니다. 배분 때 IMC 고정 수량 표의 극장·수량을 그대로 쓰고, 메일 수량이 표 합계와 다르면 표 비율로 맞춥니다. 이번 주 미상영 극장도 지급하고 경고를 남깁니다.</div>
      </aside>
    );
  }
  const cur = draft ?? base;
  const b = base?.ok ? base : null;
  const prevQty = new Map(b?.sites.map((s) => [s.name, s.qty]) ?? []);
  const removed = draft?.ok && b ? b.sites.filter((s) => !draft.sites.some((x) => x.name === s.name)) : [];
  return (
    <aside className="rprev">
      <div className="pv-h">
        <div>
          <h4>미리보기</h4>
          <p>지금 규칙으로 배분하면 이렇게 나옵니다 · 저장 전 값도 바로 반영</p>
        </div>
      </div>
      <div className="pv-in">
        <div className="pvl">
          <span>이벤트</span>
          <EvPick events={events} evId={evId} setEvId={setEvId} />
        </div>
        <label className="q">
          <span>총수량</span>
          <input type="number" min={1} step={100} value={qty || ""} onChange={(e) => setQty(Number(e.target.value))} />
        </label>
      </div>
      <div className="pv-src">{sales ? <>예매실적 <b>{sales.name}</b> · {sales.modified}{sales.warning && <> · <span className="tag t-amb">{sales.warning}</span></>}</> : salesErr ? <span className="err">예매실적을 읽지 못함 · {salesErr}</span> : "예매실적 불러오는 중…"}{planText(plan)}</div>

      <Drafts drafts={drafts} />

      {!cur ? null : !cur.ok ? (
        <div className="pv-err">{cur.error}</div>
      ) : (
        <>
          <div className="pv-mode">
            {!cur.planFound ? <span className="tag t-red">배분 멈춤</span> : cur.mode === "운영계획" ? <span className="tag t-amb">운영계획 기준(신작)</span> : <span className="tag t-gray">실적 기준</span>}
            {!cur.planFound ? (plan?.rows ? "운영계획에 이 영화가 없어 배분 멈춤 (경품은 다음 주 상영 극장에만 보냄)" : plan ? "다음 주 운영계획 파일이 없어 배분 멈춤" : null)
              : cur.mode === "운영계획" ? `차주 운영계획에서 ${cur.planSites}곳을 후보로 봄` : `차주 상영 극장 ${cur.planSites}곳 중 실적 순으로 고름`}
          </div>
          <div className="funnel">
            <div><small>전체 극장</small><b>{fmt(cur.totalTheaters)}</b></div>
            <div><small>① 경품운영</small><b>{fmt(cur.eligible)}</b></div>
            <div><small>① 후보</small><b>{fmt(cur.pool.length)}</b></div>
            <div className="hi"><small>② 선정</small><b>{cur.n}{b && draft?.ok && b.n !== cur.n && <em>{b.n} →</em>}</b></div>
            <div className="hi"><small>④ 배분 합계</small><b>{fmt(cur.total)}</b></div>
          </div>
          <div className="pv-f">② √{fmt(qty)} ÷ 나눔값 = {cur.nRaw.toFixed(1)} → <b>{cur.n}곳</b></div>
          {cur.warnings.length > 0 && <ul className="pv-warn">{cur.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          <div className="pv-tbl">
            <table>
              <thead><tr><th>순위</th><th>극장</th><th>영업팀</th><th className="r">{cur.weightKey === "Tickets" ? "발매" : cur.weightKey}</th><th className="r">최소</th><th className="r">배분</th><th>선정 이유</th></tr></thead>
              <tbody>
                {cur.sites.map((s) => {
                  const before = prevQty.get(s.name);
                  const d = draft?.ok ? (before == null ? "new" : s.qty - before) : 0;
                  return (
                    <tr key={s.name} className={d === "new" ? "add" : ""}>
                      <td>{s.rank}</td>
                      <td className="nm">{s.name}</td>
                      <td>{s.team}</td>
                      <td className="r">{fmt(s.metrics[cur.weightKey] ?? 0)}</td>
                      <td className="r mute">{s.minQty}</td>
                      <td className="r q">{fmt(s.qty)}{d === "new" ? <em className="up">추가</em> : d ? <em className={d > 0 ? "up" : "dn"}>{d > 0 ? "+" : ""}{d}</em> : null}</td>
                      <td className="why">{s.teamPick ? <span className="tp">{s.team} 몫</span> : "순위대로"}</td>
                    </tr>
                  );
                })}
                {removed.map((s) => (
                  <tr key={`x${s.name}`} className="rm"><td>{s.rank}</td><td className="nm">{s.name}</td><td>{s.team}</td><td className="r">—</td><td className="r">—</td><td className="r q"><em className="dn">제외</em></td><td className="why">이번 수정으로 빠짐</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </aside>
  );
}

// ── 화면 ───────────────────────────────────────────────────────────────
function Box({ title, desc, rows }: { title: string; desc?: string; rows: RuleRow[] }) {
  const off = useOff(rows);
  return (
    <section className={`box rules${off.all ? " rd-off" : ""}`}>
      <h4>{title} <span className="tag t-gray">{rows.length}개</span><OffTag t={off.all} /></h4>
      {desc && <p className="desc">{desc}</p>}
      {rows.map((r, i) => <Row key={r.key} r={r} off={off.row(i)} />)}
    </section>
  );
}

function Advanced({ rows }: { rows: RuleRow[] }) {
  const off = useOff(rows);
  if (!rows.length) return null;
  return (
    <details className={`box rules adv-r${off.all ? " rd-off" : ""}`}>
      <summary><h4>고급 설정 <span className="tag t-gray">{rows.length}개</span><OffTag t={off.all} /></h4><span className="desc">데이터 연결용 값 · 보통은 바꿀 일 없음</span></summary>
      {rows.map((r, i) => <Row key={r.key} r={r} off={off.row(i)} />)}
    </details>
  );
}

export function Rules({ dept, rules, history, onSave, live, events, theaters }: {
  dept: Dept; rules: RuleRow[]; history: LogEntry[]; onSave: Save; live: boolean; events: PrizeEvent[]; theaters: Theater[];
}) {
  // 내 부서 규칙만. Department 없는 행(부서 분리 전)은 콘텐츠운영 규칙으로 봄
  const own = useMemo(() => rules.filter((r) => deptOf(r) === dept), [rules, dept]);
  // 분리 작업 전이라 내 부서 규칙이 없으면 콘텐츠운영 규칙을 읽기 전용으로 보여 줌
  const ro = !own.length && dept !== "콘텐츠운영";
  const shown = useMemo(() => (ro ? rules.filter((r) => deptOf(r) === "콘텐츠운영") : own), [ro, rules, own]);
  const hist = useMemo(() => history.filter((l) => !l.dept || l.dept === dept), [history, dept]);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const setDraft = useMemo(() => (key: string, v: string | null) =>
    setDrafts((d) => {
      if (v == null) { if (!(key in d)) return d; const { [key]: _, ...rest } = d; return rest; }
      return d[key] === v ? d : { ...d, [key]: v };
    }), []);

  const [sales, setSales] = useState<SalesFile | null>(null);
  const [salesErr, setSalesErr] = useState("");
  useEffect(() => {
    if (!live) { setSales({ name: "예매실적_W39.csv", modified: "10/01 09:12", rows: parseCsv(sampleCsv) }); return; }
    loadLatestSales().then(setSales, (e) => setSalesErr((e as Error).message));
  }, [live]);
  // 다음 주 운영계획 (신작은 이걸로 극장을 고름). 목업은 운영계획 없음
  const [plan, setPlan] = useState<PlanInfo | null>(() => (live ? null : { name: "", rows: null }));
  useEffect(() => {
    if (!live) return;
    let alive = true;
    loadUploads().then(latestPlanCsv).then(
      (p) => { if (alive) setPlan(p ? { name: p.name, rows: p.rows } : { name: "", rows: null }); },
      (e) => { if (alive) setPlan({ name: "", rows: null, err: (e as Error)?.message ?? String(e) }); },
    );
    return () => { alive = false; };
  }, [live]);

  const evs = useMemo(() => events.filter((e) => (e.type === "전사대상" || e.type === "단독개봉") && (e.fields.MovieTitle || e.title)), [events]);
  const [evId, setEvId] = useState<number | null>(null);
  const ev = evs.find((e) => e.id === evId) ?? evs.find((e) => sales?.rows.some((s) => movieKey(s.Movie) === movieKey(e.fields.MovieTitle || e.title))) ?? evs[0];
  const [qtyOver, setQtyOver] = useState<Record<number, number>>({});
  const qty = ev ? qtyOver[ev.id] ?? ev.qty ?? (Number(ev.fields.Quantity) || 1000) : 0;

  const byKey = useMemo(() => new Map(shown.map((r) => [r.key, r])), [shown]);
  const values = useMemo(() => Object.fromEntries(shown.map((r) => [r.key, r.value])), [shown]);
  const validDrafts = useMemo(() => Object.entries(drafts).filter(([k, v]) => {
    const r = byKey.get(k);
    return r && !validate(r, v) && normalize(r, v) !== r.value;
  }).map(([k, v]) => [k, normalize(byKey.get(k)!, v)] as [string, string]), [drafts, byKey]);

  // 저장된 배분 방식(왼쪽 흐리게 표시) · 저장 전 값까지 본 배분 방식(미리보기)
  const fixed = byKey.get("ALLOC_MODE")?.value === FIXED;
  const pvFixed = (validDrafts.find(([k]) => k === "ALLOC_MODE")?.[1] ?? byKey.get("ALLOC_MODE")?.value) === FIXED;

  const input = ev && sales ? { movie: ev.fields.MovieTitle || ev.title, type: ev.type, qty, format: ev.format, today: ymd(new Date()) } : null;
  const planRows = plan?.rows ?? null;
  const base = useMemo(() => (input && !pvFixed ? simulate(input, theaters, sales!.rows, values, planRows) : null), [input?.movie, input?.type, input?.format, qty, theaters, sales, values, pvFixed, planRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const draft = useMemo(() => (input && !pvFixed && validDrafts.length ? simulate(input, theaters, sales!.rows, { ...values, ...Object.fromEntries(validDrafts) }, planRows) : null), [base, validDrafts, pvFixed]); // eslint-disable-line react-hooks/exhaustive-deps
  const sim = (draft ?? base)?.ok ? ((draft ?? base) as SimResult) : undefined;

  const offOf = (r: RuleRow) =>
    RETIRED_RULES.has(r.key) ? "쓰지 않음 (유사작 PoC 제외)"
    : MODE_KEYS.includes(r.key) ? null
    : fixed ? (FIXED_UNUSED.has(r.group) ? "고정 수량 방식에서는 쓰지 않음" : null)
    : r.group === FIXED ? "규칙 계산 방식에서는 쓰지 않음" : null;
  const modeRows = MODE_KEYS.map((k) => byKey.get(k)).filter((r): r is RuleRow => !!r);
  const fixedRows = shown.filter((r) => r.group === FIXED && !MODE_KEYS.includes(r.key));
  const used = new Set([...STEPS.flatMap((s) => s.keys), ...MODE_KEYS, ...fixedRows.map((r) => r.key), ...Q_KEYS, Q_ASK_KEY]);
  const qRows = Q_KEYS.map((k) => byKey.get(k)).filter((r): r is RuleRow & { key: QKey } => !!r);
  const askRow = byKey.get(Q_ASK_KEY) ?? null;
  const advanced = shown.filter((r) => ALLOC_GROUPS.has(r.group) && !used.has(r.key));
  const otherGroups = [...new Set(shown.filter((r) => !used.has(r.key)).map((r) => r.group))].filter((g) => !ALLOC_GROUPS.has(g));

  return (
    <RuleCtx.Provider value={{ save: ro ? async () => false : onSave, setDraft, sim, ro, offOf, pvOff: pvFixed }}>
      <main className="view on rules-v">
        <div className="eyebrow">배분 · 등록 기준</div>
        <h1 className="ph1">{`규칙 설정 · ${dept}`}</h1>
        {ro ? (
          <div className="rd-banner">{`${dept} 규칙이 아직 없습니다. 지금은 콘텐츠운영 규칙을 보여 줍니다(수정 불가). 부서 분리 작업 후 ${dept} 규칙을 따로 고칠 수 있습니다.`}</div>
        ) : (
          <>
            <p className="psub" style={{ marginBottom: 4 }}>값을 눌러 바꾸면 오른쪽 미리보기에만 반영되고, 저장 전까지는 아무것도 바뀌지 않습니다</p>
            <p className="psub">{`저장하면 SharePoint 배분 규칙 목록(AllocationRules)의 ${dept} 규칙에만 바로 반영되고 아래 변경 이력에 남습니다 · 다음 배분부터 적용되며, 이미 배분된 이벤트는 그대로입니다`}</p>
          </>
        )}
        <div className="rgrid" key={`${dept}${ro ? ":ro" : ""}`}>
          <div className="rmain">
            <div className="rsec">배분 규칙 <small>위에서 아래 순서로 적용</small></div>
            {fixed && <div className="rd-note"><b>고정 수량 방식:</b> {"극장별 고정 수량(기준정보 > IMC 고정 수량)을 그대로 씁니다. 메일 수량이 표 합계와 다르면 표 비율로 맞춥니다. 아래 사이트 선정·수량 배분 단계는 쓰지 않습니다."}</div>}
            {modeRows.length > 0 && <Box title="배분 방식" desc="규칙으로 계산할지, 극장별 고정 수량을 그대로 쓸지 정합니다" rows={modeRows} />}
            {fixedRows.length > 0 && <Box title="고정 수량" desc="기준정보 > IMC 고정 수량 표를 쓸 때의 처리 방법" rows={fixedRows} />}
            {STEPS.map((s, i) => {
              const rows = s.keys.map((k) => byKey.get(k)).filter((r): r is RuleRow => !!r);
              return rows.length ? <Step key={s.title} no={i + 1} title={s.title} desc={s.desc} rows={rows} /> : null;
            })}
            {qRows.length > 0 && <QSection rows={qRows} askRow={askRow} />}
            {otherGroups.map((g) => {
              const rows = shown.filter((r) => r.group === g && !used.has(r.key));
              return <Box key={g} title={BOX[g]?.[0] ?? g} desc={BOX[g]?.[1]} rows={rows} />;
            })}
            <Advanced rows={advanced} />
            <section className="box rules">
              <h4>변경 이력 <span className="tag t-gray">{hist.length}건</span></h4>
              {hist.length ? (
                <ul className="rlog">{hist.slice(0, 12).map((h, i) => <li key={i}><span>{h.text}</span><small>{h.meta}{!h.dept && <span className="rd-pre">부서 분리 전</span>}</small></li>)}</ul>
              ) : (
                <p className="desc" style={{ margin: 0 }}>아직 변경 이력이 없습니다</p>
              )}
            </section>
          </div>
          <Preview fixed={pvFixed} events={evs} sales={sales} salesErr={salesErr} plan={plan} base={base} draft={draft} drafts={validDrafts} qty={qty}
            setQty={(n) => ev && setQtyOver((o) => ({ ...o, [ev.id]: n }))} evId={ev?.id ?? null} setEvId={setEvId} />
        </div>
      </main>
    </RuleCtx.Provider>
  );
}
