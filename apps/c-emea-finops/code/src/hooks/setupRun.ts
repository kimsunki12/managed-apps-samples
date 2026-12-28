// Setup 탭의 실행 상태를 컴포넌트 밖에 둔다 — 다른 탭에 갔다 와도(Setup 화면이 다시 그려져도) 실행 중인지 · 진행 상황을 잃지 않고,
// 같은 앱(브라우저 탭) 안에서 Setup 이 동시에 두 번 돌지 않게 한다. 다른 브라우저 탭 · 다른 사용자 사이의 잠금은 없다(화면 안내만).
import { useSyncExternalStore } from 'react'
import type { FoundSite, SetupEvent, SetupSummary } from '../data/sharepoint/setup.ts'

export type SetupMode = 'run' | 'check' | 'find'

export interface SetupRunState {
  busy: SetupMode | null
  events: SetupEvent[]
  summary: SetupSummary | null
  found: FoundSite[] | null
  error: string | null
}

let state: SetupRunState = { busy: null, events: [], summary: null, found: null, error: null }
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function updateSetupRun(patch: (s: SetupRunState) => Partial<SetupRunState>) {
  state = { ...state, ...patch(state) }
  for (const l of listeners) l()
}

/** 이미 실행 중이면 false — 두 번째 실행을 시작하지 않는다 */
export function beginSetupRun(mode: SetupMode): boolean {
  if (state.busy !== null) return false
  updateSetupRun(() => ({ busy: mode }))
  return true
}

export function endSetupRun() {
  updateSetupRun(() => ({ busy: null }))
}

export function useSetupRun(): SetupRunState {
  return useSyncExternalStore(subscribe, () => state)
}
