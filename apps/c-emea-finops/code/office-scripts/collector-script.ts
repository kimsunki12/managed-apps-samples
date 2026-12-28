// FinOps collector: HTTP responses in, next HTTP calls (needs: reads and $batch writes) and result out
// Generated file: do not edit. Paste the whole file into the Office Script "FinOps Collector".
// Setup and usage: see Consumption-Central-App-Build-Guide.html
// Code comments are removed (Office Scripts runtime limit: comments before methods).
// Input and output: JSON strings. No external calls (fetch) and no workbook access; the workflow's HTTP nodes do all HTTP.

/** Entry point for Excel "Run script". The calculation is run(input); to move it to a workflow Code node, call run only (workbook is not used) */
async function main(workbook: ExcelScript.Workbook, input: string): Promise<string> {
  return run(input)
}

// ─── Standard functions missing in Office Scripts (TypeScript 4.0, ES2017) ────────────────────
/** Replaces Array.prototype.at (ES2022) */
function arrayAt<T>(list: readonly T[], index: number): T | undefined {
  return list[index < 0 ? list.length + index : index]
}

/** Replaces Object.fromEntries (ES2019) */
function objectFromEntries<T>(entries: Iterable<readonly [PropertyKey, T]>): { [key: string]: T } {
  const out: { [key: string]: T } = {}
  for (const [key, value] of Array.from(entries)) out[String(key)] = value
  return out
}

/** Replaces Array.prototype.flatMap (ES2019); flattens one level only */
function arrayFlatMap<T, U>(list: readonly T[], fn: (value: T, index: number) => U | readonly U[]): U[] {
  const out: U[] = []
  list.forEach((value, index) => {
    const mapped = fn(value, index)
    if (isReadonlyList(mapped)) mapped.forEach((v) => out.push(v))
    else out.push(mapped)
  })
  return out
}
function isReadonlyList<U>(value: U | readonly U[]): value is readonly U[] {
  return Array.isArray(value)
}

// ─── dates ───────────────────────────────────────────────────────────────────
const pad = (n: number) => String(n).padStart(2, '0');
function toIso(d: Date): string {
    return d.toISOString().slice(0, 10);
}
function fromIso(s: string): Date {
    return new Date(`${s}T00:00:00Z`);
}
function addDays(s: string, n: number): string {
    const d = fromIso(s);
    d.setUTCDate(d.getUTCDate() + n);
    return toIso(d);
}
function monthOf(date: string): string {
    return date.slice(0, 7);
}
function addMonths(month: string, n: number): string {
    const [y, m] = month.split('-').map(arg0 => Number(arg0));
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
function daysInMonth(month: string): number {
    const [y, m] = month.split('-').map(arg0 => Number(arg0));
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
const monthStart = (month: string) => `${month}-01`;
const monthEnd = (month: string) => `${month}-${pad(daysInMonth(month))}`;
function minDate(a: string, b: string): string {
    return a < b ? a : b;
}
function eachDay(start: string, end: string): string[] {
    const out: string[] = [];
    for (let d = start; d <= end; d = addDays(d, 1))
        out.push(d);
    return out;
}
const BILLING_LAG_DAYS = 1;

// ─── countries ───────────────────────────────────────────────────────────────
type CountryCode = string;
interface Country {
    code: CountryCode;
    name: string;
    color: string;
}
interface EntityConfig {
    code: string;
    name?: string;
    domains?: readonly string[];
    subscriptionIds?: readonly string[];
}
const PALETTE = [
    '#2b4acb', '#e8a317', '#17a398', '#8e5cf0', '#e5524f', '#3d8bd9',
    '#c2410c', '#0f766e', '#a21caf', '#65a30d', '#be123c', '#0369a1',
    '#b45309', '#4d7c0f', '#7c3aed', '#0e7490', '#9f1239', '#475569',
];
const ENTITY_CODE_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;
const RESERVED_ENTITY_CODES: readonly string[] = ['ALL', 'ALLORG', 'ENTITIES', 'INPUTS'];
function entityCodeProblem(code: string): string | undefined {
    if (!ENTITY_CODE_PATTERN.test(code))
        return `"${code}" is not a valid code — use 2–10 capital letters or digits, starting with a letter (e.g. ENT1)`;
    if (RESERVED_ENTITY_CODES.includes(code))
        return `"${code}" is reserved — choose another code`;
    return undefined;
}
const COUNTRIES: Country[] = [];
const COUNTRY_CODES: CountryCode[] = [];
const COUNTRY_BY_CODE: Record<CountryCode, Country> = {};
function isCountryCode(v: unknown): v is CountryCode {
    return typeof v === 'string' && COUNTRY_CODES.includes(v);
}
const tokens = (s: string) => s.toUpperCase().split(/[^A-Z0-9]+/).filter(arg0 => Boolean(arg0));
function countryFromPolicyName(name: string | null | undefined): CountryCode | undefined {
    return name ? tokens(name).find((arg0): arg0 is CountryCode => isCountryCode(arg0)) : undefined;
}
interface CorpDomains {
    domains: readonly string[];
    confirmed?: boolean;
    name?: string;
}
type CorpDomainTable = Partial<Record<CountryCode, CorpDomains>>;
const CORP_DOMAINS: CorpDomainTable = {};
const isConfirmed = (entry: CorpDomains | undefined) => entry !== undefined && entry.confirmed !== false;
function activeCountries(table: CorpDomainTable = CORP_DOMAINS): CountryCode[] {
    const known = COUNTRY_CODES.filter((c) => isConfirmed(table[c]));
    const extra = Object.keys(table).filter((c) => !COUNTRY_CODES.includes(c) && isConfirmed(table[c]));
    return [...known, ...extra];
}
function isActiveCountry(v: unknown, table: CorpDomainTable = CORP_DOMAINS): v is CountryCode {
    return typeof v === 'string' && isConfirmed(table[v]);
}
let entityNumbers: Map<CountryCode, number> | undefined;
function entityNumber(code: CountryCode): number {
    entityNumbers ??= new Map(COUNTRY_CODES.map((c, i) => [c, i + 1]));
    return entityNumbers.get(code) ?? 0;
}
function defaultEntityName(code: CountryCode): string {
    return `Entity ${entityNumber(code)}`;
}
const ENTITY_NAME_MAX = 40;
function normalizeEntityName(raw: unknown): string {
    if (typeof raw !== 'string')
        return '';
    return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ENTITY_NAME_MAX).trim();
}
let customNames: Partial<Record<CountryCode, string>> = {};
let configNames: Partial<Record<CountryCode, string>> = {};
function entityName(code: CountryCode): string {
    return customNames[code] ?? configNames[code] ?? defaultEntityName(code);
}
type TestUserTable = Readonly<Record<string, CountryCode>>;
const mailAddress = (mail: string | null | undefined, upn?: string | null) => (mail?.trim() || upn?.trim() || '').toLowerCase();
function mailDomain(mail: string | null | undefined, upn?: string | null): string | undefined {
    const address = mailAddress(mail, upn);
    const at = address.lastIndexOf('@');
    return (at >= 0 && address.slice(at + 1).trim()) || undefined;
}
const isAddress = (value: string) => value.includes('@');
function addressTable(table: CorpDomainTable = CORP_DOMAINS): TestUserTable {
    const out: Record<string, CountryCode> = {};
    for (const code of Object.keys(table)) {
        const entry = table[code];
        if (!isConfirmed(entry))
            continue;
        for (const raw of entry?.domains ?? []) {
            const a = raw.trim().toLowerCase();
            if (!a || !isAddress(a))
                continue;
            const other = out[a];
            if (other && other !== code)
                throw new Error(`Email address "${a}" is set for both ${other} and ${code} — one address must belong to one entity (FinOps_Entities.EmailDomains)`);
            out[a] = code;
        }
    }
    return out;
}
interface DomainIndex {
    confirmed: ReadonlyMap<string, CountryCode>;
    provisional: ReadonlyMap<string, readonly CountryCode[]>;
}
let domainIndexes = new WeakMap<CorpDomainTable, DomainIndex>();
function domainIndex(table: CorpDomainTable = CORP_DOMAINS): DomainIndex {
    const cached = domainIndexes.get(table);
    if (cached)
        return cached;
    const confirmed = new Map<string, CountryCode>();
    const provisional = new Map<string, CountryCode[]>();
    for (const code of Object.keys(table)) {
        const entry = table[code];
        for (const raw of entry?.domains ?? []) {
            const d = raw.trim().toLowerCase().replace(/^@/, '');
            if (!d || isAddress(d))
                continue;
            if (!isConfirmed(entry)) {
                if (!provisional.get(d)?.includes(code))
                    provisional.set(d, [...(provisional.get(d) ?? []), code]);
                continue;
            }
            const other = confirmed.get(d);
            if (other && other !== code)
                throw new Error(`Mail domain "${d}" is set for both ${other} and ${code} — one domain must belong to one entity (FinOps_Entities.EmailDomains)`);
            confirmed.set(d, code);
        }
    }
    for (const d of Array.from(confirmed.keys()))
        provisional.delete(d);
    const index: DomainIndex = { confirmed, provisional };
    domainIndexes.set(table, index);
    return index;
}
interface MailClass {
    domain?: string;
    corp?: CountryCode;
    unconfirmed?: readonly CountryCode[];
    testUser?: boolean;
}
function classifyMail(mail: string | null | undefined, upn?: string | null, table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): MailClass {
    const domain = mailDomain(mail, upn);
    if (!domain)
        return {};
    const byAddress = testUsers[mailAddress(mail, upn)];
    if (byAddress)
        return isActiveCountry(byAddress, table) ? { domain, corp: byAddress, testUser: true } : { domain, unconfirmed: [byAddress], testUser: true };
    const index = domainIndex(table);
    const corp = index.confirmed.get(domain);
    return corp ? { domain, corp } : { domain, unconfirmed: index.provisional.get(domain) };
}
interface CorpSubscriptionEntry {
    id?: string;
    ids?: readonly string[];
    placeholder?: boolean;
}
type CorpSubscriptionTable = Partial<Record<CountryCode, CorpSubscriptionEntry>>;
function subscriptionIdsOf(entry: CorpSubscriptionEntry | undefined): string[] {
    if (!entry)
        return [];
    return [...(entry.ids ?? []), ...(entry.id === undefined ? [] : [entry.id])].map((s) => String(s).trim().toLowerCase()).filter(arg0 => Boolean(arg0));
}
const CORP_SUBSCRIPTIONS: CorpSubscriptionTable = {};
function withTestSubscriptions(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS, test: CorpSubscriptionTable = {}): CorpSubscriptionTable {
    return Object.keys(test).length ? { ...table, ...test } : table;
}
let subscriptionIndexes = new WeakMap<CorpSubscriptionTable, ReadonlyMap<string, CountryCode>>();
function subscriptionIndex(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): ReadonlyMap<string, CountryCode> {
    const cached = subscriptionIndexes.get(table);
    if (cached)
        return cached;
    const index = new Map<string, CountryCode>();
    for (const code of Object.keys(table)) {
        for (const id of subscriptionIdsOf(table[code])) {
            const other = index.get(id);
            if (other && other !== code)
                throw new Error(`Azure subscription ${id} is set for both ${other} and ${code} — one subscription must belong to one entity (FinOps_Entities.SubscriptionIds)`);
            index.set(id, code);
        }
    }
    subscriptionIndexes.set(table, index);
    return index;
}
function countryFromSubscriptionId(id: string | null | undefined, table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): CountryCode | undefined {
    const key = id?.trim().toLowerCase();
    return key ? subscriptionIndex(table).get(key) : undefined;
}
function placeholderSubscriptions(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): CountryCode[] {
    return Object.keys(table).filter((c) => table[c]?.placeholder === true);
}
function splitList(text: unknown): string[] {
    if (Array.isArray(text))
        return [...Array.from(new Set(arrayFlatMap(text, (t: unknown) => splitList(t))))];
    if (typeof text !== 'string')
        return [];
    return [...Array.from(new Set(text.split(/[;,\s]+/).map((s) => s.trim().toLowerCase().replace(/^@/, '')).filter(arg0 => Boolean(arg0))))];
}
const listeners: (() => void)[] = [];
let configured: EntityConfig[] = [];
function setEntities(list: readonly EntityConfig[]): {
    invalid: string[];
} {
    const invalid: string[] = [];
    const seen = new Set<string>();
    const next: EntityConfig[] = [];
    for (const raw of list) {
        const code = String(raw.code ?? '').trim().toUpperCase();
        const problem = entityCodeProblem(code);
        if (problem || seen.has(code)) {
            invalid.push(problem ?? `"${code}" appears twice`);
            continue;
        }
        seen.add(code);
        const name = normalizeEntityName(raw.name);
        next.push({ code, ...(name ? { name } : {}), domains: splitList(raw.domains ?? []), subscriptionIds: splitList(raw.subscriptionIds ?? []) });
    }
    configured = next;
    COUNTRIES.splice(0, COUNTRIES.length);
    COUNTRY_CODES.splice(0, COUNTRY_CODES.length);
    for (const k of Object.keys(COUNTRY_BY_CODE))
        delete COUNTRY_BY_CODE[k];
    for (const k of Object.keys(CORP_DOMAINS))
        delete CORP_DOMAINS[k];
    for (const k of Object.keys(CORP_SUBSCRIPTIONS))
        delete CORP_SUBSCRIPTIONS[k];
    configNames = {};
    next.forEach((e, i) => {
        const country: Country = {
            code: e.code,
            get name() {
                return entityName(e.code);
            },
            color: PALETTE[i % PALETTE.length],
        };
        COUNTRIES.push(country);
        COUNTRY_CODES.push(e.code);
        COUNTRY_BY_CODE[e.code] = country;
        CORP_DOMAINS[e.code] = { domains: e.domains ?? [] };
        if (e.subscriptionIds?.length)
            CORP_SUBSCRIPTIONS[e.code] = { ids: e.subscriptionIds };
        if (e.name)
            configNames[e.code] = e.name;
    });
    entityNumbers = undefined;
    domainIndexes = new WeakMap();
    subscriptionIndexes = new WeakMap();
    for (const fn of listeners)
        fn();
    return { invalid };
}
function entitiesFromTables(domains: CorpDomainTable, subscriptions: CorpSubscriptionTable = {}): EntityConfig[] {
    return Object.keys(domains).map((code) => ({
        code,
        ...(domains[code]?.name ? { name: domains[code]?.name } : {}),
        domains: domains[code]?.domains ?? [],
        subscriptionIds: subscriptionIdsOf(subscriptions[code]),
    }));
}

// ─── policyBilling ───────────────────────────────────────────────────────────
interface PolicyBillingEntry {
    account: string;
    id?: string;
    name?: string;
    to: CountryCode[];
    usedBy: CountryCode[];
    credits?: Partial<Record<CountryCode, number>>;
}
const POLICY_BILLING_MAX = 200;
const isCorp = (v: unknown): v is CountryCode => typeof v === 'string' && (COUNTRY_CODES as readonly string[]).includes(v);
const corps = (v: unknown): CountryCode[] => (Array.isArray(v) ? [...Array.from(new Set(v.filter((arg0: unknown): arg0 is CountryCode => isCorp(arg0))))].sort() : []);
function creditsOf(v: unknown): Partial<Record<CountryCode, number>> | undefined {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        return undefined;
    const src = v as Record<string, unknown>;
    const out: Partial<Record<CountryCode, number>> = {};
    for (const c of COUNTRY_CODES) {
        const n = src[c];
        if (typeof n === 'number' && Number.isFinite(n) && n >= 0)
            out[c] = Math.round(n * 1000) / 1000;
    }
    return Object.keys(out).length ? out : undefined;
}
function normalize(entries: readonly PolicyBillingEntry[]): PolicyBillingEntry[] {
    return [...entries]
        .map((e) => {
        const credits = creditsOf(e.credits);
        return { account: e.account, ...(e.id ? { id: e.id } : {}), ...(e.name ? { name: e.name } : {}), to: corps(e.to), usedBy: corps(e.usedBy), ...(credits ? { credits } : {}) };
    })
        .sort((a, b) => a.account.localeCompare(b.account))
        .slice(0, POLICY_BILLING_MAX);
}
function policyBillingJson(entries: readonly PolicyBillingEntry[]): string {
    return JSON.stringify({ policies: normalize(entries) });
}
function parsePolicyBilling(raw: unknown): PolicyBillingEntry[] | undefined {
    if (typeof raw !== 'string' || !raw.trim())
        return undefined;
    let obj: unknown;
    try {
        obj = JSON.parse(raw);
    }
    catch {
        return undefined;
    }
    const list = (obj as {
        policies?: unknown;
    } | null)?.policies;
    if (!Array.isArray(list))
        return undefined;
    const out: PolicyBillingEntry[] = [];
    for (const p of list as Record<string, unknown>[]) {
        if (!p || typeof p.account !== 'string' || !p.account)
            continue;
        out.push({
            account: p.account,
            id: typeof p.id === 'string' ? p.id : undefined,
            name: typeof p.name === 'string' ? p.name : undefined,
            to: corps(p.to),
            usedBy: corps(p.usedBy),
            credits: creditsOf(p.credits),
        });
    }
    return normalize(out);
}
function mergePolicyBilling(prev: unknown, next: readonly PolicyBillingEntry[]): string {
    const merged = new Map((parsePolicyBilling(prev) ?? []).map((e) => [e.account, e]));
    for (const e of next) {
        const old = merged.get(e.account);
        merged.set(e.account, {
            ...e,
            id: e.id ?? old?.id,
            name: e.name ?? old?.name,
            usedBy: [...Array.from(new Set([...(old?.usedBy ?? []), ...e.usedBy]))],
            credits: old?.credits || e.credits ? { ...old?.credits, ...e.credits } : undefined,
        });
    }
    return policyBillingJson([...Array.from(merged.values())]);
}
const crossBilledCorps = (e: PolicyBillingEntry): CountryCode[] => (e.to.length ? e.usedBy.filter((c) => !e.to.includes(c)) : []);

// ─── schema ──────────────────────────────────────────────────────────────────
const dataListTitle = (corp: CountryCode): string => `FinOps_${corp}`;
const ORG_LIST_TITLE = 'FinOps_AllOrg';
const ENTITIES_LIST_TITLE = 'FinOps_Entities';
const ORG_TOTAL = 'ALL';
type RegionCorp = CountryCode | typeof ORG_TOTAL;
type ColumnType = 'text' | 'number' | 'boolean' | 'datetime' | 'note';
interface ColumnDef {
    name: string;
    prop: string;
    type: ColumnType;
    decimals?: number;
    maxLength?: number;
    indexed?: boolean;
    unique?: boolean;
    required?: boolean;
    description: string;
    extension?: boolean;
}
const text = (name: string, prop: string, description: string, o: Partial<ColumnDef> = {}): ColumnDef => ({
    name,
    prop,
    type: 'text',
    maxLength: 255,
    description,
    ...o,
});
const num = (name: string, prop: string, description: string, decimals = 0, o: Partial<ColumnDef> = {}): ColumnDef => ({
    name,
    prop,
    type: 'number',
    decimals,
    description,
    ...o,
});
const note = (name: string, prop: string, description: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ name, prop, type: 'note', description, ...o });
const USAGE_COLUMNS: readonly ColumnDef[] = [
    text('RowKey', 'rowKey', 'Unique row key: YYYY-MM|userId|policyId for a user (policyId is "none" if no policy), YYYY-MM|policy:policyId for a policy with no users, YYYY-MM|corp for the entity’s monthly summary.', { required: true, indexed: true, unique: true }),
    text('Month', 'month', 'Month the row belongs to (YYYY-MM). The app reads one month at a time using this column.', { required: true, indexed: true, maxLength: 7 }),
    text('UserId', 'userId', 'Microsoft Entra user ID (GUID). Empty on policy and summary rows.', { maxLength: 40 }),
    text('UserName', 'userName', 'User’s display name. Personal data: the app hides it unless ShowUserNames is 1 for this entity.'),
    note('DailyCredits', 'dailyCredits', 'Credits used per day, as JSON, e.g. {"1":300,"2":500}. Only days with usage are stored; a missing day means 0.'),
    text('PolicyName', 'policyName', 'Spending policy name. Empty if the user has no policy.'),
    text('PolicyStatus', 'policyStatus', 'Spending policy status.', { maxLength: 30 }),
    num('PolicyLimit', 'policyLimit', 'Monthly policy limit in credits. Empty means no limit.'),
    num('MemberCount', 'memberCount', 'Number of people the policy applies to.'),
    text('SubscriptionName', 'subscriptionName', 'The entity’s Azure subscription name.', { maxLength: 100 }),
    num('P3Tier', 'p3Tier', 'P3 tier number (0 = none).'),
    text('P3Expiry', 'p3Expiry', 'P3 expiry date (YYYY-MM-DD).', { maxLength: 10 }),
    num('UnitPrice', 'unitPrice', 'List price per credit (USD).', 6),
    num('P3CoveredCost', 'p3CoveredCost', 'Cost covered by P3 this month (USD). Same value on every row of the month, so do not add rows up.', 2),
    num('P3UnusedCost', 'p3UnusedCost', 'Unused P3 this month (USD). Same value on every row of the month, so do not add rows up.', 2),
    num('PaygCost', 'paygCost', 'Pay-as-you-go cost this month (USD). Same value on every row of the month, so do not add rows up.', 2),
    num('P3Utilization', 'p3Utilization', 'P3 utilization this month (%). Same value on every row of the month, so do not add rows up.', 1, { extension: true }),
    text('BilledThrough', 'billedThrough', 'Last usage day included in this month’s cost (P3 and pay-as-you-go), YYYY-MM-DD. Azure bills a day late, so later usage is still pending. Entity summary row only.', { maxLength: 10, extension: true }),
    note('PolicyBilling', 'policyBilling', 'Which entity each policy bills to and which entities use it, as JSON. Used to flag policies billed to another entity; no amounts. Entity summary row only.', { extension: true }),
    text('Department', 'department', 'User’s department from Microsoft Entra ID. Empty if not set, and on policy and summary rows.', { extension: true }),
    num('PolicyPerUserLimit', 'policyPerUserLimit', 'Per-user monthly limit of the spending policy, in credits. Empty means no per-user limit.', 0, { extension: true }),
    num('ConfiguredUsers', 'configuredUsers', 'People in this entity covered by an active user spending policy (all its users for an all-users policy). Entity summary row of the current month only.', 0, { extension: true }),
    text('BillingCurrency', 'billingCurrency', 'Currency Azure bills this month’s cost in (from Cost Management, e.g. EUR). Empty when billed in USD. Entity summary row only.', { maxLength: 10, extension: true }),
    num('BillingEurPerUsd', 'billingEurPerUsd', 'Azure billing exchange rate for this month when billed in EUR: 1 USD = this many EUR (Cost ÷ CostUSD from Cost Management). Empty when billed in USD. Entity summary row only.', 6, { extension: true }),
];
const REGION_COLUMNS: readonly ColumnDef[] = [
    text('RowKey', 'rowKey', 'Unique row key: YYYY-MM|<entity> for an entity’s month, YYYY-MM|ALL for the organization total.', { required: true, indexed: true, unique: true, maxLength: 20 }),
    text('Month', 'month', 'Month the row belongs to (YYYY-MM). The app reads one month at a time using this column.', { required: true, indexed: true, maxLength: 7 }),
    text('Corp', 'corp', 'Entity code (from FinOps_Entities), or ALL for the organization total row.', { required: true, maxLength: 10 }),
    note('DailyCredits', 'dailyCredits', 'Credits used per day, as JSON, e.g. {"1":300,"2":500}. Entity row: sum of its user rows. ALL row: sum of the entity rows.'),
    num('ActiveUsers', 'activeUsers', 'Number of people with credits above 0 that month. ALL row: sum of the entity rows (each person belongs to one entity).'),
    num('ConfiguredUsers', 'configuredUsers', 'People covered by an active user spending policy, from the entity summary row. Empty for months collected before this column. ALL row: sum of the entity rows.'),
    text('SubscriptionName', 'subscriptionName', 'The entity’s Azure subscription name. Empty on the ALL row.', { maxLength: 100 }),
    num('P3Tier', 'p3Tier', 'P3 tier number (0 = none). Empty on the ALL row.'),
    text('P3Expiry', 'p3Expiry', 'P3 expiry date (YYYY-MM-DD). Empty on the ALL row.', { maxLength: 10 }),
    num('UnitPrice', 'unitPrice', 'List price per credit (USD). ALL row: filled only when every entity has the same price.', 6),
    num('P3CoveredCost', 'p3CoveredCost', 'Cost covered by P3 this month (USD). ALL row: sum of the entity rows.', 2),
    num('P3UnusedCost', 'p3UnusedCost', 'Unused P3 this month (USD). ALL row: sum of the entity rows.', 2),
    num('PaygCost', 'paygCost', 'Pay-as-you-go cost this month (USD). ALL row: sum of the entity rows.', 2),
    num('P3Utilization', 'p3Utilization', 'P3 utilization this month (%). Empty on the ALL row.', 1),
];
const ENTITY_COLUMNS: readonly ColumnDef[] = [
    text('EntityName', 'name', 'Name shown in the app for this entity (up to 40 characters). Empty = “Entity N”. Entity managers can still rename it in the app (FinOps_Inputs_<code>.EntityName wins).', { maxLength: ENTITY_NAME_MAX }),
    note('EmailDomains', 'domains', 'Email domains of this entity’s users, separated by semicolons (e.g. contoso.com; fabrikam.com). A full address (name@domain) assigns just that user. One domain or address belongs to one entity.'),
    note('SubscriptionIds', 'subscriptionIds', 'Azure subscription IDs (GUIDs) that pay for this entity’s Copilot credits, separated by semicolons. Empty = no cost or P3 values for this entity.'),
];
function itemToEntity(item: Record<string, unknown>): EntityConfig | null {
    const code = typeof item.Title === 'string' ? item.Title.trim().toUpperCase() : '';
    if (!code)
        return null;
    const name = typeof item.EntityName === 'string' ? item.EntityName : undefined;
    return { code, ...(name ? { name } : {}), domains: splitList(item.EmailDomains), subscriptionIds: splitList(item.SubscriptionIds) };
}
function entitiesFromItems(items: readonly Record<string, unknown>[]): EntityConfig[] {
    const id = (i: Record<string, unknown>) => Number(i.ID ?? i.Id ?? i.id ?? 0);
    return [...items]
        .sort((a, b) => id(a) - id(b))
        .map(arg0 => itemToEntity(arg0))
        .filter((e): e is EntityConfig => e !== null);
}
type DailyCredits = Record<string, number>;
type RowKind = 'user' | 'policy' | 'corp';
const NO_POLICY = 'none';
interface UsageRow {
    id?: number;
    rowKey: string;
    month: string;
    userId?: string;
    userName?: string;
    department?: string;
    dailyCredits: DailyCredits;
    policyName?: string;
    policyStatus?: string;
    policyLimit?: number;
    policyPerUserLimit?: number;
    memberCount?: number;
    subscriptionName?: string;
    p3Tier?: number;
    p3Expiry?: string;
    unitPrice?: number;
    p3CoveredCost?: number;
    p3UnusedCost?: number;
    paygCost?: number;
    p3Utilization?: number;
    billedThrough?: string;
    policyBilling?: string;
    configuredUsers?: number;
    billingCurrency?: string;
    billingEurPerUsd?: number;
    modified?: string;
}
const MONTHLY_VALUE_FIELDS = ['subscriptionName', 'p3Tier', 'p3Expiry', 'unitPrice', 'p3CoveredCost', 'p3UnusedCost', 'paygCost', 'p3Utilization'] as const;
type MonthlyValueField = (typeof MONTHLY_VALUE_FIELDS)[number];
interface RegionRow extends Partial<Pick<UsageRow, MonthlyValueField>> {
    id?: number;
    rowKey: string;
    month: string;
    corp: RegionCorp;
    dailyCredits: DailyCredits;
    activeUsers?: number;
    configuredUsers?: number;
    modified?: string;
}
interface ParsedRowKey {
    month: string;
    kind: RowKind;
    userId?: string;
    policyId?: string;
}
function userRowKey(month: string, userId: string, policyId: string | undefined): string {
    return `${month}|${userId}|${policyId || NO_POLICY}`;
}
function policyRowKey(month: string, policyId: string): string {
    return `${month}|policy:${policyId}`;
}
function corpRowKey(month: string): string {
    return `${month}|corp`;
}
function parseRowKey(key: string): ParsedRowKey | null {
    const parts = key.split('|');
    const month = parts[0];
    if (!/^\d{4}-\d{2}$/.test(month ?? ''))
        return null;
    if (parts.length === 2 && parts[1] === 'corp')
        return { month, kind: 'corp' };
    if (parts.length === 2 && parts[1].startsWith('policy:') && parts[1].length > 7)
        return { month, kind: 'policy', policyId: parts[1].slice(7) };
    if (parts.length === 3 && parts[1] && parts[2])
        return { month, kind: 'user', userId: parts[1], policyId: parts[2] };
    return null;
}
function policyIdOf(row: Pick<UsageRow, 'rowKey'>): string | undefined {
    const k = parseRowKey(row.rowKey);
    return k?.policyId && k.policyId !== NO_POLICY ? k.policyId : undefined;
}
function regionRowKey(month: string, corp: RegionCorp): string {
    return `${month}|${corp}`;
}
function parseRegionRowKey(key: string): {
    month: string;
    corp: RegionCorp;
} | null {
    const [month, corp, ...rest] = key.split('|');
    if (rest.length || !/^\d{4}-\d{2}$/.test(month ?? ''))
        return null;
    if (corp === ORG_TOTAL)
        return { month, corp: ORG_TOTAL };
    if ((COUNTRY_CODES as readonly string[]).includes(corp ?? ''))
        return { month, corp: corp as RegionCorp };
    return null;
}
function parseDaily(raw: unknown): DailyCredits {
    let obj: unknown = raw;
    if (typeof raw === 'string') {
        if (!raw.trim())
            return {};
        try {
            obj = JSON.parse(raw);
        }
        catch {
            return {};
        }
    }
    const out: DailyCredits = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj))
        return out;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const day = Number(k);
        const n = typeof v === 'number' ? v : Number(v);
        if (Number.isInteger(day) && day >= 1 && day <= 31 && Number.isFinite(n) && n > 0)
            out[String(day)] = n;
    }
    return out;
}
function stringifyDaily(daily: DailyCredits): string {
    const keys = Object.keys(daily)
        .map(arg0 => Number(arg0))
        .filter((d) => Number.isInteger(d) && d >= 1 && d <= 31 && daily[String(d)] > 0)
        .sort((a, b) => a - b);
    return JSON.stringify(objectFromEntries(keys.map((d) => [String(d), round(daily[String(d)])])));
}
const round = (n: number) => Math.round(n * 1000) / 1000;
function sumDaily(month: string, daily: DailyCredits, start: string, end: string): number {
    let s = 0;
    for (const [k, v] of Object.entries(daily)) {
        const date = `${month}-${k.padStart(2, '0')}`;
        if (date >= start && date <= end)
            s += v;
    }
    return s;
}
function scalar(v: unknown): unknown {
    if (v && typeof v === 'object' && !Array.isArray(v) && 'Value' in v)
        return (v as {
            Value: unknown;
        }).Value;
    return v;
}
function coerce(def: ColumnDef, raw: unknown): unknown {
    const v = scalar(raw);
    if (v === null || v === undefined || v === '')
        return undefined;
    switch (def.type) {
        case 'number': {
            const n = typeof v === 'number' ? v : Number(v);
            return Number.isFinite(n) ? n : undefined;
        }
        case 'boolean':
            return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true' || String(v).toLowerCase() === 'yes';
        default:
            return String(v);
    }
}
function readFields(item: Record<string, unknown>, columns: readonly ColumnDef[]): Record<string, unknown> {
    const byName = new Map(columns.map((c) => [c.name, c]));
    const flat: Record<string, unknown> = {};
    for (const [name, raw] of Object.entries(item)) {
        const def = byName.get(name);
        if (!def)
            continue;
        const value = coerce(def, raw);
        if (value !== undefined)
            flat[def.prop] = value;
    }
    const idRaw = item.ID ?? item.Id ?? item.id;
    if (idRaw !== undefined && idRaw !== null && idRaw !== '' && Number.isFinite(Number(idRaw)))
        flat.id = Number(idRaw);
    const modified = item.Modified ?? item.modified;
    if (typeof modified === 'string' && modified)
        flat.modified = modified;
    return flat;
}
function writeFields(row: Record<string, unknown>, columns: readonly ColumnDef[], title: string): Record<string, unknown> {
    const fields: Record<string, unknown> = { Title: title.slice(0, 255) };
    for (const def of columns) {
        const v = row[def.prop];
        if (v === undefined || v === null || v === '')
            continue;
        fields[def.name] = v;
    }
    return fields;
}
function itemToUsage(item: Record<string, unknown>): UsageRow | null {
    const flat = readFields(item, USAGE_COLUMNS);
    if (typeof flat.rowKey !== 'string' || typeof flat.month !== 'string')
        return null;
    const key = parseRowKey(flat.rowKey);
    if (!key || key.month !== flat.month)
        return null;
    flat.dailyCredits = parseDaily(flat.dailyCredits);
    return flat as unknown as UsageRow;
}
function usageToFields(row: UsageRow): Record<string, unknown> {
    return writeFields({ ...row, dailyCredits: stringifyDaily(row.dailyCredits) }, USAGE_COLUMNS, row.rowKey);
}
function itemToRegion(item: Record<string, unknown>): RegionRow | null {
    const flat = readFields(item, REGION_COLUMNS);
    if (typeof flat.rowKey !== 'string' || typeof flat.month !== 'string')
        return null;
    const key = parseRegionRowKey(flat.rowKey);
    if (!key || key.month !== flat.month || (flat.corp !== undefined && flat.corp !== key.corp))
        return null;
    flat.corp = key.corp;
    flat.dailyCredits = parseDaily(flat.dailyCredits);
    return flat as unknown as RegionRow;
}
function regionToFields(row: RegionRow): Record<string, unknown> {
    return writeFields({ ...row, dailyCredits: stringifyDaily(row.dailyCredits) }, REGION_COLUMNS, row.rowKey);
}
function latestModified<T extends {
    modified?: string;
}>(rows: readonly T[]): T | undefined {
    let best: T | undefined;
    for (const r of rows)
        if (!best || (r.modified ?? '') >= (best.modified ?? ''))
            best = r;
    return best;
}
function monthlyValueOf<K extends MonthlyValueField>(rows: readonly UsageRow[], field: K): UsageRow[K] | undefined {
    return latestModified(rows.filter((r) => r[field] !== undefined && r[field] !== null && r[field] !== ''))?.[field];
}

