import { createContext, useContext } from 'react'
import type { ViewerScope } from '../config/viewers.ts'

export const ViewerContext = createContext<ViewerScope | null>(null)

export function useViewer(): ViewerScope {
  const v = useContext(ViewerContext)
  if (!v) throw new Error('useViewer must be used inside the viewer provider')
  return v
}

/** 헤더의 Refresh 를 누르면 올라가는 값 — 각 탭은 이 값을 데이터 키에 넣어 다시 읽는다. */
export const RefreshContext = createContext(0)

export function useRefreshKey(): number {
  return useContext(RefreshContext)
}

/** 비어 있는 입력값(예산 · 할인율) 입력 창을 연다 — App 이 제공 */
export const InputsPromptContext = createContext<() => void>(() => {})

export function useOpenInputsPrompt(): () => void {
  return useContext(InputsPromptContext)
}
