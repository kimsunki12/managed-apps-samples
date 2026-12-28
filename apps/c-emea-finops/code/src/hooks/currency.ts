import { useSyncExternalStore } from 'react'
import type { CurrencyCode } from '../domain/format.ts'

// 사용자가 고른 화면 통화 (USD · EUR) — 이 브라우저에 기억한다 (localStorage). 실제로 쓰는 통화는 App 이 환율과 합쳐 정한다 (resolveCurrency).
const STORAGE_KEY = 'finops.currency'

function read(): CurrencyCode {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === 'EUR' ? 'EUR' : 'USD'
  } catch {
    return 'USD'
  }
}

let choice: CurrencyCode = read()
const listeners = new Set<() => void>()

export const getCurrencyChoice = (): CurrencyCode => choice

export function setCurrencyChoice(next: CurrencyCode): void {
  if (next === choice) return
  choice = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // 저장이 막힌 브라우저여도 이번 화면에서는 바뀐 통화로 보여 준다
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCurrencyChoice(): CurrencyCode {
  return useSyncExternalStore(subscribe, getCurrencyChoice, getCurrencyChoice)
}
