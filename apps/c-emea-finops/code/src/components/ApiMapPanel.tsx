import { STATUS_META, VERIFY_CHECKLIST, blockNumbers, recordTypeOf, visibleBlocks, type MapTab } from '../config/apiMap.ts'
import type { SourceInfo } from '../data/source.ts'
import { Badge } from './ui.tsx'
import { IconClose } from './icons.tsx'

const TITLES: Record<MapTab, string> = {
  consumption: 'Consumption',
  budgets: 'Budget Planning',
  chargeback: 'Chargeback',
}

/** 화면 번호 → 데이터(D-ID) → 상태 → 원천 API → 적재되는 SharePoint 행 종류. 번호는 화면과 같고, 공유용 엑셀의 블록 번호는 "Excel block" 으로 따로 적는다. */
export function ApiMapPanel(props: { tab: MapTab; isHq: boolean; source: SourceInfo; onClose: () => void }) {
  const blocks = visibleBlocks(props.tab, props.isHq)
  const numbers = blockNumbers(props.tab, props.isHq)
  return (
    <>
      <div className="scrim" onClick={props.onClose} />
      <aside className="slide-over" role="dialog" aria-label="Data sources and APIs">
        <div className="slide-head">
          <div>
            <h2>{TITLES[props.tab]} · data sources</h2>
            <p className="panel-sub">
              This app reads rows from SharePoint lists (<code>FinOps_&lt;code&gt;</code> and <code>FinOps_Inputs_&lt;code&gt;</code> for each entity in <code>FinOps_Entities</code>, plus <code>FinOps_AllOrg</code> and <code>FinOps_Inputs_AllOrg</code> for the central team); a collection workflow loads the APIs below into them. Numbers next to panel and card titles are the numbers on this screen; the block number in the shared Excel is shown as “Excel block”.
              Current source: <b>{props.source.label}</b> — {props.source.detail}.
            </p>
          </div>
          <button className="btn" type="button" onClick={props.onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="slide-body">
          {blocks.map((b) => (
            <div className="map-block" key={b.key}>
              <h3>
                {numbers[b.key] !== undefined && <span className="block-no">{numbers[b.key]}</span>}
                {b.name}
                {(b.unnumbered || b.excel) && (
                  <small className="muted" style={{ fontWeight: 500 }}>
                    {b.unnumbered ? ' · not numbered on screen' : ''}
                    {b.excel ? ` · Excel block ${b.excel}` : ''}
                  </small>
                )}
              </h3>
              {b.items.map((it) => {
                const meta = STATUS_META[it.status]
                return (
                  <div className="map-item" key={`${b.key}-${it.id}-${it.label}`}>
                    <div className="map-item-head">
                      <code>{it.id}</code>
                      <b>{it.label}</b>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>
                    <div className="muted">{it.how}</div>
                    {it.apis.length > 0 && (
                      <div className="map-apis">
                        {it.apis.map((a) => (
                          <div key={a}>
                            <code>{a}</code>
                            {recordTypeOf(a) && <span className="muted"> → <b>{recordTypeOf(a)}</b></span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          <div className="map-block">
            <h3>Verify in the customer environment</h3>
            <ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>
              {VERIFY_CHECKLIST.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        </div>
      </aside>
    </>
  )
}
