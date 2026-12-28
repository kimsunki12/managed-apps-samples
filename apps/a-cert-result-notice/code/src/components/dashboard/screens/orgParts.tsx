// ③ · ④ · ⑤ 화면이 함께 쓰는 그림 부품 (ⓒ 소유). 공통 카드 · 배지 · CSV 버튼은 ../ui.tsx를 쓴다.
// 모든 조각 · 칸은 누르면 그 집계 인원으로 명단 팝업을 연다(A59, A51.3)
import type { ReactNode } from "react";
import { SKILL_COMPLEMENT_MIN, SKILL_STRENGTH_MIN } from "../../../domain/certRules.ts";
import { pct } from "../../../domain/dashboard/aggregate.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import type { Page } from "../../../domain/dashboard/division.ts";
import { GRADE_SEGMENT_LABEL, type GradeSegment } from "../../../domain/dashboard/orgCommon.ts";
import type { TableCell } from "../../../domain/dashboard/segments.ts";
import { pctInt } from "../../../domain/dashboard/yearTrend.ts";
import type { DashGrade } from "../../../domain/dashboardModel.ts";
import type { CardDownload } from "../../../domain/dashboard/csv.ts";
import { Card, DataDownloadButton, Ring } from "../ui.tsx";
import { gradeFill, gradeInk } from "./orgStyle.ts";

type Seg = GradeSegment<MemberRow>;

/** 누적 막대 범례는 짧은 이름(시안: 미응시 · 무등급 · Basic · Advanced · Expert), 도넛 범례는 GRADE_SEGMENT_LABEL */
const SHORT_LABEL: Readonly<Record<DashGrade, string>> = { 미응시: "미응시", 무등급: "무등급", Basic: "Basic", Advanced: "Advanced", Expert: "Expert" };

export function GradeLegend({ order, long = false }: { order: readonly DashGrade[]; long?: boolean }) {
  return (
    <div className="org-legend">
      {order.map((g) => <span key={g}><i style={{ background: gradeFill(g) }} />{long ? GRADE_SEGMENT_LABEL[g] : SHORT_LABEL[g]}</span>)}
    </div>
  );
}

/** 100% 누적 가로 막대 한 줄. 조각 글자 = 명수(count), 비율(share, 소수 첫째 자리) 또는 정수 %(int, ⑤ 팀 등급 분포 시안) */
export function StackBar({ segments, show = "count", onPick }: { segments: readonly Seg[]; show?: "count" | "share" | "int"; onPick: (s: Seg) => void }) {
  const total = segments.reduce((a, s) => a + s.count, 0);
  if (!total) return <div className="org-stack" />;
  return (
    <div className="org-stack">
      {segments.filter((s) => s.count > 0).map((s) => {
        const width = (s.count / total) * 100;
        const text = show === "count" ? s.count.toLocaleString() : show === "int" ? `${pctInt(s.count, total)}%` : pct(s.share);
        return (
          <button key={s.grade} type="button" style={{ width: `${width}%`, background: gradeFill(s.grade), color: gradeInk(s.grade) }}
            title={`${GRADE_SEGMENT_LABEL[s.grade]} ${s.count.toLocaleString()}명 (${pct(s.share)})`} onClick={() => onPick(s)}>
            {width >= (show === "count" ? 4 : show === "int" ? 6 : 9) ? text : ""}
          </button>
        );
      })}
    </div>
  );
}

/** 가로 막대 표의 한 줄 머리(조직 이름). .org-bars 그리드 안에서 막대 · 끝 글자와 나란히 */
export function BarRow({ label, children }: { label: string; children: ReactNode }) {
  return <><span className="org-bar-label" title={label}>{label}</span>{children}</>;
}

/** 0 · 25 · 50 · 75 · 100% 눈금. .org-bars 그리드 안 마지막 줄로 넣어 막대 칸과 폭이 같다 */
export function PctAxis({ end = true }: { end?: boolean }) {
  return (
    <>
      <span />
      <div className="org-axis-ticks">{[0, 25, 50, 75, 100].map((v) => <span key={v} style={{ left: `${v}%` }}>{v}%</span>)}</div>
      {end && <span />}
    </>
  );
}

