// ④ 메일 발송: 목록에 쓰기 전에 화면에서만 미리 보는 받는 주소 점검(빈 주소 · 형식 오류 · 중복). 쓰기 · 보호 동작은 바꾸지 않는다
import { isAddress } from "../../domain/noticeGuards.ts";
import { emailKey } from "../../domain/emailKey.ts";

export type AddressProblem = "빈 주소" | "형식 오류" | "중복";

export interface AddressCheck {
  /** 문제 있는 사람 id → 문제. 없으면 그 사람의 주소는 괜찮다 */
  problems: ReadonlyMap<string, AddressProblem>;
  empty: number;
  invalid: number;
  duplicate: number;
  ok: number;
  total: number;
}

/** 빈 주소 → 형식 오류 → 중복 순으로 한 가지만 적는다. 중복은 공백을 지우고 소문자로 맞춘 주소로 비교한다(처리와 같은 기준) */
export function precheckAddresses(people: readonly { id: string; email?: string | null }[]): AddressCheck {
  const problems = new Map<string, AddressProblem>();
  const owners = new Map<string, string[]>();
  for (const p of people) {
    const raw = (p.email ?? "").trim();
    if (!raw) { problems.set(p.id, "빈 주소"); continue; }
    if (!isAddress(raw)) { problems.set(p.id, "형식 오류"); continue; }
    const key = emailKey(raw);
    owners.set(key, [...(owners.get(key) ?? []), p.id]);
  }
  for (const ids of owners.values()) if (ids.length > 1) for (const id of ids) problems.set(id, "중복");
  let empty = 0, invalid = 0, duplicate = 0;
  for (const v of problems.values()) { if (v === "빈 주소") empty++; else if (v === "형식 오류") invalid++; else duplicate++; }
  return { problems, empty, invalid, duplicate, ok: people.length - problems.size, total: people.length };
}

/** 점검 결과 한 줄 */
export function addressCheckText(c: AddressCheck): string {
  if (!c.total) return "받는 사람이 없습니다";
  const parts = [c.empty && `빈 주소 ${c.empty}명`, c.invalid && `형식 오류 ${c.invalid}명`, c.duplicate && `중복 ${c.duplicate}명`].filter(Boolean);
  return parts.length ? `${parts.join(" · ")} (정상 ${c.ok}/${c.total}명)` : `${c.total}명 모두 주소 형식 정상 · 중복 없음`;
}
