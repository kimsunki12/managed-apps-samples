// ② 기술분야별 현황 (ⓑ 소유). Contoso 11/9 v2 「2. 대시보드」 Ⅲ-2 ② A81~A91 · 시안 캡처 r84~r91.
// 순서: 응시율 · 취득률(이중 고리) → 등급 분포 · 전체인원 대비 취득률 → 응시 · 취득 현황 표 → 핵심스킬 성숙도(전 분야) →
//       최저~최고점 / 응시율 × 전체인원 대비 취득률 → 점수 분포(전 분야 소형) → 기술분야 × 직급 Target 달성률.
// 16개 분야 / 27개 표준명을 바꾸면 모든 카드가 그 층위로 다시 묶인다(A82). 카드마다 지표 정의 · [데이터 다운로드](A55 · A60).
// 막대 · 칸 · 고리 · 버블 · 표 칸 · 소형 카드를 누르면 그 인원 명단(A59). 계산은 domain/dashboard/fieldStatus.ts · skillMaturity.ts.
import { useMemo } from "react";
import { pct } from "../../../domain/dashboard/aggregate.ts";
import { placeBubbleLabels, niceDomain, textWidth } from "../../../domain/chartLayout.ts";
import { segmentGroups } from "../../../domain/dashboard/cardDownload.ts";
import { targetBoxLines } from "../../../domain/dashboard/companySummary.ts";
import {
  bubbleData,
  FIELD_BAR_ORDER,
  FIELD_TABLE_HEAD,
  fieldHistograms,
  fieldStatus,
  fieldTableCsv,
  fieldTableRow,
  gradeLines,
  matrixColumns,
  matrixCsv,
  scoreRanges,
  targetMatrix,
  type FieldStat,
  type MatrixBand,
  type MatrixRow,
} from "../../../domain/dashboard/fieldStatus.ts";
import { maturityTable, skillMaturity, type FieldMaturity } from "../../../domain/dashboard/skillMaturity.ts";
import { assumedNote, levelDroppedRows, type GradePart } from "../../../domain/dashboard/segments.ts";
import { GRADE_COLOR } from "../theme.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Grid } from "../ui.tsx";
import { CellRow, DataCard, FieldRingsCard, Keys, MiniHist, PART_COLOR, PART_TEXT, pick, Radar, SkillBars, TargetBox, type Open } from "./summaryCharts.tsx";
import "./summaryField.css";

const RANGE_FILL = GRADE_COLOR.Basic;
const RANGE_MEAN = "#1f5fd6";
const BUBBLE_FILL = GRADE_COLOR.Advanced;
const MATRIX_STYLE: Readonly<Record<MatrixBand, { background: string; color: string }>> = {
  high: { background: "#2f6fdf", color: "#fff" },
  mid: { background: "#e6eefc", color: "#1a2f6b" },
  low: { background: "#fde4e4", color: "#d64545" },
};

