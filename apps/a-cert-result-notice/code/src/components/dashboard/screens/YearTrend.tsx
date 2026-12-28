// ⑥ 연도별 추이 (ⓓ 소유). 요청서 v2 「3_대시보드 수정 요청사항」 ⑥ A131~A134 캡처 · Contoso 회신 I8(2025 · 2026 두 연도만)
// 카드 4개: 응시율 · 취득률 추이 | 연도별 등급 구성 추이 / 등급 이동 | 기술분야별 추이(기술분야 · 조직 전환). 카드마다 [데이터 다운로드](D60)
// - 연도 묶음은 props.upToYear(기준 연도 이하, 필터 전)에서 각 연도 행에 props.matches(범위 필터)를 걸어 쓴다
// - 결과가 있는 연도(필터 전 행이 1개 이상)만 그리고, 2025년부터 기준 연도 사이에 빠진 연도는 위에 안내한다
// - 2025년이 인사 파일 25년 열로 만든 묶음(hrPrevYear.ts)이면 「현재 재직자 기준 · 16개 분야까지」를 안내하고,
//   27개 표준명으로 분야를 고르면(또는 표를 27개 표준명으로 묶으면) 그 연도를 뺀다
// - 직전 연도(기준 − 1)가 없으면 변화 · 등급 이동은 비운다(「직전 회차 없음」, A67과 같은 규칙)
// - 계산은 domain/dashboard/yearTrend.ts(ⓐ aggregate.ts 집계). 이 파일은 그리기와 클릭(명단 팝업 · CSV)만 한다
import { useState, type CSSProperties } from "react";
import { deltaText, fieldOf, fieldOrder, pct } from "../../../domain/dashboard/aggregate.ts";
import type { MemberRow, YearRows } from "../../../domain/dashboard/contract.ts";
import { hasStdLevel, hrPrevYearMeta, type HrPrevYearMeta } from "../../../domain/dashboard/hrPrevYear.ts";
import { UNMAPPED_DIVISION, UNMAPPED_TEAM } from "../../../domain/dashboard/orgMapping.ts";
import { trendYears } from "../../../domain/dashboard/pastYears.ts";
import {
  FIELD_DEFINITION, MIX_DEFINITION, MIX_ORDER, MOVE_DEFINITION, MOVE_ORDER, RATE_DEFINITION, RATE_LINES, changeText, changeTone, fieldTrend, fieldTrendCsv,
  gradeMembers, gradeMixTrend, gradeMoves, mixGroups, moveGroups, moveKindOf, pctInt, rateGroups, rateMembers, rateTrend, trendDownload,
  type FieldTrendRow, type MixGrade, type MoveKind, type RateKey,
} from "../../../domain/dashboard/yearTrend.ts";
import { ACCENT, DOWN_COLOR, GRADE_COLOR, MUTED, NOT_TAKEN_GRADE_COLOR, UP_COLOR } from "../theme.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Grid } from "../ui.tsx";
import "./yearTrend.css";

/** 표의 묶음 기준. label = 전환 버튼 글자, head = 표 첫 열 · 카드 제목 */
interface TrendAxis {
  label: string;
  head: string;
  keyOf: (r: MemberRow) => string;
  order?: readonly string[];
  last?: readonly string[];
  /** 이 묶음으로는 열을 그리지 않는 연도(27개 표준명이 없는 연도) */
  skipYears?: readonly number[];
}

type OnMembers = (title: string, rows: readonly MemberRow[], year: number) => void;

const ORG_LAST = [UNMAPPED_DIVISION, UNMAPPED_TEAM];

