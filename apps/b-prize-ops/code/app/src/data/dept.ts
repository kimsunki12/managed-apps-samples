// 부서 판단(설계안 2.2), 부서 구성원 명단(DeptMembers), 등록 요청(DeptAccessLog), 기준정보 알림(MasterUploads)
// 새 리스트는 생성된 서비스가 없어 SharePoint 커넥터의 범용 함수(GetItems/PostItem/PatchItem)로 다룬다
import { getUser } from "@microsoft/managed-apps/auth";
import msConfig from "../../ms.config.json";
import { SharePointService } from "../../generated/services/SharePointService";
import { ActivityLogService } from "../../generated/services/ActivityLogService";
import type { ActivityLogWrite } from "../../generated/models/ActivityLogModel";
import type { AccessRequest, Dept, LogEntry, Member, Tag, UserInfo } from "../types";
import { isDept, isoWeek, personName, sameMail } from "../lib/deptKey";
import { MOCK_MEMBERS, MOCK_USER, TODAY } from "./mock";
import { planNeed, planWeekLabel, salesLagText } from "../lib/freshness";
import { remindConfig } from "../lib/upload/config";

export const SITE_URL = Object.keys(Object.values(msConfig.connectionReferences)[0]?.dataSets ?? {})[0] ?? "";
const MEMBERS = "DeptMembers";
const ACCESS = "DeptAccessLog";
const UPLOADS = "MasterUploads";
export const MEMBER_LOG = "부서 구성원 변경";

// 데모 데이터 전환은 개발 서버에서만 (운영 빌드는 연결 실패 화면). ?demo=notin|fail 로 안내 화면 확인
export const DEV_MOCK = import.meta.env.DEV;
export const DEMO = DEV_MOCK ? new URLSearchParams(location.search).get("demo") : null;

type Row = Record<string, unknown>;
const pad = (x: number) => String(x).padStart(2, "0");
const stamp = (iso?: unknown) => {
  if (!iso) return "";
  const d = new Date(String(iso));
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const rowOf = (it: unknown): Row => ((it as { dynamicProperties?: Row })?.dynamicProperties ?? (it as Row) ?? {});
const val = (v: unknown): string => (v == null ? "" : typeof v === "object" ? String((v as { Value?: unknown }).Value ?? "") : String(v));
const multi = (v: unknown): string[] => (Array.isArray(v) ? v.map(val) : typeof v === "string" ? v.split(/[;,]/) : []).map((s) => s.trim()).filter(Boolean);
// 선택형은 {Value} 로 써야 커넥터가 값을 넣음
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const choiceOf = (v: string | null | undefined): any => (v ? { Value: v } : null);
// 사람 컬럼 쓰기 형식 (Power Apps 커넥터 관례. 실제 값은 Claims 로 찾음 — 실환경 미확인)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const personOf = (p: { name?: string; email?: string } | null | undefined): any =>
  p?.email
    ? {
        "@odata.type": "#Microsoft.Azure.Connectors.SharePoint.SPListExpandedUser",
        Claims: `i:0#.f|membership|${p.email.toLowerCase()}`,
        DisplayName: p.name ?? "", Email: p.email.toLowerCase(), Picture: "", Department: "", JobTitle: "",
      }
    : null;

function ok<T>(r: { success: boolean; data: T; error?: unknown }, what: string): T {
  if (!r.success) throw new Error(`${what}: ${(r.error as Error | undefined)?.message ?? "실패"}`);
  return r.data;
}
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("응답 시간 초과")), ms))]);

// ---------- 지금 로그인한 사람과 보고 있는 부서 (모든 기록에 씀) ----------
let me: { name: string; email: string } = { name: "", email: "" };
let current: Dept = "콘텐츠운영";
export const setSession = (u: { name: string; email: string }, d: Dept) => { me = { name: u.name, email: u.email }; current = d; };
export const setCurrentDept = (d: Dept) => { current = d; };
export const currentDept = () => current;
export async function actor() {
  if (!me.name) {
    try { me = { ...me, name: (await withTimeout(getUser(), 5000)).fullName || "사용자" }; } catch { me = { ...me, name: "사용자" }; }
  }
  return me;
}

// ActivityLog 공통 칸: 실제 로그인 사용자 이름·이메일, 부서
export async function logFields(dept?: Dept | "공통", onBehalf?: boolean): Promise<Partial<ActivityLogWrite>> {
  const a = await actor();
  return { Actor: a.name, ActorEmail: a.email || undefined, Department: choiceOf(dept ?? current), ...(onBehalf ? { OnBehalf: true } : {}) };
}