// ─── p3Tiers ─────────────────────────────────────────────────────────────────
interface P3Tier {
    tier: number;
    cccu: number;
    creditsPerMonth: number;
    pricePerMonth: number;
    verified: boolean;
}
const annualTier = (tier: number, cccu: number, creditsPerYear: number, pricePerYear: number): P3Tier => ({
    tier,
    cccu,
    creditsPerMonth: creditsPerYear / 12,
    pricePerMonth: pricePerYear / 12,
    verified: true,
});
const P3_TIERS: readonly P3Tier[] = [
    annualTier(1, 3000, 300000, 2850),
    annualTier(2, 15000, 1500000, 14100),
    annualTier(3, 30000, 3000000, 27900),
    annualTier(4, 150000, 15000000, 138000),
    annualTier(5, 300000, 30000000, 270000),
    annualTier(6, 750000, 75000000, 660000),
    annualTier(7, 1500000, 150000000, 1290000),
    annualTier(8, 2250000, 225000000, 1867500),
    annualTier(9, 3000000, 300000000, 2400000),
];
function detectTier(skuName: string | undefined, quantity: number | undefined): number {
    const m = skuName?.match(/tier\s*_?(\d)/i);
    if (m)
        return Number(m[1]);
    const byQty = P3_TIERS.find((t) => t.cccu === quantity);
    return byQty?.tier ?? 0;
}

// ─── types ───────────────────────────────────────────────────────────────────
interface UserUsageRecord {
    userId: string;
    consumedQuantity: number;
    unit?: string;
    sessionCount?: number;
}
interface CostQuantity {
    '@odata.type'?: string;
    value?: number;
    unit?: string;
}
interface SpendingPolicy {
    '@odata.type'?: string;
    id: string;
    displayName: string;
    status: string;
    periodLimit?: CostQuantity;
    perUserLimit?: CostQuantity;
    billingMethods?: string;
    createdDateTime?: string;
    lastModifiedDateTime?: string;
}
interface GraphGroup {
    id: string;
    displayName: string;
}
interface GraphUser {
    id: string;
    displayName?: string | null;
    mail?: string | null;
    userPrincipalName?: string | null;
    department?: string | null;
}
interface AzureSubscription {
    id?: string;
    subscriptionId: string;
    displayName: string;
    state: string;
    tenantId?: string;
}
interface CostQueryRequest {
    type: 'ActualCost' | 'AmortizedCost';
    timeframe: 'Custom';
    timePeriod: {
        from: string;
        to: string;
    };
    dataset: {
        granularity: 'Monthly' | 'Daily';
        aggregation: Record<string, {
            name: string;
            function: 'Sum';
        }>;
        grouping: {
            type: 'Dimension';
            name: string;
        }[];
        filter?: {
            dimensions: {
                name: string;
                operator: 'In';
                values: string[];
            };
        };
    };
}
interface CostQueryResult {
    columns: {
        name: string;
        type: string;
    }[];
    rows: (string | number | null)[][];
}
interface RetailPriceItem {
    currencyCode: string;
    retailPrice: number;
    unitPrice?: number;
    meterName: string;
    effectiveStartDate?: string;
    skuName?: string;
    productName?: string;
}
interface Reservation {
    name: string;
    id?: string;
    sku?: {
        name?: string;
    };
    properties: {
        displayName?: string;
        appliedScopeType?: string;
        appliedScopes?: string[];
        provisioningState?: string;
        displayProvisioningState?: string;
        purchaseDate?: string;
        expiryDate?: string;
        quantity?: number;
        term?: string;
        reservedResourceType?: string;
    };
}
interface ReservationSummary {
    name?: string;
    properties: {
        usageDate: string;
        reservationId: string;
        reservationOrderId: string;
        purchasedQuantity?: number;
        usedQuantity?: number;
        remainingQuantity?: number;
        utilizedPercentage?: number;
        avgUtilizationPercentage?: number;
    };
}
interface CollectorApi {
    users(): Promise<GraphUser[]>;
    userCount?(): Promise<number | undefined>;
    corpUserCounts?(table: CorpDomainTable, testUsers: TestUserTable): Promise<Partial<Record<CountryCode, number>> | undefined>;
    userUsage(day: string): Promise<UserUsageRecord[]>;
    policies(): Promise<SpendingPolicy[]>;
    assignedGroups(policyId: string): Promise<GraphGroup[]>;
    groupMembers(groupId: string): Promise<GraphUser[]>;
    subscriptions(): Promise<AzureSubscription[]>;
    costQuery(subscriptionId: string, body: CostQueryRequest): Promise<CostQueryResult>;
    retailPrices(): Promise<RetailPriceItem[]>;
    reservations(): Promise<Reservation[]>;
    reservationSummaries(orderId: string, reservationId: string): Promise<ReservationSummary[]>;
}

