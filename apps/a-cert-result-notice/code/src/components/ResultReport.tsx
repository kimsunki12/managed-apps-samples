// 개인 결과지 (2026-10-29 최종 결과지 시안 배치)
// 01 진단 결과 요약(① 결과 ② 점수 산출식 ③ 역량평가 반영 + 연도별 추이) → 02 기술전문성 진단(핵심 요약 · 핵심스킬별 진단) → 03 성장경로 가이드(① 분야 안에서의 성장 + 성장 가이드 ② 유관 기술분야 카드 1~2장, 카드 문구집 v7.3)
import { Fragment, useState } from "react";
import { MAIN_SCORE_LABEL_LINES, REPORT_FOOTER, highlightLines, type ReportModel } from "../domain/reportModel";
import { GRADE_ORDER, COMPETENCY_SCALE } from "../domain/certRules";
import { GRADE_BANDS, gradeBarPoint, trendBarColor } from "../domain/reportLayout";
import { parseEmphasis } from "../domain/emphasis";
import { descriptionLead } from "../domain/growthPathData";
import { SkillRadar } from "./SkillRadar";
import { TargetBasis } from "./TargetBasis";
import { reportCaseView } from "../domain/reportCaseView";
import { CompFootnote, CompetencyMark, FieldBreak, PhraseText, RuleNoteBox, SentenceText, TrendField, TrendTag, compCellClass } from "./ReportCaseParts";
import { CertTable } from "./CertTable";
import ciLogo from "../assets/brand/Contoso_Logo_Horizontal_White.png?inline";
import "./resultReport.css";

const LEVEL_CLASS: Record<string, string> = { 강점: "ok", 보완: "warn", "집중 보완": "bad" };

/** 검수 편집. 넘기면 진단 문장 칸이 입력란으로 바뀐다 (PDF 생성 때는 넘기지 않는다) */
export interface ReportEdit {
  onSummary: (value: string) => void;
  onStrengths: (lines: string[]) => void;
  onImprovements: (lines: string[]) => void;
  onSkillComment: (id: string, value: string) => void;
}

const lines = (v: string) => v.split("\n").map((s) => s.trim()).filter(Boolean);

/** 03② 카드 제목 크기: 글자 수가 많을수록 한 단계씩 줄인다(카드 문구집 v7.2 이미지도 묶음 제목은 작게 두 줄로 쓴다) */
const titleSize = (title: string) => (title.length <= 12 ? "" : title.length <= 24 ? " mid" : " long");
/** 묶음 제목 「A · B」는 「 · 」 뒤에서만 줄을 바꾼다 */
const titleParts = (title: string) => title.split(" · ").map((part, i, all) => (i < all.length - 1 ? `${part} ·` : part));

/** **…** 구간만 파란 굵은 글씨로 그린다. 짝이 안 맞는 표기는 일반 글씨로 돌려 별표가 남지 않는다. 줄은 낱말 · 구 단위로 바꾼다(J101) */
function Emphasized({ text, fields }: { text: string; fields?: readonly string[] }) {
  return <SentenceText runs={parseEmphasis(text).map((p) => ({ text: p.text, strong: p.strong ? "rr-em" : undefined }))} fields={fields} />;
}

/** 줄마다 한 항목. 입력 중 빈 줄을 지우지 않도록 원문은 로컬에 두고, 바뀔 때마다 바로 초안에 반영한다 */
function BulletsEditor({ initial, onChange, label }: { initial: string[]; onChange: (list: string[]) => void; label: string }) {
  const [text, setText] = useState(initial.join("\n"));
  return <textarea className="rr-edit" rows={4} value={text} aria-label={label} onChange={(e) => { setText(e.target.value); onChange(lines(e.target.value)); }} />;
}