const TAU = Math.PI * 2;
function sector(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const end = Math.min(a1, a0 + TAU - 1e-4);
  const large = end - a0 > Math.PI ? 1 : 0;
  const at = (r: number, a: number) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
  return `M ${at(r1, a0)} A ${r1} ${r1} 0 ${large} 1 ${at(r1, end)} L ${at(r0, end)} A ${r0} ${r0} 0 ${large} 0 ${at(r0, a0)} Z`;
}

/** 등급 구성 도넛 + 범례(명 · %). 가운데 = 취득률 */
export function Donut({ segments, center, centerLabel, onPick, size = 172 }: {
  segments: readonly Seg[]; center: string; centerLabel: string; onPick: (s: Seg) => void; size?: number;
}) {
  const total = segments.reduce((a, s) => a + s.count, 0);
  const c = size / 2;
  let angle = -Math.PI / 2;
  return (
    <div className="org-donut">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${centerLabel} ${center}`}>
        {total === 0 && <circle cx={c} cy={c} r={c * 0.81} fill="none" stroke="#eceef4" strokeWidth={c * 0.38} />}
        {total > 0 && segments.filter((s) => s.count > 0).map((s) => {
          const a0 = angle;
          angle += (s.count / total) * TAU;
          return (
            <path key={s.grade} d={sector(c, c, c * 0.62, c, a0, angle)} fill={gradeFill(s.grade)} stroke="#fff" strokeWidth={1.5} onClick={() => onPick(s)}>
              <title>{`${GRADE_SEGMENT_LABEL[s.grade]} ${s.count.toLocaleString()}명 (${pct(s.share)})`}</title>
            </path>
          );
        })}
        <text x={c} y={c - 2} textAnchor="middle" fontSize={22} fontWeight={800} fill="#1a2f6b">{center}</text>
        <text x={c} y={c + 18} textAnchor="middle" fontSize={12} fill="#6b7280">{centerLabel}</text>
      </svg>
      <div className="org-donut-legend">
        {segments.map((s) => (
          <LegendRow key={s.grade} seg={s} onPick={onPick} />
        ))}
      </div>
    </div>
  );
}

function LegendRow({ seg, onPick }: { seg: Seg; onPick: (s: Seg) => void }) {
  return (
    <>
      <i style={{ background: gradeFill(seg.grade) }} />
      <button type="button" onClick={() => onPick(seg)} disabled={!seg.count}>{GRADE_SEGMENT_LABEL[seg.grade]}</button>
      <b>{seg.count.toLocaleString()}명</b>
      <span>{pct(seg.share)}</span>
    </>
  );
}

/** 핵심스킬 3구간 범례 (경계값은 certRules.ts 상수) */
export function SkillLegend() {
  return (
    <div className="org-legend">
      <span><i className="org-lv-strong" style={{ background: "#1f8a4c" }} />강점 {SKILL_STRENGTH_MIN} 이상</span>
      <span><i className="org-lv-mid" style={{ background: "#fdf0d8", border: "1px solid #f3cf8e" }} />보완 {SKILL_COMPLEMENT_MIN} 이상 {SKILL_STRENGTH_MIN} 미만</span>
      <span><i className="org-lv-weak" style={{ background: "#fde3e6", border: "1px solid #f5b5bd" }} />집중 보완 {SKILL_COMPLEMENT_MIN} 미만</span>
    </div>
  );
}

/** 「N명 중 1–15」 · 이전 · 다음 */
export function Pager({ page, onPage }: { page: Page<unknown>; onPage: (p: number) => void }) {
  if (page.pages <= 1) return <div className="org-pager"><span>{page.total.toLocaleString()}명</span></div>;
  return (
    <div className="org-pager">
      <span>{page.total.toLocaleString()}명 중 {page.from}–{page.to}</span>
      <button type="button" className="dsh-btn" disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>이전</button>
      <span>{page.page} / {page.pages}</span>
      <button type="button" className="dsh-btn" disabled={page.page >= page.pages} onClick={() => onPage(page.page + 1)}>다음</button>
    </div>
  );
}

/** ④ · ⑤에서 담당 · 팀을 고르기 전 안내 (Ⅲ-2 A107 · A118) */
export function ChooseOrg({ title, desc, options, onPick }: { title: string; desc: ReactNode; options: readonly { key: string; count: number }[]; onPick: (key: string) => void }) {
  return (
    <Card title={title}>
      <div className="org-pick">
        <p>{desc}</p>
        {options.length ? (
          <div className="org-pick-list">
            {options.map((o) => (
              <button key={o.key} type="button" className="dsh-btn" onClick={() => onPick(o.key)}>{o.key}<small>{o.count.toLocaleString()}명</small></button>
            ))}
          </div>
        ) : <p className="dsh-muted">고를 수 있는 조직이 없습니다.</p>}
      </div>
    </Card>
  );
}

/** 숫자 KPI 카드 (점수 · 명 · % 모두). 공통 KpiCard는 % 전용이라 같은 모양으로 따로 둔다 */
/** 숫자 타일. download = 타일 숫자에 집계된 인원(D60 모든 카드 [데이터 다운로드]), definition = 지표 정의 */
export function NumKpi({ label, value, sub, ring, span = 3, onClick, download, definition }: {
  label: ReactNode; value: ReactNode; sub?: ReactNode; ring?: { value: number | null; color: string }; span?: number; onClick?: () => void;
  download?: CardDownload; definition?: string;
}) {
  return (
    <section className={`dsh-card dsh-kpi${download || definition ? " org-kpi" : ""}${onClick ? " clickable" : ""}`} style={{ gridColumn: `span ${span}` }} onClick={onClick}
      role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } : undefined}>
      {download && <span className="org-kpi-dl" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><DataDownloadButton download={download} /></span>}
      <div className="org-kpi-body">
        {ring && <Ring value={ring.value} color={ring.color} />}
        <div className="dsh-kpi-text">
          <div className="dsh-kpi-label">{label}</div>
          <div className="dsh-kpi-value">{value}</div>
          {sub !== undefined && <div className="dsh-kpi-sub">{sub}</div>}
        </div>
      </div>
      {definition && <footer className="dsh-card-def org-kpi-def"><b>지표 정의</b> {definition}</footer>}
    </section>
  );
}

/** 「61.4%」 → 큰 숫자 + 작은 % */
export function PctValue({ value }: { value: number | null }) {
  const text = pct(value);
  return text === "-" ? <>-</> : <>{text.replace("%", "")}<small>%</small></>;
}

/** 응시 · 취득 현황 표의 비율 칸 → 명단에 뜨는 분자 이름 (② 표와 같은 규칙) */
const NUMERATOR: Readonly<Record<string, string>> = { 응시율: "응시자", "전체인원 대비 취득률": "취득자", "응시자 대비 취득률": "취득자" };

/** 응시 · 취득 현황 표 한 줄(③ · ④): 행을 누르면 그 조직 대상자 전원, 숫자 칸을 누르면 그 칸 인원(비율 칸은 분자) */
export function StatusRow({ cells, head, total, open }: {
  cells: readonly TableCell[]; head: readonly string[]; total: boolean; open: (title: string, rows: readonly MemberRow[]) => void;
}) {
  const [name, ...nums] = cells;
  return (
    <tr className={`clickable${total ? " org-total" : ""}`} onClick={() => open(`${name.text} · 대상자`, name.rows)}>
      <td className="org-name">{name.text}</td>
      {nums.map((c, i) => {
        const col = head[i + 1];
        const who = NUMERATOR[col];
        return (
          <td key={col} className="num link" title={`${name.text} · ${col}${who ? ` (${who} ${c.rows.length.toLocaleString()}명)` : ""}`}
            onClick={(e) => { e.stopPropagation(); open(`${name.text} · ${who ? `${col} ${c.text} → ${who}` : col}`, c.rows); }}>
            {c.text}
          </td>
        );
      })}
    </tr>
  );
}

/** Card definition(「지표 정의」 줄)에 넣을 글: 정의 여러 개를 「 · 」로 잇는다 */
export const defs = (...items: readonly string[]): string => items.join(" · ");

/** 카드 맨 아래 덧붙임 줄(그래프 읽는 법 · 임시 배정 안내). 지표 정의는 Card definition으로 넣는다 */
export function MetricNote({ items, extra }: { items: readonly string[]; extra?: ReactNode }) {
  return (
    <>
      <div className="org-defs">{items.map((t) => <span key={t}>· {t}</span>)}</div>
      {extra && <div className="org-defs-extra">{extra}</div>}
    </>
  );
}
