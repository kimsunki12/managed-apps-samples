// ① 전사 요약 (ⓑ 소유). Contoso 11/9 v2 「2. 대시보드」 Ⅲ-2 ① A66~A78 · 시안 캡처 r47 · r71~r78.
// 순서: (셸의 다운로드 바) → KPI 4종 → 지표 정의 → [전체 현황] 응시 현황 · 등급 구성 → [직급별 현황] 응시율 · 응시자 대비 취득률 ·
//       전체인원 대비 취득률 · Target 달성 → [기술분야 현황] 기술분야별 응시율 · 취득률(② 1번과 같은 카드).
// 카드마다 지표 정의(A55)와 [데이터 다운로드](A60). 조각 · 막대 · 게이지 · 고리를 누르면 그 인원 명단(A59).
// 계산은 domain/dashboard/companySummary.ts. (신설)/(수정) 표시 · MS 대비 안내는 두지 않는다(A46 2). 「AI 질문」은 셸이 모든 화면 오른쪽 아래에 띄운다(J74).
import { useMemo, type KeyboardEvent } from "react";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import { attendBand, pct, statOf } from "../../../domain/dashboard/aggregate.ts";
import { segmentGroups } from "../../../domain/dashboard/cardDownload.ts";
import {
  attendParts,
  gaugeCaption,
  KPI_DEFS,
  kpiFraction,
  kpiGroups,
  METRIC,
  METRIC_LINES,
  metricLine,
  RANK_TABLE_HEAD,
  rankAcquireGroups,
  rankAttendGroups,
  rankStackGroups,
  rankStats,
  rankTableRow,
  rankTargetGroups,
  summaryGradeParts,
  summaryKpis,
  targetBoxLines,
  type KpiKey,
  type Kpi,
  type RankStat,
} from "../../../domain/dashboard/companySummary.ts";
import { fieldStatus } from "../../../domain/dashboard/fieldStatus.ts";
import { assumedNote, levelDroppedRows, type GradePart } from "../../../domain/dashboard/segments.ts";
import { ATTEND_COLOR, BAND_COLOR, GRADE_COLOR, KPI_COLOR } from "../theme.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Delta, Grid, Ring, SectionTitle } from "../ui.tsx";
import { CellRow, DataCard, Donut, FieldRingsCard, Keys, Legend, PART_COLOR, PART_TEXT, pick, RateBars, TargetBox, withColor, type Open, type Slice } from "./summaryCharts.tsx";
import "./summaryField.css";

const KPI_ROSTER: Readonly<Record<KpiKey, string>> = { attend: "응시자", acquire: "취득자", acquireOfAttended: "취득자", target: "직급 Target 달성자" };
/** 직급별 전체인원 대비 누적 칸 색 · 글자색: Expert · Advanced · Basic · 무등급(미응시 포함) */
const STACK_PART: readonly GradePart[] = ["Expert", "Advanced", "Basic", "absent"];
const GAUGE_COLOR = KPI_COLOR.target;

