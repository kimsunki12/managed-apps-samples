export interface BarSegment {
  value: number
  color: string
  label?: string
}

/** 가로 누적 막대. marker(0~1)가 있으면 월 경과율 눈금을 그린다. title 은 막대 위에 마우스를 올리면 보이는 설명(스크린 리더에는 ariaLabel). */
export function ProgressBar(props: { segments: BarSegment[]; max?: number; marker?: number; tall?: boolean; ariaLabel?: string; title?: string }) {
  const max = props.max ?? props.segments.reduce((s, x) => s + x.value, 0)
  return (
    <div className={`bar ${props.tall ? 'tall' : ''}`} role="img" aria-label={props.ariaLabel} title={props.title}>
      {props.segments.map((s, i) => {
        const pct = max > 0 ? Math.max(0, Math.min(100, (s.value / max) * 100)) : 0
        return pct > 0 ? <div key={i} className="seg-fill" style={{ width: `${pct}%`, background: s.color }} title={s.label} /> : null
      })}
      {props.marker !== undefined && <div className="tick" style={{ left: `${Math.min(100, props.marker * 100)}%` }} title="Month elapsed" />}
    </div>
  )
}
