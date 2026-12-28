const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/**
 * 데이터가 없을 때(리스트가 비어 있음) 화면의 모든 계산 숫자를 "—" 로 보여 준다 — 0 이나 $0 이 실제 측정값처럼 읽히지 않게 한다.
 * 입력 칸(예산 · 할인율)은 이 형식 함수를 쓰지 않으므로 그대로 보인다.
 */
let blank = false
export function setBlankNumbers(on: boolean): void {
  blank = on
}

/**
 * 화면 통화 (USD 기본 · EUR). 저장 · 계산 값은 늘 USD 이고, 금액 형식 함수(fmtUsd · fmtRate · fmtUnitExact)만 표시할 때 환율을 곱한다.
 * EUR 는 환율(1 USD = rate EUR)이 있을 때만 켜진다 — 환율이 없으면 USD 로 보여 준다 (숫자를 지어내지 않는다).
 * App 이 그릴 때마다 setBlankNumbers 처럼 정해 준다.
 */
export type CurrencyCode = 'USD' | 'EUR'
export const CURRENCY_SYMBOL: Record<CurrencyCode, string> = { USD: '$', EUR: '€' }
export interface DisplayCurrency {
  code: CurrencyCode
  /** 1 USD 에 대한 표시 통화 금액 (USD = 1) */
  rate: number
}
const USD: DisplayCurrency = { code: 'USD', rate: 1 }
let currency: DisplayCurrency = USD

/** 환율이 쓸 수 있는 값인가 (0 보다 크고 유한) */
export const validFxRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0

/** 실제로 쓸 화면 통화: EUR 를 골랐어도 환율이 없으면 USD */
export function resolveCurrency(choice: CurrencyCode, eurPerUsd: number | undefined): DisplayCurrency {
  return choice === 'EUR' && validFxRate(eurPerUsd) ? { code: 'EUR', rate: eurPerUsd } : USD
}

export function setDisplayCurrency(next: DisplayCurrency): void {
  currency = next.code === 'EUR' && validFxRate(next.rate) ? next : USD
}
export const displayCurrency = (): DisplayCurrency => currency
export const currencyCode = (): CurrencyCode => currency.code
export const currencySymbol = (): string => CURRENCY_SYMBOL[currency.code]
/** USD → 표시 통화로 곱할 값. 금액 입력칸(NumberField scale)에도 쓴다 — 입력한 EUR 는 ÷ rate 로 USD 가 되어 저장된다 */
export const currencyRate = (): number => currency.rate

/** 사람 수 · 건수처럼 원래 정수인 값. 크레딧에는 fmtCredits 를 쓴다. */
export const fmtInt = (n: number) => (blank ? '—' : nf0.format(Math.round(n)))

/**
 * 크레딧은 화면에서 정수로 보여 준다(1,466.42 → 1,466) — 반올림은 표시할 때만 하고, 저장 · 합계 · 비용 계산은 소수 값 그대로다(합계는 원래 값을 더한 뒤 한 번만 반올림).
 * 0.5 미만의 0 아닌 값은 "<1" 로 보여 0 으로 사라지지 않게 한다. CSV 내보내기(chargebackCsv)는 이 함수 대신 Math.round 로 같은 정수 규칙을 쓴다.
 */
export function fmtCredits(n: number): string {
  if (blank) return '—'
  const abs = Math.abs(n)
  if (abs === 0) return '0'
  if (abs < 0.5) return '<1'
  return nf0.format(n)
}

/**
 * 한도(정책 한도 · 사용자별 한도)는 길어지지 않게 K · M 으로 줄여 보여 준다: 10,000 → 10K, 2,500 → 2.5K, 1,500,000 → 1.5M (소수는 최대 2자리, 끝 0 은 뗀다).
 * 1,000 미만은 그대로(fmtCredits). 정확한 값은 호출하는 쪽이 title 에 fmtCredits 로 함께 둔다. 한도 표시에만 쓰고 다른 숫자는 fmtCredits 를 쓴다.
 */