// ─── transform ───────────────────────────────────────────────────────────────
const num_transform = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const round_transform = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d;
const dayKey = (day: string): string => String(Number(day.slice(8, 10)));
const dayOfKey = (month: string, key: string): string => `${month}-${key.padStart(2, '0')}`;
const NO_MAIL = '(no mail)';
const NOT_IN_DIRECTORY = '(not in directory)';
interface UserEntry {
    id: string;
    name: string;
    domain: string;
    corp?: CountryCode;
    unconfirmed?: readonly CountryCode[];
    testUser?: boolean;
    department?: string;
}
const unconfirmedLabel = (codes: readonly CountryCode[]): string => codes.join('/');
function buildDirectory(users: GraphUser[], table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): Map<string, UserEntry> {
    const dir = new Map<string, UserEntry>();
    for (const u of users) {
        const c = classifyMail(u.mail, u.userPrincipalName, table, testUsers);
        const name = u.displayName || u.mail || u.userPrincipalName || u.id;
        const department = typeof u.department === 'string' && u.department.trim() ? u.department.trim() : undefined;
        dir.set(u.id.toLowerCase(), { id: u.id, name, domain: c.domain ?? '', corp: c.corp, unconfirmed: c.unconfirmed, testUser: c.testUser, department });
    }
    return dir;
}
function corpPopulation(dir: Map<string, UserEntry>, table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): Partial<Record<CountryCode, number>> {
    const out: Partial<Record<CountryCode, number>> = {};
    for (const u of Array.from(dir.values()))
        if (u.corp && !u.testUser)
            out[u.corp] = (out[u.corp] ?? 0) + 1;
    for (const corp of Object.values(testUsers))
        if (isActiveCountry(corp, table))
            out[corp] = (out[corp] ?? 0) + 1;
    return out;
}
function directorySummary(dir: Map<string, UserEntry>): string {
    const perCorp = new Map<string, number>();
    const unconfirmed: Record<string, number> = {};
    const other: Record<string, number> = {};
    for (const u of Array.from(dir.values())) {
        if (u.corp)
            perCorp.set(u.corp, (perCorp.get(u.corp) ?? 0) + 1);
        else if (u.unconfirmed)
            unconfirmed[unconfirmedLabel(u.unconfirmed)] = (unconfirmed[unconfirmedLabel(u.unconfirmed)] ?? 0) + 1;
        else
            other[u.domain || NO_MAIL] = (other[u.domain || NO_MAIL] ?? 0) + 1;
    }
    const corps = COUNTRY_CODES.filter((c) => perCorp.has(c)).map((c) => `${c} ${perCorp.get(c)}`).join(', ');
    const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
    const pending = total(unconfirmed);
    const rest = total(other);
    return `directory ${dir.size} users — by mail domain: ${corps || 'no confirmed entity'}${pending ? `; unconfirmed entity: ${pending} (${formatCounts(unconfirmed, 5)})` : ''}${rest ? `; not an entity: ${rest} (${formatCounts(other, 5)})` : ''}`;
}
function formatCounts(counts: Record<string, number>, limit = 20): string {
    const all = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const shown = all.slice(0, limit).map(([k, n]) => `${k} ${n}`).join(', ');
    return all.length > limit ? `${shown}, … ${all.length - limit} more` : shown;
}
interface PolicyInfo {
    id: string;
    name: string;
    status: string;
    kind: 'selectedGroups' | 'allUsers';
    limit?: number;
    perUserLimit?: number;
    created?: string;
    memberCount?: number;
    corp?: CountryCode;
}
interface ExcludedPolicy {
    id: string;
    name: string;
    type: string;
}
interface PolicyAssignment {
    policies: PolicyInfo[];
    policyOf: Map<string, string>;
    candidatesOf: Map<string, PolicyInfo[]>;
    conflicts: number;
    excluded: ExcludedPolicy[];
}
const policyType = (p: SpendingPolicy) => (p['@odata.type'] ?? '').replace(/^#?microsoft\.graph\./, '');
function policyKind(p: SpendingPolicy): PolicyInfo['kind'] | undefined {
    const t = policyType(p);
    return t === 'selectedGroupsSpendingPolicy' ? 'selectedGroups' : t === 'allUsersSpendingPolicy' ? 'allUsers' : undefined;
}
const isActive = (status: string) => /^(enabled|active)$/i.test(status);
const effectivePerUserLimit = (p: PolicyInfo): number => p.perUserLimit ?? p.limit ?? Infinity;
const createdTime = (p: PolicyInfo) => {
    const t = Date.parse(p.created ?? '');
    return Number.isNaN(t) ? -Infinity : t;
};
const desc = (x: number, y: number) => (x === y ? 0 : x > y ? -1 : 1);
function comparePolicies(a: PolicyInfo, b: PolicyInfo): number {
    return (Number(!isActive(a.status)) - Number(!isActive(b.status)) ||
        desc(effectivePerUserLimit(a), effectivePerUserLimit(b)) ||
        desc(a.limit ?? Infinity, b.limit ?? Infinity) ||
        desc(createdTime(a), createdTime(b)) ||
        a.id.localeCompare(b.id));
}
function assignPolicies(raw: SpendingPolicy[], membersOf: Map<string, Set<string>>, dir: Map<string, UserEntry>, tenantUsers?: number): PolicyAssignment {
    const policies: PolicyInfo[] = [];
    const excluded: ExcludedPolicy[] = [];
    for (const p of raw) {
        const kind = policyKind(p);
        if (!kind) {
            excluded.push({ id: p.id, name: p.displayName, type: policyType(p) });
            continue;
        }
        policies.push({
            id: p.id,
            name: p.displayName,
            status: p.status,
            kind,
            limit: num_transform(p.periodLimit?.value),
            perUserLimit: num_transform(p.perUserLimit?.value),
            created: p.createdDateTime,
            memberCount: kind === 'selectedGroups' ? (membersOf.get(p.id)?.size ?? 0) : undefined,
            corp: countryFromPolicyName(p.displayName),
        });
    }
    const allUsers = policies.filter((p) => p.kind === 'allUsers');
    const groupOf = new Map<string, PolicyInfo[]>();
    for (const p of policies) {
        if (p.kind !== 'selectedGroups')
            continue;
        for (const id of Array.from(membersOf.get(p.id) ?? []))
            groupOf.set(id, [...(groupOf.get(id) ?? []), p]);
    }
    const policyOf = new Map<string, string>();
    const candidatesOf = new Map<string, PolicyInfo[]>();
    const resolved = new Map<string, number>();
    let conflicts = 0;
    for (const id of Array.from(new Set([...Array.from(dir.keys()), ...Array.from(groupOf.keys())]))) {
        const candidates = [...(groupOf.get(id) ?? []), ...allUsers].sort((arg0, arg1) => comparePolicies(arg0, arg1));
        const best = candidates[0];
        if (!best)
            continue;
        if (candidates.filter((c) => isActive(c.status)).length > 1)
            conflicts++;
        policyOf.set(id, best.id);
        candidatesOf.set(id, candidates);
        if (dir.has(id))
            resolved.set(best.id, (resolved.get(best.id) ?? 0) + 1);
    }
    for (const p of allUsers)
        p.memberCount = resolved.get(p.id) ?? 0;
    const first = [...allUsers].sort((arg0, arg1) => comparePolicies(arg0, arg1))[0];
    if (tenantUsers !== undefined && first) {
        let other = 0;
        for (const id of Array.from(groupOf.keys()))
            if (policyOf.get(id) !== first.id)
                other++;
        for (const p of allUsers)
            p.memberCount = p === first ? Math.max(0, tenantUsers - other) : 0;
    }
    return { policies, policyOf, candidatesOf, conflicts, excluded };
}
function existedOn(p: Pick<PolicyInfo, 'created'>, day: string): boolean {
    const t = Date.parse(p.created ?? '');
    return Number.isNaN(t) || t < Date.parse(`${addDays(day, 1)}T00:00:00Z`);
}
function createdOn(p: Pick<PolicyInfo, 'created'>, day: string): boolean {
    const t = Date.parse(p.created ?? '');
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}
function policyOnDay(candidates: readonly PolicyInfo[] | undefined, day: string): PolicyInfo | undefined {
    return (candidates ?? []).filter((p) => existedOn(p, day)).sort((arg0, arg1) => comparePolicies(arg0, arg1))[0];
}
function policyFields(p: PolicyInfo | undefined): Pick<UsageRow, 'policyName' | 'policyStatus' | 'policyLimit' | 'policyPerUserLimit' | 'memberCount'> {
    return p ? { policyName: p.name, policyStatus: p.status, policyLimit: p.limit, policyPerUserLimit: p.perUserLimit, memberCount: p.memberCount } : {};
}
function configuredUsers(policies: readonly PolicyInfo[], membersOf: Map<string, Set<string>>, members: Map<string, GraphUser>, population: Partial<Record<CountryCode, number>> | undefined, corps: readonly CountryCode[], table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): Partial<Record<CountryCode, number>> | undefined {
    const active = policies.filter((p) => isActive(p.status));
    const out: Partial<Record<CountryCode, number>> = {};
    if (active.some((p) => p.kind === 'allUsers')) {
        if (!population)
            return undefined;
        for (const c of corps)
            out[c] = population[c] ?? 0;
        return out;
    }
    const ids = new Set<string>();
    for (const p of active)
        if (p.kind === 'selectedGroups')
            for (const id of Array.from(membersOf.get(p.id) ?? []))
                ids.add(id);
    for (const c of corps)
        out[c] = 0;
    for (const id of Array.from(ids)) {
        const u = members.get(id);
        const corp = u ? classifyMail(u.mail, u.userPrincipalName, table, testUsers).corp : undefined;
        if (corp && out[corp] !== undefined)
            out[corp] = (out[corp] as number) + 1;
    }
    return out;
}
const MONTHLY_FIELDS = ['subscriptionName', 'p3Tier', 'p3Expiry', 'unitPrice', 'p3CoveredCost', 'p3UnusedCost', 'paygCost', 'p3Utilization'] as const;
type MonthlyField = (typeof MONTHLY_FIELDS)[number];
type MonthlyValues = Partial<Pick<UsageRow, MonthlyField>>;
const COST_FIELDS: readonly MonthlyField[] = ['p3CoveredCost', 'p3UnusedCost', 'paygCost'];
const AZURE_FIELDS: readonly MonthlyField[] = ['subscriptionName', 'p3Tier', 'p3Expiry', ...COST_FIELDS, 'p3Utilization'];
interface CorpSubscription {
    id: string;
    name: string;
    corp: CountryCode;
}
interface CorpSubscriptions {
    subs: CorpSubscription[];
    unknown: string[];
    inactive: string[];
    missing: string[];
}
function corpSubscriptions(subs: AzureSubscription[], table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS, active: readonly CountryCode[] = COUNTRY_CODES): CorpSubscriptions {
    const out: CorpSubscriptions = { subs: [], unknown: [], inactive: [], missing: [] };
    for (const s of subs) {
        const corp = countryFromSubscriptionId(s.subscriptionId, table);
        const label = `${s.displayName} (${s.subscriptionId})`;
        if (!corp)
            out.unknown.push(label);
        else if (!active.includes(corp))
            out.inactive.push(`${label} → ${corp}`);
        else
            out.subs.push({ id: s.subscriptionId.toLowerCase(), name: s.displayName, corp });
    }
    const seen = new Set(subs.map((s) => s.subscriptionId.toLowerCase()));
    for (const [id, corp] of Array.from(subscriptionIndex(table)))
        if (active.includes(corp) && !table[corp]?.placeholder && !seen.has(id))
            out.missing.push(`${corp} ${id}`);
    return out;
}
const subscriptionNames = (subs: CorpSubscription[]): string | undefined => (subs.length ? [...Array.from(new Set(subs.map((s) => s.name)))].sort().join(', ').slice(0, 100) : undefined);
const colIndex = (cols: {
    name: string;
}[], ...names: string[]) => cols.findIndex((c) => names.some((n) => c.name.toLowerCase() === n.toLowerCase()));
const firstCol = (cols: {
    name: string;
}[], ...names: string[]) => {
    for (const n of names) {
        const i = colIndex(cols, n);
        if (i >= 0)
            return i;
    }
    return -1;
};
const amountCol = (cols: {
    name: string;
}[]) => firstCol(cols, 'CostUSD', 'PreTaxCostUSD', 'totalCostUSD', 'Cost', 'PreTaxCost', 'totalCost');
function monthFromAny(v: unknown): string | undefined {
    const s = String(v ?? '').trim();
    if (/^\d{8}$/.test(s))
        return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
    if (/^\d{6}$/.test(s))
        return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
    if (/^\d{4}-\d{2}/.test(s))
        return s.slice(0, 7);
    return undefined;
}
function dateFromAny(v: unknown): string | undefined {
    const s = String(v ?? '').trim();
    if (/^\d{8}$/.test(s))
        return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    if (/^\d{4}-\d{2}-\d{2}/.test(s))
        return s.slice(0, 10);
    return undefined;
}
function costPeriod(month: string, today: string, lag = BILLING_LAG_DAYS): {
    from: string;
    to: string;
} {
    return { from: addDays(monthStart(month), lag), to: minDate(addDays(monthEnd(month), lag), today) };
}
function usageMonth(r: readonly unknown[], iMonth: number, iDay: number, lag: number): string | undefined {
    if (iMonth >= 0)
        return monthFromAny(r[iMonth]);
    if (iDay < 0)
        return undefined;
    const d = dateFromAny(r[iDay]);
    return d ? monthOf(addDays(d, -lag)) : monthFromAny(r[iDay]);
}
function lastBilledDay(result: CostQueryResult, lag = BILLING_LAG_DAYS): string | undefined {
    const iDay = colIndex(result.columns, 'UsageDate', 'Date');
    const iCharge = colIndex(result.columns, 'ChargeType');
    if (iDay < 0)
        return undefined;
    let last: string | undefined;
    for (const r of result.rows) {
        if (iCharge >= 0 && String(r[iCharge] ?? '').toLowerCase() !== 'usage')
            continue;
        const d = dateFromAny(r[iDay]);
        if (!d)
            continue;
        const used = addDays(d, -lag);
        if (!last || used > last)
            last = used;
    }
    return last;
}
interface CostSplit {
    p3CoveredCost: number;
    p3UnusedCost: number;
    paygCost: number;
}
function costSplit(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): CostSplit {
    const cols = result.columns;
    const iCost = amountCol(cols);
    const iMonth = colIndex(cols, 'BillingMonth');
    const iDay = colIndex(cols, 'UsageDate', 'Date');
    const iModel = colIndex(cols, 'PricingModel');
    const iCharge = colIndex(cols, 'ChargeType');
    const out: CostSplit = { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 };
    if (iCost < 0)
        return out;
    for (const r of result.rows) {
        const amount = num_transform(r[iCost]);
        if (amount === undefined)
            continue;
        if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month)
            continue;
        const model = iModel >= 0 ? String(r[iModel] ?? '').toLowerCase() : '';
        const charge = iCharge >= 0 ? String(r[iCharge] ?? '').toLowerCase() : '';
        if (charge === 'unusedreservation')
            out.p3UnusedCost += amount;
        else if (charge === 'usage' && model === 'reservation')
            out.p3CoveredCost += amount;
        else if (charge === 'usage' && model === 'ondemand')
            out.paygCost += amount;
    }
    return { p3CoveredCost: round_transform(out.p3CoveredCost), p3UnusedCost: round_transform(out.p3UnusedCost), paygCost: round_transform(out.paygCost) };
}
const BILLING_RATE_RANGE = { min: 0.5, max: 2 } as const;
interface BillingTotals {
    [currency: string]: {
        cost: number;
        costUsd?: number;
    };
}
function billingTotals(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): BillingTotals {
    const cols = result.columns;
    const iCost = firstCol(cols, 'Cost', 'PreTaxCost', 'totalCost');
    const iUsd = firstCol(cols, 'CostUSD', 'PreTaxCostUSD', 'totalCostUSD');
    const iCur = colIndex(cols, 'Currency', 'BillingCurrency');
    const iMonth = colIndex(cols, 'BillingMonth');
    const iDay = colIndex(cols, 'UsageDate', 'Date');
    const out: BillingTotals = {};
    if (iCost < 0 || iCur < 0)
        return out;
    for (const r of result.rows) {
        const cost = num_transform(r[iCost]);
        const cur = String(r[iCur] ?? '').trim().toUpperCase();
        if (cost === undefined || !cur)
            continue;
        if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month)
            continue;
        const t = out[cur] ?? (out[cur] = { cost: 0, ...(iUsd >= 0 ? { costUsd: 0 } : {}) });
        t.cost += cost;
        if (iUsd >= 0)
            t.costUsd = (t.costUsd ?? 0) + (num_transform(r[iUsd]) ?? 0);
    }
    return out;
}
function addBillingTotals(a: BillingTotals, b: BillingTotals): BillingTotals {
    const out: BillingTotals = objectFromEntries(Object.entries(a).map(([k, v]) => [k, { ...v }]));
    for (const [cur, v] of Object.entries(b)) {
        const t = out[cur];
        if (!t)
            out[cur] = { ...v };
        else {
            t.cost += v.cost;
            t.costUsd = t.costUsd === undefined || v.costUsd === undefined ? undefined : t.costUsd + v.costUsd;
        }
    }
    return out;
}
interface BillingRate {
    currency?: string;
    eurPerUsd?: number;
    nonUsdWithoutUsd?: boolean;
}
function billingRate(t: BillingTotals): BillingRate {
    const curs = Object.keys(t).filter((c) => t[c].cost !== 0 || (t[c].costUsd ?? 0) !== 0);
    if (!curs.length)
        return {};
    if (curs.length > 1)
        return { currency: 'MIXED' };
    const currency = curs[0];
    const { cost, costUsd } = t[currency];
    if (currency !== 'USD' && costUsd === undefined)
        return { currency, nonUsdWithoutUsd: true };
    if (currency !== 'EUR' || !costUsd || costUsd <= 0 || cost <= 0)
        return { currency };
    const rate = Math.round((cost / costUsd) * 1e6) / 1e6;
    return rate >= BILLING_RATE_RANGE.min && rate <= BILLING_RATE_RANGE.max ? { currency, eurPerUsd: rate } : { currency };
}
const POLICY_RESOURCE = /\/subscriptions\/([0-9a-f-]{36})\/resourcegroups\/[^/]+\/providers\/microsoft\.powerplatform\/accounts\/([^/]+)\/?$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parsePolicyResource(id: unknown): {
    subscription: string;
    account: string;
} | undefined {
    const m = String(id ?? '').match(POLICY_RESOURCE);
    if (!m)
        return undefined;
    let account = m[2];
    try {
        account = decodeURIComponent(account);
    }
    catch {
    }
    account = account.trim().toLowerCase();
    return account ? { subscription: m[1].toLowerCase(), account } : undefined;
}
function matchPolicy<P extends Pick<PolicyInfo, 'id' | 'name'>>(account: string, policies: readonly P[]): P | undefined {
    const a = account.trim().toLowerCase();
    if (GUID.test(a))
        return policies.find((p) => p.id.toLowerCase() === a);
    const byName = policies.filter((p) => p.name.trim().toLowerCase() === a);
    return byName.length === 1 ? byName[0] : undefined;
}
interface PolicyCharge {
    subscription: string;
    account: string;
    cost: number;
}
function policyCharges(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): PolicyCharge[] {
    const cols = result.columns;
    const iCost = amountCol(cols);
    const iRes = colIndex(cols, 'ResourceId');
    const iMonth = colIndex(cols, 'BillingMonth');
    const iDay = colIndex(cols, 'UsageDate', 'Date');
    if (iCost < 0 || iRes < 0)
        return [];
    const sum = new Map<string, PolicyCharge>();
    for (const r of result.rows) {
        const amount = num_transform(r[iCost]);
        const res = parsePolicyResource(r[iRes]);
        if (amount === undefined || !res)
            continue;
        if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month)
            continue;
        const k = `${res.subscription}|${res.account}`;
        const c = sum.get(k) ?? { ...res, cost: 0 };
        c.cost += amount;
        sum.set(k, c);
    }
    return [...Array.from(sum.values())].map((c) => ({ ...c, cost: round_transform(c.cost) })).sort((a, b) => a.subscription.localeCompare(b.subscription) || a.account.localeCompare(b.account));
}
function policyBillingEntries(charges: readonly {
    account: string;
    to: CountryCode;
}[], policies: readonly Pick<PolicyInfo, 'id' | 'name'>[], used: readonly {
    policyId: string;
    corp: CountryCode;
}[], excludedPolicies: readonly Pick<PolicyInfo, 'id' | 'name'>[] = []): {
    entries: PolicyBillingEntry[];
    unmatched: string[];
    excluded: string[];
} {
    const byAccount = new Map<string, Set<CountryCode>>();
    for (const c of charges)
        byAccount.set(c.account, (byAccount.get(c.account) ?? new Set()).add(c.to));
    const entries: PolicyBillingEntry[] = [];
    const unmatched: string[] = [];
    const excluded: string[] = [];
    for (const [account, to] of [...Array.from(byAccount)].sort((a, b) => a[0].localeCompare(b[0]))) {
        const p = matchPolicy(account, policies);
        if (!p)
            (matchPolicy(account, excludedPolicies) ? excluded : unmatched).push(account);
        entries.push({ account, id: p?.id, name: p?.name, to: [...Array.from(to)].sort(), usedBy: [] });
    }
    return { entries: withUsedBy(entries, used), unmatched, excluded };
}
function withUsedBy(entries: readonly PolicyBillingEntry[], used: readonly {
    policyId: string;
    corp: CountryCode;
}[]): PolicyBillingEntry[] {
    return entries.map((e) => {
        const id = e.id?.toLowerCase();
        const usedBy = id ? [...Array.from(new Set(used.filter((u) => u.policyId.toLowerCase() === id).map((u) => u.corp)))].sort() : [];
        return { ...e, usedBy };
    });
}
function policyWarnings(month: string, entries: readonly PolicyBillingEntry[]): string[] {
    const out: string[] = [];
    for (const e of entries) {
        const others = crossBilledCorps(e);
        if (!others.length)
            continue;
        const to = e.to.join('/');
        const shared = e.usedBy.some((c) => e.to.includes(c));
        out.push(`${month}: policy '${e.name ?? e.account}' is billed to ${to}'s subscription but ${shared ? 'is also' : 'was'} used by ${others.join(', ')} users — ${to} pays for that usage (warning only; amounts are not moved)`);
    }
    return out;
}
function retailPrice(items: RetailPriceItem[], meterName: string, asOf: string): number | undefined {
    const all = items.filter((i) => i.meterName === meterName && Number.isFinite(i.retailPrice));
    const usd = all.filter((i) => (i.currencyCode ?? 'USD').toUpperCase() === 'USD');
    const candidates = usd.length ? usd : all;
    if (candidates.length === 0)
        return undefined;
    const current = candidates.filter((i) => !i.effectiveStartDate || i.effectiveStartDate.slice(0, 10) <= asOf).sort((a, b) => (b.effectiveStartDate ?? '').localeCompare(a.effectiveStartDate ?? ''));
    return (current[0] ?? candidates[0]).retailPrice;
}
interface P3Reservation {
    orderId: string;
    reservationId: string;
    corp?: CountryCode;
    tier: number;
    purchase?: string;
    expiry?: string;
    status: string;
}
const subscriptionGuid = (scope: string | undefined) => scope?.match(/subscriptions\/([0-9a-f-]{36})/i)?.[1]?.toLowerCase();
function p3Reservations(reservations: Reservation[], subCorp: Map<string, CountryCode>, pattern?: RegExp): P3Reservation[] {
    const out: P3Reservation[] = [];
    for (const r of reservations) {
        const [orderId, reservationId] = r.name.split('/');
        if (!orderId || !reservationId)
            continue;
        const p = r.properties;
        if (pattern && !pattern.test(`${r.sku?.name ?? ''} ${p.displayName ?? ''} ${p.reservedResourceType ?? ''}`))
            continue;
        const sub = subscriptionGuid(p.appliedScopes?.[0]);
        out.push({
            orderId,
            reservationId,
            corp: p.appliedScopeType === 'Single' && sub ? subCorp.get(sub) : undefined,
            tier: detectTier(r.sku?.name, num_transform(p.quantity)),
            purchase: p.purchaseDate?.slice(0, 10),
            expiry: p.expiryDate?.slice(0, 10),
            status: p.provisioningState ?? p.displayProvisioningState ?? '',
        });
    }
    return out;
}
function p3ForMonth(list: P3Reservation[], corp: CountryCode, month: string): {
    p3Tier: number;
    p3Expiry?: string;
    count: number;
} {
    const active = list
        .filter((r) => r.corp === corp && !/cancel|fail/i.test(r.status) && (!r.purchase || r.purchase <= monthEnd(month)) && (!r.expiry || r.expiry >= monthStart(month)))
        .sort((a, b) => (b.expiry ?? '9999').localeCompare(a.expiry ?? '9999') || b.tier - a.tier);
    return active[0] ? { p3Tier: active[0].tier, p3Expiry: active[0].expiry, count: active.length } : { p3Tier: 0, count: 0 };
}
function utilizationByMonth(summaries: ReservationSummary[], months: readonly string[]): Map<string, {
    weighted: number;
    weight: number;
    plain: number;
    n: number;
}> {
    const out = new Map<string, {
        weighted: number;
        weight: number;
        plain: number;
        n: number;
    }>();
    for (const s of summaries) {
        const p = s.properties;
        const month = monthFromAny(p.usageDate);
        const pct = num_transform(p.utilizedPercentage) ?? num_transform(p.avgUtilizationPercentage);
        if (!month || !months.includes(month) || pct === undefined)
            continue;
        const acc = out.get(month) ?? { weighted: 0, weight: 0, plain: 0, n: 0 };
        const w = num_transform(p.purchasedQuantity) ?? 0;
        acc.weighted += pct * w;
        acc.weight += w;
        acc.plain += pct;
        acc.n++;
        out.set(month, acc);
    }
    return out;
}
const utilizationValue = (acc: {
    weighted: number;
    weight: number;
    plain: number;
    n: number;
}): number => round_transform(acc.weight > 0 ? acc.weighted / acc.weight : acc.plain / acc.n, 1);