/** 선 · 막대 색. 캡처의 색과 같은 계열인 공통 theme 값을 쓴다 */
const LINE_COLOR: Record<RateKey, string> = {
  attendRate: GRADE_COLOR.Basic,
  acquireRate: ACCENT,
  acquireRateOfAttended: GRADE_COLOR.Expert,
};
const MIX_FILL: Record<MixGrade, string> = { 미응시: NOT_TAKEN_GRADE_COLOR, ...GRADE_COLOR };
const DARK_SEG = new Set<MixGrade>(["Advanced", "Expert"]);
const MOVE_LABEL: Record<MoveKind, string> = { up: "상승", same: "유지", down: "하락" };
const ROOT_STYLE = {
  "--yt-up": UP_COLOR, "--yt-down": DOWN_COLOR, "--yt-same": GRADE_COLOR.Expert, "--yt-accent": ACCENT, "--yt-mute": MUTED,
  "--yt-cell-up": GRADE_COLOR.Advanced,
} as CSSProperties;

const yearsText = (ys: readonly number[]) => ys.map((y) => `${y}년`).join(" · ");

/** 인사 파일 25년 열로 만든 연도 안내 */
function hrNotice(meta: HrPrevYearMeta): string {
  const base = `${meta.year}년은 인사기본사항 25년 열(응시여부 · 기술분야 · 점수 · 등급)로 만든 결과로, 현재 재직자 기준이며 16개 분야까지만 나눕니다.`;
  return meta.basis === "grade" ? `${base} 처리 결과에 25년 응시여부가 없어 25년 등급이 있는 사람을 응시로 셌습니다.` : base;
}