export function fmtLimit(n: number): string {
  if (blank) return '—'
  const abs = Math.abs(n)
  const trim = (v: number) => String(Number(v.toFixed(2)))
  if (abs >= 1e6) return `${trim(n / 1e6)}M`
  if (abs >= 1e3) {
    const k = Number((n / 1e3).toFixed(2))
    return Math.abs(k) >= 1000 ? `${trim(n / 1e6)}M` : `${k}K`
  }
  return fmtCredits(n)
}

/**
 * 금액은 정수로 보여 준다($1,235) — 반올림은 표시 직전에 한 번만 하고, 합계 · 계산은 소수 값 그대로다(합계는 원래 값을 더한 뒤 한 번만 반올림).
 * 0.5 미만의 0 아닌 금액은 fmtCredits 처럼 "<$1" 로 보여 0 으로 사라지지 않게 한다.
 * digits 는 1 보다 작은 값에만 준다 — 정수로 하면 $0 이 되어 의미가 없다. 크레딧당 단가는 fmtRate(소수점 2자리 올림)를 쓴다.
 * n 은 USD 다 — 화면 통화가 EUR 이면 환율을 곱해 € 로 보여 준다 (반올림은 환산한 뒤 한 번).
 */
export function fmtUsd(n: number, digits?: number): string {
  if (blank) return '—'
  const s = currencySymbol()
  const v = n * currency.rate
  const abs = Math.abs(v)
  if (abs === 0) return `${s}0`
  if (digits !== undefined) return `${v < 0 ? '−' : ''}${s}${abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
  if (abs < 0.5) return `<${s}1`
  return `${v < 0 ? '−' : ''}${s}${nf0.format(abs)}`
}

/** 퍼센트는 정수로 (83.3% → 83%). 반올림은 표시 직전에 한 번만 한다. */
export function fmtPct(ratio: number): string {
  if (blank || !Number.isFinite(ratio)) return '—'
  return `${(ratio * 100).toFixed(0)}%`
}

/** 증감도 정수 퍼센트 (+3%, −12%). 반올림하면 0 이 되는 증감은 부호 없이 "0%". */
export function fmtDelta(ratio: number | null): string {
  if (blank || ratio === null || !Number.isFinite(ratio)) return '—'
  const v = Math.round(Math.abs(ratio) * 100)
  return `${v === 0 ? '' : ratio > 0 ? '+' : '−'}${v}%`
}

/** 크레딧당 단가는 정수 표시 규칙의 예외 — 소수점 2자리로 올림해서 보여 준다($0.0094 → $0.01, $0.0101 → $0.02). 계산은 원래 값 그대로다. EUR 는 환산한 뒤 올림 */
export function fmtRate(n: number): string {
  const v = n * currency.rate
  return !blank && Number.isFinite(v) && v > 0 ? `${currencySymbol()}${(Math.ceil(v * 100 - 1e-9) / 100).toFixed(2)}` : '—'
}

/**
 * 비용 계산에 쓴 단가를 올림 없이 그대로 (최소 2자리 · 최대 4자리: $0.01 · $0.0094) — 단가 입력칸과 같은 표기.
 * Estimated cost 카드의 "크레딧 × 단가" 수식이 금액과 맞아 보이도록, 올림하는 fmtRate 대신 쓴다. EUR 는 환산한 값.
 */
export function fmtUnitExact(n: number): string {
  const v = n * currency.rate
  return !blank && Number.isFinite(v) && v > 0 ? `${currencySymbol()}${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : '—'
}

/** 환율 표기: "1 USD = 0.92 EUR" (최대 4자리) */
export function fmtFxRate(eurPerUsd: number): string {
  return `1 USD = ${eurPerUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} EUR`
}

export function safeDiv(a: number, b: number): number {
  return b > 0 ? a / b : 0
}

/** 이름 마스킹 (개인정보 표시 승인 전): "Anna Müller" → "A••• M•••••" */
export function maskName(name: string): string {
  return name
    .split(/\s+/)
    .map((p) => (p ? `${p[0]}${'•'.repeat(Math.min(5, Math.max(2, p.length - 1)))}` : p))
    .join(' ')
}

export function maskMail(mail: string): string {
  const [local, domain] = mail.split('@')
  if (!domain) return mail
  return `${local[0] ?? ''}•••••@${domain}`
}
