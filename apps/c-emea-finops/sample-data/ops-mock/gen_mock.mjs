// Mock data generator: 3 entities x 2026-09..2026-11 in collector format (FinOps_<code> user rows + 2026-09 corp row).
// Output: mock_payload.json (consumed by m03_write.js).
import { writeFileSync } from 'node:fs'

let seed = 20261123
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)

const UNIT = 0.01
const MONTHS = [
  { m: '2026-09', days: 30, lastDay: 30, billedThrough: 30 },
  { m: '2026-10', days: 31, lastDay: 31, billedThrough: 31 },
  { m: '2026-11', days: 30, lastDay: 21, billedThrough: 20 },
]
const dow = (m, d) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, d)).getUTCDay()

const ENTS = [
  {
    code: 'ENT01', sub: 'MOCK-ENT01-PAYG', policy: 'ENT01 Cowork Policy (mock)', limit: 60000, perUser: 12000,
    trend: { '2026-09': 0.8, '2026-10': 1.0, '2026-11': 1.25 },
    users: [['Lena Fischer', 'Finance', 1.2], ['Jonas Weber', 'Sales', 1.0], ['Mia Schulz', 'Marketing', 0.7], ['Paul Wagner', 'Engineering', 1.4], ['Emma Becker', 'HR', 0.5], ['Noah Hoffmann', 'Operations', 0.9]],
  },
  {
    code: 'ENT02', sub: 'MOCK-ENT02-PAYG', policy: 'ENT02 Cowork Policy (mock)', limit: 120000, perUser: 15000,
    trend: { '2026-09': 1.15, '2026-10': 1.0, '2026-11': 0.95 },
    users: [['Camille Martin', 'Finance', 1.1], ['Lucas Bernard', 'Sales', 1.3], ['Chloé Dubois', 'Marketing', 0.8], ['Hugo Thomas', 'Engineering', 1.5], ['Léa Robert', 'Legal', 0.6], ['Louis Richard', 'Operations', 1.0], ['Manon Petit', 'HR', 0.5], ['Arthur Durand', 'Engineering', 1.2], ['Inès Leroy', 'Sales', 0.9]],
  },
  {
    code: 'ENT05', sub: 'MOCK-ENT05-PAYG', policy: 'ENT05 Cowork Policy (mock)', limit: 30000, perUser: 9000,
    trend: { '2026-09': 0.6, '2026-10': 0.9, '2026-11': 1.1 },
    users: [['Sofia Rossi', 'Finance', 1.0], ['Marco Bianchi', 'Sales', 1.3], ['Giulia Romano', 'Marketing', 0.7], ['Luca Colombo', 'Engineering', 1.1]],
  },
]

const r3 = (x) => Math.round(x * 1000) / 1000
const r6 = (x) => Math.round(x * 1e6) / 1e6
const out = { entities: [], inputs: [], allOrg: {} }

for (const e of ENTS) {
  const n = e.code.slice(3)
  const polId = `mock-pol-${e.code.toLowerCase()}`
  const ent = { code: e.code, rows: [], monthly: {} }
  for (const M of MONTHS) {
    const userRows = []
    const total = {}
    let billed = 0
    e.users.forEach(([name, dept, scale], i) => {
      const uid = `mock-${e.code.toLowerCase()}-u${String(i + 1).padStart(2, '0')}`
      const daily = {}
      for (let d = 1; d <= M.lastDay; d++) {
        const wd = dow(M.m, d)
        const weekend = wd === 0 || wd === 6
        if (weekend ? rnd() < 0.85 : rnd() < 0.12) continue // most weekends off, some weekday absences
        const base = weekend ? 60 : 260
        const v = r3(base * scale * e.trend[M.m] * (0.55 + rnd() * 0.9))
        if (v <= 0) continue
        daily[d] = v
        total[d] = r3((total[d] ?? 0) + v)
        if (d <= M.billedThrough) billed += v
      }
      userRows.push({ uid, name, dept, daily })
    })
    const payg = r6(billed * UNIT)
    const month = { m: M.m, payg, daily: total, activeUsers: userRows.filter((u) => Object.keys(u.daily).length).length, users: e.users.length }
    ent.monthly[M.m] = month
    for (const u of userRows) {
      const key = `${M.m}|${u.uid}|${polId}`
      ent.rows.push({
        Title: key, RowKey: key, Month: M.m, UserId: u.uid, UserName: u.name, Department: u.dept,
        DailyCredits: JSON.stringify(Object.fromEntries(Object.entries(u.daily).sort((a, b) => +a[0] - +b[0]))),
        PolicyName: e.policy, PolicyStatus: 'enabled', PolicyLimit: e.limit, PolicyPerUserLimit: e.perUser, MemberCount: e.users.length,
        SubscriptionName: e.sub, P3Tier: 0, UnitPrice: UNIT, P3CoveredCost: 0, P3UnusedCost: 0, PaygCost: payg,
      })
    }
    if (M.m !== '2026-09') {
      // existing empty-shell corp rows (DailyCredits {}, no subscription/cost) → fill monthly values (coordinator-approved, before values backed up)
      out.corpFill = out.corpFill ?? []
      out.corpFill.push({ code: e.code, key: `${M.m}|corp`, fields: { SubscriptionName: e.sub, P3Tier: 0, UnitPrice: UNIT, P3CoveredCost: 0, P3UnusedCost: 0, PaygCost: payg, BilledThrough: `${M.m}-${String(M.billedThrough).padStart(2, '0')}`, ConfiguredUsers: e.users.length } })
    }
    if (M.m === '2026-09') {
      // 2026-09|corp does not exist on the site yet → new corp summary row (Oct/Nov corp rows exist and are left untouched)
      const key = `${M.m}|corp`
      ent.rows.push({
        Title: key, RowKey: key, Month: M.m, DailyCredits: '{}', SubscriptionName: e.sub, P3Tier: 0, UnitPrice: UNIT,
        P3CoveredCost: 0, P3UnusedCost: 0, PaygCost: payg, BilledThrough: `${M.m}-30`, ConfiguredUsers: e.users.length,
      })
    }
  }
  out.entities.push(ent)
}

// Budgets from 2026-09 (new Inputs rows; ENT01/ENT02 match their existing 2026-11 budget, ENT05 has none yet). No EurPerUsd.
out.inputs = [
  { code: 'ENT01', row: { Title: '2026-09', Month: '2026-09', MonthlyBudget: 50000 } },
  { code: 'ENT02', row: { Title: '2026-09', Month: '2026-09', MonthlyBudget: 100000 } },
  { code: 'ENT05', row: { Title: '2026-09', Month: '2026-09', MonthlyBudget: 30000 } },
]

writeFileSync(new URL('./mock_payload.json', import.meta.url), JSON.stringify(out, null, 1))
for (const e of out.entities) for (const [m, v] of Object.entries(e.monthly)) {
  const credits = Object.values(v.daily).reduce((s, x) => s + x, 0)
  console.log(e.code, m, 'credits', Math.round(credits), 'active', v.activeUsers, 'payg', v.payg)
}
console.log('rows', out.entities.reduce((s, e) => s + e.rows.length, 0))
