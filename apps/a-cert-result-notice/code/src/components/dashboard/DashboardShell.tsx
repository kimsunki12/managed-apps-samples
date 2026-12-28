// 결과 대시보드 셸 (ⓐ 소유). 요청서 Ⅲ A45~A48 화면 구조 + Ⅲ-1 공통 9개.
//   왼쪽 고정 메뉴(4그룹 · 6화면) · 상단 공통 필터 바(기준 회차 = 연도, 기술분야 층위 · 기술분야 · 담당 · 팀, 필터 초기화) · 요약 줄 · 화면 머리말 · 12열 카드 그리드.
//   (신설)/(수정) 표시 · 「MS 대비」 안내 · 「MS 대비 변경 표시」 버튼은 A46에 따라 두지 않는다.
//   「AI 질문」 패널은 사용자 요청으로 다시 붙였다(J74): 오른쪽 아래에 떠 있고, 요약 줄과 같은 범위의 집계만 보낸다.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  applyFilter, divisionsOf, fieldOf, fieldOrder, inLevel, isFiltered, patchFilter, pct, resetFilter, rowMatcher, scopeLabel as scopeLabelOf, sortKeys, statOf, teamsOf,
} from "../../domain/dashboard/aggregate.ts";
import { FIELD_LEVEL_LABEL, defaultFilter, type DashData, type DashFilter, type DashScreenKey, type FieldLevel } from "../../domain/dashboard/contract.ts";
import { chatScopeLabel, chatScopeOf, type ChatResponder } from "../../domain/dashboardChat.ts";
import { UNDECIDED_FIELD } from "../../domain/fields.ts";
import { allMembersOf, latestYear, yearView, yearsOf } from "../../domain/dashboard/years.ts";
import { downloadUnitOf, narrowsUnit, unitMembers } from "../../domain/download/allMembersExport.ts";
import { liveChatResponder } from "../../data/chatLive.ts";
import { DashboardChat } from "./DashboardChat.tsx";
import { DownloadBar } from "./DownloadBar.tsx";
import { HeroSlotContext } from "./heroSlot.ts";
import { RosterModal } from "./RosterModal.tsx";
import { RosterContext, type OpenRoster, type RosterRequest } from "./rosterContext.ts";
import { CompanySummary } from "./screens/CompanySummary.tsx";
import { DivisionDetail } from "./screens/DivisionDetail.tsx";
import { FieldStatus } from "./screens/FieldStatus.tsx";
import { OrgCompare } from "./screens/OrgCompare.tsx";
import { TeamDetail } from "./screens/TeamDetail.tsx";
import { YearTrend } from "./screens/YearTrend.tsx";
import { DASH_MENU, menuItemOf, type DashScreenProps, type MenuIcon } from "./types.ts";
import "./dashboard.css";

const SCREENS: Readonly<Record<DashScreenKey, (props: DashScreenProps) => ReactNode>> = {
  summary: CompanySummary, field: FieldStatus, org: OrgCompare, division: DivisionDetail, team: TeamDetail, trend: YearTrend,
};

const ICON_PATH: Readonly<Record<MenuIcon, string>> = {
  home: "M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z",
  bars: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  building: "M4 21V3h10v18M14 8h6v13M7 7h4M7 11h4M7 15h4M2 21h20",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7.5M22 21v-1a6 6 0 0 0-4-5.6",
  trend: "M2 17l7-7 4 4 9-9M16 5h6v6",
};
function Icon({ name }: { name: MenuIcon }) {
  return <svg className="dsh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICON_PATH[name]} /></svg>;
}

export interface DashboardShellProps {
  data: DashData;
  /** 연도를 바꾸면 부른다(그 연도 자료를 읽게). 자료가 이미 있으면 바로 바뀐다 */
  onYearChange?: (year: number) => void;
  /** 읽는 중 안내(있으면 머리말 아래 띄운다) */
  loading?: string | null;
  /** 읽기 실패 · 형식 경고 */
  issues?: readonly string[];
  /** 왼쪽 메뉴 아래 자료 설명(예: 「2026년 · 분야 회차 3개」) */
  sourceLabel?: string;
  /** 고를 수 있는 연도(결과가 있는 연도). 이 밖의 연도는 최근 연도 직전 2개까지 「자료 없음」으로 보이되 고를 수 없다. 생략하면 자료 연도 */
  yearOptions?: readonly number[];
  /** 기준 연도를 밖에서 정할 때(DashboardScreen이 그 연도 자료를 읽는다). 생략하면 자료의 가장 최근 연도에서 시작한다 */
  year?: number;
  /** 「AI 질문」 응답기. 생략하면 실제 응답기(Agent 바로 부르기 → SharePoint 큐). 시험 · 시연 화면은 가짜를 넣는다 */
  chatResponder?: ChatResponder;
}