// ─── collect ─────────────────────────────────────────────────────────────────
interface CollectOptions {
    today: string;
    days: number;
    months: number;
    domainTable?: CorpDomainTable;
    subscriptionTable?: CorpSubscriptionTable;
    testUsers?: TestUserTable;
    testSubscriptions?: CorpSubscriptionTable;
    reservationPattern?: RegExp;
    azure?: boolean;
    now?: () => Date;
    log?: (message: string) => void;
}
interface StepReport {
    step: string;
    rows: number;
    error?: string;
    notes: string[];
}
interface CorpMonth {
    corp: CountryCode;
    month: string;
    values: MonthlyValues;
    unknown: MonthlyField[];
    billing: {
        billedThrough?: string;
        policyBilling?: PolicyBillingEntry[];
        configuredUsers?: number;
        billingFx?: {
            currency: string;
            eurPerUsd?: number;
        };
    };
}
interface CollectResult {
    usage: {
        corp: CountryCode;
        row: UsageRow;
    }[];
    steps: StepReport[];
    window: {
        days: string[];
        months: string[];
    };
    collected: {
        userDays: string[];
    };
    classifiedUsers: string[];
    candidates: Map<string, PolicyInfo[]>;
    policies: PolicyInfo[];
    policyBilling?: Map<string, PolicyBillingEntry[]>;
    monthly: CorpMonth[];
    unclassified: Record<string, number>;
    unconfirmed: Record<string, number>;
    activeCorps: CountryCode[];
    warnings: string[];
}
const RETAIL_METER = 'Pay As You Go Copilot Credit';
const COPILOT_COST_FILTER = { dimensions: { name: 'MeterCategory', operator: 'In' as const, values: ['Microsoft Copilot Studio'] } };
function collectionWindow(o: Pick<CollectOptions, 'today' | 'days' | 'months'>): {
    days: string[];
    months: string[];
} {
    const yesterday = addDays(o.today, -1);
    const current = monthOf(o.today);
    const n = Math.max(1, o.months);
    return { days: eachDay(addDays(yesterday, -(Math.max(1, o.days) - 1)), yesterday), months: Array.from({ length: n }, (_, i) => addMonths(current, i - (n - 1))) };
}
async function pmap<T, R>(items: readonly T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array<R>(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        }
    }));
    return out;
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const settle = async <T>(p: Promise<T>): Promise<{
    ok: true;
    value: T;
} | {
    ok: false;
    error: string;
}> => {
    try {
        return { ok: true, value: await p };
    }
    catch (e: unknown) {
        return { ok: false, error: message(e) };
    }
};
const failedList = (failures: string[]) => `${failures.length} failed: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; …' : ''}`;
const cm = (corp: string, month: string) => `${corp}|${month}`;
async function collect(api: CollectorApi, options: CollectOptions): Promise<CollectResult> {
    const log = options.log ?? (() => { });
    const window = collectionWindow(options);
    const currentMonth = monthOf(options.today);
    const pattern = options.reservationPattern ?? /copilot/i;
    const azure = options.azure !== false;
    const domainTable = options.domainTable ?? CORP_DOMAINS;
    const testSubscriptions = options.testSubscriptions ?? {};
    const subscriptionTable = withTestSubscriptions(options.subscriptionTable ?? CORP_SUBSCRIPTIONS, testSubscriptions);
    const active = activeCountries(domainTable);
    const steps: StepReport[] = [];
    const warnings: string[] = [];
    const warn = (w: string) => {
        warnings.push(w);
        log(`  ! ${w}`);
    };
    async function step(name: string, run: (rep: StepReport) => Promise<number>): Promise<StepReport> {
        const rep: StepReport = { step: name, rows: 0, notes: [] };
        steps.push(rep);
        try {
            rep.rows = await run(rep);
        }
        catch (e: unknown) {
            rep.error = message(e);
        }
        const notes = rep.notes.length ? ` (${rep.notes.join('; ')})` : '';
        log(rep.error ? `  ✗ ${name}: ${rep.error}${notes}` : `  ✓ ${name}: ${rep.rows}${notes}`);
        return rep;
    }
    log(`Window: days ${window.days[0]}…${arrayAt(window.days, -1)} (${window.days.length}), months ${window.months.join(', ')}`);
    let dir: Map<string, UserEntry> | undefined;
    let tenantUsers: number | undefined;
    let population: Partial<Record<CountryCode, number>> | undefined;
    const testUserTable = options.testUsers ?? addressTable(domainTable);
    await step('Directory', async (rep) => {
        const users = await api.users();
        tenantUsers = api.userCount ? await api.userCount() : undefined;
        if (api.corpUserCounts) {
            try {
                population = await api.corpUserCounts(domainTable, testUserTable);
            }
            catch (e: unknown) {
                rep.notes.push(`entity user counts not read — ConfiguredUsers keeps its stored value (${message(e)})`);
            }
        }
        dir = buildDirectory(users, domainTable, testUserTable);
        if (!api.corpUserCounts)
            population = corpPopulation(dir, domainTable, testUserTable);
        if (tenantUsers !== undefined)
            rep.notes.push(`tenant ${tenantUsers} users — read only the ${dir.size} with usage or an existing row`);
        rep.notes.push(directorySummary(dir));
        const testUsers = [...Array.from(dir.values())].filter((u) => u.testUser).length;
        if (testUsers)
            rep.notes.push(`${testUsers} user(s) mapped by an individual email address (FinOps_Entities.EmailDomains)`);
        return dir.size;
    });
    let assignment: PolicyAssignment | undefined;
    let configured: Partial<Record<CountryCode, number>> | undefined;
    const policiesRep = await step('Policies', async (rep) => {
        if (!dir)
            throw new Error('skipped — the directory could not be read');
        const raw = await api.policies();
        const memberCache = new Map<string, Promise<GraphUser[]>>();
        const members = (groupId: string) => {
            let p = memberCache.get(groupId);
            if (!p)
                memberCache.set(groupId, (p = api.groupMembers(groupId)));
            return p;
        };
        const membersOf = new Map<string, Set<string>>();
        const memberUsers = new Map<string, GraphUser>();
        await pmap(raw.filter((p) => policyKind(p) === 'selectedGroups'), 4, async (p) => {
            const groups = await api.assignedGroups(p.id);
            const ids = new Set<string>();
            for (const list of await pmap(groups, 4, (g) => members(g.id)))
                for (const u of list) {
                    const id = u.id.toLowerCase();
                    ids.add(id);
                    memberUsers.set(id, u);
                }
            membersOf.set(p.id, ids);
        });
        assignment = assignPolicies(raw, membersOf, dir, tenantUsers);
        configured = configuredUsers(assignment.policies, membersOf, memberUsers, population, active, domainTable, testUserTable);
        if (!configured)
            rep.notes.push('ConfiguredUsers not counted — an all-users policy is active but the entity user counts are unknown (stored value kept)');
        else
            rep.notes.push(`configured users ${formatCounts(configured as Record<string, number>)}`);
        const groupCount = assignment.policies.filter((p) => p.kind === 'selectedGroups').length;
        rep.notes.push(`${groupCount} selected-groups, ${assignment.policies.length - groupCount} all-users; ${memberCache.size} group(s) read; ${assignment.policyOf.size} user(s) under a policy`);
        if (assignment.excluded.length)
            rep.notes.push(`${assignment.excluded.length} policy(ies) excluded from user assignment (not a user policy — e.g. resource-based): ${assignment.excluded.map((p) => `${p.name} [${p.type || 'no type'}]`).join(', ')}`);
        if (assignment.conflicts)
            rep.notes.push(`${assignment.conflicts} user(s) in more than one active policy — picked by Microsoft's order: per-user limit (highest) → policy limit (largest) → newest`);
        return assignment.policies.length;
    });
    const perUser = new Map<string, Map<string, DailyCredits>>();
    const userDays: string[] = [];
    const unclassifiedUsers = new Map<string, Set<string>>();
    const unconfirmedUsers = new Map<string, Set<string>>();
    await step('UserUsage', async (rep) => {
        if (!dir || !assignment)
            throw new Error('skipped — needs Directory and Policies (a user row needs the user’s entity and current policy)');
        const directory = dir;
        const results = await pmap(window.days, 4, async (day) => ({ day, res: await settle(api.userUsage(day)) }));
        const failures: string[] = [];
        const empty: string[] = [];
        let records = 0;
        for (const { day, res } of results) {
            if (!res.ok) {
                failures.push(`${day} ${res.error}`);
                continue;
            }
            if (res.value.length === 0) {
                empty.push(day);
                continue;
            }
            userDays.push(day);
            for (const r of res.value) {
                const credits = num_transform(r.consumedQuantity) ?? 0;
                if (credits <= 0)
                    continue;
                records++;
                const id = r.userId.toLowerCase();
                const u = directory.get(id);
                if (!u?.corp) {
                    const bucket = u?.unconfirmed ? unconfirmedUsers : unclassifiedUsers;
                    const key = !u ? NOT_IN_DIRECTORY : u.unconfirmed ? unconfirmedLabel(u.unconfirmed) : u.domain || NO_MAIL;
                    bucket.set(key, (bucket.get(key) ?? new Set()).add(id));
                    continue;
                }
                const months = perUser.get(id) ?? new Map<string, DailyCredits>();
                const daily = months.get(monthOf(day)) ?? {};
                daily[dayKey(day)] = (daily[dayKey(day)] ?? 0) + credits;
                months.set(monthOf(day), daily);
                perUser.set(id, months);
            }
        }
        const unclassified = objectFromEntries([...Array.from(unclassifiedUsers)].map(([k, v]) => [k, v.size]));
        if (unclassifiedUsers.size)
            rep.notes.push(`unclassified: ${formatCounts(unclassified)}`);
        const unconfirmed = objectFromEntries([...Array.from(unconfirmedUsers)].map(([k, v]) => [k, v.size]));
        if (unconfirmedUsers.size)
            rep.notes.push(`unconfirmed entity (not written until its domain is confirmed): ${formatCounts(unconfirmed)}`);
        if (empty.length)
            rep.notes.push(`no data yet for ${empty.length} day(s) (${empty.slice(0, 3).join(', ')}) — existing values kept`);
        if (failures.length)
            rep.error = `day(s) ${failedList(failures)} — those days are not written`;
        return records;
    });
    const price = new Map<string, number>();
    await step('RetailPrice', async (rep) => {
        const items = await api.retailPrices();
        for (const m of window.months) {
            const p = retailPrice(items, RETAIL_METER, minDate(monthEnd(m), options.today));
            if (p !== undefined)
                price.set(m, p);
        }
        if (price.size === 0)
            rep.notes.push(`meter "${RETAIL_METER}" not found — UnitPrice not written`);
        return price.size;
    });
    let subs: CorpSubscription[] | undefined;
    const costs = new Map<string, CostSplit>();
    const costFailed = new Set<string>();
    let costsRan = false;
    let billedThrough: string | undefined;
    const fxTotals = new Map<string, BillingTotals>();
    const billingFx = new Map<string, BillingRate>();
    const policyBilling = new Map<string, PolicyBillingEntry[]>();
    let policyBillingRan = false;
    let reservations: P3Reservation[] | undefined;
    const util = new Map<string, number>();
    const utilFailed = new Set<CountryCode>();
    let utilRan = false;
    if (!azure)
        steps.push({ step: 'Azure', rows: 0, notes: ['skipped (--no-azure) — subscription, cost and P3 values keep their existing values'] });
    else {
        const placeholders = placeholderSubscriptions(subscriptionTable);
        if (placeholders.length)
            warn(`Subscription table has ${placeholders.length} placeholder IDs (${placeholders.join(', ')}) — cost and P3 values will be empty until real IDs are filled (FinOps_Entities.SubscriptionIds)`);
        await step('Subscriptions', async (rep) => {
            const res = corpSubscriptions(await api.subscriptions(), subscriptionTable, active);
            subs = res.subs;
            const list = (items: string[], n = 10) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … ${items.length - n} more` : ''}`;
            if (subscriptionIndex(subscriptionTable).size === 0)
                rep.notes.push('no subscription IDs are set (FinOps_Entities.SubscriptionIds) — every subscription is skipped');
            if (res.unknown.length)
                rep.notes.push(`${res.unknown.length} not in the subscription table skipped: ${list(res.unknown)}`);
            if (res.inactive.length)
                rep.notes.push(`${res.inactive.length} of an entity whose domain is not confirmed skipped: ${list(res.inactive)}`);
            if (res.missing.length)
                rep.notes.push(`${res.missing.length} in the table not returned (no access or wrong ID): ${list(res.missing)}`);
            const testIds = new Set(arrayFlatMap(Object.values(testSubscriptions), (e) => subscriptionIdsOf(e)));
            const fromTest = subs.filter((s) => testIds.has(s.id)).length;
            if (fromTest)
                rep.notes.push(`${fromTest} mapped by the workflow input table tables.testSubscriptions`);
            return subs.length;
        });
        await step('Costs', async (rep) => {
            if (!subs)
                throw new Error('skipped — the subscriptions could not be read');
            const jobs = arrayFlatMap(subs, (s) => window.months.map((m) => ({ s, m })));
            const failures: string[] = [];
            let withUsd = true;
            const query = async (subscriptionId: string, period: {
                from: string;
                to: string;
            }) => {
                const body = (usd: boolean): CostQueryRequest => ({
                    type: 'AmortizedCost',
                    timeframe: 'Custom',
                    timePeriod: period,
                    dataset: {
                        granularity: 'Daily',
                        aggregation: usd ? { totalCost: { name: 'Cost', function: 'Sum' }, totalCostUSD: { name: 'CostUSD', function: 'Sum' } } : { totalCost: { name: 'Cost', function: 'Sum' } },
                        grouping: [{ type: 'Dimension', name: 'PricingModel' }, { type: 'Dimension', name: 'ChargeType' }],
                        filter: COPILOT_COST_FILTER,
                    },
                });
                if (withUsd) {
                    const r = await settle(api.costQuery(subscriptionId, body(true)));
                    if (r.ok || !/costusd|aggregation|bad ?request|invalid|\b400\b/i.test(r.error))
                        return r;
                    const plain = await settle(api.costQuery(subscriptionId, body(false)));
                    if (!plain.ok)
                        return r;
                    if (withUsd)
                        rep.notes.push('CostUSD is not available for this billing account — costs are read in the billing currency and no Azure exchange rate is stored');
                    withUsd = false;
                    return plain;
                }
                return settle(api.costQuery(subscriptionId, body(false)));
            };
            for (const { s, m, res } of await pmap(jobs, 4, async ({ s, m }) => {
                const period = costPeriod(m, options.today);
                return { s, m, res: period.to < period.from ? { ok: true as const, value: null } : await query(s.id, period) };
            })) {
                const key = cm(s.corp, m);
                if (!res.ok) {
                    failures.push(`${s.name} ${m} ${res.error}`);
                    costFailed.add(key);
                    continue;
                }
                if (!res.value)
                    continue;
                const split = costSplit(res.value, m);
                const acc = costs.get(key) ?? { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 };
                for (const f of ['p3CoveredCost', 'p3UnusedCost', 'paygCost'] as const)
                    acc[f] = Math.round((acc[f] + split[f]) * 1e6) / 1e6;
                costs.set(key, acc);
                fxTotals.set(m, addBillingTotals(fxTotals.get(m) ?? {}, billingTotals(res.value, m)));
                const last = lastBilledDay(res.value);
                if (last && (!billedThrough || last > billedThrough))
                    billedThrough = last;
            }
            costsRan = true;
            rep.notes.push(billedThrough ? `Azure has billed usage through ${billedThrough} (it records usage ${BILLING_LAG_DAYS} day later — later days are pending billing)` : 'no billed Copilot usage yet in the window');
            for (const m of window.months) {
                const fx = billingRate(fxTotals.get(m) ?? {});
                if (!fx.currency)
                    continue;
                billingFx.set(m, fx);
                if (fx.eurPerUsd)
                    rep.notes.push(`${m}: billed in EUR — Azure billing rate 1 USD = ${fx.eurPerUsd} EUR (stored; the app uses it for EUR amounts)`);
                else if (fx.nonUsdWithoutUsd)
                    rep.notes.push(`${m}: billed in ${fx.currency} but Azure returned no USD amount — the stored costs are in ${fx.currency}, not USD`);
                else
                    rep.notes.push(`${m}: billed in ${fx.currency} — no Azure EUR rate (the app uses a rate set by hand in the app, if any)`);
            }
            if (failures.length)
                rep.error = `queries ${failedList(failures)} — those entity-months keep their existing cost values`;
            return jobs.length - failures.length;
        });
        await step('PolicyBilling', async (rep) => {
            if (!subs)
                throw new Error('skipped — the subscriptions could not be read');
            if (!assignment || !dir)
                throw new Error('skipped — needs Directory and Policies');
            const { policies, candidatesOf, excluded } = assignment;
            const directory = dir;
            const subCorp = new Map(subs.map((x) => [x.id, x.corp]));
            const jobs = arrayFlatMap(subs, (s) => window.months.map((m) => ({ s, m })));
            const failures: string[] = [];
            const charges = new Map<string, {
                account: string;
                to: CountryCode;
            }[]>();
            for (const { s, m, res } of await pmap(jobs, 4, async ({ s, m }) => {
                const period = costPeriod(m, options.today);
                const body: CostQueryRequest = {
                    type: 'AmortizedCost',
                    timeframe: 'Custom',
                    timePeriod: period,
                    dataset: {
                        granularity: 'Daily',
                        aggregation: { totalCost: { name: 'Cost', function: 'Sum' } },
                        grouping: [{ type: 'Dimension', name: 'ResourceId' }],
                        filter: COPILOT_COST_FILTER,
                    },
                };
                return { s, m, res: period.to < period.from ? { ok: true as const, value: null } : await settle(api.costQuery(s.id, body)) };
            })) {
                if (!res.ok) {
                    failures.push(`${s.name} ${m} ${res.error}`);
                    continue;
                }
                if (!res.value)
                    continue;
                for (const c of policyCharges(res.value, m))
                    charges.set(m, [...(charges.get(m) ?? []), { account: c.account, to: subCorp.get(c.subscription) ?? s.corp }]);
            }
            if (failures.length) {
                rep.error = `queries ${failedList(failures)} — policy billing is not checked this run (existing values kept)`;
                return 0;
            }
            const unmatched = new Set<string>();
            const excludedAccounts = new Set<string>();
            let count = 0;
            for (const m of window.months) {
                const used: {
                    policyId: string;
                    corp: CountryCode;
                }[] = [];
                for (const [id, months] of Array.from(perUser)) {
                    const corp = directory.get(id)?.corp;
                    if (!corp)
                        continue;
                    for (const [k, v] of Object.entries(months.get(m) ?? {})) {
                        const policyId = policyOnDay(candidatesOf.get(id), dayOfKey(m, k))?.id;
                        if (policyId && v > 0)
                            used.push({ policyId, corp });
                    }
                }
                const res = policyBillingEntries(charges.get(m) ?? [], policies, used, excluded);
                res.unmatched.forEach((a) => unmatched.add(a));
                res.excluded.forEach((a) => excludedAccounts.add(a));
                policyBilling.set(m, res.entries);
                count += res.entries.length;
            }
            if (unmatched.size)
                rep.notes.push(`${unmatched.size} billed account(s) not matched to a current policy (renamed or deleted?): ${[...Array.from(unmatched)].slice(0, 3).join(', ')}${unmatched.size > 3 ? ', …' : ''}`);
            if (excludedAccounts.size)
                rep.notes.push(`${excludedAccounts.size} billed account(s) belong to a policy excluded from user assignment (not a user policy): ${[...Array.from(excludedAccounts)].slice(0, 3).join(', ')}${excludedAccounts.size > 3 ? ', …' : ''}`);
            rep.notes.push('user entities come from the collected days only (policy = the policy of each usage day; days moved off a policy that did not exist yet are added when writing); the list keeps every entity seen this month');
            policyBillingRan = true;
            return count;
        });
        await step('Reservations', async (rep) => {
            if (!subs)
                throw new Error('skipped — the subscriptions could not be read');
            reservations = p3Reservations(await api.reservations(), new Map(subs.map((s) => [s.id, s.corp])), pattern);
            const unscoped = reservations.filter((r) => !r.corp).length;
            if (unscoped)
                rep.notes.push(`${unscoped} P3 reservation(s) not scoped to one entity subscription — ignored`);
            return reservations.length;
        });
        await step('ReservationSummaries', async (rep) => {
            if (!reservations)
                throw new Error('skipped — the reservations could not be read');
            const scoped = reservations.filter((r): r is P3Reservation & {
                corp: CountryCode;
            } => r.corp !== undefined);
            const failures: string[] = [];
            const byCorp = new Map<CountryCode, ReservationSummary[]>();
            for (const { r, res } of await pmap(scoped, 2, async (r) => ({ r, res: await settle(api.reservationSummaries(r.orderId, r.reservationId)) }))) {
                if (!res.ok) {
                    failures.push(`${r.reservationId} ${res.error}`);
                    utilFailed.add(r.corp);
                }
                else
                    byCorp.set(r.corp, [...(byCorp.get(r.corp) ?? []), ...res.value]);
            }
            for (const [corp, list] of Array.from(byCorp))
                for (const [m, acc] of Array.from(utilizationByMonth(list, window.months)))
                    util.set(cm(corp, m), utilizationValue(acc));
            utilRan = true;
            if (failures.length)
                rep.error = `${failedList(failures)} — P3Utilization keeps its existing value for those entities`;
            return util.size;
        });
    }
    const multiP3 = new Set<string>();
    const monthly: CorpMonth[] = [];
    for (const corp of active) {
        for (const month of window.months) {
            const values: MonthlyValues = {};
            const unknown = new Set<MonthlyField>();
            const p = price.get(month);
            if (p === undefined)
                unknown.add('unitPrice');
            else
                values.unitPrice = p;
            if (!subs)
                AZURE_FIELDS.forEach((f) => unknown.add(f));
            else {
                const mine = subs.filter((s) => s.corp === corp);
                values.subscriptionName = subscriptionNames(mine);
                if (mine.length) {
                    const c = costs.get(cm(corp, month));
                    if (!costsRan || costFailed.has(cm(corp, month)))
                        COST_FIELDS.forEach((f) => unknown.add(f));
                    else
                        Object.assign(values, c ?? { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 });
                }
                if (!reservations)
                    (['p3Tier', 'p3Expiry', 'p3Utilization'] as const).forEach((f) => unknown.add(f));
                else {
                    const r = p3ForMonth(reservations, corp, month);
                    if (r.count > 1)
                        multiP3.add(`${corp} ${month}`);
                    values.p3Tier = r.p3Tier;
                    values.p3Expiry = r.p3Expiry;
                    if (!utilRan || utilFailed.has(corp))
                        unknown.add('p3Utilization');
                    else
                        values.p3Utilization = util.get(cm(corp, month));
                }
            }
            for (const f of Array.from(unknown))
                delete values[f];
            const billing: CorpMonth['billing'] = {};
            if (billedThrough && subs?.some((s) => s.corp === corp) && !COST_FIELDS.some((f) => unknown.has(f)))
                billing.billedThrough = billedThrough;
            if (policyBillingRan)
                billing.policyBilling = (policyBilling.get(month) ?? []).filter((e) => e.to.includes(corp) || e.usedBy.includes(corp));
            if (month === currentMonth && configured?.[corp] !== undefined)
                billing.configuredUsers = configured[corp];
            const fx = billingFx.get(month);
            if (fx?.currency)
                billing.billingFx = { currency: fx.currency, ...(fx.eurPerUsd ? { eurPerUsd: fx.eurPerUsd } : {}) };
            monthly.push({ corp, month, values, unknown: [...Array.from(unknown)], billing });
        }
    }
    if (multiP3.size)
        steps.find((s) => s.step === 'Reservations')?.notes.push(`several P3 reservations active in ${[...Array.from(multiP3)].slice(0, 3).join(', ')} — the one ending last is shown`);
    const monthlyOf = new Map(monthly.map((m) => [cm(m.corp, m.month), m.values]));
    const usage: {
        corp: CountryCode;
        row: UsageRow;
    }[] = [];
    const policyById = new Map((assignment?.policies ?? []).map((p) => [p.id, p]));
    const usedPolicies = new Set<string>();
    if (dir && assignment) {
        for (const [id, months] of Array.from(perUser)) {
            const u = dir.get(id) as UserEntry & {
                corp: CountryCode;
            };
            const candidates = assignment.candidatesOf.get(id);
            for (const [month, daily] of Array.from(months)) {
                const byPolicy = new Map<string, DailyCredits>();
                for (const [k, v] of Object.entries(daily)) {
                    const pid = policyOnDay(candidates, dayOfKey(month, k))?.id ?? '';
                    byPolicy.set(pid, { ...byPolicy.get(pid), [k]: v });
                }
                for (const [pid, credits] of Array.from(byPolicy)) {
                    const policyId = pid || undefined;
                    if (month === currentMonth && policyId)
                        usedPolicies.add(cm(u.corp, policyId));
                    usage.push({ corp: u.corp, row: { rowKey: userRowKey(month, u.id, policyId), month, userId: u.id, userName: u.name, ...(u.department ? { department: u.department } : {}), dailyCredits: credits, ...policyFields(policyById.get(pid)), ...monthlyOf.get(cm(u.corp, month)) } });
                }
            }
        }
        const noCorp: string[] = [];
        const inactive: string[] = [];
        for (const p of assignment.policies) {
            if (!p.corp) {
                noCorp.push(p.name);
                continue;
            }
            if (!active.includes(p.corp)) {
                inactive.push(p.name);
                continue;
            }
            if (usedPolicies.has(cm(p.corp, p.id)))
                continue;
            usage.push({ corp: p.corp, row: { rowKey: policyRowKey(currentMonth, p.id), month: currentMonth, dailyCredits: {}, ...policyFields(p), ...monthlyOf.get(cm(p.corp, currentMonth)) } });
        }
        if (noCorp.length)
            policiesRep.notes.push(`${noCorp.length} without an entity code in the name — no policy row (${noCorp.slice(0, 3).join(', ')}${noCorp.length > 3 ? ', …' : ''})`);
        if (inactive.length)
            policiesRep.notes.push(`${inactive.length} for an entity whose domain is not confirmed — no policy row (${inactive.slice(0, 3).join(', ')}${inactive.length > 3 ? ', …' : ''})`);
    }
    for (const m of monthly) {
        const billing: Pick<UsageRow, 'billedThrough' | 'policyBilling' | 'configuredUsers' | 'billingCurrency' | 'billingEurPerUsd'> = {};
        if (m.billing.billedThrough)
            billing.billedThrough = m.billing.billedThrough;
        if (m.billing.policyBilling)
            billing.policyBilling = policyBillingJson(m.billing.policyBilling);
        if (m.billing.configuredUsers !== undefined)
            billing.configuredUsers = m.billing.configuredUsers;
        if (m.billing.billingFx && m.billing.billingFx.currency !== 'USD') {
            billing.billingCurrency = m.billing.billingFx.currency;
            if (m.billing.billingFx.eurPerUsd)
                billing.billingEurPerUsd = m.billing.billingFx.eurPerUsd;
        }
        usage.push({ corp: m.corp, row: { rowKey: corpRowKey(m.month), month: m.month, dailyCredits: {}, ...m.values, ...billing } });
    }
    usage.sort((a, b) => a.corp.localeCompare(b.corp) || a.row.rowKey.localeCompare(b.row.rowKey));
    return {
        usage,
        steps,
        window,
        collected: { userDays: userDays.sort() },
        classifiedUsers: dir && assignment ? [...Array.from(dir.entries())].filter(([, u]) => u.corp).map(([id]) => id) : [],
        candidates: assignment?.candidatesOf ?? new Map(),
        policies: assignment?.policies ?? [],
        policyBilling: policyBillingRan ? policyBilling : undefined,
        monthly,
        unclassified: objectFromEntries([...Array.from(unclassifiedUsers)].map(([k, v]) => [k, v.size])),
        unconfirmed: objectFromEntries([...Array.from(unconfirmedUsers)].map(([k, v]) => [k, v.size])),
        activeCorps: active,
        warnings,
    };
}

