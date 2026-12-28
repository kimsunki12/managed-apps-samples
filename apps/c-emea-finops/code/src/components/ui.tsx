import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { SHOW_BLOCK_NUMBERS } from '../config/apiMap.ts'

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'dark' | 'neutral'

export function Panel(props: {
  title: ReactNode
  sub?: ReactNode
  block?: number
  right?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`panel ${props.className ?? ''}`}>
      <div className="panel-head">
        <div>
          <h2 className="panel-title">
            {SHOW_BLOCK_NUMBERS && props.block !== undefined && <span className="block-no" title={`Block ${props.block} in Data sources`}>{props.block}</span>}
            {props.title}
          </h2>
          {props.sub && <p className="panel-sub">{props.sub}</p>}
        </div>
        {props.right}
      </div>
      {props.children}
    </section>
  )
}

export function KpiCard(props: { label: ReactNode; color?: string; children: ReactNode; block?: number; title?: string }) {
  return (
    <div className="kpi accent-top" title={props.title} style={props.color ? ({ '--kpi-color': props.color } as CSSProperties) : undefined}>
      <div className="kpi-label">
        {SHOW_BLOCK_NUMBERS && props.block !== undefined && <span className="block-no">{props.block}</span>}
        {props.label}
      </div>
      {props.children}
    </div>
  )
}

