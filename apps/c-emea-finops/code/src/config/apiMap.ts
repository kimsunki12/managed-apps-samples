// 공유용 엑셀(FinOps 데이터-API 요약)의 "블록 번호 → 데이터(D-ID) → 상태 → 호출 API" 표를 앱 안에 옮긴 것.
// 화면 패널 · 카드 옆 번호는 이 목록의 순서대로 위에서부터 1, 2, 3 … 이다 (blockNumbers). 엑셀의 블록 번호는 `excel` 에 따로 적어 둔다 —
// 엑셀은 카드 여러 장을 한 블록으로 묶고 번호를 건너뛰므로, 그대로 화면에 붙이면 2 · 2 · 3 · 3 처럼 중복 · 누락으로 보인다.

export type MapStatus = 'api' | 'logic' | 'rate' | 'tier' | 'fixed' | 'budget' | 'input' | 'cond' | 'calc' | 'ui' | 'removed'

/** ui.tsx 의 Tone 중 이 표가 쓰는 값 (.tsx 를 가져오면 테스트용 tsconfig 가 jsx 오류를 낸다) */
type Tone = 'good' | 'warn' | 'info' | 'neutral'

export const STATUS_META: Record<MapStatus, { label: string; tone: Tone }> = {
  api: { label: 'API', tone: 'good' },
  logic: { label: 'API + country logic', tone: 'good' },
  rate: { label: 'API + PAYGO unit price', tone: 'good' },
  tier: { label: 'MS tier price list', tone: 'good' },
  fixed: { label: 'Fixed value', tone: 'info' },
  budget: { label: 'Budget input', tone: 'warn' },
  input: { label: 'Customer input', tone: 'warn' },
  cond: { label: 'Conditional', tone: 'warn' },
  calc: { label: 'Calculation', tone: 'neutral' },
  ui: { label: 'UI feature', tone: 'neutral' },
  removed: { label: 'Removed', tone: 'neutral' },
}

export interface MapItem {
  id: string
  label: string
  status: MapStatus
  how: string
  apis: string[]
}

export interface MapBlock {
  /** 화면이 자기 번호를 찾는 이름 (blockNumbers 의 키) */
  key: string
  name: string
  /** 공유용 엑셀의 블록 번호 (화면 번호와 다를 수 있다). 엑셀에 없는 블록은 비운다 */
  excel?: string
  /** 화면에 번호가 붙지 않는 블록 (필터 · 탭) */
  unnumbered?: boolean
  /** 중앙 팀(FinOps_AllOrg 를 읽을 수 있는 사용자)에게만 보이는 블록 */
  hqOnly?: boolean
  /** 화면에서 렌더를 끈 블록 — Data sources 에서도 빠지고 번호도 건너뛴다 (SHOW_BUDGET_BURN 처럼 화면 플래그와 짝) */
  hidden?: boolean
  items: MapItem[]
}

/** Consumption 탭의 "Budget burn by entity" 패널은 고객 요청으로 숨겼다 (코드 · 데이터는 그대로). true 로 바꾸면 패널 · Data sources 항목 · 번호가 다시 나온다 */
export const SHOW_BUDGET_BURN = false

/** 패널 · 카드 제목 앞 번호 배지는 고객 요청으로 숨겼다 (번호 계산 · Data sources 표는 그대로). true 로 바꾸면 번호가 다시 나온다 */
export const SHOW_BLOCK_NUMBERS = false

/** 오른쪽 위 "Data sources" 버튼은 고객 요청으로 숨겼다 (패널 코드는 그대로). true 로 바꾸면 Consumption · Budget Planning · Chargeback 탭에 버튼이 다시 나온다 */
export const SHOW_DATA_SOURCES = false

const G = 'graph.microsoft.com'
const CC = `${G}/beta/copilot/costManagement`
const A = 'management.azure.com'
const COST_Q = `POST ${A}/subscriptions/{id}/providers/Microsoft.CostManagement/query`