export function YearTrend({ year, filter, upToYear, matches, openRoster }: DashScreenProps) {
  const loaded = upToYear.filter((y) => y.rows.length > 0);
  const stdOnly = filter.level === "std";
  // 27개 표준명이 없는 연도(인사 열로 만든 2025년): 표준명 분야를 고르면 거를 수 없어 그래프 · 표에서 뺀다
  const noStd = stdOnly ? loaded.filter((y) => !hasStdLevel(y.rows)).map((y) => y.year) : [];
  const dropYear = (y: number) => filter.field !== null && noStd.includes(y);
  const { shown: allShown, missing } = trendYears(loaded.map((y) => y.year), year);
  const shown = allShown.filter((y) => !dropYear(y));
  const years: YearRows[] = shown.map((y) => ({ year: y, rows: loaded.find((b) => b.year === y)!.rows.filter(matches) }));
  const rowsOf = (y: number) => years.find((b) => b.year === y)?.rows ?? [];
  const prevYear = year - 1;
  const hasBase = allShown.includes(year);
  const hasPrev = allShown.includes(prevYear);
  // 등급 이동은 직전 연도 사람을 필터 전 전체에서 찾는다(분야 · 소속이 바뀐 사람도 잇기 위해)
  const prevLinkRows = loaded.find((y) => y.year === prevYear)?.rows ?? [];
  const hrMeta = allShown.map((y) => hrPrevYearMeta(loaded.find((b) => b.year === y)!.rows)).find((m) => m !== null) ?? null;
  const tableNoStd = stdOnly ? noStd : [];
  const onMembers: OnMembers = (title, rows, y) => openRoster({ title, rows, year: y });
  const axes: [TrendAxis, TrendAxis] = [
    { label: "기술분야", head: "기술분야", keyOf: (r) => fieldOf(r, filter.level), order: fieldOrder(filter.level), skipYears: tableNoStd },
    filter.division
      ? { label: "조직", head: "팀", keyOf: (r) => r.team, last: ORG_LAST }
      : { label: "조직", head: "담당", keyOf: (r) => r.division, last: ORG_LAST },
  ];
  const span = `${prevYear}년 → ${year}년`;

  return (
    <div className="yt-root" style={ROOT_STYLE}>
      {missing.length > 0 && (
        <div className="dsh-banner warn" role="note">
          {!hasBase
            ? `${year}년 결과가 없어 연도별 추이를 그릴 수 없습니다.`
            : `${yearsText(missing)} 결과가 아직 적재되지 않아 결과가 있는 ${yearsText(allShown)}만 그렸습니다.`}
          {hasBase && !hasPrev && ` 직전 회차(${prevYear}년) 결과가 없어 변화와 등급 이동은 비워 둡니다.`}
        </div>
      )}
      {hasBase && (hrMeta || noStd.length > 0) && (
        <div className="dsh-banner" role="note">
          {hrMeta && hrNotice(hrMeta)}
          {noStd.length > 0 && filter.field !== null && ` 27개 표준명 분야(${filter.field})로 거를 수 없어 ${yearsText(noStd)}은 빼고 그렸습니다(등급 이동은 ${year}년 사람 기준이라 그대로 보입니다).`}
          {noStd.length > 0 && filter.field === null && ` 아래 표를 27개 표준명으로 묶을 때는 ${yearsText(noStd)} 열을 뺍니다.`}
        </div>
      )}
      {hasBase && rowsOf(year).length === 0 && (
        <Grid>
          <Card><p className="yt-empty">선택한 범위에 {year}년 대상자가 없습니다. 상단 필터(기술분야 · 담당 · 팀)를 바꿔 보세요.</p></Card>
        </Grid>
      )}
      {hasBase && rowsOf(year).length > 0 && (
        <Grid>
          <Card title="응시율 · 취득률 추이" span={6} definition={RATE_DEFINITION}
            download={trendDownload(`연도별추이_응시율취득률_${year}년.csv`, () => rateGroups(years), year)}>
            <RateChart years={years} onMembers={onMembers} />
          </Card>
          <Card title="연도별 등급 구성 추이" desc="대상자 기준 · 연 1회 시행이라 회차 = 연도" span={6} definition={MIX_DEFINITION}
            download={trendDownload(`연도별추이_등급구성_${year}년.csv`, () => mixGroups(years), year)}>
            <MixChart years={years} onMembers={onMembers} />
          </Card>
          <Card title={`등급 이동 (${span})`} desc="두 회차 모두 응시한 사람 기준" span={5} definition={MOVE_DEFINITION}
            download={hasPrev ? trendDownload(`연도별추이_등급이동_${prevYear}-${year}년.csv`, () => moveGroups(gradeMoves(prevLinkRows, rowsOf(year), prevYear, year)), year) : undefined}>
            {hasPrev
              ? <Moves prevRows={prevLinkRows} curRows={rowsOf(year)} prevYear={prevYear} baseYear={year} onMembers={onMembers} />
              : <p className="yt-empty">{deltaText(null)} — {prevYear}년 결과가 적재되면 사번(없으면 이메일)으로 이어 등급 이동을 보여 줍니다.</p>}
          </Card>
          <TrendTable years={years} baseYear={year} axes={axes} onMembers={onMembers} />
        </Grid>
      )}
    </div>
  );
}

function Legend({ items }: { items: readonly { label: string; color: string }[] }) {
  return (
    <div className="yt-legend">
      {items.map((i) => <span key={i.label}><i style={{ background: i.color }} />{i.label}</span>)}
    </div>
  );
}

// ── 카드 1: 선 3개, 앞 점은 빈 원, 마지막 점은 채운 원 + 오른쪽 굵은 값 ──
const CW = 640;
const CH = 250;
const PAD = { l: 44, r: 76, t: 14, b: 30 };
const PH = CH - PAD.t - PAD.b;
const yAt = (v: number) => PAD.t + PH - (Math.max(0, Math.min(100, v)) / 100) * PH;

function YAxis({ x2 }: { x2: number }) {
  return (
    <g className="yt-axis">
      {[0, 25, 50, 75, 100].map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={x2} y1={yAt(t)} y2={yAt(t)} className={t === 0 ? "yt-base" : "yt-gridline"} />
          <text x={PAD.l - 8} y={yAt(t) + 4} textAnchor="end">{t}%</text>
        </g>
      ))}
    </g>
  );
}

