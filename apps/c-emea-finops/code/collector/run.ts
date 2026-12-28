// 수집기 CLI.
//   node collector/run.ts            계획만 (네트워크 · 로그인 없음)
//   node collector/run.ts --dry-run  API 만 호출하고 JSON 파일로 남김 (SharePoint 읽기 · 쓰기 없음)
//   node collector/run.ts --execute  API 호출 → 법인 리스트 FinOps_<법인> 에 합쳐 쓰기 → 조직 전체 요약 FinOps_AllOrg 갱신
// 법인 목록 · 메일 도메인 · 구독은 사이트의 FinOps_Entities 에서 읽는다 (--entities <file.json> 으로 바꿀 수 있다).
// 옵션과 권한은 docs/collector.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { toIso } from '../src/domain/dates.ts'
import { ACTIVE_COUNTRY_CODES, COUNTRY_CODES, entitiesFromTables, setEntities, type EntityConfig } from '../src/config/countries.ts'
import { DEFAULT_SITE_URL, ENTITIES_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, parseRowKey } from '../src/data/schema.ts'
import { createHttpApi, countCalls, type Tokens } from './api.ts'
import { ARM_SCOPE, GRAPH_READ_SCOPES, GRAPH_WRITE_SCOPES, SHAREPOINT_SCOPE_NAME, acquireTokens, describeToken } from './auth.ts'
import { cachePath, clearLogin } from './tokenCache.ts'
import { collect, collectionWindow, type CollectOptions, type CollectResult } from './collect.ts'
import { FIXTURE_ENTITIES, FIXTURE_TABLES, FIXTURE_TODAY, createFixtureApi } from './fixtures.ts'
import { GraphListSink, writeResult, type Sink } from './sink.ts'
import { JsonFileSink } from './jsonSink.ts'
import { formatCounts } from './transform.ts'
import { createRestSetupApi } from './spRest.ts'
import { runSetup, type SpApi } from '../src/data/sharepoint/setup.ts'
import type { CollectorApi } from './types.ts'

export interface RunDeps {
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now: () => Date
  print: (message: string) => void
  /** 테스트용: 토큰 없이 API / 적재 대상을 바꿔 끼운다 */
  makeApi?: (tokens: Tokens, dayEnd: 'next-day' | 'same-day' | undefined) => CollectorApi
  makeSink?: (mode: 'dry-run' | 'execute', siteUrl: string, token: string, outDir: string) => Sink
  /** 테스트용: --setup 의 SharePoint REST 를 가짜로 */
  makeSetupApi?: (token: string) => SpApi
  sleep?: (ms: number) => Promise<void>
  /** 테스트용: 법인 표 (기본은 사이트의 FinOps_Entities) */
  entities?: readonly EntityConfig[]
  /** 테스트용: 도메인 · 구독 · 개별 주소 · 추가 구독 표 (주면 법인 표 대신 이것으로 법인을 정한다) */
  tables?: Pick<CollectOptions, 'domainTable' | 'subscriptionTable' | 'testUsers' | 'testSubscriptions'>
}