// ─── region ──────────────────────────────────────────────────────────────────
const REGION_NAMES = ['Title', ...REGION_COLUMNS.map((c) => c.name)];
const round_region = (v: number) => Math.round(v * 1e6) / 1e6;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const message_region = (e: unknown) => (e instanceof Error ? e.message : String(e));
const runStamp = (i: number) => `9999-12-31T${String(i).padStart(9, '0')}`;
function applyOps(rows: readonly UsageRow[], ops: readonly WriteOp[]): UsageRow[] {
    const out = [...rows];
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const Modified = runStamp(i);
        if (op.id === undefined) {
            const row = itemToUsage({ ...op.fields, Modified });
            if (row)
                out.push(row);
            continue;
        }
        const at = out.findIndex((r) => r.id === op.id);
        if (at < 0)
            continue;
        const fields: Record<string, unknown> = usageToFields(out[at]);
        for (const [k, v] of Object.entries(op.fields)) {
            if (v === null)
                delete fields[k];
            else
                fields[k] = v;
        }
        const row = itemToUsage({ ...fields, ID: op.id, Modified });
        if (row)
            out[at] = row;
    }
    return out;
}
function corpRegionRow(corp: CountryCode, month: string, rows: readonly UsageRow[]): RegionRow | null {
    const mine = rows.filter((r) => r.month === month);
    if (!mine.length)
        return null;
    const daily: DailyCredits = {};
    const users = new Map<string, number>();
    for (const r of [...mine].sort((a, b) => a.rowKey.localeCompare(b.rowKey))) {
        const k = parseRowKey(r.rowKey);
        if (k?.kind !== 'user')
            continue;
        let total = 0;
        for (const [d, v] of Object.entries(r.dailyCredits)) {
            daily[d] = (daily[d] ?? 0) + v;
            total += v;
        }
        const id = (r.userId ?? k.userId ?? '').toLowerCase();
        if (id)
            users.set(id, (users.get(id) ?? 0) + total);
    }
    for (const d of Object.keys(daily))
        daily[d] = round_region(daily[d]);
    const row: RegionRow = {
        rowKey: regionRowKey(month, corp),
        month,
        corp,
        dailyCredits: daily,
        activeUsers: [...Array.from(users.values())].filter((v) => v > 0).length,
    };
    const target = row as unknown as Record<string, unknown>;
    for (const f of MONTHLY_VALUE_FIELDS) {
        const v = monthlyValueOf(mine, f);
        if (v !== undefined && v !== null && v !== '')
            target[f] = v;
    }
    const configured = latestModified(mine.filter((r) => parseRowKey(r.rowKey)?.kind === 'corp' && isNum(r.configuredUsers)))?.configuredUsers;
    if (isNum(configured))
        row.configuredUsers = configured;
    return row;
}
function totalRegionRow(month: string, corpRows: readonly RegionRow[]): {
    row: RegionRow;
    notes: string[];
} {
    const daily: DailyCredits = {};
    for (const r of corpRows)
        for (const [d, v] of Object.entries(r.dailyCredits))
            daily[d] = (daily[d] ?? 0) + v;
    for (const d of Object.keys(daily))
        daily[d] = round_region(daily[d]);
    const sum = (f: 'p3CoveredCost' | 'p3UnusedCost' | 'paygCost') => {
        const values = corpRows.map((r) => r[f]).filter((arg0): arg0 is number => isNum(arg0));
        return values.length ? round_region(values.reduce((s, v) => s + v, 0)) : undefined;
    };
    const notes: string[] = [];
    const prices = corpRows.filter((r) => isNum(r.unitPrice));
    let unitPrice: number | undefined;
    if (prices.length) {
        const first = prices[0].unitPrice as number;
        if (prices.every((r) => Math.abs((r.unitPrice as number) - first) < 1e-9))
            unitPrice = first;
        else
            notes.push(`${month}: UnitPrice differs between entities (${prices.map((r) => `${r.corp} ${r.unitPrice}`).join(', ')}) — left blank on the ${ORG_TOTAL} row.`);
    }
    const configured = corpRows.map((r) => r.configuredUsers).filter((arg0): arg0 is number => isNum(arg0));
    const row: RegionRow = {
        rowKey: regionRowKey(month, ORG_TOTAL),
        month,
        corp: ORG_TOTAL,
        dailyCredits: daily,
        activeUsers: corpRows.reduce((s, r) => s + (r.activeUsers ?? 0), 0),
        ...(configured.length ? { configuredUsers: configured.reduce((s, v) => s + v, 0) } : {}),
        unitPrice,
        p3CoveredCost: sum('p3CoveredCost'),
        p3UnusedCost: sum('p3UnusedCost'),
        paygCost: sum('paygCost'),
    };
    return { row, notes };
}
interface RegionPlan {
    ops: WriteOp[];
    unchanged: number;
    notes: string[];
}
function planRegion(months: readonly string[], settled: ReadonlyMap<CountryCode, readonly UsageRow[]>, existing: readonly RegionRow[]): RegionPlan {
    const byKey = new Map<string, RegionRow>();
    for (const r of existing) {
        const prev = byKey.get(r.rowKey);
        if (!prev || latestModified([prev, r]) === r)
            byKey.set(r.rowKey, r);
    }
    const ops: WriteOp[] = [];
    const notes: string[] = [];
    let unchanged = 0;
    for (const month of months) {
        const finals: RegionRow[] = [];
        const next: RegionRow[] = [];
        for (const corp of COUNTRY_CODES) {
            const old = byKey.get(regionRowKey(month, corp));
            const rows = settled.get(corp);
            const fresh = rows ? corpRegionRow(corp, month, rows) : null;
            if (fresh) {
                finals.push(fresh);
                next.push(fresh);
            }
            else if (old)
                finals.push(old);
        }
        if (!finals.length)
            continue;
        const total = totalRegionRow(month, finals);
        notes.push(...total.notes);
        next.push(total.row);
        for (const row of next) {
            const fields = regionToFields(row);
            const old = byKey.get(row.rowKey);
            if (!old)
                ops.push({ key: row.rowKey, fields });
            else {
                const patch = diffFields(fields, regionToFields(old), REGION_NAMES);
                if (patch)
                    ops.push({ id: old.id, key: row.rowKey, fields: patch });
                else
                    unchanged++;
            }
        }
    }
    return { ops, unchanged, notes };
}
async function writeRegion(sink: Sink, months: readonly string[], settled: ReadonlyMap<CountryCode, readonly UsageRow[]>, skipped: ReadonlyMap<CountryCode, string>): Promise<ListWriteReport | null> {
    const list = ORG_LIST_TITLE;
    const notes = [...Array.from(skipped)].map(([corp, why]) => `${corp}: ${dataListTitle(corp)} ${why} — kept the previous ${list} row(s) of ${corp}.`);
    const existing: RegionRow[] = [];
    try {
        for (const m of months)
            existing.push(...(await sink.readRegion(m)));
    }
    catch (e: unknown) {
        const wanted = planRegion(months, settled, []).ops.length;
        if (!wanted && !notes.length)
            return null;
        return { list, created: 0, updated: 0, unchanged: 0, failed: wanted, errors: [message_region(e)], ...(notes.length ? { notes } : {}) };
    }
    const plan = planRegion(months, settled, existing);
    notes.push(...plan.notes);
    if (!plan.ops.length && !plan.unchanged && !notes.length)
        return null;
    let counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] };
    if (plan.ops.length) {
        try {
            counts = await sink.write(list, plan.ops);
        }
        catch (e: unknown) {
            counts = { created: 0, updated: 0, failed: plan.ops.length, errors: [message_region(e)] };
        }
    }
    return { list, ...counts, unchanged: plan.unchanged, ...(notes.length ? { notes } : {}) };
}

