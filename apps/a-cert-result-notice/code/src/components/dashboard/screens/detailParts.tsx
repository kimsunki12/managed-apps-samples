// ④ 담당 · ⑤ 팀 대시보드가 함께 쓰는 카드 (ⓒ 소유). 11/9 v2 시안 r109 · r122(직급별 Target), r112(연도별 등급 구성), r113 · r124(핵심스킬 성숙도),
// r114 · r125(구성원 표). 숫자 글자는 domain 쪽(pct · pctInt · tenthText · formatScore)에서 만든 것만 쓴다
import type { ReactNode } from "react";
import { pct } from "../../../domain/dashboard/aggregate.ts";
import { rankTableRow, type RankStat } from "../../../domain/dashboard/companySummary.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import type { CardDownload } from "../../../domain/dashboard/csv.ts";
import { gaugeCaption, rankTargetCsv, RANK_TARGET_HEAD, type YearMix } from "../../../domain/dashboard/division.ts";
import { scoreCell, type LineColumns, type MemberLine } from "../../../domain/dashboard/memberResult.ts";
import { METRIC_DEF, STACK_ORDER } from "../../../domain/dashboard/orgCommon.ts";
import type { FieldMaturity, MaturityAxis } from "../../../domain/dashboard/orgMaturity.ts";
import { pctInt } from "../../../domain/dashboard/yearTrend.ts";
import { Card, GradeBadge, TargetBadge } from "../ui.tsx";
import { defs, GradeLegend, MetricNote } from "./orgParts.tsx";
import { gradeFill, gradeInk } from "./orgStyle.ts";

export type Open = (title: string, rows: readonly MemberRow[], year?: number) => void;

// ── 직급별 Target 달성 (게이지 3개 + 표) ──
const GW = 150;
const GR = 54;
const GS = 16;
const GCX = GW / 2;
const GCY = GR + GS / 2 + 2;
const GAUGE_COLOR = "#1f8a4c";

function Gauge({ rank, onPick }: { rank: RankStat; onPick: Open }) {
  const v = Math.max(0, Math.min(100, rank.stat.targetRate ?? 0));
  const angle = Math.PI - (Math.PI * v) / 100;
  const arc = (a: number) => `M ${GCX - GR} ${GCY} A ${GR} ${GR} 0 0 1 ${GCX + GR * Math.cos(a)} ${GCY - GR * Math.sin(a)}`;
  const attended = rank.attendedRows.length;
  return (
    <button type="button" className="org-gauge" disabled={!attended} onClick={() => onPick(`${rank.tier} · Target 미달 (${rank.target} 미만)`, rank.unmetRows)}
      title={attended ? `${rank.tier} 응시 ${attended.toLocaleString()}명 중 Target 미달 ${rank.unmetRows.length.toLocaleString()}명` : "응시자 없음"}>
      <svg width={GW} height={GCY + 4} viewBox={`0 0 ${GW} ${GCY + 4}`} aria-hidden="true">
        <path d={arc(0)} fill="none" stroke="#e3e6ee" strokeWidth={GS} strokeLinecap="round" />
        {rank.stat.targetRate !== null && v > 0 && <path d={arc(angle)} fill="none" stroke={GAUGE_COLOR} strokeWidth={GS} strokeLinecap="round" />}
        <text x={GCX} y={GCY - 2} textAnchor="middle" fontSize={22} fontWeight={800} fill="#1c2333">{pct(rank.stat.targetRate)}</text>
      </svg>
      <b>{rank.tier}</b>
      <small>{gaugeCaption(rank)}</small>
    </button>
  );
}