export function Segmented<T extends string>(props: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  ariaLabel?: string
}) {
  return (
    <div className="seg" role="group" aria-label={props.ariaLabel}>
      {props.options.map((o) => (
        <button key={o.value} type="button" className={o.value === props.value ? 'active' : ''} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function SelectField<T extends string>(props: {
  label: string
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
  disabled?: boolean
  title?: string
}) {
  return (
    <label className="field" title={props.title}>
      <span>{props.label}</span>
      <select className="select" value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Badge(props: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge ${props.tone && props.tone !== 'neutral' ? props.tone : ''}`} title={props.title}>
      {props.children}
    </span>
  )
}

/** 증감 배지 — 비용 · 사용량은 늘면 주의(주황), 줄면 초록 */
export function Delta(props: { value: number | null; text: string; suffix?: string }) {
  if (props.value === null) return <span className="delta">No data last month</span>
  // 표시가 정수 퍼센트라, 반올림하면 0% 가 되는 증감(±0.5% 미만)은 화살표 없이 ■
  const cls = props.value >= 0.005 ? 'up' : props.value <= -0.005 ? 'down' : ''
  const arrow = props.value >= 0.005 ? '▲' : props.value <= -0.005 ? '▼' : '■'
  return (
    <span className={`delta ${cls}`}>
      {arrow} {props.text}
      {props.suffix ? <span className="muted" style={{ fontWeight: 500 }}> {props.suffix}</span> : null}
    </span>
  )
}

export function Notice(props: { kind?: 'info' | 'warn' | 'bad'; children: ReactNode }) {
  return (
    <div className={`notice ${props.kind === 'info' || !props.kind ? '' : props.kind}`}>
      <div className="notice-body">{props.children}</div>
    </div>
  )
}

export function Dot(props: { color: string }) {
  return <span className="dot" style={{ background: props.color }} />
}

export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="switch" style={props.disabled ? { opacity: 0.6, cursor: 'not-allowed' } : undefined}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="track" />
      {props.label}
    </label>
  )
}

export function LoadingState(props: { text?: string }) {
  return (
    <div className="loading-state" role="status">
      <div className="spinner" />
      <span>{props.text ?? 'Loading from the cost APIs…'}</span>
    </div>
  )
}

export function EmptyState(props: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <b>{props.title}</b>
      {props.children}
    </div>
  )
}

/**
 * Enter / blur 로 확정하는 글자 입력 (법인 이름처럼 고객이 정하는 텍스트). Esc 는 되돌리기.
 * onCommit 이 false 를 돌려주면(규칙 위반 · 저장 실패) 입력칸을 저장된 값으로 되돌린다. 저장되어 value 가 바뀌면 칸이 새로 그려진다.
 * 입력은 React 가 글자 그대로(HTML 로 해석하지 않고) 그린다.
 */
export function TextField(props: {
  value: string
  onCommit: (text: string) => boolean | Promise<boolean>
  maxLength?: number
  className?: string
  ariaLabel: string
  title?: string
  disabled?: boolean
  placeholder?: string
}) {
  const latest = useRef(props.value)
  useEffect(() => {
    latest.current = props.value
  }, [props.value])
  const commit = async (el: HTMLInputElement) => {
    if (el.value === props.value) return
    await props.onCommit(el.value)
    // 저장되면 value 가 바뀌어 칸이 새로 그려진다. 저장하지 않았거나(규칙 위반 · 실패 · 바뀐 게 없음) 같은 값이면 저장된 값으로 되돌린다.
    el.value = latest.current
  }
  return (
    <input
      key={props.value}
      className={props.className ?? 'input small'}
      aria-label={props.ariaLabel}
      title={props.title}
      disabled={props.disabled}
      defaultValue={props.value}
      maxLength={props.maxLength}
      placeholder={props.placeholder}
      spellCheck={false}
      onBlur={(e) => void commit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          e.currentTarget.value = props.value
          e.currentTarget.blur()
        }
      }}
    />
  )
}

/**
 * Enter / blur 로 확정하는 숫자 입력 (고객 입력값 편집용). empty = 아직 입력되지 않은 값 — 칸을 비워 두고, 0 을 넣어도 저장한다.
 * 값은 정수로 보여 준다(반올림은 표시만 — 칸을 고치지 않고 나가면 저장값은 그대로). decimals 를 주면 소수 2 ~ decimals 자리까지 보여 준다(단가 입력).
 */
export function NumberField(props: {
  value: number
  onCommit: (v: number) => void
  /** 입력을 받아들이지 못했을 때(숫자가 아님 · max 초과) 불린다 — 이때 칸은 저장된 값으로 되돌아가고 onCommit 은 불리지 않는다 */
  onReject?: (reason: 'invalid' | 'max') => void
  min?: number
  max?: number
  className?: string
  ariaLabel: string
  title?: string
  disabled?: boolean
  scale?: number
  empty?: boolean
  placeholder?: string
  decimals?: number
  prefix?: string
}) {
  const scale = props.scale ?? 1
  const decimals = props.decimals ?? 0
  const number =
    decimals > 0
      ? (props.value * scale).toLocaleString('en-US', { minimumFractionDigits: Math.min(2, decimals), maximumFractionDigits: decimals })
      : Math.round(props.value * scale).toLocaleString('en-US')
  const shown = props.empty ? '' : `${props.prefix ?? ''}${number}`
  const commit = (el: HTMLInputElement) => {
    if (el.value === shown) return
    const text = el.value.replace(/[,\s%$€]/g, '')
    const parsed = Number(text)
    if (!text || !Number.isFinite(parsed)) {
      el.value = shown
      props.onReject?.('invalid')
      return
    }
    // 상한(max)을 넘긴 값은 상한으로 몰래 바꿔 저장하지 않는다 — 입력한 값 그대로 저장되지 않으니 거부하고 이유를 알린다 (통화 환산의 부동소수 오차는 넘긴 것으로 보지 않는다)
    if (props.max !== undefined && parsed / scale > props.max * (1 + 1e-9)) {
      el.value = shown
      props.onReject?.('max')
      return
    }
    const clamped = Math.min(props.max ?? Infinity, Math.max(props.min ?? 0, parsed / scale))
    if (props.empty || clamped !== props.value) props.onCommit(clamped)
    else el.value = shown
  }
  return (
    <input
      // 통화를 바꾸면(scale · prefix) 칸을 새로 그려 환산한 값을 보여 준다
      key={`${props.empty ? 'empty' : 'set'}-${props.value}-${scale}-${props.prefix ?? ''}`}
      className={props.className ?? 'input small'}
      inputMode="decimal"
      aria-label={props.ariaLabel}
      title={props.title}
      disabled={props.disabled}
      defaultValue={shown}
      placeholder={props.placeholder}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