// ---------- 부서 구성원 ----------
function toMember(it: unknown): Member {
  const r = rowOf(it);
  const dd = val(r.DefaultDepartment);
  return {
    id: Number(r.ID),
    name: String(r.Title ?? ""),
    email: String(r.MemberEmail ?? "").trim().toLowerCase(),
    objectId: String(r.MemberObjectId ?? "") || undefined,
    depts: multi(r.Departments).filter(isDept),
    defaultDept: isDept(dd) ? dd : undefined,
    fabrikamEmpId: String(r.FabrikamEmpId ?? ""),
    type: val(r.MemberType) === "공용메일함" ? "공용메일함" : "구성원",
    active: r.IsActive !== false,
    source: val(r.Source) || "수동",
    note: String(r.MemberNote ?? ""),
    modified: stamp(r.Modified),
    editor: String((r.Editor as { DisplayName?: string } | undefined)?.DisplayName ?? ""),
  };
}

export async function loadMembers(): Promise<Member[]> {
  const d = ok(await SharePointService.GetItems(SITE_URL, MEMBERS, undefined, undefined, 2000), "DeptMembers");
  return (d?.value ?? []).map(toMember).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "ko"));
}

function memberBody(m: Member): Row {
  return {
    Title: m.name.trim(),
    MemberEmail: m.email.trim().toLowerCase(),
    Departments: m.depts.map((v) => ({ Value: v })),
    DefaultDepartment: choiceOf(m.depts.length > 1 ? m.defaultDept ?? m.depts[0] : m.depts[0]),
    FabrikamEmpId: (m.fabrikamEmpId ?? "").trim(),
    MemberType: choiceOf(m.type),
    IsActive: m.active,
    Source: choiceOf(m.source || "수동"),
    MemberNote: m.note ?? "",
    ...(m.objectId ? { MemberObjectId: m.objectId } : {}),
  };
}

const MEMBER_FIELDS: [keyof Member, string][] = [
  ["name", "이름"], ["email", "이메일"], ["depts", "부서"], ["defaultDept", "기본 부서"], ["fabrikamEmpId", "Fabrikam 월드ID"],
  ["type", "구분"], ["active", "사용"], ["note", "메모"],
];
const show = (v: unknown) => (v == null || v === "" ? "(빈 값)" : Array.isArray(v) ? v.join("+") || "(빈 값)" : v === true ? "예" : v === false ? "아니요" : String(v));
export function memberDiff(a: Member | null, b: Member): string[] {
  if (!a) return [`새로 등록 (${b.depts.join("+")}${b.fabrikamEmpId ? `, 월드ID ${b.fabrikamEmpId}` : ""})`];
  return MEMBER_FIELDS.filter(([k]) => show(a[k]) !== show(b[k])).map(([k, l]) => `${l} ${show(a[k])} → ${show(b[k])}`);
}

async function memberLog(name: string, detail: string): Promise<LogEntry> {
  const f = await logFields("공통");
  const log = ok(await ActivityLogService.create({ Title: `${MEMBER_LOG} ${name}`, ...f, Detail: detail } as ActivityLogWrite), "ActivityLog 기록");
  return { text: log.Detail ?? detail, meta: `${stamp(log.Created)} · ${personName({ name: log.Actor ?? f.Actor, email: log.ActorEmail ?? f.ActorEmail })}`, dept: "공통" };
}

export async function saveMember(before: Member | null, after: Member): Promise<{ member: Member; log: LogEntry }> {
  const body = memberBody(after);
  const saved = before?.id
    ? ok(await SharePointService.PatchItem(SITE_URL, MEMBERS, before.id, body), `${after.name} 저장`)
    : ok(await SharePointService.PostItem(SITE_URL, MEMBERS, body), `${after.name} 등록`);
  const log = await memberLog(after.name, `${after.name}: ${memberDiff(before, after).join(", ")}`);
  const m = toMember(saved);
  return { member: m.id ? { ...after, ...m, objectId: m.objectId ?? after.objectId } : after, log };
}

// ---------- 등록 요청 (DeptAccessLog) ----------
function emailOfAuthor(r: Row): string {
  const a = r.Author as { Email?: string; Claims?: string } | undefined;
  const claims = a?.Claims ?? (r["Author#Claims"] as string | undefined) ?? "";
  return (a?.Email || claims.split("|").pop() || "").trim().toLowerCase();
}

