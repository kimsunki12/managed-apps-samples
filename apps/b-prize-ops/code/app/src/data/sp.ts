import { parseCsv, pickWeekFile, type SalesRow } from "../lib/allocate";
import { addDays, ymd } from "../lib/upload/normalize";
import { ActivityLogService } from "../../generated/services/ActivityLogService";
import { AllocationRulesService } from "../../generated/services/AllocationRulesService";
import { EventsService } from "../../generated/services/EventsService";
import { IntakeMailsService } from "../../generated/services/IntakeMailsService";
import { TheatersService } from "../../generated/services/TheatersService";
import { SharePointService } from "../../generated/services/SharePointService";
import { EventSitesService } from "../../generated/services/EventSitesService";
import { EventMoviesService } from "../../generated/services/EventMoviesService";
import type { TheatersRead, TheatersWrite } from "../../generated/models/TheatersModel";
import type { AllocationRulesRead } from "../../generated/models/AllocationRulesModel";
import type { AssigneeValue, EventsRead, EventsWrite } from "../../generated/models/EventsModel";
import type { IntakeMailsRead } from "../../generated/models/IntakeMailsModel";
import type { ActivityLogRead, ActivityLogWrite } from "../../generated/models/ActivityLogModel";
import type { AllocRow, Dept, EventDept, EventType, LogEntry, Mail, MovieRow, Person, PrizeEvent, RuleRow, Status, Tag, Theater } from "../types";
import { ALL_FIELDS, FIELD_BY_KEY, splitKeys } from "./fields";
import { MOCK_RULES } from "./mock";
import { MEMBER_LOG, SITE_URL, actor, currentDept, logFields, personOf } from "./dept";
import { deptOf, isDept, isoWeek, makeEventKey, personName, rekey } from "../lib/deptKey";

const pad = (x: number) => String(x).padStart(2, "0");
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// SharePoint 날짜 전용 컬럼은 'YYYY-MM-DD' 또는 UTC 시각으로 올 수 있음 → 로컬 날짜로
const toDay = (v?: string) => (!v ? "" : v.includes("T") ? localDate(new Date(v)) : v.slice(0, 10));

function unwrap<T>(r: { success: boolean; data: T; error?: unknown }, what: string): T {
  if (!r.success) throw new Error(`${what}: ${(r.error as Error | undefined)?.message ?? "실패"}`);
  return r.data;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("응답 시간 초과")), ms))]);
}

function fieldsOf(r: EventsRead): Record<string, string> {
  const raw = r as unknown as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of ALL_FIELDS) {
    const v = f.key === "RemainingItem" ? r.RemainingItem?.Value : raw[f.key];
    out[f.key] = v == null ? "" : f.kind === "date" ? toDay(String(v)) : String(v);
  }
  if (!out.MovieTitle) out.MovieTitle = r.Title ?? "";
  return out;
}

function noteOf(status: Status, r: EventsRead): Tag | undefined {
  if (status === "오류" && r.LastError) return { tone: "t-amb", text: `⚠ ${r.LastError.slice(0, 60)}` };
  if (status === "완료" && r.COSEventNo) return { tone: "t-ok", text: `COS ${r.COSEventNo}` };
  return undefined;
}

// 선택형(Choice) 컬럼은 {Value} 객체로 보내야 함. 문자열을 보내면 커넥터가 값을 비움
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const choice = (v: string | null | undefined): any => (v ? { Value: v } : null);

const person = (p?: AssigneeValue | null): Person | null =>
  p && (p.Email || p.DisplayName) ? { name: p.DisplayName ?? "", email: (p.Email ?? p.Claims?.split("|").pop() ?? "").toLowerCase() } : null;

// 정정 메일 칼럼 (CorrectionNote 여러 줄 텍스트 · CorrectionPending 예/아니요). 칼럼이나 생성 모델에 없으면 undefined
function correctionOf(r: EventsRead): Pick<PrizeEvent, "correction" | "correctionPending"> {
  const x = r as unknown as Record<string, unknown>;
  return {
    correction: typeof x.CorrectionNote === "string" && x.CorrectionNote.trim() ? x.CorrectionNote : undefined,
    correctionPending: x.CorrectionPending == null ? undefined : x.CorrectionPending === true || x.CorrectionPending === "true",
  };
}

