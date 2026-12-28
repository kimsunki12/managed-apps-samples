import { useEffect, useRef, useState } from 'react'

export interface AsyncState<T> {
  data: T | undefined
  error: string | undefined
  /** 새 조건으로 다시 불러오는 중 (이전 data 는 유지) */
  loading: boolean
  reload: () => void
}

/** key 가 바뀔 때마다 factory 를 다시 실행한다. 로딩 중에도 이전 data 를 남겨 화면이 깜빡이지 않게 한다. */
export function useAsync<T>(factory: () => Promise<T>, key: string): AsyncState<T> {
  const [nonce, setNonce] = useState(0)
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key: '' })
  const factoryRef = useRef(factory)
  const fullKey = `${key}#${nonce}`

  useEffect(() => {
    factoryRef.current = factory
  })

  useEffect(() => {
    let cancelled = false
    factoryRef.current().then(
      (data) => {
        if (!cancelled) setState({ key: fullKey, data })
      },
      (e: unknown) => {
        if (!cancelled) setState((s) => ({ key: fullKey, data: s.data, error: e instanceof Error ? e.message : String(e) }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [fullKey])

  return {
    data: state.data,
    error: state.key === fullKey ? state.error : undefined,
    loading: state.key !== fullKey,
    reload: () => setNonce((n) => n + 1),
  }
}
