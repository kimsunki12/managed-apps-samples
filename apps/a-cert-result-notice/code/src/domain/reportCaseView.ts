// 결과지 01-③ · 01-④ Case별 표시 (Contoso 11/9 최종 요청서 시트 1-3 「B. 표시 유형별 규칙」, 예상 이미지는 시트 1-1 C표 M30~M35)
// Case 판정(caseJudging.ts) → 5가지 표시 유형 → 헤더 기술분야 · 01-③ 카드 · 01-④ dot · 우측 패널 · 각주 문구.
// 막대 색 값과 공통 배치는 시트 2(reportLayout.ts · resultReport.css)가 정하고, 여기서는 Case에 따라 달라지는 부분(어느 카드가 반영인지 등)만 정한다.
// 판정이 없는 자료(예전 인사 파일 · 예시) · 판정 보류 · 결과지를 만들지 않는 D1 · D2는 표시 유형이 null이고 예전 그림 그대로다
import { fieldGroupOf, type CaseCode, type CaseJudgment, type NotTargetReason } from "./caseJudging.ts";
import { GRADE_ORDER, type CompetencyLevel, type Grade } from "./certRules.ts";
import type { CompetencyScore } from "./competencyScore.ts";
import { formatScore, scoreShown } from "./scoreDisplay.ts";
import type { ReportModel } from "./reportModel.ts";

/** 시트 1-3 B표의 5가지 표시 유형: [기본] A·E / [멀티스킬 +1] B1-1 / [멀티스킬 미취득] B1-2 / [타분야 불인정] B2 / [음영] C */
export type ReportDisplayType = "basic" | "multiskillPlus" | "multiskillNone" | "otherFieldRejected" | "hatched";

export const DISPLAY_TYPE_LABEL: Record<ReportDisplayType, string> = {
  basic: "기본",
  multiskillPlus: "멀티스킬 +1",
  multiskillNone: "멀티스킬 미취득",
  otherFieldRejected: "타분야 불인정",
  hatched: "음영",
};

/** Case → 표시 유형. D1 · D2는 결과지를 만들지 않아 유형이 없다 */
export const DISPLAY_TYPE_OF_CASE: Record<CaseCode, ReportDisplayType | null> = {
  A: "basic",
  E: "basic",
  "B1-1": "multiskillPlus",
  "B1-2": "multiskillNone",
  B2: "otherFieldRejected",
  C: "hatched",
  D2: null,
  D1: null,
};

/** 판정 결과의 표시 유형. 판정이 없거나 보류면 null (예전 그림 그대로) */
export function reportDisplayType(judgment: Pick<CaseJudgment, "status" | "caseCode"> | null | undefined): ReportDisplayType | null {
  if (!judgment || judgment.status !== "decided" || judgment.caseCode === null) return null;
  return DISPLAY_TYPE_OF_CASE[judgment.caseCode];
}

const isMultiskillType = (type: ReportDisplayType | null): boolean =>
  type === "multiskillPlus" || type === "multiskillNone" || type === "otherFieldRejected";

/** 주 기술분야 표시 (인사 「기술분야」). 비어 있으면 「-」 (판정이 검수 경고를 따로 낸다) */
const mainFieldText = (judgment: CaseJudgment): string => judgment.mainField || "-";

// ── 01-③ 연도별 점수 추이 카드 ──

/** 카드 테두리 · 태그 색. reflected = 금색 「{연도}년 역량평가 반영」, multiskill = 남색 「멀티스킬 +1」, excluded = 회색 「멀티스킬 미취득 · 불인정」 */
export type TrendTone = "reflected" | "multiskill" | "excluded";

export interface TrendPoint {
  year: number;
  /** 막대 높이에 쓰는 화면 점수. 점수를 모르면 0이고 scoreText가 「-」다 */
  score: number;
  scoreText: string;
  grade: Grade;
  /** 역량평가에 반영되는 카드인가. 막대 색(시트 2 No.4 trendBarColor)의 진한 색 · 연한 색을 이 값이 고른다 */
  reflected: boolean;
  tone: TrendTone | null;
  /** 카드 위 태그 글자. 없으면 null */
  tag: string | null;
  /** 등급 위 분야 줄 (「SW(WEB)」, 「주 기술분야 · DS」, 「응시 분야 · ERP-FI」). 판정이 없는 자료는 null(예전처럼 그리지 않는다) */
  label: string | null;
}

