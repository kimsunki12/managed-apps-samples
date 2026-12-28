// 결과 대시보드 통합(ⓐ 셸 + ⓑ~ⓔ 화면): 머리말 자리 · Target 배지 색 · 메뉴 설명 · 다운로드 바 하나.
// .tsx는 노드에서 렌더하지 않으므로 글로 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DASH_MENU_ITEMS, menuItemOf } from "../src/components/dashboard/types.ts";

const read = (file: string) => readFileSync(new URL(`../src/components/dashboard/${file}`, import.meta.url), "utf8");
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

test("A95: ③ 담당 / 팀 전환은 머리말 안 자리(HeroSlot)에 있고, 머리말 아래 띠에는 없다", () => {
  const shell = code("DashboardShell.tsx");
  const hero = shell.slice(shell.indexOf('<header className="dsh-hero">'), shell.indexOf("</header>"));
  assert.match(hero, /className="dsh-hero-slot" ref=\{setHeroSlot\}/, "셸 머리말 안에 화면별 자리");
  assert.match(shell, /<HeroSlotContext\.Provider value=\{heroSlot\}>\s*<Screen /);
  const org = code("screens/OrgCompare.tsx");
  const bar = org.slice(org.indexOf("const unitBar"), org.indexOf("if (!rows.length)"));
  assert.match(bar, /<HeroSlot>[\s\S]*aria-label="비교 단위"[\s\S]*<\/HeroSlot>/);
  assert.ok(menuItemOf("org").hidesOrgFilter, "③은 상단 담당 · 팀 필터를 숨긴다");
});