export function DashboardShell({ data, onYearChange, loading, issues = [], sourceLabel, yearOptions, year, chatResponder = liveChatResponder }: DashboardShellProps) {
  const [filter, setFilterState] = useState<DashFilter>(() => defaultFilter(year ?? latestYear(data)));
  const [screen, setScreen] = useState<DashScreenKey>("summary");
  const [roster, setRoster] = useState<(RosterRequest & { scope: string; year: number }) | null>(null);
  const [heroSlot, setHeroSlot] = useState<HTMLDivElement | null>(null);
  const [chatOpen, setChatOpen] = useState(false);

  const loadedYears = yearsOf(data);
  const selectable = [...new Set([...(yearOptions ?? []), ...loadedYears])].sort((a, b) => b - a);
  const newest = selectable[0];
  // 밖에서 정한 연도를 따른다. 정하지 않으면 처음 자료가 늦게 들어올 때 가장 최근 연도로 맞춘다
  useEffect(() => {
    if (year !== undefined) { if (year !== filter.year) setFilterState((f) => ({ ...f, year })); return; }
    if (newest !== undefined && !selectable.includes(filter.year)) setFilterState((f) => ({ ...f, year: newest }));
  }, [year, newest, selectable.join(","), filter.year]);

  const menu = menuItemOf(screen);
  const hidesOrg = !!menu.hidesOrgFilter;
  const view = useMemo(() => yearView(data, filter.year), [data, filter.year]);
  const rows = useMemo(() => applyFilter(view.rows, filter, { org: hidesOrg }), [view.rows, filter, hidesOrg]);
  const prevRows = useMemo(() => (view.prevRows ? applyFilter(view.prevRows, filter, { org: hidesOrg }) : null), [view.prevRows, filter, hidesOrg]);
  const scope = hidesOrg ? "전사" : scopeLabelOf(filter);
  // 「AI 질문」 범위: 요약 줄과 같은 rows · 같은 범위 이름. 범위가 바뀌면 대화를 새로 시작한다(key)
  const chatScope = useMemo(() => chatScopeOf(filter, hidesOrg), [filter, hidesOrg]);
  // 전 구성원 Excel(J89): 전사 요약은 전사, 담당 · 팀 대시보드는 고른 담당 · 팀의 전 구성원(대상자 + 집계 제외자). 그 밖의 화면은 없음
  const downloadUnit = downloadUnitOf(screen, filter);
  const everyone = useMemo(() => allMembersOf(view.rows, view.excluded), [view.rows, view.excluded]);

  const setFilter = useCallback((patch: Partial<DashFilter>) => {
    setFilterState((f) => patchFilter(f, patch, view.rows));
    if (patch.year !== undefined) onYearChange?.(patch.year);
  }, [view.rows, onYearChange]);
  const openRoster: OpenRoster = useCallback((req) => setRoster({ ...req, scope: req.scope ?? scope, year: req.year ?? filter.year }), [scope, filter.year]);
  const closeRoster = useCallback(() => setRoster(null), []);

  const years = [...new Set([...selectable, filter.year, ...(newest !== undefined ? [newest - 1, newest - 2] : [])])].sort((a, b) => b - a);
  const fields = sortKeys([...fieldOrder(filter.level), ...view.rows.filter((r) => inLevel(r, filter.level)).map((r) => fieldOf(r, filter.level)).filter(Boolean)], fieldOrder(filter.level), [UNDECIDED_FIELD]);
  const divisions = divisionsOf(view.rows);
  const teams = teamsOf(view.rows, filter.division);
  const stat = statOf(rows);
  const Screen = SCREENS[screen];
  const orgStep = hidesOrg ? 0 : filter.team !== null ? 2 : filter.division !== null ? 1 : 0;
  const props: DashScreenProps = {
    filter, setFilter, year: filter.year, rows, yearRows: view.rows, prevYear: view.prevYear, prevRows, data, openRoster, scopeLabel: scope,
    upToYear: data.years.filter((y) => y.year <= filter.year), matches: rowMatcher(filter, { org: hidesOrg }),
  };

  return (
    <RosterContext.Provider value={openRoster}>
      <div className="dsh-root">
        <aside className="dsh-side">
          <div className="dsh-brand">
            <span className="dsh-logo">CTS</span>
            <div><small>Contoso · 인재육성팀</small><b>기술인증제 결과 분석</b></div>
          </div>
          <nav aria-label="결과 대시보드 메뉴">
            {DASH_MENU.map((g) => (
              <div key={g.group} className="dsh-menu-group">
                <div className="dsh-menu-head">{g.group}</div>
                {g.items.map((item) => (
                  <button key={item.key} type="button" className={`dsh-menu-item${item.key === screen ? " on" : ""}`} aria-current={item.key === screen ? "page" : undefined} onClick={() => setScreen(item.key)}>
                    <Icon name={item.icon} />{item.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="dsh-side-foot">
            <b>기준 자료</b> {sourceLabel ?? `${loadedYears.map((y) => `${y}년`).join(" · ") || "없음"}`}
            <div className="dsh-muted">개인 명단은 인재육성팀 조회용입니다.</div>
          </div>
        </aside>

        <div className="dsh-main">
          <div className="dsh-filterbar">
            <label className="dsh-field"><span>기준 회차</span>
              <select value={filter.year} onChange={(e) => setFilter({ year: Number(e.target.value) })}>
                {years.map((y) => {
                  const has = selectable.includes(y);
                  return <option key={y} value={y} disabled={!has && y !== filter.year}>{y}년{y === newest ? " (현재)" : has ? "" : " (자료 없음)"}</option>;
                })}
              </select>
            </label>
            <div className="dsh-field"><span>기술분야 층위</span>
              <div className="dsh-toggle" role="group" aria-label="기술분야 층위">
                {(Object.keys(FIELD_LEVEL_LABEL) as FieldLevel[]).map((lv) => (
                  <button key={lv} type="button" className={filter.level === lv ? "on" : ""} aria-pressed={filter.level === lv} onClick={() => setFilter({ level: lv })}>{FIELD_LEVEL_LABEL[lv]}</button>
                ))}
              </div>
            </div>
            <label className="dsh-field"><span>기술분야</span>
              <select value={filter.field ?? ""} onChange={(e) => setFilter({ field: e.target.value || null })}>
                <option value="">전체 ({filter.level === "notice" ? "16개" : "27개"})</option>
                {fields.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            {!hidesOrg && <>
              <label className="dsh-field"><span>담당</span>
                <select value={filter.division ?? ""} onChange={(e) => setFilter({ division: e.target.value || null })}>
                  <option value="">전체 담당</option>
                  {divisions.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <label className="dsh-field"><span>팀</span>
                <select value={filter.team ?? ""} onChange={(e) => setFilter({ team: e.target.value || null })}>
                  <option value="">전체 팀</option>
                  {teams.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </>}
            <div className="dsh-filter-actions">
              <button type="button" className="dsh-btn" onClick={() => setFilterState(resetFilter)} disabled={!isFiltered(filter)}>필터 초기화</button>
            </div>
          </div>

          <div className="dsh-summary">
            <span>
              {filter.year}년 · 조직 <b>{scope}</b> · 기술분야 <b>{filter.field ?? `전체 ${FIELD_LEVEL_LABEL[filter.level]}`}</b>
              <i>대상 <b>{stat.target.toLocaleString()}</b>명</i>
              <i>응시 <b>{stat.attended.toLocaleString()}</b>명 ({pct(stat.attendRate)})</i>
              <i>취득 <b>{stat.acquired.toLocaleString()}</b>명 ({pct(stat.acquireRate)})</i>
            </span>
            <span className="dsh-summary-hint">그래프 · 표를 누르면 해당 인원 명단이 열립니다</span>
          </div>

          <header className="dsh-hero">
            <div>
              <div className="dsh-hero-eyebrow">기술인증제 결과 · {filter.year}년</div>
              <h1>{menu.label}</h1>
              <p>{menu.desc}</p>
              {/* 화면별 머리말 자리: 화면이 ui.tsx HeroSlot으로 채운다(예: ③ 담당 / 팀 전환, A95) */}
              <div className="dsh-hero-slot" ref={setHeroSlot} />
            </div>
            <div className="dsh-path">
              <div><b>기술분야</b>{["16개 분야", "27개 표준명", "핵심스킬", "문항"].map((s, i) => <span key={s} className={i === (filter.level === "notice" ? 0 : 1) ? "on" : ""}>{s}</span>)}</div>
              <div><b>조직</b>{["전사", "담당", "팀", "구성원"].map((s, i) => <span key={s} className={i === orgStep ? "on" : ""}>{s}</span>)}</div>
            </div>
          </header>

          {loading && <div className="dsh-banner">{loading}</div>}
          {issues.map((msg) => <div key={msg} className="dsh-banner warn">{msg}</div>)}
          {!view.rows.length && !loading && <div className="dsh-banner">{filter.year}년 결과가 없습니다. 처리 결과가 들어오면 이 연도의 모든 기술분야 · 차수를 합쳐 보여 드립니다.</div>}

          {downloadUnit && (
            <DownloadBar year={filter.year} unit={downloadUnit} allRows={unitMembers(everyone, downloadUnit)} scopedRows={applyFilter(everyone, filter)} filtered={narrowsUnit(filter, downloadUnit)} scopeLabel={[scopeLabelOf(filter), filter.field].filter(Boolean).join(" · ")} prevYearRows={view.prevRows ? allMembersOf(view.prevRows, view.prevExcluded) : null} />
          )}

          <HeroSlotContext.Provider value={heroSlot}>
            <Screen {...props} />
          </HeroSlotContext.Provider>

          {!!data.notes.length && (
            <details className="dsh-notes">
              <summary>자료 처리 안내 {data.notes.length}건</summary>
              <ul>{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </details>
          )}
        </div>
      </div>
      <DashboardChat key={chatScopeLabel(chatScope)} rows={rows} scope={chatScope} responder={chatResponder} open={chatOpen} onOpenChange={setChatOpen} />
      {roster && <RosterModal year={roster.year} scope={roster.scope} title={roster.title} rows={roster.rows} onClose={closeRoster} />}
    </RosterContext.Provider>
  );
}
