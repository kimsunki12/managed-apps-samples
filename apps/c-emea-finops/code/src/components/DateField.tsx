import { useEffect, useRef, useState } from 'react'
import { calendarTitle, calendarWeeks, isIsoDate, todayPick, WEEKDAY_LABELS } from '../domain/calendar.ts'
import { addMonths, dayLabel, getClock, monthOf } from '../domain/dates.ts'
import { IconCalendar } from './icons.tsx'

/**
 * 날짜 입력 + 영어 달력 팝오버. 브라우저 기본 date 입력은 달력 언어와 "오늘 · 지우기" 가 브라우저 언어(예: 한국어)를 따라가서 영어로 고정할 수 없다.
 * 직접 입력은 YYYY-MM-DD (Enter 나 칸 밖 클릭으로 반영, 틀리면 이전 값으로 돌아간다), 달력에서는 min ~ max 안의 날만 고를 수 있다.
 */
export function DateField(props: { value: string; min: string; max: string; ariaLabel: string; onChange: (value: string) => void }) {
  const { value, min, max } = props
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(monthOf(value))
  const [draft, setDraft] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const today = getClock().today

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const commitDraft = () => {
    if (draft !== null && isIsoDate(draft.trim())) props.onChange(draft.trim())
    setDraft(null)
  }
  const choose = (day: string) => {
    props.onChange(day)
    setOpen(false)
  }
  const toggle = () => {
    if (!open) setView(monthOf(value))
    setOpen(!open)
  }
  const goToday = () => {
    const day = todayPick(today, min, max)
    setView(monthOf(day))
    choose(day)
  }

  return (
    <div
      className="date-field"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <input
        type="text"
        inputMode="numeric"
        className="input"
        value={draft ?? value}
        placeholder="YYYY-MM-DD"
        aria-label={props.ariaLabel}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitDraft()
        }}
      />
      <button type="button" className="date-btn" aria-label={`${props.ariaLabel}: open calendar`} aria-expanded={open} onClick={toggle}>
        <IconCalendar size={16} />
      </button>
      {open && (
        <div className="cal-pop" role="dialog" aria-label={`${props.ariaLabel} calendar`}>
          <div className="cal-head">
            <button type="button" className="cal-nav" aria-label="Previous month" disabled={view <= monthOf(min)} onClick={() => setView(addMonths(view, -1))}>
              ‹
            </button>
            <b className="cal-title">{calendarTitle(view)}</b>
            <button type="button" className="cal-nav" aria-label="Next month" disabled={view >= monthOf(max)} onClick={() => setView(addMonths(view, 1))}>
              ›
            </button>
          </div>
          <div className="cal-grid" role="grid">
            {WEEKDAY_LABELS.map((w) => (
              <span key={w} className="cal-dow" role="columnheader">
                {w}
              </span>
            ))}
            {calendarWeeks(view)
              .flat()
              .map((day, i) =>
                day === null ? (
                  <span key={`blank-${i}`} />
                ) : (
                  <button
                    key={day}
                    type="button"
                    className={`cal-day${day === value ? ' selected' : ''}${day === today ? ' today' : ''}`}
                    disabled={day < min || day > max}
                    aria-label={dayLabel(day)}
                    aria-pressed={day === value}
                    onClick={() => choose(day)}
                  >
                    {Number(day.slice(8, 10))}
                  </button>
                ),
              )}
          </div>
          <div className="cal-foot">
            <button type="button" className="btn ghost small" onClick={goToday} title={`Goes to today’s month and picks the latest day with data (${dayLabel(max)})`}>
              Today
            </button>
            <small className="muted">Data through {dayLabel(max)}</small>
          </div>
        </div>
      )}
    </div>
  )
}