export function ResultReport({ m, edit }: { m: ReportModel; edit?: ReportEdit }) {
  // 등급 막대는 점수 범위 비율 폭(무등급 60 · Basic 15 · Advanced 15 · Expert 10, 최종 샘플 PDF 배치).
  // 현재 등급 칸만 굵게 채우고 테두리를 두른다. ▼ 꼭짓점 = 본인 등급 칸 시작 + 칸 폭 × 칸 안 비율 (Contoso 11/9 시트 2 No.2).
  // 칸 사이 간격(--bar-gap)은 flex가 칸 폭에서 빼므로 칸 시작 = (폭 - 간격 3개) × 칸 하한 비율 + 앞 간격 수 (Codex 리뷰 e515f5f P2).
  // ▼(폭 2 × --tip)가 칸 밖에 걸치지 않게 칸 양 끝에서 --tip만큼 안쪽으로 잡는다. 점수 글자는 ▼ 오른쪽, 폭이 좁은 Expert 칸에서는 왼쪽
  const point = gradeBarPoint(m.finalScore, m.grade);
  const usable = `(100% - ${GRADE_ORDER.length - 1} * var(--bar-gap))`;
  const segStart = `${usable} * ${point.band.from / 100} + ${point.band.index} * var(--bar-gap)`;
  const segWidth = `${usable} * ${(point.band.to - point.band.from) / 100}`;
  const pointerLeft = `clamp(calc(${segStart} + var(--tip)), calc(${segStart} + ${segWidth} * ${point.ratio}), calc(${segStart} + ${segWidth} - var(--tip)))`;
  const pointerFlip = point.band.index === GRADE_ORDER.length - 1;
  // Contoso 11/9 시트 1-3: Case별 헤더 기술분야 · 01-④ dot · 우측 패널 · 각주 (domain/reportCaseView.ts, 조각은 ReportCaseParts.tsx)
  const cv = reportCaseView(m);
  // 우측 패널 머리말 · 안내 상자에서 한 덩어리로 둘 분야명 (주 기술분야 · 응시 분야, J100)
  const phraseFields = [m.judgment?.mainField ?? "", m.stdField];
  return (
    <article className="rr-sheet" aria-label={`${m.year} 기술인증제 결과 보고서`}>
      <header className="rr-head">
        <div>
          <div className="rr-brand"><img className="rr-logo" src={ciLogo} alt="Contoso" /></div>
          {/* 오른쪽 칸이 길어 제목이 두 줄이 되면 「결과 보고서」 앞에서만 나눈다 (J100) */}
          <h1><span className="rr-nowrap">{m.year} 기술인증제</span> <span className="rr-nowrap">결과 보고서</span></h1>
          {m.isVibe && <div className="rr-sub">본 진단 + 바이브코딩 진단 통합 결과</div>}
        </div>
        <div className="rr-person">
          <div className="rr-person-name">{m.name}<small>님</small></div>
          <dl className="rr-person-info">
            <dt>직급</dt><dd>{m.rank}</dd><dt>기술분야</dt><dd>{cv.headerField}</dd>
            <dt>응시차수</dt><dd>{m.roundLabel}</dd>
          </dl>
        </div>
      </header>

      <h2 className="rr-sec"><span>01</span>기술인증제 진단 결과 요약</h2>
      <div className="rr-grid2">
        <section className="rr-box">
          <h3><b>1</b> 기술인증제 결과</h3>
          <div className="rr-cards">
            <div className="rr-card">
              <div className="rr-card-label">최종 등급</div>
              <div className="rr-card-grade">{m.grade}</div>
              {m.isVibe && <div className="rr-card-sub">{m.gradeRangeText}</div>}
            </div>
            <div className={`rr-card ${m.targetOk ? "ok" : "bad"}`}>
              <div className="rr-card-label">Target 등급</div>
              <div className="rr-card-grade">{m.targetOk ? "✓ 달성" : "미달성"}</div>
              <TargetBasis group={m.groupLabel} target={m.target} />
            </div>
          </div>
          <div className="rr-bar">
            <div className={`rr-bar-pointer${pointerFlip ? " flip" : ""}`} style={{ left: pointerLeft }}><i aria-hidden="true" /><span>{m.finalScoreText}점</span></div>
            <div className="rr-bar-track">
              {GRADE_BANDS.map(({ grade: g, index: i, from, to, label }) => (
                <div key={g} className={`rr-bar-seg g${i} ${g === m.grade ? "on" : ""}`} style={{ flexGrow: to - from }}>
                  <i aria-hidden="true" />
                  <b>{g}</b>
                  <small>{label}</small>
                  {g === m.target && <em className={m.targetOk ? "ok" : "bad"}>Target</em>}
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="rr-box">
          <h3><b>2</b> 점수 산출식</h3>
          <div className="rr-formula">
            {m.isVibe ? (
              <>
                <div className="rr-f"><span>본 진단 환산점수</span><b>{m.mainWeightedText}</b><small>{m.mainRawText}점 × 80% (80점 만점)</small></div>
                <i>+</i>
                <div className="rr-f"><span>바이브코딩 진단 환산 점수</span><b>{m.vibeText}</b><small>(20점 만점)</small></div>
              </>
            ) : (
              <div className="rr-f"><span>{MAIN_SCORE_LABEL_LINES[0]} <span style={{ whiteSpace: "nowrap" }}>{MAIN_SCORE_LABEL_LINES[1]}</span></span><b>{m.mainRawText}</b><small>(100점 만점)</small></div>
            )}
            <i>+</i>
            <div className="rr-f"><span>자격증 가점</span><b>{m.certBonusText}</b><small>(5점 만점)</small></div>
            <i>=</i>
            {/* J113(Contoso 12/2 메일 3-4): 최종점수 아래 「(소수점 첫째자리 반올림)」. 100점으로 잘렸으면 「(최대 100점)」만 */}
            <div className="rr-f total"><span>최종점수</span><b>{m.finalScoreText}</b>{m.scoreCapped ? <small>(최대 100점)</small> : m.scoreRounded && <small>(소수점 첫째자리 반올림)</small>}</div>
          </div>
          <div className="rr-cert">
            <div className="rr-cert-head"><b>자격증 가점</b><small><SentenceText text="※ 분야별 가점 자격증 보유 시 +5점 (개수 무관, 최대 5점)" /></small></div>
            {/* J98(Contoso 고객 담당자 11-18 시안): 자격증 1개 1행, 긴 이름은 낱말 · 구 사이에서 줄바꿈(J101). 「+5」는 한 번만 병합 칸 세로 가운데. 가점 0이면 「해당 없음 | 0」 */}
            {/* J101: 이름은 낱말 · 구 단위로 줄을 바꾸고, 칸보다 넓은 낱말은 글자를 줄여 맞춘다(CertTable · certNameFit) */}
            <CertTable rows={m.certRows} bonusText={m.certBonusText} />
          </div>
        </section>
      </div>

      {/* 2026-10-28 고객 담당자: ③ 연도별 점수 추이 → ▶ → ④ 역량평가 반영. 직전년도와 올해 중 높은 등급의 연도를 반영한다 (01_요구사항 6.2.1) */}
      <div className="rr-grid-comp">
        <section className="rr-box">
          <h3><b>3</b> 연도별 점수 추이</h3>
          <div className="rr-trend">
            {m.trend.map((t) => (
              <div key={t.year} className={`rr-trend-col${t.tone ? ` ${t.tone}` : ""}`}>
                <TrendTag t={t} hatched={m.competencyHatched} />
                <TrendField label={t.label} labels={m.trend.map((x) => x.label)} />
                <small>{t.grade}</small>
                <strong>{t.scoreText}</strong>
                <div className="rr-trend-track"><div className="rr-trend-bar" style={{ height: `${Math.max(4, t.score)}%`, background: trendBarColor(t.grade, t.reflected) }} /></div>
                <span>{t.year}</span>
              </div>
            ))}
          </div>
        </section>
        <div className="rr-comp-arrow" aria-hidden="true">▶</div>
        {/* 역량평가 미대상자(인사 6·7번 평가 대상자 중 하나라도 N)는 ④ 전체를 회색 빗금으로 가린다 (Contoso 2026-11-03 결과지 샘플) */}
        <section className={`rr-box${m.competencyHatched ? " rr-comp-hatched" : ""}`}>
          <h3><b>4</b> {m.year}년 역량평가 반영</h3>
          <div className="rr-comp">
            <table className="rr-comp-table">
              <thead>
                <tr>
                  <th colSpan={2}>평가항목</th><th>가중치</th>
                  {COMPETENCY_SCALE.map((l, i) => <th key={l} className={compCellClass(cv.marks, l, "head")}>{l}<small>{i + 1}</small></th>)}
                </tr>
              </thead>
              <tbody>
                {["경영철학", "리더십"].map((r) => (
                  <tr key={r} className="off"><td colSpan={2}>{r}</td><td>-</td>{COMPETENCY_SCALE.map((l) => <td key={l} className={compCellClass(cv.marks, l, "off")} />)}</tr>
                ))}
                {["DX공통역량", "직무활용능력"].map((r, i) => (
                  <tr key={r} className="off">{i === 0 && <td rowSpan={3} className="rr-comp-group">전문성</td>}<td>{r}</td><td>-</td>{COMPETENCY_SCALE.map((l) => <td key={l} className={compCellClass(cv.marks, l, "off")} />)}</tr>
                ))}
                <tr className="on">
                  <td>기술전문성</td>
                  <td>{m.weightPct}%<small>({m.group === "leader" ? "일반은" : "리더는"} {m.otherWeightPct}%)</small></td>
                  {COMPETENCY_SCALE.map((l) => <td key={l} className={compCellClass(cv.marks, l, "tech")}><CompetencyMark marks={cv.marks} level={l} /></td>)}
                </tr>
              </tbody>
            </table>
            <div className="rr-comp-rule">
              <b>등급별 반영 기준</b>
              <small><PhraseText text={cv.ruleCaption} keep={[m.groupLabel]} fields={phraseFields} /></small>
              {m.competencyRow.map((r) => (
                <div key={r.grade} className={r.grade === m.reflected.grade ? "hit" : ""}><span>{r.grade}</span><span>→</span><span>{r.points}점 ({r.level})</span></div>
              ))}
              {cv.ruleNote && <RuleNoteBox note={cv.ruleNote} fields={phraseFields} />}
            </div>
          </div>
          {m.competencyHatched && <div className="rr-comp-veil" aria-hidden="true" />}
        </section>
        <CompFootnote text={cv.footnote} hatched={m.competencyHatched} mark={cv.footnoteMark} fields={phraseFields} />
      </div>

      <h2 className="rr-sec"><span>02</span>기술전문성 진단</h2>
      <section className="rr-box">
        <h3>핵심 요약</h3>
        <div className="rr-grid2 rr-summary">
        <div><h4 className="rr-good">✓ 잘한 점</h4>{edit
          ? <BulletsEditor initial={m.strengths} onChange={edit.onStrengths} label="잘한 점 (한 줄에 하나)" />
          : <ul>{highlightLines(m.strengths, m.improvements).strengths.map((s) => <li key={s}><SentenceText text={s} fields={phraseFields} /></li>)}</ul>}</div>
        <div><h4 className="rr-bad">! 보완할 점</h4>{edit
          ? <BulletsEditor initial={m.improvements} onChange={edit.onImprovements} label="보완할 점 (한 줄에 하나)" />
          : <ul>{highlightLines(m.strengths, m.improvements).improvements.map((s) => <li key={s}><SentenceText text={s} fields={phraseFields} /></li>)}</ul>}</div>
        </div>
      </section>
      <section className="rr-box rr-skills">
        <h3>기술분야 핵심스킬별 진단 <small><SentenceText text="본 진단 기준 · 총 17문항 · 100점 (객관식·단답형 16문항 × 5점) + (서술형 1문항 × 20점)" /></small></h3>
        <div className="rr-skill-wrap">
          <div className="rr-skill-tags">
            <div className="rr-tag">기술분야 <b>{m.stdField}</b></div>
            <div className="rr-tag">본 진단 원점수 <b>{m.mainRawText}</b>점</div>
          </div>
          <div className="rr-skill-left">
            <SkillRadar skills={m.skills.map((s) => ({ name: s.name, rate: s.rate }))} />
            {m.skills.length >= 3 && <div className="rr-radar-legend"><i aria-hidden="true" />내 정답률</div>}
          </div>
          <div className="rr-skill-list">
            {m.skills.map((s) => (
              <div key={s.id} className={`rr-skill ${LEVEL_CLASS[s.level]}`}>
                <div className="rr-skill-head"><b><SentenceText text={s.name} /></b><small>{s.detail}</small><span>정답률 {s.rateText}</span><em>{s.level}</em></div>
                {edit
                  ? <textarea className="rr-edit" rows={2} value={s.comment} onChange={(e) => edit.onSkillComment(s.id, e.target.value)} aria-label={`${s.name} 진단 문장`} />
                  : <p>{s.comment ? <SentenceText text={s.comment} fields={phraseFields} /> : "(진단 문장 자리)"}</p>}
              </div>
            ))}
          </div>
        </div>
        <small className="rr-note"><SentenceText text="※ 핵심스킬마다 출제 문항 수가 달라, 정답률은 영역 간 단순 비교가 아닌 학습 방향 참고용으로 활용해 주세요." /></small>
      </section>

      <h2 className="rr-sec" data-pdf-group="growth"><span>03</span>성장경로 가이드</h2>
      <section className="rr-box rr-grow" data-pdf-group="growth">
        <h3><b>1</b> 현재 기술분야에서는 이렇게 성장할 수 있습니다</h3>
        <div className="rr-grow-row">
          <ol className="rr-stairs" aria-label="기술인증 등급">
            {m.growth.steps.map((st, i) => (
              <li key={st.grade} className={`g${i} ${st.state}`}>
                {st.state === "current" && <em className="now">▼ 현재 {m.finalScoreText}점</em>}
                {st.state === "next" && <em className="goal">다음 목표 ▼</em>}
                <div><b>{st.grade}</b><small>{st.range}</small></div>
              </li>
            ))}
          </ol>
          <div className="rr-track-via"><span>{m.growth.track.via}</span></div>
          <div className="rr-track">
            {m.growth.nextGoal === "Tech Master" && <em className="goal">다음 목표 ▼</em>}
            {/* L-1(Contoso 11/16): 긴 분야명은 상자 폭 안에서 줄을 바꾼다. 각 상자에 다른 상자의 글자를 높이 0으로 숨겨 두어(rr-track-ghost),
                한 상자가 넓어져야 하면 Track의 상자들이 같은 폭으로 함께 넓어지고 화살표 · 다음 상자도 따라 움직인다 */}
            {([["rr-track-master", m.growth.track.master], ["rr-track-director", m.growth.track.director]] as const).map(([cls, box], i, all) => (
              <Fragment key={cls}>
                {i > 0 && <i aria-hidden="true" />}
                <div className={cls}>
                  <b>{box.title}</b><small><FieldBreak text={box.sub} /></small>
                  {all.filter(([, other]) => other !== box).map(([, other]) => (
                    <span key={other.title} className="rr-track-ghost" aria-hidden="true"><b>{other.title}</b><small><FieldBreak text={other.sub} /></small></span>
                  ))}
                </div>
              </Fragment>
            ))}
          </div>
        </div>
        <div className="rr-track-label">전문가 성장 Track</div>
        <div className="rr-track-line" aria-hidden="true"><i /></div>
        {(edit || m.growthGuide) && (
          <>
            <h4 className="rr-guide-title"><span>성장 가이드</span></h4>
            {edit
              ? <textarea className="rr-edit" rows={4} value={m.overallComment} onChange={(e) => edit.onSummary(e.target.value)} aria-label="성장 가이드 문장" />
              : <p className="rr-guide"><Emphasized text={m.growthGuide} fields={phraseFields} /></p>}
          </>
        )}
      </section>
      {m.relatedPaths && (
        <section className="rr-box rr-rel-box" data-pdf-group="growth">
          <h3><b>2</b> 유관 기술분야로도 이렇게 넓혀 갈 수 있습니다</h3>
          {/* 카드 문구집 v7.x: Path A·B는 순위가 아니라 결과지에 쓰지 않는다. 유형 칩은 v7에서 없어졌다. 주요 업무 예시는 1~3개(v7.3, 자르지 않고 모두 그린다).
              카드가 1장인 분야(J114)는 같은 크기로 왼쪽 칸에만 놓고 오른쪽 칸은 비운다 */}
          <div className="rr-related">
            {m.relatedPaths.map((p) => (
              <article key={p.path} className="rr-rel">
                <header className={`rr-rel-head ${p.badgeTone}`}>{p.badge && <em>{p.badge}</em>}</header>
                <div className={`rr-rel-title${titleSize(p.title)}`}>
                  <h4>{titleParts(p.title).map((part, i) => <Fragment key={i}>{i > 0 && " "}<span>{part}</span></Fragment>)}</h4>
                  {p.subtitle && <div className="rr-rel-sub"><SentenceText text={p.subtitle} /></div>}
                </div>
                <div className="rr-rel-sect">
                  <h5>기술분야 설명</h5>
                  {p.description.map((line, i) => {
                    const { lead, text } = descriptionLead(line);
                    return <p key={i}>{lead && <strong className="rr-rel-lead">{lead}</strong>}{lead && " "}<Emphasized text={text} fields={phraseFields} /></p>;
                  })}
                </div>
                <div className="rr-rel-sect">
                  <h5>주요 업무 예시</h5>
                  <ul>{p.examples.map((e, i) => <li key={i}><i aria-hidden="true" /><SentenceText text={e} fields={phraseFields} /></li>)}</ul>
                </div>
                <div className="rr-rel-why">
                  <div>
                    <h5>지금의 경험과 맞닿은 점</h5>
                    <p><SentenceText text={p.reason} fields={phraseFields} /></p>
                  </div>
                </div>
              </article>
            ))}
          </div>
          <p className="rr-rel-note"><SentenceText text="※ 소개된 기술분야는 참고용 안내입니다." /></p>
        </section>
      )}

      <footer className="rr-foot">{REPORT_FOOTER}</footer>
    </article>
  );
}
