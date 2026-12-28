// 결과 대시보드 공통 부품 (ⓐ 소유). 카드 · 구역 제목 · 등급 배지 · Target 배지 · CSV 버튼 · KPI 링 · 머리말 자리(HeroSlot).
// 화면은 12열 그리드(.dsh-grid) 안에 Card를 span(1~12)으로 놓는다(A48).
import { useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { deltaText, pct } from "../../domain/dashboard/aggregate.ts";
import type { Grade, MemberRow } from "../../domain/dashboard/contract.ts";
import { cardDownloadCsv, rowsCsv, safeFileName, type CardDownload, type CsvColumn } from "../../domain/dashboard/csv.ts";
import { saveCsv } from "./download.ts";
import { HeroSlotContext } from "./heroSlot.ts";
import { DOWN_COLOR, GRADE_COLOR, GRADE_TEXT, MUTED, UP_COLOR } from "./theme.ts";

/** 화면 머리말(설명 아래 칸)에 넣는다. 화면별 전환 버튼처럼 머리말에 둘 것만 쓴다 (A95) */
export function HeroSlot({ children }: { children: ReactNode }) {
  const target = useContext(HeroSlotContext);
  return target ? createPortal(children, target) : null;
}

export interface CardProps {
  title?: ReactNode;
  /** 제목 아래 회색 설명(산식 · 기준) */
  desc?: ReactNode;
  /** 카드 맨 아래 주석(점선 위) */
  note?: ReactNode;
  /** 12열 중 몇 열(기본 12) */
  span?: number;
  /** 제목 오른쪽 버튼(CSV 저장 등) */
  actions?: ReactNode;
  /** 카드 아래 「지표 정의」 한 줄(aggregate.ts metricDefinitionLine 권장) */
  definition?: ReactNode;
  /** 오른쪽 위 [데이터 다운로드] 버튼(D60). 현재 필터 범위 · 화면 집계와 같은 행을 넘긴다 */
  download?: CardDownload;
  className?: string;
  children?: ReactNode;
}

export function Card({ title, desc, note, span = 12, actions, definition, download, className, children }: CardProps) {
  const hasActions = !!actions || !!download;
  return (
    <section className={`dsh-card${className ? ` ${className}` : ""}`} style={{ gridColumn: `span ${Math.min(12, Math.max(1, span))}` }}>
      {(title || hasActions) && (
        <header className="dsh-card-head">
          <div>{title && <h3 className="dsh-card-title">{title}</h3>}{desc && <p className="dsh-card-desc">{desc}</p>}</div>
          {hasActions && <div className="dsh-card-actions">{actions}{download && <DataDownloadButton download={download} />}</div>}
        </header>
      )}
      {!title && desc && <p className="dsh-card-desc">{desc}</p>}
      <div className="dsh-card-body">{children}</div>
      {note && <footer className="dsh-card-note">{note}</footer>}
      {definition && <footer className="dsh-card-def"><b>지표 정의</b> {definition}</footer>}
    </section>
  );
}

/** 카드 오른쪽 위 [데이터 다운로드] 버튼(D60). Card의 download prop이 쓰고, 카드 밖에서도 쓸 수 있다 */
export function DataDownloadButton({ download, label = "데이터 다운로드" }: { download: CardDownload; label?: string }) {
  const onClick = () => saveCsv(safeFileName(download.fileName), cardDownloadCsv(download));
  return <button type="button" className="dsh-btn dsh-dl-btn" onClick={onClick}><span aria-hidden="true">⤓</span> {label}</button>;
}

/** 카드 묶음 사이 구역 제목(「전체 현황」 등). 12열을 모두 차지한다 */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="dsh-section">{children}</h2>;
}

/** 12열 그리드 */
export function Grid({ children }: { children: ReactNode }) {
  return <div className="dsh-grid">{children}</div>;
}