export function RankTargetCard({ span, ranks, stacked, fileName, onPick }: { span: number; ranks: readonly RankStat[]; stacked?: boolean; fileName: string; onPick: Open }) {
  return (
    <Card
      span={span}
      className={stacked ? "org-rank-stacked" : undefined}
      title="직급별 Target 달성"
      desc="응시자 중 직급 Target 등급 이상 비율 · 게이지를 누르면 Target 미달자 명단"
      actions={<div className="org-target-box"><span>Target 등급</span><span>Jr.Specialist · Specialist = Basic</span><span>Professional(리더 포함) = Advanced</span></div>}
      download={{ fileName, table: () => rankTargetCsv(ranks) }}
      definition={defs(METRIC_DEF.targetRate, METRIC_DEF.target, METRIC_DEF.attendRate, METRIC_DEF.acquireRate)}
    >
      <div className="org-gauges org-gauges-fit">{ranks.map((r) => <Gauge key={r.tier} rank={r} onPick={onPick} />)}</div>
      <div className="org-table-wrap">
        <table className="dsh-table org-plain org-status">
          <thead><tr>{RANK_TARGET_HEAD.map((h, i) => <th key={h} className={i ? "num" : undefined}>{h}</th>)}</tr></thead>
          <tbody>
            {ranks.map((r) => {
              const [name, ...cells] = rankTableRow(r);
              return (
                <tr key={r.tier} className="clickable" onClick={() => onPick(`${r.tier} · 대상자`, name.rows)}>
                  <td>{name.text}</td>
                  {cells.map((c, i) => (
                    <td key={RANK_TARGET_HEAD[i + 1]} className={`num${c.rows.length ? " link" : ""}`}
                      onClick={c.rows.length ? (e) => { e.stopPropagation(); onPick(`${r.tier} · ${RANK_TARGET_HEAD[i + 1]}`, c.rows); } : undefined}>{c.text}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ── 연도별 등급 구성 추이 (100% 누적 세로 막대, 칸 안 정수 %) ──
export function YearMixChart({ years, onPick }: { years: readonly YearMix<MemberRow>[]; onPick: Open }) {
  return (
    <>
      <GradeLegend order={STACK_ORDER} />
      <div className="org-years">
        <div className="org-years-axis">{[0, 25, 50, 75, 100].map((v) => <span key={v} style={{ bottom: `${v}%` }}>{v}%</span>)}</div>
        <div className="org-years-plot">
          {years.map((y) => (
            <div key={y.year} className="org-years-col">
              {y.segments.filter((s) => s.count > 0).map((s) => {
                const h = (s.count / y.targets) * 100;
                return (
                  <button key={s.grade} type="button" style={{ height: `${h}%`, background: gradeFill(s.grade), color: gradeInk(s.grade) }}
                    title={`${y.year}년 · ${s.label} ${s.count.toLocaleString()}명 (${pct(s.share)})`} onClick={() => onPick(`${y.year}년 · ${s.label}`, s.members, y.year)}>
                    {h >= 6 ? `${pctInt(s.count, y.targets)}%` : ""}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="org-years-labels">{years.map((y) => <span key={y.year}>{y.year}년</span>)}</div>
      </div>
    </>
  );
}

// ── 핵심스킬 성숙도 (기술분야별 소형 레이더, 한 줄 4개) ──
const RW = 300;
const RH = 236;
const RCX = RW / 2;
const RCY = 118;
const RR = 66;
const RINGS = [20, 40, 60, 80, 100];

function wrapName(text: string, max = 9): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + " " + w).length <= max) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  return lines.length > 2 ? [lines[0], `${lines.slice(1).join(" ").slice(0, max - 1)}…`] : lines;
}

function MiniRadar({ fm, scopeLabel, onPick }: { fm: FieldMaturity<MemberRow>; scopeLabel: string; onPick: Open }) {
  const axes = fm.axes;
  const n = axes.length;
  const angleOf = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const at = (i: number, v: number) => {
    const r = (Math.max(0, Math.min(100, v)) / 100) * RR;
    return [RCX + r * Math.cos(angleOf(i)), RCY + r * Math.sin(angleOf(i))] as const;
  };
  const poly = (val: (i: number) => number) => axes.map((_, i) => at(i, val(i)).join(",")).join(" ");
  const pick = (a: MaturityAxis<MemberRow>) => onPick(`${fm.field} · ${a.skill} (${scopeLabel} 응시자)`, a.members);
  return (
    <svg className="org-svg org-radar org-mini-radar" viewBox={`0 0 ${RW} ${RH}`} role="img" aria-label={`${fm.field} 핵심스킬 성숙도`}>
      {RINGS.map((v) => <polygon key={v} className="ring" points={poly(() => v)} />)}
      {axes.map((_, i) => { const [x, y] = at(i, 100); return <line key={i} className="ring" x1={RCX} y1={RCY} x2={x} y2={y} />; })}
      {axes.some((a) => a.company.rate !== null) && <polygon className="company" points={poly((i) => axes[i].company.rate ?? 0)} />}
      <polygon className="team" points={poly((i) => axes[i].value.rate ?? 0)} />
      {axes.map((a, i) => {
        const cos = Math.cos(angleOf(i));
        const sin = Math.sin(angleOf(i));
        const [lx, ly] = at(i, 100);
        const nx = lx + cos * 16;
        const ny = ly + sin * 16;
        const anchor = Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end";
        const lines = wrapName(a.skill);
        const y0 = ny - (sin < -0.2 ? (lines.length - 1) * 13 : sin > 0.2 ? -6 : ((lines.length - 1) * 13) / 2) + 4;
        const [vx, vy] = at(i, a.value.rate ?? 0);
        const tip = `${a.skill} · ${scopeLabel} ${a.text} (응시 ${a.members.length.toLocaleString()}명) · 전사 ${a.companyText}`;
        return (
          <g key={a.skill} className="org-mini-axis" onClick={(e) => { e.stopPropagation(); pick(a); }}>
            <text className="axis-name" x={nx} y={y0} textAnchor={anchor}>
              {lines.map((l, k) => <tspan key={k} x={nx} dy={k ? 13 : 0}>{l}</tspan>)}
              <title>{tip}</title>
            </text>
            <circle cx={vx} cy={vy} r={3.5}><title>{tip}</title></circle>
            <text className="val" x={vx + cos * 2} y={vy - 7} textAnchor="middle">{a.text}</text>
          </g>
        );
      })}
    </svg>
  );
}

function MiniBars({ fm, scopeLabel, onPick }: { fm: FieldMaturity<MemberRow>; scopeLabel: string; onPick: Open }) {
  return (
    <div className="org-mini-bars">
      {fm.axes.map((a) => (
        <button key={a.skill} type="button" onClick={(e) => { e.stopPropagation(); onPick(`${fm.field} · ${a.skill} (${scopeLabel} 응시자)`, a.members); }}
          title={`${a.skill} · ${scopeLabel} ${a.text} · 전사 ${a.companyText}`}>
          <span className="name">{a.skill}</span>
          <span className="track">
            <i style={{ width: `${Math.max(0, Math.min(100, a.value.rate ?? 0))}%` }} />
            {a.company.rate !== null && <em style={{ left: `${Math.max(0, Math.min(100, a.company.rate))}%` }} />}
          </span>
          <b>{a.text}</b>
        </button>
      ))}
    </div>
  );
}

/** 레이더 타일 명단: 「attended」 = 제목을 누르면 그 분야 응시자(④ 담당), 「members」 = 타일 어디를 눌러도 그 분야 팀원 전원(미응시 포함, ⑤ 팀 · v2 787행) */
export type MaturityRoster = "attended" | "members";

export const maturityNoteItems = (roster: MaturityRoster): string[] => [
  "괄호 = 같은 기술분야 전사 평균 점수",
  "점선 = 같은 기술분야 전사 성숙도",
  roster === "members"
    ? "레이더 타일을 누르면 그 기술분야 팀원 명단(미응시 포함, 응시 여부 표시) · 꼭짓점을 누르면 그 스킬 정답률이 있는 응시자 명단"
    : "레이더 제목을 누르면 그 기술분야 응시자 명단 · 꼭짓점을 누르면 그 스킬 정답률이 있는 응시자 명단",
];

export function MaturityCard({ list, scopeLabel, desc, download, onPick, roster = "attended", memberLabel = "팀원" }: {
  list: readonly FieldMaturity<MemberRow>[]; scopeLabel: string; desc: string; download: CardDownload; onPick: Open;
  roster?: MaturityRoster; memberLabel?: string;
}) {
  const tileOpen = (fm: FieldMaturity<MemberRow>) => roster === "members"
    ? onPick(`${fm.field} · ${scopeLabel} ${memberLabel}`, fm.members)
    : onPick(`${fm.field} · ${scopeLabel} 응시자`, fm.attended);
  return (
    <Card
      title="핵심스킬 성숙도"
      desc={desc}
      download={download}
      definition={defs(METRIC_DEF.maturity, METRIC_DEF.fieldScore)}
      note={(
        <MetricNote
          items={maturityNoteItems(roster)}
          extra="기술분야마다 핵심스킬이 달라 분야 간 합산 · 비교는 하지 않습니다. 이번 회차에 문항이 없는(미매핑) 핵심스킬은 축에서 뺍니다."
        />
      )}
    >
      <div className="org-legend">
        <span><i style={{ background: "#1f5fd6" }} />{scopeLabel} 응시자 평균</span>
        <span><i className="dash" />같은 기술분야 전사 평균</span>
      </div>
      {list.length ? (
        <div className="org-mini-grid">
          {list.map((fm) => (
            <section key={fm.field} className={roster === "members" ? "org-mini org-mini-click" : "org-mini"}
              title={roster === "members" ? `누르면 ${fm.field} ${memberLabel} ${fm.members.length.toLocaleString()}명 명단` : undefined}
              onClick={roster === "members" ? () => tileOpen(fm) : undefined}>
              <header>
                <button type="button" className="org-link org-mini-title" onClick={(e) => { e.stopPropagation(); tileOpen(fm); }}>{fm.field}</button>
                <small>{roster === "members"
                  ? `${memberLabel} ${fm.members.length.toLocaleString()}명 · 응시 ${fm.attended.length.toLocaleString()}명`
                  : `응시 ${fm.attended.length.toLocaleString()}명`}</small>
              </header>
              <div className="org-mini-avg">
                <span>평균 점수 {fm.avg.text}점</span>
                <small>(전사 {fm.companyAvg.text}점)</small>
              </div>
              {fm.shape === "radar" && <MiniRadar fm={fm} scopeLabel={scopeLabel} onPick={onPick} />}
              {fm.shape === "bars" && <MiniBars fm={fm} scopeLabel={scopeLabel} onPick={onPick} />}
              {fm.shape === "none" && <div className="dsh-empty">핵심스킬 정답률 자료가 없습니다.</div>}
            </section>
          ))}
        </div>
      ) : <div className="dsh-empty">이 범위에 응시자가 없습니다.</div>}
    </Card>
  );
}

// ── 구성원 표 (④ 진단 결과 · ⑤ 전체 구성원 현황) ──
export function MemberTable({ lines, cols, year, open, empty = "조건에 맞는 구성원이 없습니다." }: {
  lines: readonly MemberLine[]; cols: LineColumns; year: number; open: Open; empty?: ReactNode;
}) {
  const p = year - 1;
  const span = 12 + (cols.team ? 1 : 0) + (cols.next ? 1 : 0);
  return (
    <div className="org-table-wrap">
      <table className="dsh-table org-members">
        <thead>
          <tr>
            <th>이름</th>{cols.team && <th>팀</th>}<th>기술분야</th><th>직급</th><th>{year}년 응시</th>
            <th className="num">{p}년 점수</th><th className="num">{p}년 등급</th><th className="num">{year}년 점수</th><th className="num">{year}년 등급</th>
            <th className="num">최종 점수</th><th className="num">최종 등급</th><th className="center">직급 Target</th>
            {cols.next && <th className="num">다음 등급까지</th>}<th className="num">가점</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.member.key} className="clickable" onClick={() => open(l.member.name, [l.member])}>
              <td className="org-name">{l.member.name}{l.member.empNo && <span className="org-emp">{l.member.empNo}</span>}</td>
              {cols.team && <td>{l.team}</td>}
              <td>{l.field}{l.fieldAssumed && <span className="org-assumed" title="기술분야를 임시 규칙으로 배정했습니다(배정 기준 확정 전)">임시</span>}</td>
              <td>{l.rank}</td>
              <td>{l.attended ? "응시" : <span className="org-pill">미응시</span>}</td>
              <td className="num">{scoreCell(l.result.prevScore)}</td>
              <td className="num">{l.result.prevGrade ? <GradeBadge grade={l.result.prevGrade} /> : "-"}</td>
              <td className="num">{scoreCell(l.result.curScore)}</td>
              <td className="num">{l.result.curGrade ? <GradeBadge grade={l.result.curGrade} /> : "-"}</td>
              <td className="num org-name" title={l.basisText || undefined}>{scoreCell(l.result.resultScore)}</td>
              <td className="num" title={l.basisText || undefined}>{l.result.resultGrade ? <GradeBadge grade={l.result.resultGrade} /> : "-"}</td>
              <td className="center" title={l.target ? `${l.member.targetGrade} 이상` : "금년 미응시자는 판정하지 않음"}>
                <TargetBadge met={l.target === null ? null : l.target === "양호"} />
              </td>
              {cols.next && <td className="num">{l.next}</td>}
              <td className="num">{l.bonus}</td>
            </tr>
          ))}
          {!lines.length && <tr><td colSpan={span} className="dsh-empty">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