const EP = {
  userUsage: `GET ${CC}/usageReports/userUsageRecords`,
  policies: `GET ${CC}/spendingPolicies`,
  assignedGroups: `GET ${CC}/spendingPolicies/{id}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups`,
  users: `GET ${G}/v1.0/users`,
  transitiveUsers: `GET ${G}/v1.0/groups/{id}/transitiveMembers/microsoft.graph.user`,
  me: `GET ${G}/v1.0/me`,
  actualCost: `${COST_Q}  (type=ActualCost)`,
  amortizedCost: `${COST_Q}  (type=AmortizedCost)`,
  subscriptions: `GET ${A}/subscriptions`,
  retail: 'GET prices.azure.com/api/retail/prices',
  reservations: `GET ${A}/providers/Microsoft.Capacity/reservations`,
  resSummaries: `GET ${A}/providers/Microsoft.Capacity/reservationorders/{orderId}/reservations/{id}/providers/Microsoft.Consumption/reservationSummaries`,
}

export const API_MAP: Record<'consumption' | 'budgets' | 'chargeback', MapBlock[]> = {
  consumption: [
    {
      key: 'filters',
      name: 'Filters · title',
      excel: '1',
      unnumbered: true,
      items: [
        { id: 'D01', label: 'Entity', status: 'logic', how: 'Taken from the user’s email domain (or sign-in name if there is no email), using the entity table FinOps_Entities (EmailDomains column, e.g. contoso.com → ENT05 list; an exact address wins over a domain). Users whose domain is not in the table are not assigned.', apis: [EP.userUsage, EP.users] },
        { id: 'D02', label: 'Subscription (under entity name)', status: 'api', how: 'Each entity has exactly one Azure subscription, so its name (SubscriptionName) is shown under the entity name; the Usage details Subscription filter picks entities by it.', apis: [EP.subscriptions] },
        { id: 'D06', label: 'PAYGO unit price ($ or € / credit)', status: 'rate', how: 'The pay-as-you-go unit price entered per entity (Budget Planning tab or here when one entity is selected). It is saved as the pay-as-you-go discount (DiscountRate = 1 − unit price ÷ list price UnitPrice), so the list columns do not change. Shown rounded up to 2 decimals. The discount does not apply to P3 tier amounts.', apis: [EP.retail] },
        { id: '—', label: 'Month select · From / To dates', status: 'ui', how: 'Screen control only (no data). Picking a month sets the dates to that month (1st to the last day with data). Changing From or To (type YYYY-MM-DD or pick in the English calendar; “Today” goes to today’s month and picks the latest day with data, i.e. yesterday) picks any dates within the last 6 months (the Month box shows “Custom range”): the cards, the department and top users panels and Usage details then add up the daily credits of those dates, the comparison is the same number of days just before, the budget and the monthly P3 credits are prorated by days (monthly value × days picked ÷ days in the month), and the P3 / pay-as-you-go split is estimated from each month’s Azure cost by credit share (Azure cost exists per month only). Cost shows the estimate (credits × PAYGO unit price) unless the dates cover whole closed months. The weekly chart ends on the To date; the monthly chart shows the 6 months up to the To month.', apis: [] },
        { id: '—', label: 'Currency (USD / EUR) · EUR rate', status: 'input', how: 'Screen control at the right end of the filter row (also on Budget Planning). Every amount, unit price, money input and the chargeback CSV switches to the picked currency; the choice is remembered in this browser. Stored values stay in USD and credits — amounts typed in EUR are converted back to USD before saving. EUR uses the Azure billing exchange rate by default: when Azure bills the subscriptions in EUR, the collector asks Cost Management for each month’s cost both in the billing currency (Cost) and in USD (CostUSD) and stores the rate Cost ÷ CostUSD as BillingEurPerUsd, with BillingCurrency, on every entity summary row of that month (needs the two columns — run Setup again once). The app uses the newest such rate and shows “Azure billing rate · <month>”. The central team can override it by hand: they type a rate next to the picker (1 USD = x EUR), saved as EurPerUsd with who and when (EurPerUsdSetBy) on this month’s row of every FinOps_Inputs_<code> they can edit, so entity users read the same rate from their own list (needs the two columns — run Setup again once). A rate set by hand wins over the Azure rate and is shown as “Set manually by <name> · <date>”; the “Use Azure billing rate” button removes the override (saves 0). The rate in use is shown small. When Azure bills in USD and nobody set a rate, EUR is not invented: amounts stay in USD and the central team is asked to enter a rate. Unit prices are rounded up to 2 decimals after converting.', apis: [`${EP.amortizedCost}  aggregation Cost + CostUSD, grouped by Currency`] },
        { id: 'removed', label: 'Region filter', status: 'removed', how: 'Entities have no sub-regions, so this filter was removed.', apis: [] },
      ],
    },
    {
      key: 'credits',
      name: 'Credits consumed · monthly budget',
      excel: '2 + 3',
      items: [
        { id: 'D04', label: 'Credits consumed', status: 'api', how: 'Each user’s daily credits, added up over the selected month (or the From / To dates).', apis: [EP.userUsage] },
        { id: 'D07', label: 'Change vs prior period', status: 'api', how: 'This month’s total compared with the same days of the previous month (shown only when the previous month has data).', apis: [EP.userUsage] },
        { id: 'D08', label: 'Monthly budget consumed %', status: 'budget', how: 'This month’s consumption ÷ monthly budget (the budget is entered on the Budget Planning tab). Entities without a budget are left out.', apis: [EP.userUsage] },
        { id: 'D09', label: 'Month elapsed %', status: 'calc', how: 'Last day with data ÷ number of days in the month (the tick on the bar).', apis: [] },
      ],
    },
    {
      key: 'cost',
      name: 'Estimated cost',
      excel: '2',
      items: [{ id: 'D05', label: 'Estimated cost (USD / EUR)', status: 'rate', how: 'Credits × unit price. After the month closes, the actual Azure amount.', apis: [EP.actualCost, EP.userUsage] }],
    },
    {
      key: 'p3',
      name: 'P3 credits consumed',
      excel: '3',
      items: [
        { id: 'D10', label: 'P3 credits consumed · of total P3 credits', status: 'cond', how: 'Credits covered by P3 this month (P3CoveredCost ÷ the tier’s price per credit) compared with the monthly P3 credits of the tier (P3Tier; annual credits ÷ 12). Entities without P3, or without Azure cost values yet, are left out. To check: P3 must be linked to the entity’s subscription to split it by entity.', apis: [EP.amortizedCost, EP.reservations] },
      ],
    },
    {
      key: 'users',
      name: 'Active users',
      excel: '4',
      items: [
        { id: 'D11', label: 'Active users', status: 'api', how: 'Number of people who consumed credits at least once in the month. Active / configured users % = active users ÷ ConfiguredUsers (people covered by an active user spending policy, written by the collector on the entity summary row of the current month; not all employees of the entity). Hovering the bar shows “N of M configured users active in <entity>” (with several entities: a total line plus one line per entity). Months collected before that column show no %.', apis: [EP.userUsage] },
        { id: 'D12', label: 'Credits · cost per user', status: 'api', how: 'Total credits and cost ÷ number of users (hover the card).', apis: [EP.userUsage] },
      ],
    },
    {
      key: 'chart',
      name: 'Monthly / weekly credit usage (chart)',
      excel: '5',
      items: [
        { id: 'D13', label: 'Credits by month or week', status: 'logic', how: 'Each user’s daily credits (DailyCredits) in the entity lists, added up by month (last 6) or by week (last 8). Both views use the same legend (P3 · Pay as you go · Wrong subscription · P3 or PAYG unknown).', apis: [EP.userUsage, EP.users] },
        { id: 'D10', label: 'P3 / pay-as-you-go split', status: 'cond', how: 'Monthly view: each month’s credits split into P3-covered, pay-as-you-go and “Wrong subscription” (credits used by this entity’s users but billed to another entity’s Azure subscription) from that month’s cost values (P3CoveredCost, PaygCost). Weekly view: ESTIMATED — the cost values exist per month only, so each week’s credits are split with that month’s ratio (a week spanning two months uses each month’s ratio for its days); the weeks of a month add up to the monthly split.', apis: [EP.amortizedCost] },
        { id: 'D31', label: 'Monthly total budget (dashed line)', status: 'budget', how: 'The total monthly budget = sum of the entity budgets.', apis: [] },
      ],
    },
    {
      key: 'burn',
      name: 'Budget burn by entity',
      excel: '6',
      hidden: !SHOW_BUDGET_BURN,
      items: [
        { id: 'D14', label: 'Budget burn by entity', status: 'budget', how: 'Each entity’s usage ÷ its budget (MonthlyBudget in FinOps_Inputs_<code>).', apis: [EP.userUsage, EP.users] },
        { id: 'D09', label: 'Month elapsed tick', status: 'calc', how: 'The tick on each bar shows how much of the month has passed.', apis: [] },
      ],
    },
    {
      key: 'departments',
      name: 'Top 10 departments by credit consumption',
      items: [
        { id: 'D22', label: 'Credits · users per department', status: 'api', how: 'Credits of the selected entities in the selected dates, added up by the Department column of each user row (Microsoft Entra ID department). Users without a department are one “No department” bar. Only the 10 departments with the most credits are shown (the title says “top 10 of N” when there are more); each share is against all departments. Follows the Entity and the month / From–To selection above (not the Usage details filters).', apis: [EP.userUsage, EP.users] },
      ],
    },
    {
      key: 'topUsers',
      name: 'Top 10 users by credit consumption',
      items: [
        { id: 'D22', label: 'Top 10 users', status: 'cond', how: 'The 10 users with the most credits in the selected entities and dates, with entity and department. Names stay masked (e.g. “A••• M•••••”) for entities that have not turned on Show names (ShowUserNames in FinOps_Inputs_<code>).', apis: [EP.userUsage, EP.users] },
      ],
    },
    {
      key: 'details',
      name: 'Usage details (view by · spending policy table)',
      excel: '7 + 8',
      items: [
        { id: '—', label: 'View by · filters (entity, spending policy, subscription, department, user)', status: 'ui', how: 'Screen controls only (no data). The choices come from the rows you can read; user names stay masked until approved. Department comes from the Department column of each user row (Microsoft Entra ID department); users without one show “—”. In the User view each row shows its own department; in the Spending policy view the Department column lists the distinct departments of the users who consumed credits under that policy (first 2, then “+N”; hover for all).', apis: [] },
        { id: 'D22', label: 'Usage by user', status: 'cond', how: 'Credits and name per user. To check: showing names needs each entity’s privacy approval (ShowUserNames in FinOps_Inputs_<code>; names are hidden by default).', apis: [EP.userUsage, EP.users] },
        { id: 'D15', label: 'Policy name · status', status: 'api', how: 'Spending policy name and status (PolicyName, PolicyStatus).', apis: [EP.policies] },
        { id: 'D16', label: 'Policy entity', status: 'logic', how: 'The entity list that holds the policy row (or the entity whose code is in the policy name).', apis: [EP.assignedGroups] },
        { id: 'D17', label: 'Users per policy', status: 'api', how: 'Number of people in the policy (MemberCount). Group policy: everyone in the group, including nested groups. All-users policy: the users assigned to it.', apis: [EP.assignedGroups, EP.transitiveUsers] },
        { id: 'D18', label: 'Credits per policy', status: 'api', how: 'Sum of the credits of the users in the policy.', apis: [EP.assignedGroups, EP.userUsage] },
        { id: 'D19', label: 'Policy limit · Per-user limit', status: 'api', how: 'Two columns in the Spending policy view: Policy limit = the total monthly limit set on the policy (PolicyLimit; “Unlimited” if empty) and Per-user limit = the limit per user (PolicyPerUserLimit; “Unlimited” if empty or collected before this value existed), both in credits, shown with K (thousand) and M (million): 10,000 → 10K, 2,500 → 2.5K, 1,500,000 → 1.5M — hover for the exact number. The User view shows the per-user limit of the policy the user consumed under (several policies: lowest – highest, hover for each).', apis: [EP.policies] },
        { id: 'D20', label: 'Limit consumed %', status: 'api', how: 'Policy consumption ÷ Policy limit (the total limit, not the per-user limit).', apis: [EP.policies, EP.userUsage] },
        { id: 'D05', label: 'Est. cost (USD / EUR)', status: 'rate', how: 'Credits × unit price.', apis: [EP.userUsage, EP.actualCost] },
      ],
    },
  ],
  budgets: [
    {
      key: 'viewing',
      name: 'Viewing as',
      excel: '1',
      items: [
        { id: 'D41', label: 'View permission', status: 'input', how: 'You see the entities whose lists you can read. The central team = anyone who can read FinOps_AllOrg (FinOps_AllOrg and FinOps_Inputs_AllOrg). Editing needs write access to that Inputs list.', apis: [EP.me] },
      ],
    },
    {
      key: 'allOrg',
      name: 'All Org (central team only)',
      hqOnly: true,
      items: [
        { id: '—', label: 'All Org yearly budget', status: 'budget', how: 'The yearly budget for the whole organisation, entered by the central team (not on this panel any more): when it is empty, “Enter missing values” at the top of the page asks for it in credits. Saved as the monthly share (yearly ÷ 12, not rounded) to MonthlyBudget in FinOps_Inputs_AllOrg. The panel only shows consumption and how much of that monthly share is used.', apis: [] },
        { id: '—', label: 'All Org consumed (month to date)', status: 'api', how: 'The total row (ALL) of FinOps_AllOrg, or the sum of the entity rows if there is no total row yet.', apis: [EP.userUsage] },
        { id: '—', label: 'Budget consumed', status: 'calc', how: 'All Org consumption this month to date ÷ the monthly share of the All Org yearly budget (yearly ÷ 12).', apis: [] },
      ],
    },
    {
      key: 'tabs',
      name: 'Entity tabs',
      excel: '2',
      unnumbered: true,
      items: [{ id: 'D40', label: 'Entity list', status: 'fixed', how: 'The entities in FinOps_Entities (set in Setup), in the order of the table; the first entity you can read is picked when the tab opens (there is no All Org chip — All Org totals are in the All Org panel above and on the Consumption tab). The chips and the simulator’s Entity box are the same selection. Lists and saved values keep the entity codes (e.g. FinOps_ENT05).', apis: [] }],
    },
    {
      key: 'plans',
      name: 'PAYG vs P3 simulator',
      excel: '4',
      items: [
        { id: 'D37', label: '3-mo avg usage', status: 'calc', how: 'Average credits consumed per month over the last 3 completed months (months without consumption are skipped; without completed months, this month’s pace), shown per month (credits / mo) with the year (= month × 12) and ≈ USD per year at the PAYGO unit price as a small line. Expected usage for the upper half of the simulator.', apis: [EP.userUsage] },
        { id: 'D34', label: 'Budget per year · USD (or EUR) / Credits · PAYGO unit price', status: 'budget', how: 'The entity’s yearly budget, typed in the screen currency (USD by default, EUR when picked — converted back to USD with the central team’s rate) or in credits (USD ÷ PAYGO unit price = credits); the PAYGO unit price input sits next to it. Saved as the monthly budget (yearly ÷ 12, not rounded) to MonthlyBudget in FinOps_Inputs_<code> — the Consumption tab’s monthly budget. “Budget matches 3-mo avg” when it is within ±5% of 12 × the 3-mo avg; otherwise “Use 3-mo avg” fills that in.', apis: [] },
        { id: 'D38', label: 'P3 tier · purchased P3', status: 'input', how: 'The planned P3 tier (P3PlanTier; No P3 or Tiers 1–9 with annual credits and price from the MS tier price list), with the P3 actually bought in Azure (P3Tier, expiry, consumed %) and On plan / Differs from plan. The tier table’s RECOMMENDED = the cheapest tier at the 3-mo avg (the yearly budget only when there is no usage); when pay as you go is cheapest no row is marked (the PAY-AS-YOU-GO card carries RECOMMENDED).', apis: [EP.reservations] },
        { id: 'D06', label: 'PAYGO unit price', status: 'rate', how: 'The entity’s pay-as-you-go price per credit, saved as the pay-as-you-go discount (DiscountRate = 1 − unit price ÷ list price UnitPrice), so the list columns do not change. P3 tier prices are not discounted.', apis: [EP.retail] },
        { id: '—', label: 'What-if · Save', status: 'ui', how: 'Budget, tier and unit price start from the saved values and only change the simulation until Save is pressed (Reset goes back). Save writes the changed values to FinOps_Inputs_<code> and needs Edit on that list; others can still try values without saving.', apis: [] },
        { id: '—', label: 'Entity name (editable)', status: 'input', how: 'The entity manager can rename the entity under the Entity box (up to 40 characters; “Entity N” is the default and what clearing the name goes back to; saved at once, not with Save). Saved as EntityName on this month’s row of FinOps_Inputs_<code> (needs the EntityName column — run Setup again once). The central team reads the names of every entity it can read when the app is opened or refreshed (not live); entities it cannot read stay “Entity N”.', apis: [] },
        { id: 'D37', label: 'PAYG vs P3 Tier + PAYG overflow · saving (two halves)', status: 'tier', how: 'Everything on this screen is per year. Two halves, same calculation: “Based on 3-mo avg usage” (expected usage = the 3-mo avg) and “Based on budget” (expected usage = the yearly budget ÷ 12; empty until a budget is entered). Yearly cost: pay as you go = 12 × credits × PAYGO unit price; P3 = the tier’s annual price (MS tier price list, not × 12) + credits above the P3 prepaid credits × PAYGO unit price. The picked tier is compared (No P3 picked: the cheapest tier); the cheaper card is Recommended and a green bar (always green, whichever side wins) shows the yearly saving: “Save $X / yr with P3 Tier N” or “Pay as you go saves $X / yr vs P3 Tier N”. A line under the bar says what the half used.', apis: [EP.userUsage] },
        { id: 'D37', label: 'Switch point', status: 'calc', how: 'Credits per year above which the next tier is cheaper than the picked one (the monthly value × 12 is the small aid): P3 credits of the picked tier + (next tier’s monthly price − picked tier’s monthly price) ÷ PAYGO unit price. Not shown for Tier 9 or when the next tier is never cheaper. It does not depend on the basis, so it is shown once.', apis: [] },
        { id: 'D37', label: 'Low · Expected · Peak', status: 'calc', how: 'Upper half: 70%, 100% and 150% of the 3-mo avg × 12 (credits per year = monthly avg × 12): yearly cost with pay as you go and with the picked tier, and the cheapest option (pay as you go or Tiers 1–9) at that usage. Lower half: one line, the yearly budget.', apis: [] },
      ],
    },
  ],
  chargeback: [
    {
      key: 'filters',
      name: 'Month · CSV',
      excel: '1',
      unnumbered: true,
      items: [
        { id: '—', label: 'Month select', status: 'ui', how: 'Screen control only (no data).', apis: [] },
        { id: '—', label: 'Export CSV', status: 'ui', how: 'Screen control only (no data) — saves the current month’s table and the monthly history as a CSV file.', apis: [] },
      ],
    },
    {
      key: 'total',
      name: 'Total chargeback',
      excel: '2',
      items: [
        { id: 'D23', label: 'Total chargeback · average rate', status: 'cond', how: 'Amount = sum over entities of (credits consumed × PAYGO unit price). Average rate = billed amount (P3 + pay-as-you-go) ÷ billed credits, summed over entities. To check: each entity is billed on its own subscription, P3 is linked to that subscription, and the subscription is used only for Cowork.', apis: [EP.actualCost, EP.amortizedCost] },
      ],
    },
    {
      key: 'p3',
      name: 'P3 · credits covered and cost',
      excel: '2',
      items: [
        { id: 'D24', label: 'P3-covered credits · cost (total)', status: 'cond', how: 'Amount covered by P3 (P3CoveredCost). To check: each P3 is scoped to a single entity subscription.', apis: [EP.amortizedCost] },
      ],
    },
    {
      key: 'payg',
      name: 'Pay-as-you-go · credits and cost',
      excel: '2',
      items: [
        { id: 'D25', label: 'PAYG credits · cost (total)', status: 'cond', how: 'Pay-as-you-go amount on the entity subscriptions (PaygCost).', apis: [EP.amortizedCost] },
      ],
    },
    {
      key: 'unused',
      name: 'Unused P3 (paid, not used)',
      excel: '2',
      items: [
        { id: 'D26', label: 'Unused P3 (total)', status: 'cond', how: 'P3 that was bought but not used (P3UnusedCost). To check in the live tenant: the API returns the P3 SKU and quantity.', apis: [EP.amortizedCost] },
      ],
    },
    {
      key: 'entities',
      name: 'Entities (one card per subscription)',
      excel: '3',
      items: [
        { id: 'D25', label: 'PAYG credits · cost per entity', status: 'cond', how: 'Pay-as-you-go amount on the entity subscription.', apis: [EP.actualCost] },
        { id: 'D02', label: 'Subscription', status: 'api', how: 'Each entity’s Azure subscription (SubscriptionName).', apis: [EP.subscriptions] },
        { id: 'D06', label: 'Unit price', status: 'rate', how: 'Pay-as-you-go list price (UnitPrice) × (1 − the entity’s pay-as-you-go discount).', apis: [EP.retail] },
        { id: 'D28', label: 'P3 tier · coverage · unused per entity', status: 'cond', how: 'P3 tier, coverage and unused amount per entity. To check: each P3 is scoped to one entity subscription, and the SKU.', apis: [EP.reservations, EP.amortizedCost, EP.resSummaries] },
      ],
    },
    {
      key: 'history',
      name: 'Monthly history',
      excel: '4',
      items: [
        { id: 'D30', label: 'Monthly chargeback history', status: 'cond', how: 'Monthly history of the amounts on each entity subscription.', apis: [EP.amortizedCost] },
      ],
    },
  ],
}

