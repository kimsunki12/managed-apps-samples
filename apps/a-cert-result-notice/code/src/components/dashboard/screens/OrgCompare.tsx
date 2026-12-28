// ③ 조직별 현황 (ⓒ 소유). 11/9 v2 「2. 대시보드 수정 요청사항」 Ⅲ-2 ③ A93~A101, 카드 5개(시안 r97~r101).
// 전사 비교 화면이라 상단 담당 · 팀 필터는 숨기고(props.rows에 담당 · 팀 필터 없음), 비교 단위(담당 / 팀)는 화면 머리말의 전환 버튼으로 바꾼다(A95).
// 조직 값은 공통 매핑(행의 division · team)만 쓰고 이름을 코드에 적지 않는다. 계산은 domain/dashboard/orgCompare.ts
// 카드마다 지표 정의(아래 주석)와 [데이터 다운로드](화면 집계와 같은 인원)를 둔다(Ⅲ-1 A60). 막대 · 칸 · 행을 누르면 그 인원 명단(A59)
import { useState } from "react";
import { fieldOf, fieldOrder, pct } from "../../../domain/dashboard/aggregate.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import { safeFileName } from "../../../domain/dashboard/csv.ts";
import { METRIC_DEF, STACK_ORDER, type CsvTable, type HoldingBase } from "../../../domain/dashboard/orgCommon.ts";
import {
  bubbleAxis, ORG_STATUS_COLUMNS, ORG_UNIT_LABEL, orgBubbleParts, orgBubbles, orgGradeBars, orgGradeParts, orgGroups, orgHoldingCsv, orgHoldingTable,
  orgRateBars, orgRateParts, orgStatusCsv, orgStatusTable, type OrgBubble, type OrgUnit,
} from "../../../domain/dashboard/orgCompare.ts";
import { UNASSIGNED_ORG } from "../../../domain/dashboard/orgMapping.ts";
import { assumedNote } from "../../../domain/dashboard/segments.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Grid, HeroSlot } from "../ui.tsx";
import { BarRow, defs, GradeLegend, MetricNote, PctAxis, StackBar, StatusRow } from "./orgParts.tsx";
import { bandClass } from "./orgStyle.ts";
import "./orgScreens.css";

const ORG_OPTIONS = { last: [UNASSIGNED_ORG] };
const RATE_COLOR = { attend: "#a9c6f5", acquire: "#2f6fe0" } as const;

const tableOf = (t: CsvTable) => () => [t.header, ...t.rows];
const unitOfKey = (unit: OrgUnit) => (r: MemberRow): string => (unit === "division" ? r.division : r.team);

