import { useCallback, useEffect, useRef, useState } from "react";
import type { AccessRequest, Dept, EventType, LogEntry, Mail, Member, Person, PrizeEvent, RuleRow, Status, Tag, Theater, UserInfo } from "./types";
import { EVENTS, MAILS, MOCK_REQUESTS, MOCK_RULES, THEATERS } from "./data/mock";
import { DUP_MSG, closeNA, createManualEvent, isSourceMail, loadAll, localDate, moveDept, saveEvent, setAssignees, saveRule, saveSites, saveTheater, theaterDiff, toPatch } from "./data/sp";
import type { ManualInput, SiteEdit } from "./data/sp";
import {
  DEMO, DEV_MOCK, MOCK_UPLOADS, approveRequest, loadMasterAlerts, loadMembers, loadRequests, masterAlerts, memberDiff,
  mockResolved, rejectRequest, rememberDept, resolveDepartments, saveMember, setCurrentDept, setSession, startDept,
} from "./data/dept";
import type { Resolved } from "./data/dept";
import { canHandle, deptOf, hasOwner, initial, isDept, isOwner, makeEventKey, personName, rekey, sameMail, setRoster } from "./lib/deptKey";
import { AUTO_NEXT } from "./lib/flow";
import { getToday, setRules, setToday } from "./lib/rules";
import { remindConfig } from "./lib/upload/config";
import { Board } from "./views/Board";
import { Rules } from "./views/Rules";
import { Master, type TabKey as MasterTab } from "./views/Master";
import { DeptMembers } from "./views/DeptMembers";
import { ConnectFail, DeptSwitch, NotInRoster } from "./components/DeptGate";
import { Drawer } from "./drawer/Drawer";
import { approvalCheck } from "./drawer/Alloc";
import { saveSpecialMode } from "./data/prizeMode";
import "./dept.css";

// 부서 구성원은 통합 때 기준정보 메뉴 안으로 옮김 (임시 메뉴)
const NAV = ["현황판", "규칙 설정", "기준정보"];
const POLL_MS = 20000;
const RETRY_MS = 30000;

type Mode = "loading" | "live" | "mock";
type Gate =
  | { kind: "checking" }
  | { kind: "ok" }
  | { kind: "notin"; user: { name: string; email: string; objectId: string }; reason: string; live: boolean }
  | { kind: "fail"; error: string };

