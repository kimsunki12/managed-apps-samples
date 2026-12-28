/*
 * MS Forms 미리 채우기 링크.
 *
 * 값의 형식이 문항 종류마다 다르다. 2026-08-24 에 폼의 "미리 채워진 링크 가져오기"
 * 화면에서 실제 링크를 받아 확인하고, 조립한 링크로 되채워지는 것까지 검증한 규칙이다.
 *
 *   텍스트   ZZTEST1                              그대로
 *   단일선택 "도입 검토 단계 (가치·적합성 논의)"     JSON 문자열 — 따옴표로 감싼다
 *   복수선택 "[\"업무 효율…\",\"사용자 경험…\"]"      JSON 배열을 다시 JSON 문자열로 감싼다
 *
 * 주의 두 가지 —
 *  1) 선택지를 따옴표 없이 넣으면 조용히 무시된다(값이 안 채워짐).
 *  2) 공백은 %20 이어야 한다. '+' 로 보내면 입력칸에 '+' 가 그대로 박힌다.
 *
 * 또 Forms 는 작성 중이던 답을 localStorage(officeforms.answermap.*)에 저장해 두고
 * 다음에 열 때 복원하는데, 이게 미리 채운 값을 덮어쓴다. 링크가 안 먹는 것처럼 보이면
 * 그 초안부터 의심할 것.
 *
 * 문항 ID 는 폼 응답 페이지의 FormPrefetchCache 에서 읽은 실물이다.
 * 폼 문항이 바뀌면 여기도 같이 고쳐야 한다.
 *
 * ── 로그인 문제 (2026-08-24) ──
 * 로그인이 안 된 브라우저로 이 긴 주소를 열면 Entra 가 거부한다.
 *
 *     AADSTS90015: Requested query string is too long.
 *
 * Forms 가 로그인 페이지로 넘길 때 우리 주소를 redirect_uri 에 **통째로** 실어
 * 보내는데, 다시 인코딩되면서 두 배로 불어 Entra 한도(약 2048자)를 넘긴다.
 * Q1 을 줄여도 소용없다 — 선택지 값(이모지 포함 한글)만으로 이미 한도를 넘는다.
 *
 * 그래서 openPrefilledForm() 은 **짧은 빈 폼을 먼저 열어 로그인을 끝내고**,
 * 그 다음 채워진 주소로 이동한다. 이미 로그인돼 있으면 눈에 띄는 차이가 없다.
 */
import type { VocRecord } from "@/lib/voc-schema";
import { safeGet, safeSet } from "@/lib/stuiq-format";

export const FORM_ID =
  "<FORM_ID>";

export const FORM_URL = `https://forms.cloud.microsoft/pages/responsepage.aspx?id=${FORM_ID}`;

export const FIELD = {
  q1: "<Q1_FIELD_ID>",
  q2: "<Q2_FIELD_ID>",
  q3: "<Q3_FIELD_ID>",
  q4: "<Q4_FIELD_ID>",
  q5: "<Q5_FIELD_ID>",
  q6: "<Q6_FIELD_ID>",
  q7: "<Q7_FIELD_ID>",
  q8: "<Q8_FIELD_ID>",
  q9: "<Q9_FIELD_ID>",
} as const;

/**
 * 주소 길이 한도 — 두 가지다.
 *
 * 폼 코드에는 PrefillLinkLengthLimit = 2500 이 있고, **로그인이 끝난**
 * 브라우저는 2424자짜리 주소도 그대로 받는다(2026-08-24 실측).
 *
 * 그런데 **로그인이 안 된** 브라우저는 다르다. Forms 가 Entra 로그인으로
 * 보낼 때 우리 주소를 통째로 자기 파라미터에 넣는데, 그 과정에서 한 번 더
 * 인코딩된다. 한글은 이미 `%EC%95%88` 같은 모양이라 다시 인코딩하면
 * `%25EC%2595%2588` 로 세 배가 된다. 그래서 2400자 주소가 4000자를 넘겨
 * `AADSTS90015: Requested query string is too long` 이 뜬다
 * (2026-08-31 실측 — 다른 사람 PC 에서 처음 열 때).
 *
 * 그래서 **이 브라우저가 로그인을 마친 적이 있는지 기억해 두고** 한도를
 * 달리 잡는다. 한 번 로그인하면 그 뒤로는 Q1 이 잘리지 않는다.
 */