export function toEvent(r: EventsRead): PrizeEvent {
  const id = r.ID ?? 0;
  const fields = fieldsOf(r);
  const status = (r.Status?.Value ?? "메일수신") as Status;
  // SourceMailIds = IntakeMails 항목 ID 목록 ("48,52"). '#48'·'메일#48' 로 적힌 값도 번호만 씀
  const mailIds = [...new Set(splitKeys(r.SourceMailIds).map((s) => s.replace(/^(메일\s*)?#\s*/, "")).filter(Boolean))];
  const qty = fields.Quantity ? Number(fields.Quantity) : null;
  return {
    id,
    title: fields.MovieTitle || r.Title,
    prize: fields.PrizeName,
    start: fields.StartDate,
    end: fields.EndDate || fields.StartDate,
    qty,
    type: (r.EventType?.Value ?? "전사대상") as EventType,
    status,
    hue: (id * 47) % 360,
    mails: mailIds.length,
    distributor: fields.Distributor,
    note: noteOf(status, r),
    fields,
    imageUrl: r.PrizeImageUrl || undefined,
    guideUrl: r.GuideImageUrl || undefined,
    missing: splitKeys(r.MissingFields),
    lastError: r.LastError || undefined,
    mailIds,
    // 부서 분리 전 건(Department 빈 값)은 deptOf() 가 콘텐츠운영으로 봄
    dept: (r.Department?.Value || undefined) as EventDept | undefined,
    eventKey: r.EventKey || undefined,
    assignee: person(r.Assignee),
    // 생성 모델은 여러 명 사람 칸을 한 명 타입으로 만들지만 실제 응답은 배열
    assignees: ([] as unknown[]).concat(r.Assignees ?? []).map((p) => person(p as Parameters<typeof person>[0])).filter((p): p is Person => !!p),
    format: r.SpecialFormat?.Value || undefined,
    intakeSource: r.IntakeSource?.Value || undefined,
    closeReason: r.CloseReason || undefined,
    allocQuestions: r.AllocQuestions || undefined,
    // 새 칼럼(생성 모델에 아직 없음)
    specialPrizeMode: (r as unknown as Record<string, { Value?: string } | undefined>).SpecialPrizeMode?.Value || undefined,
    ...correctionOf(r),
  };
}

// 폼 문자열 → SharePoint 쓰기 값. 바뀐 컬럼만 보냄
export function toPatch(before: Record<string, string>, after: Record<string, string>): Partial<EventsWrite> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(after)) {
    if ((before[k] ?? "") === v) continue;
    const kind = FIELD_BY_KEY[k]?.kind;
    if (kind === "num") patch[k] = v.trim() === "" ? null : Number(v.replace(/,/g, ""));
    else if (kind === "bool") patch[k] = v === "true";
    else if (kind === "date") patch[k] = v || null;
    else if (kind === "choice") patch[k] = choice(v);
    else patch[k] = v;
  }
  return patch as Partial<EventsWrite>;
}

const MAIL_RESULT: Record<string, Tag["tone"]> = { 신규: "t-ai", 처리중: "t-ai", 완료: "t-ok", 대상아님: "t-gray", 오류: "t-amb" };

function toMail(m: IntakeMailsRead): Mail {
  const st = m.ProcessStatus?.Value ?? "신규";
  const text = st === "완료" ? m.ProcessNote || "처리 완료" : st === "대상아님" ? "이벤트 무관" : st === "신규" ? "대기" : st === "처리중" ? "분석 중" : `오류${m.ProcessNote ? ` · ${m.ProcessNote}` : ""}`;
  const at = m.ReceivedAt ?? m.Created;
  return {
    id: m.ID,
    status: st,
    time: at ? `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}` : "",
    subject: m.Title,
    result: { tone: MAIL_RESULT[st] ?? "t-gray", text, spin: st === "처리중" },
    messageId: m.MessageId,
    sender: m.Sender,
    attachments: m.AttachmentInfo,
    receivedAt: at,
    dept: (m.Department?.Value || undefined) as EventDept | undefined,
  };
}

// 이벤트의 원본 메일: SourceMailIds 의 IntakeMails 항목 ID로 찾음. Outlook MessageId 로 적힌 값도 맞춰 봄
export const isSourceMail = (m: Mail, ids?: string[]) =>
  !!ids?.length && ((m.id != null && ids.includes(String(m.id))) || (!!m.messageId && ids.includes(m.messageId)));

function toLog(a: ActivityLogRead): LogEntry {
  const move = a.FromStatus || a.ToStatus ? `${a.FromStatus ?? ""} → ${a.ToStatus ?? ""}` : "";
  return {
    text: [a.Detail, move].filter(Boolean).join(" · ") || a.Title,
    meta: `${stamp(a.Created)} · ${personName({ name: a.Actor ?? "", email: a.ActorEmail })}${a.OnBehalf ? " (대신 처리)" : ""}`,
    from: a.FromStatus,
    to: a.ToStatus,
    dept: a.Department?.Value || undefined,
    onBehalf: !!a.OnBehalf,
  };
}

function toTheater(t: TheatersRead): Theater {
  return {
    id: t.ID,
    name: t.Title,
    code: t.SiteCode ?? "",
    fabrikamNo: t.FabrikamSiteNo ?? "",
    kind: t.IsDirect ? "직영" : "위탁",
    team: t.SalesTeam?.Value ?? "",
    region: t.Region ?? "",
    capa: t.Capa ?? "",
    op: t.EventOp?.Value ?? "",
    seats: t.Seats ?? null,
    min: t.MinQty ?? null,
    max: t.MaxQuantity ?? null,
    minEx: t.MinQtyExclusive ?? null,
    maxEx: t.MaxQtyExclusive ?? null,
    note: t.TheaterNote ?? "",
  };
}

// Department 빈 규칙 = 부서 분리(06) 전 한 벌 → 화면은 콘텐츠운영 규칙으로 봄
const toRule = (r: AllocationRulesRead): RuleRow => {
  const d = r.Department?.Value;
  return { id: r.ID, key: r.Title, value: r.RuleValue ?? "", group: r.RuleGroup?.Value ?? "기타", desc: r.RuleDesc ?? "", dept: isDept(d) ? d : undefined };
};

export interface LiveData {
  events: PrizeEvent[];
  mails: Mail[];
  logs: Record<number, LogEntry[]>;
  rules: RuleRow[];
  ruleLog: LogEntry[];
  theaterLog: LogEntry[];
  memberLog: LogEntry[];
  theaters: Theater[];
}

export async function loadAll(): Promise<LiveData> {
  const soft = async <T,>(p: Promise<{ success: boolean; data: T[]; error?: unknown }>, what: string): Promise<T[]> => {
    try { return unwrap(await p, what); } catch (err) { console.warn(err); return []; }
  };
  const [ev, ml, lg, ru, th] = await withTimeout(
    Promise.all([
      EventsService.getAll({ top: 500 }).then((r) => unwrap(r, "Events")),
      soft(IntakeMailsService.getAll({ top: 200 }), "IntakeMails"),
      soft(ActivityLogService.getAll({ top: 1000 }), "ActivityLog"),
      soft(AllocationRulesService.getAll({ top: 500 }), "AllocationRules"),
      soft(TheatersService.getAll({ top: 1000 }), "Theaters"),
    ]),
    20000,
  );
  const logs: Record<number, LogEntry[]> = {};
  const ruleLog: LogEntry[] = [];
  const theaterLog: LogEntry[] = [];
  const memberLog: LogEntry[] = [];
  for (const a of [...lg].sort((x, y) => (x.ID ?? 0) - (y.ID ?? 0))) {
    if (!a.EventId) {
      if (a.Title?.startsWith(RULE_LOG)) ruleLog.unshift(toLog(a));
      else if (a.Title?.startsWith(THEATER_LOG)) theaterLog.unshift(toLog(a));
      else if (a.Title?.startsWith(MEMBER_LOG)) memberLog.unshift(toLog(a));
      continue;
    }
    (logs[a.EventId] ??= []).push(toLog(a));
  }
  const events = [...ev].sort((x, y) => (y.ID ?? 0) - (x.ID ?? 0)).map(toEvent);
  const counts = await siteCounts(events.filter((e) => e.status === "배분안검수").map((e) => e.id)).catch((err) => { console.warn(err); return null; });
  if (counts) for (const e of events) if (counts.has(e.id)) e.siteCount = counts.get(e.id);
  return {
    ruleLog,
    theaterLog,
    memberLog,
    events,
    mails: [...ml].sort((x, y) => (y.ID ?? 0) - (x.ID ?? 0)).map(toMail),
    logs,
    rules: ru.length ? [...ru].sort((x, y) => (x.ID ?? 0) - (y.ID ?? 0)).map(toRule) : MOCK_RULES,
    theaters: th.map(toTheater).sort((x, y) => (y.seats ?? 0) - (x.seats ?? 0)),
  };
}

// 현황판 "극장 0곳" 배지: 건별로 수량이 있는 EventSites 행 수 (FinalQty 0 = 제외는 안 셈)
async function siteCounts(ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>(ids.map((id) => [id, 0]));
  for (let i = 0; i < ids.length; i += 20) {
    const filter = ids.slice(i, i + 20).map((id) => `EventId eq ${id}`).join(" or ");
    const rows = unwrap(await withTimeout(EventSitesService.getAll({ filter, top: 2000 }), 20000), "EventSites");
    for (const r of rows) if (r.EventId != null && out.has(r.EventId) && (r.FinalQty ?? r.DraftQty ?? 0) > 0) out.set(r.EventId, (out.get(r.EventId) ?? 0) + 1);
  }
  return out;
}

// 이벤트 상세를 열 때 읽는 배분안(EventSites)과 대상영화(EventMovies)
export async function loadEventDetail(id: number): Promise<{ sites: AllocRow[]; movies: MovieRow[] }> {
  const filter = `EventId eq ${id}`;
  const [s, m] = await withTimeout(
    Promise.all([
      EventSitesService.getAll({ filter, top: 500 }).then((r) => unwrap(r, "EventSites")),
      EventMoviesService.getAll({ filter, top: 200 }).then((r) => unwrap(r, "EventMovies")),
    ]),
    20000,
  );
  const sites = [...s]
    .sort((x, y) => (x.Rank ?? 999) - (y.Rank ?? 999) || (x.ID ?? 0) - (y.ID ?? 0))
    .map((r): AllocRow => {
      // FinalQty 0 = 실무자 제외. 복원 시 AI안 수량으로 돌아가도록 qty는 DraftQty 유지
      const off = r.FinalQty === 0 && (r.DraftQty ?? 0) > 0;
      return {
        id: r.ID,
        name: r.Title,
        code: r.SiteCode,
        team: r.SalesTeam,
        ai: r.Origin?.Value === "사전합의" && r.Rank == null ? null : r.DraftQty ?? null,
        rank: r.Rank ?? undefined,
        qty: off ? r.DraftQty ?? 0 : r.FinalQty ?? r.DraftQty ?? 0,
        reason: r.Reason ?? "",
        added: r.Origin?.Value === "수동추가",
        off,
        origin: r.Origin?.Value || undefined,
        locked: !!r.Locked || r.Origin?.Value === "사전합의",
      };
    });
  const movies = [...m]
    .sort((x, y) => (x.ID ?? 0) - (y.ID ?? 0))
    .map((r): MovieRow => ({
      id: r.ID,
      on: !r.Excluded,
      code: r.MovieCode ?? "",
      title: r.Title,
      format: r.FormatCode ?? "",
      kind: r.MovieKind ?? "",
      category: r.Category ?? "",
      release: toDay(r.ReleaseDate),
    }));
  return { sites, movies };
}

// 대상영화 체크 = EventMovies.Excluded. COS 등록 스킬은 Excluded 행을 보내지 않음
export async function setMoviesExcluded(changes: { id: number; excluded: boolean }[]) {
  await Promise.all(changes.map((c) =>
    EventMoviesService.update(String(c.id), { Excluded: c.excluded }).then((r) => unwrap(r, "대상영화 저장"))));
}

// 영화상품 API 전까지 담당자가 영화상품번호를 직접 입력 (Fabrikam 11/17 회신: 영화코드는 API 필요)
export async function addMovie(eventId: number, m: { code: string; title: string; format: string }): Promise<MovieRow> {
  const r = unwrap(await EventMoviesService.create({
    Title: m.title, EventId: eventId, MovieCode: m.code, FormatCode: m.format || undefined, Excluded: false,
  }), "대상영화 추가");
  return { id: r.ID, on: true, code: r.MovieCode ?? m.code, title: r.Title ?? m.title, format: r.FormatCode ?? m.format, kind: "", category: "", release: "" };
}

export async function deleteMovie(id: number) {
  await EventMoviesService.delete(String(id));
}

// 기록 작성자 = 부서 판단 때 확인한 로그인 사용자 (dept.ts)
export async function currentUser() {
  return personName(await actor());
}

const RULE_LOG = "규칙 변경";

export async function saveRule(r: RuleRow, value: string) {
  if (r.id == null) throw new Error(`${r.key}: 규칙 ID 없음`);
  unwrap(await AllocationRulesService.update(String(r.id), { RuleValue: value }), `${r.key} 저장`);
  const f = await logFields(r.dept ?? currentDept());
  const log = unwrap(
    await ActivityLogService.create({ Title: `${RULE_LOG} ${r.key}`, ...f, Detail: `${r.key}: ${r.value || "(빈 값)"} → ${value || "(빈 값)"}` } as ActivityLogWrite),
    "ActivityLog 기록",
  );
  return toLog(log);
}

const THEATER_LOG = "기준정보 변경";

export const THEATER_FIELDS: { key: keyof Theater; label: string }[] = [
  { key: "fabrikamNo", label: "COS 극장번호" }, { key: "kind", label: "구분" }, { key: "team", label: "영업팀" }, { key: "region", label: "권역" }, { key: "capa", label: "규모" },
  { key: "op", label: "경품운영" }, { key: "seats", label: "좌석" }, { key: "min", label: "전사 최소" }, { key: "max", label: "전사 최대" },
  { key: "minEx", label: "단독 최소" }, { key: "maxEx", label: "단독 최대" }, { key: "note", label: "비고" },
];

export function theaterDiff(a: Theater, b: Theater) {
  const show = (v: unknown) => (v == null || v === "" ? "(빈 값)" : String(v));
  return THEATER_FIELDS.filter((f) => (a[f.key] ?? "") !== (b[f.key] ?? "")).map((f) => `${f.label} ${show(a[f.key])} → ${show(b[f.key])}`);
}

export async function saveTheater(before: Theater, after: Theater) {
  if (before.id == null) throw new Error(`${before.name}: 극장 ID 없음`);
  const changed = (k: keyof Theater) => (before[k] ?? "") !== (after[k] ?? "");
  const patch: Partial<TheatersWrite> = {};
  if (changed("fabrikamNo")) patch.FabrikamSiteNo = after.fabrikamNo.trim();
  if (changed("kind")) patch.IsDirect = after.kind === "직영";
  if (changed("team")) patch.SalesTeam = choice(after.team);
  if (changed("region")) patch.Region = after.region;
  if (changed("capa")) patch.Capa = after.capa;
  if (changed("op")) patch.EventOp = choice(after.op);
  if (changed("note")) patch.TheaterNote = after.note;
  const nums: [keyof Theater, keyof TheatersWrite][] = [["seats", "Seats"], ["min", "MinQty"], ["max", "MaxQuantity"], ["minEx", "MinQtyExclusive"], ["maxEx", "MaxQtyExclusive"]];
  for (const [k, col] of nums) if (changed(k)) (patch as Record<string, unknown>)[col] = after[k];
  const saved = unwrap(await TheatersService.update(String(before.id), patch), `${before.name} 저장`);
  const f = await logFields("공통");
  const log = unwrap(
    await ActivityLogService.create({ Title: `${THEATER_LOG} ${before.name}`, ...f, Detail: `${before.name}: ${theaterDiff(before, after).join(", ")}` } as ActivityLogWrite),
    "ActivityLog 기록",
  );
  return { theater: saved ? toTheater(saved) : after, log: toLog(log) };
}

export interface SiteEdit {
  base: AllocRow[];
  rows: AllocRow[];
  excluded: Set<number>;
}

const finalOf = (r: AllocRow, off: boolean) => (off ? 0 : r.qty);
const isAgreed = (r: AllocRow) => r.origin === "사전합의";
// 질문 카드로 새로 넣은 AI안 행 (배분 스킬이 만든 행과 같게 저장)
const isNewAi = (r: AllocRow) => r.id == null && !r.added && !isAgreed(r) && r.origin === "AI";
// 질문 카드로 AI안이 바뀐 기존 AI안 행 (DraftQty·Rank·사유·극장이 달라짐). 보통 편집은 AI안 행의 ai·rank·사유를 바꾸지 않음
const isAiRow = (r: AllocRow) => !r.added && !r.locked && !isAgreed(r) && (r.origin ?? "AI") === "AI";
const isRedraft = (r: AllocRow, b?: AllocRow) =>
  !!b && isAiRow(r) && isAiRow(b) && (b.ai !== r.ai || b.rank !== r.rank || b.reason !== r.reason || b.code !== r.code || b.name !== r.name);

// 배분안 변경 요약 (이력·저장 버튼 활성화에 사용). 사전 합의 행은 따로 표시
export function siteDiff({ base, rows, excluded }: SiteEdit): string[] {
  const prev = new Map(base.filter((r) => r.id != null).map((r) => [r.id!, r]));
  const out: string[] = [];
  rows.forEach((r, i) => {
    const off = excluded.has(i);
    if (r.id == null) { if (!off) out.push(`${r.name} ${isAgreed(r) ? "사전 합의" : isNewAi(r) ? "AI안 추가" : "추가"} ${r.qty}`); return; }
    const b = prev.get(r.id);
    const was = b ? finalOf(b, !!b.off) : undefined;
    const now = finalOf(r, off);
    if (b && isAgreed(b) !== isAgreed(r)) { out.push(isAgreed(r) ? `${r.name} 사전 합의 ${now}` : `${r.name} 사전 합의 해제`); return; }
    if (was === now) { if (isAgreed(r) && b && b.reason !== r.reason) out.push(`${r.name} 사전 합의 메모 변경`); return; }
    const tag = isAgreed(r) ? " 사전 합의" : "";
    out.push(off ? `${r.name} 제외` : was === 0 ? `${r.name} 복원 ${now}` : `${r.name}${tag} ${was}→${now}`);
  });
  const kept = new Set(rows.map((r) => r.id));
  base.forEach((r) => { if (r.id != null && !kept.has(r.id)) out.push(`${r.name} 삭제`); });
  return out;
}

// EventSites 반영: 수량=FinalQty, 제외=FinalQty 0(AI안 보존), 추가=Origin 수동추가, 빠진 행=삭제
// 사전 합의 = Origin 사전합의 + Locked (배분 스킬·워크플로가 다시 계산해도 그대로 두고 남은 수량만 배분)
// 질문 카드로 AI안을 바꾸면 새 AI안 행은 Origin AI 로 만들고, 이어 쓰는 행은 DraftQty·Rank·Reason 을 새 값으로 고침
export async function saveSites(eventId: number, edit: SiteEdit, theaters: Theater[]) {
  const { base, rows, excluded } = edit;
  const prev = new Map(base.filter((r) => r.id != null).map((r) => [r.id!, r]));
  const byName = new Map(theaters.map((t) => [t.name, t]));
  const jobs: Promise<unknown>[] = [];
  rows.forEach((r, i) => {
    const off = excluded.has(i);
    const now = finalOf(r, off);
    const agreed = isAgreed(r);
    if (r.id == null) {
      if (off) return;
      const t = byName.get(r.name);
      jobs.push(EventSitesService.create({
        Title: r.name, EventId: eventId, SiteCode: t?.code ?? r.code, SalesTeam: t?.team ?? r.team, FinalQty: now, FirstCome: true,
        ...(agreed
          ? { DraftQty: now, Origin: choice("사전합의"), Locked: true, Reason: r.reason || "사전 합의" }
          : isNewAi(r)
            ? { DraftQty: r.ai ?? now, Origin: choice("AI"), Locked: false, Rank: r.rank, Reason: r.reason }
            : { Origin: choice("수동추가"), Reason: "실무자 추가" }),
      }).then((x) => unwrap(x, `${r.name} 추가`)));
      return;
    }
    const b = prev.get(r.id);
    if (isRedraft(r, b)) {
      jobs.push(EventSitesService.update(String(r.id), {
        Title: r.name, SiteCode: r.code, SalesTeam: r.team, DraftQty: r.ai ?? now, FinalQty: now, Rank: r.rank, Reason: r.reason, Origin: choice("AI"), Locked: false,
      }).then((x) => unwrap(x, `${r.name} 저장`)));
    } else if ((r.added || agreed) && off) {
      jobs.push(EventSitesService.delete(String(r.id)));
    } else if ((b && isAgreed(b) !== agreed) || (agreed && b?.reason !== r.reason)) {
      const patch = agreed
        ? { FinalQty: now, Origin: choice("사전합의"), Locked: true, Reason: r.reason || "사전 합의" }
        : { FinalQty: now, Origin: choice(r.added ? "수동추가" : "AI"), Locked: false, Reason: r.reason };
      jobs.push(EventSitesService.update(String(r.id), patch).then((x) => unwrap(x, `${r.name} 저장`)));
    } else if ((b ? finalOf(b, !!b.off) : undefined) !== now) {
      jobs.push(EventSitesService.update(String(r.id), { FinalQty: now }).then((x) => unwrap(x, `${r.name} 저장`)));
    }
  });
  const kept = new Set(rows.map((r) => r.id));
  base.forEach((r) => { if (r.id != null && !kept.has(r.id)) jobs.push(EventSitesService.delete(String(r.id))); });
  await Promise.all(jobs);
}

// 기록 부서: 건의 부서. 미지정 건은 지금 보고 있는 부서
const logDept = (d?: EventDept): Dept => (isDept(d) ? d : currentDept());

export interface SaveOpts {
  dept?: EventDept;
  // 담당자가 아닌 사람이 처리 → ActivityLog.OnBehalf
  onBehalf?: boolean;
}

// 상태 변경은 다른 컬럼과 한 번에 저장 (트리거 중복 방지)
export async function saveEvent(id: number, patch: Partial<EventsWrite>, from: Status, to: Status | null, detail: string, more?: string, opts?: SaveOpts) {
  const body: Record<string, unknown> = { ...patch };
  for (const k of ["EventType", "Department", "SpecialFormat", "IntakeSource"]) if (typeof body[k] === "string") body[k] = choice(body[k] as string);
  if (to && to !== from) body.Status = choice(to);
  const saved = Object.keys(body).length ? unwrap(await EventsService.update(String(id), body as Partial<EventsWrite>), "Events 저장") : null;
  const f = await logFields(logDept(opts?.dept), opts?.onBehalf);
  const log = unwrap(
    await ActivityLogService.create({ Title: `${id} ${detail}`, EventId: id, ...f, FromStatus: from, ToStatus: to ?? from, Detail: more ? `${detail} · ${more}` : detail } as ActivityLogWrite),
    "ActivityLog 기록",
  );
  return { event: saved ? toEvent(saved) : null, log: toLog(log) };
}

const names = (ps: (Person | null | undefined)[]) => ps.filter(Boolean).map(personName).join(", ") || "없음";

// 주 담당(Assignee) 1명 + 함께 담당(Assignees) 여러 명
export function setAssignees(e: PrizeEvent, main: Person | null, others: Person[], opts?: SaveOpts) {
  const patch = { Assignee: personOf(main), Assignees: others.map(personOf) } as unknown as Partial<EventsWrite>;
  return saveEvent(e.id, patch, e.status, null, "담당자 변경", `주 담당 ${names([main])} · 함께 담당 ${names(others)}`, { dept: e.dept, ...opts });
}

export function closeNA(e: PrizeEvent, reason: string, opts?: SaveOpts) {
  return saveEvent(e.id, { CloseReason: reason }, e.status, "해당없음", "해당 없음으로 종료", reason, { dept: e.dept, ...opts });
}

export const DUP_MSG = "이 부서에 같은 건이 이미 있습니다";

// 같은 이벤트 키(부서|영화|시작일|경품)가 다른 건에 있으면 막음. 덮어쓰지 않음
async function assertNewKey(key: string, selfId: number | null, known: PrizeEvent[]) {
  if (known.some((x) => x.id !== selfId && x.eventKey === key)) throw new Error(DUP_MSG);
  const r = await EventsService.getAll({ filter: `EventKey eq '${key.replace(/'/g, "''")}'`, top: 5 });
  if (r.success && (r.data ?? []).some((x) => x.ID !== selfId)) throw new Error(DUP_MSG);
}

// "우리 부서로 가져오기"(미지정 → 내 부서), "다른 부서로 넘기기": Department 와 EventKey 앞부분을 같이 바꿈
// 넘길 때는 담당자를 비움 (받는 부서가 정함, 가정)
export async function moveDept(e: PrizeEvent, to: Dept, known: PrizeEvent[], why?: string) {
  const from = deptOf(e);
  const key = rekey(e.eventKey, to, e);
  await assertNewKey(key, e.id, known);
  const pull = from === "미지정";
  const patch: Record<string, unknown> = { Department: to, EventKey: key };
  if (!pull) Object.assign(patch, { Assignee: null, Assignees: [] });
  const detail = pull ? `우리 부서로 가져오기 (미지정 → ${to})` : `다른 부서로 넘기기 (${from} → ${to})`;
  return saveEvent(e.id, patch as Partial<EventsWrite>, e.status, null, detail, why, { dept: to });
}

export interface ManualInput {
  title: string;
  prize: string;
  start: string;
  end: string;
  qty: number | null;
  type: EventType;
  distributor: string;
  format?: string;
  note?: string;
  // 처리 화면과 같은 나머지 입력 항목 (Events 컬럼 키 → 폼 문자열)
  fields?: Record<string, string>;
  // 특별관 경품 방식 (SpecialPrizeMode, 칼럼이 없으면 저장 생략)
  specialMode?: string;
}

// 건 추가(수동 등록): 부서 = 지금 부서, IntakeSource 수동등록, 등록한 사람이 주 담당 (가정)
export async function createManualEvent(dept: Dept, x: ManualInput, known: PrizeEvent[]) {
  if (dept === "IMC" && !x.format) throw new Error("IMC 건은 특별관 포맷을 골라 주세요");
  const key = makeEventKey(dept, x.title, x.start, x.prize);
  await assertNewKey(key, null, known);
  const me = await actor();
  // 경품명에 영화명이 이미 들어 있으면 "[영화] 경품" 으로 감싸지 않음 (제목에 영화명이 두 번 나오지 않게)
  const flat = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const title = flat(x.prize).includes(flat(x.title)) ? x.prize.trim() : `[${x.title.trim()}] ${x.prize.trim()}`;
  const extra = toPatch({}, x.fields ?? {}) as Record<string, unknown>;
  const body: Record<string, unknown> = {
    ...extra,
    Title: title, MovieTitle: x.title.trim(), PrizeName: x.prize.trim(),
    StartDate: x.start, EndDate: x.end || x.start, YearWeek: isoWeek(x.start), Distributor: x.distributor.trim(),
    EventKey: key, Status: choice("정보입력대기"), EventType: choice(x.type), Department: choice(dept),
    IntakeSource: choice("수동등록"), SpecialFormat: choice(x.format), Assignee: personOf(me),
    ...(x.qty != null ? { Quantity: x.qty } : {}),
  };
  const saved = unwrap(await EventsService.create(body as unknown as EventsWrite), "건 등록");
  const f = await logFields(dept);
  const log = unwrap(
    await ActivityLogService.create({ Title: `${saved.ID} 수동 등록`, EventId: saved.ID, ...f, ToStatus: "정보입력대기", Detail: `수동 등록${x.note ? ` · ${x.note}` : ""}` } as ActivityLogWrite),
    "ActivityLog 기록",
  );
  return { event: toEvent(saved), log: toLog(log) };
}
const b64ToBytes = (b64: string) => {
  const bin = atob(b64.replace(/^data:[^,]*,/, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

// SharePoint 파일 절대 URL → 사이트 URL + 사이트 기준 경로로 나눠 커넥터로 파일 내용을 읽음 (브라우저 직접 요청은 인증이 막힘)
export async function loadSpFile(url: string): Promise<Uint8Array> {
  const u = new URL(url);
  const parts = decodeURIComponent(u.pathname).split("/").filter(Boolean);
  const cut = parts[0] === "sites" || parts[0] === "teams" ? 2 : 0;
  const dataset = `${u.origin}/${parts.slice(0, cut).join("/")}`.replace(/\/$/, "");
  const path = "/" + parts.slice(cut).join("/");
  const r = await SharePointService.GetFileContentByPath(dataset, path, false);
  if (!r.success) throw new Error(String((r as { error?: { message?: string } }).error?.message ?? "파일을 읽지 못했습니다"));
  const d = r.data as unknown;
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (d instanceof Uint8Array) return d;
  if (d instanceof Blob) return new Uint8Array(await d.arrayBuffer());
  if (typeof d === "string") {
    if (d.startsWith("%PDF")) return Uint8Array.from(d, (c) => c.charCodeAt(0) & 255);
    return /^[A-Za-z0-9+/=\s]+$/.test(d) ? b64ToBytes(d) : new TextEncoder().encode(d);
  }
  const o = d as { $content?: string; content?: string };
  if (o && (o.$content || o.content)) return b64ToBytes((o.$content || o.content) as string);
  throw new Error("알 수 없는 응답 형식");
}
export const loadGuidePdf = loadSpFile;

const imgCache = new Map<string, Promise<ImageBitmap>>();
// blob:/data: URL은 앱 CSP에서 막혀서 비트맵으로 디코딩해 canvas에 그림
export function loadSpImage(url: string): Promise<ImageBitmap> {
  let p = imgCache.get(url);
  if (!p) {
    p = loadSpFile(url).then((b) => createImageBitmap(new Blob([b as BlobPart])));
    p.catch(() => imgCache.delete(url));
    imgCache.set(url, p);
  }
  return p;
}
// 예매실적: SalesData 라이브러리의 가장 최근 CSV (배분 스킬과 같은 파일)
export { SITE_URL };
const SALES_LIB = "/SalesData";
export interface SalesFile { name: string; modified: string; rows: SalesRow[]; warning?: string }

// SalesData 파일 하나. dataType 은 라이브러리 DataType 열(예매실적·상영스케줄·기타), 못 읽으면 빈 값
export interface SalesFileInfo { id?: number; name: string; path: string; modified: string; modifiedIso: string; dataType: string; yearWeek: string }
const cell = (v: unknown) => (v == null ? "" : typeof v === "object" ? String((v as { Value?: unknown }).Value ?? "") : String(v));

/** SalesData 의 파일 목록 (최근 것 먼저). typed = DataType 을 읽었는지 */
export async function listSalesFiles(): Promise<{ files: SalesFileInfo[]; typed: boolean }> {
  const r = await SharePointService.GetFileItems(SITE_URL, SALES_LIB.slice(1), undefined, "Modified desc", 500).catch(() => null);
  const items = r?.success ? r.data?.value : undefined;
  if (items?.length) {
    const files: SalesFileInfo[] = [];
    let typed = false;
    for (const it of items) {
      const x = (it.dynamicProperties ?? it) as Record<string, unknown>;
      if (x["{IsFolder}"] === true) continue;
      const name = cell(x["{FilenameWithExtension}"] ?? x.FileLeafRef ?? x["{Name}"]);
      const full = cell(x["{FullPath}"]) || `${cell(x["{Path}"])}${name}`;
      if ("DataType" in x) typed = true;
      files.push({ id: Number(x.ID ?? x.Id) || undefined, name, path: "/" + full.replace(/^\/+/, ""), modified: stamp(cell(x.Modified)), modifiedIso: cell(x.Modified), dataType: cell(x.DataType), yearWeek: cell(x.YearWeek) });
    }
    return { files: files.sort((a, b) => b.modifiedIso.localeCompare(a.modifiedIso)), typed };
  }
  const folder = await SharePointService.GetFolderMetadataByPath(SITE_URL, SALES_LIB, false);
  if (!folder.success || !folder.data?.Id) throw new Error("SalesData 폴더를 찾지 못했습니다");
  const ls = await SharePointService.ListFolder(SITE_URL, folder.data.Id);
  if (!ls.success) throw new Error("SalesData 목록을 읽지 못했습니다");
  const files = (ls.data ?? [])
    .filter((f) => !f.IsFolder)
    .map((f) => ({ name: f.Name ?? "", path: f.Path ?? "", modified: stamp(f.LastModified), modifiedIso: String(f.LastModified ?? ""), dataType: "", yearWeek: "" }))
    .sort((a, b) => b.modifiedIso.localeCompare(a.modifiedIso));
  return { files, typed: false };
}

// 기준정보_업로드_설계안 6.2: 실적 = DataType 예매실적 CSV. DataType 이 비면 운영계획·일자별 이름이 아닌 CSV (예전 방식)
export const isSalesSummary = (f: SalesFileInfo) =>
  /\.csv$/i.test(f.name) && !/\/원본\//.test(f.path) && (f.dataType ? f.dataType === "예매실적" : !/^(screen_plan_|sales_daily_)/i.test(f.name));

export async function loadLatestSales(): Promise<SalesFile> {
  const { files, typed } = await listSalesFiles();
  let pool = files.filter(isSalesSummary);
  if (!typed) {
    // DataType 을 못 읽으면 기준정보 메뉴에서 취소한 파일을 업로드 기록으로 거름
    const up = await SharePointService.GetItems(SITE_URL, "MasterUploads", undefined, "ID desc", 500).catch(() => null);
    const off = new Set((up?.success ? up.data?.value ?? [] : []).map((it) => (it.dynamicProperties ?? it) as Record<string, unknown>)
      .filter((x) => cell(x.UploadStatus) === "취소").map((x) => "/" + cell(x.StoredFile).replace(/^\/+/, "")));
    pool = pool.filter((f) => !off.has(f.path));
  }
  // 배분과 같은 고르기 (pickWeekFile): 오늘까지 끝나는 실적 중 마지막 날이 가장 늦은 것, sample·test 파일은 실제 파일이 없을 때만
  const pick = pickWeekFile(pool.map((f) => ({ name: f.name, yearWeek: f.yearWeek, modified: f.modifiedIso, f })), "실적", addDays(ymd(new Date()), 1));
  const csv = pick.file?.f;
  if (!csv?.path) throw new Error("SalesData 에 예매실적 CSV 파일이 없습니다");
  const bytes = await loadSpFile(SITE_URL + csv.path);
  return { name: csv.name, modified: csv.modified, rows: parseCsv(new TextDecoder("utf-8").decode(bytes)), ...(pick.warning ? { warning: pick.warning } : {}) };
}