function toRequest(it: unknown): AccessRequest {
  const r = rowOf(it);
  return {
    id: Number(r.ID),
    name: String(r.Title ?? ""),
    email: emailOfAuthor(r),
    objectId: String(r.AccessObjectId ?? ""),
    dept: val(r.RequestDept) || "모름",
    note: String(r.RequestNote ?? ""),
    status: val(r.RequestStatus) || "대기",
    created: stamp(r.Created),
  };
}

export async function loadRequests(): Promise<AccessRequest[]> {
  let d = await SharePointService.GetItems(SITE_URL, ACCESS, "EntryType eq '등록요청'", "ID desc", 500);
  // 선택형 필터를 커넥터가 못 받으면 최근 항목을 읽어 화면에서 거름
  if (!d.success) d = await SharePointService.GetItems(SITE_URL, ACCESS, undefined, "ID desc", 2000);
  return (ok(d, "DeptAccessLog")?.value ?? []).filter((it) => val(rowOf(it).EntryType) === "등록요청").map(toRequest);
}

export async function requestAccess(u: { name: string; objectId: string }, dept: string, note: string) {
  ok(await SharePointService.PostItem(SITE_URL, ACCESS, {
    Title: u.name || "이름 없음", AccessObjectId: u.objectId, EntryType: choiceOf("등록요청"),
    RequestDept: choiceOf(dept), RequestNote: note, RequestStatus: choiceOf("대기"),
  }), "등록 요청");
}

export async function myPendingRequest(objectId: string): Promise<AccessRequest | undefined> {
  if (!objectId) return undefined;
  try { return (await loadRequests()).find((r) => r.objectId === objectId && r.status === "대기"); } catch { return undefined; }
}

export async function approveRequest(req: AccessRequest, m: Member) {
  const r = await saveMember(null, { ...m, objectId: req.objectId || undefined });
  ok(await SharePointService.PatchItem(SITE_URL, ACCESS, req.id, { RequestStatus: choiceOf("등록완료") }), "요청 처리");
  return r;
}

export async function rejectRequest(req: AccessRequest, reason: string) {
  ok(await SharePointService.PatchItem(SITE_URL, ACCESS, req.id, { RequestStatus: choiceOf("반려") }), "요청 처리");
  return memberLog(req.name, `${req.name}(${req.email || "이메일 모름"}) 등록 요청 반려${reason ? ` · ${reason}` : ""}`);
}

// ---------- 부서 판단 ----------
export type Resolved =
  | { kind: "ok"; user: UserInfo; members: Member[] }
  | { kind: "notin"; user: { name: string; email: string; objectId: string }; reason: string };

// 로그인 이메일: getUser() 에는 이메일이 없어 DeptAccessLog 에 접속확인 1건을 만들고 작성자 이메일을 읽음 (세션당 1번)
async function loginEmail(name: string, objectId: string): Promise<string> {
  const key = `fabrikam.email.${objectId}`;
  const cached = sessionStorage.getItem(key);
  if (cached) return cached;
  const made = rowOf(ok(await SharePointService.PostItem(SITE_URL, ACCESS, {
    Title: name || "접속", AccessObjectId: objectId, EntryType: choiceOf("접속확인"),
  }), "DeptAccessLog 접속 확인"));
  let email = emailOfAuthor(made);
  if (!email && made.ID) {
    const g = await SharePointService.GetItem(SITE_URL, ACCESS, Number(made.ID));
    if (g.success) email = emailOfAuthor(rowOf(g.data));
  }
  if (!email) throw new Error("로그인 계정의 이메일을 확인하지 못했습니다");
  sessionStorage.setItem(key, email);
  return email;
}

