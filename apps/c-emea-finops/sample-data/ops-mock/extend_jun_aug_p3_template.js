const DRY = __DRY__
if (!pages.mock || pages.mock.isClosed()) { pages.mock = await ctx.newPage() }
const p = pages.mock
const site = 'https://contoso.sharepoint.com/sites/finops-cost'
if (!p.url().startsWith(site)) { await p.goto(site + '/_layouts/15/viewlsts.aspx', { waitUntil: 'domcontentloaded', timeout: 90000 }); await p.waitForTimeout(3000) }
return await p.evaluate(async ({ site, DRY }) => {
  const H = { accept: 'application/json;odata=nometadata' }
  const L = (t) => site + `/_api/web/lists/getbytitle('${t}')/items`
  const g = async (u) => { const r = await fetch(u, { headers: H, cache: 'no-store' }); if (!r.ok) throw new Error('GET ' + r.status + ' ' + u); return (await r.json()).value }
  const dig = (await (await fetch(site + '/_api/contextinfo', { method: 'POST', headers: H })).json()).FormDigestValue
  const post = async (t, row) => { const r = await fetch(L(t), { method: 'POST', headers: { ...H, 'content-type': 'application/json;odata=nometadata', 'X-RequestDigest': dig }, body: JSON.stringify(row) }); const txt = await r.text(); if (!r.ok) throw new Error('POST ' + t + ' ' + r.status + ' ' + txt.slice(0, 300)); return JSON.parse(txt).Id }
  const merge = async (t, id, row) => { const r = await fetch(L(t) + '(' + id + ')', { method: 'POST', headers: { ...H, 'content-type': 'application/json;odata=nometadata', 'X-RequestDigest': dig, 'X-HTTP-Method': 'MERGE', 'IF-MATCH': '*' }, body: JSON.stringify(row) }); if (!r.ok) throw new Error('MERGE ' + t + ' ' + id + ' ' + r.status + ' ' + (await r.text()).slice(0, 300)) }
  const created = [], updated = [], plan = [], info = {}
  const pick = (r, ks) => Object.fromEntries(ks.map((k) => [k, r[k] ?? null]))
  const r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000, r6 = (x) => Math.round(x * 1e6) / 1e6
  const P3F = ['P3Tier', 'P3Expiry', 'P3CoveredCost', 'P3UnusedCost', 'PaygCost', 'P3Utilization']
  const NEW = ['2026-06', '2026-07', '2026-08'], OLD = ['2026-09', '2026-10', '2026-11'], ALLM = [...NEW, ...OLD]
  const dim = { '2026-06': 30, '2026-07': 31, '2026-08': 31 }
  const POOL = 300000, EFF = 237.5 / 25000, UP = 0.01
  const CFG = {
    ENT01: { expiry: '2026-12-31', implied: 185000, target: { '2026-06': 36000, '2026-07': 34000, '2026-08': 31000 } },
    ENT02: { expiry: '2027-03-31', implied: 102000, target: { '2026-06': 53000, '2026-07': 56000, '2026-08': 57000 } },
  }
  const SYS = new Set(['Id', 'ID', 'GUID', 'Created', 'Modified', 'AuthorId', 'EditorId', 'Attachments', 'ContentTypeId', 'FileSystemObjectType', 'ServerRedirectedEmbedUri', 'ServerRedirectedEmbedUrl', 'ComplianceAssetId', 'OData__UIVersionString', 'OData__ColorTag'])
  const custom = (r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => !SYS.has(k) && !k.startsWith('OData_') && v !== null))
  let seed = 20260601
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const dow = (m, d) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, d)).getUTCDay()
  const sumD = (o, upto = 99) => Object.entries(o).filter(([d]) => +d <= upto).reduce((a, [, v]) => a + +v, 0)

  // pre-checks: no Jun–Aug rows anywhere in AllOrg / ENT01 / ENT02 / Inputs Jun rows
  const aoAll = await g(L('FinOps_AllOrg') + '?$top=1000')
  if (aoAll.some((r) => NEW.includes(r.Month))) throw new Error('AllOrg already has Jun–Aug rows')
  info.otherListsJunAug = {}
  for (let i = 1; i <= 11; i++) { const c = 'ENT' + String(i).padStart(2, '0'); const n = (await g(L('FinOps_' + c) + `?$select=Id&$filter=Month eq '2026-06' or Month eq '2026-07' or Month eq '2026-08'&$top=500`)).length; if (n) info.otherListsJunAug[c] = n }
  if (Object.keys(info.otherListsJunAug).length) throw new Error('lists already have Jun–Aug rows ' + JSON.stringify(info.otherListsJunAug))

  const ent = {}
  for (const c of Object.keys(CFG)) {
    const cfg = CFG[c], t = 'FinOps_' + c
    const rows = await g(L(t) + '?$top=500')
    const sep = rows.filter((r) => r.Month === '2026-09')
    const sepCorp = sep.find((r) => r.RowKey === '2026-09|corp'), sepUsers = sep.filter((r) => r.RowKey.split('|').length === 3)
    info[c + '_userFields'] = Object.keys(custom(sepUsers[0])); info[c + '_corpFields'] = Object.keys(custom(sepCorp))
    const newRows = {}
    for (const m of NEW) {
      const days = dim[m]
      const us = sepUsers.map((r) => {
        const sepTot = sumD(JSON.parse(r.DailyCredits || '{}')) || 1
        const daily = {}
        for (let d = 1; d <= days; d++) { const wd = dow(m, d), we = wd === 0 || wd === 6; if (we ? rnd() < 0.85 : rnd() < 0.12) continue; daily[d] = (we ? 0.25 : 1) * sepTot * (0.55 + rnd() * 0.9) }
        return { r, daily }
      })
      const raw = us.reduce((s, u) => s + sumD(u.daily), 0), k = cfg.target[m] / raw
      newRows[m] = us.map(({ r, daily }) => {
        const dc = Object.fromEntries(Object.entries(daily).map(([d, v]) => [d, r3(v * k)]))
        const key = r.RowKey.replace('2026-09', m)
        return { ...custom(r), Title: key, RowKey: key, Month: m, DailyCredits: JSON.stringify(dc) }
      })
      const ck = m + '|corp'
      newRows[m].push({ ...custom(sepCorp), Title: ck, RowKey: ck, Month: m, DailyCredits: '{}', BilledThrough: m + '-' + days })
    }
    // P3 pool consumption per month
    let cum = cfg.implied
    const cost = {}
    for (const m of ALLM) {
      let billed
      if (NEW.includes(m)) billed = newRows[m].filter((r) => r.RowKey.split('|').length === 3).reduce((s, r) => s + sumD(JSON.parse(r.DailyCredits)), 0)
      else { const rs = rows.filter((r) => r.Month === m); const bt = +rs.find((r) => r.RowKey === m + '|corp').BilledThrough.slice(8, 10); billed = rs.filter((r) => r.RowKey.split('|').length === 3).reduce((s, r) => s + sumD(JSON.parse(r.DailyCredits || '{}'), bt), 0) }
      const p3c = Math.min(billed, Math.max(0, POOL - cum)); cum += p3c
      const v = { P3Tier: 1, P3Expiry: cfg.expiry, P3CoveredCost: r2(p3c * EFF), P3UnusedCost: 0, PaygCost: r2((billed - p3c) * UP), P3Utilization: Math.round(cum / POOL * 1000) / 10 }
      cost[m] = v
      plan.push({ c, m, billed: Math.round(billed), p3Credits: Math.round(p3c), paygCredits: Math.round(billed - p3c), cumPool: Math.round(cum), ...v })
    }
    ent[c] = { cost }
    // writes: new rows
    for (const m of NEW) for (const row of newRows[m]) { Object.assign(row, cost[m]); const id = DRY ? null : await post(t, row); created.push({ list: t, id, key: row.RowKey }) }
    // updates: Sep–Nov rows
    for (const m of OLD) for (const r of rows.filter((x) => x.Month === m)) { const v = cost[m]; if (!DRY) await merge(t, r.Id, v); updated.push({ list: t, id: r.Id, key: r.RowKey, before: pick(r, P3F), after: v }) }
    // Inputs 2026-06 row (clone of 2026-09 inputs row)
    const inp = await g(L('FinOps_Inputs_' + c) + '?$top=100')
    if (inp.some((r) => r.Month <= '2026-08')) throw new Error(c + ' inputs already has row <= 2026-08')
    const sepIn = inp.find((r) => r.Month === '2026-09')
    const inRow = { ...custom(sepIn), Title: '2026-06', Month: '2026-06' }; delete inRow.EurPerUsd; delete inRow.EurPerUsdSetBy
    info[c + '_inputsRow'] = inRow
    const iid = DRY ? null : await post('FinOps_Inputs_' + c, inRow); created.push({ list: 'FinOps_Inputs_' + c, id: iid, key: '2026-06', row: inRow })
  }

  // AllOrg: Jun–Aug entity rows (from new rows) + ALL; Sep–Nov ENT01/02 cost update + ALL cost sums
  const addDaily = (acc, json) => { for (const [d, v] of Object.entries(JSON.parse(json || '{}'))) if (+v > 0) acc[d] = r6((acc[d] || 0) + +v); return acc }
  const sortDaily = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort((a, b) => +a[0] - +b[0])))
  const AOF = ['DailyCredits', 'ActiveUsers', 'ConfiguredUsers', 'SubscriptionName', 'P3Tier', 'P3Expiry', 'UnitPrice', 'P3CoveredCost', 'P3UnusedCost', 'PaygCost', 'P3Utilization']
  for (const m of NEW) {
    const ents = []
    for (const c of Object.keys(CFG)) {
      const rs = created.filter((x) => x.list === 'FinOps_' + c && x.key.startsWith(m + '|'))
      const src = (await (async () => null)()) // placeholder
      ents.push(c)
    }
  }
  // build AllOrg rows from newRows held in closure: recompute from lists (live) or from memory (dry)
  const memRows = {}
  for (const c of Object.keys(CFG)) memRows[c] = DRY ? null : await g(L('FinOps_' + c) + `?$filter=Month eq '2026-06' or Month eq '2026-07' or Month eq '2026-08'&$top=500`)
  info.aoNew = []
  for (const m of NEW) {
    const entRows = []
    for (const c of Object.keys(CFG)) {
      const mr = DRY ? null : memRows[c].filter((r) => r.Month === m)
      if (DRY) { info.aoNew.push(m + '|' + c + ' (dry)'); continue }
      const users = mr.filter((r) => r.RowKey.split('|').length === 3), corp = mr.find((r) => r.RowKey === m + '|corp')
      const row = { Title: m + '|' + c, RowKey: m + '|' + c, Month: m, Corp: c, DailyCredits: sortDaily(users.reduce((a, r) => addDaily(a, r.DailyCredits), {})),
        ActiveUsers: new Set(users.filter((r) => Object.keys(JSON.parse(r.DailyCredits || '{}')).length).map((r) => r.UserId)).size, ConfiguredUsers: corp.ConfiguredUsers ?? null,
        SubscriptionName: corp.SubscriptionName, UnitPrice: corp.UnitPrice, ...ent[c].cost[m] }
      created.push({ list: 'FinOps_AllOrg', id: await post('FinOps_AllOrg', row), key: row.RowKey }); entRows.push(row)
    }
    if (DRY) continue
    const sum = (f) => r6(entRows.reduce((s, r) => s + (+r[f] || 0), 0))
    const ups = [...new Set(entRows.map((r) => r.UnitPrice))]
    const all = { Title: m + '|ALL', RowKey: m + '|ALL', Month: m, Corp: 'ALL', DailyCredits: sortDaily(entRows.reduce((a, r) => addDaily(a, r.DailyCredits), {})), ActiveUsers: sum('ActiveUsers'), ConfiguredUsers: sum('ConfiguredUsers'),
      UnitPrice: ups.length === 1 ? ups[0] : null, P3CoveredCost: r2(sum('P3CoveredCost')), P3UnusedCost: r2(sum('P3UnusedCost')), PaygCost: r2(sum('PaygCost')) }
    created.push({ list: 'FinOps_AllOrg', id: await post('FinOps_AllOrg', all), key: all.RowKey })
    plan.push({ m, ALL: pick(all, ['ActiveUsers', 'ConfiguredUsers', 'P3CoveredCost', 'P3UnusedCost', 'PaygCost']) })
  }
  for (const m of OLD) {
    const rs = aoAll.filter((r) => r.Month === m)
    for (const c of Object.keys(CFG)) {
      const r = rs.find((x) => x.Corp === c); if (!r) throw new Error('AllOrg missing ' + m + '|' + c)
      const v = ent[c].cost[m]
      if (!DRY) await merge('FinOps_AllOrg', r.Id, v)
      updated.push({ list: 'FinOps_AllOrg', id: r.Id, key: r.RowKey, before: pick(r, P3F), after: v }); Object.assign(r, v)
    }
    const all = rs.find((x) => x.Corp === 'ALL'), es = rs.filter((x) => x.Corp !== 'ALL')
    const sum = (k) => r2(es.reduce((s, x) => s + (+x[k] || 0), 0))
    const v = { P3CoveredCost: sum('P3CoveredCost'), P3UnusedCost: sum('P3UnusedCost'), PaygCost: sum('PaygCost') }
    if (!DRY) await merge('FinOps_AllOrg', all.Id, v)
    updated.push({ list: 'FinOps_AllOrg', id: all.Id, key: all.RowKey, before: pick(all, Object.keys(v)), after: v })
    plan.push({ m, ALL: v, corps: es.map((x) => x.Corp + ':' + x.PaygCost + '/' + x.P3CoveredCost).join(' ') })
  }
  return { DRY, info, plan, created, updated }
}, { site, DRY })
