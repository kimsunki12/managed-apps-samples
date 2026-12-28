// 미응시자(notTaken): 처리(process_inputs.py)가 normalized.json 최상위에 선택 키로 내보내는 목록을 대시보드 행의 재료로 읽는다 (Wave 3 약속 F)
// 계약: 배열이고 항목은 {email, name, dept, rank, track, leader, reason} 7개 키(문자열) + 선택 키 employeeNo(문자열) · profile(문자열 값 객체).
//   미응시자가 없으면 키 자체가 없다 → 응시자만 있는 것으로 본다(하위 호환)
//   reason  NOT_APPLIED = 26년 신청여부 X(신청정보에 없음) · NO_RESULT = 신청했지만 응시 결과가 없음
//   leader  "Y" / "N" / "" (앱의 leaderOf와 같은 뜻. Y만 리더)
//   track   처리 단계의 원래 직무분야 이름. 비어 있을 수 있다. 응시자와 같은 이름 정리(fromCandidate.ts stdFieldOf)를 거쳐 쓴다
//   employeeNo · profile  인사 파일에 「주 직무 신청여부」 열이 있을 때만 붙는 Case 판정 재료(사번, 평가 대상 여부 · 주 기술분야 · 25년 등급 등. fromCandidate.ts factsOfNotTaken)
// 같은 파일의 선택 키 warnings는 앱이 쓰지 않는다. 미응시 인원은 이 목록에서 직접 세므로 warnings가 없어도 똑같이 동작한다
import { emailKey } from "./emailKey.ts";

export type NotTakenReason = "NOT_APPLIED" | "NO_RESULT";
export interface NotTakenPerson {
  email: string; name: string; dept: string; rank: string; track: string; leader: boolean; reason: NotTakenReason;
  /** 사번 (판정 재료가 있는 자료에서만) */
  employeeNo?: string;
  /** Case 판정 재료. 키는 처리 결과 profile과 같다(26년평가대상자 · 주직무신청여부 · 25년등급 …). 판정 재료가 있는 자료에서만 */
  profile?: Record<string, string>;
}
export interface ParsedNotTaken { people: NotTakenPerson[]; issues: string[] }

const REASONS: readonly string[] = ["NOT_APPLIED", "NO_RESULT"];
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const stringValues = (record: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).filter(([, v]) => typeof v === "string" || typeof v === "number").map(([k, v]) => [k, String(v).trim()]));
const where = (indexes: number[]) => `${indexes.slice(0, 5).map((i) => i + 1).join(", ")}번째${indexes.length > 5 ? " 등" : ""}`;
const CONSEQUENCE = "빠진 만큼 응시율이 실제보다 높게 나올 수 있으니 변환기·처리 출력을 확인하세요.";

/** normalized.json의 notTaken 읽기. 키가 없으면(undefined) 미응시자 정보가 없는 것이다.
 *  이 목록은 대시보드에만 쓰여서 형식 오류가 결과 읽기 전체를 막지는 않는다. 읽을 수 없는 항목은 빼고 이유를 issues로 돌려줘 화면에 보이게 한다
 *  (조용히 빼면 응시율이 실제보다 높게 나온다). 같은 이메일은 먼저 나온 항목만 남긴다 */
export function parseNotTaken(value: unknown): ParsedNotTaken {
  if (value === undefined) return { people: [], issues: [] };
  if (!Array.isArray(value)) return { people: [], issues: [`normalized.json의 notTaken이 목록이 아니어서 미응시자를 읽지 못했습니다. ${CONSEQUENCE}`] };
  const people: NotTakenPerson[] = [];
  const seen = new Set<string>();
  const notObject: number[] = [];
  const noEmail: number[] = [];
  const badReason: number[] = [];
  value.forEach((item: unknown, index) => {
    if (!isRecord(item)) { notObject.push(index); return; }
    const email = str(item.email);
    const key = emailKey(email);
    if (!key) { noEmail.push(index); return; }
    const reason = str(item.reason);
    if (!REASONS.includes(reason)) { badReason.push(index); return; }
    if (seen.has(key)) return;
    seen.add(key);
    people.push({
      email, name: str(item.name), dept: str(item.dept), rank: str(item.rank), track: str(item.track),
      leader: str(item.leader).toUpperCase() === "Y", reason: reason as NotTakenReason,
      ...(str(item.employeeNo) ? { employeeNo: str(item.employeeNo) } : {}),
      ...(isRecord(item.profile) ? { profile: stringValues(item.profile) } : {}),
    });
  });
  const parts = [
    notObject.length ? `항목 형식이 잘못된 ${notObject.length}건(${where(notObject)})` : "",
    noEmail.length ? `이메일이 없는 ${noEmail.length}건(${where(noEmail)})` : "",
    badReason.length ? `사유(reason)가 NOT_APPLIED·NO_RESULT가 아닌 ${badReason.length}건(${where(badReason)})` : "",
  ].filter(Boolean);
  return { people, issues: parts.length ? [`normalized.json의 notTaken에서 읽을 수 없는 항목을 뺐습니다: ${parts.join(" · ")}. ${CONSEQUENCE}`] : [] };
}

/** 대상자에 실제로 더할 미응시자. 응시자(후보)와 이메일이 겹치는 항목은 버리고(이미 결과가 있는 사람을 미응시로 세지 않는다),
 *  같은 이메일은 먼저 나온 것만 남기며, 이메일이 없는 항목은 중복을 가릴 수 없어 넣지 않는다. overlapped = 응시자와 겹쳐 버린 사람 수.
 *  미응시자가 없으면 응시자는 들여다보지도 않는다(notTaken이 없는 데이터는 예전과 똑같이 동작한다) */
export function countableNotTaken(people: NotTakenPerson[], takers: { email?: string }[]): { people: NotTakenPerson[]; overlapped: number } {
  if (!people.length) return { people: [], overlapped: 0 };
  const taken = new Set(takers.map((c) => emailKey(c.email ?? "")));
  const seen = new Set<string>();
  const kept: NotTakenPerson[] = [];
  let overlapped = 0;
  for (const p of people) {
    const key = emailKey(p.email);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (taken.has(key)) overlapped += 1;
    else kept.push(p);
  }
  return { people: kept, overlapped };
}
