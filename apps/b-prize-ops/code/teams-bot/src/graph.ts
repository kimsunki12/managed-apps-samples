import { DEPTS, isDept, splitKeys, type EventData, type SiteRow, type Status } from './model.js';

const SITE_ID =
  process.env.SP_SITE_ID ??
  'contosocdx.sharepoint.com,<ID_029>,<ID_030>';
const GRAPH = 'https://graph.microsoft.com/v1.0';

let cached: { value: string; exp: number } | null = null;

async function token(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.value;
  const { TENANT_ID, CLIENT_ID, CLIENT_SECRET } = process.env;
  if (!TENANT_ID || !CLIENT_ID || !CLIENT_SECRET) throw new Error('TENANT_ID / CLIENT_ID / CLIENT_SECRET not set');
  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error(`token request failed: ${res.status}`);
  const j: any = await res.json();
  cached = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cached.value;
}

export async function graph<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${GRAPH}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
    if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    throw new Error(`graph ${init.method ?? 'GET'} ${path.split('?')[0]} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}

const listPath = (list: string) => `/sites/${SITE_ID}/lists/${list}/items`;

// hyperlink columns come back as { Url, Description }
const linkUrl = (v: any): string => (v && typeof v === 'object' ? String(v.Url ?? '') : v ? String(v) : '');

// date-only columns arrive as 'YYYY-MM-DD' or as midnight in some UTC offset
const toDay = (v: unknown): string => {
  if (!v) return '';
  const s = String(v);
  if (!s.includes('T')) return s.slice(0, 10);
  const d = new Date(s);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const COLUMNS = [
  'MovieTitle', 'PrizeName', 'Quantity', 'StartDate', 'EndDate', 'Distributor', 'Shipper', 'RemainingItem',
  'PrizeNo', 'MaxPerCustomerDaily', 'MaxPerCustomer', 'CertClub', 'UntilExhausted', 'PrizeDesc', 'CustomerNotice',
];

// choice columns come back as a string (Graph) or { Value } (connector); multi choice as an array
const text = (v: any): string => (v == null ? '' : typeof v === 'object' && 'Value' in v ? String(v.Value ?? '') : String(v));
const many = (v: any): string[] =>
  v == null || v === '' ? [] : (Array.isArray(v) ? v.map(text) : String(v).split(/[;,#\n]+/)).map((s) => s.trim()).filter(Boolean);
const lower = (s: unknown) => String(s ?? '').trim().toLowerCase();

// person columns: one person -> `AssigneeLookupId: "7"`; several people -> `Assignees: [{ LookupId, LookupValue, Email }]`
// (the multi-person shape is checked once the column exists; plain ids are accepted too)
function people(f: any, name: string): { ids: number[]; emails: string[] } {
  const ids: number[] = [];
  const emails: string[] = [];
  const add = (x: any) => {
    if (x == null || x === '') return;
    if (typeof x === 'object') {
      const id = Number(x.LookupId ?? x.lookupId);
      if (Number.isInteger(id) && id > 0) ids.push(id);
      const m = x.Email ?? x.EMail ?? x.email;
      if (m) emails.push(lower(m));
      return;
    }
    for (const s of String(x).split(/[;,#\s]+/)) {
      const id = Number(s);
      if (s && Number.isInteger(id) && id > 0) ids.push(id);
    }
  };
  for (const v of [f[`${name}LookupId`], f[name]]) (Array.isArray(v) ? v : [v]).forEach(add);
  return { ids: [...new Set(ids)], emails: [...new Set(emails)] };
}

export function toEvent(item: any): EventData {
  const f = item.fields ?? {};
  const fields: Record<string, string> = {};
  for (const k of COLUMNS) {
    const v = f[k];
    fields[k] = v == null ? '' : k === 'StartDate' || k === 'EndDate' ? toDay(v) : String(v);
  }
  if (!fields.MovieTitle) fields.MovieTitle = f.Title ?? '';
  const main = people(f, 'Assignee');
  const team = people(f, 'Assignees');
  return {
    id: Number(item.id ?? f.id),
    title: fields.MovieTitle,
    prize: fields.PrizeName,
    start: fields.StartDate,
    end: fields.EndDate || fields.StartDate,
    qty: fields.Quantity ? Number(fields.Quantity) : null,
    type: f.EventType ?? '전사대상',
    status: (f.Status ?? '메일수신') as Status,
    mailCount: Math.max(splitKeys(f.SourceMailIds).length, 1),
    lastError: f.LastError ? String(f.LastError) : '',
    cosNo: f.COSEventNo ? String(f.COSEventNo) : '',
    guideUrl: linkUrl(f.GuideImageUrl),
    department: text(f.Department),
    assigneeId: main.ids[0] ?? null,
    assigneeIds: [...new Set([...main.ids, ...team.ids])],
    assigneeEmails: [...new Set([...main.emails, ...team.emails])],
    fields,
  };
}

export async function getEvent(id: number): Promise<EventData | null> {
  try {
    return toEvent(await graph(`${listPath('Events')}/${id}?$expand=fields`));
  } catch (e: any) {
    if (String(e.message).includes('-> 404')) return null;
    throw e;
  }
}

async function listAll(list: string, filter?: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | undefined = `${listPath(list)}?$expand=fields&$top=500${filter ? `&$filter=${encodeURIComponent(filter)}` : ''}`;
  while (url) {
    const j: any = await graph(url.startsWith('http') ? url.slice(GRAPH.length) : url, {
      headers: { Prefer: 'HonorNonIndexedQueriesWarningMayFailRandomly' },
    });
    out.push(...j.value);
    url = j['@odata.nextLink'];
  }
  return out;
}

// AllocationRules is split per department (key = Department + Title, 설계안 5.4). Rules are read with the event's department;
// '미지정' or empty uses the 콘텐츠운영 rules (same as the mail skill). A sheet with no Department values at all is the old single set.
const rulesCache = new Map<string, { at: number; rules: Record<string, string> }>();
export async function getRules(department?: string): Promise<Record<string, string>> {
  const dept = isDept(department) ? String(department) : DEPTS[0];
  const hit = rulesCache.get(dept);
  if (hit && Date.now() - hit.at < 60_000) return hit.rules;
  const all = await listAll('AllocationRules');
  const split = all.some((it) => text(it.fields?.Department));
  const rows = split ? all.filter((it) => text(it.fields?.Department) === dept) : all;
  if (split && !rows.length) throw new Error(`AllocationRules: ${dept} 부서 규칙이 없습니다`);
  if (!split) console.warn('AllocationRules: Department 값이 없는 예전 규칙을 그대로 씁니다');
  const rules: Record<string, string> = {};
  const dup = new Set<string>();
  for (const it of rows) {
    const title = String(it.fields?.Title ?? '');
    if (title in rules) dup.add(title);
    rules[title] = it.fields?.RuleValue ?? '';
  }
  if (dup.size) {
    throw new Error(`AllocationRules: 같은 이름 규칙이 두 개 이상 있습니다 (${split ? dept : 'Department 조건 없음'}): ${[...dup].join(', ')}`);
  }
  rulesCache.set(dept, { at: Date.now(), rules });
  return rules;
}

// required columns before approving: 정보 입력 -> 배분요청, 배분 검수 -> COS등록 (type specific rule wins)
export async function requiredFor(stage: 'alloc' | 'cos', type?: string, department?: string): Promise<string[]> {
  const rules = await getRules(department);
  const base = stage === 'alloc' ? 'REQUIRED_배분요청' : 'REQUIRED_COS등록';
  return splitKeys((type && rules[`${base}_${type}`]) || rules[base]);
}

export async function missingFor(e: EventData, stage: 'alloc' | 'cos', fields = e.fields): Promise<string[]> {
  const req = await requiredFor(stage, e.type, e.department);
  return req.filter((k) => (k === 'EventType' ? !e.type : !(fields[k] ?? '').trim()));
}

// DeptMembers (설계안 2.3): who belongs to which department, their sign-in e-mail / object id and Fabrikam employee id
export type DeptMember = {
  name: string;
  email: string;
  objectId: string;
  departments: string[];
  defaultDept: string;
  empId: string;
  type: string;
  active: boolean;
};

let membersCache: { at: number; rows: DeptMember[] } | null = null;
export async function getDeptMembers(): Promise<DeptMember[]> {
  if (membersCache && Date.now() - membersCache.at < 60_000) return membersCache.rows;
  const rows = (await listAll('DeptMembers')).map((it): DeptMember => {
    const f = it.fields ?? {};
    const active = f.IsActive;
    return {
      name: text(f.Title),
      email: lower(text(f.MemberEmail)),
      objectId: lower(text(f.MemberObjectId)),
      departments: many(f.Departments),
      defaultDept: text(f.DefaultDepartment),
      empId: text(f.FabrikamEmpId).trim(),
      type: text(f.MemberType) || '구성원',
      active: active == null || active === '' || active === true || ['true', '1', '예', 'yes'].includes(lower(active)),
    };
  });
  membersCache = { at: Date.now(), rows };
  return rows;
}

// person column ids point at the site's User Information List; EMail is the sign-in mail (UserName is the UPN)
const userCache = new Map<number, string>();
export async function userEmail(lookupId: number): Promise<string> {
  const hit = userCache.get(lookupId);
  if (hit) return hit;
  try {
    const it: any = await graph(`/sites/${SITE_ID}/lists/${encodeURIComponent('User Information List')}/items/${lookupId}?$expand=fields`);
    const email = lower(it.fields?.EMail || it.fields?.UserName || '');
    if (email) userCache.set(lookupId, email);
    return email;
  } catch (err) {
    console.warn(`user lookup failed (${lookupId}): ${(err as Error).message}`);
    return '';
  }
}

// e-mails of the main assignee and the co-assignees
export async function assigneeEmailsOf(e: EventData): Promise<string[]> {
  const out = new Set(e.assigneeEmails);
  for (const id of e.assigneeIds) {
    const m = await userEmail(id);
    if (m) out.add(m);
  }
  return [...out];
}

// status and the other columns go in one update so the SharePoint trigger fires once (same as saveEvent in the app)
export async function updateEvent(id: number, fields: Record<string, unknown>): Promise<void> {
  await graph(`${listPath('Events')}/${id}/fields`, { method: 'PATCH', body: JSON.stringify(fields) });
}

export type LogRow = {
  eventId: number;
  actor: string;
  from: string;
  to: string;
  detail: string;
  // columns added with the department schema (설계안 5.2); left out when unknown
  department?: string;
  actorEmail?: string;
  onBehalf?: boolean;
};

export async function addActivityLog(row: LogRow): Promise<void> {
  const base = {
    Title: `${row.eventId} ${row.detail}`.slice(0, 250),
    EventId: row.eventId,
    Actor: row.actor,
    FromStatus: row.from,
    ToStatus: row.to,
    Detail: row.detail,
  };
  // ActivityLog.Department choices are 콘텐츠운영, IMC, 공통 -> a '미지정' event leaves it empty
  const extra: Record<string, unknown> = {};
  if (isDept(row.department)) extra.Department = row.department;
  if (row.actorEmail) extra.ActorEmail = row.actorEmail;
  if (row.onBehalf != null) extra.OnBehalf = row.onBehalf;
  try {
    await graph(listPath('ActivityLog'), { method: 'POST', body: JSON.stringify({ fields: { ...base, ...extra } }) });
  } catch (err) {
    // a site without the new columns rejects them with 400: keep the old row rather than losing the log
    if (!Object.keys(extra).length || !String((err as Error).message).includes('-> 400')) throw err;
    console.warn(`activity log without department columns (${row.eventId}): ${(err as Error).message}`);
    await graph(listPath('ActivityLog'), { method: 'POST', body: JSON.stringify({ fields: base }) });
  }
}

// retry goes back to the step that failed: the last log row that moved this event into 오류
export async function retryTarget(eventId: number): Promise<Status> {
  const rows = await listAll('ActivityLog', `fields/EventId eq ${eventId}`);
  const hit = rows
    .sort((a, b) => Number(b.id) - Number(a.id))
    .find((r) => r.fields.ToStatus === '오류' && r.fields.FromStatus && r.fields.FromStatus !== '오류');
  return (hit?.fields.FromStatus as Status) ?? '정보입력대기';
}

// the region shown on the card is the sales team, same as the region table in the app
export async function getSites(eventId: number): Promise<SiteRow[]> {
  const items = await listAll('EventSites', `fields/EventId eq ${eventId}`);
  return items
    .map((it): SiteRow => {
      const f = it.fields;
      return {
        id: Number(it.id),
        name: f.Title ?? '',
        code: f.SiteCode ? String(f.SiteCode) : '',
        team: f.SalesTeam ?? '',
        draft: Number(f.DraftQty ?? 0),
        final: f.FinalQty == null ? null : Number(f.FinalQty),
        region: f.SalesTeam || '기타',
      };
    })
    .sort((a, b) => a.id - b.id);
}