test("「보완 필요」 배지는 TO-BE 캡처(r127) 색: 주황 글씨 · 살구색 바탕, 「양호」는 초록", () => {
  const css = read("dashboard.css");
  assert.match(css, /\.dsh-target\.short \{ background: #fdf0d9; color: #b76b00; \}/);
  assert.match(css, /\.dsh-target\.ok \{ background: #e2f4ea; color: #16834c; \}/);
});

test("머리말 「기술분야 / 조직」 단계 표시: 화살표는 칸 테두리 밖, 칸과 칸 사이 빈 곳에 그린다(칸 안 겹침 없음) · 칸은 줄바꿈 없이 한 줄", () => {
  const css = read("dashboard.css");
  const rule = (sel: string) => {
    const at = css.indexOf(`${sel} {`);
    assert.ok(at >= 0, sel);
    return css.slice(at, css.indexOf("}", at));
  };
  const px = (s: string, prop: string) => Number(new RegExp(`(?:^|[;{ ])${prop}: (\\d+)px`).exec(s)?.[1]);
  const chip = rule(".dsh-path span");
  assert.match(chip, /position: relative;/, "화살표 위치 기준은 칸");
  assert.match(chip, /white-space: nowrap;/);
  assert.match(chip, /flex: none;/, "좁은 폭에서 칸이 줄어 글자가 접히지 않게");
  assert.match(chip, /padding: 4px 10px; border: 1px solid #dfe3ee; border-radius: 999px; color: #4b5563;/, "칸 크기 · 색은 그대로");
  const arrow = rule(".dsh-path span + span::before");
  assert.match(arrow, /content: "→";/);
  assert.match(arrow, /position: absolute;/);
  assert.match(arrow, /right: calc\(100% \+ 1px\);/, "칸 왼쪽 테두리(1px) 바깥에서 끝난다");
  assert.doesNotMatch(arrow, /margin/, "예전처럼 칸 안쪽에 음수 여백으로 끌어당기지 않는다");
  // 화살표 상자 폭 = 칸 사이 빈 곳(줄 gap + 칸 왼쪽 여백)
  assert.equal(px(arrow, "width"), px(rule(".dsh-path > div"), "gap") + px(rule(".dsh-path span + span"), "margin-left"));
  assert.match(rule(".dsh-path span.on"), /background: #1f5fd6; border-color: #1f5fd6; color: #fff; font-weight: 700;/, "선택 표시는 그대로");
});

test("② 기술분야별 현황 머리말은 핵심스킬을 말하지 않는다 (Ⅲ-3 11: ②에는 스킬 카드가 없다)", () => {
  assert.doesNotMatch(menuItemOf("field").desc, /핵심스킬/);
  assert.equal(DASH_MENU_ITEMS.length, 6);
});

test("다운로드 바는 ⓔ의 관리자 전용 Excel 하나: 셸은 DownloadBar를 한 번만 놓고, 예전 CSV(기술인증제_전체구성원_연도)는 없다", () => {
  const shell = code("DashboardShell.tsx");
  assert.equal(shell.match(/<DownloadBar /g)?.length, 1);
  assert.doesNotMatch(shell, /saveCsv|rowsCsv|dsh-download/);
  const bar = code("DownloadBar.tsx");
  assert.match(bar, /allMembersXlsx\(/);
  assert.match(bar, /if \(!state\.access\.isAdmin\) return null;/);
  assert.doesNotMatch(bar, /saveCsv|기술인증제_전체구성원_/);
  for (const screen of ["CompanySummary", "FieldStatus", "OrgCompare", "DivisionDetail", "TeamDetail", "YearTrend"]) {
    assert.doesNotMatch(code(`screens/${screen}.tsx`), /<DownloadBar|dsh-download/, screen);
  }
});

test("J89: 셸은 전사 요약 · 담당 대시보드 · 팀 대시보드(담당 · 팀을 골랐을 때)에 다운로드 바를 놓고, 단위 전 구성원 · 「현재 범위만」을 넘긴다", () => {
  const shell = code("DashboardShell.tsx");
  assert.match(shell, /const downloadUnit = downloadUnitOf\(screen, filter\);/);
  assert.match(shell, /const everyone = useMemo\(\(\) => allMembersOf\(view\.rows, view\.excluded\)/, "대상자 + 집계 제외자");
  const bar = shell.slice(shell.indexOf("{downloadUnit && ("), shell.indexOf("/>", shell.indexOf("<DownloadBar ")));
  assert.ok(bar.startsWith("{downloadUnit && ("), "단위가 있을 때만 그린다");
  assert.match(bar, /unit=\{downloadUnit\}/);
  assert.match(bar, /allRows=\{unitMembers\(everyone, downloadUnit\)\}/);
  assert.match(bar, /scopedRows=\{applyFilter\(everyone, filter\)\}/);
  assert.match(bar, /filtered=\{narrowsUnit\(filter, downloadUnit\)\}/);
  assert.doesNotMatch(shell, /screen === "summary" && \(\s*<DownloadBar/, "전사 요약 전용 조건은 없앴다");
});

test("J106: 다운로드 바 버튼은 긴 설명 글에 밀려 줄지 않는다(글자가 버튼 밖으로 넘치지 않음) · 한 줄에 안 들어가면 버튼 칸이 다음 줄로 내려간다", () => {
  const css = read("dashboard.css");
  const rule = (sel: string) => {
    const at = css.indexOf(`${sel} {`);
    assert.ok(at >= 0, sel);
    return css.slice(at, css.indexOf("}", at));
  };
  assert.match(rule(".dsh-download"), /flex-wrap: wrap;/, "좁으면 버튼 칸이 다음 줄로");
  assert.match(rule(".dsh-download-text"), /flex: 1 1 360px;/, "설명 글이 남는 폭을 쓰되 한 줄 판단은 360px 기준");
  assert.match(rule(".dsh-download-actions"), /flex: none;/, "버튼 칸은 줄지 않는다");
  assert.match(rule(".dsh-download-actions"), /flex-wrap: wrap;/, "버튼 둘이 안 들어가면 버튼끼리 줄바꿈");
  assert.match(rule(".dsh-download-actions .dsh-btn"), /flex: none;/, "버튼 자체도 줄지 않는다");
  assert.match(rule(".dsh-btn"), /white-space: nowrap;/, "버튼 글자는 한 줄 그대로");
});