export const URL_LIMIT_FIRST = 1000;
export const URL_LIMIT_AFTER = 2450;

/** 이 브라우저에서 폼 로그인을 마친 적이 있는가. */
const SEEN_KEY = "stuiq.voc.formLoggedIn";

export function markFormLoggedIn(): void {
  safeSet(SEEN_KEY, "1");
}

export function hasFormLoggedIn(): boolean {
  return safeGet(SEEN_KEY) === "1";
}

/** 지금 이 브라우저에 맞는 한도. */
export function urlLimit(): number {
  return hasFormLoggedIn() ? URL_LIMIT_AFTER : URL_LIMIT_FIRST;
}

/**
 * 앱 안 iframe 으로는 폼을 띄울 수 없다.
 *
 * Forms 에 embed=true 를 붙여 iframe 에 넣어 봤지만 "이 콘텐츠는 차단되었습니다" 가
 * 떴다(2026-08-24 실측). 이 앱은 App Player iframe 안에서 도는데, 그 안에 폼을 또
 * 넣으면 Forms 의 frame-ancestors 정책에 걸린다. 그래서 새 탭으로만 연다.
 */
export interface PrefillResult {
  url: string;
  /** 길이 때문에 Q1 을 잘라야 했는가. 잘랐으면 사람이 원문을 확인해야 한다. */
  truncated: boolean;
}

export function buildPrefillUrl(v: VocRecord): PrefillResult {
  const make = (q1: string) => {
    const e = encodeURIComponent;
    // URLSearchParams 는 공백을 '+' 로 인코딩하는데 Forms 가 그걸 공백으로 되돌리지
    // 않는다(입력칸에 '+' 가 그대로 박힌다). 그래서 직접 %20 으로 인코딩한다.
    const parts = [`id=${FORM_ID}`, `${FIELD.q1}=${e(q1)}`];
    const put = (key: string, raw: string) => parts.push(`${key}=${e(raw)}`);

    if (v.q2_account) put(FIELD.q2, v.q2_account);
    if (v.q3_journey_stage) put(FIELD.q3, JSON.stringify(v.q3_journey_stage));
    // Q4 만 복수 선택이다. 배열을 JSON 으로 만든 뒤 그 문자열을 다시 JSON 으로 감싼다.
    const areas = v.q4_improve_area ?? [];
    if (areas.length) put(FIELD.q4, JSON.stringify(JSON.stringify(areas)));
    if (v.q5_nature) put(FIELD.q5, JSON.stringify(v.q5_nature));
    if (v.q6_priority) put(FIELD.q6, JSON.stringify(v.q6_priority));
    if (v.q7_deal_impact) put(FIELD.q7, JSON.stringify(v.q7_deal_impact));
    // Q8 은 이슈 카탈로그가 계산하는 값이라 채우지 않는다.
    if (v.q9_next_action) put(FIELD.q9, JSON.stringify(v.q9_next_action));

    return `https://forms.cloud.microsoft/Pages/ResponsePage.aspx?${parts.join("&")}`;
  };

  const full = make(v.q1_text);
  const limit = urlLimit();
  if (full.length <= limit) return { url: full, truncated: false };

  // 넘칠 때는 Q1 만 줄인다. 나머지 답은 그대로 살린다.
  const over = full.length - limit;
  // 한글은 인코딩되면 한 글자가 9자쯤 된다. 넉넉히 잘라 한 번에 맞춘다.
  const keep = Math.max(20, v.q1_text.length - Math.ceil(over / 9) - 10);
  return { url: make(`${v.q1_text.slice(0, keep)}…`), truncated: true };
}

/**
 * 로그인만 먼저 끝내려고 빈 폼을 새 탭에 연다.
 *
 * 로그인이 안 된 브라우저에서 긴 주소를 열면 Entra 가 거부하므로(위 주석 참고),
 * 짧은 빈 폼으로 로그인을 마쳐 두면 그 뒤로는 한 번에 열린다.
 * 로그인은 브라우저에 남으므로 사람당 한 번이면 된다.
 */
export function openBlankForm(): Window | null {
  return window.open(FORM_URL, "_blank", "noopener,noreferrer");
}