export function FieldStatus({ rows, yearRows, matches, filter, openRoster, year, scopeLabel }: DashScreenProps) {
  const level = filter.level;
  const st = useMemo(() => fieldStatus(rows, level), [rows, level]);
  const maturity = useMemo(() => skillMaturity(rows, level), [rows, level]);
  const hists = useMemo(() => fieldHistograms(st.fields), [st]);
  const matrix = useMemo(() => targetMatrix(st.fields), [st]);
  const open: Open = (title, list) => openRoster({ title, rows: list });

  if (!rows.length) {
    return <Grid><Card title="기술분야별 현황"><div className="dsh-empty">선택한 범위에 대상자가 없습니다.</div></Card></Grid>;
  }
  const note = assumedNote(rows, level, levelDroppedRows(yearRows, level, matches).length);
  const file = (name: string) => `${name}_${year}_${scopeLabel}`;

  return (
    <div className="sf">
      <Grid>
        <FieldRingsCard fields={st.fields} fileName={file("기술분야별_응시율_취득률")} year={year} note={note} onPick={open} />

        <DataCard span={12} title="기술분야별 등급 분포 · 전체인원 대비 취득률"
          desc="막대 = 대상자 전원의 등급 구성(미응시 포함) · 막대 안 숫자 = 인원 · 왼쪽 % = 전체인원 대비 취득률"
          defs={["acquireRate", "acquired"]}
          download={{ fileName: file("기술분야별_등급_분포"), year, groups: st.fields.flatMap((s) => segmentGroups(s.bar, s.key)) }}>
          <Keys items={FIELD_BAR_ORDER.map((k) => ({ label: st.total.bar.find((b) => b.key === k)?.label ?? k, color: PART_COLOR[k] }))} />
          <GradeBars fields={st.fields} onPick={open} />
        </DataCard>

        <DataCard span={12} title="기술분야별 응시 · 취득 현황" desc="인원 단위 표 · 기술분야를 누르면 해당 대상자 명단 · 숫자 칸을 누르면 그 인원 명단"
          defs={["target", "attended", "acquired", "attendRate", "acquireRate", "acquireRateOfAttended"]} note={note}
          download={{ fileName: file("기술분야별_응시_취득_현황"), table: () => fieldTableCsv(st) }}>
          <div className="sf-table-wrap sf-boxed">
            <table className="dsh-table sf-table sf-field-table">
              <thead><tr>{FIELD_TABLE_HEAD.map((h, i) => <th key={h} className={i ? "num" : undefined}>{h}</th>)}</tr></thead>
              <tbody>{st.fields.map((s) => <CellRow key={s.key} cells={fieldTableRow(s)} head={FIELD_TABLE_HEAD} onPick={open} />)}</tbody>
              <tfoot><CellRow cells={fieldTableRow(st.total)} head={FIELD_TABLE_HEAD} onPick={open} className="sf-total" /></tfoot>
            </table>
          </div>
        </DataCard>

        <DataCard span={12} title="기술분야별 핵심스킬 성숙도"
          desc="전 기술분야 한눈에 · 위 = 기술분야 평균 점수(응시자 최종 점수 평균) · 꼭짓점 숫자 = 핵심스킬 평균 정답률(%)"
          defs={["meanScore", "skillRate"]}
          note="핵심스킬이 2개 이하인 기술분야는 레이더 대신 막대로 표시합니다. 기술분야마다 핵심스킬이 달라 분야끼리 합산하지 않습니다."
          download={{ fileName: file("기술분야별_핵심스킬_성숙도"), table: () => maturityTable(maturity) }}>
          <div className="sf-mini-grid sf-mini-4">
            {maturity.map((m) => <MaturityTile key={m.key} m={m} onPick={open} />)}
          </div>
        </DataCard>

        <DataCard span={6} title="기술분야별 최저~최고점" note="응시자만 대상." defs={["finalScore", "meanScore"]}
          download={{ fileName: file("기술분야별_최저_최고점"), year, groups: st.fields.map((s) => ({ label: s.key, rows: s.attendedRows })) }}>
          <Keys items={[
            { label: "최저~최고", color: RANGE_FILL },
            { label: "평균", color: RANGE_MEAN, shape: "dot" },
            { label: `등급 기준점 ${gradeLines().join(" · ")}`, color: "#9aa3b5", shape: "dash" },
          ]} />
          <ScoreRanges fields={st.fields} onPick={open} />
        </DataCard>
        <DataCard span={6} title="응시율 × 전체인원 대비 취득률" defs={["attendRate", "acquireRate"]}
          note="버블 크기: 응시 인원. 점선: 기술분야 값의 단순 평균. 축은 값 범위에 맞춰 0에서 시작하지 않음."
          download={{ fileName: file("응시율_전체인원_대비_취득률"), year, groups: st.fields.map((s) => ({ label: s.key, rows: s.rows })) }}>
          <Bubbles fields={st.fields} onPick={open} />
        </DataCard>

        <DataCard span={12} title="기술분야별 점수 분포" desc="응시자 최종 점수 · 20점 구간 · 막대 위 = 인원 · 막대를 누르면 해당 인원 명단"
          defs={["finalScore"]}
          download={{ fileName: file("기술분야별_점수_분포"), year, groups: hists.flatMap((h) => h.bins.map((b) => ({ label: `${h.key} · ${b.label}점`, rows: b.rows }))) }}>
          <div className="sf-mini-grid sf-mini-5">
            {hists.map((h) => (
              <div key={h.key} className="sf-mini">
                <div className="sf-mini-head"><strong>{h.key}</strong><span>응시 {h.attended.toLocaleString()}명</span></div>
                {h.attended ? <MiniHist name={h.key} bins={h.bins} onPick={open} /> : <div className="sf-mini-empty">응시자 없음</div>}
              </div>
            ))}
          </div>
        </DataCard>

        <DataCard span={12} title="기술분야 × 직급 Target 달성률" desc="응시자 중 직급 Target 등급 이상 비율 · 괄호 = 응시자 수"
          actions={<TargetBox lines={targetBoxLines()} />} defs={["targetRate"]}
          download={{ fileName: file("기술분야_직급_Target_달성률"), table: () => matrixCsv(matrix) }}>
          <TargetMatrix rows={matrix} onPick={open} />
        </DataCard>
      </Grid>
    </div>
  );
}

