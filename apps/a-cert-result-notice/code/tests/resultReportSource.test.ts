import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { GRADE_FLOOR, GRADE_ORDER } from "../src/domain/certRules.ts";
import { GRADE_BANDS } from "../src/domain/reportLayout.ts";
import { buildGrowthPath } from "../src/domain/growthPath.ts";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (...p: string[]) => readFileSync(join(src, ...p), "utf8");
const report = read("components", "ResultReport.tsx");
const css = read("components", "resultReport.css");
const pdf = read("data", "renderReportPdf.tsx");
const fontFile = join(src, "assets", "fonts", "BrandSans_600.woff2");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
}

/** WOFF2 안의 cmap(format 4)에서 글리프가 있는 코드포인트를 모은다. cmap은 변환 없이 들어 있어 brotli만 풀면 읽힌다 */
function woff2Codepoints(file: Buffer): Set<number> {
  assert.equal(file.toString("latin1", 0, 4), "wOF2");
  let pos = 48;
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = file[pos++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("UIntBase128 오류");
  };
  let cmapAt = 0;
  let cmapLength = 0;
  let offset = 0;
  for (let i = 0, n = file.readUInt16BE(12); i < n; i++) {
    const flags = file[pos++];
    const tag = flags & 0x3f;
    if (tag === 0x3f) pos += 4;
    const origLength = base128();
    const transformed = tag === 10 || tag === 11 ? flags >> 6 !== 3 : flags >> 6 !== 0;
    const length = transformed ? base128() : origLength;
    if (tag === 0) [cmapAt, cmapLength] = [offset, length];
    offset += length;
  }
  const cmap = brotliDecompressSync(file.subarray(pos, pos + file.readUInt32BE(20))).subarray(cmapAt, cmapAt + cmapLength);
  const u16 = (o: number) => cmap.readUInt16BE(o);
  const covered = new Set<number>();
  for (let t = 0; t < u16(2); t++) {
    const sub = cmap.readUInt32BE(4 + t * 8 + 4);
    if (u16(sub) !== 4) continue;
    const segs = u16(sub + 6) / 2;
    const end = sub + 14;
    const first = end + segs * 2 + 2;
    const delta = first + segs * 2;
    const range = delta + segs * 2;
    for (let s = 0; s < segs; s++) {
      const [last, startCode, idDelta, idRangeOffset] = [u16(end + 2 * s), u16(first + 2 * s), u16(delta + 2 * s), u16(range + 2 * s)];
      for (let c = startCode; c <= last && c < 0xffff; c++) {
        const g = idRangeOffset === 0 ? c : u16(range + 2 * s + idRangeOffset + 2 * (c - startCode));
        if (g !== 0 && ((g + idDelta) & 0xffff) !== 0) covered.add(c);
      }
    }
  }
  return covered;
}

test("결과지에 문의처·발행일·종합 진단·자리표시 문구가 없다 (4-2 · 4-3 · 6-1)", () => {
  for (const word of ["문의", "발행일", "인재육성팀", "11.XX", "종합 진단", "준비 중", "분야 밖으로의 성장", "다음 한 걸음", "전문위원", "objectionDeadline"])
    assert.ok(!report.includes(word), `ResultReport.tsx에 「${word}」가 있다`);
});

