/*
 * VOC 폼 9문항 스키마.
 *
 * 선택지는 **이모지를 포함해 글자 그대로** 써야 한다. 담당자가 이 값을 그대로
 * MS Forms 에 붙여넣거나 미리 채우기 링크로 넘기기 때문에 한 글자라도 다르면 안 받는다.
 *
 * 출처: 2026-08-24 에 폼 응답 페이지의 FormPrefetchCache 에서 직접 읽었다.
 * 필수는 Q1 하나뿐이고, Q4 만 복수 선택(ChoiceType 2)이다.
 */

export const Q3_JOURNEY = [
  "도입 검토 단계 (가치·적합성 논의)",
  "PoC / 파일럿 단계 (기술·환경 검증)",
  "초기 사용 단계 (제한적 사용자/업무 적용)",
  "확산·전사 적용 검토 단계",
  "실제 운영 단계 (핵심 프로세스 연계)",
  "계약·갱신·비용 협의 단계",
] as const;

export const Q4_AREA = [
  "업무 효율 / 생산성 체감",
  "사용자 경험(UX) / 사용 난이도",
  "기능 범위 / 시나리오 커버리지",
  "기존 시스템·데이터와의 연동 / 확장성",
  "성능 / 안정성 / 정확도",
  "보안 / 권한 관리 / 감사·규정 준수",
  "가격 / 라이선스 / 비용 구조",
  "운영·관리 편의성 (관리자 관점)",
  "가이드 / 문서 / 교육 / 지원 체계",
  "ROI / 투자 대비 효과",
  "경쟁 솔루션(타사 AI, 협업 도구 등)과의 성능 / 기능 차이",
] as const;

export const Q5_NATURE = [
  "🔧 단기 개선을 통해 체감도를 높일 수 있는 이슈",
  "🧩 중장기 로드맵 검토가 필요한 구조적 과제",
  "📘 기능 문제라기보다 가이드·교육·커뮤니케이션 보완으로 해소 가능",
  "⚠️ 세일즈/딜 의사결정에 직접 영향을 줄 수 있는 이슈",
  "✅ 현재 제품의 강점으로 확인 가능 (레퍼런스/스토리화 가능)",
  "💡 즉각적 조치보다는 니즈·아이디어 탐색 차원의 인풋",
] as const;

export const Q6_PRIORITY = [
  "🔥 즉각적인 개선 또는 대응 필요",
  "⏳ 단기 로드맵 내 검토 필요",
  "🧭 중장기적으로 참고",
  "📝 인풋 아카이빙 목적",
] as const;

export const Q7_IMPACT = [
  "구매/도입 여부에 직접적인 영향",
  "도입은 가능하나 조건/보완 필요",
  "장기 검토에는 영향, 단기 결정에는 제한적",
  "참고 수준 (결정에는 큰 영향 없음)",
] as const;

export const Q9_NEXT = [
  "PoC/검토를 계속 진행 중",
  "추가 자료/설명 요청",
  "내부 검토 후 보류",
  "대안 솔루션 검토",
  "도입/확산을 결정",
  "아직 후속 액션 없음",
  "실제 장애물로 인식되어 진행이 중단됨",
] as const;

export const Q_LABEL: Record<string, string> = {
  q1: "Q1 써보니 어떠셨어요?",
  q2: "Q2 고객사",
  q3: "Q3 여정 단계",
  q4: "Q4 개선 영역",
  q5: "Q5 발언 성격",
  q6: "Q6 우선순위",
  q7: "Q7 의사결정 영향",
  q8: "Q8 특수/반복",
  q9: "Q9 다음 액션",
};

/** Work IQ 가 돌려주는 VOC 한 건. Q8 은 계산값이라 여기 없다. */
export interface VocRecord {
  /** 원문에 실제로 등장한 문장. 환각 검사 기준값 — 폼에는 제출하지 않는다. */
  q1_verbatim: string | null;
  /** 폼에 제출할 "~라고 했어요" 형태의 문장. */
  q1_text: string;
  /** "{자료} · {시각} · {발언자}" — 근거를 되짚기 위한 한 줄. 폼 항목이 아니다. */
  q1_origin: string | null;
  q2_account: string | null;
  q3_journey_stage: string | null;
  q4_improve_area: string[] | null;
  q5_nature: string | null;
  q6_priority: string | null;
  q7_deal_impact: string | null;
  q9_next_action: string | null;
  speaker: string | null;
  /**
   * 이 발언의 근거가 된 자료 이름들. 여러 자료를 함께 볼 때 같은 취지가 반복되면
   * 한 건으로 합치고 여기에 모두 적는다. 반복 여부는 Q8 판단의 재료가 된다.
   */
  sources: string[];
  /** 종합 레코드일 때, 반영한 발언 후보 번호. 종합이 아니면 비어 있다. */
  merged_from?: number[];
}

