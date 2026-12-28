/** 처리(`process_inputs.py normalize_email`)와 같은 이메일 비교 키: 모든 공백을 지우고 소문자로.
 *  전년도 결과 찾기(previousResult.ts)와 미응시자 중복 제거(notTaken.ts)가 같은 기준을 쓴다 */
export const emailKey = (email: string) => email.replace(/\s+/g, "").toLowerCase();