test("결과지는 푸터와 03 소제목을 모델 값으로 그리고, 03② 데이터가 없으면 섹션을 그리지 않는다", () => {
  assert.match(report, /<footer className="rr-foot">\{REPORT_FOOTER\}<\/footer>/);
  // 카드 문구집 v7.2 「공통 문구」 시트
  for (const text of ["현재 기술분야에서는 이렇게 성장할 수 있습니다", "전문가 성장 Track", "성장 가이드", "유관 기술분야로도 이렇게 넓혀 갈 수 있습니다",
    "기술분야 설명", "주요 업무 예시", "지금의 경험과 맞닿은 점", "※ 소개된 기술분야는 참고용 안내입니다."]) assert.ok(report.includes(text), text);
  // v6의 Path 표시·유형 칩·옛 소제목은 쓰지 않는다
  for (const old of ["Path {p.path}", "p.chip", "titleNote", "프로젝트 예시", "추천 배경", "경력 개발 경로(심화)", "경력 개발 경로(확장)"]) assert.ok(!report.includes(old), old);
  assert.match(css, /\.rr-related\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.ok(report.includes("{m.relatedPaths && ("));
  assert.ok(report.includes("(edit || m.growthGuide)"));
});

// 3-5: 시안(2026-10-29)의 배지는 「{연도}년 역량평가 반영」이고 각주 머리는 「*」다.
// Contoso 11/9 시트 1-3: 태그 · 각주 문구는 Case별로 domain/reportCaseView.ts가 정하고, 모양은 components/ReportCaseParts.tsx가 그린다
test("추이 배지는 배치 연도를 넣은 「{연도}년 역량평가 반영」이고 각주는 「*」로 시작한다 (3-5)", () => {
  const parts = read("components", "ReportCaseParts.tsx");
  const caseView = read("domain", "reportCaseView.ts");
  assert.ok(report.includes("<TrendTag t={t} hatched={m.competencyHatched} />"));
  assert.ok(report.includes("<CompFootnote text={cv.footnote} hatched={m.competencyHatched} mark={cv.footnoteMark} fields={phraseFields} />"));
  assert.ok(caseView.includes("export const reflectedTagText = (year: number): string => `${year}년 역량평가 반영`;"));
  assert.ok(caseView.includes("tag: t.reflected ? reflectedTagText(ctx.year) : null"), "반영 태그 연도는 배치 연도");
  assert.ok(caseView.includes('export const FOOTNOTE_BASIC = "역량평가에는 직전년도와 올해 기술인증 등급 중 더 높은 등급이 반영됩니다.";'));
  // J102: 알약은 TrendFlag가 그리고(카드 폭에 맞춤), 글은 t.tag 그대로다
  assert.ok(parts.includes("<TrendFlag text={t.tag} className={`rr-trend-flag${") && parts.includes("<em ref={ref} className={className}>{text}{veiled && <HatchVeil />}</em>"));
  // E-1(Contoso 11/17): 미대상 사유 각주(「※」)는 빗금 없이 읽혀야 하므로, 빗금은 기본 각주(「*」)에만 덮는다
  assert.ok(parts.includes('const veiled = hatched && mark === "*";'));
  assert.ok(parts.includes('<p className={`rr-comp-principle${veiled ? " hatched" : ""}`}>{mark} <SentenceText text={text} fields={fields} />'));
  for (const old of ["반영 원리", ">역량평가 반영<"]) assert.ok(!report.includes(old) && !parts.includes(old), `옛 문구가 남았다: ${old}`);
  assert.doesNotMatch(css, /\.rr-comp-principle\s+b/);
  // 배지는 반영 열의 윗 테두리에 걸쳐 그린다
  assert.match(css, /\.rr-trend-col\.reflected\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.rr-trend-flag\s*\{[^}]*position:\s*absolute[^}]*border-radius:\s*999px/);
});

