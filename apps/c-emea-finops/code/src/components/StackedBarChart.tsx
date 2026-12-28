import { useEffect, useRef, useState } from 'react'

export interface ChartSegment {
  key: string
  label: string
  color: string
  value: number
}

export interface ChartBar {
  label: string
  partial?: boolean
  /** 툴팁 제목 아래의 작은 설명 (예: 주별 분해가 추정임) */
  note?: string
  segments: ChartSegment[]
  line?: number
}

/** 처음(측정 전) 폭. 측정한 뒤에는 칸 폭 그대로 그려서 칸이 넓어져도 글자 · 높이가 같이 커지지 않는다 */
const DEFAULT_W = 760
const H = 320
const M = { left: 76, right: 14, top: 14, bottom: 34 }

function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(v)))
  const f = v / exp
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10
  return nice * exp
}

/** 의존성 없는 SVG 누적 막대 차트 (+ 예산 점선, 호버 툴팁). 축 눈금 · 툴팁 값 모두 format (정수) */
export function StackedBarChart(props: { bars: ChartBar[]; format: (n: number) => string; lineLabel?: string; ariaLabel?: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const [W, setW] = useState(DEFAULT_W)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () => setW(Math.max(320, Math.round(el.clientWidth)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const totals = props.bars.map((b) => b.segments.reduce((s, x) => s + x.value, 0))
  const empty = totals.every((t) => t <= 0)
  const lines = props.bars.map((b) => b.line ?? 0)
  // 눈금 5개가 모두 정수가 되도록 4 의 배수로 올린다 (눈금 값은 소수 없이 그대로 쓴다)
  const max = Math.ceil(niceMax(Math.max(...totals, ...lines, 1) * 1.05) / 4) * 4
  const plotW = W - M.left - M.right
  const plotH = H - M.top - M.bottom
  const band = plotW / Math.max(1, props.bars.length)
  const barW = Math.min(64, band * 0.58)
  const y = (v: number) => M.top + plotH - (v / max) * plotH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max)
  const hasLine = lines.some((l) => l > 0)
  const linePoints = props.bars.map((_, i) => `${M.left + band * i + band / 2},${y(lines[i])}`).join(' ')
  const hovered = hover !== null ? props.bars[hover] : null

  return (
    <div className="chart-wrap" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.ariaLabel ?? 'Credit usage'}>
        {empty && (
          <text x={W / 2} y={H / 2} textAnchor="middle" fontSize="14" style={{ fill: '#66728f' }}>
            No data yet — waiting for collection
          </text>
        )}
        {!empty &&
          ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} style={{ stroke: t === 0 ? '#aab5cc' : '#e5eaf3' }} />
              <text x={M.left - 8} y={y(t) + 4} textAnchor="end" fontSize="11" style={{ fill: '#66728f' }}>
                {props.format(t)}
              </text>
            </g>
          ))}
        {props.bars.map((b, i) => {
          const x = M.left + band * i + (band - barW) / 2
          let acc = 0
          return (
            <g key={b.label + i} opacity={hover === null || hover === i ? 1 : 0.55}>
              {b.segments.map((s, si) => {
                if (s.value <= 0) return null
                const y0 = y(acc)
                acc += s.value
                const y1 = y(acc)
                const top = si === b.segments.length - 1 || b.segments.slice(si + 1).every((n) => n.value <= 0)
                return (
                  <rect key={s.key} x={x} y={y1} width={barW} height={Math.max(0, y0 - y1)} rx={top ? 4 : 0} style={{ fill: s.color }} />
                )
              })}
              <text x={x + barW / 2} y={H - 12} textAnchor="middle" fontSize="12" style={{ fill: '#2c3a5c', fontWeight: 600 }}>
                {b.label}
                {b.partial ? '*' : ''}
              </text>
              <rect
                x={M.left + band * i}
                y={M.top}
                width={band}
                height={plotH + M.bottom}
                style={{ fill: 'transparent', cursor: 'default' }}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          )
        })}
        {hasLine && <polyline points={linePoints} fill="none" strokeWidth="2" strokeDasharray="6 5" style={{ stroke: '#0e1a3a' }} />}
      </svg>
      {hovered && hover !== null && (
        <div className="chart-tip" style={{ left: `${((M.left + band * hover + band / 2) / W) * 100}%` }}>
          <b>
            {hovered.label}
            {hovered.partial ? ' (month to date)' : ''}
          </b>
          {hovered.note && <div className="muted">{hovered.note}</div>}
          {[...hovered.segments].reverse().map((s) => (
            <div className="row" key={s.key}>
              <span>
                <span className="dot" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="num">{props.format(s.value)}</span>
            </div>
          ))}
          <hr />
          <div className="row">
            <span>Total</span>
            <span className="num">{props.format(totals[hover])}</span>
          </div>
          {hasLine && (
            <div className="row">
              <span>{props.lineLabel ?? 'Budget'}</span>
              <span className="num">{props.format(lines[hover])}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