/** 분야별 100% 가로 누적(미응시 → 무등급 → Basic → Advanced → Expert). 이름 | 전체인원 대비 취득률 | 막대 */
function GradeBars({ fields, onPick }: { fields: readonly FieldStat[]; onPick: Open }) {
  return (
    <div className="sf-hbars">
      <div className="sf-hbar-row sf-hbar-head"><span /><b className="sf-hbar-rate">취득률</b><span /></div>
      {fields.map((s) => (
        <div key={s.key} className="sf-hbar-row">
          <span className="sf-hbar-name" title={s.key}>{s.key}</span>
          <b className="sf-hbar-rate" {...pick(`${s.key} 취득자`, s.acquiredRows, () => onPick(`${s.key} · 취득자`, s.acquiredRows))}>{pct(s.stat.acquireRate)}</b>
          <div className="sf-hbar">
            {s.bar.map((b) => {
              const share = b.share ?? 0;
              if (!b.count) return null;
              const part = b.key as GradePart;
              return (
                <div key={b.key} className="sf-hbar-seg" style={{ width: `${share}%`, background: PART_COLOR[part], color: PART_TEXT[part] }}
                  title={`${s.key} · ${b.label} ${b.count.toLocaleString()}명 (${pct(b.share)})`}
                  {...pick(`${s.key} ${b.label}`, b.rows, () => onPick(`${s.key} · ${b.label}`, b.rows))}>
                  {share >= 4 ? b.count.toLocaleString() : ""}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 성숙도 소형 카드: 분야명 · 응시 n명 · 평균 점수 알약 · 레이더(3개 이상) / 막대(2개 이하) / 없음. 누르면 그 분야 응시자 */
function MaturityTile({ m, onPick }: { m: FieldMaturity; onPick: Open }) {
  return (
    <div className="sf-mini" {...pick(`${m.key} 응시자`, m.attendedRows, () => onPick(`${m.key} · 응시자`, m.attendedRows))}>
      <div className="sf-mini-head"><strong>{m.key}</strong><span>응시 {m.attendedRows.length.toLocaleString()}명</span></div>
      {m.attendedRows.length > 0 && <div className="sf-pill">평균 점수 {m.meanText}점</div>}
      {m.shape === "radar" && <Radar skills={m.skills} />}
      {m.shape === "bars" && (
        <>
          <SkillBars skills={m.skills} />
          <div className="sf-mini-sub">핵심스킬 {m.skills.length}개 매핑 · 막대로 표시</div>
        </>
      )}
      {m.shape === "none" && <div className="sf-mini-empty">{m.attendedRows.length ? "매핑된 핵심스킬 없음" : "응시자 없음"}</div>}
    </div>
  );
}

/** 분야별 최저~최고점 막대 + 평균 점 + 등급 기준점 점선 */
function ScoreRanges({ fields, onPick }: { fields: readonly FieldStat[]; onPick: Open }) {
  const ranges = scoreRanges(fields);
  const nameW = Math.min(170, Math.max(70, ...ranges.map((r) => textWidth(r.key) * 0.95 + 8)));
  const W = 560, L = nameW, R = W - 74, rowH = 24, T = 6, H = T + ranges.length * rowH + 26;
  const x = (v: number) => L + (Math.max(0, Math.min(100, v)) / 100) * (R - L);
  if (!ranges.length) return <div className="dsh-empty">점수가 있는 응시자가 없습니다.</div>;
  return (
    <svg className="sf-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="기술분야별 최저~최고점">
      {[0, 25, 50, 75, 100].map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={T} y2={H - 22} className="sf-gridline" />
          <text x={x(t)} y={H - 6} textAnchor="middle" className="sf-tick">{t}</text>
        </g>
      ))}
      {gradeLines().map((g) => <line key={g} x1={x(g)} x2={x(g)} y1={T} y2={H - 22} className="sf-grade-line" />)}
      {ranges.map((r, i) => {
        const cy = T + i * rowH + rowH / 2;
        return (
          <g key={r.key} {...pick(`${r.key} 응시자`, r.rows, () => onPick(`${r.key} · 응시자`, r.rows))}>
            <title>{`${r.key} · 최저~최고 ${r.label} · 평균 ${r.meanText} · 응시 ${r.rows.length.toLocaleString()}명`}</title>
            <rect x={L - nameW} y={cy - rowH / 2} width={W} height={rowH} fill="transparent" />
            <text x={L - 8} y={cy + 4} textAnchor="end" className="sf-name">{r.key}</text>
            <rect x={x(r.min)} y={cy - 6} width={Math.max(3, x(r.max) - x(r.min))} height={12} rx={6} fill={RANGE_FILL} />
            <circle cx={x(r.mean)} cy={cy} r={4.5} fill={RANGE_MEAN} stroke="#fff" strokeWidth={1.5} />
            <text x={R + 10} y={cy + 4} className="sf-range-label">{r.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** 응시율(x) × 전체인원 대비 취득률(y). 버블 크기 = 응시 인원, 점선 = 분야 값의 단순 평균 */
function Bubbles({ fields, onPick }: { fields: readonly FieldStat[]; onPick: Open }) {
  const { points, meanX, meanY } = bubbleData(fields);
  if (!points.length) return <div className="dsh-empty">응시자가 있는 기술분야가 없습니다.</div>;
  const W = 560, H = 350, L = 48, R = 540, T = 28, B = 310;
  const dx = niceDomain(points.map((p) => p.x));
  const dy = niceDomain(points.map((p) => p.y));
  const x = (v: number) => L + ((v - dx.lo) / Math.max(1, dx.hi - dx.lo)) * (R - L);
  const y = (v: number) => B - ((v - dy.lo) / Math.max(1, dy.hi - dy.lo)) * (B - T);
  const maxSize = Math.max(1, ...points.map((p) => p.size));
  const placed = points.map((p) => ({ ...p, cx: x(p.x), cy: y(p.y), r: 6 + 18 * Math.sqrt(p.size / maxSize) }));
  const labels = placeBubbleLabels(placed.map(({ key, cx, cy, r }) => ({ key, cx, cy, r })), { x0: L, y0: T, x1: R, y1: B });
  return (
    <svg className="sf-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="응시율 × 전체인원 대비 취득률">
      {dx.ticks.map((t) => (
        <g key={`x${t}`}>
          <line x1={x(t)} x2={x(t)} y1={T} y2={B} className="sf-gridline" />
          <text x={x(t)} y={B + 16} textAnchor="middle" className="sf-tick">{t}%</text>
        </g>
      ))}
      {dy.ticks.map((t) => (
        <g key={`y${t}`}>
          <line x1={L} x2={R} y1={y(t)} y2={y(t)} className="sf-gridline" />
          <text x={L - 6} y={y(t) + 4} textAnchor="end" className="sf-tick">{t}%</text>
        </g>
      ))}
      {meanX !== null && <line x1={x(meanX)} x2={x(meanX)} y1={T} y2={B} className="sf-mean" />}
      {meanY !== null && <line x1={L} x2={R} y1={y(meanY)} y2={y(meanY)} className="sf-mean" />}
      {[...placed].sort((a, b) => b.r - a.r).map((p) => (
        <circle key={p.key} cx={p.cx} cy={p.cy} r={p.r} fill={BUBBLE_FILL} fillOpacity={0.3} stroke={BUBBLE_FILL} strokeWidth={1.2}
          {...pick(p.key, p.rows, () => onPick(p.key, p.rows))}>
          <title>{`${p.key} · 응시율 ${pct(p.x)} · 전체인원 대비 취득률 ${pct(p.y)} · 응시 ${p.size.toLocaleString()}명`}</title>
        </circle>
      ))}
      {placed.map((p) => {
        const at = labels.get(p.key);
        return at ? <text key={p.key} x={at.x} y={at.y} textAnchor={at.anchor} className="sf-bubble-label">{p.key}</text> : null;
      })}
      <text x={R} y={B + 32} textAnchor="end" className="sf-axis-title">응시율 →</text>
      <text x={L - 40} y={T - 14} className="sf-axis-title">↑ 전체인원 대비 취득률</text>
    </svg>
  );
}

/** 기술분야 × 직급 Target 달성률. 칸 = 「달성률 (응시자 수)」, 누르면 그 칸의 응시자 */
function TargetMatrix({ rows: matrix, onPick }: { rows: readonly MatrixRow[]; onPick: Open }) {
  const columns = matrixColumns();
  return (
    <div className="sf-table-wrap sf-boxed">
      <table className="dsh-table sf-matrix sf-field-table">
        <thead>
          <tr>
            <th>기술분야</th>
            {columns.map((c) => <th key={c.key} className="num">{c.key}</th>)}
          </tr>
        </thead>
        <tbody>
          {matrix.map((m) => (
            <tr key={m.key}>
              <td>{m.key}</td>
              {m.cells.map((c) => {
                const col = columns.find((k) => k.key === c.tier);
                const p = pick(`${m.key} ${c.tier} 응시자`, c.attendedRows, () => onPick(`${m.key} · ${c.tier} 응시자`, c.attendedRows));
                return (
                  <td key={c.tier} className={`num sf-cell${p ? " pick" : ""}`} style={c.band ? MATRIX_STYLE[c.band] : undefined}
                    title={c.attendedRows.length ? `${m.key} · ${col?.key ?? c.tier}(Target ${col?.target ?? ""}) · 달성 ${c.metRows.length.toLocaleString()} / 응시 ${c.attendedRows.length.toLocaleString()}명` : undefined} {...p}>
                    {c.attendedRows.length ? <>{pct(c.rate)} <span className="sf-n">({c.attendedRows.length.toLocaleString()})</span></> : "–"}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