// ─── sink ────────────────────────────────────────────────────────────────────
interface WriteOp {
    id?: number;
    key: string;
    fields: Record<string, unknown>;
}
interface WriteCounts {
    created: number;
    updated: number;
    failed: number;
    errors: string[];
}
interface ListWriteReport extends WriteCounts {
    list: string;
    unchanged: number;
    notes?: string[];
}
interface Sink {
    describe(): string;
    readUsage(corp: CountryCode, month: string): Promise<UsageRow[]>;
    readRegion(month: string): Promise<RegionRow[]>;
    write(list: string, ops: WriteOp[]): Promise<WriteCounts>;
}
const message_sink = (e: unknown) => (e instanceof Error ? e.message : String(e));
function same(a: unknown, b: unknown): boolean {
    const na = a === undefined || a === null || a === '';
    const nb = b === undefined || b === null || b === '';
    if (na || nb)
        return na && nb;
    if (typeof a === 'number' || typeof b === 'number')
        return Math.abs(Number(a) - Number(b)) < 1e-9;
    return String(a) === String(b);
}
const USAGE_NAMES = ['Title', ...USAGE_COLUMNS.map((c) => c.name)];
function diffFields(next: Record<string, unknown>, existing: Record<string, unknown>, names: readonly string[] = USAGE_NAMES): Record<string, unknown> | null {
    const patch: Record<string, unknown> = {};
    for (const n of names)
        if (!same(next[n], existing[n]))
            patch[n] = next[n] ?? null;
    return Object.keys(patch).length ? patch : null;
}
interface ExistingRows {
    usage: Map<CountryCode, UsageRow[]>;
}
interface WritePlan {
    ops: Map<string, WriteOp[]>;
    unchanged: Map<string, number>;
    warnings: string[];
}
interface Slot {
    corp: CountryCode;
    original?: UsageRow;
    row: UsageRow;
    touched: boolean;
}
const cloneRow = (r: UsageRow): UsageRow => ({ ...r, dailyCredits: { ...r.dailyCredits } });
const NO_POLICY_FIELDS = { policyName: undefined, policyStatus: undefined, policyLimit: undefined, policyPerUserLimit: undefined, memberCount: undefined };
const policyStale = (row: UsageRow, p: PolicyInfo) => {
    const f = policyFields(p);
    return (!same(row.policyName, f.policyName) ||
        !same(row.policyStatus, f.policyStatus) ||
        !same(row.policyLimit, f.policyLimit) ||
        !same(row.policyPerUserLimit, f.policyPerUserLimit) ||
        !same(row.memberCount, f.memberCount));
};
function planWrites(result: CollectResult, existing: ExistingRows): WritePlan {
    const ops = new Map<string, WriteOp[]>();
    const unchanged = new Map<string, number>();
    const warnings: string[] = [];
    const push = (list: string, op: WriteOp) => ops.set(list, [...(ops.get(list) ?? []), op]);
    const keep = (list: string) => unchanged.set(list, (unchanged.get(list) ?? 0) + 1);
    const classified = new Set(result.classifiedUsers);
    const policyById = new Map(result.policies.map((p) => [p.id, p]));
    const monthlyOf = new Map(result.monthly.map((m) => [`${m.corp}|${m.month}`, m]));
    const currentMonth = arrayAt(result.window.months, -1);
    for (const month of result.window.months) {
        const slots = new Map<string, Slot>();
        const slotKey = (corp: CountryCode, rowKey: string) => `${corp}|${rowKey}`;
        for (const [corp, rows] of Array.from(existing.usage)) {
            for (const r of rows) {
                if (r.month !== month)
                    continue;
                const prev = slots.get(slotKey(corp, r.rowKey));
                if (!prev?.original || latestModified([prev.original, r]) === r)
                    slots.set(slotKey(corp, r.rowKey), { corp, original: r, row: cloneRow(r), touched: false });
            }
        }
        const create = (corp: CountryCode, row: UsageRow): Slot => {
            const s: Slot = { corp, row: { ...row, dailyCredits: {} }, touched: true };
            slots.set(slotKey(corp, row.rowKey), s);
            return s;
        };
        const writable = (corp: CountryCode) => existing.usage.has(corp);
        const keys = result.collected.userDays.filter((d) => monthOf(d) === month).map(arg0 => dayKey(arg0));
        const runUser = new Map<string, {
            corp: CountryCode;
            row: UsageRow;
        }[]>();
        for (const u of result.usage)
            if (u.row.month === month && u.row.userId)
                runUser.set(u.row.userId.toLowerCase(), [...(runUser.get(u.row.userId.toLowerCase()) ?? []), u]);
        const userSlots = new Map<string, Slot[]>();
        for (const s of Array.from(slots.values())) {
            const k = parseRowKey(s.row.rowKey);
            if (k?.kind === 'user' && k.userId)
                userSlots.set(k.userId.toLowerCase(), [...(userSlots.get(k.userId.toLowerCase()) ?? []), s]);
        }
        const moved = new Set<string>();
        for (const [id, mine] of Array.from(userSlots)) {
            const candidates = result.candidates.get(id);
            if (!classified.has(id) || !candidates)
                continue;
            for (const s of [...mine]) {
                const p = policyById.get(policyIdOf(s.row) ?? '');
                const userId = parseRowKey(s.row.rowKey)?.userId;
                if (!p || !userId)
                    continue;
                for (const k of Object.keys(s.row.dailyCredits)) {
                    const day = dayOfKey(month, k);
                    if (existedOn(p, day))
                        continue;
                    const v = s.row.dailyCredits[k];
                    delete s.row.dailyCredits[k];
                    s.touched = true;
                    if (!(v > 0))
                        continue;
                    const key = userRowKey(month, userId, policyOnDay(candidates, day)?.id);
                    let t = slots.get(slotKey(s.corp, key));
                    if (!t) {
                        t = create(s.corp, { ...s.row, id: undefined, modified: undefined, rowKey: key });
                        mine.push(t);
                    }
                    t.touched = true;
                    if (t.row.dailyCredits[k] === undefined)
                        t.row.dailyCredits[k] = v;
                    moved.add(`${slotKey(s.corp, key)}|${k}`);
                }
            }
        }
        for (const id of Array.from(new Set([...Array.from(runUser.keys()), ...Array.from(userSlots.keys())]))) {
            if (!classified.has(id))
                continue;
            const runs = runUser.get(id) ?? [];
            const mine = userSlots.get(id) ?? [];
            const ownOf = (run: {
                corp: CountryCode;
                row: UsageRow;
            }) => (writable(run.corp) ? slots.get(slotKey(run.corp, run.row.rowKey)) : undefined);
            for (const run of runs) {
                const own = ownOf(run);
                if (own)
                    own.touched = true;
            }
            for (const k of keys) {
                const run = runs.find((r) => r.row.dailyCredits[k] !== undefined);
                const v = run?.row.dailyCredits[k] ?? 0;
                const holders = mine.filter((s) => s.row.dailyCredits[k] !== undefined);
                if (holders.length) {
                    const own = run ? ownOf(run) : undefined;
                    const primary = v > 0 ? (holders.find((s) => s === own) ?? holders[0]) : undefined;
                    for (const h of holders) {
                        if (h === primary) {
                            if (!same(h.row.dailyCredits[k], v)) {
                                h.row.dailyCredits[k] = v;
                                h.touched = true;
                            }
                        }
                        else {
                            delete h.row.dailyCredits[k];
                            h.touched = true;
                        }
                    }
                }
                else if (v > 0 && run && writable(run.corp)) {
                    let own = ownOf(run);
                    if (!own)
                        mine.push((own = create(run.corp, run.row)));
                    own.row.dailyCredits[k] = v;
                }
            }
        }
        for (const u of result.usage) {
            if (u.row.month !== month || !writable(u.corp))
                continue;
            const k = parseRowKey(u.row.rowKey);
            if (k?.kind === 'policy') {
                const hasUsers = [...Array.from(slots.values())].some((s) => s.corp === u.corp && parseRowKey(s.row.rowKey)?.kind === 'user' && policyIdOf(s.row) === k.policyId);
                if (hasUsers)
                    continue;
            }
            else if (k?.kind !== 'corp')
                continue;
            const s = slots.get(slotKey(u.corp, u.row.rowKey)) ?? create(u.corp, u.row);
            s.touched = true;
        }
        if (month === currentMonth) {
            for (const p of result.policies) {
                for (const corp of Array.from(existing.usage.keys())) {
                    const group = [...Array.from(slots.values())].filter((s) => s.corp === corp && s.original && policyIdOf(s.row) === p.id);
                    if (!group.length || group.some((s) => s.touched))
                        continue;
                    const latest = latestModified(group.map((s) => s.original as UsageRow));
                    const s = group.find((g) => g.original === latest);
                    if (s && policyStale(s.row, p))
                        s.touched = true;
                }
            }
        }
        const collectedKeys = new Set(keys);
        const finalDays: {
            day: string;
            policyId: string;
            corp: CountryCode;
            userId: string;
        }[] = [];
        for (const s of Array.from(slots.values())) {
            const k = parseRowKey(s.row.rowKey);
            const pid = policyIdOf(s.row);
            if (k?.kind !== 'user' || !pid || !classified.has((k.userId ?? '').toLowerCase()))
                continue;
            for (const [d, v] of Object.entries(s.row.dailyCredits))
                if (v > 0 && (collectedKeys.has(d) || moved.has(`${slotKey(s.corp, s.row.rowKey)}|${d}`)))
                    finalDays.push({ day: dayOfKey(month, d), policyId: pid, corp: s.corp, userId: (k.userId ?? '').toLowerCase() });
        }
        for (const runs of Array.from(runUser.values())) {
            for (const r of runs) {
                const pid = policyIdOf(r.row);
                if (writable(r.corp) || !pid)
                    continue;
                for (const [d, v] of Object.entries(r.row.dailyCredits))
                    if (v > 0)
                        finalDays.push({ day: dayOfKey(month, d), policyId: pid, corp: r.corp, userId: (r.row.userId ?? '').toLowerCase() });
            }
        }
        const withOtherCorpCredits = (e: PolicyBillingEntry): PolicyBillingEntry => {
            const id = e.id?.toLowerCase();
            if (!id || e.to.length !== 1)
                return e;
            const credits: Partial<Record<CountryCode, number>> = {};
            for (const corp of Array.from(existing.usage.keys())) {
                if (e.to.includes(corp))
                    continue;
                const cutoff = monthlyOf.get(`${corp}|${month}`)?.billing.billedThrough ?? slots.get(slotKey(corp, corpRowKey(month)))?.original?.billedThrough;
                if (!cutoff)
                    continue;
                const rows = [...Array.from(slots.values())].filter((s) => s.corp === corp && parseRowKey(s.row.rowKey)?.kind === 'user' && policyIdOf(s.row)?.toLowerCase() === id);
                if (!rows.length)
                    continue;
                credits[corp] = rows.reduce((sum, s) => sum + sumDaily(month, s.row.dailyCredits, monthStart(month), minDate(cutoff, monthEnd(month))), 0);
            }
            return Object.keys(credits).length ? { ...e, credits } : e;
        };
        const billingEntries = result.policyBilling?.get(month);
        const finalBilling = billingEntries ? withUsedBy(billingEntries, finalDays).map((e) => withOtherCorpCredits(e)) : undefined;
        if (finalBilling)
            warnings.push(...policyWarnings(month, finalBilling));
        const createdDay = new Map<string, {
            day: string;
            policy: PolicyInfo;
            users: Set<string>;
            corps: Set<CountryCode>;
        }>();
        for (const f of finalDays) {
            const p = policyById.get(f.policyId);
            if (!p || !createdOn(p, f.day))
                continue;
            const g = createdDay.get(`${f.day}|${p.id}`) ?? { day: f.day, policy: p, users: new Set<string>(), corps: new Set<CountryCode>() };
            g.users.add(f.userId);
            g.corps.add(f.corp);
            createdDay.set(`${f.day}|${p.id}`, g);
        }
        for (const g of [...Array.from(createdDay.values())].sort((a, b) => a.day.localeCompare(b.day) || a.policy.name.localeCompare(b.policy.name)))
            warnings.push(`${g.day}: ${g.users.size} user(s) (${[...Array.from(g.corps)].sort().join(', ')}) used credits on the day policy '${g.policy.name}' was created (${g.policy.created}) — usage is daily and cannot be split at that time, so the whole day is shown under '${g.policy.name}'; part of it may have been billed to the previous policy (check the bill)`);
        const latestOfCorp = new Map<CountryCode, UsageRow | undefined>();
        for (const corp of Array.from(existing.usage.keys()))
            latestOfCorp.set(corp, latestModified([...Array.from(slots.values())].filter((s) => s.corp === corp && s.original).map((s) => s.original as UsageRow)));
        for (const s of [...Array.from(slots.values())].sort((a, b) => a.corp.localeCompare(b.corp) || a.row.rowKey.localeCompare(b.row.rowKey))) {
            const list = dataListTitle(s.corp);
            if (!s.touched)
                continue;
            const target = s.row;
            const k = parseRowKey(target.rowKey);
            const pid = policyIdOf(target);
            if (!pid)
                Object.assign(target, NO_POLICY_FIELDS);
            else {
                const p = policyById.get(pid);
                if (p)
                    Object.assign(target, NO_POLICY_FIELDS, policyFields(p));
            }
            if (k?.kind === 'user') {
                const run = runUser.get((k.userId ?? '').toLowerCase())?.[0]?.row;
                target.userName = run?.userName ?? target.userName;
                if (run)
                    target.department = run.department;
            }
            else {
                target.userId = undefined;
                target.userName = undefined;
                target.department = undefined;
            }
            const m = monthlyOf.get(`${s.corp}|${month}`);
            if (m) {
                const latest = latestOfCorp.get(s.corp);
                const t = target as unknown as Record<string, unknown>;
                for (const f of MONTHLY_FIELDS)
                    t[f] = m.unknown.includes(f) ? latest?.[f] : m.values[f];
                if (k?.kind === 'corp') {
                    if (m.billing.billedThrough)
                        target.billedThrough = m.billing.billedThrough;
                    if (m.billing.configuredUsers !== undefined)
                        target.configuredUsers = m.billing.configuredUsers;
                    if (m.billing.billingFx && m.billing.billingFx.currency !== 'USD') {
                        target.billingCurrency = m.billing.billingFx.currency;
                        target.billingEurPerUsd = m.billing.billingFx.eurPerUsd;
                    }
                    if (m.billing.policyBilling) {
                        const mine = finalBilling
                            ? finalBilling.filter((e) => e.to.includes(s.corp) || e.usedBy.includes(s.corp)).map((e) => (e.to.includes(s.corp) ? e : { ...e, credits: undefined }))
                            : m.billing.policyBilling;
                        target.policyBilling = mergePolicyBilling(s.original?.policyBilling, mine);
                    }
                }
            }
            const next = usageToFields(target);
            if (!s.original)
                push(list, { key: target.rowKey, fields: next });
            else {
                const patch = diffFields(next, usageToFields(s.original), USAGE_NAMES);
                if (patch)
                    push(list, { id: s.original.id, key: target.rowKey, fields: patch });
                else
                    keep(list);
            }
        }
    }
    return { ops, unchanged, warnings };
}
async function writeResult(sink: Sink, result: CollectResult): Promise<ListWriteReport[]> {
    const usage = new Map<CountryCode, UsageRow[]>();
    const readErrors = new Map<string, string>();
    await pmap(COUNTRY_CODES, 4, async (corp) => {
        try {
            const rows: UsageRow[] = [];
            for (const m of result.window.months)
                rows.push(...(await sink.readUsage(corp, m)));
            usage.set(corp, rows);
        }
        catch (e: unknown) {
            readErrors.set(dataListTitle(corp), message_sink(e));
        }
    });
    const plan = planWrites(result, { usage });
    for (const w of plan.warnings)
        if (!result.warnings.includes(w))
            result.warnings.push(w);
    const reports: ListWriteReport[] = [];
    const settled = new Map<CountryCode, UsageRow[]>();
    const skipped = new Map<CountryCode, string>();
    for (const corp of COUNTRY_CODES) {
        const list = dataListTitle(corp);
        const readError = readErrors.get(list);
        if (readError) {
            let wanted = 0;
            for (const u of result.usage)
                if (u.corp === corp)
                    wanted++;
            reports.push({ list, created: 0, updated: 0, unchanged: 0, failed: wanted, errors: [readError] });
            skipped.set(corp, 'could not be read');
            continue;
        }
        const ops = plan.ops.get(list) ?? [];
        const unchangedCount = plan.unchanged.get(list) ?? 0;
        if (!ops.length && !unchangedCount) {
            settled.set(corp, usage.get(corp) ?? []);
            continue;
        }
        let counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] };
        if (ops.length) {
            try {
                counts = await sink.write(list, ops);
            }
            catch (e: unknown) {
                counts = { created: 0, updated: 0, failed: ops.length, errors: [message_sink(e)] };
            }
        }
        reports.push({ list, ...counts, unchanged: unchangedCount });
        if (counts.failed > 0)
            skipped.set(corp, `had ${counts.failed} failed write(s)`);
        else
            settled.set(corp, applyOps(usage.get(corp) ?? [], ops));
    }
    const region = await writeRegion(sink, result.window.months, settled, skipped);
    if (region)
        reports.push(region);
    return reports;
}

// ─── api ─────────────────────────────────────────────────────────────────────
const GRAPH = 'https://graph.microsoft.com';
const ARM = 'https://management.azure.com';
const PRICES = 'https://prices.azure.com';
const COPILOT_COST = `${GRAPH}/beta/copilot/costManagement`;
const API_VERSION = {
    subscriptions: '2022-12-01',
    costQuery: '2026-06-01',
    reservations: '2022-11-01',
    reservationSummaries: '2026-06-01',
} as const;
function query(params: Record<string, string | number | undefined>): string {
    const parts = Object.entries(params)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
    return parts.length ? `?${parts.join('&')}` : '';
}