export function OrgCompare({ filter, year, rows, openRoster }: DashScreenProps) {
  const [unit, setUnit] = useState<OrgUnit>("division");
  const [base, setBase] = useState<HoldingBase>("all");

  const unitLabel = ORG_UNIT_LABEL[unit];
  const unitOf = unitOfKey(unit);
  const fOf = (r: MemberRow) => fieldOf(r, filter.level);
  const order = fieldOrder(filter.level);
  const scope = filter.field ? `전사 · ${filter.field}` : "전사";
  const open = (title: string, list: readonly MemberRow[]) => openRoster({ title, scope, rows: list });
  const file = (name: string) => safeFileName(`${year}_${unitLabel}별_${name}${filter.field ? `_${filter.field}` : ""}`);

  // A95: 담당 / 팀 전환은 화면 머리말 안(셸의 머리말 자리)에 둔다. 「상단 담당 · 팀 필터 미적용」 안내는 머리말 설명에 있다
  const unitBar = (
    <HeroSlot>
      <div className="org-unitbar">
        <b>비교 단위</b>
        <div className="dsh-toggle" role="group" aria-label="비교 단위">
          {(["division", "team"] as const).map((u) => (
            <button key={u} type="button" className={unit === u ? "on" : ""} aria-pressed={unit === u} onClick={() => setUnit(u)}>{ORG_UNIT_LABEL[u]}</button>
          ))}
        </div>
        <span>
          담당 {new Set(rows.map((r) => r.division)).size.toLocaleString()}개 · 팀 {new Set(rows.map((r) => r.team)).size.toLocaleString()}개 · 대상 {rows.length.toLocaleString()}명
          {filter.field ? ` · 기술분야 ${filter.field}` : ""}
        </span>
      </div>
    </HeroSlot>
  );

  if (!rows.length) {
    return <Grid>{unitBar}<Card><div className="dsh-empty">선택한 범위에 대상자가 없습니다.</div></Card></Grid>;
  }

  const groups = orgGroups(rows, unitOf, ORG_OPTIONS);
  const holding = orgHoldingTable(groups, rows, fOf, order, base);
  const gradeBars = orgGradeBars(groups);
  const rateBars = orgRateBars(groups);
  const status = orgStatusTable(groups, rows, unitLabel);
  const bubbles = orgBubbles(groups);
  const assumed = assumedNote(rows, filter.level);

  return (
    <Grid>
      {unitBar}

      {/* 1. 담당 × 기술분야 기술보유율 (A97, MS 요건 1 · 결과보고 장표 1번이라 맨 위) */}
      <Card
        title={`${unitLabel} × 기술분야 기술보유율`}
        desc="기술보유율 = 등급 점수(Expert 3 · Advanced 2 · Basic 1 · 무등급 · 미응시 0)의 평균"
        actions={(
          <>
            <span className="org-actions-label">분모</span>
            <div className="dsh-toggle" role="group" aria-label="기술보유율 분모">
              <button type="button" className={base === "all" ? "on" : ""} aria-pressed={base === "all"} onClick={() => setBase("all")}>대상자 전원 (미응시 0점)</button>
              <button type="button" className={base === "attended" ? "on" : ""} aria-pressed={base === "attended"} onClick={() => setBase("attended")}>응시자만</button>
            </div>
          </>
        )}
        download={{ fileName: file(`기술보유율_${base === "all" ? "대상자전원" : "응시자"}`), table: tableOf(orgHoldingCsv(holding, unitLabel)) }}
        definition={METRIC_DEF.holding}
        note={(
          <MetricNote
            items={[
              "분모 = 대상자 전원(미응시 0점) 또는 응시자만",
              "셀 색 경계값은 위 구간에 포함(1.0은 '1 이상 2 미만')",
              "'-' = 그 조직에 해당 기술분야 인원 없음",
              "셀을 누르면 그 칸 분모 인원 명단",
            ]}
            extra={assumed}
          />
        )}
      >
        <div className="org-legend">
          <span><i className="org-band-0" />0 이상 1 미만</span>
          <span><i className="org-band-1" style={{ border: "1px solid #c9d8f7" }} />1 이상 2 미만</span>
          <span><i className="org-band-2" />2 이상</span>
        </div>
        <div className="org-table-wrap">
          <table className="dsh-table org-plain">
            <thead><tr><th>{unitLabel}</th>{holding.fields.map((f) => <th key={f} className="center">{f}</th>)}<th className="center">총계</th></tr></thead>
            <tbody>
              {[...holding.rows, holding.total].map((r, i) => (
                <tr key={r.key} className={i === holding.rows.length ? "org-total" : undefined}>
                  <td className="org-name">{r.key}</td>
                  {[...holding.fields.map((f) => [f, r.cells[f]] as const), ["총계", r.total] as const].map(([f, cell]) => (
                    cell.members.length
                      ? <td key={f} className={`org-cell ${bandClass(cell.band)}`} title={`${r.key} · ${f} · ${cell.members.length.toLocaleString()}명`}
                          onClick={() => open(`${r.key} · ${f} · 기술보유율 ${cell.text}`, cell.members)}>{cell.text}</td>
                      : <td key={f} className="org-none">-</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 2. 등급 분포 · 전체인원 대비 취득률 (A98, MS 요건 15) */}
      <Card
        span={6}
        title={`${unitLabel}별 등급 분포 · 전체인원 대비 취득률`}
        desc="막대 = 대상자 전원의 등급 구성 · 왼쪽 % = 전체인원 대비 취득률"
        download={{ fileName: file("등급분포"), groups: orgGradeParts(gradeBars), year }}
        definition={defs(METRIC_DEF.gradeMix, METRIC_DEF.acquireRate, METRIC_DEF.acquired)}
        note={<MetricNote items={["조각 숫자 = 인원(명)"]} />}
      >
        <GradeLegend order={STACK_ORDER} />
        <div className="org-bars rate-first">
          <span /><span className="org-bars-head">취득률</span><span />
          {gradeBars.map((b) => (
            <BarRow key={b.key} label={b.key}>
              <button type="button" className="org-rate-link" title={`${b.key} · 취득자 ${b.acquired.length.toLocaleString()}명 ÷ 대상자 ${b.targets.toLocaleString()}명`}
                onClick={() => open(`${b.key} · 취득자(Basic 이상)`, b.acquired)}>{pct(b.acquireRate)}</button>
              <StackBar segments={b.segments} onPick={(s) => open(`${b.key} · ${s.label}`, s.members)} />
            </BarRow>
          ))}
        </div>
      </Card>

      {/* 3. 응시율 · 응시자 대비 취득률 (A99, MS 요건 16 + 14 통합) */}
      <Card
        span={6}
        title={`${unitLabel}별 응시율 · 응시자 대비 취득률`}
        desc="응시율 = 응시자 ÷ 대상자 · 응시자 대비 취득률 = 취득자 ÷ 응시자"
        download={{ fileName: file("응시율_취득률"), groups: orgRateParts(rateBars), year }}
        definition={defs(METRIC_DEF.attendRate, METRIC_DEF.acquireRateOfAttended, METRIC_DEF.acquired)}
        note={<MetricNote items={["막대를 누르면 분자 인원(응시자 · 취득자) 명단"]} />}
      >
        <div className="org-legend">
          <span><i style={{ background: RATE_COLOR.attend }} />응시율</span>
          <span><i style={{ background: RATE_COLOR.acquire }} />응시자 대비 취득률</span>
        </div>
        <div className="org-rate-plot">
          <div className="org-bars no-end rate-pairs">
            {rateBars.map((b) => (
              <BarRow key={b.key} label={b.key}>
                <div className="org-pair">
                  <RateBar value={b.attendRate} color={RATE_COLOR.attend} title={`${b.key} · 응시율 (응시자 ${b.attended.length.toLocaleString()}명)`}
                    onClick={() => open(`${b.key} · 응시자`, b.attended)} />
                  <RateBar value={b.acquireRateOfAttended} color={RATE_COLOR.acquire} title={`${b.key} · 응시자 대비 취득률 (취득자 ${b.acquired.length.toLocaleString()}명)`}
                    onClick={() => open(`${b.key} · 취득자(Basic 이상)`, b.acquired)} />
                </div>
              </BarRow>
            ))}
            <PctAxis end={false} />
          </div>
        </div>
      </Card>

      {/* 4. 응시 · 취득 현황 표 (A100 신설, ② 기술분야별 표와 같은 열) */}
      <Card
        title={`${unitLabel}별 응시 · 취득 현황`}
        desc="인원 단위 표 · 행을 누르면 해당 대상자 명단"
        download={{ fileName: file("응시취득현황"), table: () => orgStatusCsv(status) }}
        definition={defs(METRIC_DEF.target, METRIC_DEF.attended, METRIC_DEF.acquired, METRIC_DEF.attendRate, METRIC_DEF.acquireRate, METRIC_DEF.acquireRateOfAttended)}
      >
        <div className="org-table-wrap">
          <table className="dsh-table org-status org-plain">
            <thead>
              <tr><th>{unitLabel}</th>{ORG_STATUS_COLUMNS.map((h) => <th key={h} className="num">{h}</th>)}</tr>
            </thead>
            <tbody>
              {[...status.rows, status.total].map((cells, i) => (
                <StatusRow key={cells[0].text} cells={cells} head={status.head} total={i === status.rows.length} open={open} />
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 5. 응시율 × 전체인원 대비 취득률 버블 (A101, MS 요건 17-1) */}
      <Card
        title={`${unitLabel}별 응시율 × 전체인원 대비 취득률`}
        download={{ fileName: file("응시율x취득률"), groups: orgBubbleParts(bubbles.points), year }}
        definition={defs(METRIC_DEF.attendRate, METRIC_DEF.acquireRate)}
        note={(
          <MetricNote
            items={[
              "버블 크기: 응시 인원",
              `점선: 조직 값의 단순 평균(응시율 ${pct(bubbles.meanX)} · 전체인원 대비 취득률 ${pct(bubbles.meanY)})`,
              "버블을 누르면 그 조직 대상자 명단",
            ]}
          />
        )}
      >
        <Bubble points={bubbles.points} meanX={bubbles.meanX} meanY={bubbles.meanY} labels={bubbles.points.length <= 24} onPick={(p) => open(`${p.key} · 대상자`, p.members)} />
      </Card>
    </Grid>
  );
}

function RateBar({ value, color, title, onClick }: { value: number | null; color: string; title: string; onClick: () => void }) {
  const w = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className="org-pair-row">
      <button type="button" style={{ width: `${w}%`, background: color }} title={title} onClick={onClick} />
      <em style={{ left: `${w}%` }}>{pct(value)}</em>
    </div>
  );
}

// ── 응시율 × 전체인원 대비 취득률 버블 (시안 r101: 카드 폭 전체, 축 눈금 4칸 · 소수 첫째 자리 %) ──
const BW = 960;
const BH = 320;
const PAD = { l: 58, r: 24, t: 30, b: 44 };

const textWidth = (s: string) => [...s].reduce((w, ch) => w + (/[\u3131-\uD7A3]/.test(ch) ? 11.5 : 6.5), 0);
interface Box { x0: number; x1: number; y0: number; y1: number }
interface Disc { cx: number; cy: number; r: number }
type Anchor = "start" | "middle" | "end";
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const covers = (b: Box, c: Disc) => Math.hypot(Math.max(b.x0, Math.min(c.cx, b.x1)) - c.cx, Math.max(b.y0, Math.min(c.cy, b.y1)) - c.cy) < c.r;

/** 이름표 자리: 오른쪽 → 왼쪽 → 위 → 아래 중 다른 이름표·버블을 가리지 않는 첫 자리, 없으면 이름표끼리만 안 겹치는 첫 자리.
 *  그래도 없으면 생략(마우스를 올리면 title로 보인다) */
function placeLabels(items: readonly (Disc & { key: string })[]): { key: string; x: number; y: number; anchor: Anchor }[] {
  const placed: Box[] = [{ x0: PAD.l, x1: PAD.l + 150, y0: 2, y1: PAD.t - 6 }];
  const out: { key: string; x: number; y: number; anchor: Anchor }[] = [];
  for (const it of items) {
    const w = textWidth(it.key);
    const side = (x: number, anchor: Anchor) => ({ x, y: it.cy + 4, anchor, box: { x0: anchor === "start" ? x : x - w, x1: anchor === "start" ? x + w : x, y0: it.cy - 8, y1: it.cy + 6 } });
    const vert = (y: number) => ({ x: it.cx, y, anchor: "middle" as const, box: { x0: it.cx - w / 2, x1: it.cx + w / 2, y0: y - 12, y1: y + 2 } });
    const tries = [side(it.cx + it.r + 3, "start"), side(it.cx - it.r - 3, "end"), vert(it.cy - it.r - 4), vert(it.cy + it.r + 14)]
      .filter((t) => t.box.x0 >= 0 && t.box.x1 <= BW && t.box.y0 >= 0 && t.box.y1 <= BH && !placed.some((p) => overlaps(p, t.box)));
    const hit = tries.find((t) => !items.some((o) => o !== it && covers(t.box, o))) ?? tries[0];
    if (!hit) continue;
    placed.push(hit.box);
    out.push({ key: it.key, x: hit.x, y: hit.y, anchor: hit.anchor });
  }
  return out;
}

function Bubble({ points, meanX, meanY, labels, onPick }: {
  points: readonly OrgBubble<MemberRow>[]; meanX: number | null; meanY: number | null; labels: boolean; onPick: (p: OrgBubble<MemberRow>) => void;
}) {
  const xa = bubbleAxis(points.map((p) => p.x));
  const ya = bubbleAxis(points.map((p) => p.y));
  const sx = (v: number) => PAD.l + ((v - xa.lo) / (xa.hi - xa.lo)) * (BW - PAD.l - PAD.r);
  const sy = (v: number) => BH - PAD.b - ((v - ya.lo) / (ya.hi - ya.lo)) * (BH - PAD.t - PAD.b);
  const maxSize = Math.max(1, ...points.map((p) => p.size));
  const radius = (n: number) => 7 + Math.sqrt(n / maxSize) * 12;
  const bySize = [...points].sort((a, b) => b.size - a.size);
  const names = labels ? placeLabels(bySize.map((p) => ({ key: p.key, cx: sx(p.x), cy: sy(p.y), r: radius(p.size) }))) : [];
  return (
    <svg className="org-svg" viewBox={`0 0 ${BW} ${BH}`} role="img" aria-label="응시율 × 전체인원 대비 취득률 버블">
      {xa.ticks.map((t) => <g key={`x${t.value}`}><line className="grid" x1={sx(t.value)} x2={sx(t.value)} y1={PAD.t} y2={BH - PAD.b} /><text x={sx(t.value)} y={BH - PAD.b + 16} textAnchor="middle">{t.text}</text></g>)}
      {ya.ticks.map((t) => <g key={`y${t.value}`}><line className="grid" x1={PAD.l} x2={BW - PAD.r} y1={sy(t.value)} y2={sy(t.value)} /><text x={PAD.l - 6} y={sy(t.value) + 4} textAnchor="end">{t.text}</text></g>)}
      <text x={(PAD.l + BW - PAD.r) / 2} y={BH - 6} textAnchor="middle">응시율</text>
      <text x={PAD.l + 2} y={PAD.t - 10}>↑ 전체인원 대비 취득률</text>
      {meanX !== null && <line className="mean" x1={sx(meanX)} x2={sx(meanX)} y1={PAD.t} y2={BH - PAD.b} />}
      {meanY !== null && <line className="mean" x1={PAD.l} x2={BW - PAD.r} y1={sy(meanY)} y2={sy(meanY)} />}
      {bySize.map((p) => (
        <g key={p.key} className="org-bubble" role="button" tabIndex={0} onClick={() => onPick(p)} onKeyDown={(e) => { if (e.key === "Enter") onPick(p); }}>
          <title>{`${p.key} · 응시율 ${pct(p.x)} · 전체인원 대비 취득률 ${pct(p.y)} · 응시 ${p.size.toLocaleString()}명`}</title>
          <circle cx={sx(p.x)} cy={sy(p.y)} r={radius(p.size)} />
        </g>
      ))}
      {names.map((n) => <text key={n.key} className="org-bubble-name" x={n.x} y={n.y} textAnchor={n.anchor}>{n.key}</text>)}
    </svg>
  );
}
