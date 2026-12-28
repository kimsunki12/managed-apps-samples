// ① 전사 요약 · ② 기술분야별 현황이 함께 쓰는 그림 부품 (ⓑ 소유). SVG · HTML만 쓰고 차트 라이브러리는 쓰지 않는다.
// 조각 · 막대 · 칸을 누르면 그 조각의 행(rows)으로 명단 팝업을 연다 → 화면 인원 = 명단 인원(v2 Ⅲ-1 A59)
// 모든 카드는 DataCard(= ⓐ Card definition · download): 아래에 그 카드의 지표 정의(A55), 오른쪽 위에 [데이터 다운로드](A60)
import type { KeyboardEvent, ReactNode } from "react";
import { wrapLabel } from "../../../domain/chartLayout.ts";
import { pct } from "../../../domain/dashboard/aggregate.ts";
import { metricLine, type SummaryMetricKey } from "../../../domain/dashboard/companySummary.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import type { CardDownload } from "../../../domain/dashboard/csv.ts";
import type { FieldStat, ScoreBin } from "../../../domain/dashboard/fieldStatus.ts";
import type { GradePart, Segment, TableCell } from "../../../domain/dashboard/segments.ts";
import { maturityText, type SkillMaturity } from "../../../domain/dashboard/skillMaturity.ts";
import { BAND_COLOR, GRADE_COLOR, GRADE_TEXT, KPI_COLOR, NOT_TAKEN_GRADE_COLOR } from "../theme.ts";
import { Card, type CardProps } from "../ui.tsx";

/** 등급 5구분 색. 무등급(응시)은 모래색, 무등급(미응시) · 미응시는 회색 */
export const PART_COLOR: Readonly<Record<GradePart, string>> = {
  Expert: GRADE_COLOR.Expert,
  Advanced: GRADE_COLOR.Advanced,
  Basic: GRADE_COLOR.Basic,
  noneAttended: GRADE_COLOR.무등급,
  absent: NOT_TAKEN_GRADE_COLOR,
};

/** 밝은 바탕(Basic · 무등급 · 미응시) 위 글자는 진한 색, 진한 바탕은 흰색 */
export const PART_TEXT: Readonly<Record<GradePart, string>> = {
  Expert: GRADE_TEXT.Expert,
  Advanced: GRADE_TEXT.Advanced,
  Basic: GRADE_TEXT.Basic,
  noneAttended: GRADE_TEXT.무등급,
  absent: "#374151",
};

export interface Pickable {
  role: "button";
  tabIndex: 0;
  "aria-label": string;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

/** 누를 수 있는 그림 요소의 속성(마우스 · 키보드). rows가 비면 undefined → 누르지 않는다 */
export function pick(label: string, rows: readonly MemberRow[], open: () => void): Pickable | undefined {
  if (!rows.length) return undefined;
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": `${label} ${rows.length.toLocaleString()}명 명단 열기`,
    onClick: open,
    onKeyDown: (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    },
  };
}

export interface Slice extends Segment {
  color: string;
}

export const withColor = (parts: readonly Segment[], color: (s: Segment) => string): Slice[] => parts.map((s) => ({ ...s, color: color(s) }));