const stamp = () => {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const msg = (err: unknown) => (err as Error)?.message ?? String(err);
const ro = (d: string) => (d === "IMC" ? "IMC로" : `${d}으로`);
const deptOfRule = (r: RuleRow): Dept => r.dept ?? "콘텐츠운영";

// 지금 부서에 쓰는 규칙. 부서 값이 없는 옛 규칙은 콘텐츠운영 것으로 보고,
// IMC 행이 아직 없는 키(06 규칙 나누기 실행 전)는 콘텐츠운영 값을 씀
export function rulesFor(rows: RuleRow[], d: Dept): RuleRow[] {
  const by = new Map<string, RuleRow>();
  for (const r of rows) if (deptOfRule(r) === "콘텐츠운영") by.set(r.key, r);
  if (d !== "콘텐츠운영") for (const r of rows) if (r.dept === d) by.set(r.key, r);
  return [...by.values()];
}

export interface Commit {
  next: Status | null;
  detail: string;
  fields?: Record<string, string>;
  type?: EventType;
  // IMC 특별관 포맷 (SpecialFormat)
  format?: string;
  // COS 등록으로 넘길 때 주 담당자 Fabrikam 월드ID(없으면 공용 ID) → Events.CosChrgrEmpId
  cosEmpId?: string;
  // 처리 기록에 남길 실제 COS 담당자 이름과 쓴 ID
  cosNote?: string;
  sites?: { edit: SiteEdit; changes: string[] };
  // 질문 카드 상태 (Events.AllocQuestions, encodeAllocQ 문자열)
  allocQuestions?: string;
  // 특별관 경품 방식 가·나 (바뀐 경우만, "" = 비움). SpecialPrizeMode 칼럼은 따로 저장
  specialMode?: string;
  // 정정 메일 처리 (Events.CorrectionNote · CorrectionPending). 반영으로 영화·시작일·경품이 바뀌면 이벤트 키도
  correction?: { note: string; pending: boolean; eventKey?: string; yearWeek?: string; more: string };
}
export default function App() {
  const [view, setView] = useState(0);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [gate, setGate] = useState<Gate>({ kind: "checking" });
  const [checking, setChecking] = useState(false);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [dept, setDept] = useState<Dept>("콘텐츠운영");
  const deptRef = useRef<Dept>("콘텐츠운영");
  const [mode, setMode] = useState<Mode>("loading");
  const [events, setEvents] = useState<PrizeEvent[]>([]);
  const [mails, setMails] = useState<Mail[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [lastId, setLastId] = useState<number | null>(null);
  // 열 때마다 올려서 Drawer 를 새로 마운트 (저장 안 한 수정이 다음에 열 때 남지 않게)
  const [openSeq, setOpenSeq] = useState(0);
  const [logs, setLogs] = useState<Record<number, LogEntry[]>>({});
  const [theaters, setTheaters] = useState<Theater[]>(THEATERS);
  const [rules, setRuleRows] = useState<RuleRow[]>(MOCK_RULES);
  const [ruleLog, setRuleLog] = useState<LogEntry[]>([]);
  const [theaterLog, setTheaterLog] = useState<LogEntry[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [memberLog, setMemberLog] = useState<LogEntry[]>([]);
  const [memLoading, setMemLoading] = useState(false);
  const [memErr, setMemErr] = useState("");
  const [alerts, setAlerts] = useState<Tag[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; err?: boolean } | null>(null);
  const [synced, setSynced] = useState("");
  const live = useRef(new Set<number>());
  const saving = useRef(false);

  const notify = (text: string, err = false) => {
    setToast({ text, err });
    window.setTimeout(() => setToast(null), err ? 7000 : 3000);
  };

  const refresh = useCallback(async () => {
    const d = await loadAll();
    if (saving.current) return;
    setRules(rulesFor(d.rules, deptRef.current));
    setRuleRows(d.rules);
    setTheaters(d.theaters);
    setEvents(d.events);
    setMails(d.mails);
    setLogs(d.logs);
    setRuleLog(d.ruleLog);
    setTheaterLog(d.theaterLog);
    setMemberLog(d.memberLog);
    setSynced(stamp().slice(6));
  }, []);

  const connect = useCallback(async (): Promise<string | null> => {
    try {
      await refresh();
      setToday(localDate(new Date()));
      setMode("live");
      return null;
    } catch (err) {
      console.warn("SharePoint 연결 실패", err);
      return msg(err);
    }
  }, [refresh]);

  // 로그인 계정 → 부서 구성원 명단 → 부서 판단 → 데이터 연결.
  // 운영에서는 실패 시 데모 데이터로 바꾸지 않고 연결 실패 화면을 보여 줌. 개발 모드(npm run dev)만 목업으로 대신함
  const boot = useCallback(async () => {
    setChecking(true);
    try {
      let r: Resolved;
      let mock = false;
      try {
        r = await resolveDepartments();
      } catch (err) {
        if (!DEV_MOCK || DEMO === "fail") throw err;
        console.warn("부서 확인 실패 · 개발 모드 목업으로 표시", err);
        r = mockResolved();
        mock = true;
      }
      if (r.kind === "notin") {
        setGate({ kind: "notin", user: r.user, reason: r.reason, live: !DEMO && !mock });
        return;
      }
      const d = startDept(r.user);
      setSession(r.user, d);
      deptRef.current = d;
      setUser(r.user);
      setDept(d);
      setMembers(r.members);
      setRoster(r.members);
      if (!mock) {
        const err = await connect();
        if (!err) { setGate({ kind: "ok" }); return; }
        if (!DEV_MOCK) { setGate({ kind: "fail", error: err }); return; }
      }
      setRules(rulesFor(MOCK_RULES, d));
      setRuleRows(MOCK_RULES);
      setEvents((es) => (es.length ? es : EVENTS));
      setMails((ms) => (ms.length ? ms : MAILS));
      setRequests(MOCK_REQUESTS);
      setMode("mock");
      setGate({ kind: "ok" });
    } catch (err) {
      console.warn("부서 확인 실패", err);
      setGate({ kind: "fail", error: msg(err) });
    } finally {
      setChecking(false);
    }
  }, [connect]);

  useEffect(() => { boot(); }, [boot]);

  useEffect(() => {
    if (gate.kind !== "fail") return;
    const t = window.setTimeout(boot, RETRY_MS);
    return () => window.clearTimeout(t);
  }, [gate, boot]);

  useEffect(() => {
    if (mode !== "live") return;
    const t = window.setInterval(() => { refresh().catch(() => setSynced("연결 끊김")); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [mode, refresh]);

  // 기준정보 알림 (MasterUploads). 부서가 바뀌거나 현황판으로 돌아오면 다시 읽음 (기준정보에서 올린 뒤 바로 반영)
  const remind = remindConfig(Object.fromEntries(rulesFor(rules, dept).map((r) => [r.key, r.value])));
  useEffect(() => {
    if (mode === "loading" || view !== 0) return;
    const at = { day: remind.day, time: remind.time };
    if (mode === "mock") { setAlerts(masterAlerts(MOCK_UPLOADS.filter((u) => u.dept === "공통" || u.dept === dept), getToday(), at)); return; }
    let stop = false;
    loadMasterAlerts(dept, getToday(), at).then((a) => { if (!stop) setAlerts(a); });
    return () => { stop = true; };
  }, [dept, mode, view, remind.day, remind.time]);

  const reloadMembers = useCallback(async () => {
    setMemLoading(true);
    try {
      const [ms, rq] = await Promise.all([loadMembers(), loadRequests()]);
      setMembers(ms);
      setRequests(rq);
      setMemErr("");
    } catch (err) {
      setMemErr(msg(err));
    } finally {
      setMemLoading(false);
    }
  }, []);

  useEffect(() => { if (view === 2 && mode === "live") reloadMembers(); }, [view, mode, reloadMembers]);

  const open = (id: number) => { setOpenId(id); setLastId(id); setOpenSeq((n) => n + 1); };
  const close = () => setOpenId(null);
  // 극장 0곳 안내에서 [파일 올리러 가기]: 상세를 닫고 기준정보 > 기준정보 업로드 탭으로
  const [masterTab, setMasterTab] = useState<MasterTab | undefined>();
  const goUpload = () => { close(); setMasterTab("upload"); setView(2); scrollTo(0, 0); };

  useEffect(() => {
    document.body.classList.toggle("open", openId != null);
  }, [openId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // 사람 이름 규칙(personName)이 늘 지금 명단을 보도록 맞춤
  setRoster(members);
  const me: Person = { name: personName(user), email: user?.email ?? "" };
  // 담당자가 따로 있는데 내가 처리하면 "대신 처리"로 기록
  const behalf = (e: PrizeEvent) => !!user && hasOwner(e) && !isOwner(e, user.email);
  const who = (e?: PrizeEvent) => `${stamp()} · ${me.name}${e && behalf(e) ? " (대신 처리)" : ""}`;

  const switchDept = (d: Dept) => {
    if (d === dept) return;
    // 저장 안 된 입력을 잃지 않도록 열린 건을 먼저 닫게 함 (iframe 안이라 window.confirm 은 쓰지 않음)
    if (openId != null) { notify("열린 건을 닫은 뒤 부서를 바꿔 주세요", true); return; }
    setOpenId(null);
    setLastId(null);
    setCurrentDept(d);
    rememberDept(d);
    deptRef.current = d;
    setRules(rulesFor(rules, d));
    setDept(d);
    notify(`${d} 화면으로 바꿨습니다`);
  };

  const onSaveRule = async (r: RuleRow, value: string) => {
    const same = (x: RuleRow) => (x.id != null && r.id != null ? x.id === r.id : x.key === r.key && deptOfRule(x) === deptOfRule(r));
    const apply = () => setRuleRows((rs) => {
      const next = rs.map((x) => (same(x) ? { ...x, value } : x));
      setRules(rulesFor(next, deptRef.current));
      return next;
    });
    if (mode !== "live") {
      apply();
      setRuleLog((l) => [{ text: `${r.key}: ${r.value} → ${value}`, meta: `${stamp()} · 미리보기`, dept: deptOfRule(r) }, ...l]);
      notify(`${r.key} 변경 (미리보기 · 저장 안 됨)`);
      return true;
    }
    saving.current = true;
    try {
      const log = await saveRule(r, value);
      apply();
      setRuleLog((l) => [log, ...l]);
      notify(`${r.key} 저장됨`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
    }
  };

  const onSaveTheater = async (before: Theater, after: Theater) => {
    const put = (t: Theater) => setTheaters((ts) => ts.map((x) => (x.code === before.code && x.name === before.name ? t : x)));
    if (mode !== "live") {
      put(after);
      setTheaterLog((l) => [{ text: `${before.name}: ${theaterDiff(before, after).join(", ")}`, meta: `${stamp()} · 미리보기`, dept: "공통" }, ...l]);
      notify(`${before.name} 변경 (미리보기 · 저장 안 됨)`);
      return true;
    }
    saving.current = true;
    try {
      const r = await saveTheater(before, after);
      put(r.theater);
      setTheaterLog((l) => [r.log, ...l]);
      notify(`${before.name} 저장됨`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
    }
  };

  // ---------- 부서 구성원 ----------
  const putMember = (m: Member) => setMembers((ms) => (m.id != null && ms.some((x) => x.id === m.id) ? ms.map((x) => (x.id === m.id ? m : x)) : [...ms, m]));
  const touchMe = (m: Member) => {
    if (!user || !sameMail(m.email, user.email)) return;
    setUser({ ...user, depts: m.depts, defaultDept: m.defaultDept, fabrikamEmpId: m.fabrikamEmpId });
    if (m.depts.length && !m.depts.includes(dept)) switchDept(m.depts[0]);
  };
  const localMember = (m: Member): Member => ({ ...m, id: m.id ?? Math.max(0, ...members.map((x) => x.id ?? 0)) + 1, modified: stamp(), editor: me.name });

  const onSaveMember = async (before: Member | null, after: Member) => {
    if (mode !== "live") {
      const m = localMember(after);
      putMember(m);
      touchMe(m);
      setMemberLog((l) => [{ text: `${after.name}: ${memberDiff(before, after).join(", ")}`, meta: `${stamp()} · 미리보기`, dept: "공통" }, ...l]);
      notify(`${after.name} 변경 (미리보기 · 저장 안 됨)`);
      return true;
    }
    try {
      const r = await saveMember(before, after);
      putMember(r.member);
      touchMe(r.member);
      setMemberLog((l) => [r.log, ...l]);
      notify(`${after.name} 저장됨`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    }
  };

  const markRequest = (req: AccessRequest, status: string) => setRequests((rs) => rs.map((x) => (x.id === req.id ? { ...x, status } : x)));

  const onApprove = async (req: AccessRequest, m: Member) => {
    if (mode !== "live") {
      putMember(localMember(m));
      markRequest(req, "등록완료");
      setMemberLog((l) => [{ text: `${m.name} 등록 요청 승인 · ${m.depts.join(", ")}`, meta: `${stamp()} · 미리보기`, dept: "공통" }, ...l]);
      notify(`${m.name} 등록 (미리보기 · 저장 안 됨)`);
      return true;
    }
    try {
      const r = await approveRequest(req, m);
      putMember(r.member);
      markRequest(req, "등록완료");
      setMemberLog((l) => [r.log, ...l]);
      notify(`${m.name} 등록됨`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    }
  };

  const onReject = async (req: AccessRequest, reason: string) => {
    if (mode !== "live") {
      markRequest(req, "반려");
      setMemberLog((l) => [{ text: `${req.name} 등록 요청 반려${reason ? ` · ${reason}` : ""}`, meta: `${stamp()} · 미리보기`, dept: "공통" }, ...l]);
      return true;
    }
    try {
      const log = await rejectRequest(req, reason);
      markRequest(req, "반려");
      setMemberLog((l) => [log, ...l]);
      notify(`${req.name} 요청 반려`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    }
  };

  const pushLog = (id: number, entry: LogEntry) => setLogs((l) => ({ ...l, [id]: [...(l[id] ?? []), entry] }));

  const patchLocal = (id: number, p: Partial<PrizeEvent>) =>
    setEvents((es) => es.map((e) => (e.id === id ? { ...e, ...p } : e)));

  // ---------- 부서 이동 · 건 추가 ----------
  // 미지정 → 내 부서(가져오기), 내 부서 → 다른 부서(넘기기). 같은 키의 건이 이미 있으면 막고 그대로 둠
  const onMove = async (e: PrizeEvent, to: Dept, why?: string): Promise<boolean> => {
    if (!user) return false;
    const from = deptOf(e);
    const pull = from === "미지정";
    const clear: Partial<PrizeEvent> = pull ? { assignee: e.assignee, assignees: e.assignees } : { assignee: null, assignees: [] };
    const done = () => {
      notify(pull ? `${e.title} · ${ro(to)} 가져왔습니다` : `${e.title} · ${ro(to)} 넘겼습니다`);
      if (!pull || to !== dept) close();
    };
    if (mode !== "live") {
      const key = rekey(e.eventKey, to, e);
      if (events.some((x) => x.id !== e.id && x.eventKey === key)) { notify(DUP_MSG, true); return false; }
      const detail = pull ? `우리 부서로 가져오기 (미지정 → ${to})` : `다른 부서로 넘기기 (${from} → ${to})`;
      patchLocal(e.id, { dept: to, eventKey: key, ...clear });
      pushLog(e.id, { text: why ? `${detail} · ${why}` : detail, meta: who(), from: e.status, to: e.status, dept: to });
      done();
      return true;
    }
    setBusy(true);
    saving.current = true;
    try {
      const r = await moveDept(e, to, events, why);
      patchLocal(e.id, { ...(r.event ?? {}), dept: to, ...clear });
      pushLog(e.id, r.log);
      done();
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const onAdd = async (x: ManualInput): Promise<boolean> => {
    if (!user) return false;
    if (mode !== "live") {
      const key = makeEventKey(dept, x.title, x.start, x.prize);
      if (events.some((e) => e.eventKey === key)) { notify(DUP_MSG, true); return false; }
      const id = Math.max(0, ...events.map((e) => e.id)) + 1;
      const title = x.title.trim();
      const e: PrizeEvent = {
        id, title, prize: x.prize.trim(), start: x.start, end: x.end || x.start, qty: x.qty, type: x.type, status: "정보입력대기",
        hue: (id * 47) % 360, mails: 0, distributor: x.distributor.trim(), dept, eventKey: key, assignee: me, assignees: [],
        format: x.format || undefined, intakeSource: "수동등록", mailIds: [], specialPrizeMode: x.specialMode || undefined,
        fields: { ...(x.fields ?? {}), MovieTitle: title, PrizeName: x.prize.trim(), Quantity: x.qty == null ? "" : String(x.qty), StartDate: x.start, EndDate: x.end || x.start, Distributor: x.distributor.trim() },
      };
      setEvents((es) => [...es, e]);
      pushLog(id, { text: `수동 등록${x.note ? ` · ${x.note}` : ""}`, meta: who(), to: "정보입력대기", dept });
      notify(`${e.title} 등록 (미리보기 · 저장 안 됨)`);
      open(id);
      return true;
    }
    setBusy(true);
    saving.current = true;
    try {
      const r = await createManualEvent(dept, x, events);
      const spOk = x.specialMode ? await saveSpecialMode(r.event.id, x.specialMode) : true;
      const e = { ...r.event, dept: r.event.dept ?? dept, assignee: r.event.assignee ?? me, ...(x.specialMode && spOk ? { specialPrizeMode: x.specialMode } : {}) };
      setEvents((es) => [...es, e]);
      pushLog(e.id, r.log);
      notify(spOk ? `${e.title} 등록됨` : `${e.title} 등록됨 · 특별관 경품 방식 저장 안 됨 (SpecialPrizeMode 칼럼 없음)`, !spOk);
      open(e.id);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  // ---------- 담당자 · 해당 없음 ----------
  const names = (ps: (Person | null | undefined)[]) => ps.filter(Boolean).map(personName).join(", ") || "없음";

  const onAssign = async (e: PrizeEvent, main: Person | null, others: Person[]): Promise<boolean> => {
    if (mode !== "live") {
      patchLocal(e.id, { assignee: main, assignees: others });
      pushLog(e.id, { text: `담당자 변경 · 주 담당 ${names([main])} · 함께 담당 ${names(others)}`, meta: who(), from: e.status, to: e.status, dept: deptOf(e) });
      notify("담당자를 바꿨습니다 (미리보기 · 저장 안 됨)");
      return true;
    }
    setBusy(true);
    saving.current = true;
    try {
      const r = await setAssignees(e, main, others);
      patchLocal(e.id, { ...(r.event ?? {}), assignee: main, assignees: others });
      pushLog(e.id, r.log);
      notify("담당자를 바꿨습니다");
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const onCloseNA = async (e: PrizeEvent, reason: string): Promise<boolean> => {
    if (!reason) return false;
    if (mode !== "live") {
      patchLocal(e.id, { status: "해당없음", closeReason: reason, note: undefined, progress: undefined });
      pushLog(e.id, { text: `해당 없음으로 종료 · ${reason}`, meta: who(e), from: e.status, to: "해당없음", dept: deptOf(e), onBehalf: behalf(e) });
      notify(`${e.title} · 해당 없음으로 종료 (미리보기 · 저장 안 됨)`);
      return true;
    }
    setBusy(true);
    saving.current = true;
    try {
      const r = await closeNA(e, reason, { onBehalf: behalf(e) });
      patchLocal(e.id, { ...(r.event ?? {}), status: "해당없음", closeReason: reason, assignee: e.assignee, assignees: e.assignees });
      pushLog(e.id, r.log);
      notify(`${e.title} · 해당 없음으로 종료`);
      return true;
    } catch (err) {
      notify(msg(err), true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  // 오류 재시도: 마지막 오류 이력의 직전 단계로
  const retryTarget = (id: number): Status => {
    const err = [...(logs[id] ?? [])].reverse().find((l) => l.to === "오류" && l.from && l.from !== "오류");
    return (err?.from as Status) ?? "정보입력대기";
  };

  // 승인 전 검사에서 '확인 필요'를 이미 보여 준 승인 (같은 내용으로 한 번 더 누르면 진행)
  const ack = useRef("");
  const commit = async (id: number, c: Commit): Promise<boolean> => {
    const e = events.find((x) => x.id === id);
    if (!e) return false;
    // 다른 부서 건(특별관 공유)은 보기 전용: 승인·저장·정정 처리 모두 담당 부서에서
    if (!canHandle(e, dept)) {
      notify(`보기 전용 · 담당 부서(${deptOf(e)})에서 처리`, true);
      return false;
    }
    const next = c.next && e.status === "오류" && mode === "live" && c.next !== "보류" ? retryTarget(id) : c.next;
    const fields = c.fields ?? e.fields;
    const type = c.type ?? e.type;
    const format = c.format ?? e.format;
    const changed = c.sites ? `${c.detail === "배분 수정" ? "" : "배분 수정 "}${c.sites.changes.length}건: ${c.sites.changes.join(", ")}` : c.correction?.more || undefined;
    const more = [changed, next === "COS등록대기" ? c.cosNote : undefined].filter(Boolean).join(" · ") || undefined;
    if (c.next === "COS등록대기" && !c.cosEmpId) {
      notify("COS 등록 담당자(주 담당자)가 없습니다 · [내가 담당]을 누르거나 담당자를 지정해 주세요", true);
      return false;
    }
    // 승인 전 검사 (배분 합계 = 메일 수량은 막고, 날짜·최소/최대는 한 번 더 눌러야 진행)
    if (next === "배분중" || next === "COS등록대기") {
      const g = await approvalCheck(e, { ...c, next }, mode === "live", theaters);
      if (g.block.length) {
        notify(`승인 불가 · ${g.block.join(" · ")}`, true);
        return false;
      }
      const sig = `${id}|${next}|${g.confirm.join("|")}`;
      if (g.confirm.length && ack.current !== sig) {
        ack.current = sig;
        notify(`확인 필요 · ${g.confirm.join(" · ")} · 한 번 더 누르면 진행`, true);
        return false;
      }
      ack.current = "";
    }
    const cosEmp = next === "COS등록대기" && c.cosEmpId ? { CosChrgrEmpId: c.cosEmpId } : {};
    const ck = c.correction?.eventKey;
    if (ck && events.some((x) => x.id !== id && x.eventKey === ck)) {
      notify(`${DUP_MSG} · 정정 반영 불가`, true);
      return false;
    }
    const corr = c.correction ? { correction: c.correction.note, correctionPending: c.correction.pending, ...(ck ? { eventKey: ck } : {}) } : {};

    if (mode !== "live") {
      live.current.add(id);
      patchLocal(id, {
        fields, type, format, title: fields.MovieTitle || e.title, prize: fields.PrizeName, start: fields.StartDate, end: fields.EndDate,
        qty: fields.Quantity ? Number(fields.Quantity) : null,
        ...(next ? { status: next, note: undefined, progress: undefined } : {}),
        ...(c.allocQuestions !== undefined ? { allocQuestions: c.allocQuestions } : {}),
        ...(c.specialMode !== undefined ? { specialPrizeMode: c.specialMode || undefined } : {}),
        ...corr,
      });
      pushLog(id, { text: more ? `${c.detail} · ${more}` : c.detail, meta: who(e), from: e.status, to: next ?? e.status, dept: deptOf(e), onBehalf: behalf(e) });
      return true;
    }
    const patch = {
      ...toPatch(e.fields, fields),
      ...(type !== e.type ? { EventType: type } : {}),
      ...(format !== e.format ? { SpecialFormat: format ?? null } : {}),
      ...(c.allocQuestions !== undefined ? { AllocQuestions: c.allocQuestions } : {}),
      ...cosEmp,
      ...(c.correction ? { CorrectionNote: c.correction.note, CorrectionPending: c.correction.pending } : {}),
      ...(ck ? { EventKey: ck } : {}),
      ...(c.correction?.yearWeek ? { YearWeek: c.correction.yearWeek } : {}),
    } as Parameters<typeof saveEvent>[1];
    setBusy(true);
    saving.current = true;
    try {
      // 배분안을 먼저 저장해야 상태 변경으로 시작되는 COS 등록이 확정 수량을 읽음
      if (c.sites) await saveSites(id, c.sites.edit, theaters);
      const r = await saveEvent(id, patch, e.status, next, c.detail, more, { dept: e.dept, onBehalf: behalf(e) });
      // 칼럼이 없을 수 있어 따로 저장. 실패해도 위 저장은 유지
      const spOk = c.specialMode === undefined || await saveSpecialMode(id, c.specialMode);
      const specialPrizeMode = c.specialMode !== undefined && spOk ? c.specialMode || undefined : (r.event?.specialPrizeMode ?? e.specialPrizeMode);
      // 현황판 "극장 0곳" 표시를 다음 새로고침 전에 바로 맞춤
      const siteCount = c.sites ? c.sites.edit.rows.filter((s, i) => !c.sites!.edit.excluded.has(i) && s.qty > 0).length : e.siteCount;
      // 응답에 사람 열이 빠져도 담당자를 잃지 않게 기존 값 유지 (이 저장은 담당자를 바꾸지 않음)
      if (r.event) patchLocal(id, {
        ...r.event, assignee: e.assignee, assignees: e.assignees, siteCount, specialPrizeMode,
        ...(c.allocQuestions !== undefined ? { allocQuestions: c.allocQuestions } : {}),
        ...corr,
      });
      else patchLocal(id, { specialPrizeMode, ...(c.allocQuestions !== undefined ? { allocQuestions: c.allocQuestions } : {}), ...corr });
      pushLog(id, r.log);
      if (!spOk) notify("특별관 경품 방식 저장 안 됨 · SpecialPrizeMode 칼럼 없음", true);
      else notify(next && next !== e.status ? `${e.title} · ${next}` : "저장했습니다");
      return true;
    } catch (err) {
      notify(`저장 실패 · ${msg(err)}`, true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  // 목업 모드: 사람이 넘긴 이벤트의 AI 단계는 일정 시간 뒤 자동 진행
  useEffect(() => {
    if (mode !== "mock") return;
    const timers = events
      .filter((e) => live.current.has(e.id) && AUTO_NEXT[e.status])
      .map((e) => {
        const step = AUTO_NEXT[e.status]!;
        return window.setTimeout(() => {
          patchLocal(e.id, { status: step.next, note: undefined, progress: undefined });
          pushLog(e.id, { text: `${e.status} → ${step.next}`, meta: `${stamp()} · AI`, from: e.status, to: step.next });
        }, step.ms);
      });
    return () => timers.forEach(clearTimeout);
  }, [events, mode]);

  const brand = <div className="brand"><div className="mk">Fabrikam</div>Prize Ops <span>/ 현장경품</span></div>;

  if (gate.kind !== "ok" || !user) {
    return (
      <div className="wrap">
        <div className="top">{brand}<div className="sp" /></div>
        {gate.kind === "checking" && <main className="view on"><div className="loading"><span className="spin" />로그인 계정 확인 중</div></main>}
        {gate.kind === "notin" && <NotInRoster user={gate.user} reason={gate.reason} live={gate.live} checking={checking} onRetry={boot} />}
        {gate.kind === "fail" && <ConnectFail error={gate.error} checking={checking} onRetry={boot} />}
        {toast && <div className={`toast ${toast.err ? "err" : ""}`}>{toast.text}</div>}
      </div>
    );
  }

  const current = events.find((e) => e.id === (openId ?? lastId));

  return (
    <div className="wrap">
      <div className="top">
        {brand}
        <div className="nav">
          {NAV.map((n, i) => <a key={n} className={view === i ? "on" : ""} onClick={() => { setView(i); setMasterTab(undefined); scrollTo(0, 0); }}>{n}</a>)}
        </div>
        <div className="sp" />
        {mode === "live" && <span className="src live" title="SharePoint Contoso_Demo"><i />실데이터 · {synced}</span>}
        {mode === "mock" && <span className="src" title="개발 모드: SharePoint 대신 목업 데이터">목업 데이터 · 개발 모드</span>}
        <label className="cmd">⌕<input ref={searchRef} value={query} placeholder="영화, 경품, 배급사 검색" onChange={(ev) => { setQuery(ev.target.value); if (view !== 0) setView(0); }} onKeyDown={(ev) => { if (ev.key === "Escape") { setQuery(""); ev.currentTarget.blur(); } }} /><kbd>Ctrl K</kbd></label>
        <DeptSwitch dept={dept} depts={user.depts} onChange={switchDept} />
        <span className="uname" title={user.email}>{me.name}</span>
        <div className="av" title={`${me.name} · ${user.email}`}>{initial(me.name)}</div>
      </div>

      {mode === "loading" && <main className="view on"><div className="loading"><span className="spin" />현황 불러오는 중</div></main>}
      {mode !== "loading" && view === 0 && (
        <Board key={dept} events={events} mails={mails} dept={dept} me={me} alerts={alerts} busy={busy} query={query}
          onOpen={open} onAdd={onAdd} onPull={(e) => onMove(e, dept)} onGoMaster={() => { setMasterTab(undefined); setView(2); }} />
      )}
      {mode !== "loading" && view === 1 && <Rules key={dept} dept={dept} rules={rules} history={ruleLog} onSave={onSaveRule} live={mode === "live"} events={events} theaters={theaters} />}
      {mode !== "loading" && view === 2 && (
        <Master key={masterTab ?? "m"} initialTab={masterTab} theaters={theaters} live={mode === "live"} rules={rulesFor(rules, dept)} history={theaterLog} onSave={onSaveTheater} notify={notify} onReload={refresh}
          membersTab={
            <DeptMembers embedded members={members} requests={requests} history={memberLog} live={mode === "live"} loading={memLoading} error={memErr}
              onSave={onSaveMember} onApprove={onApprove} onReject={onReject} onReload={reloadMembers} />
          } />
      )}

      <div className="scrim" onClick={close} />
      {current && (
        <Drawer
          key={`${current.id}-${openSeq}`}
          e={current}
          log={logs[current.id] ?? []}
          mails={mails.filter((m) => isSourceMail(m, current.mailIds))}
          live={mode === "live"}
          theaters={theaters}
          rules={rulesFor(rules, isDept(current.dept) ? current.dept : dept)}
          onSaveRule={onSaveRule}
          onUpload={goUpload}
          busy={busy}
          dept={dept}
          me={me}
          myEmpId={user.fabrikamEmpId}
          members={members}
          behalf={behalf(current)}
          onClose={close}
          onCommit={(c) => commit(current.id, c)}
          onAssign={(m, os) => onAssign(current, m, os)}
          onCloseNA={(why) => onCloseNA(current, why)}
          onMove={(to, why) => onMove(current, to, why)}
        />
      )}
      {toast && <div className={`toast ${toast.err ? "err" : ""}`}>{toast.text}</div>}
    </div>
  );
}