export type MapTab = keyof typeof API_MAP

/** 이 사용자가 화면에서 보는 블록 — 본사 전용 블록은 본사에게만 */
export function visibleBlocks(tab: MapTab, isHq: boolean): MapBlock[] {
  return API_MAP[tab].filter((b) => !b.hidden && (!b.hqOnly || isHq))
}

/** 화면 번호: 화면에 보이는 순서대로 1, 2, 3 … (번호 없는 블록은 건너뛴다). 탭 · Data sources 가 같은 번호를 쓴다 */
export function blockNumbers(tab: MapTab, isHq: boolean): Partial<Record<string, number>> {
  const numbers: Partial<Record<string, number>> = {}
  let next = 0
  for (const b of visibleBlocks(tab, isHq)) if (!b.unnumbered) numbers[b.key] = ++next
  return numbers
}

/** 엑셀 "고객 환경에서 확인할 것" */
export const VERIFY_CHECKLIST: string[] = [
  'Confirm each entity’s email domains in FinOps_Entities (one domain or address belongs to one entity only).',
  'Enter each entity’s Azure subscription IDs in FinOps_Entities (without them, cost and P3 values stay empty).',
  'Each entity’s spending policies bill to that entity’s subscription (no API can read this).',
  'Each P3 is scoped to one entity subscription (with a shared scope, P3 cannot be split by entity).',
  'The subscriptions are used only for Cowork (so Copilot Studio costs are not mixed in).',
  'Approval to show user names (personal data), per entity.',
  'The Azure API returns the P3 SKU and quantity.',
]