/** 마지막 값 글자가 겹치지 않게 위아래로 민다 */
function spreadLabels(items: { key: string; y: number }[], gap = 14): Record<string, number> {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].y - sorted[i - 1].y < gap) sorted[i].y = sorted[i - 1].y + gap;
  const over = sorted.length ? sorted[sorted.length - 1].y - (PAD.t + PH + 4) : 0;
  if (over > 0) for (const s of sorted) s.y -= over;
  return Object.fromEntries(sorted.map((s) => [s.key, s.y]));
}

function RateChart({ years, onMembers }: { years: readonly YearRows[]; onMembers: OnMembers }) {
  const pts = rateTrend(years);
  const n = pts.length;
  const pw = CW - PAD.l - PAD.r;
  // 점이 하나뿐이면 가운데, 여럿이면 양 끝에서 조금 안쪽부터 같은 간격
  const xAt = (i: number) => PAD.l + 12 + (n <= 1 ? (pw - 24) / 2 : ((pw - 24) * i) / (n - 1));
  const last = pts[n - 1];
  const labelY = spreadLabels(RATE_LINES.flatMap((l) => (last && last.stat[l.key] !== null ? [{ key: l.key, y: yAt(last.stat[l.key]!) + 4 }] : [])));
  return (
    <>
      <Legend items={RATE_LINES.map((l) => ({ label: l.label, color: LINE_COLOR[l.key] }))} />
      <svg className="yt-svg" viewBox={`0 0 ${CW} ${CH}`} role="img" aria-label="응시율 · 취득률 추이">
        <YAxis x2={PAD.l + pw} />
        {pts.map((p, i) => <text key={p.year} className="yt-xlabel" x={xAt(i)} y={CH - 8} textAnchor="middle">{p.year}년</text>)}
        {RATE_LINES.map((l) => (
          <polyline key={l.key} fill="none" stroke={LINE_COLOR[l.key]} strokeWidth={2}
            points={pts.flatMap((p, i) => (p.stat[l.key] === null ? [] : [`${xAt(i)},${yAt(p.stat[l.key]!)}`])).join(" ")} />
        ))}
        {RATE_LINES.map((l) =>
          pts.map((p, i) => {
            const v = p.stat[l.key];
            if (v === null) return null;
            const isLast = i === n - 1;
            const num = l.key === "attendRate" ? p.stat.attended : p.stat.acquired;
            const den = l.key === "acquireRateOfAttended" ? p.stat.attended : p.stat.target;
            const who = l.key === "attendRate" ? "응시자" : "취득자";
            return (
              <g key={`${l.key}-${p.year}`} className="yt-hit" onClick={() => onMembers(`${p.year}년 ${l.label} — ${who}`, rateMembers(p.rows, l.key), p.year)}>
                <title>{`${p.year}년 ${l.label} ${pct(v)} (${num}명 / ${den}명) — 눌러서 명단 보기`}</title>
                <circle cx={xAt(i)} cy={yAt(v)} r={isLast ? 6 : 4.5} fill={isLast ? LINE_COLOR[l.key] : "#fff"} stroke={LINE_COLOR[l.key]} strokeWidth={2} />
                {isLast && <text className="yt-lastval" x={xAt(i) + 10} y={labelY[l.key]} fill={LINE_COLOR[l.key]}>{pct(v)}</text>}
              </g>
            );
          }),
        )}
      </svg>
    </>
  );
}

