// 크기 · 시간 측정 — npm run bench:office-scripts [-- --users 1000,5000]   (네트워크 없음, 합성 데이터)
// 묶은 파일(office-scripts/*.ts)을 그대로 실행하고, 워크플로(HTTP 노드 · SharePoint 쓰기)는 harness.ts 가 흉내 낸다.
// 워크플로 「스크립트 실행」 한도: 응답 5MB · 120초 · 매개변수 약 28.6MB  →  스크립트 실행 한 번마다 잰다 (needs 반복의 실행마다 입력이 커진다: 받은 응답을 모두 다시 넘긴다).
// 시간은 Node 기준이라 Excel 에서는 더 걸린다 (하한으로만 본다).
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { collect } from '../collect.ts'
import { FIXTURE_COUNTRIES, FIXTURE_TABLES, createFixtureApi, groupId, type FixtureCountry } from '../fixtures.ts'
import { MemorySink, writeResult } from '../sink.ts'
import type { CollectorApi, GraphUser } from '../types.ts'
import { SCRIPTS, loadScript, outFile } from './build.ts'
import { memorySite, runWithNeeds, type ScriptRun, type WorkflowOptions } from './harness.ts'
import type { CollectorOutput } from './script.ts'

export const LIMITS = { outputBytes: 5 * 1024 * 1024, seconds: 120, inputBytes: 30_000_000, callsPerDay: 1600, iterations: 60 }

const userGuid = (i: number) => `00000007-0000-4000-8000-${String(i).padStart(12, '0')}`
const otherGuid = (i: number) => `00000009-0000-4000-8000-${String(i).padStart(12, '0')}`

/**
 * 픽스처 테넌트 + Copilot 사용자 N명 (5개 법인에 돌아가며, 또는 모두 한 법인 · 각 법인 그룹 정책의 구성원 · 매일 사용)
 * + Copilot 을 쓰지 않는 테넌트 사용자 others 명 (법인 도메인에 돌아가며 · 그룹 없음 · 사용량 없음)
 */
export function syntheticApi(n: number, today: string, only?: FixtureCountry, others = 0): CollectorApi {
  const base = createFixtureApi(today)
  const users: GraphUser[] = []
  const members = new Map<string, GraphUser[]>()
  for (let i = 0; i < n; i++) {
    const c = only ?? FIXTURE_COUNTRIES[i % FIXTURE_COUNTRIES.length]
    const id = userGuid(i + 1)
    const user: GraphUser = { id, displayName: `Synthetic User ${i + 1}`, mail: `user${i + 1}@${c.domain}`, userPrincipalName: `user${i + 1}@${c.domain}` }
    users.push(user)
    const g = groupId(c)
    members.set(g, [...(members.get(g) ?? []), { id, mail: user.mail, userPrincipalName: user.userPrincipalName }])
  }
  const copilot = users.slice()
  for (let i = 0; i < others; i++) {
    const c = FIXTURE_COUNTRIES[i % FIXTURE_COUNTRIES.length]
    users.push({ id: otherGuid(i + 1), displayName: `Tenant Person ${i + 1}`, mail: `person${i + 1}@${c.domain}`, userPrincipalName: `person${i + 1}@${c.domain}` })
  }
  return {
    ...base,
    users: async () => users,
    userUsage: async (day) => {
      if ((await base.userUsage(day)).length === 0) return []
      return copilot.map((u, i) => ({ userId: u.id, consumedQuantity: 100 + ((i * 7 + Number(day.slice(8))) % 97), unit: 'copilotCredit', sessionCount: 1 + (i % 9) }))
    },
    groupMembers: async (g) => members.get(g) ?? base.groupMembers(g),
  }
}

interface Call {
  inputBytes: number
  outputBytes: number
  ms: number
}

/** 스크립트 실행 한 번마다 입력 · 출력 크기와 시간을 기록한다 */
function timed(run: ScriptRun, calls: Call[]): ScriptRun {
  return async (input) => {
    const t = performance.now()
    const out = await run(input)
    calls.push({ inputBytes: Buffer.byteLength(input), outputBytes: Buffer.byteLength(out), ms: performance.now() - t })
    return out
  }
}

