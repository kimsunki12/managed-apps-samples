// ⑤ 팀 대시보드 (ⓒ 소유). 11/9 v2 「2. 대시보드 수정 요청사항」 Ⅲ-2 ⑤, 카드 6개(시안 r120~r125).
// 상단에서 팀을 고르기 전에는 팀 선택 안내를 띄운다(A118). 팀 값은 공통 매핑(행의 team)만 쓴다.
// rows = 상단 필터(연도 · 기술분야 · 담당 · 팀)를 적용한 행, prevRows = 직전 연도 같은 필터 행(없으면 null → 「직전 회차 없음」.
// 27개 표준명 층위인데 직전 연도가 표준명이 빈 2025년이면 「비교하지 않음」 안내, J77).
// 계산은 ④와 같은 domain/dashboard/division.ts · memberResult.ts · orgMaturity.ts, 등급 상승은 ⑥과 같은 연결(ⓓ gradeMoves)
import { applyFilter, attendBand, fieldAssumedAt, fieldOf, fieldOrder, inLevel, METRIC_DEFINITIONS, NO_PREV_TEXT, pct, teamsOf } from "../../../domain/dashboard/aggregate.ts";
import { rankStats } from "../../../domain/dashboard/companySummary.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import { safeFileName } from "../../../domain/dashboard/csv.ts";
import { countDeltaText, promotionOf, promotionText, kpiDownloadGroups, scopeKpis } from "../../../domain/dashboard/division.ts";
import { noStdCompareText } from "../../../domain/dashboard/hrPrevYear.ts";
import { byFieldThenResult, linesCsv, memberLines } from "../../../domain/dashboard/memberResult.ts";
import { DONUT_ORDER, gradeSegments, METRIC_DEF, STACK_ORDER, type CsvTable } from "../../../domain/dashboard/orgCommon.ts";
import { fieldMaturities, maturityCsv } from "../../../domain/dashboard/orgMaturity.ts";
import { BAND_COLOR, KPI_COLOR } from "../theme.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Grid } from "../ui.tsx";
import { MaturityCard, MemberTable, RankTargetCard } from "./detailParts.tsx";
import { BarRow, ChooseOrg, defs, Donut, GradeLegend, MetricNote, NumKpi, PctValue, StackBar } from "./orgParts.tsx";
import "./orgScreens.css";

const COLS = { team: false, next: true } as const;
const tableOf = (t: CsvTable) => () => [t.header, ...t.rows];

export function TeamDetail(props: DashScreenProps) {
  const { filter, setFilter, yearRows } = props;
  if (!filter.team) {
    const pool = filter.division ? yearRows.filter((r) => r.division === filter.division) : yearRows;
    const options = teamsOf(yearRows, filter.division || null).map((key) => ({ key, count: pool.filter((r) => r.team === key).length }));
    return (
      <Grid>
        <ChooseOrg title="팀을 선택해 주세요" desc={`상단 필터에서 팀을 고르거나 아래에서 팀을 누르면 그 팀의 KPI · 직급 Target · 구성원 현황을 보여 줍니다.${filter.division ? ` (${filter.division} 소속 팀)` : ""}`}
          options={options} onPick={(key) => setFilter({ team: key })} />
      </Grid>
    );
  }
  return <TeamBody {...props} team={filter.team} />;
}

