import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { LogEntry, RuleRow, Theater } from "../types";
import { splitKeys } from "../data/fields";
import { localDate, theaterDiff } from "../data/sp";
import { demoUploads, loadUploads, type UploadRec } from "../data/master";
import { remindConfig } from "../lib/upload/config";
import { planNeed, planWeekLabel } from "../lib/freshness";
import { Pick } from "../ui/Pick";
import { MasterUpload } from "./MasterUpload";
import { MasterList } from "./MasterLists";

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
const num = (v: number | null) => (v == null ? "—" : v.toLocaleString());
const range = (a: number | null, b: number | null) => (a == null && b == null ? "—" : `${num(a)} / ${num(b)}`);
const CAPA_ORDER = ["XL", "L", "M", "S"];
const OPS = ["O", "△", "X"];
const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;

/** 업로드 알림 시각(기본 금 15:00)이 지났는데 그 대상 주차 운영계획이 없으면 상단 안내 (카드·현황판과 같은 planNeed 규칙) */
function PlanRemindBanner({ uploads, rules, onGo }: { uploads: UploadRec[]; rules: Record<string, string>; onGo?: () => void }) {
  const remind = useMemo(() => remindConfig(rules), [rules]);
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const n = planNeed(uploads, localDate(now), hhmm, remind.day, remind.time);
  if (!n.overdue) return null;
  return (
    <div className="mu-msg amb mu-remind" role="status">
      <b>운영계획 업로드 필요</b>
      <span>{planWeekLabel(n)} 운영계획이 아직 없습니다. 업로드 알림({remind.label}) 시각 {md(n.due)} {remind.time} 이 지났습니다.</span>
      {onGo && <a className="lnk" onClick={onGo}>기준정보 업로드로 가기</a>}
    </div>
  );
}

type NumKey = "seats" | "min" | "max" | "minEx" | "maxEx";

const Fabrikam_NO = /^[0-9A-Z]{4}$/;

function validate(t: Theater) {
  const c = t.fabrikamNo.trim();
  if (c && !Fabrikam_NO.test(c)) return "COS 극장번호는 영문 대문자·숫자 4자리 (예: 0013, P001)";
  for (const k of ["seats", "min", "max", "minEx", "maxEx"] as NumKey[]) {
    const v = t[k];
    if (v != null && (!Number.isFinite(v) || v < 0)) return "수량·좌석은 0 이상의 숫자만 입력";
  }
  if (t.min != null && t.max != null && t.min > t.max) return "전사 최소가 최대보다 큼";
  if (t.minEx != null && t.maxEx != null && t.minEx > t.maxEx) return "단독 최소가 최대보다 큼";
  if (!t.team) return "영업팀을 선택";
  return "";
}

function Editor({ t, teams, eligible, onSave, onClose }: {
  t: Theater; teams: string[]; eligible: string[]; onSave: (b: Theater, a: Theater) => Promise<boolean>; onClose: () => void;
}) {
  const [d, setD] = useState<Theater>(t);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Theater>(k: K, v: Theater[K]) => setD((x) => ({ ...x, [k]: v }));
  const setNum = (k: NumKey, s: string) => set(k, s.trim() === "" ? null : Number(s.replace(/,/g, "")));
  const diff = theaterDiff(t, d);
  const err = validate(d);
  const was = eligible.includes(t.op), now = eligible.includes(d.op);
  const save = async () => { setBusy(true); const ok = await onSave(t, d); setBusy(false); if (ok) onClose(); };

  const seg = (k: "kind" | "capa" | "op", all: string[]) => (
    <div className="seg">{all.map((o) => <button key={o} type="button" className={d[k] === o ? "on" : ""} onClick={() => set(k, o as never)}>{o}</button>)}</div>
  );
  const n = (k: NumKey) => <input className="rin" inputMode="numeric" value={d[k] ?? ""} onChange={(e) => setNum(k, e.target.value)} placeholder="—" />;

  return (
    <div className="ted" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="ted-g">
        <label><span>경품운영</span>{seg("op", OPS)}</label>
        <label><span>구분</span>{seg("kind", ["직영", "위탁"])}</label>
        <label><span>규모</span>{seg("capa", CAPA_ORDER)}</label>
        <label><span>영업팀</span><Pick value={d.team} onChange={(v) => set("team", v)} options={teams.map((x) => ({ value: x, label: x }))} placeholder="선택" /></label>
        <label><span>권역</span><input className="rin txt" value={d.region} onChange={(e) => set("region", e.target.value)} /></label>
        <label><span>COS 극장번호</span><input className="rin txt" style={{ fontVariantNumeric: "tabular-nums" }} value={d.fabrikamNo} onChange={(e) => set("fabrikamNo", e.target.value.toUpperCase().replace(/\s/g, ""))} placeholder="예: 0013" /></label>
        <label><span>좌석</span>{n("seats")}</label>
        <label><span>전사대상 최소 / 최대</span><div className="pair">{n("min")}<em>/</em>{n("max")}</div></label>
        <label><span>단독개봉 최소 / 최대</span><div className="pair">{n("minEx")}<em>/</em>{n("maxEx")}</div></label>
        <label className="wide"><span>비고</span><input className="rin txt" value={d.note} onChange={(e) => set("note", e.target.value)} placeholder="예: 제외(2) / 리뉴얼 일시 중단" /></label>
      </div>
      {was !== now && (
        <div className={`ted-eff ${now ? "in" : "out"}`}>
          {now ? "저장하면 다음 배분부터 이 극장이 배분 후보에 들어갑니다" : "저장하면 다음 배분부터 이 극장은 배분 후보에서 빠집니다"}
          <small>배분 후보 기준: 경품운영 {eligible.join(", ")} (규칙 설정)</small>
        </div>
      )}
      <div className="r-act">
        {err ? <em>{err}</em> : diff.length ? <em className="ok">바뀐 항목 · {diff.join(" · ")}</em> : <em className="mute">바뀐 항목 없음</em>}
        <button type="button" className="btn s" onClick={onClose} disabled={busy}>취소</button>
        <button type="button" className="btn s p" onClick={save} disabled={busy || !!err || !diff.length}>{busy ? "저장 중…" : "저장"}</button>
      </div>
    </div>
  );
}