// ── 카드 2: 100% 누적 세로 막대 ──
function MixChart({ years, onMembers }: { years: readonly YearRows[]; onMembers: OnMembers }) {
  const mix = gradeMixTrend(years);
  const pw = CW - PAD.l - 24;
  const slot = pw / Math.max(mix.length, 1);
  const bw = Math.min(72, slot * 0.45);
  return (
    <>
      <Legend items={MIX_ORDER.map((g) => ({ label: g, color: MIX_FILL[g] }))} />
      <svg className="yt-svg" viewBox={`0 0 ${CW} ${CH}`} role="img" aria-label="연도별 등급 구성 추이">
        <YAxis x2={PAD.l + pw} />
        {mix.map((m, i) => {
          const cx = PAD.l + slot * (i + 0.5);
          let acc = 0;
          return (
            <g key={m.year}>
              {m.segs.map((s) => {
                if (!s.count || s.pct === null) return null;
                const y0 = yAt(acc + s.pct);
                const h = yAt(acc) - y0;
                acc += s.pct;
                const label = pctInt(s.count, m.target);
                return (
                  <g key={s.grade} className="yt-hit" onClick={() => onMembers(`${m.year}년 ${s.grade}`, s.rows, m.year)}>
                    <title>{`${m.year}년 ${s.grade} ${s.count}명 / 대상 ${m.target}명 (${pct(s.pct)}) — 눌러서 명단 보기`}</title>
                    <rect x={cx - bw / 2} y={y0} width={bw} height={h} fill={MIX_FILL[s.grade]} stroke="#fff" strokeWidth={1.5} />
                    {h >= 15 && label !== null && (
                      <text className={`yt-seglabel ${DARK_SEG.has(s.grade) ? "on-dark" : ""}`} x={cx} y={y0 + h / 2 + 4} textAnchor="middle">{label}%</text>
                    )}
                  </g>
                );
              })}
              <text className="yt-xlabel" x={cx} y={CH - 8} textAnchor="middle">{m.year}년</text>
            </g>
          );
        })}
      </svg>
    </>
  );
}