export interface Stat {
  /** 스크립트 실행 횟수 (읽기 · 쓰기 · 마지막 실행) */
  runs: number
  readRuns: number
  writeRuns: number
  /** 쓰기 요청이 크기 상한(maxWriteBytes)을 넘어 다음 실행으로 미룬 실행 수 */
  deferredRuns: number
  /** 워크플로가 보낸 HTTP 호출 (needs 수 — 페이지 넘김은 빼고) · 그중 $batch */
  calls: number
  batches: number
  /** 한 번 실행의 최대 입력 · 출력 (바이트) · 최대 · 합계 시간 (ms) */
  maxInput: number
  maxOutput: number
  maxMs: number
  totalMs: number
}

export interface Row {
  users: number
  scenario: string
  /** 법인 리스트 쓰기 수 · FinOps_AllOrg 쓰기 수 */
  writes: number
  orgWrites: number
  stat: Stat
}

export interface Day {
  scenario: string
  users: number
  today: string
  /** 모든 사용자가 이 법인 */
  only?: FixtureCountry
  /** 한 실행의 쓰기 요청 크기 상한 (기본: 스크립트 기본값) */
  maxWriteBytes?: number
  /** Copilot 을 쓰지 않는 테넌트 사용자 수 (기본 0) */
  others?: number
  /** 스크립트 입력 directory (기본 all) */
  directory?: 'all' | 'needed'
  /** 워크플로가 쓰기 $batch 응답을 줄여 넘긴다 (「응답 줄이기」 노드) */
  trim?: boolean
}

/** 하루치 워크플로: 스크립트를 needs 가 없어질 때까지 (읽기 → 법인 리스트 $batch → FinOps_AllOrg $batch) */
export async function runDay(script: ScriptRun, d: Day, sink: MemorySink): Promise<Row> {
  const o: WorkflowOptions = { api: syntheticApi(d.users, d.today, d.only, d.others), sink, pageSize: 999, trimWrites: d.trim }
  const input = {
    today: d.today,
    days: 2,
    months: 2,
    azure: true,
    tables: FIXTURE_TABLES,
    site: memorySite(sink),
    ...(d.maxWriteBytes ? { maxWriteBytes: d.maxWriteBytes } : {}),
    ...(d.directory ? { directory: d.directory } : {}),
  }
  const calls: Call[] = []
  const r = await runWithNeeds(timed(script, calls), input, o, {}, 500)
  if (r.output.status !== 'done') throw new Error(r.outputText.slice(0, 500))
  const out = r.output as unknown as CollectorOutput
  const stat: Stat = {
    runs: calls.length,
    readRuns: r.trace.filter((t) => t.stage === 'read').length,
    writeRuns: r.trace.filter((t) => t.stage === 'write').length,
    deferredRuns: r.trace.filter((t) => t.deferred > 0).length,
    calls: r.asked.length,
    batches: r.asked.filter((n) => n.call === 'batch').length,
    maxInput: Math.max(...calls.map((c) => c.inputBytes)),
    maxOutput: Math.max(...calls.map((c) => c.outputBytes)),
    maxMs: Math.max(...calls.map((c) => c.ms)),
    totalMs: calls.reduce((s, c) => s + c.ms, 0),
  }
  return { users: d.users, scenario: d.scenario, writes: out.checks.posts + out.checks.patches, orgWrites: out.checks.orgChecks.posts + out.checks.orgChecks.patches, stat }
}

/** 기존 수집기로 리스트를 채운다: 10-01 ~ 11-28 (10월 한 달 · 11월 28일치 DailyCredits) — 월말 측정의 시작 상태 */
async function seedMonthEnd(n: number, only?: FixtureCountry, others = 0): Promise<MemorySink> {
  const sink = new MemorySink()
  const today = '2026-11-29'
  await writeResult(sink, await collect(syntheticApi(n, today, only, others), { today, days: 59, months: 2, ...FIXTURE_TABLES }))
  return sink
}

/** 측정 조건 (모든 날에 같게) */
export interface BenchOptions {
  others?: number
  directory?: 'all' | 'needed'
  trim?: boolean
  /** 월말만 잰다 (입력이 가장 큰 날 — 큰 N 을 빨리 잴 때) */
  monthEndOnly?: boolean
}