/** 도넛. 가운데에 큰 숫자와 설명 한 줄 */
export function Donut({ slices, center, caption, onPick, size = 180, stroke = 30 }: { slices: readonly Slice[]; center: ReactNode; caption: ReactNode; onPick: (s: Slice) => void; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const total = slices.reduce((a, s) => a + s.count, 0);
  let offset = 0;
  return (
    <div className="sf-donut" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef0f5" strokeWidth={stroke} />
        {total > 0 &&
          slices.map((s) => {
            if (!s.count) return null;
            const len = (c * s.count) / total;
            const at = offset;
            offset += len;
            return (
              <circle key={s.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={stroke}
                strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-at} transform={`rotate(-90 ${size / 2} ${size / 2})`}
                {...pick(s.label, s.rows, () => onPick(s))}>
                <title>{`${s.label} ${s.count.toLocaleString()}명 (${pct(s.share)})`}</title>
              </circle>
            );
          })}
      </svg>
      <div className="sf-donut-center"><b>{center}</b><span>{caption}</span></div>
    </div>
  );
}

/** 도넛 오른쪽 범례: 색 · 이름 · 인원(굵게) · 비율(회색). 줄을 누르면 그 조각 명단 */
export function Legend({ slices, onPick }: { slices: readonly Slice[]; onPick: (s: Slice) => void }) {
  return (
    <ul className="sf-legend">
      {slices.map((s) => (
        <li key={s.key} {...pick(s.label, s.rows, () => onPick(s))}>
          <i style={{ background: s.color }} />
          <span>{s.label}</span>
          <b>{s.count.toLocaleString()}</b>
          <em>{pct(s.share)}</em>
        </li>
      ))}
    </ul>
  );
}

export interface KeyItem {
  label: ReactNode;
  color: string;
  shape?: "box" | "dot" | "dash";
}

/** 누르지 않는 색 범례 한 줄 */
export function Keys({ items }: { items: readonly KeyItem[] }) {
  return (
    <ul className="sf-keys">
      {items.map((k, i) => (
        <li key={i}><i className={k.shape ?? "box"} style={k.shape === "dash" ? { borderColor: k.color } : { background: k.color }} />{k.label}</li>
      ))}
    </ul>
  );
}

export interface RateBar {
  key: string;
  value: number | null;
  /** 막대를 누르면 열 명단 */
  rows: readonly MemberRow[];
  title: string;
}

/** 세로 막대(0~100%) + 전체 평균 점선. 직급별 응시율 · 응시인원 대비 취득률 */
export function RateBars({ bars, mean, color, onPick }: { bars: readonly RateBar[]; mean: number | null; color: string; onPick: (b: RateBar) => void }) {
  const W = 600, H = 250, L = 44, R = 512, T = 18, B = 214;
  const y = (v: number) => B - (Math.max(0, Math.min(100, v)) / 100) * (B - T);
  const slot = (R - L) / Math.max(1, bars.length);
  const bw = Math.min(84, slot * 0.46);
  return (
    <svg className="sf-svg" viewBox={`0 0 ${W} ${H}`} role="img">
      {[0, 20, 40, 60, 80, 100].map((t) => (
        <g key={t}>
          <line x1={L} x2={R} y1={y(t)} y2={y(t)} className="sf-gridline" />
          <text x={L - 8} y={y(t) + 4} textAnchor="end" className="sf-tick">{t}%</text>
        </g>
      ))}
      {bars.map((b, i) => {
        const cx = L + slot * (i + 0.5);
        const v = b.value ?? 0;
        return (
          <g key={b.key}>
            <rect x={cx - bw / 2} y={y(v)} width={bw} height={B - y(v)} rx={3} fill={color} {...pick(b.title, b.rows, () => onPick(b))}>
              <title>{`${b.key} ${pct(b.value)}`}</title>
            </rect>
            <text x={cx} y={y(v) - 7} textAnchor="middle" className="sf-val">{pct(b.value)}</text>
            <text x={cx} y={B + 18} textAnchor="middle" className="sf-xlabel">{b.key}</text>
          </g>
        );
      })}
      {mean !== null && (
        <g>
          <line x1={L} x2={R + 6} y1={y(mean)} y2={y(mean)} className="sf-mean" />
          <text x={R + 10} y={y(mean) + 4} className="sf-mean-label">평균 {pct(mean)}</text>
        </g>
      )}
    </svg>
  );
}

/** 표 한 줄의 칸들. 숫자 칸은 오른쪽 정렬, 명단이 있는 칸은 눌러서 명단 */
export function CellRow({ cells, head, onPick, className }: { cells: readonly TableCell[]; head: readonly string[]; onPick: (title: string, rows: readonly MemberRow[]) => void; className?: string }) {
  const name = cells[0]?.text ?? "";
  return (
    <tr className={className}>
      {cells.map((c, i) => {
        const p = pick(`${name} ${head[i]}`, c.rows, () => onPick(i === 0 ? name : `${name} · ${head[i]}`, c.rows));
        return <td key={i} className={`${i ? "num" : ""}${p ? " pick" : ""}`} {...p}>{c.text}</td>;
      })}
    </tr>
  );
}

export type Open = (title: string, rows: readonly MemberRow[]) => void;

export interface DataCardProps extends Omit<CardProps, "definition" | "download"> {
  /** 카드 아래 「지표 정의」 줄에 넣을 지표(companySummary.ts METRIC — 공통 지표는 ⓐ METRIC_DEFINITIONS 글) */
  defs?: readonly SummaryMetricKey[];
  /** [데이터 다운로드]: 그래프 카드 = {groups, year}(구분 + 카드 명단 열), 표 카드 = {table}(화면 표) */
  download: CardDownload;
}

/** ⓐ Card에 지표 정의 줄과 [데이터 다운로드]를 채운 카드. actions는 다운로드 버튼 왼쪽에 둔다 */
export function DataCard({ defs, ...card }: DataCardProps) {
  return <Card {...card} definition={defs?.length ? metricLine(...defs) : undefined} />;
}

/** 「Target 등급」 회색 상자 (① 직급별 Target · ② 기술분야 × 직급) */
export function TargetBox({ lines }: { lines: readonly string[] }) {
  return (
    <div className="sf-target-box">
      <span>Target 등급</span>
      {lines.map((l) => <span key={l}>{l}</span>)}
    </div>
  );
}

/** 바깥 고리 = 응시율(구간 색), 안쪽 고리 = 전체인원 대비 취득률(파랑). 위 = 응시율, 안 = 취득률, 아래 = 취득자 / 응시자 / 대상자 */
export const ACQUIRE_RING = KPI_COLOR.acquire;
const RING_TRACK = "#e2e5ee";

export function FieldRing({ s, onPick }: { s: FieldStat; onPick: Open }) {
  const size = 80, c = size / 2;
  const ring = (r: number, sw: number, v: number | null, color: string) => {
    const len = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, v ?? 0));
    return (
      <>
        <circle cx={c} cy={c} r={r} fill="none" stroke={RING_TRACK} strokeWidth={sw} />
        {p > 0 && <circle cx={c} cy={c} r={r} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${(len * p) / 100} ${len}`} transform={`rotate(-90 ${c} ${c})`} />}
      </>
    );
  };
  const band = BAND_COLOR[s.band];
  return (
    <div className="sf-ring" {...pick(`${s.key} 대상자`, s.rows, () => onPick(`${s.key} · 대상자`, s.rows))}
      title={`${s.key} · 응시율 ${pct(s.stat.attendRate)} · 전체인원 대비 취득률 ${pct(s.stat.acquireRate)} · 취득 ${s.stat.acquired.toLocaleString()} / 응시 ${s.stat.attended.toLocaleString()} / 대상 ${s.stat.target.toLocaleString()}명`}>
      <b className="sf-ring-top" style={{ color: band }}>{pct(s.stat.attendRate)}</b>
      <div className="sf-ring-box">
        <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          {ring(34, 8, s.stat.attendRate, band)}
          {ring(23, 6, s.stat.acquireRate, ACQUIRE_RING)}
        </svg>
        <div className="sf-ring-center" style={{ color: ACQUIRE_RING }}>{pct(s.stat.acquireRate)}</div>
      </div>
      <strong>{s.key}</strong>
      <span>{s.stat.acquired.toLocaleString()} / {s.stat.attended.toLocaleString()} / {s.stat.target.toLocaleString()}</span>
    </div>
  );
}

/** 이중 고리 범례: 응시율 구간 3색 + 전체인원 대비 취득률 */
export const RING_KEYS: readonly KeyItem[] = [
  { label: "응시율 90% 이상", color: BAND_COLOR.high },
  { label: "60~90%", color: BAND_COLOR.mid },
  { label: "60% 미만", color: BAND_COLOR.low },
  { label: "전체인원 대비 취득률", color: ACQUIRE_RING },
];

const RADAR_COLOR = "#1f5fd6";

/** 핵심스킬 레이더(축 = 스킬, 꼭짓점 = 평균 정답률). 거미줄 고리 4개(25 · 50 · 75 · 100) */
export function Radar({ skills }: { skills: readonly SkillMaturity[] }) {
  const W = 300, H = 236, cx = W / 2, cy = H / 2 + 2, R = 70;
  const n = skills.length;
  const at = (i: number, v: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: cx + Math.cos(a) * R * (v / 100), y: cy + Math.sin(a) * R * (v / 100), cos: Math.cos(a), sin: Math.sin(a) };
  };
  const poly = (v: number) => skills.map((_, i) => at(i, v)).map((p) => `${p.x},${p.y}`).join(" ");
  const pts = skills.map((s, i) => at(i, Math.max(0, Math.min(100, s.rate ?? 0))));
  return (
    <svg className="sf-svg sf-radar" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="핵심스킬 평균 정답률">
      {[25, 50, 75, 100].map((v) => <polygon key={v} points={poly(v)} className="sf-web" />)}
      {skills.map((_, i) => {
        const p = at(i, 100);
        return <line key={i} x1={cx} y1={cy} x2={p.x} y2={p.y} className="sf-web" />;
      })}
      <polygon points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill={RADAR_COLOR} fillOpacity={0.28} stroke={RADAR_COLOR} strokeWidth={1.5} strokeLinejoin="round" />
      {skills.map((s, i) => {
        const p = pts[i];
        const o = at(i, 100);
        const anchor = Math.abs(o.cos) < 0.2 ? "middle" : o.cos > 0 ? "start" : "end";
        const lines = wrapLabel(s.skill, 8);
        const lx = cx + o.cos * (R + 12), ly = cy + o.sin * (R + 12) + (o.sin > 0.2 ? 10 : o.sin < -0.2 ? -4 - (lines.length - 1) * 12 : 4 - ((lines.length - 1) * 12) / 2);
        return (
          <g key={s.skill}>
            <title>{`${s.skill} · 평균 정답률 ${maturityText(s.rate)}% · ${s.measuredRows.length.toLocaleString()}명`}</title>
            <text x={lx} y={ly} textAnchor={anchor} className="sf-axis">
              {lines.map((l, j) => <tspan key={j} x={lx} dy={j ? 12 : 0}>{l}</tspan>)}
            </text>
            <text x={p.x} y={p.y + 4} textAnchor="middle" className="sf-vertex">{maturityText(s.rate)}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** 핵심스킬이 2개 이하인 분야: 가로 막대 + 값 */
export function SkillBars({ skills }: { skills: readonly SkillMaturity[] }) {
  return (
    <div className="sf-skillbars">
      {skills.map((s) => (
        <div key={s.skill} className="sf-skillbar" title={`${s.skill} · 평균 정답률 ${maturityText(s.rate)}% · ${s.measuredRows.length.toLocaleString()}명`}>
          <span>{s.skill}</span>
          <i><em style={{ width: `${Math.max(0, Math.min(100, s.rate ?? 0))}%` }} /></i>
          <b>{maturityText(s.rate)}</b>
        </div>
      ))}
    </div>
  );
}

const HIST_COLOR = "#1f5fd6";

/** 소형 히스토그램(분야 하나). 막대 위 = 인원(0 포함), 막대를 누르면 그 구간 명단. 세로 축은 분야마다 그 분야 최댓값 기준 */
export function MiniHist({ name, bins, onPick }: { name: string; bins: readonly ScoreBin[]; onPick: Open }) {
  const W = 240, H = 128, L = 6, R = 234, T = 18, B = 104;
  const max = Math.max(1, ...bins.map((b) => b.rows.length));
  const slot = (R - L) / Math.max(1, bins.length);
  const bw = Math.min(28, slot * 0.6);
  const y = (v: number) => B - (v / max) * (B - T);
  return (
    <svg className="sf-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${name} 점수 분포`}>
      <line x1={L} x2={R} y1={B} y2={B} className="sf-gridline" />
      {bins.map((b, i) => {
        const cx = L + slot * (i + 0.5);
        const n = b.rows.length;
        return (
          <g key={b.label} {...pick(`${name} ${b.label}점`, b.rows, () => onPick(`${name} · ${b.label}점`, b.rows))}>
            <title>{`${name} ${b.label}점 ${n.toLocaleString()}명`}</title>
            <rect x={cx - slot / 2} y={T - 14} width={slot} height={B - T + 14} fill="transparent" />
            {n > 0 && <rect x={cx - bw / 2} y={y(n)} width={bw} height={Math.max(2, B - y(n))} rx={2} fill={HIST_COLOR} />}
            <text x={cx} y={y(n) - 4} textAnchor="middle" className="sf-hist-val">{n.toLocaleString()}</text>
            <text x={cx} y={B + 15} textAnchor="middle" className="sf-tick">{b.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** 기술분야별 응시율 · 취득률 이중 고리 카드 (② 1번, ① 기술분야 현황에도 같은 카드) */
export function FieldRingsCard({ fields, fileName, year, note, onPick }: { fields: readonly FieldStat[]; fileName: string; year: number; note?: ReactNode; onPick: Open }) {
  return (
    <DataCard span={12} title="기술분야별 응시율 · 취득률"
      desc="고리 위 숫자 = 응시율(바깥 고리) · 고리 안 숫자 = 전체인원 대비 취득률(안쪽 고리) · 아래 = 취득자 / 응시자 / 대상자(명)"
      defs={["attendRate", "acquireRate"]} note={note}
      download={{ fileName, year, groups: fields.map((s) => ({ label: s.key, rows: s.rows })) }}>
      <Keys items={RING_KEYS} />
      <div className="sf-rings">
        {fields.map((s) => <FieldRing key={s.key} s={s} onPick={onPick} />)}
      </div>
    </DataCard>
  );
}