// ── 카드 3: 상승 · 유지 · 하락 + 직전(행) × 기준(열) 표 ──
function Moves({ prevRows, curRows, prevYear, baseYear, onMembers }: {
  prevRows: readonly MemberRow[]; curRows: readonly MemberRow[]; prevYear: number; baseYear: number; onMembers: OnMembers;
}) {
  const mv = gradeMoves(prevRows, curRows, prevYear, baseYear);
  const curOf = (pairs: readonly { cur: MemberRow }[]) => pairs.map((p) => p.cur);
  const span = `${prevYear}년 → ${baseYear}년`;
  const ex = mv.excluded;
  return (
    <>
      <div className="yt-tiles">
        {(["up", "same", "down"] as const).map((k) => (
          <button key={k} type="button" className={`yt-tile ${k}`} disabled={!mv[k].length} onClick={() => onMembers(`등급 ${MOVE_LABEL[k]} (${span})`, curOf(mv[k]), baseYear)}>
            <span className="yt-tile-h">{MOVE_LABEL[k]}</span>
            <span className="yt-tile-v"><b>{mv[k].length}</b>명</span>
          </button>
        ))}
      </div>
      <table className="yt-matrix">
        <thead>
          <tr><th>직전 ↓ / 기준 →</th>{MOVE_ORDER.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {MOVE_ORDER.map((p) => (
            <tr key={p}>
              <th>{p}</th>
              {MOVE_ORDER.map((c) => {
                const pairs = mv.cells[p][c];
                if (!pairs.length) return <td key={c} className="zero">0</td>;
                return (
                  <td key={c} className={`${moveKindOf(p, c)} yt-hit`} title={`${prevYear}년 ${p} → ${baseYear}년 ${c} ${pairs.length}명 — 눌러서 명단 보기`}
                    onClick={() => onMembers(`${prevYear}년 ${p} → ${baseYear}년 ${c}`, curOf(pairs), baseYear)}>
                    {pairs.length}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {ex.noKey + ex.notInPrev + ex.prevNotTaken + mv.linkedByEmail > 0 && (
        <p className="yt-foot">
          {baseYear}년 응시자 중 표에서 뺀 사람: {prevYear}년 결과에 없음 {ex.notInPrev}명 · {prevYear}년 미응시 {ex.prevNotTaken}명
          {ex.noKey ? ` · 사번 · 이메일 없음 ${ex.noKey}명` : ""}
          {mv.linkedByEmail ? ` (사번이 비어 이메일로 이은 사람 ${mv.linkedByEmail}명 포함)` : ""}
        </p>
      )}
    </>
  );
}

// ── 카드 4: 기술분야 · 조직별 추이 표 ──
function TrendTable({ years, baseYear, axes, onMembers }: {
  years: readonly YearRows[]; baseYear: number; axes: readonly [TrendAxis, TrendAxis]; onMembers: OnMembers;
}) {
  const [axisIdx, setAxisIdx] = useState<0 | 1>(0);
  const axis = axes[axisIdx];
  const tableYears = years.filter((b) => !axis.skipYears?.includes(b.year));
  const rows: FieldTrendRow[] = fieldTrend(tableYears, baseYear, axis.keyOf, axis.order, axis.last);
  const shownYears = tableYears.map((b) => b.year).sort((a, b) => a - b);
  const rateCell = (r: FieldTrendRow, y: number) => {
    const g = r.byYear.get(y);
    if (!g || g.stat.acquireRate === null) return <td key={y} className="num">-</td>;
    return (
      <td key={y} className="num yt-hit" title={`${y}년 ${r.key} 취득 ${g.stat.acquired}명 / 대상 ${g.stat.target}명 — 눌러서 명단 보기`}
        onClick={() => onMembers(`${y}년 ${r.key} — 취득자`, rateMembers(g.rows, "acquireRate"), y)}>
        {pct(g.stat.acquireRate)}
      </td>
    );
  };
  const change = (d: number | null) => <td className={`num yt-chg ${changeTone(d)}`}>{changeText(d)}</td>;
  const actions = (
    <div className="dsh-toggle" role="group" aria-label="표 기준">
      {axes.map((a, i) => (
        <button key={a.label} type="button" className={axisIdx === i ? "on" : ""} onClick={() => setAxisIdx(i as 0 | 1)}>{a.label}</button>
      ))}
    </div>
  );
  return (
    <Card title={`${axis.head}별 추이`} span={7} actions={actions} definition={FIELD_DEFINITION}
      download={{ fileName: `연도별추이_${axis.head}_${baseYear}년.csv`, table: () => fieldTrendCsv(rows, shownYears, baseYear, axis.head) }}>
      <div className="yt-table-wrap">
        <table className="yt-table">
          <thead>
            <tr>
              <th>{axis.head}</th>
              {shownYears.map((y) => <th key={y} className="num">전체인원 대비 취득률 {y}년</th>)}
              <th className="num">변화</th>
              <th className="num">Expert 비중 {baseYear}년</th>
              <th className="num">변화</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={shownYears.length + 4} className="yt-none">선택한 범위에 대상자가 없습니다.</td></tr>}
            {rows.map((r) => {
              const base = r.byYear.get(baseYear);
              return (
                <tr key={r.key}>
                  {base
                    ? <td className="yt-hit" title={`${baseYear}년 ${r.key} 대상 ${base.stat.target}명 — 눌러서 명단 보기`} onClick={() => onMembers(`${baseYear}년 ${r.key} — 대상자`, base.rows, baseYear)}>{r.key}</td>
                    : <td>{r.key}</td>}
                  {shownYears.map((y) => rateCell(r, y))}
                  {change(r.acquireChange)}
                  {r.expertShare === null || !base
                    ? <td className="num">-</td>
                    : (
                      <td className="num yt-hit" title={`${baseYear}년 ${r.key} Expert ${base.stat.grades.Expert}명 / 취득 ${base.stat.acquired}명 — 눌러서 명단 보기`}
                        onClick={() => onMembers(`${baseYear}년 ${r.key} — Expert`, gradeMembers(base.rows, "Expert"), baseYear)}>
                        {pct(r.expertShare)}
                      </td>
                    )}
                  {change(r.expertShareChange)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
