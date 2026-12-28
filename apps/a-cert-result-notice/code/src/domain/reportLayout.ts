// 결과지 01 그림의 배치 규칙 (Contoso 11/9 결과지·대시보드 최종 요청사항 시트 2)
// 화면과 PDF가 같은 ResultReport를 쓰므로, 숫자로 정하는 배치는 여기 한 곳에 모아 시험으로 고정한다
import { GRADE_FLOOR, GRADE_ORDER, type Grade } from "./certRules.ts";

/** 01-① 등급 막대의 한 칸. from 이상 to 미만(마지막 칸은 100 포함). 칸 폭은 점수 폭(to - from) 비율 60:15:15:10 */
export interface GradeBand {
  grade: Grade;
  index: number;
  from: number;
  to: number;
  /** 구간 글자는 범위 (0~59 / 60~74 / 75~89 / 90~100), 바이브 대상 여부와 상관없이 같다.
   *  J109(Contoso 11/30 메일 2-①)에서 시작점만(0~ / 60~ …) 쓰게 했으나, J113(Contoso 12/2 메일 3번)부터 최종점수가 반올림한 정수라
   *  59점과 60점 사이 점수가 없어 Contoso 11/9 시트 2 No.2 4항의 범위 표시로 되돌렸다. 03 성장경로 가이드의 막대 구간 글자(growthPath.ts)는 그대로다 */
  label: string;
}

export const GRADE_BANDS: GradeBand[] = GRADE_ORDER.map((grade, index) => {
  const from = GRADE_FLOOR[grade];
  const last = index === GRADE_ORDER.length - 1;
  const to = last ? 100 : GRADE_FLOOR[GRADE_ORDER[index + 1]];
  return { grade, index, from, to, label: `${from}~${last ? to : to - 1}` };
});

/**
 * 01-① ▼ 위치 (시트 2 No.2 2항): 본인 등급 칸 안에서 (점수 − 칸 최솟값) ÷ 칸 점수 폭.
 * 칸은 점수가 아니라 본인 등급(진하게 칠한 칸)으로 고른다. 그래서 ▼는 늘 강조된 칸 위에 온다 (62.6점 → Basic 칸 시작에서 17.3%)
 */
export function gradeBarPoint(score: number, grade: Grade): { band: GradeBand; ratio: number } {
  const band = GRADE_BANDS[GRADE_ORDER.indexOf(grade)]!;
  const ratio = (score - band.from) / (band.to - band.from);
  return { band, ratio: Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0 };
}

/**
 * 01-③ 연도별 점수 추이 막대 색 (시트 2 No.4). 등급이 높을수록 진한 파란 계열(회색 → 하늘 → 파랑 → 남색).
 * 역량평가 반영 연도는 진한 색, 미반영 연도는 같은 등급의 연한 색(진한 색에 흰색 약 55% 혼합).
 * 어느 연도가 반영인지(Case별 규칙)는 모델의 reflected 값이 정하고, 여기서는 (등급 × 반영 여부) → 색만 고른다
 */
export const TREND_BAR_COLOR: Record<Grade, { reflected: string; other: string }> = {
  무등급: { reflected: "#8D97AD", other: "#CBD1DC" },
  Basic: { reflected: "#638FDB", other: "#B9CDEF" },
  Advanced: { reflected: "#3270D6", other: "#A3BFED" },
  Expert: { reflected: "#1F3D99", other: "#9AA8D1" },
};

/** 막대 빈 부분 배경 (시트 2 No.4 2항) */
export const TREND_TRACK_COLOR = "#F0F2F6";

export function trendBarColor(grade: Grade, reflected: boolean): string {
  const c = TREND_BAR_COLOR[grade] ?? TREND_BAR_COLOR.무등급;
  return reflected ? c.reflected : c.other;
}

/** 긴 기술분야명의 줄바꿈 단위 (Contoso 11/16 L-1 · L-2). 괄호 「(」 앞에서 먼저 나누고(덩어리), 덩어리가 칸보다 넓을 때만 「/」 뒤에서 나눈다(조각).
 *  단어 중간에서는 끊지 않는다. 예: 「Security(PC/서버/내부정보)」 → [["Security"], ["(PC/", "서버/", "내부정보)"]] */