function parseArgs(argv: string[]) {
  const flags = new Set<string>()
  const values = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`)
    const name = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      values.set(name, next)
      i++
    } else flags.add(name)
  }
  return { flag: (n: string) => flags.has(n), value: (n: string) => values.get(n) }
}

const help = () => `Usage: node collector/run.ts [--plan | --dry-run | --execute] [options]

Modes
  (default) --plan   Print the window, the API calls and the permissions — no network, no sign-in.
  --setup            Create the SharePoint site, the lists (${ENTITIES_LIST_TITLE}, ${ORG_LIST_TITLE}, FinOps_Inputs_AllOrg + two lists per entity),
                     their columns and key indexes (no usage rows). Entities come from --entities or the existing ${ENTITIES_LIST_TITLE}. Safe to repeat.
                     Uses the SharePoint permission ${SHAREPOINT_SCOPE_NAME} (admin consent on your app registration). With --check-only it only reads.
  --dry-run          Call the read APIs and write the planned rows to JSON files (collector/out/<time>/). No SharePoint reads or writes.
  --execute          Call the read APIs and merge the rows into the lists FinOps_<entity> (RowKey = key), then refresh the
                     organization list ${ORG_LIST_TITLE} (one row per month × entity + an ALL total row).

Options
  --site-url <url>             SharePoint site, e.g. https://contoso.sharepoint.com/sites/finops (or set FINOPS_SITE_URL)
  --entities <file.json>       Entity table to use instead of the site's ${ENTITIES_LIST_TITLE}:
                               [{ "code": "ENT05", "name": "Entity 1", "domains": ["contoso.com"], "subscriptionIds": ["<guid>"] }, …]
  --date YYYY-MM-DD            "today" (UTC). Only completed days before it are collected.
  --days N                     Re-collect the last N completed days (default 2)
  --months N                   Re-collect N months of monthly values, current included (default 2)
  --reservation-pattern <re>   Which reservations are Copilot P3 (matches SKU / name / type, default "copilot")
  --all-reservations           Do not filter reservations
  --no-azure                   Skip the Azure steps (subscriptions, costs, P3) — those values keep their existing values
  --same-day-end               Usage reports: send endDate = startDate (default endDate = startDate + 1 day)
  --tenant <id> --client-id <id>   Sign in by device code with your own Entra app registration
  --consent-all                Also request the SharePoint write scope on a --dry-run sign-in (one consent for the later --execute)
  --no-token-cache             Do not save the sign-in (default: an encrypted refresh token is saved so later runs need no login)
  --logout                     Forget the saved sign-in (needs --client-id)
  --out <dir>                  Output directory for --dry-run
Tokens: GRAPH_ACCESS_TOKEN, ARM_ACCESS_TOKEN (and SP_GRAPH_ACCESS_TOKEN for a different SharePoint writer) are used when set.`

export async function main(argv: string[], deps: Partial<RunDeps> = {}): Promise<number> {
  const d: RunDeps = { env: process.env, now: () => new Date(), print: console.log, ...deps }
  const print = d.print
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(argv)
  } catch (e) {
    print(e instanceof Error ? e.message : String(e))
    print(help())
    return 1
  }
  if (args.flag('help')) {
    print(help())
    return 0
  }
  if (args.value('backfill-months') !== undefined || args.flag('backfill-months')) {
    print('--backfill-months was removed: every run collects the normal window (--days, --months).')
    return 1
  }

  const mode = args.flag('execute') ? 'execute' : args.flag('dry-run') ? 'dry-run' : 'plan'
  const today = args.value('date') ?? toIso(d.now())
  const siteUrl = (args.value('site-url') ?? d.env.FINOPS_SITE_URL ?? DEFAULT_SITE_URL).replace(/\/+$/, '')
  const azure = !args.flag('no-azure')
  const options: CollectOptions = {
    today,
    days: Number(args.value('days') ?? 2),
    months: Number(args.value('months') ?? 2),
    reservationPattern: args.flag('all-reservations') ? /./ : args.value('reservation-pattern') ? new RegExp(args.value('reservation-pattern') as string, 'i') : undefined,
    azure,
    now: d.now,
    log: print,
    ...d.tables,
  }
  let entities: readonly EntityConfig[] | undefined = d.tables?.domainTable ? entitiesFromTables(d.tables.domainTable, d.tables.subscriptionTable) : d.entities
  const entityFile = args.value('entities')
  if (entityFile) {
    try {
      entities = parseEntityFile(readFileSync(entityFile, 'utf8'))
    } catch (e) {
      print(`Cannot read --entities ${entityFile}: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    }
  }
  if (!entities && mode === 'plan' && !args.flag('setup')) entities = FIXTURE_ENTITIES
  if (entities && !applyEntities(entities, print)) return 1
  if (!siteUrl && (mode !== 'plan' || args.flag('setup'))) {
    print('No SharePoint site: pass --site-url https://<tenant>.sharepoint.com/sites/<site> (or set FINOPS_SITE_URL).')
    return 1
  }
  const window = collectionWindow(options)
  print(`Mode: ${mode.toUpperCase()} — as of ${today} (UTC): days ${window.days[0]}…${window.days.at(-1)} (${window.days.length}), months ${window.months.join(', ')}`)

  const clientId = args.value('client-id') ?? d.env.COLLECTOR_CLIENT_ID
  const cache = clientId && !args.flag('no-token-cache') ? { path: cachePath(clientId) } : null
  if (args.flag('logout')) {
    if (!cache) {
      print('Nothing to forget: pass --client-id (or set COLLECTOR_CLIENT_ID).')
      return 1
    }
    print(clearLogin(cache.path) ? `Forgot the saved sign-in (${cache.path}).` : 'There was no saved sign-in.')
    return 0
  }

  // ── setup: 사이트 · 리스트 · 열 · 인덱스 만들기 (행은 넣지 않는다). 앱의 Setup 탭과 같은 runSetup ──
  if (args.flag('setup')) {
    let tokens: Awaited<ReturnType<typeof acquireTokens>>
    try {
      tokens = await acquireTokens({ env: d.env, tenant: args.value('tenant'), clientId, cache, need: { graph: false, arm: false, sharepoint: true, spRest: true }, spOrigin: new URL(siteUrl).origin, fetchImpl: d.fetchImpl, print })
    } catch (e) {
      print(e instanceof Error ? e.message : String(e))
      return 1
    }
    if (!tokens.spRest) {
      print(tokens.spRestError ?? 'No SharePoint token.')
      return 1
    }
    const live = tokens as { spRest: string; refresh?: () => Promise<typeof tokens> }
    const api = d.makeSetupApi
      ? d.makeSetupApi(live.spRest)
      : createRestSetupApi({
          token: () => live.spRest,
          refresh: live.refresh ? async () => Object.assign(live, await (live.refresh as () => Promise<typeof tokens>)()).spRest : undefined,
          fetchImpl: d.fetchImpl,
        })
    print(`\nSetup ${args.flag('check-only') ? '(check only) ' : ''}→ ${siteUrl}`)
    const shown = new Map<string, string>()
    const summary = await runSetup(api, { siteUrl, checkOnly: args.flag('check-only'), delay: d.sleep, ...(entities ? { entities } : {}) }, (e) => {
      const line = `  ${e.status === 'ok' ? '✓' : e.status === 'error' ? '✗' : e.status === 'warn' ? '!' : '…'} ${e.label}${e.detail ? ` — ${e.detail}` : ''}`
      if (e.status !== 'running' || shown.get(e.id) === undefined) print(line)
      shown.set(e.id, e.status)
    })
    print('')
    for (const l of summary.lists) print(`  ${l.title.padEnd(22)} ${l.exists ? (l.created ? 'created' : 'exists') : 'MISSING'}  columns ${l.columns}/${l.expectedColumns}  key unique ${l.keyUnique ? 'yes' : 'no'}  items ${l.items ?? '?'}`)
    for (const p of summary.problems) print(`PROBLEM: ${p}`)
    print(summary.ok ? `\nSetup OK: ${summary.siteUrl}` : '\nSetup is not complete — see the problems above (the command is safe to run again).')
    return summary.ok ? 0 : 2
  }

  // ── plan: 네트워크 없이 호출 그래프만 (Swagger 예시 모양의 픽스처로 돌려 본다) ──
  if (mode === 'plan') {
    const counted = countCalls(createFixtureApi(FIXTURE_TODAY))
    const result = await collect(counted.api, { ...options, ...FIXTURE_TABLES, today: FIXTURE_TODAY, log: undefined })
    print('\nPLAN — nothing was called. The example below runs the real pipeline on a Swagger-shaped fixture, so the call counts show the shape, not your tenant size.')
    print('\nAPI calls per run (fixture):')
    for (const [name, n] of [...counted.calls].sort()) print(`  ${name.padEnd(26)} ${n}`)
    print('\nRows per list (fixture):')
    printRows(result, print)
    print('\nAuthentication needed:')
    print(`  Microsoft Graph (delegated, a FinOps reader signed in): ${GRAPH_READ_SCOPES.map((s) => s.replace('https://graph.microsoft.com/', '')).join(', ')}`)
    if (azure) print(`  Azure Resource Manager (delegated): ${ARM_SCOPE.replace('https://management.azure.com/', '')} — roles: Cost Management Reader, Reservations Reader`)
    print(`  SharePoint write (for --execute): ${GRAPH_WRITE_SCOPES.map((s) => s.replace('https://graph.microsoft.com/', '')).join(', ')} — or Sites.Selected + write access to the site`)
    print(`\nTarget: ${siteUrl || '(set --site-url)'} → lists FinOps_<entity> of the ${ACTIVE_COUNTRY_CODES.length} entities (${ACTIVE_COUNTRY_CODES.join(', ')}) + ${ORG_LIST_TITLE} (organization summary). FinOps_Inputs_* are never written.`)
    if (entities === FIXTURE_ENTITIES) print(`  (example entities — a real run reads ${ENTITIES_LIST_TITLE} on the site, or pass --entities <file.json>)`)
    print('Next: npm run collect -- --dry-run   (needs tokens; see docs/collector.md)')
    return 0
  }

  // ── dry-run / execute ───────────────────────────────────────────────────
  let tokens: Awaited<ReturnType<typeof acquireTokens>>
  try {
    tokens = d.makeApi
      ? { graph: 'test', arm: 'test', sharepoint: 'test', via: 'env' as const }
      : await acquireTokens({ env: d.env, tenant: args.value('tenant'), clientId, cache, need: { graph: true, arm: azure, sharepoint: mode === 'execute' || args.flag('consent-all') || !entities }, fetchImpl: d.fetchImpl, print })
  } catch (e) {
    print(e instanceof Error ? e.message : String(e))
    return 1
  }
  const dayEnd = args.flag('same-day-end') ? 'same-day' : undefined
  if (!d.makeApi) {
    const who = describeToken(tokens.graph)
    print(`Signed in as ${who.name ?? '?'} <${who.user ?? '?'}> — directory roles: ${who.roles.join(', ') || 'none found in the token'}`)
    print(`Granted Graph scopes: ${who.scopes.join(', ') || 'unknown'}`)
    if (tokens.armError) print(`Azure: ${tokens.armError}`)
    else if (azure) print(`Azure token: ${tokens.arm ? 'ok' : 'missing'}`)
  }
  // 실제 응답 표본: 엔드포인트마다 처음 2건(성공) + 실패 응답을 모아 두었다가 dry-run 때 파일로 남긴다
  const samples = new Map<string, { status: number; body: unknown }[]>()
  const onSample = (key: string, status: number, body: unknown) => {
    const list = samples.get(key) ?? []
    if (list.length < 2) samples.set(key, [...list, { status, body: trimSample(body) }])
  }
  const api = d.makeApi ? d.makeApi(tokens, dayEnd) : createHttpApi({ tokens, fetchImpl: d.fetchImpl, dayEnd, onSample, refresh: tokens.refresh })

  const outDir = args.value('out') ?? join('collector', 'out', d.now().toISOString().replace(/[:.]/g, '-'))
  const sink: Sink = d.makeSink
    ? d.makeSink(mode, siteUrl, tokens.sharepoint ?? '', outDir)
    : mode === 'execute'
      ? new GraphListSink({ token: tokens.sharepoint as string, siteUrl, fetchImpl: d.fetchImpl, refreshToken: tokens.refresh ? async () => (await (tokens.refresh as () => Promise<{ sharepoint?: string }>)()).sharepoint : undefined })
      : new JsonFileSink(outDir)

  if (!entities) {
    try {
      const reader = sink instanceof GraphListSink ? sink : tokens.sharepoint ? new GraphListSink({ token: tokens.sharepoint, siteUrl, fetchImpl: d.fetchImpl }) : undefined
      if (!reader) throw new Error(`no SharePoint token to read ${ENTITIES_LIST_TITLE} — pass --entities <file.json>`)
      entities = await reader.readEntities()
    } catch (e) {
      print(`Cannot read the entity table: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    }
    if (!applyEntities(entities, print)) return 1
  }
  const result = await collect(api, options)
  print('')
  printRows(result, print)
  if (Object.keys(result.unclassified).length) print(`  unclassified (mail domain is not a confirmed entity domain — usage skipped): ${formatCounts(result.unclassified)}`)
  if (Object.keys(result.unconfirmed).length) print(`  unconfirmed entity (domain not confirmed yet — usage skipped): ${formatCounts(result.unconfirmed)}`)
  const stepErrors = result.steps.filter((s) => s.error)

  print(`\nWriting to ${sink.describe()}`)
  if (mode === 'dry-run' && samples.size > 0) {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'raw-samples.json'), JSON.stringify(Object.fromEntries(samples), null, 1))
    print(`  raw response samples (first 2 per endpoint, arrays trimmed) → ${join(outDir, 'raw-samples.json')}`)
  }
  const warningsBefore = result.warnings.length
  const reports = await writeResult(sink, result)
  let failed = 0
  for (const r of reports) {
    failed += r.failed
    print(`  ${r.list.padEnd(22)} +${r.created} new, ${r.updated} updated, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} FAILED (${r.errors.join('; ')})` : ''}`)
    for (const note of r.notes ?? []) print(`    ! ${note}`)
  }
  for (const w of result.warnings.slice(warningsBefore)) print(`  ! ${w}`)
  if (stepErrors.length > 0) print(`\n${stepErrors.length} step(s) failed: ${stepErrors.map((s) => `${s.step} (${s.error})`).join('; ')}`)
  return stepErrors.length > 0 || failed > 0 ? 2 : 0
}