/** API 엔드포인트 → 수집 워크플로가 채우는 리스트 · 열 (docs/sharepoint-list-schema.md). 앞에서부터 먼저 맞는 것. */
const API_TO_RECORD: [string, string][] = [
  ['userUsageRecords', 'FinOps_<code> · DailyCredits'],
  ['assignedGroups', 'FinOps_<code> · PolicyName / MemberCount'],
  ['spendingPolicies', 'FinOps_<code> · PolicyName / PolicyStatus / PolicyLimit'],
  ['transitiveMembers', 'FinOps_<code> · MemberCount'],
  ['/v1.0/users', 'FinOps_<code> · UserId / UserName (mail domain → corp)'],
  ['/v1.0/me', 'List permission (no row)'],
  ['CostManagement/query', 'FinOps_<code> · P3CoveredCost / P3UnusedCost / PaygCost'],
  ['retail/prices', 'FinOps_<code> · UnitPrice'],
  ['reservationSummaries', 'FinOps_<code> · P3Utilization'],
  ['Capacity/reservations', 'FinOps_<code> · P3Tier / P3Expiry'],
  ['management.azure.com/subscriptions', 'FinOps_<code> · SubscriptionName'],
]

export function recordTypeOf(api: string): string | undefined {
  return API_TO_RECORD.find(([needle]) => api.includes(needle))?.[1]
}