export type TabKey = "theaters" | "upload" | "halls" | "qty" | "members";
const TABS: [TabKey, string][] = [
  ["theaters", "극장 기준정보"],
  ["upload", "기준정보 업로드"],
  ["halls", "특별관 보유"],
  ["qty", "IMC 고정 수량"],
  ["members", "부서 구성원"],
];

export function Master({ theaters, live, rules, history, onSave, notify = () => undefined, onReload = () => undefined, membersTab, initialTab = "theaters" }: {
  theaters: Theater[]; live: boolean; rules: RuleRow[]; history: LogEntry[]; onSave: (b: Theater, a: Theater) => Promise<boolean>;
  notify?: (text: string, err?: boolean) => void; onReload?: () => void; membersTab?: ReactNode; initialTab?: TabKey;
}) {
  const [tab, setTab] = useState<TabKey>(initialTab);
  const ruleMap = useMemo(() => Object.fromEntries(rules.map((r) => [r.key, r.value])), [rules]);
  const [uploads, setUploads] = useState<UploadRec[] | null>(null);
  useEffect(() => {
    if (!live) { setUploads(demoUploads(localDate(new Date()))); return; }
    loadUploads().then(setUploads).catch(() => setUploads(null));
  }, [live]);
  return (
    <main className="view on">
      <div className="eyebrow">극장 · 배분 기준</div>
      <h1 className="ph1">기준정보</h1>
      {uploads && <PlanRemindBanner uploads={uploads} rules={ruleMap} onGo={tab === "upload" ? undefined : () => setTab("upload")} />}
      <div className="tabs mu-tabs">
        {TABS.map(([k, l]) => <a key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</a>)}
      </div>
      {tab === "theaters" && <TheaterTab theaters={theaters} rules={rules} history={history} onSave={onSave} />}
      {tab === "upload" && <MasterUpload theaters={theaters} live={live} rules={ruleMap} notify={notify} onReload={onReload} onUploads={setUploads} />}
      {tab === "halls" && <MasterList key="halls" kind="특별관보유" theaters={theaters} live={live} rules={ruleMap} notify={notify} />}
      {tab === "qty" && <MasterList key="qty" kind="IMC고정수량" theaters={theaters} live={live} rules={ruleMap} notify={notify} />}
      {tab === "members" && (membersTab ?? (
        <div className="box">
          <h4>부서 구성원</h4>
          <p className="desc" style={{ margin: 0 }}>부서 구성원 화면을 불러오지 못했습니다</p>
        </div>
      ))}
    </main>
  );
}