// 4-1: 최종 시안(1029)의 헤더 배너. 모양은 Playwright 나란히 비교로 맞췄고, 이 검사는 그 모양을 만드는 마크업·CSS 값이 흩어지지 않게 묶는다
test("헤더는 시안의 둥근 그라데이션 배너와 이름 흰 카드다 (4-1)", () => {
  const head = report.slice(report.indexOf('<header className="rr-head">'), report.indexOf("</header>"));
  assert.ok(head.length > 100 && head.includes("rr-logo"));
  assert.ok(head.includes('<h1><span className="rr-nowrap">{m.year} 기술인증제</span> <span className="rr-nowrap">결과 보고서</span></h1>'));
  // 부제는 바이브 대상만 한 줄로 단다 (시안은 일반 결과지에 부제가 없다)
  assert.ok(head.includes('{m.isVibe && <div className="rr-sub">본 진단 + 바이브코딩 진단 통합 결과</div>}'));
  assert.ok(!head.includes("본 진단 결과"));
  // 이름은 카드 왼쪽, 직급 · 기술분야 / 응시차수는 오른쪽 정보 칸
  assert.ok(head.includes('<div className="rr-person-name">{m.name}<small>님</small></div>'));
  // 기술분야 칸은 Case별 표시(reportCaseView)가 정한다: B 계열은 「주 기술분야 / 응시 분야」 병기 (Contoso 11/9 시트 1-3)
  assert.ok(head.includes("<dt>직급</dt><dd>{m.rank}</dd><dt>기술분야</dt><dd>{cv.headerField}</dd>"));
  assert.ok(head.includes("<dt>응시차수</dt><dd>{m.roundLabel}</dd>"));
  assert.ok(head.indexOf("rr-person-name") < head.indexOf("rr-person-info"));

  const rule = (selector: string) => {
    const found = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    assert.ok(found, `CSS 규칙 없음: ${selector}`);
    return found[1].replace(/\s+/g, " ");
  };
  const banner = rule(".rr-head");
  assert.match(banner, /background:\s*linear-gradient\(90deg,\s*#123a8e,\s*#1e55bb\)/);
  assert.match(banner, /border-bottom:\s*3px solid #f3aa10/);
  assert.match(banner, /border-radius:\s*8px/);
  assert.match(banner, /margin:\s*0 24px/);
  // PDF 캡처는 flex + border-box 요소의 폭을 고정한다(renderReportPdf). 배너·카드는 내용 폭으로 펴져야 해 border-box를 쓰지 않는다
  for (const selector of [".rr-head", ".rr-person", ".rr-person-name", ".rr-person-info"]) assert.doesNotMatch(rule(selector), /box-sizing/, selector);
  assert.match(rule(".rr-sheet"), /padding:\s*12px 0 16px/);
  const card = rule(".rr-person");
  assert.match(card, /background:\s*#fff/);
  assert.match(card, /border-radius:\s*9px/);
  assert.match(rule(".rr-person-name"), /border-right:\s*1px solid/);
  assert.doesNotMatch(css, /\.rr-person\s+(dt|dd)\b/, "옛 .rr-person dt/dd 규칙이 남았다");
  // 결과지는 글자를 줄여 한 쪽에 밀어 넣지 않고 넘치면 다음 쪽으로 넘긴다 (Contoso 실데이터 2026-11-06 → v14)
  assert.ok(!pdf.includes("pdfFitWidth") && pdf.includes("pdfPageSlices(") && !pdf.includes("pdfPageBreaks"));
});

// 4-4: 등급 막대의 칸 폭과 구간 글자. 시안 PNG를 눈으로 대조해 끝낸 항목이라 지금까지 소스 시험이 없었다 (통합이 더함)
// J109(Contoso 11/30 메일 2-①)에서 시작점만(0~ / 60~ / 75~ / 90~) 쓰게 했으나, J113(Contoso 12/2 메일 3번)부터 최종점수가 반올림한 정수라
// 범위(0~59 / 60~74 / 75~89 / 90~100)로 되돌렸다. 바이브 대상 여부와 상관없이 같다. 03 ① 계단 글자(아래 시험)는 J109 그대로다
test("등급 막대는 등급 하한(0 · 60 · 75 · 90)에서 칸 폭을 정하고, 구간 글자는 바이브 대상 여부와 상관없이 「0~59 · 60~74 · 75~89 · 90~100」이다 (4-4 · J113)", () => {
  assert.deepEqual(GRADE_ORDER.map((g) => [g, GRADE_FLOOR[g]]), [["무등급", 0], ["Basic", 60], ["Advanced", 75], ["Expert", 90]]);
  const start = report.indexOf('<div className="rr-bar-track">');
  assert.ok(start > 0, "등급 막대 칸을 그리는 줄이 없다");
  const track = report.slice(start, report.indexOf("</section>", start));
  for (const text of [
    "{GRADE_BANDS.map(({ grade: g, index: i, from, to, label }) => (",
    "style={{ flexGrow: to - from }}",
    "<small>{label}</small>",
  ]) assert.ok(track.includes(text), text);
  assert.ok(!track.includes("m.isVibe"), "구간 글자가 바이브 대상 여부로 갈린다");
  assert.deepEqual(GRADE_BANDS.map((b) => [b.grade, b.to - b.from, b.label]),   [["무등급", 60, "0~59"], ["Basic", 15, "60~74"], ["Advanced", 15, "75~89"], ["Expert", 10, "90~100"]]);
  });

  // J109(Contoso 11/30 메일 2-②): 03 ① 성장경로 계단은 등급 막대와 같은 시작점 기준이다. 계단 글자는 buildGrowthPath의 range를 그대로 그린다
  test("03 ① 성장경로 계단 구간 글자는 「0점~ · 60점~ · 75점~ · 90점~」이고 옛 「~59점」은 없다 (J109)", () => {
    assert.ok(report.includes("<div><b>{st.grade}</b><small>{st.range}</small></div>"), "계단 칸이 range를 그리지 않는다");
    assert.ok(!report.includes("~59"));
    for (const grade of GRADE_ORDER)
      assert.deepEqual(buildGrowthPath({ field: "PM", grade }).steps.map((s) => s.range), ["0점~", "60점~", "75점~", "90점~"]);
});

// Contoso 11/9 시트 2 No.2: ▼ 꼭짓점이 점수 위치를 가리키고(글자는 ▼ 오른쪽), 위치는 본인 등급 칸 안의 비율이다
test("등급 막대 ▼는 본인 등급 칸 안에서 꼭짓점으로 점수 위치를 가리키고, 점수 글자는 ▼ 오른쪽에 붙는다 (시트 2 No.2)", () => {
  assert.ok(report.includes("const point = gradeBarPoint(m.finalScore, m.grade);"));
  assert.ok(report.includes('<div className={`rr-bar-pointer${pointerFlip ? " flip" : ""}`} style={{ left: pointerLeft }}><i aria-hidden="true" /><span>{m.finalScoreText}점</span></div>'));
  // 옛 방식: 「▼ 62.6점」 글자 전체를 가운데 맞추고 양 끝 26px 안쪽으로 고정했다
  assert.ok(!report.includes("▼ {m.finalScoreText}점</div>") && !report.includes("clamp(26px"));
  const rule = (selector: string) => (css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "").replace(/\s+/g, " ");
  assert.match(rule(".rr-bar-pointer"), /width:\s*0;/);
  assert.doesNotMatch(rule(".rr-bar-pointer"), /translateX/);
  assert.match(rule(".rr-bar-pointer i"), /left:\s*calc\(-1 \* var\(--tip\)\)/);
  assert.match(rule(".rr-bar-pointer i"), /border-left:\s*var\(--tip\) solid transparent; border-right:\s*var\(--tip\) solid transparent/);
  assert.match(rule(".rr-bar-pointer span"), /left:\s*calc\(var\(--tip\) \+ 2px\)/);
  assert.match(rule(".rr-bar-pointer.flip span"), /right:\s*calc\(var\(--tip\) \+ 2px\)/);
});

// Contoso 11/9 시트 2 No.3: 산식 상자는 ① 항목명(2줄 칸) ② 점수 ③ 근거 3단 고정이라, 항목명이 1줄이어도 점수·근거가 같은 높이에 온다
test("점수 산출식 상자는 항목명 2줄 칸 · 점수 · 근거 3단이고 「+」·「=」는 점수 높이에 맞춘다 (시트 2 No.3)", () => {
  const rule = (selector: string) => (css.match(new RegExp(`(?:^|\\n|\\}\\s*)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "").replace(/\s+/g, " ");
  assert.match(rule(".rr-formula"), /--f-label:\s*26px; --f-num:\s*26px;/);
  assert.match(rule(".rr-f"), /display:\s*grid; grid-template-rows:\s*var\(--f-label\) var\(--f-num\) auto;/);
  assert.match(rule(".rr-f span"), /align-self:\s*end;.*line-height:\s*13px;/);
  assert.match(rule(".rr-f b"), /line-height:\s*var\(--f-num\)/);
  assert.match(rule(".rr-f small"), /align-self:\s*start;/);
  // 옛 방식: 「+」·「=」를 상자 세로 가운데에 두어 점수 숫자보다 아래에 왔다
  assert.doesNotMatch(rule(".rr-formula i"), /align-self:\s*center/);
  assert.match(rule(".rr-formula i"), /margin-top:\s*calc\(5px \+ var\(--f-label\)\); line-height:\s*var\(--f-num\);/);
  // 일반 양식(기술인증제 본 진단점수 + 자격증 가점 = 최종점수)도 같은 rr-f 상자를 쓴다. 이름은 Contoso 11/10 회신(J82)이고 좁으면 「기술인증제 / 본 진단점수」로만 줄을 바꾼다
  assert.ok(report.includes('<div className="rr-f"><span>{MAIN_SCORE_LABEL_LINES[0]} <span style={{ whiteSpace: "nowrap" }}>{MAIN_SCORE_LABEL_LINES[1]}</span></span><b>{m.mainRawText}</b><small>(100점 만점)</small></div>'));
  assert.ok(!report.includes("본 진단 점수<"));
  // J98: 100점에서 잘렸을 때만 점수 아래 「(최대 100점)」 (시안 Case D). J113: 아니면 「(소수점 첫째자리 반올림)」(같은 small 칸 · 같은 높이)
  assert.ok(report.includes('<div className="rr-f total"><span>최종점수</span><b>{m.finalScoreText}</b>{m.scoreCapped ? <small>(최대 100점)</small> : m.scoreRounded && <small>(소수점 첫째자리 반올림)</small>}</div>'));
  assert.match(rule(".rr-f.total small"), /color:\s*rgba\(255,255,255,\.82\)/);
  // J113(Contoso 12/2 메일 4번): 03 제목 · ① · ②는 한 묶음(data-pdf-group="growth")이라 PDF 쪽 경계에서 통째로 다음 쪽에 넘긴다
  assert.equal(report.match(/data-pdf-group="growth"/g)?.length, 3);
  assert.ok(report.includes('<h2 className="rr-sec" data-pdf-group="growth"><span>03</span>성장경로 가이드</h2>'));
});

// Contoso 11/9 시트 2 No.4: 막대 색은 reportLayout의 trendBarColor(등급, 반영 여부) 한 곳에서 고른다. Case별 반영 연도는 모델 reflected 값만 바꾸면 된다
test("연도별 점수 추이 막대는 trendBarColor(t.grade, t.reflected)로 칠하고 CSS에 옛 등급 무관 색이 남지 않는다 (시트 2 No.4)", () => {
  assert.ok(report.includes("background: trendBarColor(t.grade, t.reflected)"));
  assert.ok(!/\.rr-trend-bar\s*\{[^}]*background/.test(css) && !css.includes(".rr-trend-col.reflected .rr-trend-bar"));
  assert.ok(!/#c9d6f5|#eef1f7/i.test(css));
  assert.match(css, /\.rr-trend-track\s*\{[^}]*background:\s*#f0f2f6/);
});

// Contoso 11/9 시트 2 No.5: 등급별 반영 기준 4줄은 모두 한 줄(등급명 왼쪽 · 「→ 점수 (척도)」 오른쪽)이고 줄 높이·글자 크기가 같다
test("등급별 반영 기준 줄은 한 줄로 양끝 맞춤이고 줄마다 같은 높이·글자 크기다 (시트 2 No.5)", () => {
  const rows = css.match(/\.rr-comp-rule div\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rows, /display:\s*flex;\s*justify-content:\s*space-between;/);
  assert.match(rows, /white-space:\s*nowrap;/);
  assert.match(rows, /font-size:\s*10px;\s*line-height:\s*15px;/);
  // 옛 방식: 1fr auto 1fr 3칸이라 셋째 칸이 좁아 「2점 (개선필요)」가 두 줄로 접혔다
  assert.ok(!css.includes("grid-template-columns:1fr auto 1fr"));
  assert.ok(report.includes("<span>{r.grade}</span><span>→</span><span>{r.points}점 ({r.level})</span>"));
});

// Contoso 11/9 시트 2 No.1: 통합 양식(헤더 부제 · 01-② 바이브 박스)은 분야 이름이 아니라 m.isVibe 하나로 고른다 → SW(WEB) · SW(APP) · AA가 같은 양식
test("바이브코딩 통합 양식은 m.isVibe 하나로만 고르고 분야 이름으로 갈라지지 않는다 (시트 2 No.1)", () => {
  const formula = report.slice(report.indexOf('<div className="rr-formula">'), report.indexOf('<div className="rr-f total">'));
  assert.ok(formula.startsWith('<div className="rr-formula">') && formula.includes("{m.isVibe ? ("));
  assert.ok(formula.includes('<div className="rr-f"><span>바이브코딩 진단 환산 점수</span><b>{m.vibeText}</b><small>(20점 만점)</small></div>'));
  assert.ok(report.includes('{m.isVibe && <div className="rr-sub">본 진단 + 바이브코딩 진단 통합 결과</div>}'));
  const head = report.slice(report.indexOf('<header className="rr-head">'), report.indexOf("</header>"));
  for (const part of [formula, head.replace("<dd>{m.stdField}</dd>", "")]) assert.ok(!/stdField|SW\(|"AA"/.test(part));
});

// 임시 문구에는 「견본」 같은 표시를 하지 않는다 (Sunki 10-30). 이 정책을 바꾸면 이 검사와 docs/성장경로_입력형식.md를 함께 고친다
test("임시 문구 표시(provisional)는 로더 밖으로 나가지 않는다: 결과지·모델·PDF·검수 화면 코드에 임시·견본 표시가 없다", () => {
  const loader = join(src, "domain", "growthPathData.ts");
  const importers = sourceFiles(src).filter((file) => file !== loader && /growthPathData/.test(readFileSync(file, "utf8")));
  assert.ok(importers.length >= 1);
  for (const file of importers) assert.doesNotMatch(readFileSync(file, "utf8"), /provisional/i, relative(src, file));
  for (const text of [report, css, pdf, read("domain", "reportModel.ts"), read("domain", "growthPath.ts")]) assert.doesNotMatch(text, /provisional|임시|견본/i);
});

test("결과지 글꼴은 Brand Sans(600 한 종류)이고 결과지 선택자에만 적용된다", () => {
  const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  assert.equal(faces.length, 1);
  assert.match(faces[0], /font-family:\s*"Brand Sans"/);
  assert.match(faces[0], /BrandSans_600\.woff2/);
  assert.match(faces[0], /font-weight:\s*600/);
  assert.match(css, /\.rr-sheet\s*\{[^}]*font-family:\s*"Brand Sans",/);
  const selectors = [...css.matchAll(/^([^@\s/}][^{]*)\{/gm)].flatMap((m) => m[1].split(","));
  assert.ok(selectors.length > 50);
  for (const s of selectors) assert.match(s.trim(), /^\.rr-/, `결과지 밖 선택자: ${s.trim()}`);
});

test("PDF 캡처에는 Brand Sans 글꼴만 넣는다 (결과지가 더 쓰지 않는 Pretendard를 함께 싣지 않는다)", () => {
  assert.ok(pdf.includes('rule.cssText.includes("Brand Sans")'));
  assert.ok(!pdf.includes("Pretendard"));
});

test("CI 로고는 PNG를 코드에 인라인해 PDF 캡처 때 따로 받아 오지 않는다", () => {
  assert.match(report, /Contoso_Logo_Horizontal_White\.png\?inline/);
  const logo = readFileSync(join(src, "assets", "brand", "Contoso_Logo_Horizontal_White.png"));
  assert.deepEqual([...logo.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("글꼴 서브셋: 한글 완성형 11,172자와 결과지에 쓰는 기호를 담고, 원본 TTF(3.3MB)보다 훨씬 작다", () => {
  assert.ok(statSync(fontFile).size < 600_000);
  const covered = woff2Codepoints(readFileSync(fontFile));
  const missing: string[] = [];
  for (let c = 0xac00; c <= 0xd7a3; c++) if (!covered.has(c)) missing.push(String.fromCodePoint(c));
  assert.deepEqual(missing, []);
  for (let c = 0x21; c <= 0x7e; c++) assert.ok(covered.has(c), `ASCII ${String.fromCodePoint(c)}`);
  for (const ch of "中▼▶✓→※·") assert.ok(covered.has(ch.codePointAt(0)!), ch);
});

test("글꼴 고지 파일에 원본 글꼴(Noto Sans KR)과 라이선스(SIL OFL 1.1) 전문이 있다", () => {
  const notice = read("assets", "fonts", "BrandSans_NOTICE.txt");
  assert.match(notice, /Noto Sans KR/);
  assert.match(notice, /SIL OPEN FONT LICENSE Version 1\.1/i);
  assert.match(notice, /Reserved Font Name 'Source'/);
});