/** --entities 파일: 법인 표 JSON 배열 ({ code, name?, domains?, subscriptionIds? }) */
export function parseEntityFile(text: string): EntityConfig[] {
  const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { entities?: unknown }).entities) ? (raw as { entities: unknown[] }).entities : undefined
  if (!list) throw new Error('expected a JSON array of { "code", "name", "domains", "subscriptionIds" }')
  return list.map((e, i) => {
    if (!e || typeof e !== 'object' || typeof (e as { code?: unknown }).code !== 'string') throw new Error(`entry ${i + 1} has no "code"`)
    const o = e as Record<string, unknown>
    return { code: o.code as string, ...(typeof o.name === 'string' ? { name: o.name } : {}), domains: splitArg(o.domains), subscriptionIds: splitArg(o.subscriptionIds) }
  })
}

const splitArg = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [])

/** 법인 표를 적용하고 문제를 알린다. 올바른 법인이 하나도 없으면 false */
function applyEntities(entities: readonly EntityConfig[], print: (m: string) => void): boolean {
  const { invalid } = setEntities(entities)
  for (const p of invalid) print(`  ! Entity skipped: ${p}`)
  if (COUNTRY_CODES.length > 0) return true
  print(`No valid entity. Add your entities in the app's Setup tab (${ENTITIES_LIST_TITLE}) or pass --entities <file.json>.`)
  return false
}

/** 응답 표본은 모양만 보면 되므로 배열은 앞 2건만, 문자열은 200자까지 남긴다. */
export function trimSample(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return [...value.slice(0, 2).map((v) => trimSample(v, depth + 1)), ...(value.length > 2 ? [`… ${value.length - 2} more`] : [])]
  if (value && typeof value === 'object' && depth < 8) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimSample(v, depth + 1)]))
  if (typeof value === 'string' && value.length > 200) return `${value.slice(0, 200)}…`
  return value
}

/** 리스트별 행 수 (종류별: 사용자 · 사용자 없는 정책 · 법인 요약) */
function printRows(result: CollectResult, print: (m: string) => void) {
  for (const corp of COUNTRY_CODES) {
    const kinds = { user: 0, policy: 0, corp: 0 }
    for (const u of result.usage) if (u.corp === corp) kinds[parseRowKey(u.row.rowKey)?.kind ?? 'user']++
    if (kinds.user + kinds.policy + kinds.corp === 0) continue
    print(`  ${dataListTitle(corp).padEnd(22)} ${String(kinds.user + kinds.policy + kinds.corp).padStart(6)} rows  user=${kinds.user} policy=${kinds.policy} corp=${kinds.corp}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2))
}