export function CompanySummary({ rows, yearRows, matches, prevRows, filter, openRoster, scopeLabel, year }: DashScreenProps) {
  const level = filter.level;
  const total = useMemo(() => statOf(rows), [rows]);
  const kpis = useMemo(() => summaryKpis(rows, prevRows), [rows, prevRows]);
  const attend = useMemo(() => withColor(attendParts(rows), (s) => (s.key === "attended" ? ATTEND_COLOR.응시 : ATTEND_COLOR.미응시)), [rows]);
  const grades = useMemo(() => withColor(summaryGradeParts(rows), (s) => PART_COLOR[s.key as GradePart]), [rows]);
  const ranks = useMemo(() => rankStats(rows), [rows]);
  const fields = useMemo(() => fieldStatus(rows, level).fields, [rows, level]);

  if (!rows.length) {
    return <Grid><Card title="전사 요약"><div className="dsh-empty">선택한 범위에 대상자가 없습니다.</div></Card></Grid>;
  }
  const open: Open = (title, list) => openRoster({ title, rows: list });
  const openSlice = (s: Slice) => open(s.label, s.rows);
  const file = (name: string) => `${name}_${year}_${scopeLabel}`;

  return (
    <div className="sf">
      <Grid>
        {kpis.items.map((k) => (
          <KpiTile key={k.key} kpi={k} rows={rows} year={year} fileName={file(k.label.replace(/\s+/g, "_"))}
            color={k.key === "attend" ? (k.value === null ? KPI_COLOR.attend : BAND_COLOR[attendBand(k.value)]) : KPI_COLOR[k.key]}
            onOpen={k.rows.length ? () => open(KPI_ROSTER[k.key], k.rows) : undefined} />
        ))}

        <Card span={12} className="sf-metrics">
          <div className="sf-metrics-title">지표 정의</div>
          {METRIC_LINES.map((line, i) => <div key={i} className="sf-defs">{line.map((k) => <span key={k}>· {METRIC[k]}</span>)}</div>)}
        </Card>

        <SectionTitle>전체 현황</SectionTitle>
        <DataCard span={6} title="응시 현황" desc="가운데 = 응시율 · 미응시 = 미신청 + 신청 후 결과 없음"
          defs={["attended", "attendRate"]}
          download={{ fileName: file("응시_현황"), year, groups: segmentGroups(attend) }}>
          <div className="sf-donut-row">
            <Donut slices={attend} center={pct(total.attendRate)} caption="응시율" onPick={openSlice} />
            <Legend slices={attend} onPick={openSlice} />
          </div>
        </DataCard>
        <DataCard span={6} title="등급 구성" desc="대상자 전원 기준 · 가운데 = 전체인원 대비 취득률(취득자 ÷ 대상자)"
          defs={["acquired", "acquireRate"]} note="무등급(미응시) = 신청하지 않았거나 신청했지만 결과가 없는 사람."
          download={{ fileName: file("등급_구성"), year, groups: segmentGroups(grades) }}>
          <div className="sf-donut-row">
            <Donut slices={grades} center={pct(total.acquireRate)} caption="전체인원 대비 취득률" onPick={openSlice} />
            <Legend slices={grades} onPick={openSlice} />
          </div>
        </DataCard>

        <SectionTitle>직급별 현황</SectionTitle>
        <DataCard span={6} title="직급별 응시율" desc="응시자 ÷ 대상자 · 점선 = 전체 응시율 · 막대를 누르면 미응시자 명단"
          defs={["attendRate"]}
          download={{ fileName: file("직급별_응시율"), year, groups: rankAttendGroups(ranks) }}>
          <RateBars color={GRADE_COLOR.Advanced} mean={total.attendRate} onPick={(b) => open(b.title, b.rows)}
            bars={ranks.map((r) => ({ key: r.tier, value: r.stat.attendRate, rows: r.absentRows, title: `${r.tier} · 미응시` }))} />
        </DataCard>
        <DataCard span={6} title="직급별 응시자 대비 취득률" desc="취득자 ÷ 응시자 · 점선 = 전체 평균 · 막대를 누르면 취득자 명단"
          defs={["acquireRateOfAttended"]} note="Professional에는 리더를 포함합니다."
          download={{ fileName: file("직급별_응시자_대비_취득률"), year, groups: rankAcquireGroups(ranks) }}>
          <RateBars color={GRADE_COLOR.Advanced} mean={total.acquireRateOfAttended} onPick={(b) => open(b.title, b.rows)}
            bars={ranks.map((r) => ({ key: r.tier, value: r.stat.acquireRateOfAttended, rows: r.acquiredRows, title: `${r.tier} · 취득자` }))} />
        </DataCard>
        <DataCard span={7} title="직급별 전체인원 대비 취득률"
          desc="취득자 ÷ 대상자 · 막대 = 대상자 전원의 등급 구성(무등급에 미응시 포함) · 막대 위 = 전체인원 대비 취득률 · 점선 = 전체 평균"
          defs={["acquireRate"]}
          download={{ fileName: file("직급별_전체인원_대비_취득률"), year, groups: rankStackGroups(ranks) }}>
          <Keys items={(ranks[0]?.stack ?? []).map((s, i) => ({ label: s.label, color: PART_COLOR[STACK_PART[i]] }))} />
          <RankStack ranks={ranks} mean={total.acquireRate} onPick={open} />
        </DataCard>
        <DataCard span={5} className="sf-head-wrap" title="직급별 Target 달성" desc="응시자 중 직급 Target 등급 이상 비율 · 게이지를 누르면 Target 미달자 명단"
          actions={<TargetBox lines={targetBoxLines()} />} defs={["targetRate"]}
          download={{ fileName: file("직급별_Target_달성"), year, groups: rankTargetGroups(ranks) }}>
          <TargetGauges ranks={ranks} onPick={open} />
          <div className="sf-table-wrap sf-boxed">
            <table className="dsh-table sf-table sf-compact sf-rank-table">
              <thead><tr>{RANK_TABLE_HEAD.map((h, i) => <th key={h} className={i ? "num" : undefined}>{h}</th>)}</tr></thead>
              <tbody>{ranks.map((r) => <CellRow key={r.tier} cells={rankTableRow(r)} head={RANK_TABLE_HEAD} onPick={open} />)}</tbody>
            </table>
          </div>
        </DataCard>

        <SectionTitle>기술분야 현황</SectionTitle>
        <FieldRingsCard fields={fields} fileName={file("기술분야별_응시율_취득률")} year={year} note={assumedNote(rows, level, levelDroppedRows(yearRows, level, matches).length)} onPick={open} />
      </Grid>
    </div>
  );
}