/**
 * 측정 (사용자 N명마다)
 * - first run: 빈 리스트 → 모두 새 행, 두 달에 걸친 윈도 (10-31 · 11-01)
 * - next day: 모든 행이 있고 하루 값이 바뀜 (11-01 · 11-02)
 * - month end: 10월 한 달 · 11월 28일치가 있는 리스트에 11-28 · 11-29 → 입력(기존 행)과 PATCH(DailyCredits JSON)가 가장 크다
 * - 마지막 N 은 모든 사용자가 한 법인(ENT05)인 최악의 경우도 잰다 (한 리스트에 쓰기가 몰린다)
 */
export async function bench(sizes: readonly number[], script: ScriptRun, b: BenchOptions = {}): Promise<Row[]> {
  const rows: Row[] = []
  const same = { others: b.others, directory: b.directory, trim: b.trim }
  for (const n of sizes) {
    if (!b.monthEndOnly) {
      const sink = new MemorySink()
      rows.push(await runDay(script, { scenario: 'first run', users: n, today: '2026-11-02', ...same }, sink))
      rows.push(await runDay(script, { scenario: 'next day', users: n, today: '2026-11-03', ...same }, sink))
    }
    rows.push(await runDay(script, { scenario: 'month end', users: n, today: '2026-11-30', ...same }, await seedMonthEnd(n, undefined, b.others)))
  }
  if (b.monthEndOnly) return rows
  const n = sizes[sizes.length - 1]
  const ent05 = FIXTURE_COUNTRIES.find((c) => c.code === 'ENT05')
  rows.push(await runDay(script, { scenario: 'first run, every user in ENT05', users: n, today: '2026-11-02', only: ent05, ...same }, new MemorySink()))
  rows.push(await runDay(script, { scenario: 'month end, every user in ENT05', users: n, today: '2026-11-30', only: ent05, ...same }, await seedMonthEnd(n, ent05, b.others)))
  return rows
}

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(2)}`
const sec = (ms: number) => `${(ms / 1000).toFixed(2)}`
const out = (b: number) => (b > LIMITS.outputBytes ? `**${mb(b)} ⚠**` : mb(b))
const input = (b: number) => (b > LIMITS.inputBytes ? `**${mb(b)} ⚠**` : mb(b))
const runs = (s: Stat) => `${s.runs > LIMITS.iterations ? `**${s.runs} ⚠**` : s.runs} (${s.readRuns} · ${s.writeRuns})`

export function table(rows: readonly Row[]): string {
  const lines = [
    '| users | scenario | writes (corp · AllOrg) | runs (read · write) | runs deferred | HTTP calls ($batch) | max input MB | max output MB | max s / run | total s |',
    '|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ]
  for (const r of rows) {
    const s = r.stat
    lines.push(
      `| ${r.users} | ${r.scenario} | ${r.writes} · ${r.orgWrites} | ${runs(s)} | ${s.deferredRuns} | ${s.calls} (${s.batches}) | ${input(s.maxInput)} | ${out(s.maxOutput)} | ${sec(s.maxMs)} | ${sec(s.totalMs)} |`,
    )
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name)
    return i > 0 ? process.argv[i + 1] : undefined
  }
  const sizes = (arg('--users') ?? '1000,5000').split(',').map(Number)
  const options: BenchOptions = {
    others: Number(arg('--others') ?? 0),
    directory: arg('--directory') === 'needed' ? 'needed' : 'all',
    trim: process.argv.includes('--trim'),
    monthEndOnly: process.argv.includes('--month-end'),
  }
  const workbook = {}
  const bundle = loadScript(readFileSync(outFile(SCRIPTS[0]), 'utf8'))
  const rows = await bench(sizes, (input) => bundle.main(workbook, input), options)
  console.log(`directory ${options.directory} · ${options.trim ? 'write responses trimmed by the workflow' : 'full write responses'} · ${options.others} tenant user(s) without Copilot\n`)
  console.log(table(rows))
  console.log(
    `\nlimits per "Run script" call: output ${mb(LIMITS.outputBytes)} MB · ${LIMITS.seconds} s · input ≈ ${mb(LIMITS.inputBytes)} MB · ${LIMITS.callsPerDay} calls per user per day · workflow loop ${LIMITS.iterations} runs  (Node timings — Excel is slower)`,
  )
}