export type RouteTo = "voc" | "voc+uat" | "voc+escalation" | "voc+uat+escalation";

/**
 * 라우팅은 두 축을 **독립으로** 판정한다. 배타적이지 않다.
 *   축 A · UAT 승격   Q5 가 🔧 단기 개선 또는 🧩 중장기 구조
 *   축 B · Escalation Q5 가 ⚠️ 딜 영향  또는  Q7 이 "구매/도입 여부에 직접적인 영향"
 */
export function routeOf(v: Pick<VocRecord, "q5_nature" | "q7_deal_impact">): RouteTo {
  const q5 = v.q5_nature ?? "";
  const uat = q5.startsWith("🔧") || q5.startsWith("🧩");
  const esc = q5.startsWith("⚠️") || v.q7_deal_impact === "구매/도입 여부에 직접적인 영향";
  if (uat && esc) return "voc+uat+escalation";
  if (uat) return "voc+uat";
  if (esc) return "voc+escalation";
  return "voc";
}

export interface VocIssue {
  field: string;
  message: string;
}

function checkChoice(
  field: string,
  value: string | null,
  allowed: readonly string[],
  out: VocIssue[]
) {
  if (value == null || value === "") return;
  if (!allowed.includes(value)) {
    out.push({ field, message: `폼 선택지에 없는 값 — "${value}"` });
  }
}

/**
 * 정답지 없이 기계적으로 확인되는 것만 검사한다.
 * sourceText 를 주면 q1_verbatim 이 원문에 실제로 있는지(환각)까지 본다.
 */
export function validateVoc(v: VocRecord, sourceText?: string): VocIssue[] {
  const out: VocIssue[] = [];

  if (!v.q1_text || !v.q1_text.trim()) {
    out.push({ field: "q1", message: "Q1 은 유일한 필수 항목인데 비어 있다" });
  }

  checkChoice("q3", v.q3_journey_stage, Q3_JOURNEY, out);
  checkChoice("q5", v.q5_nature, Q5_NATURE, out);
  checkChoice("q6", v.q6_priority, Q6_PRIORITY, out);
  checkChoice("q7", v.q7_deal_impact, Q7_IMPACT, out);
  checkChoice("q9", v.q9_next_action, Q9_NEXT, out);
  for (const a of v.q4_improve_area ?? []) checkChoice("q4", a, Q4_AREA, out);

  // 환각 검사. 메일 요약본처럼 원문이 없으면 q1_verbatim 이 null 이고 면제된다.
  if (v.q1_verbatim && sourceText) {
    // 원문은 HTML 이라 한 문장이 태그로 쪼개져 있곤 한다. 공백·제로폭 문자를 지우고 견준다.
    const norm = (s: string) => s.replace(/[\s\u200b-\u200d\ufeff\u00a0]+/g, "");
    if (!norm(sourceText).includes(norm(v.q1_verbatim))) {
      out.push({ field: "q1_verbatim", message: "인용문이 원문에서 발견되지 않는다 (환각 의심)" });
    }
  }

  return out;
}

/** 담당자가 폼에 붙여넣을 형태. Q8 은 계산값이라 비운다. */
export function toFormText(v: VocRecord): string {
  const lines = [
    `${Q_LABEL.q1}\n${v.q1_text}`,
    `${Q_LABEL.q2}\n${v.q2_account ?? ""}`,
    `${Q_LABEL.q3}\n${v.q3_journey_stage ?? ""}`,
    `${Q_LABEL.q4}\n${(v.q4_improve_area ?? []).join("\n")}`,
    `${Q_LABEL.q5}\n${v.q5_nature ?? ""}`,
    `${Q_LABEL.q6}\n${v.q6_priority ?? ""}`,
    `${Q_LABEL.q7}\n${v.q7_deal_impact ?? ""}`,
    `${Q_LABEL.q8}\n(이슈 카탈로그가 계산 — 비움)`,
    `${Q_LABEL.q9}\n${v.q9_next_action ?? ""}`,
  ];
  return lines.join("\n\n");
}