export function GradeBadge({ grade, count }: { grade: Grade | "미응시"; count?: number }) {
  const style = grade === "미응시" ? { background: "#e2e5ee", color: "#374151" } : { background: GRADE_COLOR[grade], color: GRADE_TEXT[grade] };
  return <span className="dsh-badge" style={style}>{grade}{count !== undefined ? ` ${count.toLocaleString()}` : ""}</span>;
}

/** 직급 Target 판정: 양호(초록) · 보완 필요(주황, TO-BE 캡처 r127) · 미응시 「–」 */
export function TargetBadge({ met }: { met: boolean | null }) {
  if (met === null) return <span className="dsh-muted">–</span>;
  return <span className={`dsh-target ${met ? "ok" : "short"}`}>{met ? "양호" : "보완 필요"}</span>;
}

export interface CsvButtonProps {
  fileName: string;
  /** 행 목록을 그대로 저장(기본 열 = 명단 열) */
  rows?: readonly MemberRow[];
  columns?: readonly CsvColumn[];
  /** 표 카드처럼 집계 표를 저장할 때는 CSV 글자를 직접 만든다(csv.ts toCsv) */
  csv?: () => string;
  label?: string;
}

/** 「CSV 저장」 버튼(A60: 표 카드마다, 현재 필터 범위 기준) */
export function CsvButton({ fileName, rows, columns, csv, label = "CSV 저장" }: CsvButtonProps) {
  const onClick = () => saveCsv(fileName, csv ? csv() : rowsCsv(rows ?? [], columns));
  return <button type="button" className="dsh-btn" onClick={onClick}>{label}</button>;
}

/** 직전 연도 대비(▲ 초록 · ▼ 빨강 · 직전 회차 없음 회색) */
export function Delta({ value, suffix = " 직전 대비" }: { value: number | null; suffix?: string }) {
  const color = value === null ? MUTED : value > 0 ? UP_COLOR : value < 0 ? DOWN_COLOR : MUTED;
  return <span className="dsh-delta"><b style={{ color }}>{deltaText(value)}</b>{value !== null && suffix}</span>;
}

/** 원형 링(0~100). KPI 카드 왼쪽 */
export function Ring({ value, color, size = 56, stroke = 7 }: { value: number | null; color: string; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e5e7ef" strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeDasharray={`${(c * v) / 100} ${c}`} strokeLinecap="butt" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

export interface KpiProps {
  label: ReactNode;
  /** 백분율(0~100). null이면 「-」 */
  value: number | null;
  color: string;
  /** 숫자 아래 줄(「대상 594명 중 365명」 등) */
  sub?: ReactNode;
  /** 직전 연도 대비 %p. undefined면 표시하지 않음, null이면 「직전 회차 없음」 */
  delta?: number | null;
  span?: number;
  onClick?: () => void;
}

/** KPI 카드(링 + 큰 숫자 + 직전 대비). TO-BE ① 첫 줄 */
export function KpiCard({ label, value, color, sub, delta, span = 3, onClick }: KpiProps) {
  const text = pct(value);
  return (
    <section className={`dsh-card dsh-kpi${onClick ? " clickable" : ""}`} style={{ gridColumn: `span ${span}` }} onClick={onClick} role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } : undefined}>
      <Ring value={value} color={color} />
      <div className="dsh-kpi-text">
        <div className="dsh-kpi-label">{label}</div>
        <div className="dsh-kpi-value">{text === "-" ? "-" : text.replace("%", "")}<small>{text === "-" ? "" : "%"}</small></div>
        <div className="dsh-kpi-sub">{sub}{sub !== undefined && delta !== undefined && " · "}{delta !== undefined && <Delta value={delta} />}</div>
      </div>
    </section>
  );
}

/** 껍데기 화면이 쓰는 「준비 중」 카드 */
export function Pending({ owner, children }: { owner: string; children?: ReactNode }) {
  return <Card title="화면 준비 중" desc={`${owner} 세션이 구현합니다.`}>{children}</Card>;
}