/** 모델이 만든 같은 분야 추이 한 칸 (직전년도 History + 올해) */
export type BaseTrendPoint = Pick<TrendPoint, "year" | "score" | "scoreText" | "grade" | "reflected">;

export const reflectedTagText = (year: number): string => `${year}년 역량평가 반영`;

/** 인사 「25년 기술분야(/세부분야)」가 올해 응시 분야와 같은 묶음(fieldGroupOf)인가. 「SW/WEB」처럼 세부분야가 붙은 표시도 나눠 비교한다 */
function sameField25(judgment: CaseJudgment, stdField: string): boolean {
  const targets = [fieldGroupOf(stdField), judgment.appliedFieldGroup].filter(Boolean).map((g) => g.toUpperCase());
  const slash = judgment.field25.indexOf("/");
  const groups = [fieldGroupOf(judgment.field25), slash > 0 ? fieldGroupOf(judgment.field25.slice(0, slash), judgment.field25.slice(slash + 1)) : ""];
  return groups.some((g) => !!g && targets.includes(g.toUpperCase()));
}

const SECOND_CARD: Record<"multiskillPlus" | "multiskillNone" | "otherFieldRejected", { tone: TrendTone; tag: string; reflected: boolean }> = {
  // B1-1: 멀티스킬 가점으로 반영되므로 막대도 진한 색 (시트 1-3 C25)
  multiskillPlus: { tone: "multiskill", tag: "멀티스킬 +1", reflected: true },
  multiskillNone: { tone: "excluded", tag: "멀티스킬 미취득", reflected: false },
  otherFieldRejected: { tone: "excluded", tag: "멀티스킬 불인정", reflected: false },
};

/**
 * Case별 01-③ 카드. base는 모델의 같은 분야 추이(직전년도 History + 올해)이고 reflected는 이미 반영 연도로 정해져 있다.
 * - [기본] · [음영]: 같은 분야 카드 그대로에 분야 줄만 단다. A · E에서 25년 등급이 반영되는데 같은 분야 History가 없어 2025 카드가 빠졌으면
 *   인사 「25년 등급 · 25년 점수」로 2025 카드를 채워 태그가 붙을 카드가 있게 한다. 태그는 반영 연도(judgment.reflectedYear)의 카드에 붙는다
 *   (A · E 모두 25 · 26년 중 높은 등급, 같으면 올해. E는 J116 전에는 늘 올해)
 * - B 계열: 2025 주 기술분야 카드(인사 「25년 등급 · 25년 점수」, 금색 · 반영) + 2026 응시 분야 카드(올해 등급 · 점수, 남색 또는 회색)
 */
export function caseTrendOf(
  base: readonly BaseTrendPoint[],
  ctx: { year: number; judgment: CaseJudgment | null; stdField: string; score25: number | null },
): TrendPoint[] {
  const type = reportDisplayType(ctx.judgment);
  const plain = (t: BaseTrendPoint, label: string | null = null): TrendPoint => ({
    ...t, tone: t.reflected ? "reflected" : null, tag: t.reflected ? reflectedTagText(ctx.year) : null, label,
  });
  const judgment = ctx.judgment;
  if (!type || !judgment) return base.map((t) => plain(t));
  const previousYear = ctx.year - 1;
  const shown25 = ctx.score25 === null || !Number.isFinite(ctx.score25) ? null : scoreShown(ctx.score25);
  const card25 = (label: string, reflected = true): TrendPoint => plain({
    year: previousYear, grade: judgment.grade25, score: shown25 ?? 0, scoreText: shown25 === null ? "-" : formatScore(shown25), reflected,
  }, label);
  if (type === "basic" || type === "hatched") {
    const cards = base.map((t) => plain(t, ctx.stdField));
    if (base.some((t) => t.year === previousYear)) return cards;
    if (judgment.reflectedYear === previousYear) return [card25(ctx.stdField), ...cards];
    const current = base.find((t) => t.year === ctx.year);
    if (!current || judgment.grade25Missing || !sameField25(judgment, ctx.stdField)) return cards;
    // 반영 연도가 정해져 있으면(A · E) 그 연도, 없으면(C) 기본 규칙: 25 · 26년 중 높은 등급, 같으면 올해
    const reflected25 = judgment.reflectedYear === null && GRADE_ORDER.indexOf(judgment.grade25) > GRADE_ORDER.indexOf(current.grade);
    return [card25(ctx.stdField, reflected25), ...base.map((t) => plain(reflected25 ? { ...t, reflected: false } : t, ctx.stdField))];
  }
  const current = base.find((t) => t.year === ctx.year) ?? base[base.length - 1];
  const second = SECOND_CARD[type];
  return [
    card25(`주 기술분야 · ${mainFieldText(judgment)}`),
    { ...current, reflected: second.reflected, tone: second.tone, tag: second.tag, label: `응시 분야 · ${ctx.stdField}` },
  ];
}

