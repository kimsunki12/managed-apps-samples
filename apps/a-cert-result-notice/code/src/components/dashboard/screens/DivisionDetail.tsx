// ④ 담당 대시보드 (ⓒ 소유). 11/9 v2 「2. 대시보드 수정 요청사항」 Ⅲ-2 ④, 카드 8개(시안 r107~r114).
// 상단에서 담당을 고르기 전에는 담당 선택 안내를 띄운다(A107). 담당 · 팀 값은 공통 매핑(행의 division · team)만 쓴다.
// rows = 상단 필터(연도 · 기술분야 · 담당 · 팀)를 적용한 행. 계산은 domain/dashboard/division.ts · memberResult.ts · orgMaturity.ts,
// 응시 · 취득 · 등급 집계는 공통 aggregate.ts(statOf) · ① rankStats · ③ orgCompare 함수를 그대로 써서 다른 화면과 인원이 같다.
// 카드마다 지표 정의와 [데이터 다운로드](화면 집계와 같은 인원)를 둔다. 막대 · 칸 · 행을 누르면 그 인원 명단
import { useState } from "react";
import { applyFilter, attendBand, divisionsOf, fieldAssumedAt, fieldOf, fieldOrder, inLevel, METRIC_DEFINITIONS, NO_PREV_TEXT, pct, sortKeys } from "../../../domain/dashboard/aggregate.ts";
import { rankStats } from "../../../domain/dashboard/companySummary.ts";
import type { MemberRow } from "../../../domain/dashboard/contract.ts";
import { safeFileName } from "../../../domain/dashboard/csv.ts";
import { pageOf, kpiDownloadGroups, scopeKpis, yearGradeMix, yearMixCsv } from "../../../domain/dashboard/division.ts";
import { noStdCompareText } from "../../../domain/dashboard/hrPrevYear.ts";
import { byResultDesc, filterLines, linesCsv, memberLines, RESULT_GRADE_OPTIONS, type ResultGradeKey } from "../../../domain/dashboard/memberResult.ts";
import { DONUT_ORDER, gradeSegments, METRIC_DEF, STACK_ORDER, type CsvTable } from "../../../domain/dashboard/orgCommon.ts";
import { ORG_STATUS_COLUMNS, orgGradeBars, orgGradeParts, orgGroups, orgStatusCsv, orgStatusTable } from "../../../domain/dashboard/orgCompare.ts";
import { UNASSIGNED_ORG } from "../../../domain/dashboard/orgMapping.ts";
import { fieldMaturities, maturityCsv } from "../../../domain/dashboard/orgMaturity.ts";
import { BAND_COLOR, KPI_COLOR } from "../theme.ts";
import type { DashScreenProps } from "../types.ts";
import { Card, Delta, Grid } from "../ui.tsx";
import { MaturityCard, MemberTable, RankTargetCard, YearMixChart } from "./detailParts.tsx";
import { BarRow, ChooseOrg, defs, Donut, GradeLegend, MetricNote, NumKpi, Pager, PctValue, StackBar, StatusRow } from "./orgParts.tsx";
import "./orgScreens.css";

const ORG_OPTIONS = { last: [UNASSIGNED_ORG] };
const COLS = { team: true, next: false } as const;
const tableOf = (t: CsvTable) => () => [t.header, ...t.rows];

export function DivisionDetail(props: DashScreenProps) {
  const { filter, setFilter, yearRows } = props;
  if (!filter.division) {
    const options = divisionsOf(yearRows).map((key) => ({ key, count: yearRows.filter((r) => r.division === key).length }));
    return (
      <Grid>
        <ChooseOrg title="담당을 선택해 주세요" desc="상단 필터에서 담당을 고르거나 아래에서 담당을 누르면 그 담당의 KPI · 팀별 분포 · 구성원 진단 결과를 보여 줍니다."
          options={options} onPick={(key) => setFilter({ division: key })} />
      </Grid>
    );
  }
  return <DivisionBody {...props} division={filter.division} />;
}

