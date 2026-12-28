// 문항 해설지 링크 (차수·기술분야별). 저장은 SharePoint 목록 [HR] Explanation Links, 편집은 관리 화면
// 근거: 02_질문목록 C7·C8 (2026-10-27 고객 담당자: 링크는 기술분야별·차수별로 다르고, 기준정보 관리 화면에서 관리)
// 메일에는 대상자 행 ExplanationUrl 열로 들어가고, 흐름이 본문의 {{ExplanationUrl}} 자리를 바꾼다(02 H6)

export const EXPLANATION_PLACEHOLDER = "{{ExplanationUrl}}";

/** 차수 키. 목록의 RoundKey 열 */
export const roundKeyOf = (b: { year: number; round: number }) => `${b.year}-${b.round}`;

/** 목록의 Title 열(고유). 차수 키|표준 기술분야명 */
export const explanationKey = (roundKey: string, stdField: string) => `${roundKey}|${stdField}`;

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** 해설지 링크를 검사하고 정규화한 주소를 돌려준다. 받지 않는 주소면 예외
 *  - 공백·제어 문자·역슬래시 없음, 「https://」 바로 뒤에 호스트 (Codex 리뷰 f432861·3f30063)
 *  - URL로 해석되고 https, 호스트는 점으로 나뉜 레이블 둘 이상, 각 레이블 1~63자 영숫자·하이픈(앞뒤 하이픈 없음), 전체 253자 이하 (Codex 재리뷰 077120c, RFC 1035) */
export function normalizeExplanationUrl(url: string): string {
  let parsed: URL;
  try {
    if (/[\s\u0000-\u001f\u007f\\]/.test(url) || !/^https:\/\/[^/?#@]/i.test(url)) throw new Error("형식");
    parsed = new URL(url);
  } catch {
    throw new Error(`해설지 링크가 올바른 https 주소가 아닙니다: ${url}`);
  }
  const host = parsed.hostname;
  const labels = host.split(".");
  if (parsed.protocol !== "https:" || host.length > 253 || labels.length < 2 || labels.some((l) => l.length > 63 || !LABEL.test(l)))
    throw new Error(`해설지 링크는 호스트가 있는 https 주소여야 합니다: ${url}`);
  return parsed.href;
}