/** 직급별 전체인원 대비 취득률: 세로 누적(아래부터 Expert · Advanced · Basic · 무등급(미응시 포함)), 취득 경계 옆에 취득률, 전체 평균 점선 */
function RankStack({ ranks, mean, onPick }: { ranks: readonly RankStat[]; mean: number | null; onPick: Open }) {
  const W = 640, H = 290, L = 44, R = 548, T = 12, B = 256;
  const y = (v: number) => B - (Math.max(0, Math.min(100, v)) / 100) * (B - T);
  const slot = (R - L) / Math.max(1, ranks.length);
  const bw = Math.min(110, slot * 0.5);
  return (
    <svg className="sf-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="직급별 전체인원 대비 취득률">
      {[0, 20, 40, 60, 80, 100].map((t) => (
        <g key={t}>
          <line x1={L} x2={R} y1={y(t)} y2={y(t)} className="sf-gridline" />
          <text x={L - 8} y={y(t) + 4} textAnchor="end" className="sf-tick">{t}%</text>
        </g>
      ))}
      {ranks.map((r, i) => {
        const cx = L + slot * (i + 0.5);
        const rateY = y(r.stat.acquireRate ?? 0);
        let acc = 0;
        return (
          <g key={r.tier}>
            {r.stack.map((s, j) => {
              const v = s.share ?? 0;
              const y0 = y(acc), y1 = y(acc + v);
              acc += v;
              if (!s.count) return null;
              const part = STACK_PART[j];
              return (
                <g key={s.key} {...pick(`${r.tier} ${s.label}`, s.rows, () => onPick(`${r.tier} · ${s.label}`, s.rows))}>
                  <rect x={cx - bw / 2} y={y1} width={bw} height={Math.max(0, y0 - y1)} fill={PART_COLOR[part]} stroke="#fff" strokeWidth={1}>
                    <title>{`${r.tier} ${s.label} ${s.count.toLocaleString()}명 (${pct(s.share)})`}</title>
                  </rect>
                  {y0 - y1 >= 15
                    ? <text x={cx} y={(y0 + y1) / 2 + 4} textAnchor="middle" className="sf-seg" fill={PART_TEXT[part]}>{s.count.toLocaleString()}</text>
                    : Math.abs((y0 + y1) / 2 - rateY) >= 14 && <text x={cx + bw / 2 + 6} y={(y0 + y1) / 2 + 4} className="sf-val">{s.count.toLocaleString()}</text>}
                </g>
              );
            })}
            <text x={cx + bw / 2 + 6} y={rateY + 4} className="sf-val">{pct(r.stat.acquireRate)}</text>
            <text x={cx} y={B + 20} textAnchor="middle" className="sf-xlabel">{r.tier}</text>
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

/** 직급별 Target 달성 반원 게이지(위 2 · 아래 1). 반원 안 = 달성률, 아래 = 직급 · 「Target Basic · 달성 n / 응시 m명」. 누르면 Target 미달자 */
function TargetGauges({ ranks, onPick }: { ranks: readonly RankStat[]; onPick: Open }) {
  const r = 46, cx = 60, cy = 56, sw = 12;
  const arc = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  return (
    <div className="sf-gauges">
      {ranks.map((s) => {
        const v = Math.max(0, Math.min(100, s.stat.targetRate ?? 0));
        return (
          <div key={s.tier} className="sf-gauge" {...pick(`${s.tier} Target 미달`, s.unmetRows, () => onPick(`${s.tier} · Target 미달`, s.unmetRows))}
            title={`응시 ${s.attendedRows.length.toLocaleString()}명 중 달성 ${s.metRows.length.toLocaleString()}명 · 미달 ${s.unmetRows.length.toLocaleString()}명`}>
            <svg viewBox="0 0 120 64" aria-hidden="true">
              <path d={arc} fill="none" stroke="#e2e5ee" strokeWidth={sw} strokeLinecap="round" pathLength={100} />
              {s.stat.targetRate !== null && v > 0 && <path d={arc} fill="none" stroke={GAUGE_COLOR} strokeWidth={sw} strokeLinecap="round" pathLength={100} strokeDasharray={`${v} 100`} />}
              <text x={cx} y={cy} textAnchor="middle" className="sf-gauge-value">{pct(s.stat.targetRate)}</text>
            </svg>
            <b>{s.tier}</b>
            <span>{gaugeCaption(s)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** KPI 타일(링 + 큰 숫자 + 분자 ÷ 분모 + 직전 대비). ⓐ Card로 감싸 오른쪽 위 [데이터 다운로드] · 아래 지표 정의를 단다(D60). 숫자 부분을 누르면 분자 명단 */
function KpiTile({ kpi: k, rows, year, fileName, color, onOpen }: { kpi: Kpi; rows: readonly MemberRow[]; year: number; fileName: string; color: string; onOpen?: () => void }) {
  const text = pct(k.value);
  const key = onOpen ? (e: KeyboardEvent<HTMLDivElement>) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } } : undefined;
  return (
    <Card span={3} className="sf-kpi" title={k.label} definition={metricLine(...KPI_DEFS[k.key])}
      download={{ fileName, year, groups: kpiGroups(k, rows) }}>
      <div className={`dsh-kpi${onOpen ? " clickable" : ""}`} onClick={onOpen} onKeyDown={key} role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined}>
        <Ring value={k.value} color={color} />
        <div className="dsh-kpi-text">
          <div className="dsh-kpi-value">{text === "-" ? "-" : text.replace("%", "")}<small>{text === "-" ? "" : "%"}</small></div>
          <div className="dsh-kpi-sub">{kpiFraction(k)}</div>
          {k.compares && <div className="dsh-kpi-sub"><Delta value={k.delta} /></div>}
        </div>
      </div>
    </Card>
  );
}
