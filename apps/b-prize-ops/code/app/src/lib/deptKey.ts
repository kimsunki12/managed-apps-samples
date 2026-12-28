import type { Dept, EventDept, Member, Person, PrizeEvent } from "../types";

export const DEPTS: Dept[] = ["콘텐츠운영", "IMC"];
export const UNASSIGNED_DEPT = "미지정" as const;
export const FORMATS = ["IMAX", "4DX", "ULTRA 4DX", "SCREENX", "기타"];
export const IMC_FILTER_FORMATS = ["IMAX", "4DX", "SCREENX"];

export const isDept = (v: unknown): v is Dept => v === "콘텐츠운영" || v === "IMC";
export const otherDept = (d: Dept): Dept => (d === "IMC" ? "콘텐츠운영" : "IMC");

// 부서 분리 전 데이터(Department 빈 값)는 콘텐츠운영으로 봄 (설계안 5.5)
export const deptOf = (e: Pick<PrizeEvent, "dept">): EventDept => e.dept ?? "콘텐츠운영";

// 특별관 건: IMC 건, 특별관 포맷이 붙은 건, 경품명에 특별관 이름이 있는 건. 두 부서 화면에 모두 보임 (Fabrikam 회신 요청 15)
const SPECIAL_WORD = /IMAX|4DX|SCREEN\s?X/i;
export const isSpecial = (e: Pick<PrizeEvent, "dept" | "format" | "prize">) => deptOf(e) === "IMC" || !!e.format || SPECIAL_WORD.test(e.prize ?? "");
// 대상영화 상품의 포맷 코드가 특별관 건의 포맷인지. 포맷이 없거나 '기타'면 null (거르지 않음)
// 메일 분석 스킬 intake_dept.py fmt 와 같은 규칙. 4DX 는 ULTRA 4DX 상품도 포함
// 가정: Fabrikam 영화상품 API 의 포맷 코드 형식을 받으면 다시 확인
const fmtKey = (s?: string) =>
  (s ?? "").normalize("NFKC").toUpperCase().replace(/[^0-9A-Z가-힣]/g, "")
    .replace(/스크린엑스|스크린X/g, "SCREENX").replace(/아이맥스/g, "IMAX").replace(/울트라/g, "ULTRA").replace(/포디엑스/g, "4DX");
export function formatMatch(code: string | undefined, special: string | undefined): boolean | null {
  let s = fmtKey(special);
  if (s === "SX") s = "SCREENX";
  if (!s || s === "기타") return null;
  return fmtKey(code).includes(s);
}
// 승인·처리는 담당 부서만. 미지정 건은 가져오기 위해 누구나 열 수 있음
export const canHandle = (e: Pick<PrizeEvent, "dept">, d: Dept) => deptOf(e) === d || deptOf(e) === UNASSIGNED_DEPT;

// 이벤트 키 정규화. C 세션(메일 접수)과 같은 규칙을 써야 같은 건으로 묶임
export const norm = (s: string | undefined | null) => (s ?? "").toLowerCase().replace(/[^0-9a-z가-힣]/g, "");

export const makeEventKey = (dept: EventDept, movie: string, start: string, prize: string) => `${dept}|${norm(movie)}|${start}|${norm(prize)}`;

// 키 앞부분(부서)만 바꿈. 부서 없는 옛 키면 앞에 붙임
export function rekey(key: string | undefined, dept: EventDept, e?: Pick<PrizeEvent, "title" | "start" | "prize">): string {
  if (!key) return e ? makeEventKey(dept, e.title, e.start, e.prize) : `${dept}|`;
  const parts = key.split("|");
  if (parts[0] === "콘텐츠운영" || parts[0] === "IMC" || parts[0] === UNASSIGNED_DEPT) parts[0] = dept;
  else parts.unshift(dept);
  return parts.join("|");
}

export const sameMail = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
export const isOwner = (e: Pick<PrizeEvent, "assignee" | "assignees">, email?: string) =>
  !!email && (sameMail(e.assignee?.email, email) || (e.assignees ?? []).some((p) => sameMail(p.email, email)));
export const hasOwner = (e: Pick<PrizeEvent, "assignee" | "assignees">) => !!e.assignee || (e.assignees?.length ?? 0) > 0;
export const ownersOf = (e: Pick<PrizeEvent, "assignee" | "assignees">): Person[] =>
  [e.assignee, ...(e.assignees ?? [])].filter((p, i, a): p is Person => !!p && a.findIndex((q) => q && sameMail(q.email, p.email)) === i);

// 화면에 보이는 사람 이름은 이 규칙 하나만 씀: 부서 구성원 명단(DeptMembers)에 같은 이메일이 있으면 명단 이름, 없으면 계정 표시 이름.
// 명단은 App 이 지금 구성원 목록으로 맞춰 둠 (저장 값은 바꾸지 않음)
let roster: Pick<Member, "name" | "email" | "active">[] = [];
export const setRoster = (ms: Pick<Member, "name" | "email" | "active">[]) => { roster = ms; };
export function personName(p?: { name?: string; email?: string } | null): string {
  if (!p) return "";
  const ms = roster.filter((m) => m.name && sameMail(m.email, p.email));
  return (ms.find((m) => m.active) ?? ms[0])?.name || p.name || p.email || "";
}

// ISO 주차 (예: 2026-W46)
export function isoWeek(day: string): string {
  const d = new Date(day + "T00:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 3);
  const y = d.getUTCFullYear();
  const first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d.getTime() - first.getTime()) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

export const initial = (name?: string) => (name ?? "").trim().charAt(0) || "?";