// ─── replay ──────────────────────────────────────────────────────────────────
interface JsonObject {
    [key: string]: unknown;
}
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
function parseJson(text: string, what: string): unknown {
    try {
        const value: unknown = JSON.parse(text);
        return value;
    }
    catch (e: unknown) {
        throw new Error(`${what} is not valid JSON: ${errorMessage(e)}`);
    }
}
function parseJsonOrText(text: string): unknown {
    try {
        const value: unknown = JSON.parse(text);
        return value;
    }
    catch {
        return text;
    }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
interface Need {
    key: string;
    call: string;
    method: 'GET' | 'POST';
    url: string;
    fallbackUrl?: string;
    headers: Record<string, string>;
    body?: unknown;
    auth: 'graph' | 'arm' | 'none';
    paging: 'odata' | 'cost' | 'none';
    list?: string;
    month?: string;
    site?: string;
}
interface SiteRef {
    siteId?: string;
    listIds?: Record<string, string>;
    siteUrl?: string;
}
const JSON_ACCEPT = { Accept: 'application/json' };
const LIST_PREFER = { Accept: 'application/json', Prefer: 'HonorNonIndexedQueriesWarningMayFailRandomly' };
const graphGet = (key: string, call: string, url: string): Need => ({ key, call, method: 'GET', url, headers: JSON_ACCEPT, auth: 'graph', paging: 'odata' });
const armGet = (key: string, call: string, url: string): Need => ({ key, call, method: 'GET', url, headers: JSON_ACCEPT, auth: 'arm', paging: 'odata' });
const NEEDS = {
    users: (): Need => graphGet('users', 'users', `${GRAPH}/v1.0/users${query({ $select: 'id,displayName,mail,userPrincipalName,department', $top: 999 })}`),
    userCount: (): Need => ({
        ...graphGet('userCount', 'userCount', `${GRAPH}/v1.0/users${query({ $select: 'id', $top: 1, $count: 'true' })}`),
        headers: { Accept: 'application/json', ConsistencyLevel: 'eventual' },
        paging: 'none',
    }),
    userUsage: (day: string): Need => ({
        ...graphGet(`userUsage|${day}`, 'userUsage', `${COPILOT_COST}/usageReports/userUsageRecords${query({ startDate: day, endDate: addDays(day, 1) })}`),
        fallbackUrl: `${COPILOT_COST}/usageReports/userUsageRecords${query({ startDate: day, endDate: day })}`,
    }),
    policies: (): Need => graphGet('policies', 'policies', `${COPILOT_COST}/spendingPolicies`),
    assignedGroups: (policyId: string): Need => graphGet(`assignedGroups|${policyId}`, 'assignedGroups', `${COPILOT_COST}/spendingPolicies/${policyId}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups`),
    groupMemberIds: (groupId: string): Need => graphGet(`groupMemberIds|${groupId}`, 'groupMemberIds', `${GRAPH}/v1.0/groups/${groupId}/transitiveMembers/microsoft.graph.user${query({ $select: 'id,mail,userPrincipalName', $top: 999 })}`),
    subscriptions: (): Need => armGet('subscriptions', 'subscriptions', `${ARM}/subscriptions${query({ 'api-version': API_VERSION.subscriptions })}`),
    costQuery: (subscriptionId: string, body: CostQueryRequest): Need => ({
        key: `costQuery|${subscriptionId}|${body.timePeriod.from}|${body.timePeriod.to}|${body.dataset.grouping.map((g) => g.name).join('+')}${Object.values(body.dataset.aggregation).some((a) => a.name === 'CostUSD') ? '|usd' : ''}`,
        call: 'costQuery',
        method: 'POST',
        url: `${ARM}/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query${query({ 'api-version': API_VERSION.costQuery })}`,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body,
        auth: 'arm',
        paging: 'cost',
    }),
    retailPrices: (): Need => ({
        key: 'retailPrices',
        call: 'retailPrices',
        method: 'GET',
        url: `${PRICES}/api/retail/prices${query({ currencyCode: "'USD'", $filter: "meterName eq 'Pay As You Go Copilot Credit'" })}`,
        headers: JSON_ACCEPT,
        auth: 'none',
        paging: 'odata',
    }),
    reservations: (): Need => armGet('reservations', 'reservations', `${ARM}/providers/Microsoft.Capacity/reservations${query({ 'api-version': API_VERSION.reservations })}`),
    reservationSummaries: (orderId: string, reservationId: string): Need => armGet(`reservationSummaries|${orderId}|${reservationId}`, 'reservationSummaries', `${ARM}/providers/Microsoft.Capacity/reservationorders/${orderId}/reservations/${reservationId}/providers/Microsoft.Consumption/reservationSummaries${query({ grain: 'monthly', 'api-version': API_VERSION.reservationSummaries })}`),
};
function itemFieldNames(list: string): string[] {
    const columns = list === ORG_LIST_TITLE ? REGION_COLUMNS : list === ENTITIES_LIST_TITLE ? ENTITY_COLUMNS : USAGE_COLUMNS;
    return ['Title', 'Modified', ...columns.map((c) => c.name)];
}
const siteIdOf = (site: SiteRef) => site.siteId ?? '{siteId}';
const listIdOf = (site: SiteRef, list: string) => (site.listIds ? site.listIds[list] : undefined) ?? '{listId}';
function itemsNeed(list: string, month: string, site: SiteRef): Need {
    const url = `${GRAPH}/v1.0/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items` +
        `?$select=id,lastModifiedDateTime&$expand=fields($select=${itemFieldNames(list).join(',')})&$top=999&$filter=${encodeURIComponent(`fields/Month eq '${month}'`)}`;
    return { key: `items|${list}|${month}`, call: 'items', method: 'GET', url, headers: LIST_PREFER, auth: 'graph', paging: 'odata', list, month };
}
function entitiesNeed(site: SiteRef): Need {
    const list = ENTITIES_LIST_TITLE;
    const url = `${GRAPH}/v1.0/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items` +
        `?$select=id,lastModifiedDateTime&$expand=fields($select=${itemFieldNames(list).join(',')})&$top=999`;
    return { key: `items|${list}`, call: 'items', method: 'GET', url, headers: LIST_PREFER, auth: 'graph', paging: 'odata', list };
}
function sitePath(siteUrl: string): string {
    const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(siteUrl);
    if (!m)
        throw new Error(`input.site.siteUrl is not a site address: ${siteUrl}`);
    return `${m[1].toLowerCase()}:${(m[2] || '').replace(/\/+$/, '')}`;
}
function siteNeed(siteUrl: string): Need {
    return { ...graphGet('site', 'site', `${GRAPH}/v1.0/sites/${sitePath(siteUrl)}`), paging: 'none', site: siteUrl };
}
function listsNeed(siteId: string, siteUrl: string): Need {
    return { ...graphGet('lists', 'lists', `${GRAPH}/v1.0/sites/${siteId}/lists?$select=id,displayName&$top=200`), site: siteUrl };
}
const siteError = (siteUrl: string, status: number, message: string | undefined) => `Cannot open the site ${siteUrl} (${status}): ${message === undefined ? 'not found or no access' : message}. Run the app's Setup first and make sure this account can write to the lists.`;
const listsError = (siteUrl: string, status: number, message: string | undefined) => `Cannot list the lists of ${siteUrl} (${status}): ${message === undefined ? '' : message}`;
interface GraphItem {
    id: string;
    lastModifiedDateTime?: string;
    fields: JsonObject;
}
function flatItem(item: GraphItem): Record<string, unknown> {
    return { ...item.fields, ID: item.id, Modified: item.fields.Modified ?? item.lastModifiedDateTime };
}
function bodyText(body: unknown): string {
    if (typeof body === 'string')
        return body;
    try {
        return JSON.stringify(body) ?? '';
    }
    catch {
        return String(body);
    }
}
function graphErrorText(body: unknown): string | undefined {
    if (isObject(body) && isObject(body.error) && typeof body.error.message === 'string')
        return body.error.message;
    return undefined;
}
function graphErrorMessage(body: unknown): string {
    const text = graphErrorText(body);
    return text === undefined ? '' : text;
}
function errorEntryText(error: unknown): string {
    if (typeof error === 'string')
        return error;
    if (isObject(error) && typeof error.message === 'string')
        return error.message;
    return bodyText(error);
}
function pageBody(raw: unknown, need: Need): unknown {
    let page: unknown = typeof raw === 'string' ? parseJson(raw, `responses["${need.key}"]`) : raw;
    if (isObject(page) && typeof page.statusCode === 'number' && 'body' in page) {
        const status = page.statusCode;
        const body: unknown = typeof page.body === 'string' && page.body.trim() !== '' ? parseJsonOrText(page.body) : page.body;
        if (status < 200 || status >= 300) {
            if (need.call === 'items')
                throw new Error(`Could not read ${need.list ?? ''} (${status}): ${graphErrorMessage(body)}`.trim());
            if (need.call === 'site')
                throw new Error(siteError(need.site ?? '', status, graphErrorText(body)));
            if (need.call === 'lists')
                throw new Error(listsError(need.site ?? '', status, graphErrorText(body)));
            throw new Error(`${status} ${need.url.split('?')[0]} — ${bodyText(body).slice(0, 300)}`);
        }
        page = body;
    }
    if (isObject(page) && 'error' in page && !('value' in page) && !('properties' in page))
        throw new Error(errorEntryText(page.error));
    return page;
}
function indexResponses(responses: unknown): Map<string, unknown[]> {
    const out = new Map<string, unknown[]>();
    const add = (key: string, page: unknown) => {
        const pages = out.get(key) ?? [];
        pages.push(page);
        out.set(key, pages);
    };
    if (responses === undefined || responses === null)
        return out;
    if (isList(responses)) {
        responses.forEach((entry, i) => {
            if (!isObject(entry) || typeof entry.key !== 'string')
                throw new Error(`responses[${i}] needs a string "key"`);
            const key = entry.key;
            if (isList(entry.pages))
                entry.pages.forEach((p) => add(key, p));
            else if ('page' in entry)
                add(key, entry.page);
            else if (typeof entry.statusCode === 'number')
                add(key, { statusCode: entry.statusCode, body: entry.body });
            else if ('error' in entry)
                add(key, { error: entry.error });
            else
                throw new Error(`responses[${i}] (${key}) needs "page", "pages", "statusCode" + "body" or "error"`);
        });
        return out;
    }
    if (!isObject(responses))
        throw new Error('"responses" must be an object or an array');
    for (const key of Object.keys(responses)) {
        const value = responses[key];
        if (isList(value))
            value.forEach((p) => add(key, p));
        else
            add(key, value);
    }
    return out;
}
class Replay {
    readonly needs: Need[] = [];
    misses = 0;
    readonly site: SiteRef;
    private readonly pages: Map<string, unknown[]>;
    private readonly asked = new Set<string>();
    constructor(responses: unknown, site: SiteRef) {
        this.pages = indexResponses(responses);
        this.site = { ...site };
    }
    peek(key: string): unknown[] | undefined {
        return this.pages.get(key);
    }
    ask(need: Need): void {
        if (this.asked.has(need.key))
            return;
        this.asked.add(need.key);
        this.needs.push(need);
    }
    reading(): boolean {
        for (const n of this.needs)
            if (n.call !== 'batch')
                return true;
        return false;
    }
    take(need: Need): unknown[] | undefined {
        const raw = this.peek(need.key);
        if (!raw) {
            this.misses++;
            this.ask(need);
            return undefined;
        }
        const out: unknown[] = [];
        for (const p of raw)
            out.push(pageBody(p, need));
        return out;
    }
    odata<T>(need: Need): T[] {
        const pages = this.take(need);
        if (!pages)
            return [];
        const out: unknown[] = [];
        pages.forEach((page, i) => {
            if (!isObject(page))
                throw new Error(`responses["${need.key}"] page ${i + 1} is not a JSON object`);
            const value = isList(page.value) ? page.value : isList(page.Items) ? page.Items : [];
            value.forEach((v) => out.push(v));
            if (i === pages.length - 1 && (str(page['@odata.nextLink']) ?? str(page.nextLink) ?? str(page.NextPageLink)))
                throw new Error(`responses["${need.key}"] is incomplete — its last page still has a next link (follow it in the workflow and pass every page)`);
        });
        return out as T[];
    }
    cost(need: Need): CostQueryResult {
        const pages = this.take(need);
        const merged: CostQueryResult = { columns: [], rows: [] };
        if (!pages)
            return merged;
        pages.forEach((page, i) => {
            const props = isObject(page) ? page.properties : undefined;
            if (!isObject(props) || !isList(props.columns) || !isList(props.rows))
                throw new Error(`responses["${need.key}"] page ${i + 1} is not a cost query result ({ properties: { columns, rows } })`);
            merged.columns = props.columns as CostQueryResult['columns'];
            props.rows.forEach((r) => merged.rows.push(r as CostQueryResult['rows'][number]));
            if (i === pages.length - 1 && str(props.nextLink))
                throw new Error(`responses["${need.key}"] is incomplete — its last page still has properties.nextLink (follow it in the workflow and pass every page)`);
        });
        return merged;
    }
    private resolve(): boolean {
        const site = this.site;
        const siteUrl = site.siteUrl ?? '';
        if (site.siteId === undefined) {
            const pages = this.take(siteNeed(siteUrl));
            if (!pages)
                return false;
            const page = pages.length ? pages[pages.length - 1] : undefined;
            const id = isObject(page) ? str(page.id) : undefined;
            if (!id)
                throw new Error(siteError(siteUrl, 200, graphErrorText(page)));
            site.siteId = id;
        }
        if (site.listIds === undefined) {
            const need = listsNeed(site.siteId, siteUrl);
            if (!this.peek(need.key)) {
                this.misses++;
                this.ask(need);
                return false;
            }
            const found = this.odata<unknown>(need);
            const ids: Record<string, string> = {};
            for (const l of found)
                if (isObject(l) && typeof l.displayName === 'string' && typeof l.id === 'string')
                    ids[l.displayName] = l.id;
            site.listIds = ids;
        }
        return true;
    }
    entities(): EntityConfig[] | undefined {
        if (!this.resolve())
            return undefined;
        const ids = this.site.listIds;
        if (!ids || !ids[ENTITIES_LIST_TITLE])
            throw new Error(`List ${ENTITIES_LIST_TITLE} does not exist on ${this.site.siteUrl ?? 'the site'} — open the app's Setup tab, add your entities and run Setup.`);
        const need = entitiesNeed(this.site);
        if (!this.peek(need.key)) {
            this.misses++;
            this.ask(need);
            return undefined;
        }
        const fields: Record<string, unknown>[] = [];
        for (const item of this.odata<unknown>(need)) {
            if (!isObject(item) || !isObject(item.fields))
                continue;
            const f: Record<string, unknown> = { ...item.fields };
            f.ID = Number(item.id);
            fields.push(f);
        }
        return entitiesFromItems(fields);
    }
    items(list: string, month: string): GraphItem[] {
        if (!this.resolve())
            return [];
        const ids = this.site.listIds;
        if (!ids || !ids[list])
            throw new Error(`List ${list} does not exist on ${this.site.siteUrl ?? 'the site'} — run Setup first (npm run collect -- --setup).`);
        const raw = this.odata<unknown>(itemsNeed(list, month, this.site));
        return raw.map((item, i) => {
            if (!isObject(item) || !isObject(item.fields) || (typeof item.id !== 'string' && typeof item.id !== 'number'))
                throw new Error(`responses["items|${list}|${month}"] item ${i + 1} is not a list item ({ id, fields })`);
            const out: GraphItem = { id: String(item.id), fields: item.fields };
            if (typeof item.lastModifiedDateTime === 'string')
                out.lastModifiedDateTime = item.lastModifiedDateTime;
            return out;
        });
    }
}
function replayApi(r: Replay, needed?: NeededWindow): CollectorApi {
    const api: CollectorApi = {
        users: async () => r.odata<GraphUser>(NEEDS.users()),
        userUsage: async (day: string) => r.odata<UserUsageRecord>(NEEDS.userUsage(day)),
        policies: async () => r.odata<SpendingPolicy>(NEEDS.policies()),
        assignedGroups: async (policyId: string) => r.odata<GraphGroup>(NEEDS.assignedGroups(policyId)),
        groupMembers: async (groupId: string) => {
            const out: GraphUser[] = [];
            for (const u of r.odata<unknown>(NEEDS.groupMemberIds(groupId)))
                if (isObject(u) && typeof u.id === 'string')
                    out.push({ id: u.id, mail: typeof u.mail === 'string' ? u.mail : null, userPrincipalName: typeof u.userPrincipalName === 'string' ? u.userPrincipalName : null });
            return out;
        },
        subscriptions: async () => r.odata<AzureSubscription>(NEEDS.subscriptions()),
        costQuery: async (subscriptionId: string, body: CostQueryRequest) => r.cost(NEEDS.costQuery(subscriptionId, body)),
        retailPrices: async () => r.odata<RetailPriceItem>(NEEDS.retailPrices()),
        reservations: async () => r.odata<Reservation>(NEEDS.reservations()),
        reservationSummaries: async (orderId: string, reservationId: string) => r.odata<ReservationSummary>(NEEDS.reservationSummaries(orderId, reservationId)),
    };
    if (needed) {
        api.users = async () => {
            const ids = await neededUserIds(r, needed);
            const users = ids === undefined ? undefined : await usersById(r, ids);
            return users === undefined ? [] : users;
        };
        api.userCount = async () => tenantUserCount(r);
        api.corpUserCounts = async (table: CorpDomainTable, testUsers: TestUserTable) => corpUserCounts(r, table, testUsers);
    }
    return api;
}
class ReplaySink implements Sink {
    readonly written = new Map<string, WriteOp[]>();
    private readonly replay: Replay;
    private readonly respond: (list: string, ops: WriteOp[]) => Promise<WriteCounts>;
    constructor(replay: Replay, respond: (list: string, ops: WriteOp[]) => Promise<WriteCounts>) {
        this.replay = replay;
        this.respond = respond;
    }
    describe(): string {
        return 'workflow (replayed HTTP responses)';
    }
    async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
        const list = dataListTitle(corp);
        const out: UsageRow[] = [];
        for (const i of this.replay.items(list, month)) {
            const r = itemToUsage(flatItem(i));
            if (r !== null && r.month === month)
                out.push(r);
        }
        return out;
    }
    async readRegion(month: string): Promise<RegionRow[]> {
        const out: RegionRow[] = [];
        for (const i of this.replay.items(ORG_LIST_TITLE, month)) {
            const r = itemToRegion(flatItem(i));
            if (r !== null && r.month === month)
                out.push(r);
        }
        return out;
    }
    async write(list: string, ops: WriteOp[]): Promise<WriteCounts> {
        this.written.set(list, ops);
        return await this.respond(list, ops);
    }
}
function plannedCounts(ops: readonly WriteOp[]): WriteCounts {
    const posts = ops.filter((o) => o.id === undefined).length;
    return { created: posts, updated: ops.length - posts, failed: 0, errors: [] };
}
const BATCH_SIZE = 20;
const BATCH_URL = `${GRAPH}/v1.0/$batch`;
const WRITE_ATTEMPTS = 6;
const DEFAULT_MAX_WRITE_BYTES = 4000000;
interface BatchRequest {
    id: string;
    method: 'POST' | 'PATCH';
    url: string;
    headers: Record<string, string>;
    body: unknown;
}
interface BatchBody {
    requests: BatchRequest[];
}
function toBatches(list: string, ops: readonly WriteOp[], site: SiteRef, size = BATCH_SIZE): BatchBody[] {
    const base = `/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items`;
    const requests = ops.map((op, i): BatchRequest => op.id === undefined
        ? { id: String(i), method: 'POST', url: base, headers: { 'Content-Type': 'application/json' }, body: { fields: op.fields } }
        : { id: String(i), method: 'PATCH', url: `${base}/${op.id}/fields`, headers: { 'Content-Type': 'application/json' }, body: op.fields });
    const out: BatchBody[] = [];
    for (let i = 0; i < requests.length; i += size)
        out.push({ requests: requests.slice(i, i + size) });
    return out;
}
function batchNeed(list: string, chunk: number, attempt: number, requests: BatchRequest[]): Need {
    return {
        key: `write|${list}|${chunk}|${attempt}`,
        call: 'batch',
        method: 'POST',
        url: BATCH_URL,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: { requests },
        auth: 'graph',
        paging: 'none',
        list,
    };
}
function utf8Bytes(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80)
            n += 1;
        else if (c < 0x800)
            n += 2;
        else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
            n += 4;
            i++;
        }
        else
            n += 3;
    }
    return n;
}
class WriteBudget {
    readonly limit: number;
    used = 0;
    deferred = 0;
    constructor(limit: number) {
        this.limit = limit;
    }
    fits(need: Need): boolean {
        const size = utf8Bytes(JSON.stringify(need));
        if (this.deferred > 0 || (this.used > 0 && this.used + size > this.limit)) {
            this.deferred++;
            return false;
        }
        this.used += size;
        return true;
    }
}
interface BatchAnswer {
    id: string;
    status: number;
    message: string;
    body: unknown;
}
interface BatchOutcome {
    status: number;
    message: string;
    responses: BatchAnswer[];
}
function batchMessage(body: unknown): string {
    return typeof body === 'string' ? body.slice(0, 200) : graphErrorMessage(body);
}
function batchResult(pages: readonly unknown[]): BatchOutcome {
    const out: BatchOutcome = { status: 200, message: '', responses: [] };
    for (const raw of pages) {
        let page: unknown = typeof raw === 'string' ? parseJsonOrText(raw) : raw;
        let status = 200;
        if (isObject(page) && typeof page.statusCode === 'number' && 'body' in page) {
            status = page.statusCode;
            const body = page.body;
            page = typeof body === 'string' ? (body.trim() === '' ? {} : parseJsonOrText(body)) : body;
        }
        else if (isObject(page) && 'error' in page && !('responses' in page))
            throw new Error(errorEntryText(page.error));
        if (status !== 200)
            return { status, message: batchMessage(page), responses: [] };
        const answers = isObject(page) && isList(page.responses) ? page.responses : [];
        for (const r of answers) {
            if (!isObject(r) || typeof r.status !== 'number' || (typeof r.id !== 'string' && typeof r.id !== 'number'))
                continue;
            out.responses.push({ id: String(r.id), status: r.status, message: graphErrorMessage(r.body), body: r.body });
        }
    }
    return out;
}
function addFailure(counts: WriteCounts, n: number, msg: string): void {
    counts.failed += n;
    if (counts.errors.length < 5)
        counts.errors.push(msg);
}
interface WriteProgress {
    counts: WriteCounts;
    waiting: boolean;
}
async function batchWrites(replay: Replay, list: string, ops: readonly WriteOp[], budget: WriteBudget): Promise<WriteProgress> {
    const counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] };
    let waiting = false;
    const batches = toBatches(list, ops, replay.site);
    for (let c = 0; c < batches.length; c++) {
        let pending = batches[c].requests;
        let open = false;
        for (let attempt = 0; pending.length > 0 && attempt < WRITE_ATTEMPTS; attempt++) {
            const need = batchNeed(list, c, attempt, pending);
            const pages = replay.peek(need.key);
            if (!pages) {
                if (budget.fits(need))
                    replay.ask(need);
                open = true;
                break;
            }
            const res = batchResult(pages);
            if (res.status !== 200) {
                addFailure(counts, pending.length, `batch ${res.status} ${res.message}`.trim());
                pending = [];
                break;
            }
            const retry: BatchRequest[] = [];
            const answered: Record<string, boolean> = {};
            for (const r of res.responses) {
                let req: BatchRequest | undefined = undefined;
                for (const p of pending) {
                    if (p.id === r.id) {
                        req = p;
                        break;
                    }
                }
                if (req === undefined)
                    continue;
                answered[r.id] = true;
                if (r.status >= 200 && r.status < 300) {
                    if (req.method === 'POST')
                        counts.created++;
                    else
                        counts.updated++;
                }
                else if (r.status === 429 || r.status === 503 || r.status === 504)
                    retry.push(req);
                else
                    addFailure(counts, 1, `${r.status} ${r.message}`.trim());
            }
            let lost = 0;
            for (const p of pending)
                if (answered[p.id] !== true)
                    lost++;
            if (lost)
                addFailure(counts, lost, `batch returned no response for ${lost} request(s)`);
            pending = retry;
        }
        if (open)
            waiting = true;
        else if (pending.length)
            addFailure(counts, pending.length, `still throttled after retries (${pending.length})`);
    }
    return { counts, waiting };
}
interface NeededWindow {
    days: readonly string[];
    months: readonly string[];
}
const LOOKUP_IDS = 15;
const GUID_replay = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface LookupRequest {
    id: string;
    method: 'GET';
    url: string;
}
async function neededUserIds(r: Replay, window: NeededWindow): Promise<string[] | undefined> {
    const misses = r.misses;
    const ids: Record<string, boolean> = {};
    for (const day of window.days) {
        try {
            for (const u of r.odata<UserUsageRecord>(NEEDS.userUsage(day))) {
                const credits = num_transform(u.consumedQuantity);
                if (credits !== undefined && credits > 0 && typeof u.userId === 'string')
                    ids[u.userId.toLowerCase()] = true;
            }
        }
        catch {
            continue;
        }
    }
    for (const corp of COUNTRY_CODES) {
        for (const month of window.months) {
            try {
                for (const i of r.items(dataListTitle(corp), month)) {
                    const row = itemToUsage(flatItem(i));
                    const key = row !== null && row.month === month ? parseRowKey(row.rowKey) : null;
                    if (key !== null && key.kind === 'user' && key.userId)
                        ids[key.userId.toLowerCase()] = true;
                }
            }
            catch {
                continue;
            }
        }
    }
    if (r.misses > misses)
        return undefined;
    return Object.keys(ids)
        .filter((id) => GUID_replay.test(id))
        .sort();
}
function usersByIdRequests(ids: readonly string[]): LookupRequest[] {
    const out: LookupRequest[] = [];
    for (let i = 0; i < ids.length; i += LOOKUP_IDS) {
        const filter = `id in (${ids
            .slice(i, i + LOOKUP_IDS)
            .map((id) => `'${id}'`)
            .join(',')})`;
        out.push({ id: String(out.length), method: 'GET', url: `/users?$filter=${encodeURIComponent(filter)}&$select=id,displayName,mail,userPrincipalName,department` });
    }
    return out;
}
function usersByIdNeed(first: string, attempt: number, requests: LookupRequest[]): Need {
    return {
        key: `usersById|${first}|${attempt}`,
        call: 'usersById',
        method: 'POST',
        url: BATCH_URL,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: { requests },
        auth: 'graph',
        paging: 'none',
    };
}
async function usersById(r: Replay, ids: readonly string[]): Promise<GraphUser[] | undefined> {
    const found: GraphUser[] = [];
    let waiting = false;
    const size = LOOKUP_IDS * BATCH_SIZE;
    for (let c = 0; c < ids.length; c += size) {
        let pending = usersByIdRequests(ids.slice(c, c + size));
        for (let attempt = 0; pending.length > 0; attempt++) {
            if (attempt >= WRITE_ATTEMPTS)
                throw new Error(`user lookup still throttled after ${WRITE_ATTEMPTS} tries (${pending.length} request(s)) — ${GRAPH}/v1.0/users`);
            const need = usersByIdNeed(ids[c], attempt, pending);
            const pages = r.peek(need.key);
            if (!pages) {
                r.misses++;
                r.ask(need);
                waiting = true;
                break;
            }
            const res = batchResult(pages);
            if (res.status !== 200)
                throw new Error(`${res.status} ${BATCH_URL} — ${res.message}`);
            const retry: LookupRequest[] = [];
            for (const p of pending) {
                let answer: BatchAnswer | undefined = undefined;
                for (const a of res.responses) {
                    if (a.id === p.id) {
                        answer = a;
                        break;
                    }
                }
                if (answer === undefined)
                    throw new Error(`${BATCH_URL} returned no response for a user lookup (${need.key} request ${p.id})`);
                if (answer.status === 429 || answer.status === 503 || answer.status === 504) {
                    retry.push(p);
                    continue;
                }
                const body = answer.body;
                if (answer.status < 200 || answer.status >= 300)
                    throw new Error(`${answer.status} ${GRAPH}/v1.0/users — ${answer.message || bodyText(body).slice(0, 300)}`);
                if (!isObject(body) || !isList(body.value))
                    throw new Error(`responses["${need.key}"] request ${p.id} is not a user list ({ value })`);
                if (str(body['@odata.nextLink']))
                    throw new Error(`responses["${need.key}"] request ${p.id} has a next page — a lookup of ${LOOKUP_IDS} ids should fit in one`);
                for (const u of body.value)
                    if (isObject(u) && typeof u.id === 'string')
                        found.push(u as unknown as GraphUser);
            }
            pending = retry;
        }
    }
    return waiting ? undefined : found;
}
async function tenantUserCount(r: Replay): Promise<number | undefined> {
    const need = NEEDS.userCount();
    const pages = r.take(need);
    if (!pages)
        return undefined;
    const page = pages.length ? pages[pages.length - 1] : undefined;
    const count = isObject(page) ? page['@odata.count'] : undefined;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0)
        throw new Error(`responses["${need.key}"] has no "@odata.count" (send the ConsistencyLevel: eventual header)`);
    return count;
}
interface CountRequest {
    id: string;
    method: 'GET';
    url: string;
    headers: Record<string, string>;
}
function corpUserCountRequests(table: CorpDomainTable): {
    requests: CountRequest[];
    corpOf: Record<string, CountryCode>;
} {
    const requests: CountRequest[] = [];
    const corpOf: Record<string, CountryCode> = {};
    for (const corp of activeCountries(table)) {
        const domains = table[corp]?.domains ?? [];
        for (const raw of domains) {
            const d = raw.trim().toLowerCase();
            if (!d)
                continue;
            for (const filter of [`endswith(mail,'@${d}')`, `mail eq null and endswith(userPrincipalName,'@${d}')`]) {
                const id = String(requests.length);
                corpOf[id] = corp;
                requests.push({ id, method: 'GET', url: `/users?$filter=${encodeURIComponent(filter)}&$count=true&$top=1&$select=id`, headers: { ConsistencyLevel: 'eventual' } });
            }
        }
    }
    return { requests, corpOf };
}
function corpUserCountNeed(first: string, attempt: number, requests: CountRequest[]): Need {
    return {
        key: `corpUserCount|${first}|${attempt}`,
        call: 'corpUserCount',
        method: 'POST',
        url: BATCH_URL,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: { requests },
        auth: 'graph',
        paging: 'none',
    };
}
async function corpUserCounts(r: Replay, table: CorpDomainTable, testUsers: TestUserTable): Promise<Partial<Record<CountryCode, number>> | undefined> {
    const { requests, corpOf } = corpUserCountRequests(table);
    const out: Partial<Record<CountryCode, number>> = {};
    for (const corp of activeCountries(table))
        out[corp] = 0;
    for (const corp of Object.keys(testUsers).map((k) => testUsers[k]))
        if (out[corp] !== undefined)
            out[corp] = (out[corp] as number) + 1;
    let waiting = false;
    for (let c = 0; c < requests.length; c += BATCH_SIZE) {
        let pending = requests.slice(c, c + BATCH_SIZE);
        for (let attempt = 0; pending.length > 0; attempt++) {
            if (attempt >= WRITE_ATTEMPTS)
                throw new Error(`entity user count still throttled after ${WRITE_ATTEMPTS} tries (${pending.length} request(s)) — ${GRAPH}/v1.0/users`);
            const need = corpUserCountNeed(requests[c].id, attempt, pending);
            const pages = r.peek(need.key);
            if (!pages) {
                r.misses++;
                r.ask(need);
                waiting = true;
                break;
            }
            const res = batchResult(pages);
            if (res.status !== 200)
                throw new Error(`${res.status} ${BATCH_URL} — ${res.message}`);
            const retry: CountRequest[] = [];
            for (const p of pending) {
                let answer: BatchAnswer | undefined = undefined;
                for (const a of res.responses) {
                    if (a.id === p.id) {
                        answer = a;
                        break;
                    }
                }
                if (answer === undefined)
                    throw new Error(`${BATCH_URL} returned no response for a user count (${need.key} request ${p.id})`);
                if (answer.status === 429 || answer.status === 503 || answer.status === 504) {
                    retry.push(p);
                    continue;
                }
                const body = answer.body;
                if (answer.status < 200 || answer.status >= 300)
                    throw new Error(`${answer.status} ${GRAPH}/v1.0/users — ${answer.message || bodyText(body).slice(0, 300)}`);
                const count = isObject(body) ? body['@odata.count'] : undefined;
                if (typeof count !== 'number' || !Number.isInteger(count) || count < 0)
                    throw new Error(`responses["${need.key}"] request ${p.id} has no "@odata.count" (send the ConsistencyLevel: eventual header)`);
                const corp = corpOf[p.id];
                out[corp] = (out[corp] ?? 0) + count;
            }
            pending = retry;
        }
    }
    return waiting ? undefined : out;
}
interface ScriptTables {
    domainTable?: CorpDomainTable;
    subscriptionTable?: CorpSubscriptionTable;
    testUsers?: TestUserTable;
    testSubscriptions?: CorpSubscriptionTable;
}
interface ScriptInput {
    today: string;
    days: number;
    months: number;
    azure: boolean;
    reservationPattern?: string;
    tables: ScriptTables;
    site: SiteRef;
    responses: unknown;
    maxWriteBytes: number;
    directory: 'all' | 'needed';
}
const intOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback);
function parseInput(text: string): ScriptInput {
    const raw = parseJson(text, 'input');
    if (!isObject(raw))
        throw new Error('input must be a JSON object');
    if (typeof raw.today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.today))
        throw new Error('input.today must be a date YYYY-MM-DD (UTC)');
    const tables = isObject(raw.tables) ? raw.tables : {};
    const site = isObject(raw.site) ? raw.site : {};
    const out: ScriptInput = {
        today: raw.today,
        days: intOr(raw.days, 2),
        months: intOr(raw.months, 2),
        azure: raw.azure !== false,
        tables: {
            domainTable: isObject(tables.domainTable) ? (tables.domainTable as CorpDomainTable) : undefined,
            subscriptionTable: isObject(tables.subscriptionTable) ? (tables.subscriptionTable as CorpSubscriptionTable) : undefined,
            testUsers: isObject(tables.testUsers) ? (tables.testUsers as TestUserTable) : undefined,
            testSubscriptions: isObject(tables.testSubscriptions) ? (tables.testSubscriptions as CorpSubscriptionTable) : undefined,
        },
        site: {
            siteId: str(site.siteId),
            listIds: isObject(site.listIds) ? (site.listIds as Record<string, string>) : undefined,
            siteUrl: str(site.siteUrl),
        },
        responses: raw.responses,
        maxWriteBytes: intOr(raw.maxWriteBytes, DEFAULT_MAX_WRITE_BYTES),
        directory: raw.directory === 'needed' ? 'needed' : 'all',
    };
    if (raw.directory !== undefined && raw.directory !== 'all' && raw.directory !== 'needed')
        throw new Error('input.directory must be "all" or "needed"');
    if (typeof raw.reservationPattern === 'string' && raw.reservationPattern)
        out.reservationPattern = raw.reservationPattern;
    if (out.site.siteId === undefined) {
        if (out.site.siteUrl === undefined)
            throw new Error('input.site needs siteUrl (or siteId + listIds)');
        sitePath(out.site.siteUrl);
    }
    return out;
}
function collectOptions(input: ScriptInput): CollectOptions {
    const options: CollectOptions = { today: input.today, days: input.days, months: input.months, azure: input.azure };
    if (input.reservationPattern)
        options.reservationPattern = new RegExp(input.reservationPattern, 'i');
    if (input.tables.domainTable)
        options.domainTable = input.tables.domainTable;
    if (input.tables.subscriptionTable)
        options.subscriptionTable = input.tables.subscriptionTable;
    if (input.tables.testUsers)
        options.testUsers = input.tables.testUsers;
    if (input.tables.testSubscriptions)
        options.testSubscriptions = input.tables.testSubscriptions;
    return options;
}