// ── 헤더 · 01-④ · 각주 ──

/** 01-④ 기술전문성 줄의 표시. level = dot 칸(최종 척도), baseLevel = 점선 원을 둘 기본 칸(B1-1에서 칸이 옮겨질 때만), plus = 「+1」 배지 */
export interface CompetencyMarks {
  level: CompetencyLevel;
  baseLevel: CompetencyLevel | null;
  plus: boolean;
}

/** 우측 패널 아래 상자. multiskill = 남색(B1-1), excluded = 회색(B1-2 · B2). 줄마다 emph는 노란 굵은 글자로 덧붙인다 */
export interface RuleNote {
  tone: "multiskill" | "excluded";
  lines: { text: string; emph?: string }[];
}

export interface ReportCaseView {
  type: ReportDisplayType | null;
  /** 헤더 「기술분야」 칸. B 계열은 「주 기술분야 / 응시 분야」 병기 */
  headerField: string;
  /** 우측 패널 「등급별 반영 기준」 아래 머리말 */
  ruleCaption: string;
  ruleNote: RuleNote | null;
  /** 01-③ · 01-④ 아래 각주 (앞의 표시 footnoteMark는 그릴 때 붙인다) */
  footnote: string;
  /** 각주 앞 표시. 평가 비대상 사유 문구는 「※」(빗금 없이 읽히게 그린다), 그 밖은 「*」 */
  footnoteMark: "*" | "※";
  marks: CompetencyMarks;
}

export const FOOTNOTE_BASIC = "역량평가에는 직전년도와 올해 기술인증 등급 중 더 높은 등급이 반영됩니다.";
export const footnoteMultiskill = (mainField: string): string =>
  `역량평가에는 주 기술분야(${mainField}) 등급이 반영되며, 주 기술분야 Target 등급을 달성 시, 타 기술분야에서 Advanced 이상을 취득한 경우 역량평가 반영 결과에 1점이 가점됩니다 (최대 5점).`;
export const footnoteMainOnly = (mainField: string): string => `역량평가에는 주 기술분야(${mainField}) 등급이 반영됩니다.`;
const NOT_TARGET_SUBJECT: Record<NotTargetReason, string> = {
  eval: "역량평가 대상자",
  cert: "기술인증제 평가 대상자",
  both: "역량평가 및 기술인증제 평가 대상자",
};
/** 평가 비대상자 각주 사유 문구 (Contoso 고객 담당자 11/17 회신, 11/24 「아니어서」→「아니므로」 수정 요청 반영, 앞의 「※ 」는 그릴 때 붙인다). year = 결과지 연도 */
export const footnoteNotTarget = (reason: NotTargetReason, year: number): string =>
  `${year}년 ${NOT_TARGET_SUBJECT[reason]}가 아니므로 이번 기술인증제 결과는 역량평가에 반영되지 않습니다.`;

const pointsText = (points: number, level: CompetencyLevel): string => `${points}점 (${level})`;