function TheaterTab({ theaters, rules, history, onSave }: {
  theaters: Theater[]; rules: RuleRow[]; history: LogEntry[]; onSave: (b: Theater, a: Theater) => Promise<boolean>;
}) {
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("");
  const [capa, setCapa] = useState("");
  const [kind, setKind] = useState("");
  const [op, setOp] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const keyOf = (m: Theater) => `${m.code}|${m.name}`;
  const eligible = splitKeys(rules.find((r) => r.key === "ELIGIBLE_EVENT_OP")?.value ?? "O");

  const rows = theaters.filter(
    (m) =>
      (!q || m.name.includes(q) || m.code.includes(q) || m.fabrikamNo.includes(q.toUpperCase()) || m.region.includes(q) || m.note.includes(q)) &&
      (!team || m.team === team) &&
      (!capa || m.capa === capa) &&
      (!kind || m.kind === kind) &&
      (!op || m.op === op),
  );
  const count = (f: (m: Theater) => boolean) => theaters.filter(f).length;
  const teams = useMemo(() => uniq(theaters.map((m) => m.team)), [theaters]);
  const capas = uniq(theaters.map((m) => m.capa)).sort((a, b) => CAPA_ORDER.indexOf(a) - CAPA_ORDER.indexOf(b));
  const all = (label: string) => ({ value: "", label });
  const opt = (xs: string[], pred: (x: string, m: Theater) => boolean) => xs.map((x) => ({ value: x, label: x, meta: `${count((m) => pred(x, m))}곳` }));

  return (
    <>
      <p className="psub" style={{ marginBottom: 4 }}>배분 계산에 쓰는 극장 정보 · 행을 눌러 바로 수정</p>
      <p className="psub">저장하면 SharePoint 극장 목록(Theaters)에 바로 반영되고 아래 변경 이력에 남습니다 · 다음 배분부터 적용되며, 이미 배분된 이벤트는 그대로입니다</p>
      <div className="dcards">
        <div className="dc"><div className="l">전체 극장</div><div className="v">{theaters.length}개</div><div className="m">직영 {count((m) => m.kind === "직영")} · 위탁 {count((m) => m.kind === "위탁")}</div></div>
        <div className="dc">
          <div className="l">배분 후보 <span className="tag t-ok">경품운영 {eligible.join(", ")}</span></div>
          <div className="v">{count((m) => eligible.includes(m.op))}개</div>
          <div className="m">{OPS.map((o) => `${o} ${count((m) => m.op === o)}`).join(" · ")}<br />후보 기준은 규칙 설정 1단계에서 변경</div>
        </div>
        <div className="dc"><div className="l">영업팀</div><div className="v">{teams.length}개 팀</div><div className="m">{teams.map((t) => `${t} ${count((m) => m.team === t)}`).join(" · ")}</div></div>
        <div className="dc"><div className="l">규모</div><div className="v">{capas.join(" · ") || "—"}</div><div className="m">{capas.map((c) => `${c} ${count((m) => m.capa === c)}`).join(" · ")}</div></div>
      </div>
      <div className="box">
        <h4>극장 기준정보 <span className="tag t-gray">{rows.length}개</span></h4>
        <div className="tbar">
          <input placeholder="극장명, 코드, COS 극장번호, 권역, 비고 검색" value={q} onChange={(e) => setQ(e.target.value)} />
          <Pick className="flt" value={team} onChange={setTeam} placeholder="전체 영업팀" options={[all("전체 영업팀"), ...opt(teams, (x, m: Theater) => m.team === x)]} />
          <Pick className="flt" value={capa} onChange={setCapa} placeholder="전체 규모" options={[all("전체 규모"), ...opt(capas, (x, m: Theater) => m.capa === x)]} />
          <Pick className="flt" value={kind} onChange={setKind} placeholder="직영 + 위탁" options={[all("직영 + 위탁"), ...opt(["직영", "위탁"], (x, m: Theater) => m.kind === x)]} />
          <Pick className="flt" value={op} onChange={setOp} placeholder="경품운영 전체" options={[all("경품운영 전체"), ...opt(OPS, (x, m: Theater) => m.op === x)]} />
          {(q || team || capa || kind || op) && <button type="button" className="btn s" onClick={() => { setQ(""); setTeam(""); setCapa(""); setKind(""); setOp(""); }}>필터 초기화</button>}
        </div>
        <table className="mt">
          <thead><tr><th>극장</th><th>코드</th><th>COS 극장번호</th><th>구분</th><th>영업팀</th><th>권역</th><th>규모</th><th>경품운영</th><th>좌석</th><th>전사 최소/최대</th><th>단독 최소/최대</th><th>비고</th></tr></thead>
          <tbody>
            {rows.map((m) => {
              const k = keyOf(m), on = editing === k;
              return [
                <tr key={k} className={`trow ${m.op === "X" ? "cons" : ""} ${on ? "editing" : ""}`} onClick={() => setEditing(on ? null : k)}>
                  <td><b>{m.name}</b>{!eligible.includes(m.op) && <span className="nopool">후보 아님</span>}</td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }}>{m.code}</td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }}>{m.fabrikamNo || <span style={{ color: "var(--amb)", opacity: 0.6 }} title="COS 극장번호 미입력">—</span>}</td>
                  <td><span className={`ty ${m.kind === "직영" ? "d" : "w"}`}>{m.kind}</span></td>
                  <td>{m.team}</td><td>{m.region}</td><td>{m.capa}</td>
                  <td><span className={`op ${m.op}`}>{m.op || "—"}</span></td>
                  <td>{num(m.seats)}</td>
                  <td>{range(m.min, m.max)}</td>
                  <td>{range(m.minEx, m.maxEx)}</td>
                  <td>{m.note ? <span className="tag t-amb">{m.note}</span> : <span style={{ color: "var(--mute)" }}>—</span>}<span className="pen">✎</span></td>
                </tr>,
                on && (
                  <tr key={`${k}-ed`} className="ted-row"><td colSpan={12}>
                    <Editor t={m} teams={teams} eligible={eligible} onSave={onSave} onClose={() => setEditing(null)} />
                  </td></tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      <div className="box">
        <h4>변경 이력 <span className="tag t-gray">{history.length}건</span></h4>
        {history.length ? (
          <ul className="rlog">{history.slice(0, 20).map((h, i) => <li key={i}><span>{h.text}</span><small>{h.meta}</small></li>)}</ul>
        ) : <p className="desc" style={{ margin: 0 }}>아직 변경 이력이 없습니다</p>}
      </div>
    </>
  );
}