// ─── script ──────────────────────────────────────────────────────────────────
interface CollectWindow {
    days: string[];
    months: string[];
}
interface NeedsOutput {
    status: 'needs';
    stage: 'read' | 'write';
    window: CollectWindow;
    needs: Need[];
    deferred?: number;
}
interface ErrorOutput {
    status: 'error';
    error: string;
}
interface PlanCounts {
    posts: number;
    patches: number;
    unchanged: number;
}
interface CollectorChecks extends PlanCounts {
    usageRows: Record<string, number>;
    credits: Record<string, number>;
    collectedDays: string[];
    billedThrough?: string;
    activeCorps: CountryCode[];
    unclassified: Record<string, number>;
    unconfirmed: Record<string, number>;
    orgChecks: PlanCounts;
    failed: number;
}
interface CollectorOutput {
    status: 'done';
    window: CollectWindow;
    reports: ListWriteReport[];
    steps: StepReport[];
    warnings: string[];
    checks: CollectorChecks;
}
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
function planCounts(ops: readonly WriteOp[] | undefined, unchanged: number): PlanCounts {
    let posts = 0;
    let patches = 0;
    if (ops) {
        for (const o of ops) {
            if (o.id === undefined)
                posts++;
            else
                patches++;
        }
    }
    return { posts, patches, unchanged };
}
async function collectorScript(input: ScriptInput): Promise<CollectorOutput | NeedsOutput> {
    const replay = new Replay(input.responses, input.site);
    if (input.tables.domainTable)
        setEntities(entitiesFromTables(input.tables.domainTable, input.tables.subscriptionTable));
    else {
        const entities = replay.entities();
        if (entities === undefined)
            return { status: 'needs', stage: 'read', window: collectionWindow(collectOptions(input)), needs: replay.needs };
        const { invalid } = setEntities(entities);
        if (!entities.length || invalid.length === entities.length)
            throw new Error(`${ENTITIES_LIST_TITLE} has no valid entity — open the app's Setup tab and add your entities.`);
    }
    const options = collectOptions(input);
    const result = await collect(replayApi(replay, input.directory === 'needed' ? collectionWindow(options) : undefined), options);
    const budget = new WriteBudget(input.maxWriteBytes);
    let corpWaiting = false;
    const respond = async (list: string, ops: WriteOp[]): Promise<WriteCounts> => {
        if (replay.reading())
            return plannedCounts(ops);
        const orgChecks = list === ORG_LIST_TITLE;
        if (orgChecks && corpWaiting)
            return plannedCounts(ops);
        const w = await batchWrites(replay, list, ops, budget);
        if (!w.waiting)
            return w.counts;
        if (!orgChecks)
            corpWaiting = true;
        return plannedCounts(ops);
    };
    const sink = new ReplaySink(replay, respond);
    const reports = await writeResult(sink, result);
    if (replay.needs.length) {
        const needs: NeedsOutput = { status: 'needs', stage: replay.reading() ? 'read' : 'write', window: result.window, needs: replay.needs };
        if (budget.deferred)
            needs.deferred = budget.deferred;
        return needs;
    }
    const usageRows: Record<string, number> = {};
    const credits: Record<string, number> = {};
    let billedThrough: string | undefined;
    for (const u of result.usage) {
        const billed = u.row.billedThrough;
        if (billed && (!billedThrough || billed > billedThrough))
            billedThrough = billed;
        let sum = 0;
        for (const k of Object.keys(u.row.dailyCredits))
            sum += u.row.dailyCredits[k];
        usageRows[u.corp] = (usageRows[u.corp] ?? 0) + 1;
        credits[u.corp] = round6((credits[u.corp] ?? 0) + sum);
    }
    const corp: PlanCounts = { posts: 0, patches: 0, unchanged: 0 };
    let orgChecks: PlanCounts = { posts: 0, patches: 0, unchanged: 0 };
    let failed = 0;
    for (const r of reports) {
        failed += r.failed;
        const plan = planCounts(sink.written.get(r.list), r.unchanged);
        if (r.list === ORG_LIST_TITLE)
            orgChecks = plan;
        else {
            corp.posts += plan.posts;
            corp.patches += plan.patches;
            corp.unchanged += plan.unchanged;
        }
    }
    return {
        status: 'done',
        window: result.window,
        reports,
        steps: result.steps,
        warnings: result.warnings,
        checks: {
            usageRows,
            credits,
            collectedDays: result.collected.userDays,
            ...(billedThrough ? { billedThrough } : {}),
            activeCorps: result.activeCorps,
            unclassified: result.unclassified,
            unconfirmed: result.unconfirmed,
            ...corp,
            orgChecks,
            failed,
        },
    };
}
async function run(input: string): Promise<string> {
    try {
        return JSON.stringify(await collectorScript(parseInput(input)));
    }
    catch (e: unknown) {
        const out: ErrorOutput = { status: 'error', error: errorMessage(e) };
        return JSON.stringify(out);
    }
}
