import { useState, type ReactNode } from 'react'

export interface Column<T> {
  key: string
  header: ReactNode
  align?: 'l' | 'r' | 'c'
  sort?: (row: T) => number | string
  render: (row: T) => ReactNode
  title?: string
}

export function DataTable<T>(props: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  defaultSort?: { key: string; dir: 'asc' | 'desc' }
  pageSize?: number
  footer?: ReactNode
  empty?: string
  rowClass?: (row: T) => string | undefined
  minWidth?: number
  noScrollLimit?: boolean
}) {
  const [sort, setSort] = useState(props.defaultSort)
  const [page, setPage] = useState(0)

  let rows = props.rows
  const col = props.columns.find((c) => c.key === sort?.key)
  if (col?.sort && sort) {
    const get = col.sort
    const dir = sort.dir === 'asc' ? 1 : -1
    rows = [...rows].sort((a, b) => {
      const x = get(a)
      const y = get(b)
      return (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y)) * dir
    })
  }

  const pageSize = props.pageSize ?? 0
  const pageCount = pageSize > 0 ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1
  const current = Math.min(page, pageCount - 1)
  const visible = pageSize > 0 ? rows.slice(current * pageSize, (current + 1) * pageSize) : rows

  const toggle = (key: string) =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }))

  const cellClass = (a?: 'l' | 'r' | 'c') => (a === 'r' ? 'r' : a === 'c' ? 'c' : undefined)

  return (
    <>
      <div className={`table-wrap ${props.noScrollLimit ? 'tall' : ''}`}>
        <table className="table" style={props.minWidth ? { minWidth: props.minWidth } : undefined}>
          <thead>
            <tr>
              {props.columns.map((c) => (
                <th
                  key={c.key}
                  className={`${cellClass(c.align) ?? ''} ${c.sort ? 'sortable' : ''}`}
                  title={c.title}
                  onClick={c.sort ? () => toggle(c.key) : undefined}
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {c.header}
                  {sort?.key === c.key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={props.columns.length} className="c muted" style={{ padding: 28 }}>
                  {props.empty ?? 'No rows'}
                </td>
              </tr>
            )}
            {visible.map((row) => (
              <tr key={props.rowKey(row)} className={props.rowClass?.(row)}>
                {props.columns.map((c) => (
                  <td key={c.key} className={cellClass(c.align)}>
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {props.footer && <tfoot>{props.footer}</tfoot>}
        </table>
      </div>
      {pageSize > 0 && rows.length > pageSize && (
        <div className="pager">
          <span>
            {current * pageSize + 1}–{Math.min(rows.length, (current + 1) * pageSize)} of {rows.length}
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button className="btn" type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>
              Previous
            </button>
            <button className="btn" type="button" disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)}>
              Next
            </button>
          </span>
        </div>
      )}
    </>
  )
}