/** reportCaseView가 읽는 결과지 모델 값. competencyScore는 1-2 점수표(competencyScore.ts)의 값이다 (+1 · 최대 5점은 그쪽이 정한다) */
export type CaseViewInput = Pick<ReportModel, "judgment" | "stdField" | "groupLabel" | "grade" | "competency"> & Partial<Pick<ReportModel, "year" | "competencyNotTarget">> & {
  competencyScore?: Pick<CompetencyScore, "basePoints" | "baseLevel" | "points" | "level" | "bonusPoints" | "multiskill" | "capped"> | null;
};

/** 결과지 한 장의 Case별 표시. 판정이 없는 자료는 예전 [기본] 문구 그대로다 */
export function reportCaseView(m: CaseViewInput): ReportCaseView {
  const type = reportDisplayType(m.judgment);
  const judgment = m.judgment;
  const finalLevel = m.competency.level;
  const basic: ReportCaseView = {
    type,
    headerField: m.stdField,
    ruleCaption: `${m.groupLabel} 기준`,
    ruleNote: null,
    footnote: FOOTNOTE_BASIC,
    footnoteMark: "*",
    marks: { level: finalLevel, baseLevel: null, plus: false },
  };
  // 평가 비대상자(음영)는 각주 자리에 비대상 사유를 쓴다 (Contoso 11/17). 음영 유형은 멀티스킬 문구를 쓰지 않으므로 여기서 끝난다
  if (m.competencyNotTarget && m.year !== undefined) return { ...basic, footnote: footnoteNotTarget(m.competencyNotTarget, m.year), footnoteMark: "※" };
  if (!judgment || !isMultiskillType(type)) return basic;
  const main = mainFieldText(judgment);
  const applied = m.stdField;
  const view: ReportCaseView = {
    ...basic,
    headerField: `${main} / ${applied}`,
    ruleCaption: `${m.groupLabel} 기준 · 주 기술분야(${main})`,
    footnote: type === "otherFieldRejected" ? footnoteMainOnly(main) : footnoteMultiskill(main),
  };
  if (type === "multiskillPlus") {
    // 점수(+1, 최대 5점)는 1-2 점수표(competencyScore.ts)가 정한 값을 그대로 쓴다. 주 기술분야 Expert(5점)는 칸이 옮겨지지 않는다
    const s = m.competencyScore ?? null;
    const moved = !!s && s.multiskill && s.bonusPoints > 0;
    view.marks = { level: finalLevel, baseLevel: moved && s ? s.baseLevel : null, plus: moved };
    // 이미 5점(주 기술분야 Expert)이면 가점이 더해지지 않는다(capped). 요청서 문구 틀은 그대로 두고 「(최대 5점)」을 덧붙인다
    const capped = !!s && s.capped;
    // 점수표 값이 없으면 「+1 →」 셈을 지어내지 않고 반영 점수만 보인다
    const second = s
      ? { text: `${pointsText(s.basePoints, s.baseLevel)} `, emph: `+1 → ${pointsText(s.points, s.level)}${capped ? " (최대 5점)" : ""}` }
      : { text: pointsText(m.competency.points, finalLevel) };
    view.ruleNote = { tone: "multiskill", lines: [{ text: `멀티스킬 가점 · ${applied} ${m.grade} 취득` }, second] };
  } else if (type === "multiskillNone") {
    view.ruleNote = {
      tone: "excluded",
      lines: [{ text: `멀티스킬 · ${applied} ${m.grade}` }, { text: `Advanced 미만으로 가점 없음 → ${pointsText(m.competency.points, finalLevel)}` }],
    };
  } else {
    view.ruleNote = {
      tone: "excluded",
      lines: [{ text: `주 기술분야 Target 등급(${judgment.targetGrade}) 달성 후 응시한 타 기술분야만 멀티스킬로 인정됩니다. 이번 ${applied} 결과는 역량평가에 반영되지 않습니다.` }],
    };
  }
  return view;
}

/** 01-④ 표의 한 척도 칸 표시: final = dot · 금색 열, base = 점선 원 · 연회색 열(B1-1에서 칸이 옮겨질 때), null = 그 밖 */
export function competencyColumnOf(marks: CompetencyMarks, level: CompetencyLevel): "final" | "base" | null {
  if (level === marks.level) return "final";
  if (level === marks.baseLevel) return "base";
  return null;
}
