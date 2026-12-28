import { useEffect, useState } from 'react'

export interface Flash {
  text: string
  tone: 'good' | 'warn' | 'bad'
}

/** 입력칸 옆에 잠깐 보여 주는 결과 문구 (저장됨 · 거부 이유). 몇 초 뒤 저절로 사라진다. */
export function useFlash(ms = 4000): readonly [Flash | null, (flash: Flash | null) => void] {
  const [flash, setFlash] = useState<Flash | null>(null)
  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(null), ms)
    return () => clearTimeout(timer)
  }, [flash, ms])
  return [flash, setFlash] as const
}