export async function resolveDepartments(): Promise<Resolved> {
  if (DEMO === "fail") throw new Error("데모: 연결 실패");
  if (DEMO === "notin") return { kind: "notin", user: { name: "홍길동(데모)", email: "hong.demo@mock.local", objectId: "mock-oid-hong" }, reason: "명단에 없음" };
  const u = await withTimeout(getUser(), 8000);
  const name = u.fullName || "";
  const objectId = u.objectId || "";
  const members = await withTimeout(loadMembers(), 20000);
  const people = members.filter((m) => m.type === "구성원");
  const pick = (ms: Member[]) => ms.find((m) => m.active) ?? ms[0];
  let m = objectId ? pick(people.filter((x) => x.objectId === objectId)) : undefined;
  let email = m?.email ?? "";
  if (!m) {
    email = await withTimeout(loginEmail(name, objectId), 15000);
    m = pick(people.filter((x) => sameMail(x.email, email)));
    // 첫 로그인: 명단 행에 계정 연결 ID 기록 (실패해도 진행)
    if (m?.id && objectId && m.active) SharePointService.PatchItem(SITE_URL, MEMBERS, m.id, { MemberObjectId: objectId }).catch(() => undefined);
  }
  const base = { name: name || m?.name || "", email, objectId };
  if (!m) return { kind: "notin", user: base, reason: "명단에 없음" };
  if (!m.active) return { kind: "notin", user: base, reason: "사용 중지된 계정" };
  if (!m.depts.length) return { kind: "notin", user: base, reason: "부서가 비어 있음" };
  return { kind: "ok", user: { ...base, depts: m.depts, defaultDept: m.defaultDept, fabrikamEmpId: m.fabrikamEmpId, memberId: m.id }, members };
}

export const mockResolved = (): Resolved => ({ kind: "ok", user: MOCK_USER, members: MOCK_MEMBERS });

// 두 부서 소속: 지난번 고른 부서(브라우저 저장) → 기본 부서 → 첫 부서
const DEPT_KEY = "fabrikam.dept";
export function startDept(u: UserInfo): Dept {
  const saved = localStorage.getItem(DEPT_KEY);
  if (isDept(saved) && u.depts.includes(saved)) return saved;
  if (u.defaultDept && u.depts.includes(u.defaultDept)) return u.defaultDept;
  return u.depts[0];
}
export const rememberDept = (d: Dept) => localStorage.setItem(DEPT_KEY, d);

// ---------- 기준정보 알림 (MasterUploads, B 세션이 만드는 업로드 기록) ----------
// 운영계획: 기준정보 화면과 같은 planNeed 규칙 (업로드 알림 대상 주차가 밀렸을 때). 실적: COS D-1 기준 (salesLagText)
export interface MasterUpload { kind: string; dept: string; yearWeek: string; dataEnd: string; status: string }
export type RemindAt = { day: number; time: string };
const nowHHMM = (d = new Date()) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

export function masterAlerts(rows: MasterUpload[], today: string, remind: RemindAt = remindConfig(), hhmm = nowHHMM()): Tag[] {
  const live = rows.filter((r) => r.status !== "취소");
  if (!live.length) return [];
  const out: Tag[] = [];
  const need = planNeed(live, today, hhmm, remind.day, remind.time);
  if (need.overdue) out.push({ tone: "t-amb", text: `${planWeekLabel(need)} 운영계획이 아직 없습니다${need.latest ? ` (마지막 ${need.latest})` : ""}` });
  const end = live.filter((r) => r.kind === "실적" && r.dataEnd).map((r) => r.dataEnd).sort().pop();
  if (end) {
    const lag = salesLagText(end, today);
    if (lag) out.push({ tone: "t-amb", text: lag });
  } else out.push({ tone: "t-amb", text: "실적 업로드 기록이 없습니다" });
  return out;
}

export async function loadMasterAlerts(dept: Dept, today: string, remind?: RemindAt): Promise<Tag[]> {
  try {
    const d = await SharePointService.GetItems(SITE_URL, UPLOADS, undefined, "ID desc", 300);
    if (!d.success) return [];
    const rows = (d.data?.value ?? []).map(rowOf).map((r): MasterUpload => ({
      kind: val(r.DataKind), dept: val(r.Department) || "공통", yearWeek: String(r.YearWeek ?? ""),
      dataEnd: String(r.DataEnd ?? "").slice(0, 10), status: val(r.UploadStatus),
    })).filter((r) => r.dept === "공통" || r.dept === dept);
    return masterAlerts(rows, today, remind);
  } catch {
    return [];
  }
}

// 목업: 운영계획은 지난주까지만, 실적은 15일 전 → 알림 2건
export const MOCK_UPLOADS: MasterUpload[] = [
  { kind: "운영계획", dept: "공통", yearWeek: isoWeek(new Date(Date.parse(TODAY) - 7 * 86400000).toISOString().slice(0, 10)), dataEnd: "", status: "반영" },
  { kind: "실적", dept: "공통", yearWeek: "", dataEnd: new Date(Date.parse(TODAY) - 15 * 86400000).toISOString().slice(0, 10), status: "반영" },
];