function TeamBody({ filter, year, rows, yearRows, prevYear, prevRows, upToYear, openRoster, team }: DashScreenProps & { team: string }) {
  const level = filter.level;
  const fOf = (r: MemberRow) => fieldOf(r, level);
  const order = fieldOrder(level);
  const scope = [filter.division, team, filter.field].filter(Boolean).join(" · ");
  const open = (title: string, list: readonly MemberRow[], y?: number) => openRoster({ title, scope, rows: list, year: y });
  const file = (part: string) => safeFileName(`${year}_${team}_${part}${filter.field ? `_${filter.field}` : ""}`);

  if (!rows.length) {
    return <Grid><Card title={team}><div className="dsh-empty">선택한 범위에 대상자가 없습니다.</div></Card></Grid>;
  }

  const kpi = scopeKpis(rows, prevRows);
  const kg = kpiDownloadGroups(kpi, rows);
  const prevAll = upToYear.find((y) => y.year === prevYear)?.rows ?? null;
  const promo = promotionOf(prevAll, rows, prevYear, year);
  const donut = gradeSegments(rows, DONUT_ORDER);
  const ranks = rankStats(rows);
  const mix = [
    { year, segments: gradeSegments(rows, STACK_ORDER) },
    ...(prevRows?.length ? [{ year: prevYear, segments: gradeSegments(prevRows, STACK_ORDER) }] : []),
  ];
  const companyRows = applyFilter(yearRows, filter, { org: true }).filter((r) => inLevel(r, level));
  const maturity = fieldMaturities(rows.filter((r) => inLevel(r, level)), companyRows, fOf, fOf, order);
  const lines = memberLines(rows, fOf, year, (r) => fieldAssumedAt(r, level)).sort(byFieldThenResult(order));

  const ex = kpi.expert;
  // 27개 표준명 층위에서 직전 연도가 표준명이 빈 연도(인사 열로 만든 2025년)면 「없음」이 아니라 「비교할 수 없음」(⑥과 같은 안내)
  const noStdPrev = noStdCompareText(level, prevYear, prevAll);
  const expertSub = noStdPrev
    ?? (ex.prevCount === null || ex.deltaCount === null
      ? NO_PREV_TEXT
      : `직전 회차 ${ex.prevCount.toLocaleString()}명 대비 ${countDeltaText(ex.deltaCount)}`);
  const promoSub = !promo.available ? NO_PREV_TEXT : promo.rises.length ? promotionText(promo.rises) : "상승한 구성원 없음";

  return (
    <Grid>
      {/* 1. KPI 4종 (M4 · M17 · M24 · M26) */}
      <NumKpi label={METRIC_DEFINITIONS.attendRate.label} value={<PctValue value={kpi.attend.rate} />}
        ring={{ value: kpi.attend.rate, color: BAND_COLOR[attendBand(kpi.attend.rate)] }}
        sub={`응시자 ${kpi.attend.attended.length.toLocaleString()}명 ÷ 대상자 ${kpi.attend.targets.toLocaleString()}명 · 미응시 ${kpi.attend.notTaken.length.toLocaleString()}명`}
        onClick={() => open("응시자", kpi.attend.attended)}
        download={{ fileName: file("응시율"), groups: kg.attend, year }}
        definition={METRIC_DEF.attendRate} />
      <NumKpi label="직급 Target 달성률" value={<PctValue value={kpi.target.rate} />} ring={{ value: kpi.target.rate, color: KPI_COLOR.target }}
        sub={`달성 ${kpi.target.met.length.toLocaleString()}명 ÷ 응시자 ${kpi.target.attended.toLocaleString()}명`}
        onClick={() => open("직급 Target 달성자", kpi.target.met)}
        download={{ fileName: file("직급Target달성률"), groups: kg.target, year }}
        definition={METRIC_DEF.targetRate} />
      <NumKpi label="Expert 인원" value={<>{ex.members.length.toLocaleString()}<small>명</small><em>· 취득자 중 {pct(ex.share)}</em></>}
        sub={expertSub} onClick={() => open("Expert", ex.members)}
        download={{ fileName: file("Expert인원"), groups: [{ label: "Expert", rows: ex.members }], year }}
        definition={defs(METRIC_DEF.expertCount, METRIC_DEF.prevDelta)} />
      <NumKpi label="직전 회차 대비 등급 상승" value={promo.available ? <>{promo.members.length.toLocaleString()}<small>명</small></> : "-"}
        sub={promoSub} onClick={promo.members.length ? () => open(`${prevYear}년 대비 등급 상승`, promo.members) : undefined}
        download={{ fileName: file("등급상승"), groups: promo.rises.map((g) => ({ label: `${g.from}→${g.to}`, rows: g.pairs.map((p) => p.cur) })), year }}
        definition={METRIC_DEF.promotion} />

      {/* 2. 팀 등급 구성 (도넛) */}
      <Card
        span={4}
        title="팀 등급 구성"
        desc={`팀원 ${rows.length.toLocaleString()}명 전원 · 가운데 = 전체인원 대비 취득률`}
        download={{ fileName: file("등급구성"), groups: donut.map((s) => ({ label: s.label, rows: s.members })), year }}
        definition={defs(METRIC_DEF.gradeMix, METRIC_DEF.acquireRate)}
      >
        <Donut segments={donut} center={pct(kpi.acquire.rate)} centerLabel={METRIC_DEFINITIONS.acquireRate.label} onPick={(s) => open(s.label, s.members)} />
      </Card>

      {/* 3. 직급별 Target 달성 (M17, 세로 배치) */}
      <RankTargetCard span={4} stacked ranks={ranks} fileName={file("직급별Target")} onPick={open} />

      {/* 4. 팀 등급 분포 (기준 연도 · 직전 연도 100% 막대) */}
      <Card
        span={4}
        title="팀 등급 분포"
        desc="직전 회차와 비교 · 막대 = 대상자 전원의 등급 구성"
        download={{ fileName: file("등급분포"), groups: mix.flatMap((m) => m.segments.map((s) => ({ label: `${m.year}년 · ${s.label}`, rows: s.members }))) }}
        definition={defs(METRIC_DEF.gradeMix)}
        note={<MetricNote items={["조각 숫자 = 비율(%) · 조각을 누르면 그 등급 명단"]} />}
      >
        <GradeLegend order={STACK_ORDER} />
        <div className="org-bars no-end org-team-mix">
          {mix.map((m) => (
            <BarRow key={m.year} label={`${m.year}년`}>
              <StackBar segments={m.segments} show="int" onPick={(s) => open(`${m.year}년 · ${s.label}`, s.members, m.year)} />
            </BarRow>
          ))}
          {!prevRows?.length && (
            <BarRow label={`${prevYear}년`}><div className="org-years-none org-prev-none">{noStdPrev ?? NO_PREV_TEXT}</div></BarRow>
          )}
        </div>
      </Card>

      {/* 5. 핵심스킬 성숙도 (레이더 타일을 누르면 그 기술분야 팀원 전원 명단, v2 787행) */}
      <MaturityCard
        list={maturity}
        scopeLabel={team}
        roster="members"
        desc="팀 안 기술분야별로 한눈에 · 위 = 기술분야 평균 점수 · 꼭짓점 숫자 = 핵심스킬 평균 정답률(%) · 기술분야마다 문항이 달라 통합 평균은 두지 않음"
        download={{ fileName: file("핵심스킬성숙도"), table: tableOf(maturityCsv(maturity)) }}
        onPick={open}
      />

      {/* 6. 팀 전체 구성원 현황 (미응시자 포함 전원, 기술분야 → 최종 점수 순) */}
      <Card
        title="팀 전체 구성원 현황"
        desc={`구성원 ${rows.length.toLocaleString()}명 전원 · 미응시자 포함 · 직전 연도 · 금년도 점수 · 등급과 최종 점수 · 등급`}
        download={{ fileName: file("구성원현황"), table: tableOf(linesCsv(lines, year, COLS)) }}
        definition={defs(METRIC_DEF.result, METRIC_DEF.targetStatus, METRIC_DEF.nextGrade)}
      >
        <MemberTable lines={lines} cols={COLS} year={year} open={open} />
      </Card>
    </Grid>
  );
}