export function fieldBreakGroups(label: string): string[][] {
  const groups = label.split(/(?=\()/).filter(Boolean);
  return groups.map((group) => group.split(/(?<=\/)/).filter(Boolean));
}

/** 구(phrase) 덩어리 안의 조각. field = 기술분야명(바로 감싼 괄호 포함)이라 덩어리가 칸보다 넓을 때 그 앞 · fieldBreakGroups 자리에서 나눈다 */
export interface PhrasePiece {
  text: string;
  field: boolean;
}

/**
 * 문장이 아닌 한 줄 글(우측 패널 머리말 · 안내 상자 줄)을 구(phrase) 덩어리로 나눈다 (Contoso 고객 담당자 2026-11-20, J100).
 * 덩어리 경계는 「 · 」 뒤와 「 → 」 앞의 빈칸뿐이고, keep에 든 이름(「Jr.Specialist · Specialist」) 안의 빈칸은 경계가 아니다.
 * 덩어리를 빈칸 하나로 이으면 원문 그대로다. 예: 「Jr.Specialist · Specialist 기준 · 주 기술분야(DS(Data Analyst))」 →
 * [[「Jr.Specialist · Specialist 기준 ·」], [「주 기술분야」, 「(DS(Data Analyst))」(field)]]
 */
export function phraseChunks(text: string, opts: { keep?: readonly string[]; fields?: readonly string[] } = {}): PhrasePiece[][] {
  const keepSpans = (opts.keep ?? []).filter(Boolean).flatMap((k) => {
    const spans: [number, number][] = [];
    for (let at = text.indexOf(k); at >= 0; at = text.indexOf(k, at + 1)) spans.push([at, at + k.length]);
    return spans;
  });
  const chunks: string[] = [];
  let start = 0;
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] !== " " || keepSpans.some(([from, to]) => i > from && i < to)) continue;
    if (text[i - 1] === "·" || text[i + 1] === "→") {
      chunks.push(text.slice(start, i));
      start = i + 1;
    }
  }
  chunks.push(text.slice(start));
  // 짧은 이름(「-」 등)이 다른 낱말 안에서 잡히지 않게 두 글자 이상만, 긴 이름부터 찾는다
  const fields = [...new Set(opts.fields ?? [])].filter((f) => f.length > 1).sort((a, b) => b.length - a.length);
  return chunks.map((chunk) => {
    const pieces: PhrasePiece[] = [];
    let plain = "";
    for (let i = 0; i < chunk.length;) {
      const field = fields.find((f) => chunk.startsWith(f, i));
      if (!field) {
        plain += chunk[i++];
        continue;
      }
      const wrapped = chunk[i - 1] === "(" && chunk[i + field.length] === ")";
      if (wrapped) plain = plain.slice(0, -1);
      if (plain) pieces.push({ text: plain, field: false });
      plain = "";
      pieces.push({ text: wrapped ? `(${field})` : field, field: true });
      i += field.length + (wrapped ? 1 : 0);
    }
    if (plain) pieces.push({ text: plain, field: false });
    return pieces;
  });
}

/**
 * 문장 안에서 한 줄에 둘 구 (Contoso 고객 담당자 2026-11-20 17:52, J101). 괄호 구는 괄호 묶음 전체(앞에 붙은 낱말 · 뒤에 붙은 문장부호 포함)를 찾고,
 * 나머지는 결과지에 쓰는 용어다. 「→」는 뒤 낱말에 붙여 화살표가 줄 끝에 홀로 남지 않게 한다(J100 안내 상자 줄과 같은 자리)
 */
const SENTENCE_TERMS: RegExp[] = [
  /주 기술분야/g, /타 기술분야/g, /응시 분야/g, /Target 등급/g, /Tech Master/g, /최대 \d+점/g, /Jr\.Specialist · Specialist/g,
  /\d+점 \((?:미흡|개선필요|양호|우수|탁월)\)/g,
  /→ \S/g,
  // 영문 용어 묶음 (「Auto Scaling」, 「SAP MM」, 「RDS Multi-AZ」)
  /[A-Za-z][A-Za-z0-9.+&/-]*(?: [A-Za-z0-9][A-Za-z0-9.+&/-]*)+/g,
];

/** 괄호 짝이 맞는 묶음 [여는 자리, 닫는 자리 + 1]. 짝이 안 맞는 괄호는 건너뛴다 */
function parenSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "(") continue;
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) { spans.push([i, j + 1]); i = j; break; }
    }
  }
  return spans;
}

/**
 * 문장을 줄바꿈 단위로 나눈다 (J101). 단위는 빈칸으로 나뉜 낱말 하나이거나, 구(괄호 구 · 용어 · 분야명)가 걸친 낱말 여러 개다.
 * 단위 [start, end)는 늘 빈칸 경계에서 시작하고 끝난다(구에 붙은 조사 · 문장부호도 같은 단위). 단위 사이의 빈칸만 줄을 바꾸는 자리다
 */
export function sentenceUnits(text: string, fields: readonly string[] = []): [number, number][] {
  const words = [...text.matchAll(/\S+/g)].map((m) => [m.index!, m.index! + m[0].length] as [number, number]);
  const spans = parenSpans(text);
  for (const re of SENTENCE_TERMS) for (const m of text.matchAll(re)) spans.push([m.index!, m.index! + m[0].length]);
  for (const f of new Set(fields)) {
    if (f.length < 2) continue;
    for (let at = text.indexOf(f); at >= 0; at = text.indexOf(f, at + 1)) spans.push([at, at + f.length]);
  }
  // 구 하나가 걸친 이웃 낱말 사이는 줄을 바꾸지 않는다
  const glued = words.map(([, b], i) => i + 1 < words.length && spans.some(([s, e]) => s < b && words[i + 1][0] < e));
  const units: [number, number][] = [];
  words.forEach(([a, b], i) => {
    if (i > 0 && glued[i - 1]) units[units.length - 1][1] = b;
    else units.push([a, b]);
  });
  return units;
}