function DivisionBody({ filter, year, rows, yearRows, prevYear, prevRows, upToYear, matches, openRoster, division }: DashScreenProps & { division: string }) {
  const [team, setTeam] = useState("");
  const [field, setField] = useState("");
  const [grade, setGrade] = useState<ResultGradeKey | "">("");
  const [query, setQuery] = useState("");
  const [pageNo, setPage] = useState(1);

  const level = filter.level;
  const fOf = (r: MemberRow) => fieldOf(r, level);
  const order = fieldOrder(level);
  const scope = [division, filter.team, filter.field].filter(Boolean).join(" · ");
  const open = (title: string, list: readonly MemberRow[], y?: number) => openRoster({ title, scope, rows: list, year: y });
  const file = (part: string) => safeFileName(`${year}_${division}${filter.team ? `_${filter.team}` : ""}_${part}${filter.field ? `_${filter.field}` : ""}`);

  if (!rows.length) {
    return <Grid><Card title={division}><div className="dsh-empty">선택한 범위에 대상자가 없습니다.</div></Card></Grid>;
  }

  const kpi = scopeKpis(rows, prevRows);
  const kg = kpiDownloadGroups(kpi, rows);
  const donut = gradeSegments(rows, DONUT_ORDER);
  const ranks = rankStats(rows);
  const teams = orgGroups(rows, (r) => r.team, ORG_OPTIONS);
  const teamBars = orgGradeBars(teams);
  const status = orgStatusTable(teams, rows, "팀");
  const years = yearGradeMix(upToYear, matches);
  const companyRows = applyFilter(yearRows, filter, { org: true }).filter((r) => inLevel(r, level));
  const maturity = fieldMaturities(rows.filter((r) => inLevel(r, level)), companyRows, fOf, fOf, order);

  const lines = memberLines(rows, fOf, year, (r) => fieldAssumedAt(r, level)).sort(byResultDesc);
  const shown = filterLines(lines, { team, field, grade: grade || undefined, query });
  const page = pageOf(shown, pageNo);
  const teamOptions = teams.map((t) => t.key);
  const fieldOptions = sortKeys(lines.map((l) => l.field).filter(Boolean), order);
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  const ex = kpi.expert;
  // 27개 표준명 층위에서 직전 연도가 표준명이 빈 연도(인사 열로 만든 2025년)면 「없음」이 아니라 「비교할 수 없음」(⑥과 같은 안내)
  const noStdPrev = noStdCompareText(level, prevYear, upToYear.find((y) => y.year === prevYear)?.rows);
  const expertPrev = noStdPrev
    ? <> · {noStdPrev}</>
    : ex.prevShare !== null
      ? <> · 직전 {pct(ex.prevShare)} 대비 <Delta value={ex.deltaPp} /></>
      : <> · {prevRows ? "직전 연도 취득자 없음" : NO_PREV_TEXT}</>;

  return (
    <Grid>
      {/* 1. KPI 4종 (M4 · M17 · M24 · M25 · M12) */}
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
      <NumKpi label="취득자 중 Expert 비중" value={<><PctValue value={ex.share} /><em>· {ex.members.length.toLocaleString()}명</em></>}
        sub={<>Expert {ex.members.length.toLocaleString()}명 ÷ 취득자(Basic 이상) {ex.acquired.toLocaleString()}명{expertPrev}</>}
        onClick={() => open("Expert", ex.members)}
        download={{ fileName: file("Expert비중"), groups: kg.expert, year }}
        definition={defs(METRIC_DEF.expertShare, METRIC_DEF.prevDelta)} />
      <NumKpi label={METRIC_DEFINITIONS.acquireRate.label} value={<PctValue value={kpi.acquire.rate} />} ring={{ value: kpi.acquire.rate, color: KPI_COLOR.acquire }}
        sub={`취득자 ${kpi.acquire.acquired.length.toLocaleString()}명 ÷ 대상자 ${kpi.acquire.targets.toLocaleString()}명`}
        onClick={() => open("취득자(Basic 이상)", kpi.acquire.acquired)}
        download={{ fileName: file("전체인원대비취득률"), groups: kg.acquire, year }}
        definition={METRIC_DEF.acquireRate} />

      {/* 2. 담당 등급 구성 (도넛) */}
      <Card
        span={4}
        title="담당 등급 구성"
        desc="대상자 전원 · 가운데 = 전체인원 대비 취득률"
        download={{ fileName: file("등급구성"), groups: donut.map((s) => ({ label: s.label, rows: s.members })), year }}
        definition={defs(METRIC_DEF.gradeMix, METRIC_DEF.acquireRate)}
      >
        <Donut segments={donut} center={pct(kpi.acquire.rate)} centerLabel={METRIC_DEFINITIONS.acquireRate.label} onPick={(s) => open(s.label, s.members)} />
      </Card>

      {/* 3. 직급별 Target 달성 (M17) */}
      <RankTargetCard span={8} ranks={ranks} fileName={file("직급별Target")} onPick={open} />

      {/* 4. 팀별 등급 분포 (막대 = 대상자 전원 등급 구성, 오른쪽 = 전체인원 대비 취득률) */}
      <Card
        title="팀별 등급 분포"
        desc="막대 = 대상자 전원의 등급 구성 · 오른쪽 = 전체인원 대비 취득률 (기술분야마다 문항이 달라 팀 통합 평균 점수는 두지 않음)"
        download={{ fileName: file("팀별등급분포"), groups: orgGradeParts(teamBars), year }}
        definition={defs(METRIC_DEF.gradeMix, METRIC_DEF.acquireRate, METRIC_DEF.acquired)}
        note={<MetricNote items={["조각 숫자 = 인원(명)", "막대 조각을 누르면 그 등급 명단 · 오른쪽 %를 누르면 취득자 명단"]} />}
      >
        <GradeLegend order={STACK_ORDER} />
        <div className="org-bars">
          {teamBars.map((b) => (
            <BarRow key={b.key} label={b.key}>
              <StackBar segments={b.segments} onPick={(s) => open(`${b.key} · ${s.label}`, s.members)} />
              <button type="button" className="org-rate-link org-bar-end" title={`${b.key} · 취득자 ${b.acquired.length.toLocaleString()}명 ÷ 대상자 ${b.targets.toLocaleString()}명`}
                onClick={() => open(`${b.key} · 취득자(Basic 이상)`, b.acquired)}>{pct(b.acquireRate)}</button>
            </BarRow>
          ))}
        </div>
      </Card>

      {/* 5. 팀별 응시 · 취득 현황 (② 기술분야별 · ③ 조직별 표와 같은 열) */}
      <Card
        title="팀별 응시 · 취득 현황"
        desc="기술분야별 · 조직별 응시 · 취득 현황과 같은 열 · 행을 누르면 해당 팀 대상자 명단"
        download={{ fileName: file("팀별응시취득현황"), table: () => orgStatusCsv(status) }}
        definition={defs(METRIC_DEF.target, METRIC_DEF.attended, METRIC_DEF.acquired, METRIC_DEF.attendRate, METRIC_DEF.acquireRate, METRIC_DEF.acquireRateOfAttended)}
      >
        <div className="org-table-wrap">
          <table className="dsh-table org-status org-plain">
            <thead><tr><th>팀</th>{ORG_STATUS_COLUMNS.map((h) => <th key={h} className="num">{h}</th>)}</tr></thead>
            <tbody>
              {[...status.rows, status.total].map((cells, i) => (
                <StatusRow key={cells[0].text} cells={cells} head={status.head} total={i === status.rows.length} open={open} />
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 6. 연도별 등급 구성 추이 (자료가 있는 연도만) */}
      <Card
        title="연도별 등급 구성 추이"
        desc="담당 대상자 기준 · 연 1회 시행이라 회차 = 연도 · Expert 비중 변화 확인"
        download={{ fileName: file("연도별등급구성"), table: () => yearMixCsv(years) }}
        definition={defs(METRIC_DEF.gradeMix)}
        note={years.length < 2 ? <MetricNote items={[`${noStdPrev ?? NO_PREV_TEXT} · 자료가 있는 연도만 표시`]} /> : undefined}
      >
        <YearMixChart years={years} onPick={open} />
      </Card>

      {/* 7. 핵심스킬 성숙도 (기술분야별 소형 레이더) */}
      <MaturityCard
        list={maturity}
        scopeLabel={division}
        desc="담당 안 기술분야별로 한눈에 · 위 = 기술분야 평균 점수 · 꼭짓점 숫자 = 핵심스킬 평균 정답률(%) · 기술분야마다 문항이 달라 통합 평균은 두지 않음"
        download={{ fileName: file("핵심스킬성숙도"), table: tableOf(maturityCsv(maturity)) }}
        onPick={open}
      />

      {/* 8. 구성원 진단 결과 (최종 점수 순, 15명씩) */}
      <Card
        title={`${division} 구성원 진단 결과`}
        desc={`구성원 ${rows.length.toLocaleString()}명 전원 중 ${shown.length.toLocaleString()}명 표시 · 최종 점수 순 · 직전 연도 · 금년도 점수 · 등급과 최종 점수 · 등급`}
        actions={(
          <div className="org-tools">
            <select aria-label="팀" value={team} onChange={(e) => reset(setTeam)(e.target.value)}>
              <option value="">팀 전체</option>
              {teamOptions.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select aria-label="기술분야" value={field} onChange={(e) => reset(setField)(e.target.value)}>
              <option value="">기술분야 전체</option>
              {fieldOptions.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <select aria-label="최종 등급" value={grade} onChange={(e) => reset(setGrade)(e.target.value as ResultGradeKey | "")}>
              <option value="">최종 등급 전체</option>
              {RESULT_GRADE_OPTIONS.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
            <input type="search" aria-label="이름 · 사번 검색" placeholder="이름 · 사번 검색" value={query} onChange={(e) => reset(setQuery)(e.target.value)} />
          </div>
        )}
        download={{ fileName: file("구성원진단결과"), table: tableOf(linesCsv(shown, year, COLS)) }}
        definition={defs(METRIC_DEF.result, METRIC_DEF.targetStatus)}
      >
        <MemberTable lines={page.items} cols={COLS} year={year} open={open} />
        <Pager page={page} onPage={setPage} />
      </Card>
    </Grid>
  );
}